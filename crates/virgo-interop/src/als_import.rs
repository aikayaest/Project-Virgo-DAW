//! Clean-room Ableton Live (`.als`) project importer.
//!
//! Transparently decompresses gzipped `.als` XML archives via `flate2` (while also accepting
//! uncompressed `.als` XML), extracts master tempo + tempo automation, MIDI & Audio tracks,
//! mixer volume/pan/mute, MIDI clips & notes, audio clip references, and emits structured
//! dropped-device [`ImportWarning`]s for Ableton-native and third-party devices.

use std::fs;
use std::io::Read;
use std::path::Path;

use flate2::read::GzDecoder;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use virgo_model::{
    Clip, InstrumentConfig, MidiNote, ProjectState, TempoChange, TempoCurve, Track, new_id,
};

use crate::error::InteropError;
use crate::report::{
    ImportReport, ImportWarning, build_import_report, fallback_name_from_path, infer_bus,
    looks_like_drum_name, palette_color,
};

/// Import an Ableton Live `.als` project file (gzipped or plain XML) from disk.
pub fn import_als_file(path: &Path) -> Result<ImportReport, InteropError> {
    let bytes = fs::read(path)?;
    let fallback = fallback_name_from_path(path, "Ableton Live Set");
    import_als_bytes(&bytes, &fallback)
}

