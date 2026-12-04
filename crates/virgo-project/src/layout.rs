//! Split-folder `MySong.virgo/` live project layout, `problems.txt` diagnostics,
//! automatic v1 `project.json` migrator, and `.virgodaw` portable archive codec.

use crate::fs_atomic::{FsError, write_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;
use virgo_model::{
    AgentPermissions, AutomationLane, CURRENT_SCHEMA_VERSION, Clip, FXModule, InstrumentConfig,
    PluginSlot, ProjectState, SectionMarker, StepSequencerData, Track, TrackGroup, TransportState,
    VisualizerSettings,
};
use zip::write::SimpleFileOptions;

const MAX_ARCHIVE_UNCOMPRESSED_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 10_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProjectProblem {
    pub file: String,
    pub field: String,
    pub message: String,
}

#[derive(Debug, Error)]
pub enum LayoutError {
    #[error(transparent)]
    Fs(#[from] FsError),
    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("Project not found at {0}")]
    NotFound(PathBuf),
    #[error("JSON parse error in {file}: {message}")]
    Json { file: String, message: String },
    #[error("Archive error: {0}")]
    Archive(String),
    #[error("Project validation failed with {} problem(s)", .0.len())]
    Validation(Vec<ProjectProblem>),
}

/// Top-level `project.json` in a split-folder `MySong.virgo/` workspace.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SplitManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub genre: String,
    pub created_at: String,
    pub updated_at: String,
    pub version: u64,
    pub transport: TransportState,
    #[serde(default)]
    pub track_order: Vec<String>,
    #[serde(default)]
    pub track_groups: Vec<TrackGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub markers: Vec<SectionMarker>,
    #[serde(default)]
    pub master_fx: Vec<FXModule>,
    #[serde(default)]
    pub send_reverb_params: Map<String, Value>,
    #[serde(default)]
    pub send_delay_params: Map<String, Value>,
    #[serde(default)]
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_art_path: Option<String>,
    #[serde(default)]
    pub visualizer: VisualizerSettings,
    #[serde(default)]
    pub permissions: AgentPermissions,
}

/// Per-track JSON (`tracks/<id>.json`) — clips and automation live in their own files.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SplitTrackFile {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub track_type: String,
    pub bus: String,
    pub color: String,
    #[serde(default)]
    pub group_id: Option<String>,
    pub volume: f64,
    pub pan: f64,
    pub mute: bool,
    pub solo: bool,
    pub armed: bool,
    pub send_reverb: f64,
    pub send_delay: f64,
    pub instrument: InstrumentConfig,
    #[serde(default)]
    pub fx: Vec<FXModule>,
    #[serde(default)]
    pub plugin_slots: Vec<PluginSlot>,
    #[serde(default)]
    pub step_sequencer: Option<StepSequencerData>,
    #[serde(default)]
    pub clip_ids: Vec<String>,
    #[serde(default)]
    pub automation_ids: Vec<String>,
    #[serde(default)]
    pub frozen: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frozen_audio_path: Option<String>,
}

fn sanitize_id_filename(id: &str) -> String {
    let clean: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "item".to_string()
    } else {
        clean
    }
}

