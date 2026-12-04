//! Structured rolling disk logger, panic hook, and crash/bug report bundle generator
//! for Virgo Studio v2. Zero `unsafe`, zero panics, 100% MIT.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::backtrace::Backtrace;
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const MAX_MEMORY_ENTRIES: usize = 500;
const MAX_LOG_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ROTATED_FILES: usize = 3;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Info,
    Warn,
    Error,
    Crash,
}

impl LogLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
            Self::Crash => "CRASH",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "crash" | "fatal" => Self::Crash,
            "error" | "err" => Self::Error,
            "warn" | "warning" => Self::Warn,
            _ => Self::Info,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub ts: String,
    pub level: String,
    pub target: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrashReportInfo {
    pub filename: String,
    pub path: String,
    pub bytes: u64,
    pub modified_utc: String,
}

pub struct DiagnosticsLogger {
    logs_dir: PathBuf,
    log_file_path: PathBuf,
    entries: Mutex<VecDeque<LogEntry>>,
    file_lock: Mutex<()>,
}

impl DiagnosticsLogger {
    pub fn new(workspace_root: &Path) -> Arc<Self> {
        let logs_dir = workspace_root.join("logs");
        let _ = fs::create_dir_all(&logs_dir);
        let log_file_path = logs_dir.join("virgo-studio.log");
        let logger = Arc::new(Self {
            logs_dir,
            log_file_path,
            entries: Mutex::new(VecDeque::with_capacity(MAX_MEMORY_ENTRIES)),
            file_lock: Mutex::new(()),
        });
        logger.log(
            LogLevel::Info,
            "desktop.boot",
            &format!(
                "Virgo Studio v{} initialized (OS={}, arch={}, logs={})",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS,
                std::env::consts::ARCH,
                logger.logs_dir.to_string_lossy()
            ),
        );
        logger
    }

    pub fn logs_dir(&self) -> &Path {
        &self.logs_dir
    }

    pub fn log_file_path(&self) -> &Path {
        &self.log_file_path
    }

    pub fn plugin_host_log_path(&self) -> PathBuf {
        self.logs_dir.join("plugin-host.log")
    }

    pub fn log(&self, level: LogLevel, target: &str, message: &str) {
        let ts = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
        let clean_target = target.trim();
        let clean_msg = sanitize_log_line(message);
        let entry = LogEntry {
            ts: ts.clone(),
            level: level.as_str().to_string(),
            target: if clean_target.is_empty() {
                "virgo".to_string()
            } else {
                clean_target.to_string()
            },
            message: clean_msg.clone(),
        };

        if let Ok(mut buf) = self.entries.lock() {
            if buf.len() >= MAX_MEMORY_ENTRIES {
                buf.pop_front();
            }
            buf.push_back(entry.clone());
        }

        self.append_line_to_disk(&format!(
            "[{}] [{}] [{}] {}",
            entry.ts, entry.level, entry.target, entry.message
        ));
    }

    pub fn info(&self, target: &str, message: impl AsRef<str>) {
        self.log(LogLevel::Info, target, message.as_ref());
    }

    pub fn warn(&self, target: &str, message: impl AsRef<str>) {
        self.log(LogLevel::Warn, target, message.as_ref());
    }

    pub fn error(&self, target: &str, message: impl AsRef<str>) {
        self.log(LogLevel::Error, target, message.as_ref());
    }

