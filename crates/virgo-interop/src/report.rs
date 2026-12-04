//! Structured import reports, dropped-device warnings, and shared model helpers.

use serde::{Deserialize, Serialize};
use virgo_model::{ProjectState, Track};

/// Non-fatal diagnostic emitted when an imported project contains unsupported devices,
/// external audio references, or adjusted metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportWarning {
    /// Severity level (`"info"`, `"warning"`, or `"error"`).
    pub severity: String,
    /// Source track name (or `"Master"` / `"Mixer"`) where the warning originated, if applicable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_track: Option<String>,
    /// External/native DAW device or plugin name that could not be instantiated natively.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
    /// Human-readable explanation and suggested Virgo Studio replacement.
    pub message: String,
}

impl ImportWarning {
    /// Construct an informational import note.
    #[must_use]
    pub fn info(source_track: Option<String>, message: impl Into<String>) -> Self {
        Self {
            severity: "info".to_string(),
            source_track,
            device_name: None,
            message: message.into(),
        }
    }

    /// Construct a general warning not tied to a specific dropped device.
    #[must_use]
    pub fn warning(source_track: Option<String>, message: impl Into<String>) -> Self {
        Self {
            severity: "warning".to_string(),
            source_track,
            device_name: None,
            message: message.into(),
        }
    }

    /// Construct a structured dropped-device warning with a Virgo Studio replacement hint.
    #[must_use]
    pub fn dropped_device(
        source_track: impl Into<String>,
        device_name: impl Into<String>,
        recommendation: impl Into<String>,
    ) -> Self {
        let track = source_track.into();
        let device = device_name.into();
        let rec = recommendation.into();
        Self {
            severity: "warning".to_string(),
            source_track: Some(track.clone()),
            device_name: Some(device.clone()),
            message: format!(
                "Dropped external device '{device}' on track '{track}'; recommended replacement: {rec}."
            ),
        }
    }
}

/// Result returned by every external DAW importer in `virgo-interop`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportReport {
    /// Normalized source format identifier (`"midi"`, `"dawproject"`, `"als"`, `"flp"`).
    pub source_format: String,
    /// Converted Virgo Studio v2 [`ProjectState`].
    pub project: ProjectState,
    /// Total number of imported tracks.
    pub imported_tracks: usize,
    /// Total number of imported clips across all tracks.
    pub imported_clips: usize,
    /// Total number of imported MIDI notes across all clips.
    pub imported_notes: usize,
    /// Paths of embedded audio files safely extracted to disk (if any).
    pub extracted_audio_files: Vec<String>,
    /// Structured import diagnostics and dropped-device warnings.
    pub warnings: Vec<ImportWarning>,
}

/// Curated palette for imported tracks that lack an explicit hex color.
pub(crate) const TRACK_COLORS: &[&str] = &[
    "#38bdf8", "#a855f7", "#f59e0b", "#10b981", "#ec4899", "#ef4444", "#6366f1", "#14b8a6",
    "#f97316", "#84cc16",
];

#[must_use]
pub(crate) fn palette_color(index: usize) -> String {
    TRACK_COLORS[index % TRACK_COLORS.len()].to_string()
}

/// Infer an appropriate Virgo mixer bus from a track name and track type.
#[must_use]
pub(crate) fn infer_bus(track_name: &str, track_type: &str) -> String {
    if track_type == "drums" {
        return "drums".to_string();
    }
    let lower = track_name.to_ascii_lowercase();
    if lower.contains("drum")
        || lower.contains("kick")
        || lower.contains("snare")
        || lower.contains("hat")
        || lower.contains("perc")
        || lower.contains("clap")
        || lower.contains("kit")
    {
        "drums".to_string()
    } else if lower.contains("bass") || lower.contains("808") || lower.contains("sub") {
        "bass".to_string()
    } else if lower.contains("vocal") || lower.contains("vox") || lower.contains("voice") {
        "vocals".to_string()
    } else {
        "instruments".to_string()
    }
}