pub fn slugify_project_name(name: &str) -> String {
    let mut s = String::new();
    let mut prev_dash = false;
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            s.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if (c == ' ' || c == '-' || c == '_') && !prev_dash && !s.is_empty() {
            s.push('-');
            prev_dash = true;
        }
    }
    let trimmed = s.trim_matches('-');
    if trimmed.is_empty() {
        "untitled-session".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

pub fn is_split_project_dir(dir: &Path) -> bool {
    dir.is_dir() && dir.join("project.json").is_file() && dir.join("tracks").is_dir()
}

fn format_problems_txt(problems: &[ProjectProblem]) -> String {
    if problems.is_empty() {
        return "No problems. Every file is live.\n".to_string();
    }
    let mut out = String::from("# Virgo Studio Project Problems\n");
    out.push_str("# Fix the entries below; the last valid live state remains active until resolved.\n\n");
    for p in problems {
        if p.field.is_empty() {
            out.push_str(&format!("{}: {}\n", p.file, p.message));
        } else {
            out.push_str(&format!("{}: {}: {}\n", p.file, p.field, p.message));
        }
    }
    out
}

/// Skip atomic temp-create + fsync + rename when an existing file already contains identical bytes.
fn write_atomic_if_changed(path: &Path, bytes: &[u8]) -> Result<(), LayoutError> {
    if let Ok(meta) = fs::metadata(path)
        && meta.len() == bytes.len() as u64
        && let Ok(existing) = fs::read(path)
        && existing == bytes
    {
        return Ok(());
    }
    write_atomic(path, bytes)?;
    Ok(())
}

pub fn write_problems_txt(project_dir: &Path, problems: &[ProjectProblem]) -> Result<(), LayoutError> {
    let content = format_problems_txt(problems);
    write_atomic_if_changed(&project_dir.join("problems.txt"), content.as_bytes())?;
    Ok(())
}

fn render_project_agents_md(project: &ProjectState) -> String {
    format!(
        "# Virgo Studio v2 Live Project Workspace — {}\n\n\
        This folder is a **Virgo Studio v2** split-folder project (`schema_version: {}`).\n\
        AI agents and humans can inspect or edit these JSON files directly, or control the\n\
        running app safely via `virgo-cli mcp --attach` (local named pipe).\n\n\
        ## Layout\n\
        - `project.json` — transport, tempo, key/scale, track order, master FX, send params, agent permissions.\n\
        - `tracks/<track_id>.json` — track mixer, instrument, FX rack, plugin slots, clip & automation IDs.\n\
        - `clips/<clip_id>.json` — MIDI notes, audio references, fades, warp/pitch, vocal lyrics & voicebank.\n\
        - `automation/<auto_id>.json` — automation breakpoints (`volume`, `pan`, `filter_cutoff`, `reverb_send`, `delay_send`).\n\
        - `assets/audio/` — immutable audio recordings and imported samples.\n\
        - `assets/blobs/<sha256>.bin` — immutable content-addressed plugin preset blobs (never overwrite in place).\n\
        - `problems.txt` — live schema & validation report. Always check this after editing files directly.\n\n\
        ## Rules\n\
        - Do **not** edit `.virgo/` internal history/lock files.\n\
        - Invalid JSON edits are reported in `problems.txt` while Virgo keeps the last valid state live.\n\
        - Prefer `virgo-cli inspect` (read-only) or MCP transactions (`tx_begin` / `tx_commit`) for multi-step edits.\n",
        project.name, CURRENT_SCHEMA_VERSION
    )
}

/// Write a `ProjectState` to a split-folder `MySong.virgo/` workspace atomically.
pub fn write_split_project(project_dir: &Path, project: &ProjectState) -> Result<(), LayoutError> {
    let tracks_dir = project_dir.join("tracks");
    let clips_dir = project_dir.join("clips");
    let auto_dir = project_dir.join("automation");
    let audio_dir = project_dir.join("assets").join("audio");
    let blobs_dir = project_dir.join("assets").join("blobs");
    let exports_dir = project_dir.join("exports");
    let wf_dir = project_dir.join(".virgo").join("waveforms");

    for d in [
        project_dir,
        &tracks_dir,
        &clips_dir,
        &auto_dir,
        &audio_dir,
        &blobs_dir,
        &exports_dir,
        &wf_dir,
    ] {
        fs::create_dir_all(d).map_err(|source| LayoutError::Io {
            path: d.to_path_buf(),
            source,
        })?;
    }

    let mut live_track_files = HashSet::new();
    let mut live_clip_files = HashSet::new();
    let mut live_auto_files = HashSet::new();

    for trk in &project.tracks {
        let mut clip_ids = Vec::with_capacity(trk.clips.len());
        for clip in &trk.clips {
            let fname = format!("{}.json", sanitize_id_filename(&clip.id));
            clip_ids.push(clip.id.clone());

            // Cache heavy waveform peaks separately so clip JSON stays compact & agent-friendly.
            if !clip.waveform_peaks.is_empty() {
                let wf_bytes = serde_json::to_vec(&clip.waveform_peaks).map_err(|e| {
                    LayoutError::Json {
                        file: format!(".virgo/waveforms/{fname}"),
                        message: e.to_string(),
                    }
                })?;
                write_atomic_if_changed(&wf_dir.join(&fname), &wf_bytes)?;
            }

            let mut slim_clip = clip.clone();
            slim_clip.waveform_peaks.clear();
            let clip_bytes = serde_json::to_vec_pretty(&slim_clip).map_err(|e| {
                LayoutError::Json {
                    file: format!("clips/{fname}"),
                    message: e.to_string(),
                }
            })?;
            write_atomic_if_changed(&clips_dir.join(&fname), &clip_bytes)?;
            live_clip_files.insert(fname);
        }

        let mut auto_ids = Vec::with_capacity(trk.automation.len());
        for lane in &trk.automation {
            let fname = format!("{}.json", sanitize_id_filename(&lane.id));
            auto_ids.push(lane.id.clone());
            let lane_bytes = serde_json::to_vec_pretty(lane).map_err(|e| LayoutError::Json {
                file: format!("automation/{fname}"),
                message: e.to_string(),
            })?;
            write_atomic_if_changed(&auto_dir.join(&fname), &lane_bytes)?;
            live_auto_files.insert(fname);
        }

        let tf = SplitTrackFile {
            id: trk.id.clone(),
            name: trk.name.clone(),
            track_type: trk.track_type.clone(),
            bus: trk.bus.clone(),
            color: trk.color.clone(),
            group_id: trk.group_id.clone(),
            volume: trk.volume,
            pan: trk.pan,
            mute: trk.mute,
            solo: trk.solo,
            armed: trk.armed,
            send_reverb: trk.send_reverb,
            send_delay: trk.send_delay,
            instrument: trk.instrument.clone(),
            fx: trk.fx.clone(),
            plugin_slots: trk.plugin_slots.clone(),
            step_sequencer: trk.step_sequencer.clone(),
            clip_ids,
            automation_ids: auto_ids,
            frozen: trk.frozen,
            frozen_audio_path: trk.frozen_audio_path.clone(),
        };
        let tf_name = format!("{}.json", sanitize_id_filename(&trk.id));
        let tf_bytes = serde_json::to_vec_pretty(&tf).map_err(|e| LayoutError::Json {
            file: format!("tracks/{tf_name}"),
            message: e.to_string(),
        })?;
        write_atomic_if_changed(&tracks_dir.join(&tf_name), &tf_bytes)?;
        live_track_files.insert(tf_name);
    }

    let manifest = SplitManifest {
        schema_version: CURRENT_SCHEMA_VERSION,
        id: project.id.clone(),
        name: project.name.clone(),
        genre: project.genre.clone(),
        created_at: project.created_at.clone(),
        updated_at: project.updated_at.clone(),
        version: project.version,
        transport: project.transport.clone(),
        track_order: project.tracks.iter().map(|t| t.id.clone()).collect(),
        track_groups: project.track_groups.clone(),
        markers: project.markers.clone(),
        master_fx: project.master_fx.clone(),
        send_reverb_params: project.send_reverb_params.clone(),
        send_delay_params: project.send_delay_params.clone(),
        notes: project.notes.clone(),
        cover_art_path: project.cover_art_path.clone(),
        visualizer: project.visualizer.clone(),
        permissions: project.permissions.clone(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| LayoutError::Json {
        file: "project.json".into(),
        message: e.to_string(),
    })?;
    write_atomic_if_changed(&project_dir.join("project.json"), &manifest_bytes)?;

    // Remove stale orphaned JSON files for deleted tracks/clips/automation.
    prune_orphans(&tracks_dir, &live_track_files);
    prune_orphans(&clips_dir, &live_clip_files);
    prune_orphans(&auto_dir, &live_auto_files);

    write_atomic_if_changed(
        &project_dir.join("AGENTS.md"),
        render_project_agents_md(project).as_bytes(),
    )?;
    write_problems_txt(project_dir, &[])?;
    Ok(())
}

fn prune_orphans(dir: &Path, keep: &HashSet<String>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json")
                && let Some(name) = path.file_name().and_then(|n| n.to_str())
                    && !keep.contains(name) {
                        let _ = fs::remove_file(&path);
                    }
        }
    }
}

