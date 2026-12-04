//! DAW-side out-of-process plugin supervisor (`unsafe_code = "forbid"`).
//!
//! Manages `virgo-plugin-host.exe` child processes grouped by [`IsolationMode`],
//! enforces a 32-block hang watchdog, and performs `< 1.5 s` crash auto-recovery by
//! reloading exact SHA-256 opaque preset blobs from `assets/blobs/<sha256>.bin`.

use crate::error::PluginError;
use crate::scanner::{
    DEFAULT_SCAN_TIMEOUT_SECS, PluginQuarantine, PluginRegistry, QUARANTINE_FILENAME,
    REGISTRY_FILENAME, ScanReport, scan_dirs_parallel, scan_plugins_parallel,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use uuid::Uuid;
use virgo_ipc::{
    DEFAULT_MAX_FRAMES, HostRequest, HostResponse, IpcError, ParamChangeEvent, PluginFormat,
    PluginMidiEvent, PluginParamInfo, ShmAudioBuffer, connect_host_pipe, exchange_request,
    host_pipe_name,
};
use virgo_model::PluginSlot;
use virgo_project::{load_blob, store_blob};

/// Consecutive timed-out audio blocks before the watchdog kills and respawns a hung worker.
pub const WATCHDOG_MAX_HANG_BLOCKS: u32 = 32;

const DEFAULT_BLOCK_TIMEOUT_MS: u64 = 250;
const DEFAULT_CONTROL_TIMEOUT_MS: u64 = 5_000;
const WORKER_CONNECT_TIMEOUT_MS: u64 = 2_000;

/// Worker process grouping strategy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum IsolationMode {
    /// Share one isolated worker per unique plugin binary (default).
    #[default]
    ByBinary,
    /// Share one isolated worker per plugin vendor.
    ByVendor,
    /// Give every plugin slot its own dedicated worker process.
    PerInstance,
}

/// Ergonomic handle referencing a project's content-addressed `assets/blobs/<sha256>.bin` store.
#[derive(Debug, Clone)]
pub struct PluginBlobStore {
    project_dir: PathBuf,
}

impl PluginBlobStore {
    #[must_use]
    pub fn new(project_dir: impl Into<PathBuf>) -> Self {
        Self {
            project_dir: project_dir.into(),
        }
    }

    #[must_use]
    pub fn project_dir(&self) -> &Path {
        &self.project_dir
    }

    pub fn store(&self, bytes: &[u8]) -> Result<String, PluginError> {
        Ok(store_blob(&self.project_dir, bytes)?)
    }

    pub fn load(&self, sha256: &str) -> Result<Vec<u8>, PluginError> {
        Ok(load_blob(&self.project_dir, sha256)?)
    }
}

impl AsRef<Path> for PluginBlobStore {
    fn as_ref(&self) -> &Path {
        &self.project_dir
    }
}

/// Outcome returned from [`PluginHostManager::process_slot`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessSlotOutcome {
    pub latency_samples: u32,
    pub bypassed: bool,
    pub recovered: bool,
    pub recovery_ms: Option<u64>,
}

/// Runtime metadata tracked per active plugin slot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginSlotRuntimeInfo {
    pub slot_id: String,
    pub worker_key: String,
    pub format: PluginFormat,
    pub path: String,
    pub plugin_id: String,
    pub name: String,
    pub vendor: String,
    pub is_instrument: bool,
    pub latency_samples: u32,
    pub state_blob_sha256: Option<String>,
    pub crash_count: u32,
    pub consecutive_hang_blocks: u32,
    pub last_recovery_ms: Option<u64>,
    pub editor_open: bool,
    pub has_gui: bool,
    pub cached_params: Vec<PluginParamInfo>,
}

/// Aggregate supervisor statistics across all active workers and plugin slots.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginSupervisorStats {
    pub isolation_mode: IsolationMode,
    pub active_workers: usize,
    pub loaded_slots: usize,
    pub total_crashes: u32,
    pub last_recovery_ms: Option<u64>,
    pub slots: Vec<PluginSlotRuntimeInfo>,
}

enum WorkerCallResult {
    Ok(HostResponse),
    TimedOut { consecutive: u32 },
    Faulted(String),
}

struct WorkerProcess {
    pid: u32,
    child: Child,
    req_tx: Option<SyncSender<HostRequest>>,
    resp_rx: Receiver<Result<HostResponse, IpcError>>,
    io_thread: Option<JoinHandle<()>>,
    in_flight: bool,
    consecutive_hang_blocks: u32,
}

impl WorkerProcess {
    fn spawn(host_exe: &Path) -> Result<Self, PluginError> {
        let uid = Uuid::new_v4().simple().to_string();
        let short = uid.get(..12).unwrap_or("worker");
        let pipe_name = host_pipe_name(short);

        let mut cmd = Command::new(host_exe);
        cmd.arg("--pipe")
            .arg(&pipe_name)
            .stdin(Stdio::null())
            .stdout(Stdio::null());

        // Capture worker stderr into workspace/logs/plugin-host.log instead of discarding it.
        let stderr_cfg = host_exe
            .parent()
            .and_then(|p| p.parent())
            .map(|root| root.join("logs"))
            .and_then(|logs_dir| {
                let _ = std::fs::create_dir_all(&logs_dir);
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(logs_dir.join("plugin-host.log"))
                    .ok()
            })
            .map_or_else(Stdio::null, Stdio::from);
        cmd.stderr(stderr_cfg);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt as _;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| {
                PluginError::WorkerSpawnFailed(format!(
                    "Failed to launch '{}': {e}",
                    host_exe.display()
                ))
            })?;