/// Return true if a track or device name strongly indicates a percussion/drum track.
#[must_use]
pub(crate) fn looks_like_drum_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "drum", "kit", "perc", "kick", "snare", "hihat", "hi-hat", "clap", "cymbal", "fpc",
        "battery",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

/// Sanitize and finalize a [`ProjectState`] into an [`ImportReport`], guaranteeing valid
/// transport bounds, timeline length, and accurate summary counts.
#[must_use]
pub(crate) fn build_import_report(
    source_format: &str,
    mut project: ProjectState,
    extracted_audio_files: Vec<String>,
    warnings: Vec<ImportWarning>,
) -> ImportReport {
    if project.name.trim().is_empty() {
        project.name = "Imported Session".to_string();
    }

    if !project.transport.bpm.is_finite() {
        project.transport.bpm = 120.0;
    }
    project.transport.bpm = project.transport.bpm.clamp(20.0, 300.0);
    project.transport.time_signature_num = project.transport.time_signature_num.clamp(1, 16);
    if !matches!(project.transport.time_signature_den, 1 | 2 | 4 | 8 | 16) {
        project.transport.time_signature_den = 4;
    }
    if !project.transport.master_volume.is_finite() {
        project.transport.master_volume = 0.85;
    }
    project.transport.master_volume = project.transport.master_volume.clamp(0.0, 2.0);

    let beats_per_bar = (f64::from(project.transport.time_signature_num)
        * (4.0 / f64::from(project.transport.time_signature_den)))
    .max(1.0);

    let mut max_beat = 0.0_f64;
    let mut imported_clips = 0_usize;
    let mut imported_notes = 0_usize;

    for track in &mut project.tracks {
        sanitize_track(track);
        for clip in &track.clips {
            imported_clips += 1;
            imported_notes += clip.notes.len();
            let end = clip.start_beat + clip.duration_beats;
            if end.is_finite() && end > max_beat {
                max_beat = end;
            }
        }
    }

    let bars = ((max_beat / beats_per_bar).ceil() as u32).max(4);
    project.transport.song_length_bars = bars.max(project.transport.song_length_bars.min(bars.max(16)));
    project.transport.loop_start_beat = 0.0;
    project.transport.loop_end_beat = (f64::from(bars) * beats_per_bar).max(beats_per_bar * 4.0);

    let imported_tracks = project.tracks.len();
    ImportReport {
        source_format: source_format.to_string(),
        project,
        imported_tracks,
        imported_clips,
        imported_notes,
        extracted_audio_files,
        warnings,
    }
}

fn sanitize_track(track: &mut Track) {
    if !track.volume.is_finite() {
        track.volume = 0.8;
    }
    track.volume = track.volume.clamp(0.0, 2.0);
    if !track.pan.is_finite() {
        track.pan = 0.0;
    }
    track.pan = track.pan.clamp(-1.0, 1.0);

    for clip in &mut track.clips {
        if !clip.start_beat.is_finite() || clip.start_beat < 0.0 {
            clip.start_beat = 0.0;
        }
        if !clip.duration_beats.is_finite() || clip.duration_beats <= 0.0 {
            clip.duration_beats = 4.0;
        }
        for note in &mut clip.notes {
            note.pitch = note.pitch.clamp(0, 127);
            note.velocity = note.velocity.clamp(1, 127);
            if !note.start_beat.is_finite() || note.start_beat < 0.0 {
                note.start_beat = 0.0;
            }
            if !note.duration_beat.is_finite() || note.duration_beat <= 0.0 {
                note.duration_beat = 0.25;
            }
        }
    }
}

/// Extract a clean fallback project name from a file path stem.
#[must_use]
pub(crate) fn fallback_name_from_path(path: &std::path::Path, default: &str) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| default.to_string(), ToString::to_string)
}