fn deserialize_with_path<T: for<'de> Deserialize<'de>>(
    rel_file: &str,
    raw: &str,
) -> Result<T, ProjectProblem> {
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let mut de = serde_json::Deserializer::from_str(trimmed);
    serde_path_to_error::deserialize(&mut de).map_err(|err| ProjectProblem {
        file: rel_file.to_string(),
        field: err.path().to_string(),
        message: err.inner().to_string(),
    })
}

/// Load a split-folder `MySong.virgo/` workspace, returning exact per-file/per-field problems
/// via `serde_path_to_error` (and updating `problems.txt` when `write_report` is true).
pub fn load_split_project(
    project_dir: &Path,
    write_report: bool,
) -> Result<(Option<ProjectState>, Vec<ProjectProblem>), LayoutError> {
    let manifest_path = project_dir.join("project.json");
    if !manifest_path.is_file() {
        return Err(LayoutError::NotFound(manifest_path));
    }

    let mut problems: Vec<ProjectProblem> = Vec::new();
    let manifest_raw = fs::read_to_string(&manifest_path).map_err(|source| LayoutError::Io {
        path: manifest_path.clone(),
        source,
    })?;
    let manifest: SplitManifest = match deserialize_with_path("project.json", &manifest_raw) {
        Ok(m) => m,
        Err(prob) => {
            problems.push(prob);
            if write_report {
                let _ = write_problems_txt(project_dir, &problems);
            }
            return Ok((None, problems));
        }
    };

    let clips_dir = project_dir.join("clips");
    let wf_dir = project_dir.join(".virgo").join("waveforms");
    let mut clips_by_id: HashMap<String, Clip> = HashMap::new();
    if clips_dir.is_dir()
        && let Ok(entries) = fs::read_dir(&clips_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let fname = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("clip.json");
                let rel = format!("clips/{fname}");
                match fs::read_to_string(&p) {
                    Ok(raw) => match deserialize_with_path::<Clip>(&rel, &raw) {
                        Ok(mut clip) => {
                            if clip.waveform_peaks.is_empty()
                                && let Ok(wf_raw) = fs::read_to_string(wf_dir.join(fname))
                                    && let Ok(peaks) = serde_json::from_str::<Vec<f64>>(&wf_raw) {
                                        clip.waveform_peaks = peaks;
                                    }
                            clips_by_id.insert(clip.id.clone(), clip);
                        }
                        Err(prob) => problems.push(prob),
                    },
                    Err(e) => problems.push(ProjectProblem {
                        file: rel,
                        field: String::new(),
                        message: e.to_string(),
                    }),
                }
            }
        }

    let auto_dir = project_dir.join("automation");
    let mut autos_by_id: HashMap<String, AutomationLane> = HashMap::new();
    if auto_dir.is_dir()
        && let Ok(entries) = fs::read_dir(&auto_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let fname = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("auto.json");
                let rel = format!("automation/{fname}");
                match fs::read_to_string(&p) {
                    Ok(raw) => match deserialize_with_path::<AutomationLane>(&rel, &raw) {
                        Ok(lane) => {
                            autos_by_id.insert(lane.id.clone(), lane);
                        }
                        Err(prob) => problems.push(prob),
                    },
                    Err(e) => problems.push(ProjectProblem {
                        file: rel,
                        field: String::new(),
                        message: e.to_string(),
                    }),
                }
            }
        }

    let tracks_dir = project_dir.join("tracks");
    let mut tracks_by_id: HashMap<String, Track> = HashMap::new();
    if tracks_dir.is_dir()
        && let Ok(entries) = fs::read_dir(&tracks_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let fname = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("track.json");
                let rel = format!("tracks/{fname}");
                match fs::read_to_string(&p) {
                    Ok(raw) => match deserialize_with_path::<SplitTrackFile>(&rel, &raw) {
                        Ok(tf) => {
                            let mut clips = Vec::new();
                            for cid in &tf.clip_ids {
                                if let Some(c) = clips_by_id.get(cid) {
                                    clips.push(c.clone());
                                } else {
                                    problems.push(ProjectProblem {
                                        file: rel.clone(),
                                        field: "clip_ids".into(),
                                        message: format!("Missing clip file for '{cid}'"),
                                    });
                                }
                            }
                            let mut automation = Vec::new();
                            for aid in &tf.automation_ids {
                                if let Some(a) = autos_by_id.get(aid) {
                                    automation.push(a.clone());
                                } else {
                                    problems.push(ProjectProblem {
                                        file: rel.clone(),
                                        field: "automation_ids".into(),
                                        message: format!("Missing automation file for '{aid}'"),
                                    });
                                }
                            }
                            tracks_by_id.insert(
                                tf.id.clone(),
                                Track {
                                    id: tf.id,
                                    name: tf.name,
                                    track_type: tf.track_type,
                                    bus: tf.bus,
                                    color: tf.color,
                                    group_id: tf.group_id,
                                    volume: tf.volume,
                                    pan: tf.pan,
                                    mute: tf.mute,
                                    solo: tf.solo,
                                    armed: tf.armed,
                                    send_reverb: tf.send_reverb,
                                    send_delay: tf.send_delay,
                                    instrument: tf.instrument,
                                    fx: tf.fx,
                                    plugin_slots: tf.plugin_slots,
                                    clips,
                                    step_sequencer: tf.step_sequencer,
                                    automation,
                                    frozen: tf.frozen,
                                    frozen_audio_path: tf.frozen_audio_path,
                                },
                            );
                        }
                        Err(prob) => problems.push(prob),
                    },
                    Err(e) => problems.push(ProjectProblem {
                        file: rel,
                        field: String::new(),
                        message: e.to_string(),
                    }),
                }
            }
        }

    let mut ordered_tracks = Vec::new();
    let mut seen_tracks = HashSet::new();
    for tid in &manifest.track_order {
        if let Some(t) = tracks_by_id.remove(tid) {
            seen_tracks.insert(tid.clone());
            ordered_tracks.push(t);
        } else {
            problems.push(ProjectProblem {
                file: "project.json".into(),
                field: "track_order".into(),
                message: format!("Track '{tid}' listed in track_order not found in tracks/"),
            });
        }
    }
    // Include any extra track files added directly on disk by an agent (sorted deterministically).
    let mut extras: Vec<(String, Track)> = tracks_by_id
        .into_iter()
        .filter(|(id, _)| !seen_tracks.contains(id))
        .collect();
    extras.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, t) in extras {
        ordered_tracks.push(t);
    }

    let project = ProjectState {
        schema_version: manifest.schema_version.max(CURRENT_SCHEMA_VERSION),
        id: manifest.id,
        name: manifest.name,
        genre: manifest.genre,
        created_at: manifest.created_at,
        updated_at: manifest.updated_at,
        version: manifest.version,
        file_path: Some(project_dir.to_string_lossy().to_string()),
        transport: manifest.transport,
        tracks: ordered_tracks,
        track_groups: manifest.track_groups,
        markers: manifest.markers,
        master_fx: manifest.master_fx,
        send_reverb_params: manifest.send_reverb_params,
        send_delay_params: manifest.send_delay_params,
        notes: manifest.notes,
        cover_art_path: manifest.cover_art_path,
        visualizer: manifest.visualizer,
        permissions: manifest.permissions,
    };

    if let Err(val_issues) = project.validate() {
        for vi in val_issues {
            problems.push(ProjectProblem {
                file: "validation".into(),
                field: vi.path,
                message: vi.message,
            });
        }
    }

    if write_report {
        let _ = write_problems_txt(project_dir, &problems);
    }

    if problems.is_empty() {
        Ok((Some(project), problems))
    } else {
        Ok((None, problems))
    }
}

