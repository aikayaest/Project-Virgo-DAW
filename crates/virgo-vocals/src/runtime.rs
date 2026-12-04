//! Dynamic ONNX Runtime DLL resolver, GPU/CPU execution provider selector, and warm session cache.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use ort::environment::Environment;
use ort::ep::{self, ArenaExtendStrategy, ExecutionProvider as _};
use ort::logging::LogLevel;
use ort::session::Session;
use ort::session::builder::{AutoDevicePolicy, GraphOptimizationLevel};
use serde::{Deserialize, Serialize};

use crate::VocalError;
use crate::g2p::VoicebankLexicon;
use crate::voicebank::{LoadedVoicebankMeta, load_voicebank_meta};

/// Runtime health and execution provider status returned by [`init_ort_runtime`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuntimeStatus {
    pub available: bool,
    pub active_provider: String,
    pub dll_path: Option<PathBuf>,
    pub gpu_accelerated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl RuntimeStatus {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            available: false,
            active_provider: "FormantDSP".to_string(),
            dll_path: None,
            gpu_accelerated: false,
            message: Some(reason.into()),
        }
    }
}

/// Device selection preference read from `VIRGO_DIFFSINGER_DEVICE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DevicePreference {
    Auto,
    Cuda,
    DirectML,
    Cpu,
}

impl DevicePreference {
    /// Read device preference from `VIRGO_DIFFSINGER_DEVICE` (`auto|cuda|dml|cpu`).
    pub fn from_env() -> Self {
        let raw = std::env::var("VIRGO_DIFFSINGER_DEVICE").unwrap_or_default();
        match raw.trim().to_ascii_lowercase().as_str() {
            "cuda" | "gpu" | "nvidia" => Self::Cuda,
            "dml" | "directml" => Self::DirectML,
            "cpu" => Self::Cpu,
            _ => Self::Auto,
        }
    }
}

/// Warm, loaded set of ONNX sessions for one DiffSinger voicebank.
pub struct VoicebankSessions {
    pub meta: LoadedVoicebankMeta,
    pub lexicon: VoicebankLexicon,
    pub ling_dur: Option<Session>,
    pub dur: Option<Session>,
    pub ling_pitch: Option<Session>,
    pub pitch: Option<Session>,
    pub ling_variance: Option<Session>,
    pub variance: Option<Session>,
    pub acoustic: Session,
    pub vocoder: Session,
    pub active_provider: String,
    pub gpu_accelerated: bool,
    pub session_providers: HashMap<String, String>,
}

struct InitializedOrt {
    env: Environment,
    status: RuntimeStatus,
}

static ORT_RUNTIME: OnceLock<Mutex<Option<InitializedOrt>>> = OnceLock::new();
static CUDA_PRELOADED_DIRS: OnceLock<Mutex<std::collections::HashSet<PathBuf>>> = OnceLock::new();
static SESSION_CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<VoicebankSessions>>>>> =
    OnceLock::new();

fn ort_runtime_lock() -> &'static Mutex<Option<InitializedOrt>> {
    ORT_RUNTIME.get_or_init(|| Mutex::new(None))
}

fn session_cache_lock() -> &'static Mutex<HashMap<PathBuf, Arc<Mutex<VoicebankSessions>>>> {
    SESSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn dylib_filename() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "onnxruntime.dll"
    }
    #[cfg(target_os = "macos")]
    {
        "libonnxruntime.dylib"
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        "libonnxruntime.so"
    }
}

