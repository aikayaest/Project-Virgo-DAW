#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Virgo Studio v2 Desktop Application (Tauri v2 Native Shell + Pure-Rust Session Core).
//!
//! Zero Electron, zero unauthenticated localhost HTTP/WebSocket ports, real SQLite WAL
//! autosave, Windows Credential Manager secrets, and local named-pipe MCP live attach.

use interprocess::local_socket::traits::ListenerExt as _;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::webview::{PermissionKind, PermissionResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, State};
use virgo_mcp::{bind_pipe_listener, pipe_identifier, serve_single_connection};
use virgo_project::{ProjectWatcher, confine_path};
use virgo_session::{
    CommandError, CommandRequest, CommandResponse, CommandSource, ErrorCode, Session, assets, vault,
};

const KEYRING_SERVICE: &str = "com.virgostudio.app";
const KEYRING_ELEVENLABS_USER: &str = "elevenlabs_api_key";

struct DesktopState {
    workspace_root: PathBuf,
    session: Arc<Mutex<Session>>,
    approved_mcp_clients: Arc<Mutex<HashSet<String>>>,
    pending_mcp_clients: Arc<Mutex<HashSet<String>>>,
}

fn resolve_workspace_root() -> PathBuf {
    if let Ok(env_root) = std::env::var("VIRGO_WORKSPACE_ROOT") {
        let p = PathBuf::from(env_root);
        if p.is_dir() {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        // Case 1: Installed under `<root>/app/Virgo Studio.exe`
        if let Some(app_dir) = exe.parent() {
            if let Some(parent) = app_dir.parent()
                && (parent.join("assets").is_dir() || parent.join("projects").is_dir()) {
                    return parent.to_path_buf();
                }
            // Case 2: Binary placed directly inside `<root>/Virgo Studio.exe`
            if app_dir.join("assets").is_dir() || app_dir.join("projects").is_dir() {
                return app_dir.to_path_buf();
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn emit_state_sync(app: &AppHandle, sess: &Session, source: &str, summary: &str) {
    let payload = json!({
        "type": "state_sync",
        "source": source,
        "summary": summary,
        "revision": sess.project().version,
        "can_undo": sess.can_undo(),
        "can_redo": sess.can_redo(),
        "in_transaction": sess.in_transaction(),
        "autosave_enabled": sess.autosave_enabled(),
        "project_dir": sess.project_dir().to_string_lossy(),
        "problems": sess.last_problems(),
        "project": sess.project()
    });
    let _ = app.emit("virgo:state-sync", payload);
}

#[tauri::command]
fn virgo_get_state(state: State<'_, DesktopState>) -> Result<Value, String> {
    let sess = state
        .session
        .lock()
        .map_err(|_| "Session lock poisoned".to_string())?;
    Ok(json!({
        "project": sess.project(),
        "revision": sess.project().version,
        "can_undo": sess.can_undo(),
        "can_redo": sess.can_redo(),
        "in_transaction": sess.in_transaction(),
        "autosave_enabled": sess.autosave_enabled(),
        "project_dir": sess.project_dir().to_string_lossy(),
        "problems": sess.last_problems(),
        "pipe_id": pipe_identifier(&state.workspace_root)
    }))
}

#[tauri::command]
fn virgo_execute(
    app: AppHandle,
    state: State<'_, DesktopState>,
    request: CommandRequest,
) -> Result<CommandResponse, CommandError> {
    let mut sess = state
        .session
        .lock()
        .map_err(|_| CommandError::new(ErrorCode::InternalError, "Session lock poisoned"))?;
    let resp = sess.execute(request, CommandSource::Ui)?;
    emit_state_sync(&app, &sess, "ui", &resp.summary);
    Ok(resp)
}

#[tauri::command]
fn virgo_set_autosave(
    app: AppHandle,
    state: State<'_, DesktopState>,
    enabled: bool,
) -> Result<Value, String> {
    let mut sess = state
        .session
        .lock()
        .map_err(|_| "Session lock poisoned".to_string())?;
    sess.set_autosave_enabled(enabled);
    emit_state_sync(
        &app,
        &sess,
        "ui",
        if enabled { "Auto-Save enabled" } else { "Auto-Save paused" },
    );
    Ok(json!({ "autosave_enabled": enabled }))
}

#[tauri::command]
fn virgo_get_catalog(state: State<'_, DesktopState>) -> Value {
    assets::build_catalog(&state.workspace_root)
}

/// Strictly confined binary audio/SoundFont reader (blocks `.virgo-secrets.json`, dotfiles, non-audio).
#[tauri::command]
fn virgo_read_audio_asset(
    state: State<'_, DesktopState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = assets::read_allowed_audio_asset(&state.workspace_root, &path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn virgo_vault_status(state: State<'_, DesktopState>) -> Value {
    serde_json::to_value(vault::get_vault_status(&state.workspace_root))
        .unwrap_or_else(|_| json!({ "connected": false }))
}

#[tauri::command]
fn virgo_vault_connect(
    state: State<'_, DesktopState>,
    vault_path: Option<String>,
) -> Result<Value, String> {
    let status = vault::connect_vault(&state.workspace_root, vault_path.as_deref())?;
    serde_json::to_value(status).map_err(|e| e.to_string())
}

#[tauri::command]
fn virgo_sfx_list(state: State<'_, DesktopState>) -> Value {
    assets::list_sfx_library(&state.workspace_root)
}

#[tauri::command]
fn virgo_sfx_upload(
    state: State<'_, DesktopState>,
    filename: String,
    category: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    assets::import_sfx_bytes(&state.workspace_root, &filename, &category, &bytes)
}

#[tauri::command]
fn virgo_import_soundfont(
    state: State<'_, DesktopState>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    assets::import_soundfont_bytes(&state.workspace_root, &filename, &bytes)
}

#[derive(Deserialize)]
struct UploadedFileEntry {
    filename: String,
    bytes: Vec<u8>,
}

#[tauri::command]
fn virgo_import_drum_kit(
    state: State<'_, DesktopState>,
    kit_name: String,
    files: Vec<UploadedFileEntry>,
) -> Result<Value, String> {
    let tuples: Vec<(String, Vec<u8>)> = files
        .into_iter()
        .map(|f| (f.filename, f.bytes))
        .collect();
    assets::import_drum_kit_files(&state.workspace_root, &kit_name, &tuples)
}

#[tauri::command]
fn virgo_import_voicebank(
    state: State<'_, DesktopState>,
    filename: String,
    name: Option<String>,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    assets::import_voicebank_zip_bytes(&state.workspace_root, &filename, &bytes, name.as_deref())
}

fn read_elevenlabs_key() -> Option<String> {
    if let Ok(env_k) = std::env::var("ELEVENLABS_API_KEY")
        && !env_k.trim().is_empty() {
            return Some(env_k.trim().to_string());
        }
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ELEVENLABS_USER).ok()?;
    entry.get_password().ok().filter(|s| !s.trim().is_empty())
}

#[tauri::command]
fn virgo_secrets_status() -> Value {
    match read_elevenlabs_key() {
        Some(k) => {
            let preview = if k.len() > 8 {
                format!("{}...{}", &k[..4], &k[k.len() - 4..])
            } else {
                "****".to_string()
            };
            json!({
                "configured": true,
                "key_preview": preview,
                "secrets_path": "Windows Credential Manager (DPAPI)"
            })
        }
        None => json!({
            "configured": false,
            "key_preview": "",
            "secrets_path": "Windows Credential Manager (DPAPI)"
        }),
    }
}

#[tauri::command]
fn virgo_secrets_set_elevenlabs(api_key: Option<String>) -> Result<Value, String> {
    let entry =
        keyring::Entry::new(KEYRING_SERVICE, KEYRING_ELEVENLABS_USER).map_err(|e| e.to_string())?;
    let trimmed = api_key.unwrap_or_default().trim().to_string();
    if trimmed.is_empty() {
        let _ = entry.delete_credential();
    } else {
        entry.set_password(&trimmed).map_err(|e| e.to_string())?;
    }
    Ok(virgo_secrets_status())
}

#[tauri::command]
fn virgo_mcp_consent_state(state: State<'_, DesktopState>) -> Value {
    let approved: Vec<String> = state
        .approved_mcp_clients
        .lock()
        .map(|s| s.iter().cloned().collect())
        .unwrap_or_default();
    let pending: Vec<String> = state
        .pending_mcp_clients
        .lock()
        .map(|s| s.iter().cloned().collect())
        .unwrap_or_default();
    json!({
        "pipe_id": pipe_identifier(&state.workspace_root),
        "approved": approved,
        "pending": pending
    })
}

#[tauri::command]
fn virgo_mcp_respond_consent(
    app: AppHandle,
    state: State<'_, DesktopState>,
    client_name: String,
    allow: bool,
) -> Value {
    if let Ok(mut pending) = state.pending_mcp_clients.lock() {
        pending.remove(&client_name);
    }
    if let Ok(mut approved) = state.approved_mcp_clients.lock() {
        if allow {
            approved.insert(client_name.clone());
        } else {
            approved.remove(&client_name);
        }
    }
    let _ = app.emit(
        "virgo:mcp-consent-updated",
        json!({ "client_name": client_name, "allowed": allow }),
    );
    json!({ "ok": true, "client_name": client_name, "allowed": allow })
}

/// Strictly confined OS folder opener (only opens paths inside workspace_root or projects_dir).
#[tauri::command]
fn virgo_open_folder(
    state: State<'_, DesktopState>,
    folder_path: Option<String>,
) -> Result<bool, String> {
    let default_dir = state
        .session
        .lock()
        .map(|s| s.project_dir().join("exports"))
        .unwrap_or_else(|_| state.workspace_root.join("projects"));
    let requested = folder_path
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_dir);

    let safe_path = confine_path(&state.workspace_root, &requested).map_err(|e| e.to_string())?;
    if !safe_path.exists() {
        fs::create_dir_all(&safe_path).map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "windows")]
    {
        if safe_path.is_file() {
            Command::new("explorer.exe")
                .args(["/select,", &safe_path.to_string_lossy()])
                .spawn()
                .map_err(|e| e.to_string())?;
        } else {
            Command::new("explorer.exe")
                .arg(&safe_path)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        Command::new(opener)
            .arg(&safe_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(true)
}

#[tauri::command]
fn virgo_get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn read_local_changelog(root: &Path) -> String {
    fs::read_to_string(root.join("CHANGELOG.md")).unwrap_or_default()
}

fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> [u64; 3] {
        let base = s.trim_start_matches(['v', 'V']).split('-').next().unwrap_or("0");
        let mut nums = [0u64; 3];
        for (i, part) in base.split('.').take(3).enumerate() {
            nums[i] = part.parse::<u64>().unwrap_or(0);
        }
        nums
    };
    parse(a).cmp(&parse(b))
}

#[tauri::command]
fn virgo_get_changelog(state: State<'_, DesktopState>) -> Value {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let local = read_local_changelog(&state.workspace_root);
    json!({
        "currentVersion": current,
        "changelog": local
    })
}

#[tauri::command]
fn virgo_check_update(state: State<'_, DesktopState>) -> Value {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let changelog = read_local_changelog(&state.workspace_root);
    let url = "https://api.github.com/repos/aikayaest/Project-Virgo-Studio/tags?per_page=20";
    let resp = ureq::get(url)
        .header("User-Agent", &format!("Virgo-Studio/{current}"))
        .header("Accept", "application/vnd.github+json")
        .call();

    let (latest, error) = match resp {
        Ok(mut r) => match r.body_mut().read_json::<Value>() {
            Ok(Value::Array(tags)) => {
                let mut vers: Vec<String> = tags
                    .iter()
                    .filter_map(|t| t.get("name").and_then(Value::as_str))
                    .filter(|n| {
                        let s = n.trim_start_matches(['v', 'V']);
                        s.split('.').count() == 3 && s.chars().all(|c| c.is_ascii_digit() || c == '.')
                    })
                    .map(|n| n.trim_start_matches(['v', 'V']).to_string())
                    .collect();
                vers.sort_by(|a, b| compare_semver(b, a));
                (vers.into_iter().next(), None)
            }
            _ => (None, Some("Invalid GitHub tags response".to_string())),
        },
        Err(e) => (None, Some(e.to_string())),
    };

    let update_available = latest
        .as_deref()
        .is_some_and(|l| compare_semver(l, &current).is_gt());
    json!({
        "currentVersion": current,
        "latestVersion": latest.unwrap_or(current),
        "updateAvailable": update_available,
        "summary": "",
        "changelog": changelog,
        "releaseUrl": "https://github.com/aikayaest/Project-Virgo-Studio/tags",
        "error": error
    })
}

#[derive(Serialize)]
struct DspWorkerInput<'a> {
    action: &'a str,
    project: &'a virgo_model::ProjectState,
    project_dir: String,
    payload: &'a Value,
    elevenlabs_api_key: Option<String>,
}

/// Phase 1 transitional one-shot DSP worker bridge (stdin/stdout JSON, zero persistent daemon,
/// zero TCP port) keeping DiffSinger/Mix Doctor/Export working until Phases 2 & 3 replace them in pure Rust.
#[tauri::command]
fn virgo_dsp_bridge(
    app: AppHandle,
    state: State<'_, DesktopState>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    let venv_py = state
        .workspace_root
        .join(".venv")
        .join("Scripts")
        .join("python.exe");
    let worker_script = state.workspace_root.join("python").join("dsp_worker.py");
    if !worker_script.is_file() {
        return Err("Phase 2/3 Rust DSP engine pending and dsp_worker.py not present.".into());
    }
    let py_bin = if venv_py.is_file() {
        venv_py.to_string_lossy().to_string()
    } else {
        "py".to_string()
    };

    let (proj_clone, proj_dir) = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        (sess.project().clone(), sess.project_dir().to_path_buf())
    };

    let req_bytes = serde_json::to_vec(&DspWorkerInput {
        action: &action,
        project: &proj_clone,
        project_dir: proj_dir.to_string_lossy().to_string(),
        payload: &payload,
        elevenlabs_api_key: read_elevenlabs_key(),
    })
    .map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&py_bin);
    if py_bin == "py" {
        cmd.arg("-3");
    }
    cmd.arg(&worker_script)
        .current_dir(&state.workspace_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8");

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed launching transitional DSP worker: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&req_bytes).map_err(|e| e.to_string())?;
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("DSP worker failed: {}", stderr.trim()));
    }
    let parsed: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid DSP worker JSON: {e}"))?;
    if parsed.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("DSP worker returned error")
            .to_string());
    }

    // If the worker returned an updated project (e.g. vocal clip added / Mix Doctor applied),
    // commit it atomically through the Unified Command Engine so undo & split-folder stay authoritative!
    if let Some(updated_proj) = parsed.get("updated_project").cloned() {
        let summary = parsed
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("DSP operation applied")
            .to_string();
        let mut params = Map::new();
        params.insert("project".into(), updated_proj);
        params.insert("push_undo".into(), Value::Bool(true));
        params.insert("summary".into(), Value::String(summary.clone()));
        let mut sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        let _ = sess.execute(
            CommandRequest {
                id: "project.replace".into(),
                params,
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Ui,
        );
        emit_state_sync(&app, &sess, "ui", &summary);
    }

    Ok(parsed)
}