/// Load either a v2 split-folder (`MySong.virgo/`), a legacy v1 single `project.json`,
/// or a `.virgodaw` portable zip archive.
pub fn load_any_project(path: &Path) -> Result<ProjectState, LayoutError> {
    if is_split_project_dir(path) {
        let (maybe_proj, problems) = load_split_project(path, false)?;
        return match maybe_proj {
            Some(p) => Ok(p),
            None => Err(LayoutError::Validation(problems)),
        };
    }

    if path.is_dir() && path.join("project.json").is_file() {
        return load_legacy_v1_json(&path.join("project.json"));
    }

    if path.is_file() {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "virgodaw" {
            return load_virgodaw_archive(path);
        }
        return load_legacy_v1_json(path);
    }

    Err(LayoutError::NotFound(path.to_path_buf()))
}

pub fn load_legacy_v1_json(json_path: &Path) -> Result<ProjectState, LayoutError> {
    let raw = fs::read_to_string(json_path).map_err(|source| LayoutError::Io {
        path: json_path.to_path_buf(),
        source,
    })?;
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let mut de = serde_json::Deserializer::from_str(trimmed);
    let mut proj: ProjectState =
        serde_path_to_error::deserialize(&mut de).map_err(|err| LayoutError::Json {
            file: json_path.to_string_lossy().to_string(),
            message: format!("{}: {}", err.path(), err.inner()),
        })?;
    proj.schema_version = CURRENT_SCHEMA_VERSION;
    proj.file_path = Some(json_path.to_string_lossy().to_string());
    Ok(proj)
}