        let deadline = Instant::now() + Duration::from_millis(WORKER_CONNECT_TIMEOUT_MS);
        let mut stream = loop {
            match connect_host_pipe(&pipe_name) {
                Ok(s) => break s,
                Err(err) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        return Err(PluginError::WorkerSpawnFailed(format!(
                            "Worker exited prematurely with status {status} before pipe ready"
                        )));
                    }
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(PluginError::WorkerSpawnFailed(format!(
                            "Timed out connecting to worker pipe '{pipe_name}': {err}"
                        )));
                    }
                    thread::sleep(Duration::from_millis(5));
                }
            }
        };

        let pid = match exchange_request(&mut stream, &HostRequest::Ping) {
            Ok(HostResponse::Pong { pid }) => pid,
            Ok(other) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(PluginError::UnexpectedResponse(format!(
                    "Expected Pong, got {other:?}"
                )));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(PluginError::WorkerSpawnFailed(format!(
                    "Worker ping handshake failed: {err}"
                )));
            }
        };

        let (req_tx, req_rx) = mpsc::sync_channel::<HostRequest>(1);
        let (resp_tx, resp_rx) = mpsc::sync_channel::<Result<HostResponse, IpcError>>(1);

        let io_thread = thread::Builder::new()
            .name(format!("virgo-ipc-io-{short}"))
            .spawn(move || {
                while let Ok(req) = req_rx.recv() {
                    let is_shutdown = matches!(req, HostRequest::Shutdown);
                    let res = exchange_request(&mut stream, &req);
                    let broken = res.is_err();
                    if resp_tx.send(res).is_err() || broken || is_shutdown {
                        break;
                    }
                }
            })
            .map_err(|e| {
                let _ = child.kill();
                let _ = child.wait();
                PluginError::WorkerSpawnFailed(format!("Failed to spawn IPC bridge thread: {e}"))
            })?;

        Ok(Self {
            pid,
            child,
            req_tx: Some(req_tx),
            resp_rx,
            io_thread: Some(io_thread),
            in_flight: false,
            consecutive_hang_blocks: 0,
        })
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn send_with_timeout(&mut self, req: HostRequest, timeout: Duration) -> WorkerCallResult {
        if self.in_flight {
            match self.resp_rx.recv_timeout(timeout) {
                Ok(Ok(_late_response)) => {
                    self.in_flight = false;
                    self.consecutive_hang_blocks = 0;
                }
                Ok(Err(err)) => {
                    self.in_flight = false;
                    return WorkerCallResult::Faulted(err.to_string());
                }
                Err(RecvTimeoutError::Timeout) => {
                    self.consecutive_hang_blocks = self.consecutive_hang_blocks.saturating_add(1);
                    return WorkerCallResult::TimedOut {
                        consecutive: self.consecutive_hang_blocks,
                    };
                }
                Err(RecvTimeoutError::Disconnected) => {
                    self.in_flight = false;
                    return WorkerCallResult::Faulted(
                        "Worker IPC thread disconnected while waiting".to_string(),
                    );
                }
            }
        }

        let Some(ref tx) = self.req_tx else {
            return WorkerCallResult::Faulted("Worker request channel closed".to_string());
        };
        if tx.send(req).is_err() {
            return WorkerCallResult::Faulted("Worker request channel disconnected".to_string());
        }
        self.in_flight = true;

        match self.resp_rx.recv_timeout(timeout) {
            Ok(Ok(resp)) => {
                self.in_flight = false;
                self.consecutive_hang_blocks = 0;
                WorkerCallResult::Ok(resp)
            }
            Ok(Err(err)) => {
                self.in_flight = false;
                WorkerCallResult::Faulted(err.to_string())
            }
            Err(RecvTimeoutError::Timeout) => {
                self.consecutive_hang_blocks = self.consecutive_hang_blocks.saturating_add(1);
                WorkerCallResult::TimedOut {
                    consecutive: self.consecutive_hang_blocks,
                }
            }
            Err(RecvTimeoutError::Disconnected) => {
                self.in_flight = false;
                WorkerCallResult::Faulted("Worker IPC channel closed unexpectedly".to_string())
            }
        }
    }

    fn shutdown_graceful(&mut self) {
        if self.is_alive() && !self.in_flight {
            let _ = self.send_with_timeout(HostRequest::Shutdown, Duration::from_millis(400));
        }
        self.force_kill();
    }

    fn force_kill(&mut self) {
        self.req_tx = None;
        if self.is_alive() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        if let Some(handle) = self.io_thread.take() {
            let _ = handle.join();
        }
        self.in_flight = false;
    }
}

impl Drop for WorkerProcess {
    fn drop(&mut self) {
        self.force_kill();
    }
}

struct ManagedSlot {
    slot_id: String,
    worker_key: String,
    format: PluginFormat,
    path: String,
    plugin_id: String,
    name: String,
    vendor: String,
    is_instrument: bool,
    sample_rate: f64,
    max_frames: u32,
    shm: ShmAudioBuffer,
    latency_samples: u32,
    state_blob_sha256: Option<String>,
    cached_params: Vec<PluginParamInfo>,
    /// Parameter overrides set AFTER the most recent `save_slot_state_blob`.
    /// Cleared whenever `save_slot_state_blob` persists state to `BlobStore`, ensuring crash
    /// recovery genuinely restores saved state from `assets/blobs/<sha256>.bin`.
    param_overrides_since_save: BTreeMap<u32, f64>,
    crash_count: u32,
    consecutive_hang_blocks: u32,
    last_recovery_ms: Option<u64>,
    editor_open: bool,
    has_gui: bool,
}