/// Build the ordered list of candidate ONNX Runtime shared library paths to probe.
pub fn candidate_ort_dylib_paths(workspace_root: Option<&Path>) -> Vec<PathBuf> {
    let mut cands = Vec::new();
    let lib = dylib_filename();

    // 1. Explicit ORT_DYLIB_PATH environment variable
    if let Ok(env_p) = std::env::var("ORT_DYLIB_PATH") {
        let trimmed = env_p.trim();
        if !trimmed.is_empty() {
            cands.push(PathBuf::from(trimmed));
        }
    }

    // 2. Current executable directory
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        cands.push(dir.join(lib));
        cands.push(dir.join("runtime").join("onnxruntime").join(lib));
    }

    // 3. Provided workspace root locations
    if let Some(ws) = workspace_root {
        cands.push(ws.join("runtime").join("onnxruntime").join(lib));
        cands.push(ws.join("app").join(lib));
        cands.push(
            ws.join(".venv")
                .join("Lib")
                .join("site-packages")
                .join("onnxruntime")
                .join("capi")
                .join(lib),
        );
    }

    // 4. Current working directory locations
    if let Ok(cwd) = std::env::current_dir() {
        cands.push(cwd.join("runtime").join("onnxruntime").join(lib));
        cands.push(cwd.join("app").join(lib));
        cands.push(
            cwd.join(".venv")
                .join("Lib")
                .join("site-packages")
                .join("onnxruntime")
                .join("capi")
                .join(lib),
        );
    }

    // 5. Optional VIRGO_RUNTIME_DIR environment variable override
    if let Ok(rt_dir) = std::env::var("VIRGO_RUNTIME_DIR") {
        let trimmed = rt_dir.trim();
        if !trimmed.is_empty() {
            let base = PathBuf::from(trimmed);
            cands.push(base.join(lib));
            cands.push(base.join("onnxruntime").join(lib));
        }
    }

    // 6. Standard user Documents\Virgo DAW runtime (portable via USERPROFILE)
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let doc_base = PathBuf::from(profile).join("Documents").join("Virgo DAW");
        cands.push(doc_base.join("app").join(lib));
        cands.push(doc_base.join("runtime").join("onnxruntime").join(lib));
        cands.push(
            doc_base
                .join(".venv")
                .join("Lib")
                .join("site-packages")
                .join("onnxruntime")
                .join("capi")
                .join(lib),
        );
    }

    cands
}

/// Safely preload NVIDIA CUDA 12/13 and cuDNN 9 DLLs from pip `nvidia/*/bin` folders
/// using `ort::util::preload_dylib` (zero unsafe code in this crate).
fn preload_cuda_dylibs(dll_path: &Path, workspace_root: Option<&Path>) {
    let key = dll_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| dll_path.to_path_buf());
    let preloaded = CUDA_PRELOADED_DIRS.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
    if let Ok(mut guard) = preloaded.lock()
        && !guard.insert(key)
    {
        return;
    }

    let mut nvidia_roots: Vec<PathBuf> = Vec::new();

    // Derive site-packages/nvidia next to onnxruntime/capi/onnxruntime.dll
    if let Some(capi_dir) = dll_path.parent()
        && let Some(ort_pkg_dir) = capi_dir.parent()
        && let Some(site_pkgs) = ort_pkg_dir.parent()
    {
        let nv = site_pkgs.join("nvidia");
        if nv.is_dir() {
            nvidia_roots.push(nv);
        }
    }

    if let Some(ws) = workspace_root {
        let nv = ws
            .join(".venv")
            .join("Lib")
            .join("site-packages")
            .join("nvidia");
        if nv.is_dir() && !nvidia_roots.contains(&nv) {
            nvidia_roots.push(nv);
        }
        let rt_nv = ws.join("runtime").join("nvidia");
        if rt_nv.is_dir() && !nvidia_roots.contains(&rt_nv) {
            nvidia_roots.push(rt_nv);
        }
    }

    if let Ok(profile) = std::env::var("USERPROFILE") {
        let doc_nv = PathBuf::from(profile)
            .join("Documents")
            .join("Virgo DAW")
            .join(".venv")
            .join("Lib")
            .join("site-packages")
            .join("nvidia");
        if doc_nv.is_dir() && !nvidia_roots.contains(&doc_nv) {
            nvidia_roots.push(doc_nv);
        }
    }

    // Topological dependency order for Windows `LoadLibraryExW(..., 0)`:
    // CUDA runtime/NVRTC/BLAS/FFT first, then `cudnn_graph64_9.dll` before `cudnn_ops64_9.dll`,
    // then all remaining cuDNN 9 sublibraries, and `cudnn64_9.dll` LAST.
    #[cfg(target_os = "windows")]
    const ORDERED_CUDA_LIBS: &[(&str, &str)] = &[
        ("cuda_runtime", "cudart64_12.dll"),
        ("cuda_runtime", "cudart64_13.dll"),
        ("nvjitlink", "nvJitLink_120_0.dll"),
        ("cublas", "cublasLt64_12.dll"),
        ("cublas", "cublas64_12.dll"),
        ("cublas", "cublasLt64_13.dll"),
        ("cublas", "cublas64_13.dll"),
        ("cufft", "cufft64_11.dll"),
        ("cufft", "cufftw64_11.dll"),
        ("cufft", "cufft64_12.dll"),
        ("curand", "curand64_10.dll"),
        ("cuda_nvrtc", "nvrtc-builtins64_129.dll"),
        ("cuda_nvrtc", "nvrtc64_120_0.dll"),
        ("cudnn", "cudnn_graph64_9.dll"),
        ("cudnn", "cudnn_ops64_9.dll"),
        ("cudnn", "cudnn_heuristic64_9.dll"),
        ("cudnn", "cudnn_adv64_9.dll"),
        ("cudnn", "cudnn_cnn64_9.dll"),
        ("cudnn", "cudnn_engines_precompiled64_9.dll"),
        ("cudnn", "cudnn_engines_runtime_compiled64_9.dll"),
        ("cudnn", "cudnn_engines_tensor_ir64_9.dll"),
        ("cudnn", "cudnn_ext64_9.dll"),
        ("cudnn", "cudnn64_9.dll"),
    ];

    #[cfg(target_os = "windows")]
    for nv_root in &nvidia_roots {
        for &(sub, file) in ORDERED_CUDA_LIBS {
            let candidate = nv_root.join(sub).join("bin").join(file);
            if candidate.is_file() {
                let _ = ort::util::preload_dylib(&candidate);
            }
        }
    }

    // Also preload onnxruntime_providers_shared.dll next to onnxruntime.dll if present
    #[cfg(target_os = "windows")]
    if let Some(dll_dir) = dll_path.parent() {
        let shared = dll_dir.join("onnxruntime_providers_shared.dll");
        if shared.is_file() {
            let _ = ort::util::preload_dylib(&shared);
        }
    }
}