/// Migrate a legacy v1 project folder (`projects/<slug>/project.json`) into a split-folder v2
/// workspace (`<dest_dir>`), copying any `audio/` assets alongside it.
pub fn migrate_v1_to_v2(v1_path: &Path, dest_dir: &Path) -> Result<ProjectState, LayoutError> {
    let mut proj = load_any_project(v1_path)?;
    proj.schema_version = CURRENT_SCHEMA_VERSION;
    proj.file_path = Some(dest_dir.to_string_lossy().to_string());
    write_split_project(dest_dir, &proj)?;

    let src_root = if v1_path.is_dir() {
        v1_path.to_path_buf()
    } else {
        v1_path.parent().unwrap_or(Path::new(".")).to_path_buf()
    };
    let old_audio = src_root.join("audio");
    if old_audio.is_dir() {
        let dst_audio = dest_dir.join("assets").join("audio");
        let _ = fs::create_dir_all(&dst_audio);
        if let Ok(entries) = fs::read_dir(&old_audio) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file()
                    && let Some(name) = p.file_name() {
                        let _ = fs::copy(&p, dst_audio.join(name));
                    }
            }
        }
    }
    Ok(proj)
}

/// Export a split-folder project as a self-contained portable `.virgodaw` zip archive.
pub fn export_virgodaw_archive(
    project_dir: &Path,
    project: &ProjectState,
    dest_archive: &Path,
) -> Result<PathBuf, LayoutError> {
    if let Some(parent) = dest_archive.parent() {
        fs::create_dir_all(parent).map_err(|source| LayoutError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }
    let file = fs::File::create(dest_archive).map_err(|source| LayoutError::Io {
        path: dest_archive.to_path_buf(),
        source,
    })?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    // Embed monolithic project.json for full backwards compatibility + manifest metadata.
    let full_json = serde_json::to_vec_pretty(project).map_err(|e| LayoutError::Json {
        file: "project.json".into(),
        message: e.to_string(),
    })?;
    zip.start_file("project.json", opts)
        .map_err(|e| LayoutError::Archive(e.to_string()))?;
    zip.write_all(&full_json)
        .map_err(|e| LayoutError::Archive(e.to_string()))?;

    // Bundle split directories & assets if present on disk.
    for sub in ["tracks", "clips", "automation", "assets/audio", "assets/blobs"] {
        let dir = project_dir.join(sub);
        if !dir.is_dir() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                let rel = format!("{sub}/{fname}");
                zip.start_file(&rel, opts)
                    .map_err(|e| LayoutError::Archive(e.to_string()))?;
                let bytes = fs::read(&p).map_err(|source| LayoutError::Io { path: p, source })?;
                zip.write_all(&bytes)
                    .map_err(|e| LayoutError::Archive(e.to_string()))?;
            }
        }
    }
    zip.finish()
        .map_err(|e| LayoutError::Archive(e.to_string()))?;
    Ok(dest_archive.to_path_buf())
}

