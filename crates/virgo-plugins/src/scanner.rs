//! Parallel out-of-process 64-bit CLAP & VST3 plugin discovery, VST3 `moduleinfo.json`
//! fast-path scanning, persistent JSON registry, and 24-hour crash/hang quarantine.

use crate::error::PluginError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration as StdDuration, Instant};
use virgo_ipc::{PluginFormat, ScannedPluginInfo};
use virgo_project::write_atomic;

/// Default per-plugin subprocess scan timeout (60 seconds).
pub const DEFAULT_SCAN_TIMEOUT_SECS: u64 = 60;
/// Duration a crashing or hanging plugin binary stays quarantined (24 hours).
pub const QUARANTINE_HOURS: i64 = 24;
/// Maximum concurrent out-of-process scan worker threads.
pub const MAX_PARALLEL_SCAN_WORKERS: usize = 4;

pub const QUARANTINE_FILENAME: &str = "plugin-quarantine.json";
pub const REGISTRY_FILENAME: &str = "plugin-registry.json";

const AUDIO_MODULE_CATEGORY: &str = "Audio Module Class";

/// Standard 64-bit CLAP and VST3 system plugin directories.
#[must_use]
pub fn default_plugin_search_dirs() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        vec![
            PathBuf::from(r"C:\Program Files\Common Files\CLAP"),
            PathBuf::from(r"C:\Program Files\Common Files\VST3"),
        ]
    }
    #[cfg(target_os = "macos")]
    {
        vec![
            PathBuf::from("/Library/Audio/Plug-Ins/CLAP"),
            PathBuf::from("/Library/Audio/Plug-Ins/VST3"),
        ]
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        vec![
            PathBuf::from("/usr/lib/clap"),
            PathBuf::from("/usr/local/lib/clap"),
            PathBuf::from("/usr/lib/vst3"),
            PathBuf::from("/usr/local/lib/vst3"),
        ]
    }
}

/// Descriptors for the built-in synthetic test plugins hosted via `virgo-plugin-host`.
#[must_use]
pub fn builtin_synthetic_plugins() -> Vec<ScannedPluginInfo> {
    vec![
        ScannedPluginInfo {
            id: "virgo.synthetic.gain".to_string(),
            name: "Virgo Synthetic Gain".to_string(),
            vendor: "Virgo Studio".to_string(),
            version: "2.0.0".to_string(),
            format: PluginFormat::Synthetic,
            path: "builtin://virgo.synthetic.gain".to_string(),
            is_instrument: false,
            has_gui: false,
            features: vec![
                "audio-effect".to_string(),
                "utility".to_string(),
                "stereo".to_string(),
            ],
            description: "Deterministic stereo gain, pan, sidechain ducking, and soft-clip processor"
                .to_string(),
        },
        ScannedPluginInfo {
            id: "virgo.synthetic.sine_synth".to_string(),
            name: "Virgo Synthetic Sine Synth".to_string(),
            vendor: "Virgo Studio".to_string(),
            version: "2.0.0".to_string(),
            format: PluginFormat::Synthetic,
            path: "builtin://virgo.synthetic.sine_synth".to_string(),
            is_instrument: true,
            has_gui: false,
            features: vec![
                "instrument".to_string(),
                "synthesizer".to_string(),
                "stereo".to_string(),
            ],
            description: "Deterministic polyphonic MIDI sine synthesizer".to_string(),
        },
        ScannedPluginInfo {
            id: "virgo.synthetic.crash_test".to_string(),
            name: "Virgo Synthetic Crash Test".to_string(),
            vendor: "Virgo Studio".to_string(),
            version: "2.0.0".to_string(),
            format: PluginFormat::Synthetic,
            path: "builtin://virgo.synthetic.crash_test".to_string(),
            is_instrument: false,
            has_gui: false,
            features: vec![
                "audio-effect".to_string(),
                "diagnostic".to_string(),
                "stereo".to_string(),
            ],
            description:
                "Gain processor supporting TriggerSyntheticCrash for crash-recovery testing"
                    .to_string(),
        },
    ]
}

/// Record of a plugin binary quarantined after crashing or timing out during scan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuarantineEntry {
    pub path: String,
    pub reason: String,
    pub quarantined_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

/// Persisted 24-hour crash/hang quarantine list (`plugin-quarantine.json`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PluginQuarantine {
    #[serde(default)]
    entries: Vec<QuarantineEntry>,
}

