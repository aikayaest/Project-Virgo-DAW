//! Open Universal `.dawproject` v1.0 ZIP+XML importer via `zip` and `quick-xml`.
//!
//! Designed for lossless round-trip compatibility with `virgo_media::build_dawproject_bytes`
//! as well as third-party DAWproject v1.0 archives (Bitwig Studio, Studio One, Cubase, etc.).

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek};
use std::path::{Component, Path, PathBuf};

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use virgo_media::{compute_waveform_peaks, decode_audio_bytes, decode_audio_file};
use virgo_model::{
    AutomationLane, AutomationPoint, Clip, InstrumentConfig, MidiNote, ProjectState, TempoChange,
    TempoCurve, Track, new_id,
};
use zip::ZipArchive;

use crate::error::InteropError;
use crate::report::{
    ImportReport, ImportWarning, build_import_report, fallback_name_from_path, infer_bus,
    looks_like_drum_name, palette_color,
};

/// Import a `.dawproject` ZIP+XML archive from disk into a Virgo [`ImportReport`].
///
/// When `dest_audio_dir` is `Some(dir)`, embedded `audio/*` files referenced by `<Audio>` clips
/// are safely extracted inside `dir` (with strict path-traversal rejection) and analyzed via
/// `virgo_media::decode_audio_file` + `compute_waveform_peaks`.
pub fn import_dawproject_file(
    path: &Path,
    dest_audio_dir: Option<&Path>,
) -> Result<ImportReport, InteropError> {
    let file = File::open(path)?;
    let fallback = fallback_name_from_path(path, "Imported DAWproject");
    import_dawproject_reader(file, &fallback, dest_audio_dir)
}

/// Import `.dawproject` ZIP+XML bytes from memory into a Virgo [`ImportReport`].
pub fn import_dawproject_bytes(
    bytes: &[u8],
    fallback_name: &str,
    dest_audio_dir: Option<&Path>,
) -> Result<ImportReport, InteropError> {
    if bytes.is_empty() {
        return Err(InteropError::InvalidData(
            "DAWproject archive buffer is empty".to_string(),
        ));
    }
    import_dawproject_reader(Cursor::new(bytes), fallback_name, dest_audio_dir)
}

/// Validate a relative path inside a ZIP archive or `<File path="..."/>` reference, blocking
/// `..`, leading slashes, Windows drive prefixes, and NUL bytes.
pub(crate) fn validate_safe_archive_path(raw: &str) -> Result<PathBuf, InteropError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(InteropError::UnsafePath(raw.to_string()));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err(InteropError::UnsafePath(raw.to_string()));
    }

    let normalized = trimmed.replace('\\', "/");
    let mut safe_rel = PathBuf::new();

    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." || segment.contains(':') {
            return Err(InteropError::UnsafePath(raw.to_string()));
        }
        safe_rel.push(segment);
    }

    if safe_rel.as_os_str().is_empty() {
        return Err(InteropError::UnsafePath(raw.to_string()));
    }

    for comp in safe_rel.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err(InteropError::UnsafePath(raw.to_string()));
        }
    }

    Ok(safe_rel)
}

