//! Workspace-level custom code visualizer library (`<workspace_root>/visualizers/<id>.json`).
//!
//! Custom visualizers authored by users or MCP AI agents are stored OUTSIDE `.virgo`
//! project folders (preserving the zero-executable-scripts-in-projects invariant) and
//! executed strictly inside a sandboxed `<iframe sandbox="allow-scripts">` canvas runner
//! with zero access to Tauri IPC, parent DOM, cookies, or localStorage.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use virgo_model::{new_id, utc_now};
use virgo_project::write_atomic;

pub const MAX_CUSTOM_VISUALIZER_CODE_BYTES: usize = 64 * 1024; // 64 KiB

pub const BUILTIN_VISUALIZER_SCENES: &[(&str, &str, &str)] = &[
    (
        "neon_rain",
        "Neon Rain Constellation",
        "Slanted neon rain, reactive Virgo star constellation lit by MIDI notes, horizon glow, and beat meteors.",
    ),
    (
        "vinyl_stage",
        "Cover Art Vinyl Stage",
        "Spinning cover art disc, reactive harmonic halo, and synced Vocal Studio lyrics.",
    ),
    (
        "winter_cabin",
        "Winter Forest & Cabin",
        "Moody December twilight pine forest, warm glowing cabin windows, curling chimney smoke, aurora mist, and 3-layer snowfall.",
    ),
    (
        "prism_ribbons",
        "Harmonic Prism Ribbons",
        "Layered per-track aurora ribbons and note-triggered prism bursts.",
    ),
    (
        "kinetic_lyrics",
        "Kinetic Lyric Stage",
        "Editorial music-video typography, section-marker transitions, and beat-synced vocal captions.",
    ),
];

pub const VISUALIZER_CODE_API_DOC: &str = r#"Write a JavaScript function body for `render(ctx, frame)` using standard HTML5 Canvas2D `ctx`.
Available `frame` properties:
- `frame.width`, `frame.height`: canvas pixel dimensions
- `frame.time`: seconds since song start
- `frame.beat`: current musical beat (float)
- `frame.bpm`: active tempo at current beat
- `frame.bar`: 1-based bar number
- `frame.beatPhase`: 0..1 phase within current beat
- `frame.progress`: 0..1 song progress
- `frame.energy`, `frame.bass`, `frame.mid`, `frame.high`, `frame.kickPulse`: 0..1 reactive audio levels
- `frame.activeNotes`: Array<{ pitch, normPitch, velocity, trackName, trackColor, lyric, age }>
- `frame.activeLyric`: { line: string, word: string } | null
- `frame.activeSection`: { name: string, color: string } | null
- `frame.tracks`: Array<{ id, name, color, level }>
- `frame.palette`: { bgTop, bgBottom, primary, secondary, accent, glow, text }
- `frame.bloom`: 0..1.5 bloom multiplier
- `frame.reactivity`: 0.2..2.0 reactivity multiplier
- `frame.params`: custom key-value object from project.visualizer.params
- `frame.state`: persistent plain object preserved across frames (store particles/trails here)
Return nothing; draw directly onto `ctx` (do not assume network or DOM access)."#;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomVisualizerTemplate {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_author")]
    pub author: String,
    #[serde(default = "default_palette")]
    pub default_palette: String,
    #[serde(default)]
    pub default_params: Map<String, Value>,
    pub code: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomVisualizerSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub author: String,
    pub default_palette: String,
    pub default_params: Map<String, Value>,
    pub code_bytes: usize,
    pub created_at: String,
    pub updated_at: String,
}

fn default_author() -> String {
    "user".to_string()
}

fn default_palette() -> String {
    "neon_rain".to_string()
}

pub fn visualizers_dir(workspace_root: &Path) -> PathBuf {
    workspace_root.join("visualizers")
}

pub fn sanitize_visualizer_id(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else if c.is_whitespace() {
                '-'
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '-' || c == '_');
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    Some(trimmed.to_string())
}