/// Initialize the dynamic ONNX Runtime library from the best available candidate DLL.
///
/// Idempotent and panic-free: if no `onnxruntime.dll` exists on disk, returns
/// `RuntimeStatus { available: false, .. }` so callers can fall back to pure-Rust formant DSP.
pub fn init_ort_runtime(workspace_root: Option<&Path>) -> RuntimeStatus {
    let Ok(mut guard) = ort_runtime_lock().lock() else {
        return RuntimeStatus::unavailable("ORT runtime mutex poisoned");
    };

    if let Some(ref existing) = *guard {
        return existing.status.clone();
    }

    let candidates = candidate_ort_dylib_paths(workspace_root);
    let mut last_error: Option<String> = None;

    for cand in candidates {
        if !cand.is_file() {
            continue;
        }
        let pref = DevicePreference::from_env();
        if matches!(pref, DevicePreference::Auto | DevicePreference::Cuda) {
            preload_cuda_dylibs(&cand, workspace_root);
        }

        let init_builder = match ort::init_from(&cand) {
            Ok(b) => b,
            Err(e) => {
                last_error = Some(format!("Failed to load {}: {e}", cand.display()));
                continue;
            }
        };

        let env = match init_builder
            .with_name("virgo-vocals")
            .with_telemetry(false)
            .build()
        {
            Ok(e) => e,
            Err(e) => {
                last_error = Some(format!("Failed to build ORT environment: {e}"));
                continue;
            }
        };

        let cuda_avail = ep::CUDA::is_available().unwrap_or(false);
        let dml_avail = ep::DirectML::is_available().unwrap_or(false);

        let (active_provider, gpu_accelerated) = match pref {
            DevicePreference::Cpu => ("CPUExecutionProvider".to_string(), false),
            DevicePreference::Cuda if cuda_avail => ("CUDAExecutionProvider".to_string(), true),
            DevicePreference::DirectML if dml_avail => ("DmlExecutionProvider".to_string(), true),
            DevicePreference::Auto if cuda_avail => ("CUDAExecutionProvider".to_string(), true),
            DevicePreference::Auto if dml_avail => ("DmlExecutionProvider".to_string(), true),
            _ => ("CPUExecutionProvider".to_string(), false),
        };

        let status = RuntimeStatus {
            available: true,
            active_provider,
            dll_path: Some(cand.canonicalize().unwrap_or(cand)),
            gpu_accelerated,
            message: None,
        };

        *guard = Some(InitializedOrt {
            env,
            status: status.clone(),
        });
        return status;
    }

    RuntimeStatus::unavailable(
        last_error.unwrap_or_else(|| "onnxruntime dynamic library not found".to_string()),
    )
}