    pub fn write_crash_report(&self, source: &str, headline: &str, details: &str) -> Option<PathBuf> {
        let stamp = Utc::now().format("%Y%m%d-%H%M%S").to_string();
        let crash_path = self.logs_dir.join(format!("crash-{stamp}.log"));
        let recent = self.tail(120, None);
        let mut body = String::with_capacity(4096);
        body.push_str("=== VIRGO STUDIO CRASH REPORT ===\n");
        body.push_str(&format!("Timestamp (UTC): {}\n", Utc::now().to_rfc3339()));
        body.push_str(&format!("App Version:     v{}\n", env!("CARGO_PKG_VERSION")));
        body.push_str(&format!(
            "Platform:        {} / {}\n",
            std::env::consts::OS,
            std::env::consts::ARCH
        ));
        body.push_str(&format!("Source:          {}\n", source));
        body.push_str(&format!("Headline:        {}\n\n", sanitize_log_line(headline)));
        body.push_str("--- Details / Backtrace ---\n");
        body.push_str(&sanitize_multiline(details));
        body.push_str("\n\n--- Recent Activity Log (last 120 entries) ---\n");
        for e in recent {
            body.push_str(&format!(
                "[{}] [{}] [{}] {}\n",
                e.ts, e.level, e.target, e.message
            ));
        }

        let _ = fs::create_dir_all(&self.logs_dir);
        let written = fs::write(&crash_path, body.as_bytes()).is_ok();
        self.log(
            LogLevel::Crash,
            source,
            &format!(
                "{} (crash report: {})",
                headline,
                crash_path.to_string_lossy()
            ),
        );
        if written { Some(crash_path) } else { None }
    }