impl PluginQuarantine {
    /// Load quarantine list from disk, returning empty quarantine if missing or unreadable.
    #[must_use]
    pub fn load(path: &Path) -> Self {
        let Ok(raw) = fs::read_to_string(path) else {
            return Self::default();
        };
        let mut parsed: Self = serde_json::from_str(&raw).unwrap_or_default();
        parsed.prune_expired();
        parsed
    }

    /// Persist quarantine list atomically to `path`.
    pub fn save(&self, path: &Path) -> Result<(), PluginError> {
        let bytes = serde_json::to_vec_pretty(self)?;
        write_atomic(path, &bytes)?;
        Ok(())
    }

    /// Check whether `plugin_path` is actively quarantined (not yet expired).
    #[must_use]
    pub fn is_quarantined(&self, plugin_path: &Path) -> bool {
        let key = normalize_path_key(plugin_path);
        let now = Utc::now();
        self.entries
            .iter()
            .any(|e| normalize_str_key(&e.path) == key && now < e.expires_at)
    }

    /// Quarantine `plugin_path` for 24 hours from now.
    pub fn quarantine(&mut self, plugin_path: &Path, reason: impl Into<String>) -> QuarantineEntry {
        self.quarantine_for_hours(plugin_path, reason, QUARANTINE_HOURS)
    }

    /// Quarantine `plugin_path` for `hours` hours (helper for testing/custom expiry).
    pub fn quarantine_for_hours(
        &mut self,
        plugin_path: &Path,
        reason: impl Into<String>,
        hours: i64,
    ) -> QuarantineEntry {
        let now = Utc::now();
        let entry = QuarantineEntry {
            path: plugin_path.to_string_lossy().to_string(),
            reason: reason.into(),
            quarantined_at: now,
            expires_at: now + Duration::hours(hours),
        };
        let key = normalize_path_key(plugin_path);
        self.entries.retain(|e| normalize_str_key(&e.path) != key);
        self.entries.push(entry.clone());
        entry
    }

    /// Remove entries whose 24-hour quarantine window has elapsed.
    pub fn prune_expired(&mut self) {
        let now = Utc::now();
        self.entries.retain(|e| now < e.expires_at);
    }

    #[must_use]
    pub fn entries(&self) -> &[QuarantineEntry] {
        &self.entries
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

/// Persisted discovered plugin registry (`plugin-registry.json`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PluginRegistry {
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub plugins: Vec<ScannedPluginInfo>,
}

impl PluginRegistry {
    #[must_use]
    pub fn load(path: &Path) -> Self {
        let Ok(raw) = fs::read_to_string(path) else {
            return Self::default();
        };
        serde_json::from_str(&raw).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), PluginError> {
        let bytes = serde_json::to_vec_pretty(self)?;
        write_atomic(path, &bytes)?;
        Ok(())
    }

    /// Ensure built-in synthetic test plugins are included in the registry.
    pub fn with_builtin_synthetics(&mut self) {
        for synth in builtin_synthetic_plugins() {
            if !self
                .plugins
                .iter()
                .any(|p| p.id == synth.id && p.format == PluginFormat::Synthetic)
            {
                self.plugins.push(synth);
            }
        }
    }

    #[must_use]
    pub fn find_by_id(&self, plugin_id: &str) -> Option<&ScannedPluginInfo> {
        self.plugins.iter().find(|p| p.id == plugin_id)
    }

    #[must_use]
    pub fn plugins(&self) -> &[ScannedPluginInfo] {
        &self.plugins
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.plugins.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.plugins.is_empty()
    }
}

/// Summary returned by parallel scanning runs.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScanReport {
    pub plugins: Vec<ScannedPluginInfo>,
    pub quarantined: Vec<QuarantineEntry>,
    pub skipped_quarantined: usize,
    pub fast_path_hits: usize,
}