/// Return current ORT runtime status without attempting new initialization.
pub fn current_runtime_status() -> RuntimeStatus {
    let Ok(guard) = ort_runtime_lock().lock() else {
        return RuntimeStatus::unavailable("ORT runtime mutex poisoned");
    };
    guard
        .as_ref()
        .map(|r| r.status.clone())
        .unwrap_or_else(|| RuntimeStatus::unavailable("ORT runtime not initialized"))
}

fn get_initialized_env(workspace_root: Option<&Path>) -> Result<(Environment, RuntimeStatus), VocalError> {
    let status = init_ort_runtime(workspace_root);
    if !status.available {
        return Err(VocalError::RuntimeUnavailable(
            status
                .message
                .unwrap_or_else(|| "ONNX Runtime unavailable".to_string()),
        ));
    }
    let guard = ort_runtime_lock()
        .lock()
        .map_err(|_| VocalError::RuntimeUnavailable("ORT runtime mutex poisoned".to_string()))?;
    match guard.as_ref() {
        Some(init) => Ok((init.env.clone(), init.status.clone())),
        None => Err(VocalError::RuntimeUnavailable(
            "ONNX Runtime not initialized".to_string(),
        )),
    }
}

fn create_session_with_provider(
    env: &Environment,
    model_path: &Path,
    pref: DevicePreference,
) -> Result<(Session, String, bool), VocalError> {
    let model_name_lower = model_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    // 1. Try CUDAExecutionProvider when requested or in auto mode
    let try_cuda = matches!(pref, DevicePreference::Auto | DevicePreference::Cuda)
        && ep::CUDA::is_available().unwrap_or(false);
    if try_cuda {
        let cuda_ep = ep::CUDA::default()
            .with_arena_extend_strategy(ArenaExtendStrategy::SameAsRequested)
            .with_conv_algorithm_search(ep::cuda::ConvAlgorithmSearch::Heuristic)
            .build()
            .error_on_failure();

        if let Ok(builder) = Session::builder(env)
            && let Ok(builder) = builder.with_optimization_level(GraphOptimizationLevel::All)
            && let Ok(builder) = builder.with_log_level(LogLevel::Error)
            && let Ok(mut builder) = builder.with_execution_providers([cuda_ep])
            && let Ok(session) = builder.commit_from_file(model_path)
        {
            return Ok((session, "CUDAExecutionProvider".to_string(), true));
        }
    }

    // 2. Try DirectML when requested or in auto mode (skip acoustic 1D Conv if incompatible)
    let try_dml = matches!(pref, DevicePreference::Auto | DevicePreference::DirectML)
        && ep::DirectML::is_available().unwrap_or(false)
        && !model_name_lower.contains("acoustic");
    if try_dml {
        let dml_ep = ep::DirectML::default().build().error_on_failure();
        if let Ok(builder) = Session::builder(env)
            && let Ok(builder) = builder.with_optimization_level(GraphOptimizationLevel::All)
            && let Ok(builder) = builder.with_log_level(LogLevel::Error)
            && let Ok(builder) = builder.with_memory_pattern(false)
            && let Ok(builder) = builder.with_parallel_execution(false)
            && let Ok(mut builder) = builder.with_execution_providers([dml_ep])
            && let Ok(session) = builder.commit_from_file(model_path)
        {
            return Ok((session, "DmlExecutionProvider".to_string(), true));
        }
    }

    // 3. Fast multi-threaded CPUExecutionProvider fallback
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8))
        .unwrap_or(4);

    let builder = Session::builder(env)
        .map_err(|e| VocalError::Ort(format!("Session builder failed: {e}")))?;
    let builder = builder
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(|e| VocalError::Ort(format!("Optimization level failed: {e}")))?;
    let builder = builder
        .with_log_level(LogLevel::Error)
        .map_err(|e| VocalError::Ort(format!("Log level failed: {e}")))?;
    let builder = builder
        .with_intra_threads(threads)
        .map_err(|e| VocalError::Ort(format!("Intra threads failed: {e}")))?;
    let builder = builder
        .with_auto_device(AutoDevicePolicy::PreferCPU)
        .unwrap_or_else(|e| e.recover());
    let mut builder = builder
        .with_execution_providers([ep::CPU::default().build()])
        .map_err(|e| VocalError::Ort(format!("CPU EP registration failed: {e}")))?;
    let session = builder.commit_from_file(model_path).map_err(|e| {
        VocalError::Ort(format!(
            "Failed to load ONNX model {}: {e}",
            model_path.display()
        ))
    })?;

    Ok((session, "CPUExecutionProvider".to_string(), false))
}