fn spawn_background_services(
    app: AppHandle,
    workspace_root: PathBuf,
    session: Arc<Mutex<Session>>,
    approved: Arc<Mutex<HashSet<String>>>,
    pending: Arc<Mutex<HashSet<String>>>,
) {
    // 1. Local Named Pipe MCP Attach Server (zero TCP ports!)
    let pipe_app = app.clone();
    let pipe_sess = Arc::clone(&session);
    let pipe_root = workspace_root.clone();
    thread::spawn(move || {
        let Ok(listener) = bind_pipe_listener(&pipe_root) else {
            return;
        };
        for stream_res in listener.incoming() {
            let Ok(stream) = stream_res else {
                continue;
            };
            let app_ref = pipe_app.clone();
            let sess_ref = Arc::clone(&pipe_sess);
            let appr_ref = Arc::clone(&approved);
            let pend_ref = Arc::clone(&pending);
            let _ = serve_single_connection(stream, move |env| {
                let is_approved = appr_ref
                    .lock()
                    .map(|set| set.contains(&env.client_name))
                    .unwrap_or(false);
                if !is_approved {
                    if let Ok(mut pset) = pend_ref.lock() {
                        pset.insert(env.client_name.clone());
                    }
                    let _ = app_ref.emit(
                        "virgo:mcp-consent-request",
                        json!({
                            "client_name": env.client_name,
                            "command_id": env.request.id
                        }),
                    );
                    return Err(CommandError::with_details(
                        ErrorCode::PermissionDenied,
                        format!(
                            "MCP client '{}' requires user approval in Virgo Studio desktop window",
                            env.client_name
                        ),
                        json!({ "consent_required": true, "client_name": env.client_name }),
                    ));
                }

                let mut sess = sess_ref.lock().map_err(|_| {
                    CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
                })?;
                let resp = sess.execute(env.request, CommandSource::Mcp)?;
                emit_state_sync(&app_ref, &sess, "mcp", &resp.summary);
                Ok(resp)
            });
        }
    });

    // 2. Live Split-Folder Project File Watcher (100 ms burst grouping)
    let watch_app = app;
    let watch_sess = session;
    thread::spawn(move || {
        let mut active_dir = PathBuf::new();
        let mut watcher: Option<ProjectWatcher> = None;
        loop {
            thread::sleep(Duration::from_millis(120));
            let cur_dir = watch_sess
                .lock()
                .map(|s| s.project_dir().to_path_buf())
                .unwrap_or_default();
            if cur_dir != active_dir && cur_dir.is_dir() {
                active_dir = cur_dir.clone();
                watcher = ProjectWatcher::start(&active_dir).ok();
            }
            if let Some(ref mut w) = watcher
                && w.poll_ready().is_some()
                    && let Ok(mut sess) = watch_sess.lock()
                        && let Ok(changed) = sess.reload_from_disk_if_valid() {
                            if changed {
                                emit_state_sync(
                                    &watch_app,
                                    &sess,
                                    "watcher",
                                    "Reloaded live edits from project folder",
                                );
                            } else if !sess.last_problems().is_empty() {
                                let _ = watch_app.emit(
                                    "virgo:problems",
                                    json!({ "problems": sess.last_problems() }),
                                );
                            }
                        }
        }
    });
}