fn visualizer_file_path(workspace_root: &Path, id: &str) -> Result<PathBuf, String> {
    let clean = sanitize_visualizer_id(id)
        .ok_or_else(|| format!("Invalid custom visualizer id '{id}'"))?;
    Ok(visualizers_dir(workspace_root).join(format!("{clean}.json")))
}

pub fn list_custom_visualizers(workspace_root: &Path) -> Vec<CustomVisualizerSummary> {
    let dir = visualizers_dir(workspace_root);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(tpl) = serde_json::from_str::<CustomVisualizerTemplate>(&raw) else {
            continue;
        };
        out.push(CustomVisualizerSummary {
            id: tpl.id,
            name: tpl.name,
            description: tpl.description,
            author: tpl.author,
            default_palette: tpl.default_palette,
            default_params: tpl.default_params,
            code_bytes: tpl.code.len(),
            created_at: tpl.created_at,
            updated_at: tpl.updated_at,
        });
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.name.cmp(&b.name)));
    out
}

pub fn get_custom_visualizer(
    workspace_root: &Path,
    id: &str,
) -> Result<CustomVisualizerTemplate, String> {
    let bare = id.strip_prefix("custom:").unwrap_or(id);
    let path = visualizer_file_path(workspace_root, bare)?;
    let raw = fs::read_to_string(&path)
        .map_err(|_| format!("Custom visualizer '{bare}' not found"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Corrupt custom visualizer '{bare}': {e}"))
}

#[allow(clippy::too_many_arguments)]
pub fn save_custom_visualizer(
    workspace_root: &Path,
    id: Option<&str>,
    name: &str,
    description: &str,
    author: &str,
    default_palette: Option<&str>,
    default_params: Option<Map<String, Value>>,
    code: &str,
) -> Result<CustomVisualizerTemplate, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Custom visualizer name cannot be empty".to_string());
    }
    if code.trim().is_empty() {
        return Err("Custom visualizer code cannot be empty".to_string());
    }
    if code.len() > MAX_CUSTOM_VISUALIZER_CODE_BYTES {
        return Err(format!(
            "Custom visualizer code exceeds {} KiB limit ({} bytes)",
            MAX_CUSTOM_VISUALIZER_CODE_BYTES / 1024,
            code.len()
        ));
    }

    let resolved_id = match id.map(|s| s.strip_prefix("custom:").unwrap_or(s)) {
        Some(raw) if !raw.trim().is_empty() => sanitize_visualizer_id(raw)
            .ok_or_else(|| format!("Invalid custom visualizer id '{raw}'"))?,
        _ => sanitize_visualizer_id(trimmed_name).unwrap_or_else(|| new_id("vis")),
    };

    let dir = visualizers_dir(workspace_root);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create visualizers dir: {e}"))?;
    let path = dir.join(format!("{resolved_id}.json"));

    let existing = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<CustomVisualizerTemplate>(&raw).ok());
    let now = utc_now();

    let tpl = CustomVisualizerTemplate {
        id: resolved_id,
        name: trimmed_name.to_string(),
        description: description.trim().to_string(),
        author: if author.trim().is_empty() {
            "user".to_string()
        } else {
            author.trim().to_string()
        },
        default_palette: default_palette
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("neon_rain")
            .to_string(),
        default_params: default_params.unwrap_or_default(),
        code: code.to_string(),
        created_at: existing.map(|e| e.created_at).unwrap_or_else(|| now.clone()),
        updated_at: now,
    };

    let bytes = serde_json::to_vec_pretty(&tpl).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(tpl)
}

pub fn delete_custom_visualizer(workspace_root: &Path, id: &str) -> Result<bool, String> {
    let bare = id.strip_prefix("custom:").unwrap_or(id);
    let path = visualizer_file_path(workspace_root, bare)?;
    if !path.is_file() {
        return Ok(false);
    }
    fs::remove_file(&path).map_err(|e| format!("Failed to delete custom visualizer '{bare}': {e}"))?;
    Ok(true)
}