/// Return a warm cached `VoicebankSessions` bundle for `voicebank_dir`, loading ONNX models once.
pub fn get_or_load_voicebank_sessions(
    voicebank_dir: &Path,
    workspace_root: Option<&Path>,
) -> Result<Arc<Mutex<VoicebankSessions>>, VocalError> {
    let canonical_root = voicebank_dir
        .canonicalize()
        .unwrap_or_else(|_| voicebank_dir.to_path_buf());

    // Fast path: already warm in cache
    {
        let cache = session_cache_lock().lock().map_err(|_| {
            VocalError::RuntimeUnavailable("Session cache mutex poisoned".to_string())
        })?;
        if let Some(entry) = cache.get(&canonical_root) {
            return Ok(Arc::clone(entry));
        }
    }

    let (env, _) = get_initialized_env(workspace_root)?;
    let meta = load_voicebank_meta(&canonical_root)?;
    if !meta.info.valid {
        return Err(VocalError::VoicebankNotFound {
            path: canonical_root,
            reason: "Voicebank is missing acoustic or vocoder ONNX models".to_string(),
        });
    }

    let lexicon = VoicebankLexicon::load_from_voicebank(&meta.info.root_dir, &meta.config);
    let pref = DevicePreference::from_env();
    let mut session_providers: HashMap<String, String> = HashMap::new();
    let mut active_provider = "CPUExecutionProvider".to_string();
    let mut any_gpu = false;

    let mut load_one = |path: &Path| -> Result<Session, VocalError> {
        let (sess, prov, is_gpu) = create_session_with_provider(&env, path, pref)?;
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("model.onnx")
            .to_string();
        session_providers.insert(fname, prov.clone());
        if is_gpu || active_provider == "CPUExecutionProvider" {
            active_provider = prov;
        }
        if is_gpu {
            any_gpu = true;
        }
        Ok(sess)
    };

    let ling_dur = match &meta.models.linguistic_dur {
        Some(p) => Some(load_one(p)?),
        None => None,
    };
    let dur = match &meta.models.dur {
        Some(p) => Some(load_one(p)?),
        None => None,
    };
    let ling_pitch = match &meta.models.linguistic_pitch {
        Some(p) => Some(load_one(p)?),
        None => None,
    };
    let pitch = match &meta.models.pitch {
        Some(p) => Some(load_one(p)?),
        None => None,
    };
    let ling_variance = match &meta.models.linguistic_variance {
        Some(p) => Some(load_one(p)?),
        None => None,
    };
    let variance = match &meta.models.variance {
        Some(p) => Some(load_one(p)?),
        None => None,
    };

    let acoustic = load_one(&meta.models.acoustic)?;
    let vocoder = load_one(&meta.models.vocoder)?;

    // Update global runtime status with the real active provider confirmed by session creation
    if let Ok(mut rt_guard) = ort_runtime_lock().lock()
        && let Some(ref mut rt) = *rt_guard
    {
        rt.status.active_provider = active_provider.clone();
        rt.status.gpu_accelerated = any_gpu;
    }

    let bundle = Arc::new(Mutex::new(VoicebankSessions {
        meta,
        lexicon,
        ling_dur,
        dur,
        ling_pitch,
        pitch,
        ling_variance,
        variance,
        acoustic,
        vocoder,
        active_provider,
        gpu_accelerated: any_gpu,
        session_providers,
    }));

    let mut cache = session_cache_lock()
        .lock()
        .map_err(|_| VocalError::RuntimeUnavailable("Session cache mutex poisoned".to_string()))?;
    let entry = cache
        .entry(canonical_root)
        .or_insert_with(|| Arc::clone(&bundle));
    Ok(Arc::clone(entry))
}

/// Drop all cached ONNX sessions (useful for releasing VRAM/RAM or in tests).
pub fn clear_session_cache() {
    if let Ok(mut cache) = session_cache_lock().lock() {
        cache.clear();
    }
}