impl ManagedSlot {
    fn runtime_info(&self) -> PluginSlotRuntimeInfo {
        PluginSlotRuntimeInfo {
            slot_id: self.slot_id.clone(),
            worker_key: self.worker_key.clone(),
            format: self.format,
            path: self.path.clone(),
            plugin_id: self.plugin_id.clone(),
            name: self.name.clone(),
            vendor: self.vendor.clone(),
            is_instrument: self.is_instrument,
            latency_samples: self.latency_samples,
            state_blob_sha256: self.state_blob_sha256.clone(),
            crash_count: self.crash_count,
            consecutive_hang_blocks: self.consecutive_hang_blocks,
            last_recovery_ms: self.last_recovery_ms,
            editor_open: self.editor_open,
            has_gui: self.has_gui,
            cached_params: self.cached_params.clone(),
        }
    }
}

/// Top-level DAW-side supervisor orchestrating isolated 64-bit CLAP, VST3, and Synthetic plugins.
pub struct PluginHostManager {
    workspace_root: PathBuf,
    cache_dir: PathBuf,
    host_exe_override: Option<PathBuf>,
    isolation_mode: IsolationMode,
    block_timeout: Duration,
    control_timeout: Duration,
    registry: PluginRegistry,
    quarantine: PluginQuarantine,
    workers: HashMap<String, WorkerProcess>,
    slots: HashMap<String, ManagedSlot>,
    total_crashes: u32,
    last_recovery_ms: Option<u64>,
}

impl PluginHostManager {
    /// Construct a new plugin supervisor storing cache/quarantine files under `<workspace_root>/.virgo-cache`.
    #[must_use]
    pub fn new(workspace_root: impl Into<PathBuf>, host_exe_override: Option<PathBuf>) -> Self {
        let workspace_root = workspace_root.into();
        let cache_dir = workspace_root.join(".virgo-cache");
        let mut registry = PluginRegistry::load(&cache_dir.join(REGISTRY_FILENAME));
        registry.with_builtin_synthetics();
        let quarantine = PluginQuarantine::load(&cache_dir.join(QUARANTINE_FILENAME));

        Self {
            workspace_root,
            cache_dir,
            host_exe_override,
            isolation_mode: IsolationMode::default(),
            block_timeout: Duration::from_millis(DEFAULT_BLOCK_TIMEOUT_MS),
            control_timeout: Duration::from_millis(DEFAULT_CONTROL_TIMEOUT_MS),
            registry,
            quarantine,
            workers: HashMap::new(),
            slots: HashMap::new(),
            total_crashes: 0,
            last_recovery_ms: None,
        }
    }

    pub fn set_isolation_mode(&mut self, mode: IsolationMode) {
        self.isolation_mode = mode;
    }

    #[must_use]
    pub const fn isolation_mode(&self) -> IsolationMode {
        self.isolation_mode
    }

    pub fn set_block_timeout(&mut self, timeout: Duration) {
        self.block_timeout = timeout.max(Duration::from_millis(1));
    }

    #[must_use]
    pub fn registry(&self) -> &PluginRegistry {
        &self.registry
    }

    #[must_use]
    pub fn quarantine(&self) -> &PluginQuarantine {
        &self.quarantine
    }

    /// Locate `virgo-plugin-host.exe` (override, next to current exe, parent `target/debug`, or workspace target dirs).
    pub fn locate_host_exe(&self) -> Result<PathBuf, PluginError> {
        let bin_name = if cfg!(windows) {
            "virgo-plugin-host.exe"
        } else {
            "virgo-plugin-host"
        };

        if let Some(ref custom) = self.host_exe_override {
            if custom.is_file() {
                return Ok(custom.clone());
            }
            return Err(PluginError::HostBinaryNotFound(format!(
                "Override path '{}' does not exist",
                custom.display()
            )));
        }

        let mut candidates = Vec::new();
        if let Ok(exe) = std::env::current_exe()
            && let Some(dir) = exe.parent()
        {
            candidates.push(dir.join(bin_name));
            if let Some(parent) = dir.parent() {
                // Cargo test binaries live under `target/<profile>/deps/`.
                candidates.push(parent.join(bin_name));
            }
        }
        candidates.push(self.workspace_root.join("target").join("debug").join(bin_name));
        candidates.push(self.workspace_root.join("target").join("release").join(bin_name));

        if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
            return Ok(found);
        }

