#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Tauri v2's `#[tauri::command] async fn` macro expansion emits an internal `unreachable!()`.
#![allow(clippy::unreachable)]

//! Virgo Studio v2 Desktop Application (100% Pure Rust + Tauri v2, Zero Python, Zero Electron).
//!
//! Powered by:
//! - `virgo-engine`: Windows WASAPI Shared/Exclusive real-time audio, lock-free `rtrb` bridge,
//!   atomic 60 Hz `MeterBank`, native WinMM MIDI input (`midir`), and 24-bit WAV disk recorder.
//! - `virgo-dsp` & `virgo-media`: Unified live = offline `GraphRenderer`, PolyBLEP 23-archetype
//!   synth, `rustysynth` SF2, WSOLA stretch, FX + sidechain + PDC, Auto-Tune / Voice Changer /
//!   Wiener denoiser, BS.1770 LUFS + Mix Doctor, WAV/FLAC/320k MP3/`.mid`/`.dawproject`.
//! - `virgo-vocals`: Pure-Rust DiffSinger ONNX (`ort` v2 CUDA/DirectML/CPU), multi-voicebank
//!   manager, SHA-256 phrase cache, and 1-click diatonic Harmony / SATB Choir Stack generator.

mod ai_producer;
mod diagnostics;
mod studio_library;
mod visualizer_export;