fn import_dawproject_reader<R: Read + Seek>(
    reader: R,
    fallback_name: &str,
    dest_audio_dir: Option<&Path>,
) -> Result<ImportReport, InteropError> {
    let mut archive = ZipArchive::new(reader)?;

    // Security gate: inspect EVERY entry name in the ZIP archive before reading anything.
    let mut entry_names = HashSet::with_capacity(archive.len());
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        let raw_name = entry.name().to_string();
        if raw_name.ends_with('/') {
            let trimmed = raw_name.trim_end_matches('/');
            if !trimmed.is_empty() {
                let _ = validate_safe_archive_path(trimmed)?;
            }
        } else {
            let _ = validate_safe_archive_path(&raw_name)?;
            entry_names.insert(raw_name.replace('\\', "/"));
        }
    }

    // Optional `metadata.xml`
    let meta = if entry_names.contains("metadata.xml") {
        let xml = read_zip_entry_string(&mut archive, "metadata.xml")?;
        parse_metadata_xml(&xml)?
    } else {
        DawMeta::default()
    };

    // Required `project.xml`
    if !entry_names.contains("project.xml") {
        return Err(InteropError::InvalidData(
            "DAWproject archive is missing required project.xml".to_string(),
        ));
    }
    let project_xml = read_zip_entry_string(&mut archive, "project.xml")?;

    let mut warnings: Vec<ImportWarning> = Vec::new();
    let parsed = parse_project_xml(&project_xml, &mut warnings)?;

    let project_name = meta
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if fallback_name.trim().is_empty() {
                "Imported DAWproject".to_string()
            } else {
                fallback_name.trim().to_string()
            }
        });

    let mut notes_parts = Vec::new();
    if let Some(artist) = meta.artist.filter(|s| !s.trim().is_empty()) {
        notes_parts.push(format!("Artist: {artist}"));
    }
    if let Some(comment) = meta.comment.filter(|s| !s.trim().is_empty()) {
        notes_parts.push(comment);
    }
    if notes_parts.is_empty() {
        notes_parts.push("Imported from .dawproject v1.0 archive.".to_string());
    }

    let mut project = ProjectState {
        name: project_name,
        genre: meta
            .genre
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Imported".to_string()),
        notes: notes_parts.join("\n"),
        ..ProjectState::default()
    };

    project.transport.bpm = parsed.bpm.clamp(20.0, 300.0);
    project.transport.time_signature_num = parsed.time_sig_num.clamp(1, 16);
    project.transport.time_signature_den = match parsed.time_sig_den {
        1 | 2 | 4 | 8 | 16 => parsed.time_sig_den,
        _ => 4,
    };
    project.transport.master_volume = parsed.master_volume.clamp(0.0, 2.0);
    project.transport.tempo_map = parsed.tempo_map;

    let mut extracted_audio_files: Vec<String> = Vec::new();
    let mut extracted_cache: HashMap<String, (PathBuf, Vec<f64>)> = HashMap::new();

    if let Some(dest_dir) = dest_audio_dir {
        fs::create_dir_all(dest_dir)?;
    }

    // Assemble Virgo tracks with unique IDs, clips, extracted audio, and automation lanes.
    let mut used_track_ids: HashSet<String> = HashSet::new();
    let mut tracks: Vec<Track> = Vec::with_capacity(parsed.tracks.len());

    for (idx, p_trk) in parsed.tracks.into_iter().enumerate() {
        let track_id = if !p_trk.id.trim().is_empty() && used_track_ids.insert(p_trk.id.clone()) {
            p_trk.id.clone()
        } else {
            let generated_id = new_id("trk");
            used_track_ids.insert(generated_id.clone());
            generated_id
        };

        let mut clips: Vec<Clip> = Vec::new();
        let mut saw_drum_channel = false;
        let mut saw_audio_clip = false;
        let mut saw_midi_clip = false;

        if let Some(raw_clips) = parsed.track_clips.get(&p_trk.id) {
            for rc in raw_clips {
                if let Some(ref audio_ref) = rc.audio {
                    saw_audio_clip = true;
                    let mut clip = Clip {
                        id: new_id("clip"),
                        name: rc.name.clone(),
                        clip_type: "audio".to_string(),
                        start_beat: rc.start_beat.max(0.0),
                        duration_beats: rc.duration_beats.max(0.25),
                        offset_beats: rc.offset_beats.max(0.0),
                        fade_in_beats: rc.fade_in_beats.max(0.0),
                        fade_out_beats: rc.fade_out_beats.max(0.0),
                        muted: rc.muted,
                        color: rc.color.clone(),
                        use_processed: false,
                        ..Clip::default()
                    };

                    if audio_ref.external {
                        clip.raw_audio_path = Some(audio_ref.path.clone());
                        warnings.push(ImportWarning::info(
                            Some(p_trk.name.clone()),
                            format!(
                                "External audio reference '{}' was not embedded in the .dawproject archive.",
                                audio_ref.path
                            ),
                        ));
                    } else {
                        let safe_rel = validate_safe_archive_path(&audio_ref.path)?;
                        let arc_key = safe_rel.to_string_lossy().replace('\\', "/");

                        if let Some((cached_path, cached_peaks)) = extracted_cache.get(&arc_key) {
                            clip.raw_audio_path = Some(cached_path.to_string_lossy().to_string());
                            clip.waveform_peaks = cached_peaks.clone();
                        } else if entry_names.contains(&arc_key) {
                            let audio_bytes = read_zip_entry_bytes(&mut archive, &arc_key)?;

                            if let Some(dest_dir) = dest_audio_dir {
                                let target = dest_dir.join(&safe_rel);
                                if !target.starts_with(dest_dir) {
                                    return Err(InteropError::UnsafePath(audio_ref.path.clone()));
                                }
                                if let Some(parent) = target.parent() {
                                    fs::create_dir_all(parent)?;
                                }
                                fs::write(&target, &audio_bytes)?;

                                let target_str = target.to_string_lossy().to_string();
                                extracted_audio_files.push(target_str.clone());

                                let peaks = match decode_audio_file(&target) {
                                    Ok(decoded) => compute_waveform_peaks(
                                        &decoded.left,
                                        &decoded.right,
                                        240,
                                    )
                                    .into_iter()
                                    .map(f64::from)
                                    .collect(),
                                    Err(err) => {
                                        warnings.push(ImportWarning::warning(
                                            Some(p_trk.name.clone()),
                                            format!(
                                                "Extracted '{}' but failed decoding waveform peaks: {err}",
                                                arc_key
                                            ),
                                        ));
                                        Vec::new()
                                    }
                                };

                                clip.raw_audio_path = Some(target_str);
                                clip.waveform_peaks = peaks.clone();
                                extracted_cache.insert(arc_key, (target, peaks));
                            } else {
                                let ext = safe_rel
                                    .extension()
                                    .and_then(|e| e.to_str())
                                    .map(str::to_ascii_lowercase);
                                let peaks = match decode_audio_bytes(&audio_bytes, ext.as_deref()) {
                                    Ok(decoded) => compute_waveform_peaks(
                                        &decoded.left,
                                        &decoded.right,
                                        240,
                                    )
                                    .into_iter()
                                    .map(f64::from)
                                    .collect(),
                                    Err(_) => Vec::new(),
                                };
                                clip.raw_audio_path = Some(arc_key);
                                clip.waveform_peaks = peaks;
                            }
                        } else {
                            clip.raw_audio_path = Some(arc_key.clone());
                            warnings.push(ImportWarning::warning(
                                Some(p_trk.name.clone()),
                                format!(
                                    "Embedded audio entry '{arc_key}' referenced by clip '{}' was missing from the ZIP archive.",
                                    rc.name
                                ),
                            ));
                        }
                    }

                    clips.push(clip);
                }

                if !rc.notes.is_empty() || rc.audio.is_none() {
                    saw_midi_clip = true;
                    if rc.has_drum_channel {
                        saw_drum_channel = true;
                    }
                    clips.push(Clip {
                        id: new_id("clip"),
                        name: rc.name.clone(),
                        clip_type: "midi".to_string(),
                        start_beat: rc.start_beat.max(0.0),
                        duration_beats: rc.duration_beats.max(0.25),
                        offset_beats: rc.offset_beats.max(0.0),
                        fade_in_beats: rc.fade_in_beats.max(0.0),
                        fade_out_beats: rc.fade_out_beats.max(0.0),
                        muted: rc.muted,
                        color: rc.color.clone(),
                        notes: rc.notes.clone(),
                        ..Clip::default()
                    });
                }
            }
        }

        let content_lower = p_trk.content_type.to_ascii_lowercase();
        let is_audio_only =
            (content_lower.contains("audio") && !content_lower.contains("notes") && !saw_midi_clip)
                || (saw_audio_clip && !saw_midi_clip);
        let is_drums = !is_audio_only && (saw_drum_channel || looks_like_drum_name(&p_trk.name));

        let track_type = if is_audio_only {
            "audio"
        } else if is_drums {
            "drums"
        } else {
            "midi"
        };
        let bus = infer_bus(&p_trk.name, track_type);

        let instrument = if is_audio_only {
            InstrumentConfig {
                engine: "audio".to_string(),
                preset_name: "Audio Track".to_string(),
                ..InstrumentConfig::default()
            }
        } else if is_drums {
            InstrumentConfig {
                engine: "drums".to_string(),
                preset_name: "synthpop_80s".to_string(),
                drum_kit: "synthpop_80s".to_string(),
                ..InstrumentConfig::default()
            }
        } else {
            InstrumentConfig::default()
        };

        let automation = parsed
            .track_automation
            .get(&p_trk.id)
            .cloned()
            .unwrap_or_default();

        let color = p_trk
            .color
            .filter(|c| c.starts_with('#') && (c.len() == 7 || c.len() == 4))
            .unwrap_or_else(|| palette_color(idx));

        tracks.push(Track {
            id: track_id,
            name: p_trk.name,
            track_type: track_type.to_string(),
            bus,
            color,
            volume: p_trk.volume.clamp(0.0, 2.0),
            pan: p_trk.pan.clamp(-1.0, 1.0),
            mute: p_trk.mute,
            solo: p_trk.solo,
            instrument,
            clips,
            automation,
            ..Track::default()
        });
    }

    project.tracks = tracks;

    Ok(build_import_report(
        "dawproject",
        project,
        extracted_audio_files,
        warnings,
    ))
}