        Err(PluginError::HostBinaryNotFound(format!(
            "Could not find '{bin_name}' near current executable or under '{}'",
            self.workspace_root.display()
        )))
    }

    /// Run parallel quarantine-aware scanning across system plugin directories plus `extra_dirs`.
    pub fn scan_all(&mut self, extra_dirs: &[PathBuf]) -> Result<ScanReport, PluginError> {
        let host_exe = self.locate_host_exe()?;
        let report = scan_plugins_parallel(
            &host_exe,
            extra_dirs,
            &self.cache_dir,
            DEFAULT_SCAN_TIMEOUT_SECS,
        )?;
        self.reload_scan_caches();
        Ok(report)
    }

    /// Scan only explicit directories (ideal for targeted folder scans or isolated tests).
    pub fn scan_dirs(
        &mut self,
        dirs: &[PathBuf],
        timeout_secs: u64,
    ) -> Result<ScanReport, PluginError> {
        let host_exe = self.locate_host_exe()?;
        let report = scan_dirs_parallel(&host_exe, dirs, &self.cache_dir, timeout_secs)?;
        self.reload_scan_caches();
        Ok(report)
    }

    fn reload_scan_caches(&mut self) {
        let mut reg = PluginRegistry::load(&self.cache_dir.join(REGISTRY_FILENAME));
        reg.with_builtin_synthetics();
        self.registry = reg;
        self.quarantine = PluginQuarantine::load(&self.cache_dir.join(QUARANTINE_FILENAME));
    }

    /// Load a plugin instance into an isolated worker process and optionally restore its state
    /// from `assets/blobs/<sha256>.bin`.
    #[allow(clippy::too_many_arguments)]
    pub fn load_slot(
        &mut self,
        slot_id: impl Into<String>,
        format: PluginFormat,
        path: impl Into<String>,
        plugin_id: impl Into<String>,
        sample_rate: f64,
        blob_store: impl AsRef<Path>,
        initial_blob_sha256: Option<String>,
    ) -> Result<PluginSlotRuntimeInfo, PluginError> {
        let slot_id = slot_id.into();
        if self.slots.contains_key(&slot_id) {
            return Err(PluginError::SlotAlreadyLoaded(slot_id));
        }

        let path = path.into();
        let plugin_id = plugin_id.into();
        let (name, vendor, is_instrument) = self
            .registry
            .find_by_id(&plugin_id)
            .map(|info| (info.name.clone(), info.vendor.clone(), info.is_instrument))
            .unwrap_or_else(|| (plugin_id.clone(), String::new(), false));

        let worker_key = compute_worker_key(self.isolation_mode, &slot_id, format, &path, &vendor);
        let max_frames = DEFAULT_MAX_FRAMES as u32;
        let shm = ShmAudioBuffer::create_temp(&format!("slot-{slot_id}"), DEFAULT_MAX_FRAMES)?;
        let shm_path = shm.path().to_string_lossy().to_string();

        self.ensure_worker(&worker_key)?;
        let inst_req = HostRequest::Instantiate {
            instance_id: slot_id.clone(),
            format,
            path: path.clone(),
            plugin_id: plugin_id.clone(),
            sample_rate,
            max_frames,
            shm_path,
        };

        let (latency_samples, mut params, has_gui) = match self.send_control(&worker_key, inst_req)?
        {
            HostResponse::Instantiated {
                latency_samples,
                params,
                has_gui,
                ..
            } => (latency_samples, params, has_gui),
            HostResponse::Error(msg) => return Err(PluginError::HostReturnedError(msg)),
            other => {
                return Err(PluginError::UnexpectedResponse(format!(
                    "Expected Instantiated, got {other:?}"
                )));
            }
        };

        if let Some(ref sha) = initial_blob_sha256 {
            let bytes = load_blob(blob_store.as_ref(), sha)?;
            match self.send_control(
                &worker_key,
                HostRequest::LoadState {
                    instance_id: slot_id.clone(),
                    state_bytes: bytes,
                },
            )? {
                HostResponse::Ok => {}
                HostResponse::Error(msg) => return Err(PluginError::HostReturnedError(msg)),
                other => {
                    return Err(PluginError::UnexpectedResponse(format!(
                        "Expected Ok after LoadState, got {other:?}"
                    )));
                }
            }
            if let Ok(HostResponse::Params { params: refreshed }) = self.send_control(
                &worker_key,
                HostRequest::GetParams {
                    instance_id: slot_id.clone(),
                },
            ) {
                params = refreshed;
            }
        }

        let managed = ManagedSlot {
            slot_id: slot_id.clone(),
            worker_key,
            format,
            path,
            plugin_id,
            name,
            vendor,
            is_instrument,
            sample_rate,
            max_frames,
            shm,
            latency_samples,
            state_blob_sha256: initial_blob_sha256,
            cached_params: params,
            param_overrides_since_save: BTreeMap::new(),
            crash_count: 0,
            consecutive_hang_blocks: 0,
            last_recovery_ms: None,
            editor_open: false,
            has_gui,
        };
        let info = managed.runtime_info();
        self.slots.insert(slot_id, managed);
        Ok(info)
    }

    /// Convenience helper bridging directly from a serialized [`virgo_model::PluginSlot`].
    pub fn load_from_model_slot(
        &mut self,
        model_slot: &PluginSlot,
        path: impl Into<String>,
        sample_rate: f64,
        blob_store: impl AsRef<Path>,
    ) -> Result<PluginSlotRuntimeInfo, PluginError> {
        let format = PluginFormat::from_format_str(&model_slot.format)
            .ok_or_else(|| PluginError::UnsupportedFormat(model_slot.format.clone()))?;
        self.load_slot(
            model_slot.id.clone(),
            format,
            path,
            model_slot.plugin_id.clone(),
            sample_rate,
            blob_store,
            model_slot.state_blob_sha256.clone(),
        )
    }

    /// Process a stereo block (+ optional sidechain + MIDI events) through an isolated slot.
    ///
    /// On worker crash, broken pipe, or 32 consecutive watchdog timeout blocks, outputs clean
    /// bypass/silence for the interrupted block, respawns a fresh `virgo-plugin-host.exe`,
    /// reloads the exact SHA-256 preset blob from `blob_store`, re-applies any unsaved parameter
    /// overrides, and records crash/recovery telemetry.
    #[allow(clippy::too_many_arguments)]
    pub fn process_slot(
        &mut self,
        slot_id: &str,
        in_l: &[f32],
        in_r: &[f32],
        sidechain: Option<(&[f32], &[f32])>,
        out_l: &mut [f32],
        out_r: &mut [f32],
        bpm: f64,
        sample_pos: u64,
        midi_events: &[PluginMidiEvent],
        blob_store: impl AsRef<Path>,
    ) -> Result<ProcessSlotOutcome, PluginError> {
        self.process_slot_with_params(
            slot_id,
            in_l,
            in_r,
            sidechain,
            out_l,
            out_r,
            bpm,
            sample_pos,
            midi_events,
            &[],
            blob_store,
        )
    }

    /// Variant of [`Self::process_slot`] supporting per-block sample-accurate parameter automation.
    #[allow(clippy::too_many_arguments)]
    pub fn process_slot_with_params(
        &mut self,
        slot_id: &str,
        in_l: &[f32],
        in_r: &[f32],
        sidechain: Option<(&[f32], &[f32])>,
        out_l: &mut [f32],
        out_r: &mut [f32],
        bpm: f64,
        sample_pos: u64,
        midi_events: &[PluginMidiEvent],
        param_changes: &[ParamChangeEvent],
        blob_store: impl AsRef<Path>,
    ) -> Result<ProcessSlotOutcome, PluginError> {
        if in_l.len() != in_r.len() {
            return Err(PluginError::InvalidBufferLength {
                left: in_l.len(),
                right: in_r.len(),
            });
        }
        let frames = in_l.len();
        if out_l.len() < frames || out_r.len() < frames {
            return Err(PluginError::InvalidBufferLength {
                left: out_l.len(),
                right: out_r.len(),
            });
        }

        let (worker_key, is_instrument) = {
            let slot = self
                .slots
                .get_mut(slot_id)
                .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?;
            slot.shm.write_inputs(in_l, in_r)?;
            slot.shm.write_sidechain(sidechain)?;
            for pc in param_changes {
                slot.param_overrides_since_save
                    .insert(pc.param_id, pc.value);
            }
            (slot.worker_key.clone(), slot.is_instrument)
        };

        let needs_immediate_recovery = match self.workers.get_mut(&worker_key) {
            Some(worker) => !worker.is_alive(),
            None => true,
        };
        if needs_immediate_recovery {
            write_safe_fallback(is_instrument, in_l, in_r, out_l, out_r);
            let recovery_ms = self.recover_worker(&worker_key, blob_store.as_ref())?;
            let latency_samples = self
                .slots
                .get(slot_id)
                .map_or(0, |s| s.latency_samples);
            return Ok(ProcessSlotOutcome {
                latency_samples,
                bypassed: true,
                recovered: true,
                recovery_ms: Some(recovery_ms),
            });
        }

        let req = HostRequest::ProcessBlock {
            instance_id: slot_id.to_string(),
            num_frames: frames as u32,
            sample_pos,
            bpm,
            is_playing: true,
            midi_events: midi_events.to_vec(),
            param_changes: param_changes.to_vec(),
        };

        let timeout = self.block_timeout;
        let call_res = match self.workers.get_mut(&worker_key) {
            Some(worker) => worker.send_with_timeout(req, timeout),
            None => WorkerCallResult::Faulted("Worker missing".to_string()),
        };

        match call_res {
            WorkerCallResult::Ok(HostResponse::Processed { latency_samples }) => {
                let slot = self
                    .slots
                    .get_mut(slot_id)
                    .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?;
                slot.latency_samples = latency_samples;
                slot.consecutive_hang_blocks = 0;
                slot.shm.read_outputs(out_l, out_r)?;
                Ok(ProcessSlotOutcome {
                    latency_samples,
                    bypassed: false,
                    recovered: false,
                    recovery_ms: None,
                })
            }
            WorkerCallResult::TimedOut { consecutive } => {
                write_safe_fallback(is_instrument, in_l, in_r, out_l, out_r);
                if let Some(slot) = self.slots.get_mut(slot_id) {
                    slot.consecutive_hang_blocks = consecutive;
                }
                if consecutive >= WATCHDOG_MAX_HANG_BLOCKS {
                    let recovery_ms = self.recover_worker(&worker_key, blob_store.as_ref())?;
                    let latency_samples = self
                        .slots
                        .get(slot_id)
                        .map_or(0, |s| s.latency_samples);
                    Ok(ProcessSlotOutcome {
                        latency_samples,
                        bypassed: true,
                        recovered: true,
                        recovery_ms: Some(recovery_ms),
                    })
                } else {
                    let latency_samples = self
                        .slots
                        .get(slot_id)
                        .map_or(0, |s| s.latency_samples);
                    Ok(ProcessSlotOutcome {
                        latency_samples,
                        bypassed: true,
                        recovered: false,
                        recovery_ms: None,
                    })
                }
            }
            WorkerCallResult::Faulted(_) => {
                write_safe_fallback(is_instrument, in_l, in_r, out_l, out_r);
                let recovery_ms = self.recover_worker(&worker_key, blob_store.as_ref())?;
                let latency_samples = self
                    .slots
                    .get(slot_id)
                    .map_or(0, |s| s.latency_samples);
                Ok(ProcessSlotOutcome {
                    latency_samples,
                    bypassed: true,
                    recovered: true,
                    recovery_ms: Some(recovery_ms),
                })
            }
            WorkerCallResult::Ok(HostResponse::Error(msg)) => {
                let worker_dead = self
                    .workers
                    .get_mut(&worker_key)
                    .is_none_or(|w| !w.is_alive());
                if worker_dead {
                    write_safe_fallback(is_instrument, in_l, in_r, out_l, out_r);
                    let recovery_ms = self.recover_worker(&worker_key, blob_store.as_ref())?;
                    let latency_samples = self
                        .slots
                        .get(slot_id)
                        .map_or(0, |s| s.latency_samples);
                    Ok(ProcessSlotOutcome {
                        latency_samples,
                        bypassed: true,
                        recovered: true,
                        recovery_ms: Some(recovery_ms),
                    })
                } else {
                    Err(PluginError::HostReturnedError(msg))
                }
            }
            WorkerCallResult::Ok(other) => Err(PluginError::UnexpectedResponse(format!(
                "Expected Processed, got {other:?}"
            ))),
        }
    }

    /// Query live parameters from the isolated plugin instance (and refresh cached values).
    pub fn get_params(&mut self, slot_id: &str) -> Result<Vec<PluginParamInfo>, PluginError> {
        let worker_key = self
            .slots
            .get(slot_id)
            .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?
            .worker_key
            .clone();

        match self.send_control(
            &worker_key,
            HostRequest::GetParams {
                instance_id: slot_id.to_string(),
            },
        )? {
            HostResponse::Params { params } => {
                if let Some(slot) = self.slots.get_mut(slot_id) {
                    slot.cached_params = params.clone();
                }
                Ok(params)
            }
            HostResponse::Error(msg) => Err(PluginError::HostReturnedError(msg)),
            other => Err(PluginError::UnexpectedResponse(format!(
                "Expected Params, got {other:?}"
            ))),
        }
    }

    /// Set a single parameter on an isolated plugin instance and cache the override.
    pub fn set_param(
        &mut self,
        slot_id: &str,
        param_id: u32,
        value: f64,
    ) -> Result<(), PluginError> {
        let worker_key = self
            .slots
            .get(slot_id)
            .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?
            .worker_key
            .clone();

        match self.send_control(
            &worker_key,
            HostRequest::SetParam {
                instance_id: slot_id.to_string(),
                param_id,
                value,
            },
        )? {
            HostResponse::Ok => {
                if let Some(slot) = self.slots.get_mut(slot_id) {
                    slot.param_overrides_since_save.insert(param_id, value);
                    if let Some(p) = slot.cached_params.iter_mut().find(|p| p.id == param_id) {
                        p.value = value;
                    }
                }
                Ok(())
            }
            HostResponse::Error(msg) => Err(PluginError::HostReturnedError(msg)),
            other => Err(PluginError::UnexpectedResponse(format!(
                "Expected Ok after SetParam, got {other:?}"
            ))),
        }
    }

    /// Snapshot the plugin's opaque binary preset state and store it content-addressed in
    /// `assets/blobs/<sha256>.bin`, returning the 64-char SHA-256 hex digest.
    pub fn save_slot_state_blob(
        &mut self,
        slot_id: &str,
        blob_store: impl AsRef<Path>,
    ) -> Result<String, PluginError> {
        let worker_key = self
            .slots
            .get(slot_id)
            .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?
            .worker_key
            .clone();

        let bytes = match self.send_control(
            &worker_key,
            HostRequest::SaveState {
                instance_id: slot_id.to_string(),
            },
        )? {
            HostResponse::StateBytes { bytes } => bytes,
            HostResponse::Error(msg) => return Err(PluginError::HostReturnedError(msg)),
            other => {
                return Err(PluginError::UnexpectedResponse(format!(
                    "Expected StateBytes, got {other:?}"
                )));
            }
        };

        let sha256 = store_blob(blob_store.as_ref(), &bytes)?;
        if let Some(slot) = self.slots.get_mut(slot_id) {
            slot.state_blob_sha256 = Some(sha256.clone());
            // State is now durably captured in the SHA-256 blob; clear post-save overrides so
            // crash recovery genuinely recalls this exact binary blob.
            slot.param_overrides_since_save.clear();
        }
        Ok(sha256)
    }

    /// Save a slot's opaque binary state into `blob_store` and update [`virgo_model::PluginSlot::state_blob_sha256`].
    pub fn sync_to_model_slot(
        &mut self,
        slot_id: &str,
        model_slot: &mut PluginSlot,
        blob_store: impl AsRef<Path>,
    ) -> Result<String, PluginError> {
        let sha256 = self.save_slot_state_blob(slot_id, blob_store)?;
        model_slot.state_blob_sha256 = Some(sha256.clone());
        Ok(sha256)
    }

    /// Open the plugin's native floating Win32 GUI window inside the isolated worker process.
    pub fn open_editor(
        &mut self,
        slot_id: &str,
        title: impl Into<String>,
    ) -> Result<(u32, u32), PluginError> {
        let worker_key = self
            .slots
            .get(slot_id)
            .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?
            .worker_key
            .clone();

        match self.send_control(
            &worker_key,
            HostRequest::OpenEditor {
                instance_id: slot_id.to_string(),
                title: title.into(),
            },
        )? {
            HostResponse::EditorState {
                open,
                width,
                height,
            } => {
                if let Some(slot) = self.slots.get_mut(slot_id) {
                    slot.editor_open = open;
                }
                Ok((width, height))
            }
            HostResponse::Error(msg) => Err(PluginError::HostReturnedError(msg)),
            other => Err(PluginError::UnexpectedResponse(format!(
                "Expected EditorState, got {other:?}"
            ))),
        }
    }

    /// Close the plugin's floating Win32 GUI window.
    pub fn close_editor(&mut self, slot_id: &str) -> Result<(), PluginError> {
        let worker_key = self
            .slots
            .get(slot_id)
            .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?
            .worker_key
            .clone();

        match self.send_control(
            &worker_key,
            HostRequest::CloseEditor {
                instance_id: slot_id.to_string(),
            },
        )? {
            HostResponse::EditorState { .. } | HostResponse::Ok => {
                if let Some(slot) = self.slots.get_mut(slot_id) {
                    slot.editor_open = false;
                }
                Ok(())
            }
            HostResponse::Error(msg) => Err(PluginError::HostReturnedError(msg)),
            other => Err(PluginError::UnexpectedResponse(format!(
                "Expected EditorState/Ok, got {other:?}"
            ))),
        }
    }

    /// Trigger a deliberate non-zero worker process termination on `virgo.synthetic.crash_test`
    /// to test real out-of-process crash isolation and `< 1.5 s` state recovery.
    pub fn trigger_test_crash(&mut self, slot_id: &str) -> Result<(), PluginError> {
        let worker_key = self
            .slots
            .get(slot_id)
            .ok_or_else(|| PluginError::SlotNotFound(slot_id.to_string()))?
            .worker_key
            .clone();

        let Some(worker) = self.workers.get_mut(&worker_key) else {
            return Err(PluginError::WorkerSpawnFailed(
                "Worker is not running".to_string(),
            ));
        };

        let call_res = worker.send_with_timeout(
            HostRequest::TriggerSyntheticCrash {
                instance_id: slot_id.to_string(),
            },
            Duration::from_secs(2),
        );
        match call_res {
            WorkerCallResult::Faulted(_) => {
                // Expected: worker terminated abruptly with exit code 99, closing the pipe.
                let deadline = Instant::now() + Duration::from_secs(1);
                while worker.is_alive() && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(5));
                }
                Ok(())
            }
            WorkerCallResult::Ok(HostResponse::Error(msg)) => {
                Err(PluginError::HostReturnedError(msg))
            }
            WorkerCallResult::TimedOut { .. } => Err(PluginError::WorkerTimeout(
                "Worker did not terminate after TriggerSyntheticCrash".to_string(),
            )),
            WorkerCallResult::Ok(other) => Err(PluginError::UnexpectedResponse(format!(
                "Expected pipe break on crash, got {other:?}"
            ))),
        }
    }

    /// Unload a plugin slot and shut down its worker if no other slots share that worker.
    pub fn unload_slot(&mut self, slot_id: &str) -> Result<(), PluginError> {
        let Some(slot) = self.slots.remove(slot_id) else {
            return Err(PluginError::SlotNotFound(slot_id.to_string()));
        };
        let worker_key = slot.worker_key;
        if let Some(worker) = self.workers.get_mut(&worker_key)
            && worker.is_alive()
        {
            let _ = worker.send_with_timeout(
                HostRequest::Destroy {
                    instance_id: slot_id.to_string(),
                },
                self.control_timeout,
            );
        }
        let still_used = self.slots.values().any(|s| s.worker_key == worker_key);
        if !still_used && let Some(mut worker) = self.workers.remove(&worker_key) {
            worker.shutdown_graceful();
        }
        Ok(())
    }

    /// Current worker OS PID hosting `slot_id`, if alive (useful for verifying process respawn).
    #[must_use]
    pub fn worker_pid_for_slot(&self, slot_id: &str) -> Option<u32> {
        let slot = self.slots.get(slot_id)?;
        self.workers.get(&slot.worker_key).map(|w| w.pid)
    }

    #[must_use]
    pub fn slot_info(&self, slot_id: &str) -> Option<PluginSlotRuntimeInfo> {
        self.slots.get(slot_id).map(ManagedSlot::runtime_info)
    }

    #[must_use]
    pub fn stats(&self) -> PluginSupervisorStats {
        let mut slots: Vec<PluginSlotRuntimeInfo> =
            self.slots.values().map(ManagedSlot::runtime_info).collect();
        slots.sort_by(|a, b| a.slot_id.cmp(&b.slot_id));
        PluginSupervisorStats {
            isolation_mode: self.isolation_mode,
            active_workers: self.workers.len(),
            loaded_slots: self.slots.len(),
            total_crashes: self.total_crashes,
            last_recovery_ms: self.last_recovery_ms,
            slots,
        }
    }

    /// Gracefully shut down all running worker processes and release all slots/SHM files.
    pub fn shutdown_all(&mut self) {
        for (_, mut worker) in self.workers.drain() {
            worker.shutdown_graceful();
        }
        self.slots.clear();
    }

    fn ensure_worker(&mut self, worker_key: &str) -> Result<(), PluginError> {
        if let Some(existing) = self.workers.get_mut(worker_key)
            && existing.is_alive()
        {
            return Ok(());
        }
        if let Some(mut dead) = self.workers.remove(worker_key) {
            dead.force_kill();
        }
        let host_exe = self.locate_host_exe()?;
        let worker = WorkerProcess::spawn(&host_exe)?;
        self.workers.insert(worker_key.to_string(), worker);
        Ok(())
    }

    fn send_control(
        &mut self,
        worker_key: &str,
        req: HostRequest,
    ) -> Result<HostResponse, PluginError> {
        let timeout = self.control_timeout;
        let worker = self.workers.get_mut(worker_key).ok_or_else(|| {
            PluginError::WorkerSpawnFailed(format!("No active worker for key '{worker_key}'"))
        })?;
        match worker.send_with_timeout(req, timeout) {
            WorkerCallResult::Ok(resp) => Ok(resp),
            WorkerCallResult::TimedOut { .. } => Err(PluginError::WorkerTimeout(format!(
                "Control request timed out on worker '{worker_key}'"
            ))),
            WorkerCallResult::Faulted(err) => Err(PluginError::WorkerSpawnFailed(format!(
                "Worker '{worker_key}' faulted during control request: {err}"
            ))),
        }
    }

    fn recover_worker(
        &mut self,
        worker_key: &str,
        blob_store_dir: &Path,
    ) -> Result<u64, PluginError> {
        let started = Instant::now();

        if let Some(mut dead) = self.workers.remove(worker_key) {
            dead.force_kill();
        }

        let host_exe = self.locate_host_exe()?;
        let mut fresh_worker = WorkerProcess::spawn(&host_exe)?;

        let affected_slot_ids: Vec<String> = self
            .slots
            .values()
            .filter(|s| s.worker_key == worker_key)
            .map(|s| s.slot_id.clone())
            .collect();

        for sid in &affected_slot_ids {
            let Some(slot) = self.slots.get_mut(sid) else {
                continue;
            };
            let inst_req = HostRequest::Instantiate {
                instance_id: slot.slot_id.clone(),
                format: slot.format,
                path: slot.path.clone(),
                plugin_id: slot.plugin_id.clone(),
                sample_rate: slot.sample_rate,
                max_frames: slot.max_frames,
                shm_path: slot.shm.path().to_string_lossy().to_string(),
            };
            match fresh_worker.send_with_timeout(inst_req, self.control_timeout) {
                WorkerCallResult::Ok(HostResponse::Instantiated {
                    latency_samples,
                    params,
                    has_gui,
                    ..
                }) => {
                    slot.latency_samples = latency_samples;
                    slot.cached_params = params;
                    slot.has_gui = has_gui;
                }
                WorkerCallResult::Ok(HostResponse::Error(msg)) => {
                    return Err(PluginError::HostReturnedError(msg));
                }
                WorkerCallResult::TimedOut { .. } => {
                    return Err(PluginError::WorkerTimeout(
                        "Timed out re-instantiating slot during recovery".to_string(),
                    ));
                }
                WorkerCallResult::Faulted(err) => {
                    return Err(PluginError::WorkerSpawnFailed(err));
                }
                WorkerCallResult::Ok(other) => {
                    return Err(PluginError::UnexpectedResponse(format!(
                        "Expected Instantiated during recovery, got {other:?}"
                    )));
                }
            }

            if let Some(ref sha) = slot.state_blob_sha256 {
                let state_bytes = load_blob(blob_store_dir, sha)?;
                match fresh_worker.send_with_timeout(
                    HostRequest::LoadState {
                        instance_id: slot.slot_id.clone(),
                        state_bytes,
                    },
                    self.control_timeout,
                ) {
                    WorkerCallResult::Ok(HostResponse::Ok) => {}
                    WorkerCallResult::Ok(HostResponse::Error(msg)) => {
                        return Err(PluginError::HostReturnedError(msg));
                    }
                    WorkerCallResult::TimedOut { .. } => {
                        return Err(PluginError::WorkerTimeout(
                            "Timed out loading state blob during recovery".to_string(),
                        ));
                    }
                    WorkerCallResult::Faulted(err) => {
                        return Err(PluginError::WorkerSpawnFailed(err));
                    }
                    WorkerCallResult::Ok(other) => {
                        return Err(PluginError::UnexpectedResponse(format!(
                            "Expected Ok after LoadState during recovery, got {other:?}"
                        )));
                    }
                }
            }

            for (&param_id, &value) in &slot.param_overrides_since_save {
                let _ = fresh_worker.send_with_timeout(
                    HostRequest::SetParam {
                        instance_id: slot.slot_id.clone(),
                        param_id,
                        value,
                    },
                    self.control_timeout,
                );
            }

            if let WorkerCallResult::Ok(HostResponse::Params { params }) = fresh_worker
                .send_with_timeout(
                    HostRequest::GetParams {
                        instance_id: slot.slot_id.clone(),
                    },
                    self.control_timeout,
                )
            {
                slot.cached_params = params;
            }
        }

        let elapsed_ms = started.elapsed().as_millis() as u64;
        for sid in &affected_slot_ids {
            if let Some(slot) = self.slots.get_mut(sid) {
                slot.crash_count = slot.crash_count.saturating_add(1);
                slot.consecutive_hang_blocks = 0;
                slot.last_recovery_ms = Some(elapsed_ms);
                slot.editor_open = false;
            }
        }
        self.total_crashes = self.total_crashes.saturating_add(1);
        self.last_recovery_ms = Some(elapsed_ms);
        self.workers.insert(worker_key.to_string(), fresh_worker);
        Ok(elapsed_ms)
    }
}

impl Drop for PluginHostManager {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

fn compute_worker_key(
    mode: IsolationMode,
    slot_id: &str,
    format: PluginFormat,
    path: &str,
    vendor: &str,
) -> String {
    match mode {
        IsolationMode::ByBinary => {
            let norm = if cfg!(windows) {
                path.trim().replace('/', "\\").to_ascii_lowercase()
            } else {
                path.trim().to_string()
            };
            format!("bin:{}:{norm}", format.as_str())
        }
        IsolationMode::ByVendor => {
            let v = if vendor.trim().is_empty() {
                path.trim()
            } else {
                vendor.trim()
            };
            format!("vendor:{}:{}", format.as_str(), v.to_ascii_lowercase())
        }
        IsolationMode::PerInstance => format!("inst:{slot_id}"),
    }
}

fn write_safe_fallback(
    is_instrument: bool,
    in_l: &[f32],
    in_r: &[f32],
    out_l: &mut [f32],
    out_r: &mut [f32],
) {
    let n = in_l.len();
    if is_instrument {
        out_l[..n].fill(0.0);
        out_r[..n].fill(0.0);
    } else {
        out_l[..n].copy_from_slice(in_l);
        out_r[..n].copy_from_slice(in_r);
    }
}