use diagnostics::{DiagnosticsLogger, LogLevel};
use interprocess::local_socket::traits::ListenerExt as _;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::webview::{PermissionKind, PermissionResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_updater::UpdaterExt;
use virgo_dsp::{Sf2Cache, compute_and_apply_mix_fixes, process_vocal_audio};
use virgo_engine::{
    AudioEngine, AudioEngineConfig, DriverMode, EngineStatus, LiveMidiEvent,
};
use virgo_interop::import_external_project;
use virgo_ipc::PluginFormat;
use virgo_mcp::{bind_pipe_listener, pipe_identifier, serve_single_connection};
use virgo_media::{
    AudioAssetCache, AudioExportOptions, GraphRenderer, OfflineRenderOptions, PluginSlotProcessor,
    WavBitDepth, bounce_midi_clip_to_wav, compute_waveform_peaks, decode_audio_file,
    export_daw_package, export_project_audio_with_plugins, flatten_comp_clip,
    import_audio_bytes_to_project, render_project_offline_with_plugins_cached, write_wav,
};
use virgo_model::{
    AutoTuneConfig, Clip, MidiNote, PluginSlot, ProjectState, TempoChange, TimeSignatureChange,
    Track, VocalChainConfig, VoiceChangerConfig, new_id,
};
use virgo_plugins::{
    IsolationMode, ManagedPluginProcessor, PluginHostManager, hydrate_project_plugin_slots,
    project_has_active_plugins,
};
use virgo_project::{ProjectWatcher, confine_path};
use virgo_session::{
    CommandError, CommandRequest, CommandResponse, CommandSource, ErrorCode, Session, assets,
    find_spec, vault,
};
use virgo_vocals::{
    DiffSingerEngine, HarmonyPreset, SingingNoteEvent, VoiceSynthesisOptions,
    generate_harmony_stack, write_stereo_wav_f32,
};

struct ActiveRecording {
    track_id: String,
    wav_path: PathBuf,
    start_beat: f64,
}

/// Monotonic tracker preventing `ProjectWatcher` from reloading Virgo's own atomic writes
/// and coordinating debounced background autosaves.
struct SelfWriteTracker {
    epoch: Instant,
    last_write_ms: AtomicU64,
    last_dirty_ms: AtomicU64,
}

impl SelfWriteTracker {
    fn new() -> Self {
        Self {
            epoch: Instant::now(),
            last_write_ms: AtomicU64::new(0),
            last_dirty_ms: AtomicU64::new(0),
        }
    }

    fn now_ms(&self) -> u64 {
        (self.epoch.elapsed().as_millis() as u64).saturating_add(1)
    }

    fn mark_self_write(&self) {
        self.last_write_ms.store(self.now_ms(), Ordering::Release);
    }

    fn recently_self_wrote(&self, window_ms: u64) -> bool {
        let last = self.last_write_ms.load(Ordering::Acquire);
        last > 0 && self.now_ms().saturating_sub(last) < window_ms
    }

    fn mark_dirty(&self) {
        self.last_dirty_ms.store(self.now_ms(), Ordering::Release);
    }

    fn ms_since_dirty(&self) -> u64 {
        let last = self.last_dirty_ms.load(Ordering::Acquire);
        if last == 0 {
            u64::MAX
        } else {
            self.now_ms().saturating_sub(last)
        }
    }
}

struct PendingGraphCompile {
    project: ProjectState,
    project_dir: PathBuf,
    clear_asset_cache: bool,
}

/// Latest-wins coalescing background `GraphRenderer` compiler scheduler.
/// Rapid structural edits overwrite the single pending slot so stale compiles are never queued.
struct GraphCompileScheduler {
    pending: Mutex<Option<PendingGraphCompile>>,
    cv: Condvar,
}

impl GraphCompileScheduler {
    fn new() -> Self {
        Self {
            pending: Mutex::new(None),
            cv: Condvar::new(),
        }
    }

    fn schedule(&self, project: ProjectState, project_dir: PathBuf, clear_asset_cache: bool) {
        if let Ok(mut guard) = self.pending.lock() {
            let keep_clear = clear_asset_cache
                || guard.as_ref().is_some_and(|p| p.clear_asset_cache);
            *guard = Some(PendingGraphCompile {
                project,
                project_dir,
                clear_asset_cache: keep_clear,
            });
            self.cv.notify_one();
        }
    }

    fn wait_take(&self) -> Option<PendingGraphCompile> {
        let mut guard = self.pending.lock().ok()?;
        while guard.is_none() {
            guard = self.cv.wait(guard).ok()?;
        }
        guard.take()
    }
}

#[derive(Clone)]
struct DesktopState {
    workspace_root: PathBuf,
    logger: Arc<DiagnosticsLogger>,
    session: Arc<Mutex<Session>>,
    audio_engine: Arc<AudioEngine>,
    audio_startup_warning: Arc<Mutex<Option<String>>>,
    sf2_cache: Arc<Sf2Cache>,
    asset_cache: Arc<AudioAssetCache>,
    graph_scheduler: Arc<GraphCompileScheduler>,
    self_write: Arc<SelfWriteTracker>,
    vocals_engine: Arc<DiffSingerEngine>,
    plugin_manager: Arc<Mutex<PluginHostManager>>,
    track_id_order: Arc<Mutex<Vec<String>>>,
    active_recording: Arc<Mutex<Option<ActiveRecording>>>,
    ai_producer_branch: Arc<Mutex<Option<ai_producer::AiProducerBranchState>>>,
    approved_mcp_clients: Arc<Mutex<HashSet<String>>>,
    pending_mcp_clients: Arc<Mutex<HashSet<String>>>,
    session_entered: Arc<AtomicBool>,
    visualizer_export: Arc<visualizer_export::VisualizerExportRegistry>,
}

fn resolve_workspace_root() -> PathBuf {
    if let Ok(env_root) = std::env::var("VIRGO_WORKSPACE_ROOT") {
        let p = PathBuf::from(env_root);
        if p.is_dir() {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(app_dir) = exe.parent()
    {
        if let Some(parent) = app_dir.parent()
            && (parent.join("assets").is_dir() || parent.join("projects").is_dir())
        {
            return parent.to_path_buf();
        }
        if app_dir.join("assets").is_dir() || app_dir.join("projects").is_dir() {
            return app_dir.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

#[allow(clippy::too_many_arguments)]
fn sync_audio_graph(
    workspace_root: &Path,
    audio_engine: &AudioEngine,
    sf2_cache: &Sf2Cache,
    asset_cache: &AudioAssetCache,
    plugin_manager: &Arc<Mutex<PluginHostManager>>,
    track_id_order: &Mutex<Vec<String>>,
    project: &ProjectState,
    project_dir: &Path,
) {
    let status = audio_engine.status();
    let sr = status.sample_rate.max(44_100);
    let plugin_host: Option<Arc<dyn PluginSlotProcessor>> = if project_has_active_plugins(project) {
        if let Ok(mut mgr) = plugin_manager.lock() {
            let _ = hydrate_project_plugin_slots(
                &mut mgr,
                workspace_root,
                project,
                project_dir,
                f64::from(sr),
            );
        }
        Some(Arc::new(ManagedPluginProcessor::new(
            Arc::clone(plugin_manager),
            project_dir.to_path_buf(),
        )))
    } else {
        None
    };
    let graph = GraphRenderer::compile_with_plugins(
        project,
        project_dir,
        workspace_root,
        sr,
        Some(sf2_cache),
        Some(asset_cache),
        plugin_host,
        true,
    );
    let ids = graph.track_ids();
    if let Ok(mut guard) = track_id_order.lock() {
        *guard = ids;
    }
    let _ = audio_engine.apply_project_transport(&project.transport);
    let _ = audio_engine.update_master_volume(project.transport.master_volume.clamp(0.0, 2.0) as f32);
    let _ = audio_engine.swap_processor(Box::new(graph));
    let _ = audio_engine.reclaim_garbage();
}

fn build_offline_plugin_host(
    state: &DesktopState,
    project: &ProjectState,
    project_dir: &Path,
    sample_rate: u32,
) -> Option<Arc<dyn PluginSlotProcessor>> {
    if !project_has_active_plugins(project) {
        return None;
    }
    if let Ok(mut mgr) = state.plugin_manager.lock() {
        let _ = hydrate_project_plugin_slots(
            &mut mgr,
            &state.workspace_root,
            project,
            project_dir,
            f64::from(sample_rate),
        );
    }
    Some(Arc::new(ManagedPluginProcessor::new(
        Arc::clone(&state.plugin_manager),
        project_dir.to_path_buf(),
    )))
}

struct PrevAudioSnapshot {
    bpm: f64,
    tempo_map: Vec<TempoChange>,
    time_sig_map: Vec<TimeSignatureChange>,
    prev_fx_count: Option<usize>,
    prev_limiter_active: Option<bool>,
}

impl PrevAudioSnapshot {
    fn capture(project: &ProjectState, cmd_id: &str, params: &Map<String, Value>) -> Self {
        let (prev_fx_count, prev_limiter_active) = if cmd_id == "track.fx" {
            let tid = params.get("track_id").and_then(Value::as_str);
            let fx_id = params.get("fx_id").and_then(Value::as_str);
            let fx_type = params.get("fx_type").and_then(Value::as_str).unwrap_or("");
            let list = match tid {
                Some("master") => Some(project.master_fx.as_slice()),
                Some(id) => project
                    .tracks
                    .iter()
                    .find(|t| t.id == id)
                    .map(|t| t.fx.as_slice()),
                None => None,
            };
            let count = list.map(<[_]>::len);
            let lim_active = list.and_then(|mods| {
                mods.iter()
                    .find(|m| {
                        if let Some(fid) = fx_id {
                            m.id == fid
                        } else {
                            m.fx_type == fx_type
                        }
                    })
                    .filter(|m| m.fx_type.eq_ignore_ascii_case("limiter"))
                    .map(|m| {
                        let bypass = m
                            .params
                            .get("bypass")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        m.enabled && !bypass
                    })
            });
            (count, lim_active)
        } else {
            (None, None)
        };
        Self {
            bpm: project.transport.bpm,
            tempo_map: if cmd_id == "transport.update" {
                project.transport.tempo_map.clone()
            } else {
                Vec::new()
            },
            time_sig_map: if cmd_id == "transport.update" {
                project.transport.time_sig_map.clone()
            } else {
                Vec::new()
            },
            prev_fx_count,
            prev_limiter_active,
        }
    }
}

/// Try to apply a UI/MCP mutation directly in place on the running real-time audio graph
/// (zero rebuild, zero voice drop, zero reverb wipe). Returns `true` if handled in place.
fn try_apply_live_audio_update(
    audio_engine: &AudioEngine,
    track_id_order: &Mutex<Vec<String>>,
    cmd_id: &str,
    params: &Map<String, Value>,
    prev: &PrevAudioSnapshot,
    project: &ProjectState,
) -> bool {
    match cmd_id {
        "track.mixer" => {
            let Some(tid) = params.get("track_id").and_then(Value::as_str) else {
                return false;
            };
            let order_matches = track_id_order
                .lock()
                .ok()
                .is_some_and(|ids| {
                    ids.len() == project.tracks.len()
                        && ids.iter().zip(project.tracks.iter()).all(|(a, t)| a == &t.id)
                });
            if !order_matches {
                return false;
            }
            let Some((idx, trk)) = project
                .tracks
                .iter()
                .enumerate()
                .find(|(_, t)| t.id == tid)
            else {
                return false;
            };
            let any_solo = project.tracks.iter().any(|t| t.solo);
            let audible = (!trk.mute) && (!any_solo || trk.solo);
            if audio_engine
                .update_track_mixer(
                    idx,
                    audible,
                    trk.armed,
                    trk.volume.clamp(0.0, 2.0) as f32,
                    trk.pan.clamp(-1.0, 1.0) as f32,
                    trk.send_reverb.clamp(0.0, 1.0) as f32,
                    trk.send_delay.clamp(0.0, 1.0) as f32,
                )
                .is_err()
            {
                return false;
            }
            let solo_or_mute_changed = params
                .get("updates")
                .and_then(Value::as_object)
                .is_some_and(|u| u.contains_key("solo") || u.contains_key("mute"));
            if solo_or_mute_changed {
                for (i, t) in project.tracks.iter().enumerate() {
                    if i == idx {
                        continue;
                    }
                    let t_aud = (!t.mute) && (!any_solo || t.solo);
                    let _ = audio_engine.update_track_audible(i, t_aud);
                }
            }
            let _ = audio_engine.reclaim_garbage();
            true
        }
        "track.synth" => {
            let Some(tid) = params.get("track_id").and_then(Value::as_str) else {
                return false;
            };
            let order_matches = track_id_order
                .lock()
                .ok()
                .is_some_and(|ids| {
                    ids.len() == project.tracks.len()
                        && ids.iter().zip(project.tracks.iter()).all(|(a, t)| a == &t.id)
                });
            if !order_matches {
                return false;
            }
            let Some((idx, trk)) = project
                .tracks
                .iter()
                .enumerate()
                .find(|(_, t)| t.id == tid)
            else {
                return false;
            };
            let ok = audio_engine
                .update_track_synth(idx, trk.instrument.synth.clone())
                .is_ok();
            let _ = audio_engine.reclaim_garbage();
            ok
        }
        "track.fx" => {
            if params.get("remove").and_then(Value::as_bool).unwrap_or(false) {
                return false;
            }
            // Sidechain routing changes alter topological pass_order -> require full rebuild.
            if let Some(p) = params.get("params").and_then(Value::as_object)
                && (p.contains_key("sidechain_track_id") || p.contains_key("sidechain_bus"))
            {
                return false;
            }
            let Some(tid) = params.get("track_id").and_then(Value::as_str) else {
                return false;
            };
            let fx_id = params.get("fx_id").and_then(Value::as_str);
            let fx_type = params.get("fx_type").and_then(Value::as_str).unwrap_or("");
            let Some(prev_count) = prev.prev_fx_count else {
                return false;
            };
            let find_mod = |mods: &[virgo_model::FXModule]| -> Option<virgo_model::FXModule> {
                mods.iter()
                    .find(|m| {
                        if let Some(fid) = fx_id {
                            m.id == fid
                        } else {
                            m.fx_type == fx_type
                        }
                    })
                    .cloned()
            };
            if tid == "master" {
                if project.master_fx.len() != prev_count {
                    return false;
                }
                let Some(m) = find_mod(&project.master_fx) else {
                    return false;
                };
                let ok = audio_engine
                    .update_master_fx(m.id.clone(), m.enabled, m.params.clone())
                    .is_ok();
                let _ = audio_engine.reclaim_garbage();
                return ok;
            }
            let order_matches = track_id_order
                .lock()
                .ok()
                .is_some_and(|ids| {
                    ids.len() == project.tracks.len()
                        && ids.iter().zip(project.tracks.iter()).all(|(a, t)| a == &t.id)
                });
            if !order_matches {
                return false;
            }
            let Some((idx, trk)) = project
                .tracks
                .iter()
                .enumerate()
                .find(|(_, t)| t.id == tid)
            else {
                return false;
            };
            if trk.fx.len() != prev_count {
                return false;
            }
            let Some(m) = find_mod(&trk.fx) else {
                return false;
            };
            // Toggling a track limiter changes lookahead PDC deficit -> require full rebuild.
            if m.fx_type.eq_ignore_ascii_case("limiter") {
                let bypass = m
                    .params
                    .get("bypass")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let next_active = m.enabled && !bypass;
                if prev.prev_limiter_active != Some(next_active) {
                    return false;
                }
            }
            let ok = audio_engine
                .update_track_fx(idx, m.id.clone(), m.enabled, m.params.clone())
                .is_ok();
            let _ = audio_engine.reclaim_garbage();
            ok
        }
        "transport.update" => {
            let _ = audio_engine.apply_project_transport(&project.transport);
            let _ = audio_engine
                .update_master_volume(project.transport.master_volume.clamp(0.0, 2.0) as f32);
            // BPM or tempo/meter map changes shift compiled sample timestamps and require rebuild.
            (project.transport.bpm - prev.bpm).abs() < 1e-4
                && project.transport.tempo_map == prev.tempo_map
                && project.transport.time_sig_map == prev.time_sig_map
        }
        _ => false,
    }
}

fn is_rapid_ui_param_command(cmd_id: &str) -> bool {
    matches!(
        cmd_id,
        "track.mixer" | "track.synth" | "transport.update" | "track.fx" | "visualizer.configure"
    )
}

fn emit_state_sync(app: &AppHandle, sess: &Session, source: &str, summary: &str) {
    let active_proj = sess.working_project();
    let payload = json!({
        "type": "state_sync",
        "source": source,
        "summary": summary,
        "revision": active_proj.version,
        "can_undo": sess.can_undo(),
        "can_redo": sess.can_redo(),
        "in_transaction": sess.in_transaction(),
        "autosave_enabled": sess.autosave_enabled(),
        "dirty": sess.is_dirty(),
        "project_dir": sess.project_dir().to_string_lossy(),
        "problems": sess.last_problems(),
        "project": active_proj
    });
    let _ = app.emit("virgo:state-sync", payload);
}

fn commit_project_replace(
    app: &AppHandle,
    state: &DesktopState,
    updated: ProjectState,
    summary: &str,
) -> Result<(), String> {
    let updated_val = serde_json::to_value(&updated).map_err(|e| e.to_string())?;
    let mut params = Map::new();
    params.insert("project".into(), updated_val);
    params.insert("push_undo".into(), Value::Bool(true));
    params.insert("summary".into(), Value::String(summary.to_string()));
    let (proj_clone, proj_dir) = {
        state.self_write.mark_self_write();
        let mut sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        sess.execute(
            CommandRequest {
                id: "project.replace".into(),
                params,
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Ui,
        )
        .map_err(|e| e.message)?;
        state.self_write.mark_self_write();
        emit_state_sync(app, &sess, "ui", summary);
        (sess.working_project().clone(), sess.project_dir().to_path_buf())
    };
    state
        .graph_scheduler
        .schedule(proj_clone, proj_dir, false);
    Ok(())
}

/// Apply an atomic mutation directly against the latest `Session` project state inside the mutex,
/// preventing TOCTOU lost-update overwrites after slow background I/O or DSP renders.
fn commit_project_mutation<F>(
    app: &AppHandle,
    state: &DesktopState,
    summary: &str,
    mutate: F,
) -> Result<(), String>
where
    F: FnOnce(&mut ProjectState) -> Result<(), String>,
{
    let (proj_clone, proj_dir) = {
        state.self_write.mark_self_write();
        let mut sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        let mut latest = sess.working_project().clone();
        mutate(&mut latest)?;
        let updated_val = serde_json::to_value(&latest).map_err(|e| e.to_string())?;
        let mut params = Map::new();
        params.insert("project".into(), updated_val);
        params.insert("push_undo".into(), Value::Bool(true));
        params.insert("summary".into(), Value::String(summary.to_string()));
        sess.execute(
            CommandRequest {
                id: "project.replace".into(),
                params,
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Ui,
        )
        .map_err(|e| e.message)?;
        state.self_write.mark_self_write();
        emit_state_sync(app, &sess, "ui", summary);
        (sess.working_project().clone(), sess.project_dir().to_path_buf())
    };
    state
        .graph_scheduler
        .schedule(proj_clone, proj_dir, false);
    Ok(())
}

fn format_engine_status_json(st: &EngineStatus, engine: &AudioEngine) -> Value {
    let meters = engine.meter_snapshot();
    let driver_mode = match st.active_driver_mode {
        DriverMode::WasapiExclusive => "wasapi_exclusive",
        DriverMode::WasapiShared => "wasapi_shared",
    };
    let backend_label = if !st.running {
        "WASAPI Idle (No Output)".to_string()
    } else if st.active_driver_mode == DriverMode::WasapiExclusive {
        "WASAPI Exclusive (Low Latency)".to_string()
    } else if st.fell_back_to_shared {
        "WASAPI Shared (Exclusive Fallback)".to_string()
    } else {
        "WASAPI Shared".to_string()
    };
    json!({
        "driver_mode": driver_mode,
        "output_device_id": st.output_device_id,
        "input_device_id": st.input_device_id,
        "midi_input_port": st.connected_midi_port.as_ref().map(|p| p.name.clone()),
        "sample_rate": st.sample_rate,
        "buffer_frames": st.buffer_frames,
        "playing": meters.playing,
        "recording": st.recording || meters.recording,
        "cpu_load_pct": meters.cpu_load_pct,
        "underruns": meters.underruns,
        "backend_label": backend_label
    })
}

#[tauri::command]
fn virgo_get_state(state: State<'_, DesktopState>) -> Result<Value, String> {
    let sess = state
        .session
        .lock()
        .map_err(|_| "Session lock poisoned".to_string())?;
    let audio_warning = state
        .audio_startup_warning
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let active_proj = sess.working_project();
    Ok(json!({
        "project": active_proj,
        "revision": active_proj.version,
        "can_undo": sess.can_undo(),
        "can_redo": sess.can_redo(),
        "in_transaction": sess.in_transaction(),
        "autosave_enabled": sess.autosave_enabled(),
        "dirty": sess.is_dirty(),
        "project_dir": sess.project_dir().to_string_lossy(),
        "problems": sess.last_problems(),
        "pipe_id": pipe_identifier(&state.workspace_root),
        "audio_warning": audio_warning,
        "logs_dir": state.logger.logs_dir().to_string_lossy()
    }))
}

fn make_host_command_response(
    state: &DesktopState,
    summary: impl Into<String>,
    data: Value,
) -> Result<CommandResponse, CommandError> {
    let sess = state
        .session
        .lock()
        .map_err(|_| CommandError::new(ErrorCode::InternalError, "Session lock poisoned"))?;
    Ok(CommandResponse {
        ok: true,
        revision: sess.project().version,
        can_undo: sess.can_undo(),
        can_redo: sess.can_redo(),
        in_transaction: sess.in_transaction(),
        summary: summary.into(),
        data,
    })
}

fn is_host_runtime_command(cmd_id: &str) -> bool {
    matches!(
        cmd_id,
        "plugin.list"
            | "plugin.scan"
            | "plugin.load"
            | "plugin.remove"
            | "plugin.get_params"
            | "plugin.set_param"
            | "plugin.save_state"
            | "comp.flatten"
            | "project.import_external"
            | "vocal.list_voicebanks"
            | "vocal.generate_harmony"
            | "ai_producer.propose"
            | "ai_producer.apply"
            | "ai_producer.discard"
            | "track.freeze"
    )
}

/// Shared typed command dispatcher invoked identically by BOTH the desktop UI (`virgo_execute`)
/// and external MCP agents connected over the local Windows named pipe (`--attach`).
fn execute_desktop_command(
    app: &AppHandle,
    st: &DesktopState,
    request: CommandRequest,
    source: CommandSource,
) -> Result<CommandResponse, CommandError> {
    let cmd_id = request.id.clone();
    let cmd_params = request.params.clone();

    if is_host_runtime_command(&cmd_id) {
        {
            let sess = st.session.lock().map_err(|_| {
                CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
            })?;
            let _ = sess.validate_request(&request, source)?;
        }
        let map_err = |msg: String| CommandError::new(ErrorCode::InternalError, msg);
        return match cmd_id.as_str() {
            "plugin.list" => {
                let mgr = st.plugin_manager.lock().map_err(|_| {
                    CommandError::new(ErrorCode::InternalError, "Plugin manager lock poisoned")
                })?;
                let data = json!({
                    "plugins": mgr.registry().plugins(),
                    "stats": format_plugin_stats(&mgr),
                    "quarantined": mgr.quarantine().entries()
                });
                drop(mgr);
                make_host_command_response(st, "Listed isolated CLAP/VST3 plugins", data)
            }
            "plugin.scan" => {
                let dirs: Vec<PathBuf> = cmd_params
                    .get("extra_dirs")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .map(PathBuf::from)
                            .collect()
                    })
                    .unwrap_or_default();
                let mut mgr = st.plugin_manager.lock().map_err(|_| {
                    CommandError::new(ErrorCode::InternalError, "Plugin manager lock poisoned")
                })?;
                let _ = mgr.scan_all(&dirs).map_err(|e| map_err(e.to_string()))?;
                let data = json!({
                    "plugins": mgr.registry().plugins(),
                    "stats": format_plugin_stats(&mgr),
                    "quarantined": mgr.quarantine().entries()
                });
                drop(mgr);
                make_host_command_response(st, "Scanned 64-bit CLAP/VST3 plugins", data)
            }
            "plugin.load" => {
                let plugin_id = cmd_params
                    .get("plugin_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let payload = LoadPluginSlotPayload {
                    track_id: cmd_params
                        .get("track_id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    format: cmd_params
                        .get("format")
                        .and_then(Value::as_str)
                        .unwrap_or("clap")
                        .to_string(),
                    path: cmd_params
                        .get("path")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    name: cmd_params
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or(&plugin_id)
                        .to_string(),
                    vendor: cmd_params
                        .get("vendor")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    plugin_id,
                };
                let label = payload.name.clone();
                let data = virgo_plugins_load_slot_sync(app.clone(), st, payload).map_err(map_err)?;
                make_host_command_response(st, format!("Loaded isolated plugin '{label}'"), data)
            }
            "plugin.remove" => {
                let track_id = cmd_params
                    .get("track_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let slot_id = cmd_params
                    .get("slot_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                virgo_plugins_remove_slot_sync(app.clone(), st, track_id, slot_id.clone())
                    .map_err(map_err)?;
                make_host_command_response(
                    st,
                    format!("Removed plugin slot '{slot_id}'"),
                    json!({ "ok": true, "slot_id": slot_id }),
                )
            }
            "plugin.get_params" => {
                let slot_id = cmd_params
                    .get("slot_id")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let mut mgr = st.plugin_manager.lock().map_err(|_| {
                    CommandError::new(ErrorCode::InternalError, "Plugin manager lock poisoned")
                })?;
                let params = mgr.get_params(slot_id).map_err(|e| map_err(e.to_string()))?;
                drop(mgr);
                let data = serde_json::to_value(params).map_err(|e| map_err(e.to_string()))?;
                make_host_command_response(st, format!("Read parameters for '{slot_id}'"), data)
            }
            "plugin.set_param" => {
                let slot_id = cmd_params
                    .get("slot_id")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let param_id = cmd_params
                    .get("param_id")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        CommandError::new(ErrorCode::InvalidParams, "param_id must be integer >= 0")
                    })? as u32;
                let value = cmd_params
                    .get("value")
                    .and_then(Value::as_f64)
                    .ok_or_else(|| {
                        CommandError::new(ErrorCode::InvalidParams, "value must be number")
                    })?;
                let mut mgr = st.plugin_manager.lock().map_err(|_| {
                    CommandError::new(ErrorCode::InternalError, "Plugin manager lock poisoned")
                })?;
                mgr.set_param(slot_id, param_id, value)
                    .map_err(|e| map_err(e.to_string()))?;
                drop(mgr);
                make_host_command_response(
                    st,
                    format!("Set plugin '{slot_id}' param {param_id} = {value:.4}"),
                    json!({ "ok": true, "slot_id": slot_id, "param_id": param_id, "value": value }),
                )
            }
            "plugin.save_state" => {
                let track_id = cmd_params
                    .get("track_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let slot_id = cmd_params
                    .get("slot_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let data = virgo_plugins_save_state_sync(app.clone(), st, track_id, slot_id.clone())
                    .map_err(map_err)?;
                make_host_command_response(
                    st,
                    format!("Saved plugin preset state for '{slot_id}'"),
                    data,
                )
            }
            "comp.flatten" => {
                let track_id = cmd_params
                    .get("track_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let clip_id = cmd_params
                    .get("clip_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let data = virgo_comp_flatten_sync(app.clone(), st, track_id, clip_id.clone())
                    .map_err(map_err)?;
                make_host_command_response(st, format!("Flattened comp clip '{clip_id}'"), data)
            }
            "project.import_external" => {
                let src = cmd_params
                    .get("source_path")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let p = PathBuf::from(src);
                let meta = fs::metadata(&p).map_err(|e| {
                    CommandError::new(ErrorCode::NotFound, format!("Cannot read '{src}': {e}"))
                })?;
                if meta.len() > 256 * 1024 * 1024 {
                    return Err(CommandError::new(
                        ErrorCode::ValidationFailed,
                        "External project file exceeds 256 MB safety limit",
                    ));
                }
                let filename = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("import.mid")
                    .to_string();
                let bytes = fs::read(&p).map_err(|e| {
                    CommandError::new(ErrorCode::IoError, format!("Failed to read '{src}': {e}"))
                })?;
                let data = virgo_import_external_project_sync(app.clone(), st, filename.clone(), bytes)
                    .map_err(map_err)?;
                make_host_command_response(st, format!("Imported external project '{filename}'"), data)
            }
            "vocal.list_voicebanks" => {
                let runtime = st.vocals_engine.runtime_status();
                let list: Vec<Value> = st
                    .vocals_engine
                    .list_voicebanks()
                    .into_iter()
                    .map(|vb| {
                        json!({
                            "id": vb.id,
                            "name": vb.name,
                            "path": vb.root_dir.to_string_lossy(),
                            "languages": vb.languages,
                            "speakers": vb.speakers,
                            "diffsinger_ready": vb.valid,
                            "portrait_path": vb.portrait_path.map(|p| p.to_string_lossy().to_string())
                        })
                    })
                    .collect();
                make_host_command_response(
                    st,
                    "Listed DiffSinger voicebanks",
                    json!({ "runtime": runtime, "voicebanks": list }),
                )
            }
            "vocal.generate_harmony" => {
                let mut val = Value::Object(cmd_params);
                if let Some(obj) = val.as_object_mut()
                    && !obj.contains_key("preset")
                {
                    obj.insert("preset".into(), Value::String("pop_duo".into()));
                }
                let payload: HarmonyPayload = serde_json::from_value(val).map_err(|e| {
                    CommandError::new(ErrorCode::InvalidParams, format!("Invalid harmony params: {e}"))
                })?;
                let data = virgo_vocals_generate_harmony_sync(app.clone(), st, payload)
                    .map_err(map_err)?;
                make_host_command_response(st, "Generated diatonic vocal harmony", data)
            }
            "ai_producer.propose" => {
                let payload: ai_producer::AiProducerRequest =
                    serde_json::from_value(Value::Object(cmd_params)).map_err(|e| {
                        CommandError::new(
                            ErrorCode::InvalidParams,
                            format!("Invalid ai_producer params: {e}"),
                        )
                    })?;
                st.self_write.mark_self_write();
                let (proposal, branch) = ai_producer::propose_branch(
                    &st.session,
                    &st.workspace_root,
                    &st.sf2_cache,
                    &st.asset_cache,
                    &st.vocals_engine,
                    &payload,
                )
                .map_err(map_err)?;
                let (proj_clone, proj_dir) = {
                    let sess = st.session.lock().map_err(|_| {
                        CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
                    })?;
                    st.self_write.mark_self_write();
                    emit_state_sync(
                        app,
                        &sess,
                        source.as_str(),
                        &format!("AI Producer staged '{}'", proposal.title),
                    );
                    (
                        sess.working_project().clone(),
                        sess.project_dir().to_path_buf(),
                    )
                };
                if let Ok(mut guard) = st.ai_producer_branch.lock() {
                    *guard = Some(branch);
                }
                st.graph_scheduler.schedule(proj_clone, proj_dir, false);
                let title = proposal.title.clone();
                let data = serde_json::to_value(&proposal).map_err(|e| map_err(e.to_string()))?;
                make_host_command_response(st, format!("AI Producer staged '{title}'"), data)
            }
            "ai_producer.apply" => {
                let branch_title = st
                    .ai_producer_branch
                    .lock()
                    .ok()
                    .and_then(|mut g| g.take())
                    .map(|b| b.title)
                    .unwrap_or_else(|| "AI Producer Edit".to_string());
                let summary = format!("Applied AI Producer: {branch_title} (1 Undo step)");
                st.self_write.mark_self_write();
                let (proj_clone, proj_dir) = {
                    let mut sess = st.session.lock().map_err(|_| {
                        CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
                    })?;
                    let mut p = Map::new();
                    p.insert("summary".into(), Value::String(summary.clone()));
                    sess.execute(
                        CommandRequest {
                            id: "tx.commit".into(),
                            params: p,
                            expected_revision: None,
                            request_id: None,
                        },
                        source,
                    )?;
                    st.self_write.mark_self_write();
                    emit_state_sync(app, &sess, source.as_str(), &summary);
                    (sess.project().clone(), sess.project_dir().to_path_buf())
                };
                st.graph_scheduler.schedule(proj_clone, proj_dir, false);
                make_host_command_response(
                    st,
                    summary.clone(),
                    json!({ "ok": true, "summary": summary }),
                )
            }
            "ai_producer.discard" => {
                let branch_title = st
                    .ai_producer_branch
                    .lock()
                    .ok()
                    .and_then(|mut g| g.take())
                    .map(|b| b.title)
                    .unwrap_or_else(|| "AI Producer Edit".to_string());
                let summary = format!("Discarded AI Producer branch: {branch_title}");
                st.self_write.mark_self_write();
                let (proj_clone, proj_dir) = {
                    let mut sess = st.session.lock().map_err(|_| {
                        CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
                    })?;
                    if sess.in_transaction() {
                        sess.execute(
                            CommandRequest {
                                id: "tx.rollback".into(),
                                params: Map::new(),
                                expected_revision: None,
                                request_id: None,
                            },
                            source,
                        )?;
                    }
                    st.self_write.mark_self_write();
                    emit_state_sync(app, &sess, source.as_str(), &summary);
                    (sess.project().clone(), sess.project_dir().to_path_buf())
                };
                st.graph_scheduler.schedule(proj_clone, proj_dir, false);
                make_host_command_response(
                    st,
                    summary.clone(),
                    json!({ "ok": true, "summary": summary }),
                )
            }
            "track.freeze" => {
                let track_id = cmd_params
                    .get("track_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing track_id"))?
                    .to_string();
                let (proj_snap, proj_dir, track_name) = {
                    let sess = st.session.lock().map_err(|_| {
                        CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
                    })?;
                    let p = sess.working_project().clone();
                    let tname = p
                        .tracks
                        .iter()
                        .find(|t| t.id == track_id)
                        .map(|t| t.name.clone())
                        .ok_or_else(|| {
                            CommandError::new(
                                ErrorCode::NotFound,
                                format!("Track '{track_id}' not found"),
                            )
                        })?;
                    (p, sess.project_dir().to_path_buf(), tname)
                };
                let sr = st.audio_engine.status().sample_rate.max(44_100);
                let plugin_host: Option<Arc<dyn virgo_media::PluginSlotProcessor>> =
                    if virgo_plugins::project_has_active_plugins(&proj_snap) {
                        if let Ok(mut mgr) = st.plugin_manager.lock() {
                            let _ = virgo_plugins::hydrate_project_plugin_slots(
                                &mut mgr,
                                &st.workspace_root,
                                &proj_snap,
                                &proj_dir,
                                f64::from(sr),
                            );
                        }
                        Some(Arc::new(virgo_plugins::ManagedPluginProcessor::new(
                            Arc::clone(&st.plugin_manager),
                            proj_dir.clone(),
                        )))
                    } else {
                        None
                    };
                let rel_path = virgo_media::render_single_track_freeze(
                    &proj_snap,
                    &track_id,
                    &proj_dir,
                    &st.workspace_root,
                    sr,
                    Some(&st.sf2_cache),
                    Some(&st.asset_cache),
                    plugin_host,
                )
                .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))?;

                let summary = format!("Froze track '{track_name}' to {rel_path}");
                let mut next = {
                    let sess = st.session.lock().map_err(|_| {
                        CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
                    })?;
                    sess.working_project().clone()
                };
                if let Some(trk) = next.tracks.iter_mut().find(|t| t.id == track_id) {
                    trk.frozen = true;
                    trk.frozen_audio_path = Some(rel_path.clone());
                }
                commit_project_replace(app, st, next, &summary)
                    .map_err(|e| CommandError::new(ErrorCode::InternalError, e))?;
                make_host_command_response(
                    st,
                    summary,
                    json!({ "ok": true, "track_id": track_id, "frozen": true, "frozen_audio_path": rel_path }),
                )
            }
            _ => Err(CommandError::new(
                ErrorCode::UnknownCommand,
                format!("Unknown host command '{cmd_id}'"),
            )),
        };
    }

    let mutates = find_spec(&cmd_id).is_none_or(|s| s.mutates);
    let defer_disk = matches!(source, CommandSource::Ui) && mutates && is_rapid_ui_param_command(&cmd_id);
    let switches_project = matches!(cmd_id.as_str(), "project.load" | "project.create");

    let (resp, prev_snap, proj_clone, proj_dir) = {
        let mut sess = st.session.lock().map_err(|_| {
            CommandError::new(ErrorCode::InternalError, "Session lock poisoned")
        })?;
        let prev_snap = PrevAudioSnapshot::capture(sess.working_project(), &cmd_id, &cmd_params);
        if switches_project && sess.is_dirty() {
            st.self_write.mark_self_write();
            let _ = sess.flush_to_disk();
            st.self_write.mark_self_write();
        }
        if !defer_disk && (mutates || cmd_id == "project.save") {
            st.self_write.mark_self_write();
        }
        let resp = if defer_disk {
            sess.execute_deferred(request, source)?
        } else {
            sess.execute(request, source)?
        };
        if defer_disk {
            st.self_write.mark_dirty();
        } else if mutates || cmd_id == "project.save" {
            st.self_write.mark_self_write();
        }
        if mutates || cmd_id == "project.save" {
            emit_state_sync(app, &sess, source.as_str(), &resp.summary);
        }
        if mutates {
            (
                resp,
                prev_snap,
                Some(sess.working_project().clone()),
                sess.project_dir().to_path_buf(),
            )
        } else {
            (resp, prev_snap, None, sess.project_dir().to_path_buf())
        }
    };

    let is_visual_only = cmd_id.starts_with("visualizer.");
    if let Some(proj) = proj_clone
        && !is_visual_only
    {
        if switches_project {
            st.graph_scheduler.schedule(proj, proj_dir, true);
        } else if !try_apply_live_audio_update(
            &st.audio_engine,
            &st.track_id_order,
            &cmd_id,
            &cmd_params,
            &prev_snap,
            &proj,
        ) {
            st.graph_scheduler.schedule(proj, proj_dir, false);
        }
    }
    Ok(resp)
}

#[tauri::command]
async fn virgo_execute(
    app: AppHandle,
    state: State<'_, DesktopState>,
    request: CommandRequest,
) -> Result<CommandResponse, CommandError> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        execute_desktop_command(&app, &st, request, CommandSource::Ui)
    })
    .await
    .map_err(|e| CommandError::new(ErrorCode::InternalError, format!("Task join error: {e}")))?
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
    if enabled && sess.is_dirty() {
        state.self_write.mark_self_write();
        if let Err(err) = sess.flush_to_disk() {
            state
                .logger
                .error("autosave", format!("Immediate flush on re-enable failed: {err}"));
        }
        state.self_write.mark_self_write();
    }
    emit_state_sync(
        &app,
        &sess,
        "ui",
        if enabled {
            "Auto-Save enabled"
        } else {
            "Auto-Save paused"
        },
    );
    Ok(json!({ "autosave_enabled": enabled, "dirty": sess.is_dirty() }))
}

#[tauri::command]
async fn virgo_get_catalog(state: State<'_, DesktopState>) -> Result<Value, String> {
    let ws = state.workspace_root.clone();
    tauri::async_runtime::spawn_blocking(move || assets::build_catalog(&ws))
        .await
        .map_err(|e| e.to_string())
}

/// Strictly confined binary audio/SoundFont reader (blocks `.virgo-secrets.json`, dotfiles, non-audio).
/// Resolves project-relative paths inside the active `project_dir` first, then `workspace_root`.
#[tauri::command]
async fn virgo_read_audio_asset(
    state: State<'_, DesktopState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let ws = state.workspace_root.clone();
    let proj_dir = state
        .session
        .lock()
        .map(|s| s.project_dir().to_path_buf())
        .unwrap_or_else(|_| ws.clone());
    let logger = Arc::clone(&state.logger);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        assets::read_allowed_audio_asset(&proj_dir, &path)
            .or_else(|_| assets::read_allowed_audio_asset(&ws, &path))
            .map_err(|e| {
                logger.warn("audio.asset", format!("read_allowed_audio_asset('{path}') failed: {e}"));
                e
            })
    })
    .await
    .map_err(|e| e.to_string())??;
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
async fn virgo_sfx_upload(
    state: State<'_, DesktopState>,
    filename: String,
    category: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let ws = state.workspace_root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        assets::import_sfx_bytes(&ws, &filename, &category, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_import_soundfont(
    state: State<'_, DesktopState>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let ws = state.workspace_root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        assets::import_soundfont_bytes(&ws, &filename, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize)]
struct UploadedFileEntry {
    filename: String,
    bytes: Vec<u8>,
}

#[tauri::command]
async fn virgo_import_drum_kit(
    state: State<'_, DesktopState>,
    kit_name: String,
    files: Vec<UploadedFileEntry>,
) -> Result<Value, String> {
    let ws = state.workspace_root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let tuples: Vec<(String, Vec<u8>)> = files
            .into_iter()
            .map(|f| (f.filename, f.bytes))
            .collect();
        assets::import_drum_kit_files(&ws, &kit_name, &tuples)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_import_voicebank(
    state: State<'_, DesktopState>,
    filename: String,
    name: Option<String>,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let ws = state.workspace_root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        assets::import_voicebank_zip_bytes(&ws, &filename, &bytes, name.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ============================================================================
// Session Management (Trashcan / Cover Art / Duplicate / Metadata),
// Custom Templates, Portable Track Presets & Floating Vocal Studio OS Window
// ============================================================================

#[tauri::command]
fn virgo_set_session_entered(state: State<'_, DesktopState>, entered: bool) -> bool {
    state.session_entered.store(entered, Ordering::Release);
    entered
}

#[tauri::command]
fn virgo_get_session_entered(state: State<'_, DesktopState>) -> Value {
    let entered = state.session_entered.load(Ordering::Acquire);
    let (active_name, active_path) = state
        .session
        .lock()
        .map(|s| {
            (
                s.working_project().name.clone(),
                s.project_dir().to_string_lossy().to_string(),
            )
        })
        .unwrap_or_default();
    json!({
        "entered": entered,
        "active_name": active_name,
        "active_path": active_path,
    })
}

#[tauri::command]
fn virgo_project_trash(
    app: AppHandle,
    state: State<'_, DesktopState>,
    project_path: String,
) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let target = PathBuf::from(&project_path);

    // Check if the trashed session is currently loaded in memory
    let is_active = state
        .session
        .lock()
        .map(|s| s.project_dir() == target.as_path())
        .unwrap_or(false);

    let res = studio_library::move_project_to_trash(&projects_dir, &target)?;

    if is_active {
        state.session_entered.store(false, Ordering::Release);
        // Load another available project in memory (or fresh unsaved placeholder) so state stays valid
        let next_projects = state
            .session
            .lock()
            .map(|s| s.list_saved_projects())
            .unwrap_or_default();
        if let Some(first_path) = next_projects
            .first()
            .and_then(|v| v.get("file_path"))
            .and_then(Value::as_str)
        {
            let mut params = Map::new();
            params.insert("project_path".into(), Value::String(first_path.to_string()));
            if let Ok(mut sess) = state.session.lock() {
                state.self_write.mark_self_write();
                let _ = sess.execute(
                    CommandRequest {
                        id: "project.load".into(),
                        params,
                        expected_revision: None,
                        request_id: None,
                    },
                    CommandSource::Ui,
                );
                emit_state_sync(&app, &sess, "ui", "Moved session to Trash");
            }
        }
    }
    let _ = app.emit("virgo:projects-updated", json!({ "action": "trash" }));
    Ok(res)
}

#[tauri::command]
fn virgo_project_trash_list(state: State<'_, DesktopState>) -> Value {
    let projects_dir = state.workspace_root.join("projects");
    json!({ "items": studio_library::list_trash(&projects_dir) })
}

#[tauri::command]
fn virgo_project_restore(
    app: AppHandle,
    state: State<'_, DesktopState>,
    trash_path: String,
) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let res = studio_library::restore_project_from_trash(&projects_dir, Path::new(&trash_path))?;
    let _ = app.emit("virgo:projects-updated", json!({ "action": "restore" }));
    Ok(res)
}

#[tauri::command]
fn virgo_project_delete_permanent(
    app: AppHandle,
    state: State<'_, DesktopState>,
    trash_path: String,
) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let res = studio_library::delete_trash_entry_permanently(&projects_dir, Path::new(&trash_path))?;
    let _ = app.emit("virgo:projects-updated", json!({ "action": "delete_permanent" }));
    Ok(res)
}

#[tauri::command]
fn virgo_project_empty_trash(app: AppHandle, state: State<'_, DesktopState>) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let res = studio_library::empty_trash(&projects_dir)?;
    let _ = app.emit("virgo:projects-updated", json!({ "action": "empty_trash" }));
    Ok(res)
}

#[tauri::command]
fn virgo_project_duplicate(
    app: AppHandle,
    state: State<'_, DesktopState>,
    project_path: String,
    new_name: Option<String>,
) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let res = studio_library::duplicate_project(
        &projects_dir,
        Path::new(&project_path),
        new_name.as_deref(),
    )?;
    let _ = app.emit("virgo:projects-updated", json!({ "action": "duplicate" }));
    Ok(res)
}

#[tauri::command]
fn virgo_project_update_meta(
    app: AppHandle,
    state: State<'_, DesktopState>,
    project_path: String,
    patch: studio_library::ProjectMetaPatch,
) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let target = PathBuf::from(&project_path);
    let updated = studio_library::update_project_metadata(&projects_dir, &target, patch)?;

    // If this project is currently active in memory, sync live session too!
    let is_active = state
        .session
        .lock()
        .map(|s| s.project_dir() == target.as_path())
        .unwrap_or(false);
    if is_active {
        let _ = commit_project_replace(
            &app,
            &state,
            updated.clone(),
            &format!("Updated details for '{}'", updated.name),
        );
    }
    let _ = app.emit("virgo:projects-updated", json!({ "action": "update_meta" }));
    Ok(json!({
        "ok": true,
        "name": updated.name,
        "genre": updated.genre,
        "bpm": updated.transport.bpm,
        "key": updated.transport.key,
        "scale": updated.transport.scale,
        "notes": updated.notes,
        "cover_art_path": updated.cover_art_path,
    }))
}

#[tauri::command]
async fn virgo_project_set_cover_art(
    app: AppHandle,
    state: State<'_, DesktopState>,
    project_path: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let st = state.inner().clone();
    let projects_dir = st.workspace_root.join("projects");
    let target = PathBuf::from(&project_path);
    let rel_cover = tauri::async_runtime::spawn_blocking(move || {
        studio_library::set_project_cover_art(&projects_dir, &target, &filename, &bytes)
    })
    .await
    .map_err(|e| e.to_string())??;

    // Sync active session cover_art_path if matching
    let is_active = st
        .session
        .lock()
        .map(|s| s.project_dir() == Path::new(&project_path))
        .unwrap_or(false);
    if is_active {
        let _ = commit_project_mutation(
            &app,
            &st,
            "Updated session cover art",
            |proj| {
                proj.cover_art_path = Some(rel_cover.clone());
                Ok(())
            },
        );
    }
    let _ = app.emit("virgo:projects-updated", json!({ "action": "cover_art" }));
    Ok(json!({ "ok": true, "cover_art_path": rel_cover }))
}

#[tauri::command]
async fn virgo_project_read_cover(
    state: State<'_, DesktopState>,
    project_path: String,
    rel_cover: String,
) -> Result<String, String> {
    let projects_dir = state.workspace_root.join("projects");
    tauri::async_runtime::spawn_blocking(move || {
        studio_library::read_project_cover_data_url(
            &projects_dir,
            Path::new(&project_path),
            &rel_cover,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn virgo_templates_list(state: State<'_, DesktopState>) -> Value {
    json!({ "templates": studio_library::list_custom_templates(&state.workspace_root) })
}

#[tauri::command]
fn virgo_template_save(
    state: State<'_, DesktopState>,
    project_path: Option<String>,
    name: String,
    genre: String,
    description: String,
) -> Result<Value, String> {
    let (proj, src_dir) = if let Some(pp) = project_path.filter(|s| !s.trim().is_empty()) {
        let projects_dir = state.workspace_root.join("projects");
        let dir = confine_path(&projects_dir, Path::new(&pp)).map_err(|e| e.to_string())?;
        let p = studio_library::load_any_project(&dir)?;
        (p, dir)
    } else {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        (sess.working_project().clone(), sess.project_dir().to_path_buf())
    };
    studio_library::save_custom_template(
        &state.workspace_root,
        &proj,
        &src_dir,
        &name,
        &genre,
        &description,
    )
}

#[tauri::command]
fn virgo_template_create_project(
    app: AppHandle,
    state: State<'_, DesktopState>,
    template_id: String,
    project_name: String,
) -> Result<Value, String> {
    let projects_dir = state.workspace_root.join("projects");
    let (_proj, dest) = studio_library::create_project_from_template(
        &state.workspace_root,
        &projects_dir,
        &template_id,
        &project_name,
    )?;

    let mut params = Map::new();
    params.insert(
        "project_path".into(),
        Value::String(dest.to_string_lossy().to_string()),
    );
    let (proj_clone, proj_dir) = {
        state.self_write.mark_self_write();
        let mut sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        sess.execute(
            CommandRequest {
                id: "project.load".into(),
                params,
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Ui,
        )
        .map_err(|e| e.message)?;
        state.session_entered.store(true, Ordering::Release);
        emit_state_sync(&app, &sess, "ui", &format!("Created '{}' from template", project_name));
        (sess.working_project().clone(), sess.project_dir().to_path_buf())
    };
    state.graph_scheduler.schedule(proj_clone.clone(), proj_dir, true);
    let _ = app.emit("virgo:projects-updated", json!({ "action": "create_from_template" }));
    Ok(json!({ "ok": true, "project": proj_clone }))
}

#[tauri::command]
fn virgo_template_delete(state: State<'_, DesktopState>, template_id: String) -> Result<Value, String> {
    studio_library::delete_custom_template(&state.workspace_root, &template_id)
}

#[tauri::command]
fn virgo_presets_list(state: State<'_, DesktopState>) -> Value {
    json!({ "presets": studio_library::list_track_presets(&state.workspace_root) })
}

#[tauri::command]
fn virgo_preset_save(
    app: AppHandle,
    state: State<'_, DesktopState>,
    name: String,
    category: String,
    description: String,
    track_ids: Vec<String>,
) -> Result<Value, String> {
    let (proj, proj_dir) = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        (sess.working_project().clone(), sess.project_dir().to_path_buf())
    };
    let res = studio_library::save_track_preset(
        &state.workspace_root,
        &proj,
        &proj_dir,
        &name,
        &category,
        &description,
        &track_ids,
    )?;
    let _ = app.emit("virgo:presets-updated", json!({ "action": "save" }));
    Ok(res)
}

#[tauri::command]
fn virgo_preset_apply(
    app: AppHandle,
    state: State<'_, DesktopState>,
    preset_id: String,
) -> Result<Value, String> {
    let dest_dir = state
        .session
        .lock()
        .map_err(|_| "Session lock poisoned".to_string())?
        .project_dir()
        .to_path_buf();

    let (preset_name, new_tracks) =
        studio_library::materialize_preset_tracks(&state.workspace_root, &preset_id, &dest_dir)?;
    let added_count = new_tracks.len();
    let first_id = new_tracks.first().map(|t| t.id.clone());
    let summary = format!(
        "Loaded preset '{preset_name}' ({added_count} track{})",
        if added_count == 1 { "" } else { "s" }
    );
    commit_project_mutation(&app, &state, &summary, |proj| {
        proj.tracks.extend(new_tracks);
        Ok(())
    })?;
    Ok(json!({
        "ok": true,
        "name": preset_name,
        "added_tracks": added_count,
        "first_track_id": first_id,
    }))
}

#[tauri::command]
fn virgo_preset_delete(
    app: AppHandle,
    state: State<'_, DesktopState>,
    preset_id: String,
) -> Result<Value, String> {
    let res = studio_library::delete_track_preset(&state.workspace_root, &preset_id)?;
    let _ = app.emit("virgo:presets-updated", json!({ "action": "delete" }));
    Ok(res)
}

#[tauri::command]
async fn virgo_vocal_studio_synthesize(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bpm = payload
            .get("bpm")
            .and_then(Value::as_f64)
            .unwrap_or(120.0)
            .clamp(40.0, 240.0);
        let language = payload
            .get("language")
            .and_then(Value::as_str)
            .unwrap_or("auto")
            .to_string();
        let voicebank = payload
            .get("voicebank")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let backend = payload
            .get("backend")
            .and_then(Value::as_str)
            .unwrap_or("diffsinger_onnx")
            .to_string();
        let notes_in = payload
            .get("notes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if notes_in.is_empty() {
            return Err("Add at least one vocal note on the piano canvas before synthesizing".to_string());
        }

        let mut events: Vec<SingingNoteEvent> = Vec::with_capacity(notes_in.len());
        for n in &notes_in {
            let pitch = n.get("pitch").and_then(Value::as_i64).unwrap_or(64).clamp(36, 96) as i32;
            let sb = n.get("start_beat").and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
            let db = n.get("duration_beat").and_then(Value::as_f64).unwrap_or(1.0).max(0.125);
            let vel = n.get("velocity").and_then(Value::as_i64).unwrap_or(104).clamp(1, 127) as i32;
            let lyr = n
                .get("lyric")
                .and_then(Value::as_str)
                .unwrap_or("la")
                .trim()
                .to_string();
            let mut ev = SingingNoteEvent::new(pitch, sb, db, if lyr.is_empty() { "la" } else { &lyr });
            ev.velocity = vel;
            events.push(ev);
        }

        let opts = VoiceSynthesisOptions {
            bpm,
            vibrato_rate_hz: payload.get("vibrato_rate_hz").and_then(Value::as_f64).unwrap_or(5.4),
            vibrato_depth_cents: payload.get("vibrato_depth_cents").and_then(Value::as_f64).unwrap_or(20.0),
            breathiness: payload.get("breathiness").and_then(Value::as_f64).unwrap_or(0.14),
            formant_shift_st: payload.get("formant_shift_st").and_then(Value::as_f64).unwrap_or(0.0),
            brightness: payload.get("brightness").and_then(Value::as_f64).unwrap_or(0.68),
            voicebank_name: voicebank,
            backend,
            language,
            ..VoiceSynthesisOptions::default()
        };

        let rendered = st
            .vocals_engine
            .synthesize_singing(&events, &opts, 44_100)
            .map_err(|e| e.to_string())?;

        let drafts_dir = st.workspace_root.join("assets").join("vocal_studio").join("drafts");
        fs::create_dir_all(&drafts_dir).map_err(|e| e.to_string())?;
        let draft_id = new_id("vocdraft");
        let wav_name = format!("{draft_id}.wav");
        let wav_path = drafts_dir.join(&wav_name);
        write_stereo_wav_f32(&wav_path, &rendered.samples, rendered.sample_rate)
            .map_err(|e| e.to_string())?;

        let mut left = Vec::with_capacity(rendered.frame_count);
        let mut right = Vec::with_capacity(rendered.frame_count);
        for &[l, r] in rendered.samples.as_chunks::<2>().0 {
            left.push(l);
            right.push(r);
        }
        let peaks: Vec<f64> = compute_waveform_peaks(&left, &right, 160)
            .into_iter()
            .map(f64::from)
            .collect();
        let dur_beats = (rendered.duration_secs() * bpm / 60.0).max(0.5);

        Ok(json!({
            "ok": true,
            "audio_path": format!("assets/vocal_studio/drafts/{wav_name}"),
            "duration_beats": dur_beats,
            "duration_secs": rendered.duration_secs(),
            "sample_rate": rendered.sample_rate,
            "peaks": peaks,
            "active_provider": rendered.active_provider,
            "voicebank_used": rendered.voicebank_used,
            "language_used": rendered.language_used,
            "backend_used": rendered.backend_used,
            "cache_hits": rendered.cache_hits,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_vocal_studio_send(
    app: AppHandle,
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let st = state.inner().clone();
    let app_clone = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let src_audio_rel = payload
            .get("audio_path")
            .and_then(Value::as_str)
            .ok_or_else(|| "Synthesize or record a vocal phrase first".to_string())?;
        let src_wav = confine_path(&st.workspace_root, Path::new(src_audio_rel))
            .map_err(|e| e.to_string())?;
        if !src_wav.is_file() {
            return Err(format!("Vocal audio file not found: {src_audio_rel}"));
        }

        let clip_name = payload
            .get("clip_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Vocal Studio Lead")
            .to_string();
        let lyrics = payload
            .get("lyrics")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let voicebank = payload
            .get("voicebank")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(ToString::to_string);
        let bpm = payload.get("bpm").and_then(Value::as_f64).unwrap_or(120.0).clamp(40.0, 240.0);
        let key = payload.get("key").and_then(Value::as_str).unwrap_or("C").to_string();
        let scale = payload.get("scale").and_then(Value::as_str).unwrap_or("minor").to_string();
        let create_new_name = payload
            .get("create_new_project_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let target_project_path = payload
            .get("target_project_path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        // 1. Switch or create destination session if requested
        if let Some(new_proj_name) = create_new_name {
            let mut params = Map::new();
            params.insert("name".into(), Value::String(new_proj_name));
            params.insert("genre".into(), Value::String("Vocal Session".into()));
            params.insert("bpm".into(), Value::from(bpm));
            params.insert("key".into(), Value::String(key));
            params.insert("scale".into(), Value::String(scale));
            params.insert("with_starter_tracks".into(), Value::Bool(false));
            let mut sess = st.session.lock().map_err(|_| "Session lock poisoned".to_string())?;
            st.self_write.mark_self_write();
            sess.execute(
                CommandRequest {
                    id: "project.create".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Ui,
            )
            .map_err(|e| e.message)?;
        } else if let Some(tp) = target_project_path {
            let mut params = Map::new();
            params.insert("project_path".into(), Value::String(tp));
            let mut sess = st.session.lock().map_err(|_| "Session lock poisoned".to_string())?;
            st.self_write.mark_self_write();
            sess.execute(
                CommandRequest {
                    id: "project.load".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Ui,
            )
            .map_err(|e| e.message)?;
        }

        let (proj_dir, target_bpm) = {
            let sess = st.session.lock().map_err(|_| "Session lock poisoned".to_string())?;
            (
                sess.project_dir().to_path_buf(),
                sess.working_project().transport.bpm.clamp(20.0, 300.0),
            )
        };

        // 2. Copy synthesized WAV into destination project's assets/audio/
        let clip_id = new_id("clip");
        let audio_dir = proj_dir.join("assets").join("audio");
        fs::create_dir_all(&audio_dir).map_err(|e| e.to_string())?;
        let wav_name = format!("{clip_id}_raw.wav");
        let dest_wav = audio_dir.join(&wav_name);
        fs::copy(&src_wav, &dest_wav).map_err(|e| format!("Failed copying vocal WAV: {e}"))?;

        let dec = decode_audio_file(&dest_wav).map_err(|e| e.to_string())?;
        let dur_beats = (dec.duration_sec() * target_bpm / 60.0).max(0.5);
        let peaks: Vec<f64> = compute_waveform_peaks(&dec.left, &dec.right, 160)
            .into_iter()
            .map(f64::from)
            .collect();

        let clip_notes: Vec<MidiNote> = payload
            .get("notes")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|n| MidiNote {
                        id: new_id("note"),
                        pitch: n.get("pitch").and_then(Value::as_i64).unwrap_or(64).clamp(36, 96) as i32,
                        start_beat: n.get("start_beat").and_then(Value::as_f64).unwrap_or(0.0).max(0.0),
                        duration_beat: n.get("duration_beat").and_then(Value::as_f64).unwrap_or(1.0).max(0.125),
                        velocity: n.get("velocity").and_then(Value::as_i64).unwrap_or(104).clamp(1, 127) as i32,
                        lyric: n.get("lyric").and_then(Value::as_str).map(ToString::to_string),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let clip = Clip {
            id: clip_id.clone(),
            name: clip_name.clone(),
            clip_type: "audio".to_string(),
            start_beat: payload.get("start_beat").and_then(Value::as_f64).unwrap_or(0.0).max(0.0),
            duration_beats: dur_beats,
            notes: clip_notes,
            raw_audio_path: Some(format!("assets/audio/{wav_name}")),
            use_processed: false,
            waveform_peaks: peaks,
            vocaloid_lyrics: if lyrics.trim().is_empty() { None } else { Some(lyrics) },
            vocaloid_backend: "diffsinger_onnx".to_string(),
            voicebank,
            ..Clip::default()
        };

        let mut new_track = Track {
            id: new_id("trk"),
            name: clip_name.clone(),
            track_type: "audio".to_string(),
            bus: "vocals".to_string(),
            color: "#ec4899".to_string(),
            clips: vec![clip],
            ..Track::default()
        };
        new_track.instrument.engine = "audio".to_string();
        new_track.instrument.preset_name = "Vocal Studio".to_string();
        let new_track_id = new_track.id.clone();

        let summary = format!("Sent '{}' from Vocal Studio to Pro Studio", clip_name);
        commit_project_mutation(&app_clone, &st, &summary, |proj| {
            proj.tracks.push(new_track);
            Ok(())
        })?;
        st.session_entered.store(true, Ordering::Release);

        let proj_name = st
            .session
            .lock()
            .map(|s| s.working_project().name.clone())
            .unwrap_or_default();

        let _ = app_clone.emit(
            "virgo:focus-pro-studio",
            json!({
                "track_id": new_track_id,
                "clip_id": clip_id,
                "project_name": proj_name,
            }),
        );
        let _ = app_clone.emit("virgo:projects-updated", json!({ "action": "vocal_send" }));

        Ok(json!({
            "ok": true,
            "project_name": proj_name,
            "track_id": new_track_id,
            "clip_id": clip_id,
        }))
    })
    .await
    .map_err(|e| e.to_string())??;

    // Bring main Virgo Studio window to the front seamlessly
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
    Ok(res)
}

#[tauri::command]
async fn virgo_vocal_studio_save_to_library(
    app: AppHandle,
    state: State<'_, DesktopState>,
    audio_path: String,
    name: String,
    category: Option<String>,
) -> Result<Value, String> {
    let ws = state.workspace_root.clone();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let src = confine_path(&ws, Path::new(&audio_path)).map_err(|e| e.to_string())?;
        if !src.is_file() {
            return Err("Vocal audio file not found".to_string());
        }
        let bytes = fs::read(&src).map_err(|e| e.to_string())?;
        let safe = name
            .trim()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ' { c } else { '_' })
            .collect::<String>()
            .trim()
            .to_string();
        let filename = format!("{}.wav", if safe.is_empty() { "Vocal_Phrase" } else { &safe });
        let cat = category
            .filter(|c| !c.trim().is_empty())
            .unwrap_or_else(|| "Vocals".to_string());
        let res = assets::import_sfx_bytes(&ws, &filename, &cat, &bytes)?;
        let _ = app_clone.emit("virgo:library-updated", json!({ "category": cat }));
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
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

#[tauri::command]
fn virgo_open_folder(
    state: State<'_, DesktopState>,
    folder_path: Option<String>,
) -> Result<bool, String> {
    let proj_dir = state
        .session
        .lock()
        .map(|s| s.project_dir().to_path_buf())
        .unwrap_or_else(|_| state.workspace_root.join("projects"));
    let default_dir = proj_dir.join("exports");
    let requested = folder_path
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_dir);

    let safe_path = confine_path(&state.workspace_root, &requested)
        .or_else(|_| confine_path(&proj_dir, &requested))
        .map_err(|e| e.to_string())?;
    if !safe_path.exists() {
        if safe_path.extension().is_some() {
            return Err(format!("File does not exist: {}", safe_path.to_string_lossy()));
        }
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
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        Command::new(opener)
            .arg(&safe_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(true)
}

#[tauri::command]
fn virgo_open_url(state: State<'_, DesktopState>, url: String) -> Result<bool, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| {
                state.logger.error("desktop.url", format!("Failed to open URL '{trimmed}': {e}"));
                e.to_string()
            })?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        Command::new(opener)
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    state.logger.info("desktop.url", format!("Opened external URL: {trimmed}"));
    Ok(true)
}

// ===========================================================================
// Diagnostics, Structured Logs & Crash Report Bundle Commands
// ===========================================================================

#[derive(Deserialize)]
struct FrontendLogPayload {
    level: String,
    target: String,
    message: String,
    #[serde(default)]
    details: Option<String>,
    #[serde(default)]
    write_crash_report: bool,
}

#[tauri::command]
fn virgo_log_frontend_event(
    state: State<'_, DesktopState>,
    payload: FrontendLogPayload,
) -> Result<Value, String> {
    let lvl = LogLevel::from_str_lossy(&payload.level);
    let mut crash_path = None;
    if payload.write_crash_report || lvl == LogLevel::Crash {
        crash_path = state
            .logger
            .write_crash_report(
                &payload.target,
                &payload.message,
                payload.details.as_deref().unwrap_or(&payload.message),
            )
            .map(|p| p.to_string_lossy().to_string());
    } else {
        state.logger.log(lvl, &payload.target, &payload.message);
    }
    Ok(json!({
        "ok": true,
        "crash_report_path": crash_path
    }))
}

#[tauri::command]
fn virgo_logs_tail(
    state: State<'_, DesktopState>,
    limit: Option<usize>,
    level: Option<String>,
) -> Value {
    let entries = state.logger.tail(limit.unwrap_or(200), level.as_deref());
    let crashes = state.logger.list_crash_reports();
    json!({
        "logs_dir": state.logger.logs_dir().to_string_lossy(),
        "log_file": state.logger.log_file_path().to_string_lossy(),
        "plugin_log_file": state.logger.plugin_host_log_path().to_string_lossy(),
        "entries": entries,
        "crash_reports": crashes
    })
}

#[tauri::command]
fn virgo_logs_clear(state: State<'_, DesktopState>) -> Value {
    state.logger.clear_memory();
    json!({ "ok": true })
}

#[tauri::command]
fn virgo_logs_export_bundle(
    state: State<'_, DesktopState>,
    note: Option<String>,
) -> Result<Value, String> {
    let st = state.audio_engine.status();
    let audio_json = format_engine_status_json(&st, &state.audio_engine);
    let proj_summary = state
        .session
        .lock()
        .map(|s| {
            let p = s.working_project();
            json!({
                "name": p.name,
                "genre": p.genre,
                "bpm": p.transport.bpm,
                "time_signature": format!("{}/{}", p.transport.time_signature_num, p.transport.time_signature_den),
                "tracks_count": p.tracks.len(),
                "revision": p.version,
                "in_transaction": s.in_transaction(),
                "autosave_enabled": s.autosave_enabled(),
                "problems_count": s.last_problems().len()
            })
        })
        .unwrap_or_else(|_| json!({ "status": "unavailable" }));

    let (path, content) = state
        .logger
        .export_bug_report(&audio_json, &proj_summary, note.as_deref())?;
    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "content": content
    }))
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
async fn virgo_check_update(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let ws = state.workspace_root.clone();
    let local_changelog = read_local_changelog(&ws);

    // 1. Prefer cryptographically verified Ed25519 Tauri Updater (`latest.json` on GitHub Releases).
    if let Ok(updater) = app.updater()
        && let Ok(Some(upd)) = updater.check().await
    {
        let latest = upd.version.trim_start_matches(['v', 'V']).to_string();
        let body = upd.body.unwrap_or_default();
        let combined_changelog = if body.trim().is_empty() {
            local_changelog
        } else if local_changelog.trim().is_empty() {
            body.clone()
        } else {
            format!("## [v{latest}]\n\n{body}\n\n---\n\n{local_changelog}")
        };
        return Ok(json!({
            "currentVersion": current,
            "latestVersion": latest,
            "updateAvailable": true,
            "signedUpdaterAvailable": true,
            "summary": body,
            "changelog": combined_changelog,
            "releaseUrl": "https://github.com/aikayaest/Project-Virgo-Studio/releases/latest",
            "error": Value::Null
        }));
    }

    // 2. Resilient multi-source fallback when no signed `latest.json` release is available yet:
    //    (a) GitHub Releases API (`releases/latest`),
    //    (b) GitHub Tags API (`tags?per_page=100` so worktree tags never crowd out real semver tags),
    //    (c) `raw.githubusercontent.com/.../main/package.json` (unaffected by GitHub REST 60 req/hr limit).
    //    Also fetches remote `CHANGELOG.md` from `main` whenever a newer version is detected!
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(6)))
            .build()
            .new_agent();
        let ua = format!("Virgo-Studio/{current}");

        let is_clean_semver = |s: &str| {
            let trimmed = s.trim().trim_start_matches(['v', 'V']);
            trimmed.split('.').count() == 3
                && trimmed
                    .split('.')
                    .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
        };

        let mut candidates: Vec<String> = Vec::new();
        let mut release_summary = String::new();
        let mut release_url =
            "https://github.com/aikayaest/Project-Virgo-Studio/tags".to_string();
        let mut last_error: Option<String> = None;

        // 2a. GitHub Releases API (preferred public channel when a Release exists)
        if let Ok(mut r) = agent
            .get("https://api.github.com/repos/aikayaest/Project-Virgo-Studio/releases/latest")
            .header("User-Agent", &ua)
            .header("Accept", "application/vnd.github+json")
            .call()
            && let Ok(rel_json) = r.body_mut().read_json::<Value>()
            && let Some(tag) = rel_json.get("tag_name").and_then(Value::as_str)
            && is_clean_semver(tag)
        {
            candidates.push(tag.trim_start_matches(['v', 'V']).to_string());
            release_url = rel_json
                .get("html_url")
                .and_then(Value::as_str)
                .unwrap_or("https://github.com/aikayaest/Project-Virgo-Studio/releases/latest")
                .to_string();
            if let Some(body) = rel_json.get("body").and_then(Value::as_str) {
                release_summary = body.to_string();
            }
        }

        // 2b. GitHub Tags API (`per_page=100` so worktree tags can't push semver tags off page 1)
        match agent
            .get("https://api.github.com/repos/aikayaest/Project-Virgo-Studio/tags?per_page=100")
            .header("User-Agent", &ua)
            .header("Accept", "application/vnd.github+json")
            .call()
        {
            Ok(mut r) => match r.body_mut().read_json::<Value>() {
                Ok(Value::Array(tags)) => {
                    for t in &tags {
                        if let Some(name) = t.get("name").and_then(Value::as_str)
                            && is_clean_semver(name)
                        {
                            candidates.push(name.trim_start_matches(['v', 'V']).to_string());
                        }
                    }
                }
                _ => {
                    last_error = Some("Invalid GitHub tags response".to_string());
                }
            },
            Err(e) => {
                last_error = Some(e.to_string());
            }
        }

        // 2c. Raw `main/package.json` fallback (no GitHub REST rate limit!)
        if let Ok(mut r) = agent
            .get("https://raw.githubusercontent.com/aikayaest/Project-Virgo-Studio/main/package.json")
            .header("User-Agent", &ua)
            .call()
            && let Ok(pkg_json) = r.body_mut().read_json::<Value>()
            && let Some(ver) = pkg_json.get("version").and_then(Value::as_str)
            && is_clean_semver(ver)
        {
            candidates.push(ver.trim_start_matches(['v', 'V']).to_string());
        }

        candidates.sort_by(|a, b| compare_semver(b, a));
        let latest = candidates.into_iter().next();
        let error = if latest.is_some() { None } else { last_error };

        let update_available = latest
            .as_deref()
            .is_some_and(|l| compare_semver(l, &current).is_gt());

        // Fetch remote CHANGELOG.md from `main` when a newer version is available so the modal shows what's new.
        let changelog = if update_available {
            agent
                .get("https://raw.githubusercontent.com/aikayaest/Project-Virgo-Studio/main/CHANGELOG.md")
                .header("User-Agent", &ua)
                .call()
                .ok()
                .and_then(|mut r| r.body_mut().read_to_string().ok())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(local_changelog)
        } else {
            local_changelog
        };

        json!({
            "currentVersion": current,
            "latestVersion": latest.unwrap_or(current),
            "updateAvailable": update_available,
            "signedUpdaterAvailable": false,
            "summary": release_summary,
            "changelog": changelog,
            "releaseUrl": release_url,
            "error": error
        })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Download, Ed25519-verify, install, and relaunch into a signed GitHub Release update.
#[tauri::command]
async fn virgo_install_signed_update(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("Signed update check failed: {e}"))?
    else {
        return Ok(json!({
            "ok": true,
            "installed": false,
            "message": "Virgo Studio is already up to date (no newer signed release found)."
        }));
    };

    let target_version = update.version.clone();

    // Flush any dirty debounced edits and release audio/plugin handles cleanly before installing.
    if let Ok(mut sess) = state.session.lock() {
        let _ = sess.flush_to_disk();
    }
    if let Ok(mut mgr) = state.plugin_manager.lock() {
        mgr.shutdown_all();
    }
    state.audio_engine.shutdown();

    let app_prog = app.clone();
    let app_done = app.clone();
    let ver_prog = target_version.clone();
    let ver_done = target_version;
    let downloaded_acc = Arc::new(AtomicU64::new(0));
    let downloaded_cb = Arc::clone(&downloaded_acc);

    update
        .download_and_install(
            move |chunk_len, content_len| {
                let total_dl = downloaded_cb.fetch_add(chunk_len as u64, Ordering::Relaxed)
                    + chunk_len as u64;
                let _ = app_prog.emit(
                    "virgo:update-progress",
                    json!({
                        "stage": "downloading",
                        "version": ver_prog,
                        "downloaded": total_dl,
                        "total": content_len
                    }),
                );
            },
            move || {
                let _ = app_done.emit(
                    "virgo:update-progress",
                    json!({ "stage": "installing", "version": ver_done }),
                );
            },
        )
        .await
        .map_err(|e| format!("Ed25519 signature verification or install failed: {e}"))?;

    app.restart();
}

// ===========================================================================
// Phase 2: Native Pure-Rust WASAPI Audio Core & WinMM MIDI Commands
// ===========================================================================

#[tauri::command]
async fn virgo_audio_list_devices(state: State<'_, DesktopState>) -> Result<Value, String> {
    let audio = Arc::clone(&state.audio_engine);
    tauri::async_runtime::spawn_blocking(move || {
        let all = audio.list_devices().unwrap_or_default();
        let outputs: Vec<_> = all.iter().filter(|d| !d.is_input).cloned().collect();
        let inputs: Vec<_> = all.iter().filter(|d| d.is_input).cloned().collect();
        let midi_inputs = audio.list_midi_inputs().unwrap_or_default();
        let st = audio.status();
        json!({
            "outputs": outputs,
            "inputs": inputs,
            "midi_inputs": midi_inputs,
            "status": format_engine_status_json(&st, &audio)
        })
    })
    .await
    .map_err(|e| e.to_string())
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
struct AudioConfigurePayload {
    driver_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    output_device_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    input_device_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    midi_input_port: Option<Option<String>>,
    sample_rate: Option<u32>,
    buffer_frames: Option<u32>,
}

#[tauri::command]
async fn virgo_audio_configure(
    state: State<'_, DesktopState>,
    config: AudioConfigurePayload,
) -> Result<Value, String> {
    let st_ctx = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut next_cfg: AudioEngineConfig = st_ctx.audio_engine.config();
        if let Some(mode) = config.driver_mode.as_deref() {
            next_cfg.driver_mode = if mode.eq_ignore_ascii_case("wasapi_exclusive") {
                DriverMode::WasapiExclusive
            } else {
                DriverMode::WasapiShared
            };
        }
        if let Some(out_opt) = config.output_device_id {
            next_cfg.output_device_id =
                out_opt.filter(|s| !s.trim().is_empty() && s != "default");
        }
        if let Some(in_opt) = config.input_device_id {
            next_cfg.input_device_id =
                in_opt.filter(|s| !s.trim().is_empty() && s != "default");
        }
        if let Some(sr) = config.sample_rate {
            next_cfg.sample_rate = sr.clamp(44_100, 192_000);
        }
        if let Some(buf) = config.buffer_frames {
            next_cfg.buffer_frames = buf.clamp(64, 2048);
        }

        if let Err(err) = st_ctx.audio_engine.configure(next_cfg.clone()) {
            st_ctx
                .logger
                .error("audio.config", format!("AudioEngine::configure failed: {err}"));
            // Reschedule graph onto the restored previous stream so audio keeps working.
            if let Ok(sess) = st_ctx.session.lock() {
                st_ctx.graph_scheduler.schedule(
                    sess.working_project().clone(),
                    sess.project_dir().to_path_buf(),
                    false,
                );
            }
            return Err(err.to_string());
        }

        // Clear any startup offline warning once a real stream is configured cleanly.
        if let Ok(mut warn) = st_ctx.audio_startup_warning.lock() {
            *warn = None;
        }

        if let Some(midi_opt) = config.midi_input_port {
            match midi_opt.as_deref().map(str::trim) {
                Some("none") | Some("__none__") => {
                    st_ctx.audio_engine.disconnect_midi_input();
                }
                None | Some("") => {
                    if let Err(err) = st_ctx.audio_engine.connect_midi_input(None) {
                        st_ctx
                            .logger
                            .warn("audio.midi", format!("Auto-connect MIDI failed: {err}"));
                    }
                }
                Some(port_name) => {
                    if let Err(err) = st_ctx.audio_engine.connect_midi_input(Some(port_name)) {
                        st_ctx.logger.warn(
                            "audio.midi",
                            format!("Connect MIDI port '{port_name}' failed: {err}"),
                        );
                    }
                }
            }
        }

        // Recompile graph asynchronously at the newly negotiated sample rate
        if let Ok(sess) = st_ctx.session.lock() {
            st_ctx.graph_scheduler.schedule(
                sess.working_project().clone(),
                sess.project_dir().to_path_buf(),
                false,
            );
        }

        // Re-read status AFTER MIDI updates so connected_midi_port is never stale.
        let fresh_status = st_ctx.audio_engine.status();
        st_ctx.logger.info(
            "audio.config",
            format!(
                "Configured audio: {:?}, {} Hz, {} frames, midi={:?}",
                fresh_status.active_driver_mode,
                fresh_status.sample_rate,
                fresh_status.buffer_frames,
                fresh_status.connected_midi_port.as_ref().map(|p| &p.name)
            ),
        );
        Ok(format_engine_status_json(&fresh_status, &st_ctx.audio_engine))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn virgo_audio_test_tone(state: State<'_, DesktopState>) -> Result<bool, String> {
    state.audio_engine.play_test_tone().map_err(|e| {
        state
            .logger
            .warn("audio.test_tone", format!("Test tone failed: {e}"));
        e.to_string()
    })?;
    Ok(true)
}

#[tauri::command]
fn virgo_audio_play(state: State<'_, DesktopState>, start_beat: Option<f64>) -> Result<(), String> {
    if let Some(b) = start_beat {
        let _ = state.audio_engine.seek_beat(b);
    }
    state.audio_engine.play().map_err(|e| e.to_string())
}

#[tauri::command]
fn virgo_audio_pause(state: State<'_, DesktopState>) -> Result<(), String> {
    state.audio_engine.pause().map_err(|e| e.to_string())
}

#[tauri::command]
fn virgo_audio_stop(state: State<'_, DesktopState>) -> Result<(), String> {
    state.audio_engine.stop().map_err(|e| e.to_string())
}

#[tauri::command]
fn virgo_audio_seek(state: State<'_, DesktopState>, beat: f64) -> Result<(), String> {
    state.audio_engine.seek_beat(beat).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct LiveMidiPayload {
    kind: String,
    track_id: Option<String>,
    pitch: Option<u8>,
    velocity: Option<u8>,
}

#[tauri::command]
fn virgo_audio_live_midi(
    state: State<'_, DesktopState>,
    event: LiveMidiPayload,
) -> Result<(), String> {
    let track_index = event.track_id.as_deref().and_then(|tid| {
        state
            .track_id_order
            .lock()
            .ok()
            .and_then(|ids| ids.iter().position(|id| id == tid))
    });
    let ev = match event.kind.as_str() {
        "note_on" => LiveMidiEvent::NoteOn {
            track_index,
            pitch: event.pitch.unwrap_or(60),
            velocity: event.velocity.unwrap_or(100),
        },
        "note_off" => LiveMidiEvent::NoteOff {
            track_index,
            pitch: event.pitch.unwrap_or(60),
        },
        _ => LiveMidiEvent::AllNotesOff,
    };
    state.audio_engine.send_live_midi(ev).map_err(|e| e.to_string())
}

#[tauri::command]
fn virgo_audio_start_recording(
    state: State<'_, DesktopState>,
    track_id: String,
    count_in_bars: u32,
    latency_ms: f64,
) -> Result<Value, String> {
    let proj_dir = state
        .session
        .lock()
        .map(|s| s.project_dir().to_path_buf())
        .map_err(|_| "Session lock poisoned".to_string())?;
    let audio_dir = proj_dir.join("assets").join("audio");
    fs::create_dir_all(&audio_dir).map_err(|e| e.to_string())?;
    let clip_id = new_id("rec");
    let wav_path = audio_dir.join(format!("{clip_id}_raw.wav"));
    let start_beat = state.audio_engine.meter_snapshot().beat_pos;

    state
        .audio_engine
        .start_recording(&wav_path, count_in_bars, latency_ms)
        .map_err(|e| e.to_string())?;

    if let Ok(mut guard) = state.active_recording.lock() {
        *guard = Some(ActiveRecording {
            track_id,
            wav_path: wav_path.clone(),
            start_beat,
        });
    }
    Ok(json!({ "ok": true, "wav_path": wav_path.to_string_lossy() }))
}

#[tauri::command]
async fn virgo_audio_stop_recording(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || virgo_audio_stop_recording_sync(app, &st))
        .await
        .map_err(|e| e.to_string())?
}

fn virgo_audio_stop_recording_sync(app: AppHandle, state: &DesktopState) -> Result<Value, String> {
    let rec_meta = state
        .active_recording
        .lock()
        .map_err(|_| "Recording lock poisoned".to_string())?
        .take();
    let rec_res = state
        .audio_engine
        .stop_recording()
        .map_err(|e| e.to_string())?;

    let Some(meta) = rec_meta else {
        return Ok(json!({ "ok": false, "error": "No active recording" }));
    };

    let decoded = decode_audio_file(&meta.wav_path).map_err(|e| {
        state
            .logger
            .error("audio.record", format!("Failed decoding recorded take: {e}"));
        e.to_string()
    })?;
    let peaks: Vec<f64> = compute_waveform_peaks(&decoded.left, &decoded.right, 160)
        .into_iter()
        .map(f64::from)
        .collect();

    let bpm = state
        .session
        .lock()
        .map_err(|_| "Session lock poisoned".to_string())?
        .working_project()
        .transport
        .bpm
        .clamp(20.0, 300.0);
    let dur_beats = (decoded.duration_sec() * bpm / 60.0).max(0.25);
    let rel_path = meta
        .wav_path
        .file_name()
        .map(|n| format!("assets/audio/{}", n.to_string_lossy()))
        .unwrap_or_else(|| meta.wav_path.to_string_lossy().to_string());

    let clip = Clip {
        id: new_id("clip"),
        name: "Recorded Vocal Take".to_string(),
        clip_type: "audio".to_string(),
        start_beat: meta.start_beat,
        duration_beats: dur_beats,
        raw_audio_path: Some(rel_path),
        use_processed: false,
        waveform_peaks: peaks,
        ..Clip::default()
    };

    let clip_for_commit = clip.clone();
    let track_id = meta.track_id.clone();
    commit_project_mutation(
        &app,
        state,
        &format!("Recorded '{}'", clip.name),
        move |proj| {
            if let Some(trk) = proj.tracks.iter_mut().find(|t| t.id == track_id) {
                trk.clips.push(clip_for_commit);
                Ok(())
            } else {
                Err(format!(
                    "Recording target track '{track_id}' was removed before capture stopped"
                ))
            }
        },
    )?;
    state.logger.info(
        "audio.record",
        format!(
            "Saved recorded vocal take ({} frames, {:.2}s)",
            rec_res.frames_written, rec_res.duration_sec
        ),
    );
    Ok(json!({
        "ok": true,
        "clip": clip,
        "frames_written": rec_res.frames_written,
        "duration_sec": rec_res.duration_sec
    }))
}

// ===========================================================================
// Phase 3: Pure-Rust DiffSinger ONNX Vocals & Harmony Stack Commands
// ===========================================================================

#[tauri::command]
fn virgo_vocals_runtime_status(state: State<'_, DesktopState>) -> Value {
    let rt = state.vocals_engine.runtime_status();
    let vbs = state.vocals_engine.list_voicebanks();
    json!({
        "available": rt.available,
        "active_provider": rt.active_provider,
        "gpu_accelerated": rt.gpu_accelerated,
        "dll_path": rt.dll_path.map(|p| p.to_string_lossy().to_string()),
        "voicebanks_count": vbs.len()
    })
}

#[tauri::command]
fn virgo_vocals_list_voicebanks(state: State<'_, DesktopState>) -> Value {
    let list: Vec<Value> = state
        .vocals_engine
        .list_voicebanks()
        .into_iter()
        .map(|vb| {
            json!({
                "id": vb.id,
                "name": vb.name,
                "path": vb.root_dir.to_string_lossy(),
                "languages": vb.languages,
                "speakers": vb.speakers,
                "diffsinger_ready": vb.valid,
                "portrait_path": vb.portrait_path.map(|p| p.to_string_lossy().to_string())
            })
        })
        .collect();
    Value::Array(list)
}

#[derive(Deserialize)]
struct HarmonyPayload {
    track_id: String,
    clip_id: Option<String>,
    preset: String,
    lyrics: Option<String>,
    notes: Option<Vec<MidiNote>>,
    language: Option<String>,
    voicebank: Option<String>,
    synthesize_audio: Option<bool>,
}

fn parse_harmony_preset(s: &str) -> HarmonyPreset {
    match s.trim().to_ascii_lowercase().as_str() {
        "third_above" => HarmonyPreset::ThirdAbove,
        "third_below" => HarmonyPreset::ThirdBelow,
        "fifth_above" => HarmonyPreset::FifthAbove,
        "octave_up" => HarmonyPreset::OctaveUp,
        "octave_down" => HarmonyPreset::OctaveDown,
        "choir_satb" => HarmonyPreset::ChoirSatb,
        _ => HarmonyPreset::PopDuo,
    }
}

#[tauri::command]
async fn virgo_vocals_generate_harmony(
    app: AppHandle,
    state: State<'_, DesktopState>,
    payload: HarmonyPayload,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        virgo_vocals_generate_harmony_sync(app, &st, payload)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn virgo_vocals_generate_harmony_sync(
    app: AppHandle,
    state: &DesktopState,
    payload: HarmonyPayload,
) -> Result<Value, String> {
    let (mut proj, proj_dir) = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        (sess.project().clone(), sess.project_dir().to_path_buf())
    };

    let lead_track = proj
        .tracks
        .iter()
        .find(|t| t.id == payload.track_id)
        .cloned()
        .ok_or_else(|| format!("Track '{}' not found", payload.track_id))?;

    let lead_clip = payload
        .clip_id
        .as_deref()
        .and_then(|cid| lead_track.clips.iter().find(|c| c.id == cid))
        .or_else(|| lead_track.clips.last())
        .cloned();

    let lead_notes: Vec<MidiNote> = payload
        .notes
        .filter(|v| !v.is_empty())
        .or_else(|| lead_clip.as_ref().map(|c| c.notes.clone()).filter(|v| !v.is_empty()))
        .ok_or_else(|| {
            "Generate a lead Vocaloid line first (or provide MIDI notes) so harmonies can follow its melody."
                .to_string()
        })?;

    let start_beat = lead_clip.as_ref().map_or(0.0, |c| c.start_beat);
    let lyrics_ref = payload
        .lyrics
        .as_deref()
        .or_else(|| lead_clip.as_ref().and_then(|c| c.vocaloid_lyrics.as_deref()));
    let preset = parse_harmony_preset(&payload.preset);
    let stack = generate_harmony_stack(
        &lead_notes,
        lyrics_ref,
        &proj.transport.key,
        &proj.transport.scale,
        preset,
    );

    let do_synth = payload.synthesize_audio.unwrap_or(true);
    let bpm = proj.transport.bpm.clamp(20.0, 300.0);
    let lang = payload.language.as_deref().unwrap_or("auto").to_string();
    let vb_name = payload
        .voicebank
        .clone()
        .or_else(|| lead_clip.as_ref().and_then(|c| c.voicebank.clone()))
        .unwrap_or_default();

    let audio_dir = proj_dir.join("assets").join("audio");
    fs::create_dir_all(&audio_dir).map_err(|e| e.to_string())?;
    let colors = ["#f472b6", "#c084fc", "#38bdf8", "#fb923c"];
    let mut created_tracks = 0_usize;

    for (vi, voice) in stack.voices.iter().enumerate() {
        let clip_id = new_id("clip");
        let mut raw_rel = None;
        let mut peaks = Vec::new();
        let mut dur_beats = voice
            .notes
            .iter()
            .map(|n| n.start_beat + n.duration_beat)
            .fold(4.0_f64, f64::max);

        if do_synth {
            let events: Vec<SingingNoteEvent> = voice
                .notes
                .iter()
                .map(|n| {
                    SingingNoteEvent::new(
                        n.pitch,
                        n.start_beat,
                        n.duration_beat,
                        n.lyric.clone().unwrap_or_else(|| "la".to_string()),
                    )
                    .with_velocity(n.velocity)
                })
                .collect();
            let opts = VoiceSynthesisOptions {
                bpm,
                vibrato_rate_hz: (5.4 + voice.vibrato_rate_offset_hz).clamp(3.0, 8.0),
                vibrato_depth_cents: 22.0,
                breathiness: (0.14 + voice.breathiness_offset).clamp(0.0, 0.8),
                formant_shift_st: voice.formant_shift_st,
                brightness: 0.65,
                voicebank_name: vb_name.clone(),
                backend: "diffsinger_onnx".to_string(),
                language: lang.clone(),
                ..VoiceSynthesisOptions::default()
            };
            let rendered = state
                .vocals_engine
                .synthesize_singing(&events, &opts, 44_100)
                .map_err(|e| {
                    state.logger.error(
                        "vocals.harmony",
                        format!("Harmony voice '{}' synthesis failed: {e}", voice.name),
                    );
                    format!("Harmony synthesis failed for '{}': {e}", voice.name)
                })?;
            let wav_name = format!("{clip_id}_raw.wav");
            let wav_path = audio_dir.join(&wav_name);
            write_stereo_wav_f32(&wav_path, &rendered.samples, rendered.sample_rate)
                .map_err(|e| e.to_string())?;
            let mut left = Vec::with_capacity(rendered.frame_count);
            let mut right = Vec::with_capacity(rendered.frame_count);
            for &[l, r] in rendered.samples.as_chunks::<2>().0 {
                left.push(l);
                right.push(r);
            }
            peaks = compute_waveform_peaks(&left, &right, 160)
                .into_iter()
                .map(f64::from)
                .collect();
            dur_beats = (rendered.duration_secs() * bpm / 60.0).max(0.5);
            raw_rel = Some(format!("assets/audio/{wav_name}"));
        }

        let new_clip = Clip {
            id: clip_id,
            name: voice.name.clone(),
            clip_type: "audio".to_string(),
            start_beat,
            duration_beats: dur_beats,
            notes: voice.notes.clone(),
            raw_audio_path: raw_rel,
            use_processed: false,
            waveform_peaks: peaks,
            vocaloid_lyrics: lyrics_ref.map(ToString::to_string),
            vocaloid_backend: "diffsinger_onnx".to_string(),
            voicebank: if vb_name.is_empty() {
                None
            } else {
                Some(vb_name.clone())
            },
            ..Clip::default()
        };

        let mut new_trk = Track {
            id: new_id("trk"),
            name: voice.name.clone(),
            track_type: "audio".to_string(),
            bus: "vocals".to_string(),
            color: colors[vi % colors.len()].to_string(),
            group_id: lead_track.group_id.clone(),
            volume: (lead_track.volume * voice.gain).clamp(0.15, 1.25),
            pan: voice.pan.clamp(-1.0, 1.0),
            send_reverb: (lead_track.send_reverb + 0.12).min(0.65),
            send_delay: lead_track.send_delay,
            clips: vec![new_clip],
            ..Track::default()
        };
        new_trk.instrument.engine = "audio".to_string();
        proj.tracks.push(new_trk);
        created_tracks += 1;
    }

    let summary = format!(
        "Generated {} harmony stack ({created_tracks} vocal layer(s))",
        payload.preset
    );
    commit_project_replace(&app, state, proj, &summary)?;
    Ok(json!({
        "ok": true,
        "created_tracks": created_tracks,
        "summary": summary
    }))
}

// ===========================================================================
// Pure-Rust DSP / Vocal / Export Dispatcher (100% replaces python/dsp_worker.py!)
// ===========================================================================

fn resolve_audio_in_project(raw: &str, proj_dir: &Path, ws_root: &Path) -> Option<PathBuf> {
    let p = PathBuf::from(raw);
    if p.is_absolute() && p.is_file() {
        return Some(p);
    }
    let c1 = proj_dir.join(&p);
    if c1.is_file() {
        return Some(c1);
    }
    let c2 = ws_root.join(&p);
    if c2.is_file() {
        return Some(c2);
    }
    if let Some(fname) = p.file_name() {
        let c3 = proj_dir.join("assets").join("audio").join(fname);
        if c3.is_file() {
            return Some(c3);
        }
    }
    None
}

#[tauri::command]
async fn virgo_dsp_bridge(
    app: AppHandle,
    state: State<'_, DesktopState>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || virgo_dsp_bridge_sync(app, &st, action, payload))
        .await
        .map_err(|e| e.to_string())?
}

fn virgo_dsp_bridge_sync(
    app: AppHandle,
    state: &DesktopState,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    let (mut proj, proj_dir) = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        (sess.project().clone(), sess.project_dir().to_path_buf())
    };
    let ws_root = state.workspace_root.clone();

    match action.as_str() {
        "render_preview" => {
            let out_dir = proj_dir.join("exports");
            fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
            let opts = OfflineRenderOptions {
                start_beat: payload
                    .get("start_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                end_beat: payload.get("end_beat").and_then(Value::as_f64),
                tail_seconds: 1.6,
                target_lufs: payload.get("target_lufs").and_then(Value::as_f64),
                sample_rate: 44_100,
                collect_stems: true,
            };
            let plg_host = build_offline_plugin_host(state, &proj, &proj_dir, opts.sample_rate);
            let res = render_project_offline_with_plugins_cached(
                &proj,
                &proj_dir,
                &ws_root,
                &opts,
                Some(&state.sf2_cache),
                Some(&state.asset_cache),
                plg_host,
            );
            let preview_path = out_dir.join("preview_mix.wav");
            write_wav(
                &preview_path,
                &res.master_left,
                &res.master_right,
                res.sample_rate,
                WavBitDepth::Pcm24,
            )
            .map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": true,
                "preview_path": preview_path.to_string_lossy(),
                "analysis": res.analysis
            }))
        }

        "export_song" => {
            let out_dir = proj_dir.join("exports");
            let fmt = payload
                .get("format")
                .and_then(Value::as_str)
                .unwrap_or("wav");
            let stems = payload
                .get("export_stems")
                .and_then(Value::as_str)
                .unwrap_or("none");
            let exp_name = payload.get("export_name").and_then(Value::as_str);
            let exp_opts = AudioExportOptions {
                format: fmt,
                target_lufs: payload.get("target_lufs").and_then(Value::as_f64),
                export_stems: stems,
                start_beat: payload
                    .get("start_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                end_beat: payload.get("end_beat").and_then(Value::as_f64),
                export_name: exp_name,
            };
            let plg_host = build_offline_plugin_host(state, &proj, &proj_dir, 44_100);
            let res = export_project_audio_with_plugins(
                &proj,
                &proj_dir,
                &ws_root,
                &out_dir,
                &exp_opts,
                Some(&state.sf2_cache),
                plg_host,
            )
            .map_err(|e| e.to_string())?;
            Ok(json!({
                "ok": true,
                "master_path": res.master_path,
                "format": res.format,
                "stems": res.stems,
                "analysis": res.analysis
            }))
        }

        "export_daw" => {
            let out_dir = proj_dir.join("exports");
            let fmt = payload
                .get("format")
                .and_then(Value::as_str)
                .unwrap_or("all");
            let include_stems = payload
                .get("include_stems")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let exp_name = payload.get("export_name").and_then(Value::as_str);
            let res = export_daw_package(&proj, &proj_dir, &out_dir, fmt, include_stems, exp_name)
                .map_err(|e| e.to_string())?;
            let mut v = serde_json::to_value(res).map_err(|e| e.to_string())?;
            if let Some(obj) = v.as_object_mut() {
                obj.insert("ok".into(), Value::Bool(true));
            }
            Ok(v)
        }

        "auto_fix_mix" => {
            let opts = OfflineRenderOptions::default();
            let plg_host = build_offline_plugin_host(state, &proj, &proj_dir, opts.sample_rate);
            let before = render_project_offline_with_plugins_cached(
                &proj,
                &proj_dir,
                &ws_root,
                &opts,
                Some(&state.sf2_cache),
                Some(&state.asset_cache),
                plg_host.clone(),
            )
            .analysis;
            let (fixed_proj, applied) = compute_and_apply_mix_fixes(&proj, &before);
            if applied.is_empty() {
                return Ok(json!({
                    "ok": true,
                    "applied_fixes": [],
                    "before_analysis": before,
                    "after_analysis": before
                }));
            }
            let after = render_project_offline_with_plugins_cached(
                &fixed_proj,
                &proj_dir,
                &ws_root,
                &opts,
                Some(&state.sf2_cache),
                Some(&state.asset_cache),
                plg_host,
            )
            .analysis;
            let summary = format!("Mix Doctor applied {} fix(es)", applied.len());
            commit_project_replace(&app, state, fixed_proj, &summary)?;
            Ok(json!({
                "ok": true,
                "applied_fixes": applied,
                "before_analysis": before,
                "after_analysis": after,
                "summary": summary
            }))
        }

        "upload_audio" => {
            let tid = payload
                .get("track_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing track_id".to_string())?;
            let bytes_b64 = payload
                .get("bytes_b64")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing bytes_b64".to_string())?;
            let filename = payload
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("take.wav");
            let start_beat = payload
                .get("start_beat")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let clip_name = payload
                .get("clip_name")
                .and_then(Value::as_str)
                .unwrap_or("Audio Clip");

            let imported = import_audio_bytes_to_project(&proj_dir, bytes_b64, filename, 44_100)
                .map_err(|e| e.to_string())?;
            let bpm = proj.transport.bpm.clamp(20.0, 300.0);
            let dur_beats = (imported.duration_sec * bpm / 60.0).max(0.25);
            let peaks: Vec<f64> = imported.waveform_peaks.into_iter().map(f64::from).collect();
            let clip = Clip {
                id: new_id("clip"),
                name: clip_name.to_string(),
                clip_type: "audio".to_string(),
                start_beat,
                duration_beats: dur_beats,
                raw_audio_path: Some(imported.relative_path),
                use_processed: false,
                waveform_peaks: peaks,
                ..Clip::default()
            };
            let trk = proj
                .tracks
                .iter_mut()
                .find(|t| t.id == tid)
                .ok_or_else(|| format!("Track '{tid}' not found"))?;
            trk.clips.push(clip.clone());
            let summary = format!("Imported audio clip '{}'", clip.name);
            commit_project_replace(&app, state, proj, &summary)?;
            Ok(json!({ "ok": true, "clip": clip, "summary": summary }))
        }

        "process_vocal" => {
            let tid = payload
                .get("track_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing track_id".to_string())?;
            let clip_id_opt = payload.get("clip_id").and_then(Value::as_str);
            let apply_all = payload
                .get("apply_to_all")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let at_patch: Option<AutoTuneConfig> = payload
                .get("autotune")
                .filter(|v| v.is_object())
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let vc_patch: Option<VoiceChangerConfig> = payload
                .get("voice_changer")
                .filter(|v| v.is_object())
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let ch_patch: Option<VocalChainConfig> = payload
                .get("vocal_chain")
                .filter(|v| v.is_object())
                .and_then(|v| serde_json::from_value(v.clone()).ok());

            let key = proj.transport.key.clone();
            let scale = proj.transport.scale.clone();
            let bpm = proj.transport.bpm.clamp(20.0, 300.0);
            let trk = proj
                .tracks
                .iter_mut()
                .find(|t| t.id == tid)
                .ok_or_else(|| format!("Track '{tid}' not found"))?;

            let target_indices: Vec<usize> = if apply_all {
                trk.clips
                    .iter()
                    .enumerate()
                    .filter(|(_, c)| c.clip_type == "audio")
                    .map(|(i, _)| i)
                    .collect()
            } else if let Some(cid) = clip_id_opt {
                trk.clips
                    .iter()
                    .position(|c| c.id == cid)
                    .into_iter()
                    .collect()
            } else {
                trk.clips
                    .iter()
                    .rposition(|c| c.clip_type == "audio")
                    .into_iter()
                    .collect()
            };
            if target_indices.is_empty() {
                return Err("No audio clip found on track to process".to_string());
            }

            let audio_dir = proj_dir.join("assets").join("audio");
            fs::create_dir_all(&audio_dir).map_err(|e| e.to_string())?;
            let mut last_clip: Option<Clip> = None;

            for ci in target_indices {
                let clip = &mut trk.clips[ci];
                if let Some(ref at) = at_patch {
                    clip.autotune = at.clone();
                }
                if let Some(ref vc) = vc_patch {
                    clip.voice_changer = vc.clone();
                }
                if let Some(ref ch) = ch_patch {
                    clip.vocal_chain = ch.clone();
                }
                let raw_rel = clip
                    .raw_audio_path
                    .as_deref()
                    .ok_or_else(|| "Clip has no raw_audio_path".to_string())?;
                let abs_raw = resolve_audio_in_project(raw_rel, &proj_dir, &ws_root)
                    .ok_or_else(|| format!("Audio file not found: {raw_rel}"))?;
                let dec = decode_audio_file(&abs_raw).map_err(|e| e.to_string())?;
                let out = process_vocal_audio(
                    &dec.left,
                    &dec.right,
                    &clip.autotune,
                    &clip.voice_changer,
                    &clip.vocal_chain,
                    &key,
                    &scale,
                    bpm,
                    dec.sample_rate,
                );
                let proc_name = format!("{}_processed.wav", clip.id);
                let proc_path = audio_dir.join(&proc_name);
                write_wav(
                    &proc_path,
                    &out.left,
                    &out.right,
                    dec.sample_rate,
                    WavBitDepth::Pcm24,
                )
                .map_err(|e| e.to_string())?;
                clip.processed_audio_path = Some(format!("assets/audio/{proc_name}"));
                clip.use_processed = true;
                clip.waveform_peaks = out.waveform_peaks;
                clip.pitch_curve = out.pitch_curve;
                last_clip = Some(clip.clone());
            }

            let final_clip = last_clip.ok_or_else(|| "No clip processed".to_string())?;
            let summary = format!("Processed vocal FX on '{}'", final_clip.name);
            commit_project_replace(&app, state, proj, &summary)?;
            Ok(json!({ "ok": true, "clip": final_clip, "summary": summary }))
        }

        "generate_vocaloid" => {
            let tid = payload
                .get("track_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing track_id".to_string())?;
            let lyrics = payload
                .get("lyrics")
                .and_then(Value::as_str)
                .unwrap_or("la la la");
            let backend = payload
                .get("backend")
                .and_then(Value::as_str)
                .unwrap_or("diffsinger_onnx");
            let language = payload
                .get("language")
                .and_then(Value::as_str)
                .unwrap_or("auto");
            let voicebank = payload
                .get("voicebank")
                .and_then(Value::as_str)
                .unwrap_or("");
            let start_beat = payload
                .get("start_beat")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let bpm = proj.transport.bpm.clamp(20.0, 300.0);

            let raw_notes = payload
                .get("notes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut events = Vec::new();
            let mut clip_notes = Vec::new();
            for n in &raw_notes {
                let pitch = n.get("pitch").and_then(Value::as_i64).unwrap_or(64) as i32;
                let sb = n.get("start_beat").and_then(Value::as_f64).unwrap_or(0.0);
                let db = n
                    .get("duration_beat")
                    .or_else(|| n.get("duration_beats"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.75);
                let vel = n.get("velocity").and_then(Value::as_i64).unwrap_or(104) as i32;
                let lyr = n
                    .get("lyric")
                    .and_then(Value::as_str)
                    .unwrap_or("la")
                    .to_string();
                let ph_ov = n
                    .get("phoneme_override")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                let mut ev = SingingNoteEvent::new(pitch, sb, db, lyr.clone()).with_velocity(vel);
                if let Some(ph) = ph_ov {
                    ev = ev.with_phoneme_override(ph);
                }
                events.push(ev);
                clip_notes.push(MidiNote {
                    id: new_id("note"),
                    pitch,
                    start_beat: sb,
                    duration_beat: db,
                    velocity: vel,
                    lyric: Some(lyr),
                });
            }

            let opts = VoiceSynthesisOptions {
                bpm,
                vibrato_rate_hz: payload
                    .get("vibrato_rate_hz")
                    .and_then(Value::as_f64)
                    .unwrap_or(5.4),
                vibrato_depth_cents: payload
                    .get("vibrato_depth_cents")
                    .and_then(Value::as_f64)
                    .unwrap_or(20.0),
                breathiness: payload
                    .get("breathiness")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.14),
                formant_shift_st: payload
                    .get("formant_shift_st")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0),
                brightness: payload
                    .get("brightness")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.68),
                voicebank_name: voicebank.to_string(),
                backend: backend.to_string(),
                language: language.to_string(),
                ..VoiceSynthesisOptions::default()
            };

            let rendered = state
                .vocals_engine
                .synthesize_singing(&events, &opts, 44_100)
                .map_err(|e| e.to_string())?;

            let audio_dir = proj_dir.join("assets").join("audio");
            fs::create_dir_all(&audio_dir).map_err(|e| e.to_string())?;
            let clip_id = new_id("clip");
            let wav_name = format!("{clip_id}_raw.wav");
            let wav_path = audio_dir.join(&wav_name);
            write_stereo_wav_f32(&wav_path, &rendered.samples, rendered.sample_rate)
                .map_err(|e| e.to_string())?;

            let mut left = Vec::with_capacity(rendered.frame_count);
            let mut right = Vec::with_capacity(rendered.frame_count);
            for &[l, r] in rendered.samples.as_chunks::<2>().0 {
                left.push(l);
                right.push(r);
            }
            let peaks: Vec<f64> = compute_waveform_peaks(&left, &right, 160)
                .into_iter()
                .map(f64::from)
                .collect();
            let dur_beats = (rendered.duration_secs() * bpm / 60.0).max(0.5);
            let clip_name = payload
                .get("clip_name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("Vocal: {}", lyrics.chars().take(24).collect::<String>()));

            let clip = Clip {
                id: clip_id,
                name: clip_name,
                clip_type: "audio".to_string(),
                start_beat,
                duration_beats: dur_beats,
                notes: clip_notes,
                raw_audio_path: Some(format!("assets/audio/{wav_name}")),
                use_processed: false,
                waveform_peaks: peaks,
                vocaloid_lyrics: Some(lyrics.to_string()),
                vocaloid_backend: rendered.backend_used.clone(),
                voicebank: if rendered.voicebank_used.is_empty() {
                    None
                } else {
                    Some(rendered.voicebank_used.clone())
                },
                ..Clip::default()
            };

            let trk = proj
                .tracks
                .iter_mut()
                .find(|t| t.id == tid)
                .ok_or_else(|| format!("Track '{tid}' not found"))?;
            trk.clips.push(clip.clone());

            let summary = format!(
                "Synthesized '{}' ({}, {})",
                clip.name, rendered.active_provider, rendered.language_used
            );
            commit_project_replace(&app, state, proj, &summary)?;
            Ok(json!({
                "ok": true,
                "clip": clip,
                "active_provider": rendered.active_provider,
                "cache_hits": rendered.cache_hits,
                "summary": summary
            }))
        }

        "bounce_midi" => {
            let tid = payload
                .get("track_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing track_id".to_string())?;
            let cid = payload
                .get("clip_id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing clip_id".to_string())?;
            let src_trk = proj
                .tracks
                .iter()
                .find(|t| t.id == tid)
                .cloned()
                .ok_or_else(|| format!("Track '{tid}' not found"))?;
            let src_clip = src_trk
                .clips
                .iter()
                .find(|c| c.id == cid)
                .cloned()
                .ok_or_else(|| format!("Clip '{cid}' not found"))?;

            let new_clip_id = new_id("clip");
            let wav_name = format!("{new_clip_id}_raw.wav");
            let dest_wav = proj_dir.join("assets").join("audio").join(&wav_name);
            let (dur_beats, peaks) = bounce_midi_clip_to_wav(
                &proj,
                &src_trk,
                &src_clip,
                &proj_dir,
                &ws_root,
                &dest_wav,
                Some(&state.sf2_cache),
            )
            .map_err(|e| e.to_string())?;

            let new_clip = Clip {
                id: new_clip_id,
                name: format!("{} (Audio)", src_clip.name),
                clip_type: "audio".to_string(),
                start_beat: src_clip.start_beat,
                duration_beats: dur_beats,
                raw_audio_path: Some(format!("assets/audio/{wav_name}")),
                use_processed: false,
                waveform_peaks: peaks,
                ..Clip::default()
            };
            let mut new_trk = Track {
                id: new_id("trk"),
                name: format!("{} (Bounced)", src_trk.name),
                track_type: "audio".to_string(),
                bus: src_trk.bus.clone(),
                color: src_trk.color.clone(),
                volume: src_trk.volume,
                pan: src_trk.pan,
                clips: vec![new_clip.clone()],
                ..Track::default()
            };
            new_trk.instrument.engine = "audio".to_string();
            proj.tracks.push(new_trk.clone());

            let summary = format!("Bounced '{}' to editable waveform", new_clip.name);
            commit_project_replace(&app, state, proj, &summary)?;
            Ok(json!({
                "ok": true,
                "track": new_trk,
                "clip": new_clip,
                "summary": summary
            }))
        }

        other => Err(format!("Unknown pure-Rust DSP action: '{other}'")),
    }
}

#[tauri::command]
async fn virgo_comp_flatten(
    app: AppHandle,
    state: State<'_, DesktopState>,
    track_id: String,
    clip_id: String,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        virgo_comp_flatten_sync(app, &st, track_id, clip_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn virgo_comp_flatten_sync(
    app: AppHandle,
    state: &DesktopState,
    track_id: String,
    clip_id: String,
) -> Result<Value, String> {
    let (mut proj, proj_dir) = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        (sess.project().clone(), sess.project_dir().to_path_buf())
    };
    let bpm = proj.transport.bpm;
    let src_clip = proj
        .tracks
        .iter()
        .find(|t| t.id == track_id)
        .and_then(|t| t.clips.iter().find(|c| c.id == clip_id))
        .cloned()
        .ok_or_else(|| format!("Clip '{clip_id}' not found on track '{track_id}'"))?;

    let wav_name = format!("{clip_id}_comp_flat.wav");
    let dest_abs = proj_dir.join("assets").join("audio").join(&wav_name);
    let res = flatten_comp_clip(
        &src_clip,
        &proj_dir,
        &state.workspace_root,
        bpm,
        44_100,
        &dest_abs,
    )
    .map_err(|e| e.to_string())?;

    let rel_path = format!("assets/audio/{wav_name}");
    let peaks: Vec<f64> = res.waveform_peaks.into_iter().map(f64::from).collect();
    if let Some(trk) = proj.tracks.iter_mut().find(|t| t.id == track_id)
        && let Some(clip) = trk.clips.iter_mut().find(|c| c.id == clip_id)
    {
        clip.raw_audio_path = Some(rel_path.clone());
        clip.processed_audio_path = None;
        clip.use_processed = false;
        clip.waveform_peaks = peaks;
    }

    let summary = format!(
        "Flattened swipe-comp ({} splice region(s)) on '{}'",
        res.regions_rendered, src_clip.name
    );
    commit_project_replace(&app, state, proj, &summary)?;
    Ok(json!({
        "ok": true,
        "output_path": rel_path,
        "duration_sec": res.duration_sec,
        "regions_rendered": res.regions_rendered,
        "summary": summary
    }))
}

#[tauri::command]
async fn virgo_import_external_project(
    app: AppHandle,
    state: State<'_, DesktopState>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        virgo_import_external_project_sync(app, &st, filename, bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn virgo_import_external_project_sync(
    app: AppHandle,
    state: &DesktopState,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    if bytes.is_empty() {
        return Err("Uploaded project file is empty".to_string());
    }
    if bytes.len() > 256 * 1024 * 1024 {
        return Err("External project file exceeds 256 MB safety limit".to_string());
    }
    let clean_name = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("imported.mid")
        .to_string();
    let proj_dir = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        sess.project_dir().to_path_buf()
    };
    let tmp_dir = state.workspace_root.join("exports").join(".import_tmp");
    fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let tmp_file = tmp_dir.join(&clean_name);
    fs::write(&tmp_file, &bytes).map_err(|e| e.to_string())?;

    let dest_audio_dir = proj_dir.join("assets").join("audio");
    let report = import_external_project(&tmp_file, Some(&dest_audio_dir))
        .map_err(|e| e.to_string());
    let _ = fs::remove_file(&tmp_file);
    let report = report?;

    let summary = format!(
        "Imported {} '{}' ({} track(s), {} note(s), {} warning(s))",
        report.source_format.to_uppercase(),
        report.project.name,
        report.imported_tracks,
        report.imported_notes,
        report.warnings.len()
    );
    commit_project_replace(&app, state, report.project, &summary)?;
    Ok(json!({
        "ok": true,
        "source_format": report.source_format,
        "imported_tracks": report.imported_tracks,
        "imported_clips": report.imported_clips,
        "imported_notes": report.imported_notes,
        "warnings": report.warnings,
        "summary": summary
    }))
}

#[tauri::command]
fn virgo_ai_producer_key_status() -> Value {
    let (configured, preview) = ai_producer::openai_key_status();
    json!({
        "configured": configured,
        "key_preview": preview
    })
}

#[tauri::command]
fn virgo_ai_producer_set_key(api_key: Option<String>) -> Result<Value, String> {
    let (configured, preview) = ai_producer::save_openai_key(api_key.as_deref())?;
    Ok(json!({
        "configured": configured,
        "key_preview": preview
    }))
}

#[tauri::command]
async fn virgo_ai_producer_propose(
    app: AppHandle,
    state: State<'_, DesktopState>,
    payload: ai_producer::AiProducerRequest,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        st.self_write.mark_self_write();
        let (proposal, branch) = ai_producer::propose_branch(
            &st.session,
            &st.workspace_root,
            &st.sf2_cache,
            &st.asset_cache,
            &st.vocals_engine,
            &payload,
        )
        .map_err(|e| {
            st.logger
                .error("ai_producer.propose", format!("AI Producer failed: {e}"));
            e
        })?;

        let (proj_clone, proj_dir) = {
            let sess = st
                .session
                .lock()
                .map_err(|_| "Session lock poisoned".to_string())?;
            st.self_write.mark_self_write();
            emit_state_sync(
                &app,
                &sess,
                "ui",
                &format!("AI Producer staged '{}'", proposal.title),
            );
            (
                sess.working_project().clone(),
                sess.project_dir().to_path_buf(),
            )
        };
        if let Ok(mut guard) = st.ai_producer_branch.lock() {
            *guard = Some(branch);
        }
        st.graph_scheduler.schedule(proj_clone, proj_dir, false);
        st.logger.info(
            "ai_producer.propose",
            format!("Staged '{}' via {}", proposal.title, proposal.provider),
        );
        serde_json::to_value(&proposal).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_ai_producer_apply(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let branch_title = st
            .ai_producer_branch
            .lock()
            .ok()
            .and_then(|mut g| g.take())
            .map(|b| b.title)
            .unwrap_or_else(|| "AI Producer Edit".to_string());
        let summary = format!("Applied AI Producer: {branch_title} (1 Undo step)");
        st.self_write.mark_self_write();
        let (proj_clone, proj_dir) = {
            let mut sess = st
                .session
                .lock()
                .map_err(|_| "Session lock poisoned".to_string())?;
            let mut params = Map::new();
            params.insert("summary".into(), Value::String(summary.clone()));
            sess.execute(
                CommandRequest {
                    id: "tx.commit".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Ui,
            )
            .map_err(|e| e.message)?;
            st.self_write.mark_self_write();
            emit_state_sync(&app, &sess, "ui", &summary);
            (sess.project().clone(), sess.project_dir().to_path_buf())
        };
        st.graph_scheduler.schedule(proj_clone, proj_dir, false);
        Ok(json!({ "ok": true, "summary": summary }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_ai_producer_discard(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let branch_title = st
            .ai_producer_branch
            .lock()
            .ok()
            .and_then(|mut g| g.take())
            .map(|b| b.title)
            .unwrap_or_else(|| "AI Producer Edit".to_string());
        let summary = format!("Discarded AI Producer branch: {branch_title}");
        st.self_write.mark_self_write();
        let (proj_clone, proj_dir) = {
            let mut sess = st
                .session
                .lock()
                .map_err(|_| "Session lock poisoned".to_string())?;
            if sess.in_transaction() {
                sess.execute(
                    CommandRequest {
                        id: "tx.rollback".into(),
                        params: Map::new(),
                        expected_revision: None,
                        request_id: None,
                    },
                    CommandSource::Ui,
                )
                .map_err(|e| e.message)?;
            }
            st.self_write.mark_self_write();
            emit_state_sync(&app, &sess, "ui", &summary);
            (sess.project().clone(), sess.project_dir().to_path_buf())
        };
        st.graph_scheduler.schedule(proj_clone, proj_dir, false);
        Ok(json!({ "ok": true, "summary": summary }))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn format_plugin_stats(mgr: &PluginHostManager) -> Value {
    let st = mgr.stats();
    json!({
        "isolation_mode": st.isolation_mode,
        "active_workers": st.active_workers,
        "loaded_slots": st.loaded_slots,
        "total_crashes_recovered": st.total_crashes,
        "quarantined_count": mgr.quarantine().entries().len(),
        "registry_count": mgr.registry().plugins().len()
    })
}

#[derive(Debug, Deserialize)]
struct LoadPluginSlotPayload {
    track_id: String,
    format: String,
    path: String,
    plugin_id: String,
    name: String,
    #[serde(default)]
    vendor: String,
}

#[tauri::command]
async fn virgo_plugins_list(state: State<'_, DesktopState>) -> Result<Value, String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        Ok(json!({
            "plugins": mgr.registry().plugins(),
            "stats": format_plugin_stats(&mgr),
            "quarantined": mgr.quarantine().entries()
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_scan(
    state: State<'_, DesktopState>,
    extra_dirs: Option<Vec<String>>,
) -> Result<Value, String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let dirs: Vec<PathBuf> = extra_dirs
            .unwrap_or_default()
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .collect();
        let mut mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        let _ = mgr.scan_all(&dirs).map_err(|e| e.to_string())?;
        Ok(json!({
            "plugins": mgr.registry().plugins(),
            "stats": format_plugin_stats(&mgr),
            "quarantined": mgr.quarantine().entries()
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_set_isolation(
    state: State<'_, DesktopState>,
    mode: String,
) -> Result<Value, String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let parsed = match mode.as_str() {
            "by_vendor" => IsolationMode::ByVendor,
            "per_instance" => IsolationMode::PerInstance,
            _ => IsolationMode::ByBinary,
        };
        let mut mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        mgr.set_isolation_mode(parsed);
        Ok(format_plugin_stats(&mgr))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_load_slot(
    app: AppHandle,
    state: State<'_, DesktopState>,
    payload: LoadPluginSlotPayload,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || virgo_plugins_load_slot_sync(app, &st, payload))
        .await
        .map_err(|e| e.to_string())?
}

fn virgo_plugins_load_slot_sync(
    app: AppHandle,
    state: &DesktopState,
    payload: LoadPluginSlotPayload,
) -> Result<Value, String> {
    let fmt = PluginFormat::from_format_str(&payload.format)
        .ok_or_else(|| format!("Unsupported plugin format '{}'", payload.format))?;
    let proj_dir = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        if !sess
            .working_project()
            .tracks
            .iter()
            .any(|t| t.id == payload.track_id)
        {
            return Err(format!("Track '{}' not found", payload.track_id));
        }
        sess.project_dir().to_path_buf()
    };
    let sr = f64::from(state.audio_engine.status().sample_rate.max(44_100));
    let slot_id = new_id("plg");

    let info = {
        let mut mgr = state
            .plugin_manager
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        mgr.load_slot(
            slot_id.clone(),
            fmt,
            payload.path.clone(),
            payload.plugin_id.clone(),
            sr,
            &proj_dir,
            None,
        )
        .map_err(|e| {
            state.logger.error(
                "plugins.load",
                format!("Failed loading plugin '{}': {e}", payload.name),
            );
            e.to_string()
        })?
    };

    let model_slot = PluginSlot {
        id: slot_id.clone(),
        format: fmt.as_str().to_string(),
        plugin_id: payload.plugin_id,
        name: payload.name.clone(),
        vendor: payload.vendor,
        enabled: true,
        bypass: false,
        state_blob_sha256: info.state_blob_sha256,
        pinned_params: Map::new(),
    };

    let summary = format!(
        "Loaded isolated {} plugin '{}'",
        fmt.as_str().to_uppercase(),
        payload.name
    );
    let track_id = payload.track_id.clone();
    if let Err(err) = commit_project_mutation(&app, state, &summary, move |proj| {
        if let Some(trk) = proj.tracks.iter_mut().find(|t| t.id == track_id) {
            trk.plugin_slots.push(model_slot);
            Ok(())
        } else {
            Err(format!("Track '{track_id}' not found"))
        }
    }) {
        if let Ok(mut mgr) = state.plugin_manager.lock() {
            let _ = mgr.unload_slot(&slot_id);
        }
        return Err(err);
    }

    state.logger.info("plugins.load", &summary);
    Ok(json!({
        "ok": true,
        "slot_id": slot_id,
        "params": info.cached_params,
        "latency_samples": info.latency_samples
    }))
}

#[tauri::command]
async fn virgo_plugins_get_params(
    state: State<'_, DesktopState>,
    slot_id: String,
) -> Result<Value, String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let mut mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        let params = mgr.get_params(&slot_id).map_err(|e| e.to_string())?;
        serde_json::to_value(params).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_set_param(
    state: State<'_, DesktopState>,
    slot_id: String,
    param_id: u32,
    value: f64,
) -> Result<(), String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let mut mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        mgr.set_param(&slot_id, param_id, value)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_save_state(
    app: AppHandle,
    state: State<'_, DesktopState>,
    track_id: String,
    slot_id: String,
) -> Result<Value, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        virgo_plugins_save_state_sync(app, &st, track_id, slot_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn virgo_plugins_save_state_sync(
    app: AppHandle,
    state: &DesktopState,
    track_id: String,
    slot_id: String,
) -> Result<Value, String> {
    let proj_dir = {
        let sess = state
            .session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        sess.project_dir().to_path_buf()
    };
    let sha256 = {
        let mut mgr = state
            .plugin_manager
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        mgr.save_slot_state_blob(&slot_id, &proj_dir)
            .map_err(|e| e.to_string())?
    };
    let sha_copy = sha256.clone();
    commit_project_mutation(
        &app,
        state,
        &format!("Saved plugin preset blob {}", &sha256[..12.min(sha256.len())]),
        move |proj| {
            if let Some(trk) = proj.tracks.iter_mut().find(|t| t.id == track_id)
                && let Some(slot) = trk.plugin_slots.iter_mut().find(|s| s.id == slot_id)
            {
                slot.state_blob_sha256 = Some(sha_copy);
            }
            Ok(())
        },
    )?;
    Ok(json!({ "ok": true, "sha256": sha256 }))
}

#[tauri::command]
async fn virgo_plugins_open_editor(
    state: State<'_, DesktopState>,
    slot_id: String,
    title: String,
) -> Result<Value, String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let mut mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        let (w, h) = mgr.open_editor(&slot_id, title).map_err(|e| e.to_string())?;
        Ok(json!({ "ok": true, "width": w, "height": h }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_close_editor(
    state: State<'_, DesktopState>,
    slot_id: String,
) -> Result<(), String> {
    let mgr_arc = Arc::clone(&state.plugin_manager);
    tauri::async_runtime::spawn_blocking(move || {
        let mut mgr = mgr_arc
            .lock()
            .map_err(|_| "Plugin manager lock poisoned".to_string())?;
        mgr.close_editor(&slot_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn virgo_plugins_remove_slot(
    app: AppHandle,
    state: State<'_, DesktopState>,
    track_id: String,
    slot_id: String,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        virgo_plugins_remove_slot_sync(app, &st, track_id, slot_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn virgo_plugins_remove_slot_sync(
    app: AppHandle,
    state: &DesktopState,
    track_id: String,
    slot_id: String,
) -> Result<(), String> {
    if let Ok(mut mgr) = state.plugin_manager.lock() {
        let _ = mgr.unload_slot(&slot_id);
    }
    let sid = slot_id.clone();
    commit_project_mutation(
        &app,
        state,
        &format!("Removed plugin slot '{slot_id}'"),
        move |proj| {
            if let Some(trk) = proj.tracks.iter_mut().find(|t| t.id == track_id) {
                trk.plugin_slots.retain(|s| s.id != sid);
            }
            Ok(())
        },
    )?;
    Ok(())
}

struct BackgroundServicesCtx {
    app: AppHandle,
    state: DesktopState,
    asset_cache: Arc<AudioAssetCache>,
    logger: Arc<DiagnosticsLogger>,
    shutdown: Arc<AtomicBool>,
}

fn spawn_background_services(ctx: BackgroundServicesCtx) {
    // 0. Coalescing Background Audio Graph Compiler Thread (latest-wins; never stalls UI thread!)
    let gc_sched = Arc::clone(&ctx.state.graph_scheduler);
    let gc_root = ctx.state.workspace_root.clone();
    let gc_audio = Arc::clone(&ctx.state.audio_engine);
    let gc_sf2 = Arc::clone(&ctx.state.sf2_cache);
    let gc_assets = Arc::clone(&ctx.asset_cache);
    let gc_plugins = Arc::clone(&ctx.state.plugin_manager);
    let gc_order = Arc::clone(&ctx.state.track_id_order);
    let _ = thread::Builder::new()
        .name("virgo-graph-compiler".into())
        .spawn(move || {
            while let Some(job) = gc_sched.wait_take() {
                if job.clear_asset_cache {
                    gc_assets.clear();
                }
                sync_audio_graph(
                    &gc_root,
                    &gc_audio,
                    &gc_sf2,
                    &gc_assets,
                    &gc_plugins,
                    &gc_order,
                    &job.project,
                    &job.project_dir,
                );
            }
        });

    // 0b. Debounced Background Autosave Flusher (450 ms quiet window after rapid slider/knob edits)
    let as_app = ctx.app.clone();
    let as_sess = Arc::clone(&ctx.state.session);
    let as_sw = Arc::clone(&ctx.state.self_write);
    let as_shutdown = Arc::clone(&ctx.shutdown);
    let as_log = Arc::clone(&ctx.logger);
    let _ = thread::Builder::new()
        .name("virgo-autosave".into())
        .spawn(move || {
            while !as_shutdown.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(120));
                if as_shutdown.load(Ordering::Acquire) || as_sw.ms_since_dirty() < 450 {
                    continue;
                }
                if let Ok(mut sess) = as_sess.lock()
                    && sess.autosave_enabled()
                    && sess.is_dirty()
                {
                    as_sw.mark_self_write();
                    match sess.flush_to_disk() {
                        Ok(true) => {
                            let _ = as_app.emit(
                                "virgo:autosave-status",
                                json!({
                                    "dirty": sess.is_dirty(),
                                    "autosave_enabled": sess.autosave_enabled()
                                }),
                            );
                        }
                        Ok(false) => {}
                        Err(err) => {
                            as_log.error("autosave", format!("Debounced autosave failed: {err}"));
                        }
                    }
                    as_sw.mark_self_write();
                }
            }
        });

    // 1. Local Named Pipe MCP Attach Server (zero TCP ports, per-connection worker threads, unified dispatcher!)
    let pipe_app = ctx.app.clone();
    let pipe_state = ctx.state.clone();
    let pipe_root = ctx.state.workspace_root.clone();
    let pipe_log = Arc::clone(&ctx.logger);
    let _ = thread::Builder::new()
        .name("virgo-mcp-pipe".into())
        .spawn(move || {
            let listener = match bind_pipe_listener(&pipe_root) {
                Ok(l) => l,
                Err(err) => {
                    pipe_log.error("mcp.pipe", format!("Failed to bind local MCP pipe: {err}"));
                    return;
                }
            };
            pipe_log.info("mcp.pipe", "Local named-pipe MCP listener ready.");
            for stream_res in listener.incoming() {
                let Ok(stream) = stream_res else {
                    continue;
                };
                let app_ref = pipe_app.clone();
                let st_ref = pipe_state.clone();
                let conn_log = Arc::clone(&pipe_log);
                let _ = thread::Builder::new()
                    .name("virgo-mcp-conn".into())
                    .spawn(move || {
                        if let Err(err) = serve_single_connection(stream, move |env| {
                            let is_approved = st_ref
                                .approved_mcp_clients
                                .lock()
                                .map(|set| set.contains(&env.client_name))
                                .unwrap_or(false);
                            if !is_approved {
                                if let Ok(mut pset) = st_ref.pending_mcp_clients.lock() {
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

                            execute_desktop_command(
                                &app_ref,
                                &st_ref,
                                env.request,
                                CommandSource::Mcp,
                            )
                        }) {
                            conn_log.warn("mcp.pipe", format!("MCP connection error: {err}"));
                        }
                    });
            }
        });

    // 2. Live Split-Folder Project File Watcher (ignores Virgo's own writes to prevent reload races!)
    let watch_app = ctx.app.clone();
    let watch_sess = Arc::clone(&ctx.state.session);
    let watch_sched = Arc::clone(&ctx.state.graph_scheduler);
    let watch_sw = Arc::clone(&ctx.state.self_write);
    let watch_shutdown = Arc::clone(&ctx.shutdown);
    let watch_log = Arc::clone(&ctx.logger);
    let _ = thread::Builder::new()
        .name("virgo-watcher".into())
        .spawn(move || {
            let mut active_dir = PathBuf::new();
            let mut watcher: Option<ProjectWatcher> = None;
            while !watch_shutdown.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(160));
                if watch_shutdown.load(Ordering::Acquire) {
                    break;
                }
                let (cur_dir, is_dirty) = watch_sess
                    .lock()
                    .map(|s| (s.project_dir().to_path_buf(), s.is_dirty()))
                    .unwrap_or_else(|_| (PathBuf::new(), false));
                if cur_dir != active_dir && cur_dir.is_dir() {
                    active_dir = cur_dir.clone();
                    watcher = match ProjectWatcher::start(&active_dir) {
                        Ok(w) => Some(w),
                        Err(err) => {
                            watch_log.warn("watcher", format!("ProjectWatcher failed to start: {err}"));
                            None
                        }
                    };
                }
                if let Some(ref mut w) = watcher {
                    if is_dirty || watch_sw.recently_self_wrote(750) {
                        w.drain_and_clear();
                        continue;
                    }
                    if w.poll_ready().is_some() {
                        let mut synced: Option<(ProjectState, PathBuf)> = None;
                        if let Ok(mut sess) = watch_sess.lock() {
                            if sess.is_dirty() || watch_sw.recently_self_wrote(750) {
                                w.drain_and_clear();
                                continue;
                            }
                            match sess.reload_from_disk_if_valid() {
                                Ok(changed) => {
                                    if changed {
                                        emit_state_sync(
                                            &watch_app,
                                            &sess,
                                            "watcher",
                                            "Reloaded live edits from project folder",
                                        );
                                        synced = Some((
                                            sess.working_project().clone(),
                                            sess.project_dir().to_path_buf(),
                                        ));
                                    } else if !sess.last_problems().is_empty() {
                                        let _ = watch_app.emit(
                                            "virgo:problems",
                                            json!({ "problems": sess.last_problems() }),
                                        );
                                    }
                                }
                                Err(err) => {
                                    watch_log.warn("watcher", format!("Reload from disk warning: {err}"));
                                }
                            }
                        }
                        if let Some((proj_clone, proj_dir)) = synced {
                            watch_sched.schedule(proj_clone, proj_dir, false);
                        }
                    }
                }
            }
        });

    // 3. 30 Hz Lock-Free Native MeterBank & Playhead Emitter (smooth meters, low WebView IPC load)
    let meter_app = ctx.app;
    let meter_audio = ctx.state.audio_engine;
    let meter_order = ctx.state.track_id_order;
    let meter_shutdown = ctx.shutdown;
    let _ = thread::Builder::new()
        .name("virgo-meters".into())
        .spawn(move || {
            let mut was_active = false;
            while !meter_shutdown.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(33));
                if meter_shutdown.load(Ordering::Acquire) {
                    break;
                }
                let _ = meter_audio.reclaim_garbage();
                let snap = meter_audio.meter_snapshot();
                let is_active = snap.playing
                    || snap.recording
                    || snap.count_in_beats_remaining > 0.0
                    || snap.master_peak_l > 1e-4
                    || snap.master_peak_r > 1e-4;
                if !is_active && !was_active {
                    continue;
                }
                was_active = is_active;

                let mut track_peaks: HashMap<String, f32> = HashMap::new();
                if let Ok(ids) = meter_order.lock() {
                    for (i, id) in ids.iter().enumerate() {
                        if let Some(&(pl, pr)) = snap.track_peaks.get(i) {
                            let p = pl.max(pr);
                            if p > 1e-4 {
                                track_peaks.insert(id.clone(), p);
                            }
                        }
                    }
                }

                let _ = meter_app.emit(
                    "virgo:meters",
                    json!({
                        "playing": snap.playing,
                        "recording": snap.recording,
                        "beat_pos": snap.beat_pos,
                        "count_in_beats": snap.count_in_beats_remaining,
                        "master_peak_l": snap.master_peak_l,
                        "master_peak_r": snap.master_peak_r,
                        "track_peaks": track_peaks,
                        "cpu_load_pct": snap.cpu_load_pct,
                        "underruns": snap.underruns,
                        "sample_rate": snap.active_sample_rate,
                        "buffer_frames": snap.active_buffer_frames
                    }),
                );
            }
        });
}

fn perform_clean_shutdown(
    did_cleanup: &AtomicBool,
    shutdown_flag: &AtomicBool,
    session: &Mutex<Session>,
    plugin_manager: &Mutex<PluginHostManager>,
    audio_engine: &AudioEngine,
    logger: &DiagnosticsLogger,
) {
    if did_cleanup.swap(true, Ordering::AcqRel) {
        return;
    }
    shutdown_flag.store(true, Ordering::Release);
    if let Ok(mut sess) = session.lock()
        && let Err(err) = sess.flush_to_disk()
    {
        logger.error("desktop.exit", format!("Exit autosave flush failed: {err}"));
    }
    if let Ok(mut mgr) = plugin_manager.lock() {
        mgr.shutdown_all();
    }
    audio_engine.shutdown();
    logger.info("desktop.exit", "Virgo Studio shut down cleanly.");
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn virgo_visualizer_export_begin(
    width: u32,
    height: u32,
    fps: u32,
    filename: Option<String>,
    start_beat: Option<f64>,
    end_beat: Option<f64>,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let st = state.inner().clone();
    let w = width.clamp(320, 3840) & !1; // H.264 requires even dimensions
    let h = height.clamp(320, 3840) & !1;
    let clamped_fps = fps.clamp(15, 60);
    tauri::async_runtime::spawn_blocking(move || {
        let (proj, proj_dir) = {
            let sess = st.session.lock().map_err(|_| "Session lock poisoned".to_string())?;
            (sess.project().clone(), sess.project_dir().to_path_buf())
        };
        let opts = OfflineRenderOptions {
            start_beat: start_beat.unwrap_or(0.0).max(0.0),
            end_beat,
            tail_seconds: 1.5,
            target_lufs: None,
            sample_rate: 44_100,
            collect_stems: false,
        };
        let plg_host = build_offline_plugin_host(&st, &proj, &proj_dir, opts.sample_rate);
        let res = render_project_offline_with_plugins_cached(
            &proj,
            &proj_dir,
            &st.workspace_root,
            &opts,
            Some(&st.sf2_cache),
            Some(&st.asset_cache),
            plg_host,
        );
        let samples = res.master_left.len().min(res.master_right.len());
        let duration_s = (samples as f64) / (res.sample_rate.max(1) as f64);
        let (frame_energies, frame_bass) = visualizer_export::compute_frame_envelopes(
            &res.master_left,
            &res.master_right,
            res.sample_rate,
            clamped_fps,
        );
        let total_frames = frame_energies.len().max(1) as u32;
        let default_name = format!("{}-visualizer", proj.name);
        let out_name = filename
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&default_name);
        let job = st.visualizer_export.register_job(
            &st.workspace_root,
            out_name,
            clamped_fps,
        )?;
        write_wav(
            &job.wav_path,
            &res.master_left,
            &res.master_right,
            res.sample_rate,
            WavBitDepth::Pcm24,
        )
        .map_err(|e| format!("Failed writing master WAV for video export: {e}"))?;

        let result = visualizer_export::ExportBeginResult {
            ok: true,
            job_id: job.id,
            duration_s,
            total_frames,
            fps: clamped_fps,
            width: w,
            height: h,
            ffmpeg_available: visualizer_export::is_ffmpeg_available(),
            frame_energies,
            frame_bass,
        };
        serde_json::to_value(result).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Visualizer export init task failed: {e}"))?
}

#[tauri::command]
async fn virgo_visualizer_export_frames(
    job_id: String,
    start_index: u32,
    frames_base64: Vec<String>,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let reg = Arc::clone(&state.visualizer_export);
    tauri::async_runtime::spawn_blocking(move || {
        let written = reg.write_frame_batch(&job_id, start_index, &frames_base64)?;
        Ok(json!({ "ok": true, "written": written }))
    })
    .await
    .map_err(|e| format!("Visualizer frame write failed: {e}"))?
}

#[tauri::command]
async fn virgo_visualizer_export_finish(
    job_id: String,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let reg = Arc::clone(&state.visualizer_export);
    tauri::async_runtime::spawn_blocking(move || {
        let res = reg.finish_job(&job_id)?;
        serde_json::to_value(res).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Visualizer ffmpeg mux failed: {e}"))?
}

#[tauri::command]
fn virgo_visualizer_export_cancel(
    job_id: String,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let cancelled = state.visualizer_export.cancel_job(&job_id)?;
    Ok(json!({ "ok": true, "cancelled": cancelled }))
}

fn main() {
    let workspace_root = resolve_workspace_root();
    let logger = DiagnosticsLogger::new(&workspace_root);
    logger.install_panic_hook();
    let shutdown_flag = Arc::new(AtomicBool::new(false));

    let session = match Session::open(workspace_root.clone()) {
        Ok(s) => Arc::new(Mutex::new(s)),
        Err(e) => {
            let msg = format!("Fatal: could not initialize Virgo Studio session: {e}");
            let _ = logger.write_crash_report("desktop.boot", &msg, &msg);
            eprintln!("{msg}");
            return;
        }
    };

    let (audio_engine_raw, startup_audio_warn) = match AudioEngine::new() {
        Ok(eng) => {
            let st = eng.status();
            logger.info(
                "audio.boot",
                format!(
                    "Native WASAPI engine ready ({:?}, {} Hz, {} frames)",
                    st.active_driver_mode, st.sample_rate, st.buffer_frames
                ),
            );
            (eng, None)
        }
        Err(err) => {
            let msg = format!(
                "Native WASAPI audio failed to start ({err}); running in offline fallback mode. Open Settings -> Audio & MIDI to pick an output device."
            );
            logger.error("audio.boot", &msg);
            (AudioEngine::new_offline(AudioEngineConfig::default()), Some(msg))
        }
    };
    let audio_engine = Arc::new(audio_engine_raw);
    let audio_startup_warning = Arc::new(Mutex::new(startup_audio_warn));

    // Auto-connect first native WinMM MIDI keyboard if one is plugged in (zero browser popups!)
    if let Err(err) = audio_engine.connect_midi_input(None) {
        logger.info("audio.midi", format!("No default MIDI controller connected at boot: {err}"));
    }

    let sf2_cache = Arc::new(Sf2Cache::new());
    let asset_cache = Arc::new(AudioAssetCache::new());
    let graph_scheduler = Arc::new(GraphCompileScheduler::new());
    let self_write = Arc::new(SelfWriteTracker::new());
    let vocals_engine = Arc::new(DiffSingerEngine::from_workspace(&workspace_root));
    let plugin_manager = Arc::new(Mutex::new(PluginHostManager::new(&workspace_root, None)));
    let track_id_order = Arc::new(Mutex::new(Vec::new()));
    let active_recording = Arc::new(Mutex::new(None));
    let ai_producer_branch = Arc::new(Mutex::new(None));
    // Auto-purge trashed sessions older than 30 days on startup
    let purged = studio_library::purge_expired_trash(&workspace_root.join("projects"));
    if purged > 0 {
        logger.info("trash.purge", format!("Auto-purged {purged} expired session(s) (>30 days old) from Trash."));
    }

    let approved_mcp_clients = Arc::new(Mutex::new(HashSet::new()));
    let pending_mcp_clients = Arc::new(Mutex::new(HashSet::new()));
    let session_entered = Arc::new(AtomicBool::new(false));

    // Queue initial audio graph compilation asynchronously so the desktop window opens immediately!
    if let Ok(sess) = session.lock() {
        let _ = audio_engine.apply_project_transport(&sess.project().transport);
        graph_scheduler.schedule(
            sess.project().clone(),
            sess.project_dir().to_path_buf(),
            false,
        );
    }

    let state = DesktopState {
        workspace_root: workspace_root.clone(),
        logger: Arc::clone(&logger),
        session: Arc::clone(&session),
        audio_engine: Arc::clone(&audio_engine),
        audio_startup_warning: Arc::clone(&audio_startup_warning),
        sf2_cache: Arc::clone(&sf2_cache),
        asset_cache: Arc::clone(&asset_cache),
        graph_scheduler: Arc::clone(&graph_scheduler),
        self_write: Arc::clone(&self_write),
        vocals_engine: Arc::clone(&vocals_engine),
        plugin_manager: Arc::clone(&plugin_manager),
        track_id_order: Arc::clone(&track_id_order),
        active_recording: Arc::clone(&active_recording),
        ai_producer_branch: Arc::clone(&ai_producer_branch),
        approved_mcp_clients: Arc::clone(&approved_mcp_clients),
        pending_mcp_clients: Arc::clone(&pending_mcp_clients),
        session_entered: Arc::clone(&session_entered),
        visualizer_export: Arc::new(visualizer_export::VisualizerExportRegistry::default()),
    };

    let bg_state = state.clone();
    let bg_assets = Arc::clone(&asset_cache);
    let bg_log = Arc::clone(&logger);
    let bg_shutdown = Arc::clone(&shutdown_flag);
    let did_cleanup = Arc::new(AtomicBool::new(false));
    let win_cleanup = Arc::clone(&did_cleanup);
    let win_shutdown = Arc::clone(&shutdown_flag);
    let win_sess = Arc::clone(&session);
    let win_plugins = Arc::clone(&plugin_manager);
    let win_audio = Arc::clone(&audio_engine);
    let win_log = Arc::clone(&logger);
    let exit_cleanup = Arc::clone(&did_cleanup);
    let exit_shutdown = Arc::clone(&shutdown_flag);
    let exit_sess = Arc::clone(&session);
    let exit_plugins = Arc::clone(&plugin_manager);
    let exit_audio = Arc::clone(&audio_engine);
    let exit_log = Arc::clone(&logger);

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    // Prevent WebView2 user-data lock crashes (`HRESULT 0x800700AA`) on accidental double-launch:
    // focus the existing Virgo Studio window instead (unless opted out for isolated test sandboxes).
    if std::env::var("VIRGO_ALLOW_MULTI_INSTANCE").as_deref() != Ok("1") {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
    }

    let app_res = builder
        .manage(state)
        .setup(move |app| {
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
            spawn_background_services(BackgroundServicesCtx {
                app: app.handle().clone(),
                state: bg_state.clone(),
                asset_cache: Arc::clone(&bg_assets),
                logger: Arc::clone(&bg_log),
                shutdown: Arc::clone(&bg_shutdown),
            });
            Ok(())
        })
        .on_window_event(move |win, event| {
            if win.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                perform_clean_shutdown(
                    &win_cleanup,
                    &win_shutdown,
                    &win_sess,
                    &win_plugins,
                    &win_audio,
                    &win_log,
                );
            }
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
            virgo_set_session_entered,
            virgo_get_session_entered,
            virgo_project_trash,
            virgo_project_trash_list,
            virgo_project_restore,
            virgo_project_delete_permanent,
            virgo_project_empty_trash,
            virgo_project_duplicate,
            virgo_project_update_meta,
            virgo_project_set_cover_art,
            virgo_project_read_cover,
            virgo_templates_list,
            virgo_template_save,
            virgo_template_create_project,
            virgo_template_delete,
            virgo_presets_list,
            virgo_preset_save,
            virgo_preset_apply,
            virgo_preset_delete,
            virgo_vocal_studio_synthesize,
            virgo_vocal_studio_send,
            virgo_vocal_studio_save_to_library,
            virgo_mcp_consent_state,
            virgo_mcp_respond_consent,
            virgo_open_folder,
            virgo_open_url,
            virgo_log_frontend_event,
            virgo_logs_tail,
            virgo_logs_clear,
            virgo_logs_export_bundle,
            virgo_get_app_version,
            virgo_get_changelog,
            virgo_check_update,
            virgo_install_signed_update,
            virgo_dsp_bridge,
            virgo_audio_list_devices,
            virgo_audio_configure,
            virgo_audio_test_tone,
            virgo_audio_play,
            virgo_audio_pause,
            virgo_audio_stop,
            virgo_audio_seek,
            virgo_audio_live_midi,
            virgo_audio_start_recording,
            virgo_audio_stop_recording,
            virgo_vocals_runtime_status,
            virgo_vocals_list_voicebanks,
            virgo_vocals_generate_harmony,
            virgo_comp_flatten,
            virgo_import_external_project,
            virgo_ai_producer_key_status,
            virgo_ai_producer_set_key,
            virgo_ai_producer_propose,
            virgo_ai_producer_apply,
            virgo_ai_producer_discard,
            virgo_plugins_list,
            virgo_plugins_scan,
            virgo_plugins_set_isolation,
            virgo_plugins_load_slot,
            virgo_plugins_get_params,
            virgo_plugins_set_param,
            virgo_plugins_save_state,
            virgo_plugins_open_editor,
            virgo_plugins_close_editor,
            virgo_plugins_remove_slot,
            virgo_visualizer_export_begin,
            virgo_visualizer_export_frames,
            virgo_visualizer_export_finish,
            virgo_visualizer_export_cancel,
        ])
        .build(tauri::generate_context!());

    match app_res {
        Ok(app) => {
            // `App::run` handles `RunEvent::Exit` deterministically before OS termination,
            // guaranteeing deferred autosaves flush and plugin/WASAPI threads close cleanly.
            app.run(move |_app_handle, event| {
                if matches!(event, RunEvent::Exit) {
                    perform_clean_shutdown(
                        &exit_cleanup,
                        &exit_shutdown,
                        &exit_sess,
                        &exit_plugins,
                        &exit_audio,
                        &exit_log,
                    );
                }
            });
        }
        Err(err) => {
            let msg = format!("Error while initializing Virgo Studio: {err}");
            let _ = exit_log.write_crash_report("desktop.run", &msg, &msg);
            perform_clean_shutdown(
                &exit_cleanup,
                &exit_shutdown,
                &exit_sess,
                &exit_plugins,
                &exit_audio,
                &exit_log,
            );
            eprintln!("{msg}");
        }
    }
}