fn read_zip_entry_bytes<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Vec<u8>, InteropError> {
    let mut entry = archive.by_name(name)?;
    let mut buf = Vec::new();
    entry.read_to_end(&mut buf)?;
    Ok(buf)
}

fn read_zip_entry_string<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<String, InteropError> {
    let bytes = read_zip_entry_bytes(archive, name)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Default)]
struct DawMeta {
    title: Option<String>,
    artist: Option<String>,
    genre: Option<String>,
    comment: Option<String>,
}

fn parse_metadata_xml(xml: &str) -> Result<DawMeta, InteropError> {
    let mut reader = Reader::from_str(xml);
    let mut meta = DawMeta::default();
    let mut current_tag: Option<String> = None;
    let mut current_buf = String::new();

    loop {
        match reader
            .read_event()
            .map_err(|e| InteropError::Xml(format!("metadata.xml parse error: {e}")))?
        {
            Event::Start(e) => {
                current_tag = Some(local_tag_name(&e));
                current_buf.clear();
            }
            Event::Text(t) => {
                if current_tag.is_some() {
                    current_buf.push_str(&t.xml10_content());
                }
            }
            Event::CData(c) => {
                if current_tag.is_some() {
                    current_buf.push_str(&c.xml10_content());
                }
            }
            Event::GeneralRef(r) => {
                if current_tag.is_some() {
                    if let Ok(Some(ch)) = r.resolve_char_ref() {
                        current_buf.push(ch);
                    } else {
                        match r.as_ref() {
                            "amp" => current_buf.push('&'),
                            "lt" => current_buf.push('<'),
                            "gt" => current_buf.push('>'),
                            "quot" => current_buf.push('"'),
                            "apos" => current_buf.push('\''),
                            other => {
                                current_buf.push('&');
                                current_buf.push_str(other);
                                current_buf.push(';');
                            }
                        }
                    }
                }
            }
            Event::End(_) => {
                if let Some(tag) = current_tag.take() {
                    let text = current_buf.trim().to_string();
                    if !text.is_empty() {
                        match tag.as_str() {
                            "Title" => meta.title = Some(text),
                            "Artist" => meta.artist = Some(text),
                            "Genre" => meta.genre = Some(text),
                            "Comment" => meta.comment = Some(text),
                            _ => {}
                        }
                    }
                }
                current_buf.clear();
            }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok(meta)
}

#[derive(Debug, Clone)]
struct ParsedTrack {
    id: String,
    name: String,
    color: Option<String>,
    content_type: String,
    volume: f64,
    pan: f64,
    mute: bool,
    solo: bool,
    is_master: bool,
}

#[derive(Debug, Clone)]
struct ParsedAudioRef {
    path: String,
    external: bool,
}

#[derive(Debug, Clone)]
struct ParsedClip {
    name: String,
    start_beat: f64,
    duration_beats: f64,
    offset_beats: f64,
    fade_in_beats: f64,
    fade_out_beats: f64,
    muted: bool,
    color: Option<String>,
    notes: Vec<MidiNote>,
    has_drum_channel: bool,
    audio: Option<ParsedAudioRef>,
}

#[derive(Debug, Clone)]
struct LaneContext {
    track_id: Option<String>,
    time_unit: String,
}

#[derive(Debug, Clone)]
struct PointsBuilder {
    track_id: Option<String>,
    time_unit: String,
    unit: String,
    target_param: Option<String>,
    points: Vec<(f64, f64, bool)>, // (beat, value, is_ramp)
}

struct ParsedProject {
    bpm: f64,
    time_sig_num: u32,
    time_sig_den: u32,
    master_volume: f64,
    tempo_map: Vec<TempoChange>,
    tracks: Vec<ParsedTrack>,
    track_clips: HashMap<String, Vec<ParsedClip>>,
    track_automation: HashMap<String, Vec<AutomationLane>>,
}

fn parse_project_xml(
    xml: &str,
    warnings: &mut Vec<ImportWarning>,
) -> Result<ParsedProject, InteropError> {
    let mut reader = Reader::from_str(xml);

    let mut bpm = 120.0_f64;
    let mut tempo_param_id: Option<String> = None;
    let mut time_sig_num = 4_u32;
    let mut time_sig_den = 4_u32;
    let mut master_volume = 0.85_f64;
    let mut tempo_map: Vec<TempoChange> = Vec::new();

    let mut tracks: Vec<ParsedTrack> = Vec::new();
    let mut track_stack: Vec<ParsedTrack> = Vec::new();
    let mut param_map: HashMap<String, (String, String)> = HashMap::new(); // param_id -> (track_id, target)

    let mut in_transport = false;
    let mut in_structure = false;
    let mut in_arrangement = false;
    let mut devices_depth: usize = 0;

    let mut lane_stack: Vec<LaneContext> = Vec::new();
    let mut current_clip: Option<ParsedClip> = None;
    let mut in_audio = false;
    let mut current_points: Option<PointsBuilder> = None;

    let mut track_clips: HashMap<String, Vec<ParsedClip>> = HashMap::new();
    let mut track_automation: HashMap<String, Vec<AutomationLane>> = HashMap::new();

    loop {
        let ev = reader
            .read_event()
            .map_err(|e| InteropError::Xml(format!("project.xml parse error: {e}")))?;

        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let is_empty = matches!(ev, Event::Empty(_));
                let tag = local_tag_name(e);
                let attrs = collect_attrs(e)?;

                // Check for unknown third-party Plugin/Device tags inside <Devices> or directly on tracks.
                if devices_depth > 0 || is_plugin_or_device_tag(&tag) {
                    if devices_depth > 0 && !is_empty {
                        devices_depth += 1;
                    }
                    if is_plugin_or_device_tag(&tag) || (devices_depth == 1 && is_empty) || (devices_depth == 2 && !is_empty) {
                        let track_name = track_stack
                            .last()
                            .map_or_else(|| "Master".to_string(), |t| t.name.clone());
                        let device_name = attrs
                            .get("deviceName")
                            .or_else(|| attrs.get("name"))
                            .or_else(|| attrs.get("deviceID"))
                            .cloned()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or_else(|| tag.clone());
                        warnings.push(ImportWarning::dropped_device(
                            track_name,
                            device_name,
                            dawproject_device_recommendation(&tag),
                        ));
                    }
                    continue;
                }

                match tag.as_str() {
                    "Transport" => {
                        if !is_empty {
                            in_transport = true;
                        }
                    }
                    "Structure" => {
                        if !is_empty {
                            in_structure = true;
                        }
                    }
                    "Arrangement" => {
                        if !is_empty {
                            in_arrangement = true;
                        }
                    }
                    "Devices" => {
                        if !is_empty {
                            devices_depth = 1;
                        }
                    }
                    "Tempo" if in_transport => {
                        if let Some(val) = attrs.get("value").and_then(|v| v.parse::<f64>().ok())
                            && val.is_finite()
                        {
                            bpm = val.clamp(20.0, 300.0);
                        }
                        if let Some(id) = attrs.get("id") {
                            tempo_param_id = Some(id.clone());
                        }
                    }
                    "TimeSignature" if in_transport => {
                        if let Some(n) = attrs.get("numerator").and_then(|v| v.parse::<u32>().ok()) {
                            time_sig_num = n.clamp(1, 16);
                        }
                        if let Some(d) = attrs.get("denominator").and_then(|v| v.parse::<u32>().ok()) {
                            time_sig_den = d;
                        }
                    }
                    "Track" if in_structure => {
                        let id = attrs
                            .get("id")
                            .cloned()
                            .unwrap_or_else(|| new_id("trk"));
                        let name = attrs
                            .get("name")
                            .cloned()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or_else(|| format!("Track {}", tracks.len() + track_stack.len() + 1));
                        let color = attrs.get("color").cloned();
                        let content_type = attrs
                            .get("contentType")
                            .cloned()
                            .unwrap_or_else(|| "notes".to_string());
                        let parsed_track = ParsedTrack {
                            id,
                            name,
                            color,
                            content_type,
                            volume: 0.8,
                            pan: 0.0,
                            mute: false,
                            solo: false,
                            is_master: false,
                        };
                        if is_empty {
                            tracks.push(parsed_track);
                        } else {
                            track_stack.push(parsed_track);
                        }
                    }
                    "Channel" if in_structure => {
                        if let Some(trk) = track_stack.last_mut() {
                            if attrs.get("role").is_some_and(|r| r.eq_ignore_ascii_case("master")) {
                                trk.is_master = true;
                            }
                            if let Some(solo) = attrs.get("solo") {
                                trk.solo = solo.eq_ignore_ascii_case("true");
                            }
                        }
                    }
                    "Volume" if in_structure => {
                        if let Some(trk) = track_stack.last_mut() {
                            let unit = attrs
                                .get("unit")
                                .map(String::as_str)
                                .unwrap_or("linear");
                            if let Some(raw) = attrs.get("value").and_then(|v| v.parse::<f64>().ok())
                                && raw.is_finite()
                            {
                                let lin = if unit.eq_ignore_ascii_case("decibel")
                                    || unit.eq_ignore_ascii_case("db")
                                {
                                    10.0_f64.powf(raw / 20.0)
                                } else {
                                    raw
                                };
                                trk.volume = lin.clamp(0.0, 2.0);
                            }
                            if let Some(pid) = attrs.get("id")
                                && !trk.is_master
                            {
                                param_map
                                    .insert(pid.clone(), (trk.id.clone(), "volume".to_string()));
                            }
                        }
                    }
                    "Pan" if in_structure => {
                        if let Some(trk) = track_stack.last_mut() {
                            let unit = attrs
                                .get("unit")
                                .map(String::as_str)
                                .unwrap_or("normalized");
                            if let Some(raw) = attrs.get("value").and_then(|v| v.parse::<f64>().ok())
                                && raw.is_finite()
                            {
                                let pan = if unit.eq_ignore_ascii_case("normalized") {
                                    raw * 2.0 - 1.0
                                } else {
                                    raw
                                };
                                trk.pan = pan.clamp(-1.0, 1.0);
                            }
                            if let Some(pid) = attrs.get("id")
                                && !trk.is_master
                            {
                                param_map.insert(pid.clone(), (trk.id.clone(), "pan".to_string()));
                            }
                        }
                    }
                    "Mute" if in_structure => {
                        if let Some(trk) = track_stack.last_mut()
                            && let Some(val) = attrs.get("value")
                        {
                            trk.mute = val.eq_ignore_ascii_case("true");
                        }
                    }
                    "Lanes" if in_arrangement => {
                        let parent_track = lane_stack.last().and_then(|l| l.track_id.clone());
                        let parent_unit = lane_stack
                            .last()
                            .map_or_else(|| "beats".to_string(), |l| l.time_unit.clone());
                        let ctx = LaneContext {
                            track_id: attrs.get("track").cloned().or(parent_track),
                            time_unit: attrs.get("timeUnit").cloned().unwrap_or(parent_unit),
                        };
                        if !is_empty {
                            lane_stack.push(ctx);
                        }
                    }
                    "Clip" if in_arrangement => {
                        let time_unit = lane_stack
                            .last()
                            .map_or("beats", |l| l.time_unit.as_str());
                        let start = attrs
                            .get("time")
                            .and_then(|v| v.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        let dur = attrs
                            .get("duration")
                            .and_then(|v| v.parse::<f64>().ok())
                            .unwrap_or(4.0);
                        let play_start = attrs
                            .get("playStart")
                            .and_then(|v| v.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        let fade_in = attrs
                            .get("fadeInTime")
                            .and_then(|v| v.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        let fade_out = attrs
                            .get("fadeOutTime")
                            .and_then(|v| v.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        let muted = attrs
                            .get("enable")
                            .is_some_and(|v| v.eq_ignore_ascii_case("false"));
                        let clip = ParsedClip {
                            name: attrs
                                .get("name")
                                .cloned()
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or_else(|| "Clip".to_string()),
                            start_beat: to_beats(start, time_unit, bpm),
                            duration_beats: to_beats(dur, time_unit, bpm).max(0.25),
                            offset_beats: to_beats(play_start, time_unit, bpm).max(0.0),
                            fade_in_beats: to_beats(fade_in, time_unit, bpm).max(0.0),
                            fade_out_beats: to_beats(fade_out, time_unit, bpm).max(0.0),
                            muted,
                            color: attrs.get("color").cloned(),
                            notes: Vec::new(),
                            has_drum_channel: false,
                            audio: None,
                        };
                        if is_empty {
                            if let Some(tid) = lane_stack.last().and_then(|l| l.track_id.clone()) {
                                track_clips.entry(tid).or_default().push(clip);
                            }
                        } else {
                            current_clip = Some(clip);
                        }
                    }
                    "Note" if current_clip.is_some() => {
                        let time_unit = lane_stack
                            .last()
                            .map_or("beats", |l| l.time_unit.as_str());
                        if let Some(clip) = current_clip.as_mut() {
                            let start = attrs
                                .get("time")
                                .and_then(|v| v.parse::<f64>().ok())
                                .unwrap_or(0.0);
                            let dur = attrs
                                .get("duration")
                                .and_then(|v| v.parse::<f64>().ok())
                                .unwrap_or(0.5);
                            let key = attrs
                                .get("key")
                                .and_then(|v| v.parse::<i32>().ok())
                                .unwrap_or(60)
                                .clamp(0, 127);
                            let raw_vel = attrs
                                .get("vel")
                                .and_then(|v| v.parse::<f64>().ok())
                                .unwrap_or(0.8);
                            let velocity = if raw_vel <= 1.0 {
                                (raw_vel * 127.0).round().clamp(1.0, 127.0) as i32
                            } else {
                                raw_vel.round().clamp(1.0, 127.0) as i32
                            };
                            if attrs
                                .get("channel")
                                .and_then(|v| v.parse::<u8>().ok())
                                == Some(9)
                            {
                                clip.has_drum_channel = true;
                            }
                            clip.notes.push(MidiNote {
                                id: new_id("note"),
                                pitch: key,
                                start_beat: to_beats(start, time_unit, bpm).max(0.0),
                                duration_beat: to_beats(dur, time_unit, bpm).max(1.0 / 32.0),
                                velocity,
                                lyric: None,
                            });
                        }
                    }
                    "Audio" if current_clip.is_some() => {
                        if !is_empty {
                            in_audio = true;
                        }
                    }
                    "File" if in_audio && current_clip.is_some() => {
                        if let Some(clip) = current_clip.as_mut()
                            && let Some(path) = attrs.get("path")
                        {
                            let external = attrs
                                .get("external")
                                .is_some_and(|v| v.eq_ignore_ascii_case("true"));
                            clip.audio = Some(ParsedAudioRef {
                                path: path.clone(),
                                external,
                            });
                        }
                    }
                    "Points" if in_arrangement => {
                        let lane = lane_stack.last();
                        let builder = PointsBuilder {
                            track_id: lane.and_then(|l| l.track_id.clone()),
                            time_unit: lane
                                .map_or_else(|| "beats".to_string(), |l| l.time_unit.clone()),
                            unit: attrs
                                .get("unit")
                                .cloned()
                                .unwrap_or_else(|| "normalized".to_string()),
                            target_param: None,
                            points: Vec::new(),
                        };
                        if !is_empty {
                            current_points = Some(builder);
                        }
                    }
                    "Target" if current_points.is_some() => {
                        if let Some(pb) = current_points.as_mut()
                            && let Some(param) = attrs.get("parameter")
                        {
                            pb.target_param = Some(param.clone());
                        }
                    }
                    "RealPoint" if current_points.is_some() => {
                        if let Some(pb) = current_points.as_mut()
                            && let Some(t) = attrs.get("time").and_then(|v| v.parse::<f64>().ok())
                            && let Some(val) =
                                attrs.get("value").and_then(|v| v.parse::<f64>().ok())
                            && t.is_finite()
                            && val.is_finite()
                        {
                            let beat = to_beats(t, &pb.time_unit, bpm).max(0.0);
                            let is_ramp = attrs
                                .get("interpolation")
                                .is_some_and(|i| i.eq_ignore_ascii_case("linear"));
                            pb.points.push((beat, val, is_ramp));
                        }
                    }
                    _ => {}
                }
            }
            Event::End(ref e) => {
                let tag = local_end_name(e);

                if devices_depth > 0 {
                    devices_depth -= 1;
                    continue;
                }

                match tag.as_str() {
                    "Transport" => in_transport = false,
                    "Structure" => in_structure = false,
                    "Arrangement" => in_arrangement = false,
                    "Track" if in_structure => {
                        if let Some(trk) = track_stack.pop() {
                            if trk.is_master {
                                master_volume = trk.volume;
                            } else if !trk.content_type.eq_ignore_ascii_case("tracks") {
                                tracks.push(trk);
                            }
                        }
                    }
                    "Lanes" if in_arrangement => {
                        let _ = lane_stack.pop();
                    }
                    "Audio" => in_audio = false,
                    "Clip" if in_arrangement => {
                        in_audio = false;
                        if let Some(mut clip) = current_clip.take() {
                            clip.notes.sort_by(|a, b| {
                                a.start_beat
                                    .total_cmp(&b.start_beat)
                                    .then_with(|| a.pitch.cmp(&b.pitch))
                            });
                            if let Some(tid) = lane_stack.last().and_then(|l| l.track_id.clone()) {
                                track_clips.entry(tid).or_default().push(clip);
                            }
                        }
                    }
                    "Points" if in_arrangement => {
                        if let Some(pb) = current_points.take() {
                            commit_points_builder(
                                pb,
                                tempo_param_id.as_deref(),
                                &param_map,
                                &mut tempo_map,
                                &mut track_automation,
                            );
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok(ParsedProject {
        bpm,
        time_sig_num,
        time_sig_den,
        master_volume,
        tempo_map,
        tracks,
        track_clips,
        track_automation,
    })
}

fn commit_points_builder(
    pb: PointsBuilder,
    tempo_param_id: Option<&str>,
    param_map: &HashMap<String, (String, String)>,
    tempo_map: &mut Vec<TempoChange>,
    track_automation: &mut HashMap<String, Vec<AutomationLane>>,
) {
    if pb.points.is_empty() {
        return;
    }

    let param_id = pb.target_param.as_deref().unwrap_or("");
    if pb.unit.eq_ignore_ascii_case("bpm")
        || tempo_param_id.is_some_and(|tid| !tid.is_empty() && tid == param_id)
    {
        for (beat, val, is_ramp) in pb.points {
            tempo_map.push(TempoChange {
                beat,
                bpm: val.clamp(20.0, 300.0),
                curve: if is_ramp {
                    TempoCurve::Ramp
                } else {
                    TempoCurve::Step
                },
            });
        }
        tempo_map.sort_by(|a, b| a.beat.total_cmp(&b.beat));
        return;
    }

    let (track_id, target) = if let Some((tid, tgt)) = param_map.get(param_id) {
        (tid.clone(), tgt.clone())
    } else if let Some(tid) = pb.track_id {
        let inferred = if param_id.starts_with("vol_") {
            "volume".to_string()
        } else if param_id.starts_with("pan_") {
            "pan".to_string()
        } else if !param_id.is_empty() {
            param_id.to_string()
        } else {
            "volume".to_string()
        };
        (tid, inferred)
    } else {
        return;
    };

    let is_linear_vol = target == "volume" && pb.unit.eq_ignore_ascii_case("linear");
    let mut points: Vec<AutomationPoint> = pb
        .points
        .into_iter()
        .map(|(beat, val, _)| {
            // Exact inverse of `virgo_media::daw_export::build_dawproject_project_xml` (`pt.value * 1.5`).
            let norm = if is_linear_vol {
                (val / 1.5).clamp(0.0, 1.0)
            } else {
                val.clamp(0.0, 1.0)
            };
            AutomationPoint { beat, value: norm, curve: 0.0 }
        })
        .collect();
    points.sort_by(|a, b| a.beat.total_cmp(&b.beat));

    track_automation
        .entry(track_id)
        .or_default()
        .push(AutomationLane {
            id: new_id("auto"),
            target,
            enabled: true,
            points,
        });
}

fn to_beats(value: f64, time_unit: &str, bpm: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    if time_unit.eq_ignore_ascii_case("seconds") {
        value * bpm / 60.0
    } else {
        value
    }
}

fn is_plugin_or_device_tag(tag: &str) -> bool {
    matches!(
        tag,
        "Plugin"
            | "Device"
            | "ClapPlugin"
            | "Vst3Plugin"
            | "Vst2Plugin"
            | "AuPlugin"
            | "BuiltInDevice"
            | "Equalizer"
            | "Compressor"
            | "NoiseGate"
            | "Limiter"
    )
}

fn dawproject_device_recommendation(tag: &str) -> &'static str {
    match tag {
        "ClapPlugin" | "Vst3Plugin" | "Vst2Plugin" | "AuPlugin" | "Plugin" => {
            "Reload in a Virgo CLAP/VST3 plugin slot"
        }
        "Equalizer" => "Virgo Built-in EQ FX",
        "Compressor" | "NoiseGate" => "Virgo Built-in Compressor FX",
        "Limiter" => "Virgo Built-in Limiter FX",
        _ => "Virgo Built-in FX or compatible CLAP/VST3 plugin",
    }
}

fn local_tag_name(e: &BytesStart<'_>) -> String {
    e.local_name().as_ref().to_string()
}

fn local_end_name(e: &quick_xml::events::BytesEnd<'_>) -> String {
    e.local_name().as_ref().to_string()
}

fn collect_attrs(e: &BytesStart<'_>) -> Result<HashMap<String, String>, InteropError> {
    let mut map = HashMap::new();
    for attr_res in e.attributes() {
        let attr =
            attr_res.map_err(|err| InteropError::Xml(format!("XML attribute error: {err}")))?;
        let key = attr.key.local_name().as_ref().to_string();
        let val = attr
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|err| InteropError::Xml(format!("XML attribute decode error: {err}")))?
            .into_owned();
        map.insert(key, val);
    }
    Ok(map)
}