/// Import Ableton Live `.als` bytes (gzipped or uncompressed XML) into a Virgo [`ImportReport`].
pub fn import_als_bytes(bytes: &[u8], fallback_name: &str) -> Result<ImportReport, InteropError> {
    if bytes.is_empty() {
        return Err(InteropError::Als("ALS byte buffer is empty".to_string()));
    }

    let xml_string = decompress_if_gzip(bytes)?;
    let xml = xml_string.trim_start_matches('\u{feff}');

    if !xml.contains("<LiveSet") && !xml.contains("<Ableton") {
        return Err(InteropError::Als(
            "Input XML does not appear to be an Ableton LiveSet (.als) document".to_string(),
        ));
    }

    let mut warnings: Vec<ImportWarning> = Vec::new();
    let parsed = parse_als_xml(xml, &mut warnings)?;

    let project_name = if fallback_name.trim().is_empty() {
        "Ableton Live Set".to_string()
    } else {
        fallback_name.trim().to_string()
    };

    let mut project = ProjectState {
        name: project_name,
        genre: "Imported".to_string(),
        notes: "Imported from Ableton Live Set (.als).".to_string(),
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

    let mut tracks: Vec<Track> = Vec::with_capacity(parsed.tracks.len());
    for (idx, trk) in parsed.tracks.into_iter().enumerate() {
        let is_drums = !trk.is_audio
            && (trk.has_drum_device || looks_like_drum_name(&trk.name));
        let track_type = if trk.is_audio {
            "audio"
        } else if is_drums {
            "drums"
        } else {
            "midi"
        };
        let bus = infer_bus(&trk.name, track_type);

        let instrument = if trk.is_audio {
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

        let color = trk
            .color_index
            .map(|ci| palette_color(ci as usize))
            .unwrap_or_else(|| palette_color(idx));

        tracks.push(Track {
            id: new_id("trk"),
            name: trk.name,
            track_type: track_type.to_string(),
            bus,
            color,
            volume: trk.volume.clamp(0.0, 2.0),
            pan: trk.pan.clamp(-1.0, 1.0),
            mute: trk.mute,
            solo: trk.solo,
            instrument,
            clips: trk.clips,
            ..Track::default()
        });
    }

    project.tracks = tracks;

    Ok(build_import_report("als", project, Vec::new(), warnings))
}

fn decompress_if_gzip(bytes: &[u8]) -> Result<String, InteropError> {
    if bytes.len() >= 2 && bytes[0] == 0x1F && bytes[1] == 0x8B {
        let mut decoder = GzDecoder::new(bytes);
        let mut out = String::new();
        decoder
            .read_to_string(&mut out)
            .map_err(|e| InteropError::Als(format!("Gzip decompression failed: {e}")))?;
        Ok(out)
    } else {
        Ok(String::from_utf8_lossy(bytes).into_owned())
    }
}

struct ParsedAlsTrack {
    name: String,
    is_audio: bool,
    has_drum_device: bool,
    color_index: Option<u32>,
    volume: f64,
    pan: f64,
    mute: bool,
    solo: bool,
    clips: Vec<Clip>,
}

struct PendingMidiClip {
    name: Option<String>,
    time_attr: Option<f64>,
    current_start: Option<f64>,
    current_end: Option<f64>,
    muted: bool,
    current_midi_key: i32,
    notes: Vec<MidiNote>,
}

struct PendingAudioClip {
    name: Option<String>,
    time_attr: Option<f64>,
    current_start: Option<f64>,
    current_end: Option<f64>,
    muted: bool,
    relative_path: Option<String>,
    path_elements: Vec<String>,
    fallback_path: Option<String>,
}

struct PendingDevice {
    tag: String,
    plugin_name: Option<String>,
    track_name: String,
    depth: usize,
}

struct PendingEnvelope {
    pointee_id: Option<String>,
    events: Vec<(f64, f64)>,
}

struct ParsedAls {
    bpm: f64,
    time_sig_num: u32,
    time_sig_den: u32,
    master_volume: f64,
    tempo_map: Vec<TempoChange>,
    tracks: Vec<ParsedAlsTrack>,
}

fn parse_als_xml(
    xml: &str,
    warnings: &mut Vec<ImportWarning>,
) -> Result<ParsedAls, InteropError> {
    let mut reader = Reader::from_str(xml);
    let mut tag_stack: Vec<String> = Vec::with_capacity(32);

    let mut bpm = 120.0_f64;
    let mut manual_bpm_found = false;
    let mut time_sig_num = 4_u32;
    let mut time_sig_den = 4_u32;
    let mut master_volume = 0.85_f64;

    let mut tempo_target_id: Option<String> = None;
    let mut raw_tempo_events: Vec<(f64, f64)> = Vec::new();
    let mut all_envelopes: Vec<(String, Vec<(f64, f64)>)> = Vec::new();
    let mut current_envelope: Option<PendingEnvelope> = None;

    let mut in_master = false;
    let mut current_track: Option<ParsedAlsTrack> = None;
    let mut track_counter: usize = 0;

    let mut current_midi_clip: Option<PendingMidiClip> = None;
    let mut current_audio_clip: Option<PendingAudioClip> = None;

    let mut pending_device: Option<PendingDevice> = None;
    let mut tracks: Vec<ParsedAlsTrack> = Vec::new();

    loop {
        let ev = reader
            .read_event()
            .map_err(|e| InteropError::Xml(format!("ALS XML parse error: {e}")))?;

        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let is_empty = matches!(ev, Event::Empty(_));
                let tag = local_tag_name(e);
                let parent = tag_stack.last().map(String::as_str).unwrap_or("");
                let grandparent = if tag_stack.len() >= 2 {
                    tag_stack[tag_stack.len() - 2].as_str()
                } else {
                    ""
                };

                // Detect direct children of `<Devices>` for dropped-device reporting.
                if parent == "Devices" && pending_device.is_none() && !is_structural_device_wrapper(&tag) {
                    let track_name = current_track
                        .as_ref()
                        .map(|t| t.name.clone())
                        .unwrap_or_else(|| {
                            if in_master {
                                "Master".to_string()
                            } else {
                                "Return/Master".to_string()
                            }
                        });

                    if matches!(tag.as_str(), "DrumGroupDevice" | "InstrumentImpulse")
                        && let Some(trk) = current_track.as_mut()
                    {
                        trk.has_drum_device = true;
                    }

                    if is_empty {
                        warnings.push(ImportWarning::dropped_device(
                            track_name,
                            tag.clone(),
                            ableton_device_recommendation(&tag),
                        ));
                    } else {
                        pending_device = Some(PendingDevice {
                            tag: tag.clone(),
                            plugin_name: None,
                            track_name,
                            depth: tag_stack.len() + 1,
                        });
                    }
                } else if let Some(dev) = pending_device.as_mut() {
                    // Capture nested plugin display name for third-party PluginDevice / AuPluginDevice.
                    if (tag == "PlugName" || (tag == "Name" && (parent == "Vst3PluginInfo" || parent == "AuPluginInfo" || parent == "VstPluginInfo")))
                        && dev.plugin_name.is_none()
                        && let Some(val) = attr_value(e, &reader, "Value")?
                        && !val.trim().is_empty()
                    {
                        dev.plugin_name = Some(val);
                    }
                }

                // Only parse song/track/clip/mixer tags when NOT inside a device parameter tree.
                if pending_device.is_none() {
                    match tag.as_str() {
                        "MasterTrack" | "MainTrack" => {
                            if !is_empty {
                                in_master = true;
                            }
                        }
                        "MidiTrack" if current_track.is_none() => {
                            track_counter += 1;
                            if !is_empty {
                                current_track = Some(ParsedAlsTrack {
                                    name: format!("MIDI Track {track_counter}"),
                                    is_audio: false,
                                    has_drum_device: false,
                                    color_index: None,
                                    volume: 0.8,
                                    pan: 0.0,
                                    mute: false,
                                    solo: false,
                                    clips: Vec::new(),
                                });
                            }
                        }
                        "AudioTrack" if current_track.is_none() => {
                            track_counter += 1;
                            if !is_empty {
                                current_track = Some(ParsedAlsTrack {
                                    name: format!("Audio Track {track_counter}"),
                                    is_audio: true,
                                    has_drum_device: false,
                                    color_index: None,
                                    volume: 0.8,
                                    pan: 0.0,
                                    mute: false,
                                    solo: false,
                                    clips: Vec::new(),
                                });
                            }
                        }
                        "EffectiveName" | "UserName"
                            if current_track.is_some()
                                && current_midi_clip.is_none()
                                && current_audio_clip.is_none()
                                && parent == "Name" =>
                        {
                            if let Some(trk) = current_track.as_mut()
                                && let Some(val) = attr_value(e, &reader, "Value")?
                                && !val.trim().is_empty()
                            {
                                // EffectiveName takes priority over UserName/fallback.
                                if tag == "EffectiveName" || trk.name.starts_with("MIDI Track ") || trk.name.starts_with("Audio Track ") {
                                    trk.name = val;
                                }
                            }
                        }
                        "Color" | "ColorIndex"
                            if current_track.is_some()
                                && current_midi_clip.is_none()
                                && current_audio_clip.is_none()
                                && (parent == "MidiTrack" || parent == "AudioTrack") =>
                        {
                            if let Some(trk) = current_track.as_mut()
                                && let Some(val) = attr_value(e, &reader, "Value")?
                                && let Ok(idx) = val.parse::<u32>()
                            {
                                trk.color_index = Some(idx);
                            }
                        }
                        "SoloSink"
                            if current_track.is_some()
                                && current_midi_clip.is_none()
                                && current_audio_clip.is_none() =>
                        {
                            if let Some(trk) = current_track.as_mut()
                                && let Some(val) = attr_value(e, &reader, "Value")?
                            {
                                trk.solo = val.eq_ignore_ascii_case("true");
                            }
                        }
                        "AutomationTarget" if parent == "Tempo" => {
                            if let Some(id) = attr_value(e, &reader, "Id")? {
                                tempo_target_id = Some(id);
                            }
                        }
                        "Manual" => {
                            if let Some(val_str) = attr_value(e, &reader, "Value")? {
                                if parent == "Tempo" {
                                    if let Ok(v) = val_str.parse::<f64>()
                                        && v.is_finite()
                                    {
                                        bpm = v.clamp(20.0, 300.0);
                                        manual_bpm_found = true;
                                    }
                                } else if in_master && parent == "Volume" && grandparent == "Mixer" {
                                    if let Ok(v) = val_str.parse::<f64>()
                                        && v.is_finite()
                                    {
                                        master_volume = v.clamp(0.0, 2.0);
                                    }
                                } else if let Some(trk) = current_track.as_mut()
                                    && current_midi_clip.is_none()
                                    && current_audio_clip.is_none()
                                    && (grandparent == "Mixer" || tag_stack.iter().any(|s| s == "Mixer"))
                                {
                                    match parent {
                                        "Volume" => {
                                            if let Ok(v) = val_str.parse::<f64>()
                                                && v.is_finite()
                                            {
                                                trk.volume = v.clamp(0.0, 2.0);
                                            }
                                        }
                                        "Pan" => {
                                            if let Ok(v) = val_str.parse::<f64>()
                                                && v.is_finite()
                                            {
                                                trk.pan = v.clamp(-1.0, 1.0);
                                            }
                                        }
                                        "Speaker" => {
                                            // Ableton Speaker=false means track is muted.
                                            trk.mute = val_str.eq_ignore_ascii_case("false");
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                        "Numerator" if tag_stack.iter().any(|s| s.contains("TimeSignature")) => {
                            if let Some(val) = attr_value(e, &reader, "Value")?
                                && let Ok(n) = val.parse::<u32>()
                            {
                                time_sig_num = n.clamp(1, 16);
                            }
                        }
                        "Denominator" if tag_stack.iter().any(|s| s.contains("TimeSignature")) => {
                            if let Some(val) = attr_value(e, &reader, "Value")?
                                && let Ok(d) = val.parse::<u32>()
                            {
                                time_sig_den = d;
                            }
                        }
                        "AutomationEnvelope" => {
                            if !is_empty {
                                current_envelope = Some(PendingEnvelope {
                                    pointee_id: None,
                                    events: Vec::new(),
                                });
                            }
                        }
                        "PointeeId" if current_envelope.is_some() => {
                            if let Some(env) = current_envelope.as_mut()
                                && let Some(val) = attr_value(e, &reader, "Value")?
                            {
                                env.pointee_id = Some(val);
                            }
                        }
                        "FloatEvent" => {
                            if let Some(t_str) = attr_value(e, &reader, "Time")?
                                && let Some(v_str) = attr_value(e, &reader, "Value")?
                                && let (Ok(t), Ok(v)) = (t_str.parse::<f64>(), v_str.parse::<f64>())
                                && t.is_finite()
                                && v.is_finite()
                            {
                                if let Some(env) = current_envelope.as_mut() {
                                    env.events.push((t, v));
                                } else if tag_stack.iter().any(|s| s == "Tempo") {
                                    raw_tempo_events.push((t, v));
                                }
                            }
                        }
                        "MidiClip" if current_track.is_some() && current_midi_clip.is_none() => {
                            let time_attr = attr_value(e, &reader, "Time")?
                                .and_then(|s| s.parse::<f64>().ok())
                                .filter(|v| v.is_finite());
                            if !is_empty {
                                current_midi_clip = Some(PendingMidiClip {
                                    name: None,
                                    time_attr,
                                    current_start: None,
                                    current_end: None,
                                    muted: false,
                                    current_midi_key: 60,
                                    notes: Vec::new(),
                                });
                            }
                        }
                        "AudioClip" if current_track.is_some() && current_audio_clip.is_none() => {
                            let time_attr = attr_value(e, &reader, "Time")?
                                .and_then(|s| s.parse::<f64>().ok())
                                .filter(|v| v.is_finite());
                            if !is_empty {
                                current_audio_clip = Some(PendingAudioClip {
                                    name: None,
                                    time_attr,
                                    current_start: None,
                                    current_end: None,
                                    muted: false,
                                    relative_path: None,
                                    path_elements: Vec::new(),
                                    fallback_path: None,
                                });
                            }
                        }
                        "CurrentStart" => {
                            if let Some(v) = attr_value(e, &reader, "Value")?
                                .and_then(|s| s.parse::<f64>().ok())
                                .filter(|v| v.is_finite())
                            {
                                if let Some(mc) = current_midi_clip.as_mut()
                                    && parent == "MidiClip"
                                {
                                    mc.current_start = Some(v);
                                } else if let Some(ac) = current_audio_clip.as_mut()
                                    && parent == "AudioClip"
                                {
                                    ac.current_start = Some(v);
                                }
                            }
                        }
                        "CurrentEnd" => {
                            if let Some(v) = attr_value(e, &reader, "Value")?
                                .and_then(|s| s.parse::<f64>().ok())
                                .filter(|v| v.is_finite())
                            {
                                if let Some(mc) = current_midi_clip.as_mut()
                                    && parent == "MidiClip"
                                {
                                    mc.current_end = Some(v);
                                } else if let Some(ac) = current_audio_clip.as_mut()
                                    && parent == "AudioClip"
                                {
                                    ac.current_end = Some(v);
                                }
                            }
                        }
                        "Disabled" => {
                            if let Some(val) = attr_value(e, &reader, "Value")? {
                                let disabled = val.eq_ignore_ascii_case("true");
                                if let Some(mc) = current_midi_clip.as_mut()
                                    && parent == "MidiClip"
                                {
                                    mc.muted = disabled;
                                } else if let Some(ac) = current_audio_clip.as_mut()
                                    && parent == "AudioClip"
                                {
                                    ac.muted = disabled;
                                }
                            }
                        }
                        "Name" if parent == "MidiClip" || parent == "AudioClip" => {
                            if let Some(val) = attr_value(e, &reader, "Value")?
                                && !val.trim().is_empty()
                            {
                                if let Some(mc) = current_midi_clip.as_mut() {
                                    mc.name = Some(val);
                                } else if let Some(ac) = current_audio_clip.as_mut() {
                                    ac.name = Some(val);
                                }
                            }
                        }
                        "MidiKey" if current_midi_clip.is_some() => {
                            if let Some(mc) = current_midi_clip.as_mut()
                                && let Some(v) = attr_value(e, &reader, "Value")?
                                    .and_then(|s| s.parse::<i32>().ok())
                            {
                                mc.current_midi_key = v.clamp(0, 127);
                            }
                        }
                        "MidiNoteEvent" if current_midi_clip.is_some() => {
                            if let Some(mc) = current_midi_clip.as_mut() {
                                let enabled = attr_value(e, &reader, "IsEnabled")?
                                    .is_none_or(|v| !v.eq_ignore_ascii_case("false"));
                                if enabled {
                                    let time = attr_value(e, &reader, "Time")?
                                        .and_then(|s| s.parse::<f64>().ok())
                                        .filter(|v| v.is_finite())
                                        .unwrap_or(0.0)
                                        .max(0.0);
                                    let dur = attr_value(e, &reader, "Duration")?
                                        .and_then(|s| s.parse::<f64>().ok())
                                        .filter(|v| v.is_finite())
                                        .unwrap_or(0.5)
                                        .max(1.0 / 32.0);
                                    let vel = attr_value(e, &reader, "Velocity")?
                                        .and_then(|s| s.parse::<f64>().ok())
                                        .filter(|v| v.is_finite())
                                        .unwrap_or(100.0)
                                        .round()
                                        .clamp(1.0, 127.0) as i32;

                                    mc.notes.push(MidiNote {
                                        id: new_id("note"),
                                        pitch: mc.current_midi_key,
                                        start_beat: time,
                                        duration_beat: dur,
                                        velocity: vel,
                                        lyric: None,
                                    });
                                }
                            }
                        }
                        "RelativePath" if current_audio_clip.is_some() => {
                            if let Some(ac) = current_audio_clip.as_mut()
                                && let Some(val) = attr_value(e, &reader, "Value")?
                                && !val.trim().is_empty()
                            {
                                ac.relative_path = Some(val);
                            }
                        }
                        "RelativePathElement" if current_audio_clip.is_some() => {
                            if let Some(ac) = current_audio_clip.as_mut()
                                && let Some(dir) = attr_value(e, &reader, "Dir")?
                                && !dir.trim().is_empty()
                            {
                                ac.path_elements.push(dir);
                            }
                        }
                        "Path" | "Name"
                            if current_audio_clip.is_some()
                                && (parent == "FileRef" || grandparent == "FileRef") =>
                        {
                            if let Some(ac) = current_audio_clip.as_mut()
                                && let Some(val) = attr_value(e, &reader, "Value")?
                                && !val.trim().is_empty()
                                && (tag == "Path" || ac.fallback_path.is_none())
                            {
                                ac.fallback_path = Some(val);
                            }
                        }
                        _ => {}
                    }
                }

                if !is_empty {
                    tag_stack.push(tag);
                }
            }
            Event::End(ref e) => {
                let tag = local_end_name(e);
                let closing_depth = tag_stack.len();

                if let Some(ref dev) = pending_device
                    && closing_depth == dev.depth
                {
                    if let Some(finished) = pending_device.take() {
                        let display = match finished.plugin_name {
                            Some(p) => format!("{} ({p})", finished.tag),
                            None => finished.tag.clone(),
                        };
                        warnings.push(ImportWarning::dropped_device(
                            finished.track_name,
                            display,
                            ableton_device_recommendation(&finished.tag),
                        ));
                    }
                } else if pending_device.is_none() {
                    match tag.as_str() {
                        "MasterTrack" | "MainTrack" => in_master = false,
                        "AutomationEnvelope" => {
                            if let Some(env) = current_envelope.take()
                                && let Some(pointee_id) = env.pointee_id
                                && !env.events.is_empty()
                            {
                                all_envelopes.push((pointee_id, env.events));
                            }
                        }
                        "MidiClip" => {
                            if let Some(mut mc) = current_midi_clip.take()
                                && let Some(trk) = current_track.as_mut()
                            {
                                mc.notes.sort_by(|a, b| {
                                    a.start_beat
                                        .total_cmp(&b.start_beat)
                                        .then_with(|| a.pitch.cmp(&b.pitch))
                                });
                                let start_beat = mc
                                    .time_attr
                                    .or(mc.current_start)
                                    .unwrap_or(0.0)
                                    .max(0.0);
                                let span = match (mc.current_start, mc.current_end) {
                                    (Some(s), Some(en)) if en > s => en - s,
                                    _ => mc
                                        .notes
                                        .iter()
                                        .map(|n| n.start_beat + n.duration_beat)
                                        .fold(4.0_f64, f64::max),
                                };
                                trk.clips.push(Clip {
                                    id: new_id("clip"),
                                    name: mc
                                        .name
                                        .unwrap_or_else(|| format!("{} Clip", trk.name)),
                                    clip_type: "midi".to_string(),
                                    start_beat,
                                    duration_beats: span.max(0.25),
                                    muted: mc.muted,
                                    notes: mc.notes,
                                    ..Clip::default()
                                });
                            }
                        }
                        "AudioClip" => {
                            if let Some(ac) = current_audio_clip.take()
                                && let Some(trk) = current_track.as_mut()
                            {
                                let start_beat = ac
                                    .time_attr
                                    .or(ac.current_start)
                                    .unwrap_or(0.0)
                                    .max(0.0);
                                let span = match (ac.current_start, ac.current_end) {
                                    (Some(s), Some(en)) if en > s => en - s,
                                    _ => 4.0,
                                };
                                let resolved_path = ac.relative_path.or_else(|| {
                                    if !ac.path_elements.is_empty() {
                                        let mut parts = ac.path_elements;
                                        if let Some(ref fname) = ac.fallback_path {
                                            parts.push(fname.clone());
                                        }
                                        Some(parts.join("/"))
                                    } else {
                                        ac.fallback_path
                                    }
                                });
                                trk.clips.push(Clip {
                                    id: new_id("clip"),
                                    name: ac
                                        .name
                                        .unwrap_or_else(|| format!("{} Audio", trk.name)),
                                    clip_type: "audio".to_string(),
                                    start_beat,
                                    duration_beats: span.max(0.25),
                                    muted: ac.muted,
                                    raw_audio_path: resolved_path,
                                    use_processed: false,
                                    ..Clip::default()
                                });
                            }
                        }
                        "MidiTrack" | "AudioTrack" => {
                            if let Some(trk) = current_track.take() {
                                tracks.push(trk);
                            }
                        }
                        _ => {}
                    }
                }

                let _ = tag_stack.pop();
            }
            Event::Eof => break,
            _ => {}
        }
    }

    // Resolve any AutomationEnvelopes whose PointeeId targets MasterTrack Tempo.
    if let Some(ref target_id) = tempo_target_id {
        for (pointee_id, events) in all_envelopes {
            if pointee_id == *target_id {
                raw_tempo_events.extend(events);
            }
        }
    }

    // Build tempo_map from captured Ableton tempo automation events (ignoring negative sentinels).
    raw_tempo_events.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut tempo_map: Vec<TempoChange> = Vec::new();
    for (time, val) in raw_tempo_events {
        let clamped_bpm = val.clamp(20.0, 300.0);
        if time < 0.0 {
            if !manual_bpm_found {
                bpm = clamped_bpm;
            }
            continue;
        }
        if let Some(last) = tempo_map.last_mut()
            && (last.beat - time).abs() < 1e-6
        {
            last.bpm = clamped_bpm;
        } else {
            tempo_map.push(TempoChange {
                beat: time,
                bpm: clamped_bpm,
                curve: TempoCurve::Ramp,
            });
        }
    }

    Ok(ParsedAls {
        bpm,
        time_sig_num,
        time_sig_den,
        master_volume,
        tempo_map,
        tracks,
    })
}

fn is_structural_device_wrapper(tag: &str) -> bool {
    matches!(tag, "Branches" | "BranchPresets" | "ChainSelector")
}

fn ableton_device_recommendation(tag: &str) -> &'static str {
    match tag {
        "OriginalSimpler" | "MultiSampler" => "Virgo Sampler or compatible CLAP/VST3 sampler",
        "Operator" => "Virgo Built-in FM Synth (mode: fm) or compatible CLAP/VST3 synth",
        "Wavetable" | "Analog" | "Drift" | "Meld" | "InstrumentVector" | "InstrumentMeld"
        | "UltraAnalog" => "Virgo Built-in Synth (subtractive/wavetable) or compatible CLAP/VST3 synth",
        "DrumGroupDevice" | "InstrumentImpulse" => "Virgo Drum Machine (drums engine)",
        "AutoFilter" | "Eq8" | "FilterEQ3" | "ChannelEq" => "Virgo Built-in EQ FX",
        "Reverb" | "Hybrid" | "ConvolutionReverb" => "Virgo Built-in Reverb FX",
        "Delay" | "FilterDelay" | "Echo" | "GrainDelay" => "Virgo Built-in Delay FX",
        "Compressor2" | "GlueCompressor" | "MultibandDynamics" | "Gate" => {
            "Virgo Built-in Compressor FX"
        }
        "Limiter" => "Virgo Built-in Limiter FX",
        "Saturator" | "Overdrive" | "DrumBuss" | "Roar" | "Pedal" | "Redux2" | "Vinyl" => {
            "Virgo Built-in Saturation FX"
        }
        "Chorus2" | "Chorus" | "PhaserNew" | "Flanger" | "AutoPan" => "Virgo Built-in Chorus FX",
        "PluginDevice" | "AuPluginDevice" | "VstPluginInfo" | "Vst3PluginInfo" => {
            "Reload in a Virgo CLAP/VST3 plugin slot"
        }
        _ => "Virgo Built-in Synth/FX or compatible CLAP/VST3 plugin",
    }
}

fn local_tag_name(e: &BytesStart<'_>) -> String {
    e.local_name().as_ref().to_string()
}

fn local_end_name(e: &quick_xml::events::BytesEnd<'_>) -> String {
    e.local_name().as_ref().to_string()
}

fn attr_value(
    e: &BytesStart<'_>,
    _reader: &Reader<&[u8]>,
    target: &str,
) -> Result<Option<String>, InteropError> {
    for attr_res in e.attributes() {
        let attr =
            attr_res.map_err(|err| InteropError::Xml(format!("ALS attribute error: {err}")))?;
        if attr.key.local_name().as_ref() == target {
            let val = attr
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|err| InteropError::Xml(format!("ALS attribute decode: {err}")))?
                .into_owned();
            return Ok(Some(val));
        }
    }
    Ok(None)
}