fn main() {
    let workspace_root = resolve_workspace_root();
    let session = match Session::open(workspace_root.clone()) {
        Ok(s) => Arc::new(Mutex::new(s)),
        Err(e) => {
            eprintln!("Fatal: could not initialize Virgo Studio session: {e}");
            return;
        }
    };
    let approved_mcp_clients = Arc::new(Mutex::new(HashSet::new()));
    let pending_mcp_clients = Arc::new(Mutex::new(HashSet::new()));

    let state = DesktopState {
        workspace_root: workspace_root.clone(),
        session: Arc::clone(&session),
        approved_mcp_clients: Arc::clone(&approved_mcp_clients),
        pending_mcp_clients: Arc::clone(&pending_mcp_clients),
    };

    let res = tauri::Builder::default()
        .manage(state)
        .setup(move |app| {
            // Create the main window programmatically from tauri.conf.json so we can attach a
            // native WebView2 permission handler: silently grant DAW permissions (MIDI, Microphone,
            // Autoplay, ClipboardRead) without showing a browser-style `http://tauri.localhost`
            // popup, and deny everything else (camera, geolocation, sensors, etc.).
            if let Some(win_cfg) = app.config().app.windows.first().cloned() {
                WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?
                    .on_permission_request(|_, kind| match kind {
                        PermissionKind::Midi
                        | PermissionKind::Microphone
                        | PermissionKind::Autoplay
                        | PermissionKind::ClipboardRead => PermissionResponse::Allow,
                        _ => PermissionResponse::Deny,
                    })
                    .build()?;
            }
            spawn_background_services(
                app.handle().clone(),
                workspace_root.clone(),
                Arc::clone(&session),
                Arc::clone(&approved_mcp_clients),
                Arc::clone(&pending_mcp_clients),
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            virgo_get_state,
            virgo_execute,
            virgo_set_autosave,
            virgo_get_catalog,
            virgo_read_audio_asset,
            virgo_vault_status,
            virgo_vault_connect,
            virgo_sfx_list,
            virgo_sfx_upload,
            virgo_import_soundfont,
            virgo_import_drum_kit,
            virgo_import_voicebank,
            virgo_secrets_status,
            virgo_secrets_set_elevenlabs,
            virgo_mcp_consent_state,
            virgo_mcp_respond_consent,
            virgo_open_folder,
            virgo_get_app_version,
            virgo_get_changelog,
            virgo_check_update,
            virgo_dsp_bridge,
        ])
        .run(tauri::generate_context!());

    if let Err(err) = res {
        eprintln!("Error while running Virgo Studio: {err}");
    }
}