/// Safely inspect & load `project.json` from a `.virgodaw` zip archive (with entry & size caps).
pub fn load_virgodaw_archive(archive_path: &Path) -> Result<ProjectState, LayoutError> {
    let file = fs::File::open(archive_path).map_err(|source| LayoutError::Io {
        path: archive_path.to_path_buf(),
        source,
    })?;
    let mut zip =
        zip::ZipArchive::new(file).map_err(|e| LayoutError::Archive(e.to_string()))?;
    if zip.len() > MAX_ARCHIVE_ENTRIES {
        return Err(LayoutError::Archive(format!(
            "Archive exceeds entry limit ({MAX_ARCHIVE_ENTRIES})"
        )));
    }
    let mut total_size: u64 = 0;
    for i in 0..zip.len() {
        let entry = zip
            .by_index(i)
            .map_err(|e| LayoutError::Archive(e.to_string()))?;
        total_size = total_size.saturating_add(entry.size());
        if total_size > MAX_ARCHIVE_UNCOMPRESSED_BYTES {
            return Err(LayoutError::Archive(
                "Archive exceeds uncompressed safety limit (512 MiB)".into(),
            ));
        }
    }
    let mut entry = zip
        .by_name("project.json")
        .map_err(|e| LayoutError::Archive(format!("Missing project.json in archive: {e}")))?;
    let mut raw = String::new();
    entry
        .read_to_string(&mut raw)
        .map_err(|e| LayoutError::Archive(e.to_string()))?;
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let mut de = serde_json::Deserializer::from_str(trimmed);
    let mut proj: ProjectState =
        serde_path_to_error::deserialize(&mut de).map_err(|err| LayoutError::Json {
            file: "project.json".into(),
            message: format!("{}: {}", err.path(), err.inner()),
        })?;
    proj.schema_version = CURRENT_SCHEMA_VERSION;
    proj.file_path = Some(archive_path.to_string_lossy().to_string());
    Ok(proj)
}