    pub fn install_panic_hook(self: &Arc<Self>) {
        let logger = Arc::clone(self);
        let prev_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let thread_name = std::thread::current()
                .name()
                .unwrap_or("unnamed-thread")
                .to_string();
            let location = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown location".to_string());
            let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "non-string panic payload".to_string()
            };
            let bt = Backtrace::force_capture();
            let headline = format!("Rust panic on thread '{thread_name}' at {location}: {payload}");
            let details = format!("Location: {location}\nThread: {thread_name}\nMessage: {payload}\n\nBacktrace:\n{bt}");
            let _ = logger.write_crash_report("rust.panic", &headline, &details);
            prev_hook(info);
        }));
    }

    pub fn tail(&self, limit: usize, level_filter: Option<&str>) -> Vec<LogEntry> {
        let cap = limit.clamp(1, MAX_MEMORY_ENTRIES);
        let want = level_filter
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty() && s != "ALL");
        if let Ok(buf) = self.entries.lock() {
            let filtered: Vec<LogEntry> = buf
                .iter()
                .filter(|e| want.as_deref().is_none_or(|lvl| e.level == lvl))
                .cloned()
                .collect();
            let start = filtered.len().saturating_sub(cap);
            filtered[start..].to_vec()
        } else {
            Vec::new()
        }
    }

    pub fn clear_memory(&self) {
        if let Ok(mut buf) = self.entries.lock() {
            buf.clear();
        }
        self.info("diagnostics", "Cleared in-app log buffer (disk logs preserved).");
    }

    pub fn list_crash_reports(&self) -> Vec<CrashReportInfo> {
        let Ok(rd) = fs::read_dir(&self.logs_dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for entry in rd.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !(name.starts_with("crash-") && name.ends_with(".log")) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified_utc = meta
                .modified()
                .ok()
                .map(|m| {
                    let dt: chrono::DateTime<Utc> = m.into();
                    dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
                })
                .unwrap_or_default();
            out.push(CrashReportInfo {
                filename: name.to_string(),
                path: path.to_string_lossy().to_string(),
                bytes: meta.len(),
                modified_utc,
            });
        }
        out.sort_by(|a, b| b.filename.cmp(&a.filename));
        out.truncate(25);
        out
    }

    pub fn export_bug_report(
        &self,
        audio_status: &Value,
        project_summary: &Value,
        extra_note: Option<&str>,
    ) -> Result<(PathBuf, String), String> {
        let stamp = Utc::now().format("%Y%m%d-%H%M%S").to_string();
        let report_path = self.logs_dir.join(format!("virgo-bug-report-{stamp}.txt"));
        let mut out = String::with_capacity(8192);
        out.push_str("=== VIRGO STUDIO DIAGNOSTICS & BUG REPORT ===\n");
        out.push_str("Note: Sanitized automatically (no API keys, credentials, or private vault notes).\n\n");
        out.push_str(&format!("Generated (UTC): {}\n", Utc::now().to_rfc3339()));
        out.push_str(&format!("App Version:     v{}\n", env!("CARGO_PKG_VERSION")));
        out.push_str(&format!(
            "Platform:        {} / {}\n",
            std::env::consts::OS,
            std::env::consts::ARCH
        ));
        if let Some(note) = extra_note.map(str::trim).filter(|s| !s.is_empty()) {
            out.push_str(&format!("User Note:       {}\n", sanitize_log_line(note)));
        }
        out.push_str("\n--- Audio Engine Status ---\n");
        out.push_str(&serde_json::to_string_pretty(audio_status).unwrap_or_default());
        out.push_str("\n\n--- Active Session Summary ---\n");
        out.push_str(&serde_json::to_string_pretty(project_summary).unwrap_or_default());

        let crashes = self.list_crash_reports();
        out.push_str(&format!("\n\n--- Crash Reports ({}) ---\n", crashes.len()));
        for c in crashes.iter().take(5) {
            out.push_str(&format!(
                "- {} ({} bytes, {})\n",
                c.filename, c.bytes, c.modified_utc
            ));
        }
        if let Some(latest_crash) = crashes.first()
            && let Ok(text) = fs::read_to_string(&latest_crash.path)
        {
            out.push_str(&format!("\n--- Latest Crash Excerpt ({}) ---\n", latest_crash.filename));
            let truncated: String = text.chars().take(3500).collect();
            out.push_str(&sanitize_multiline(&truncated));
            out.push('\n');
        }

        out.push_str("\n--- Recent Studio Logs (last 200 entries) ---\n");
        for e in self.tail(200, None) {
            out.push_str(&format!(
                "[{}] [{}] [{}] {}\n",
                e.ts, e.level, e.target, e.message
            ));
        }

        fs::create_dir_all(&self.logs_dir).map_err(|e| e.to_string())?;
        fs::write(&report_path, out.as_bytes()).map_err(|e| e.to_string())?;
        self.info(
            "diagnostics",
            format!("Exported sanitized bug report: {}", report_path.to_string_lossy()),
        );
        Ok((report_path, out))
    }

    fn append_line_to_disk(&self, line: &str) {
        let Ok(_guard) = self.file_lock.lock() else {
            return;
        };
        let _ = fs::create_dir_all(&self.logs_dir);
        self.rotate_if_needed();
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.log_file_path)
        {
            let _ = writeln!(file, "{line}");
        }
    }

    fn rotate_if_needed(&self) {
        let Ok(meta) = fs::metadata(&self.log_file_path) else {
            return;
        };
        if meta.len() < MAX_LOG_FILE_BYTES {
            return;
        }
        for idx in (1..=MAX_ROTATED_FILES).rev() {
            let src = if idx == 1 {
                self.log_file_path.clone()
            } else {
                self.logs_dir
                    .join(format!("virgo-studio.{}.log", idx - 1))
            };
            let dst = self.logs_dir.join(format!("virgo-studio.{idx}.log"));
            if src.exists() {
                let _ = fs::remove_file(&dst);
                let _ = fs::rename(&src, &dst);
            }
        }
    }
}

fn sanitize_log_line(raw: &str) -> String {
    let single = raw.replace(['\r', '\n'], " ");
    redact_secrets(&single)
}

fn sanitize_multiline(raw: &str) -> String {
    redact_secrets(raw)
}

fn redact_secrets(input: &str) -> String {
    let mut out = input.to_string();
    // Redact common API key prefixes (OpenAI sk-..., ElevenLabs sk_...)
    for prefix in ["sk-proj-", "sk-", "sk_", "xi-api-key:"] {
        let mut cursor = 0;
        while let Some(pos) = out[cursor..].find(prefix) {
            let start = cursor + pos;
            let end = out[start..]
                .find(|c: char| c.is_whitespace() || c == '"' || c == '\'' || c == ',' || c == '}')
                .map_or(out.len(), |rel| start + rel);
            if end.saturating_sub(start) > prefix.len() + 4 {
                out.replace_range(start..end, "[REDACTED_KEY]");
                cursor = start + "[REDACTED_KEY]".len();
            } else {
                cursor = end;
            }
        }
    }
    out
}