/// Pure-Rust fast-path parser for VST3 `Contents/Resources/moduleinfo.json` (zero DLL loading).
#[must_use]
pub fn parse_vst3_moduleinfo_fast(bundle_path: &Path) -> Option<Vec<ScannedPluginInfo>> {
    let candidates = [
        bundle_path
            .join("Contents")
            .join("Resources")
            .join("moduleinfo.json"),
        bundle_path.join("moduleinfo.json"),
    ];
    let info_path = candidates.into_iter().find(|p| p.is_file())?;
    let raw = fs::read_to_string(&info_path).ok()?;
    let cleaned = strip_trailing_json_commas(&raw);
    let root: Value = serde_json::from_str(&cleaned).ok()?;

    let factory_vendor = root
        .get("Factory Info")
        .and_then(|v| v.get("Vendor"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let classes = root.get("Classes")?.as_array()?;
    let path_str = bundle_path.to_string_lossy().to_string();
    let mut plugins = Vec::new();

    for cls in classes {
        let category = cls
            .get("Category")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if category != AUDIO_MODULE_CATEGORY {
            continue;
        }
        let Some(cid) = cls.get("CID").and_then(Value::as_str) else {
            continue;
        };
        let cid_clean = cid.trim().to_ascii_uppercase();
        if cid_clean.is_empty() {
            continue;
        }
        let name = cls
            .get("Name")
            .and_then(Value::as_str)
            .unwrap_or(&cid_clean)
            .to_string();
        let vendor = cls
            .get("Vendor")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| factory_vendor.clone());
        let version = cls
            .get("Version")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let features: Vec<String> = cls
            .get("Sub Categories")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let is_instrument = features.iter().any(|f| {
            let lower = f.to_ascii_lowercase();
            lower.contains("instrument") || lower.contains("synth")
        });

        plugins.push(ScannedPluginInfo {
            id: cid_clean,
            name,
            vendor,
            version,
            format: PluginFormat::Vst3,
            path: path_str.clone(),
            is_instrument,
            has_gui: true,
            description: features.join(", "),
            features,
        });
    }

    if plugins.is_empty() {
        None
    } else {
        Some(plugins)
    }
}

/// Recursively discover `.clap` and `.vst3` bundles/files across `search_dirs` without
/// descending into bundle internals.
#[must_use]
pub fn discover_plugin_candidates(search_dirs: &[PathBuf]) -> Vec<(PathBuf, PluginFormat)> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();

    for dir in search_dirs {
        if !dir.exists() {
            continue;
        }
        walk_dir(dir, &mut found, &mut seen);
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

fn walk_dir(
    dir: &Path,
    out: &mut Vec<(PathBuf, PluginFormat)>,
    seen: &mut HashSet<String>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if ext.eq_ignore_ascii_case("clap") {
                let key = normalize_path_key(&path);
                if seen.insert(key) {
                    out.push((path, PluginFormat::Clap));
                }
                continue;
            }
            if ext.eq_ignore_ascii_case("vst3") {
                let key = normalize_path_key(&path);
                if seen.insert(key) {
                    out.push((path, PluginFormat::Vst3));
                }
                continue;
            }
        }
        if path.is_dir() {
            walk_dir(&path, out, seen);
        }
    }
}

/// Scan default system CLAP/VST3 directories plus `extra_dirs` using up to 4 parallel workers,
/// honoring and persisting the 24-hour quarantine and plugin registry inside `cache_dir`.
pub fn scan_plugins_parallel(
    host_exe: &Path,
    extra_dirs: &[PathBuf],
    cache_dir: &Path,
    timeout_secs: u64,
) -> Result<ScanReport, PluginError> {
    let mut dirs = default_plugin_search_dirs();
    for extra in extra_dirs {
        if !dirs.contains(extra) {
            dirs.push(extra.clone());
        }
    }
    scan_dirs_parallel(host_exe, &dirs, cache_dir, timeout_secs)
}

/// Scan only the explicitly specified `search_dirs` using bounded parallel worker threads (up to 4).
pub fn scan_dirs_parallel(
    host_exe: &Path,
    search_dirs: &[PathBuf],
    cache_dir: &Path,
    timeout_secs: u64,
) -> Result<ScanReport, PluginError> {
    fs::create_dir_all(cache_dir)?;
    let quarantine_path = cache_dir.join(QUARANTINE_FILENAME);
    let registry_path = cache_dir.join(REGISTRY_FILENAME);

    let mut quarantine = PluginQuarantine::load(&quarantine_path);
    quarantine.prune_expired();

    let candidates = discover_plugin_candidates(search_dirs);
    let mut to_scan = VecDeque::new();
    let mut skipped_quarantined = 0usize;
    let mut fast_path_hits = 0usize;
    let mut discovered_plugins = Vec::new();

    for (path, format) in candidates {
        if quarantine.is_quarantined(&path) {
            skipped_quarantined += 1;
            continue;
        }
        if format == PluginFormat::Vst3
            && let Some(fast_plugins) = parse_vst3_moduleinfo_fast(&path)
        {
            fast_path_hits += 1;
            discovered_plugins.extend(fast_plugins);
            continue;
        }
        to_scan.push_back((path, format));
    }

    let timeout = StdDuration::from_secs(if timeout_secs == 0 {
        DEFAULT_SCAN_TIMEOUT_SECS
    } else {
        timeout_secs
    });

    type ScanOutcomeList = Vec<(PathBuf, Result<Vec<ScannedPluginInfo>, String>)>;

    let queue = Arc::new(Mutex::new(to_scan));
    let worker_results: Arc<Mutex<ScanOutcomeList>> = Arc::new(Mutex::new(Vec::new()));

    let worker_count = {
        let pending = queue.lock().map(|q| q.len()).unwrap_or(0);
        pending.min(MAX_PARALLEL_SCAN_WORKERS)
    };

    let mut handles = Vec::with_capacity(worker_count);
    for _ in 0..worker_count {
        let q = Arc::clone(&queue);
        let res_sink = Arc::clone(&worker_results);
        let exe = host_exe.to_path_buf();
        handles.push(thread::spawn(move || {
            loop {
                let next_item = {
                    let Ok(mut guard) = q.lock() else {
                        break;
                    };
                    guard.pop_front()
                };
                let Some((path, _fmt)) = next_item else {
                    break;
                };
                let scan_res = scan_single_via_subprocess(&exe, &path, timeout);
                if let Ok(mut sink) = res_sink.lock() {
                    sink.push((path, scan_res));
                }
            }
        }));
    }

    for h in handles {
        let _ = h.join();
    }

    let mut newly_quarantined = Vec::new();
    if let Ok(mut results) = worker_results.lock() {
        for (path, outcome) in results.drain(..) {
            match outcome {
                Ok(plugins) => discovered_plugins.extend(plugins),
                Err(reason) => {
                    let entry = quarantine.quarantine(&path, reason);
                    newly_quarantined.push(entry);
                }
            }
        }
    }

    discovered_plugins.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));

    quarantine.save(&quarantine_path)?;

    let registry = PluginRegistry {
        updated_at: Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        plugins: discovered_plugins.clone(),
    };
    registry.save(&registry_path)?;

    Ok(ScanReport {
        plugins: discovered_plugins,
        quarantined: newly_quarantined,
        skipped_quarantined,
        fast_path_hits,
    })
}

fn scan_single_via_subprocess(
    host_exe: &Path,
    plugin_path: &Path,
    timeout: StdDuration,
) -> Result<Vec<ScannedPluginInfo>, String> {
    let mut cmd = Command::new(host_exe);
    cmd.arg("--scan-plugin")
        .arg(plugin_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn scanner process: {e}"))?;

    let stdout_handle = child.stdout.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(h) = stdout_handle {
                        let _ = h.join();
                    }
                    if let Some(h) = stderr_handle {
                        let _ = h.join();
                    }
                    return Err(format!(
                        "Plugin scan timed out after {}s",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(StdDuration::from_millis(10));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed waiting on scanner child: {err}"));
            }
        }
    };

    let stdout_bytes = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr_bytes = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !status.success() {
        let err_text = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        return Err(if err_text.is_empty() {
            format!("Scanner exited with status {status}")
        } else {
            format!("Scanner exited with status {status}: {err_text}")
        });
    }

    let stdout_str = String::from_utf8_lossy(&stdout_bytes);
    serde_json::from_str::<Vec<ScannedPluginInfo>>(stdout_str.trim())
        .map_err(|e| format!("Invalid scanner JSON output: {e}"))
}

fn normalize_path_key(path: &Path) -> String {
    normalize_str_key(&path.to_string_lossy())
}

fn normalize_str_key(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed
    }
}

fn strip_trailing_json_commas(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut in_string = false;
    let mut escaped = false;
    let mut i = 0;

    while i < bytes.len() {
        let ch = bytes[i] as char;
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && (bytes[j] == b']' || bytes[j] == b'}') {
                i += 1;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}
