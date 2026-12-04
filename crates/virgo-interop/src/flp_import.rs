//! Clean-room FL Studio (`.flp`) binary project importer.
//!
//! Parses the RIFF-like `FLhd` header + `FLdt` TLV event stream (1-byte, 2-byte LE, 4-byte LE,
//! and 7-bit varint data events), extracts tempo (`FLP_IntTempo` / `FLP_FineTempo`), project
//! metadata, channels, mixer/channel volume & pan, pattern notes (`FLP_Note` 24-byte & 20-byte
//! records), and emits structured dropped-device [`ImportWarning`]s for non-built-in FL Studio
//! generator and effect plugins.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use virgo_model::{Clip, InstrumentConfig, MidiNote, ProjectState, Track, new_id};

use crate::error::InteropError;
use crate::report::{
    ImportReport, ImportWarning, build_import_report, fallback_name_from_path, infer_bus,
    looks_like_drum_name, palette_color,
};

// Standard FLP TLV event IDs.
const FLP_BYTE_ENABLED: u8 = 0;
const FLP_TIME_SIG_NUM: u8 = 17;
const FLP_TIME_SIG_DEN: u8 = 18;
const FLP_CHAN_TYPE: u8 = 21;

const FLP_NEW_CHAN: u8 = 64;
const FLP_NEW_PAT: u8 = 65;
const FLP_INT_TEMPO: u8 = 66;
const FLP_CHAN_VOL: u8 = 97;
const FLP_CHAN_PAN: u8 = 98;

const FLP_COLOR: u8 = 128;
const FLP_FINE_TEMPO: u8 = 156;

const FLP_TEXT_CHAN_NAME_LEGACY: u8 = 192;
const FLP_TEXT_PAT_NAME: u8 = 193;
const FLP_TEXT_TITLE: u8 = 194;
const FLP_TEXT_COMMENT: u8 = 195;
const FLP_TEXT_SAMPLE_FILENAME: u8 = 196;
const FLP_TEXT_VERSION: u8 = 199;
const FLP_TEXT_PLUGIN_NAME: u8 = 201;
const FLP_TEXT_FX_NAME: u8 = 202;
const FLP_TEXT_CHAN_NAME: u8 = 203;
const FLP_TEXT_GENRE: u8 = 206;
const FLP_TEXT_AUTHOR: u8 = 207;
const FLP_TEXT_INSERT_NAME: u8 = 212;
const FLP_BASIC_CHAN_PARAMS: u8 = 215;
const FLP_NOTE: u8 = 224;

/// Import an FL Studio `.flp` binary project file from disk into a Virgo [`ImportReport`].
pub fn import_flp_file(path: &Path) -> Result<ImportReport, InteropError> {
    let bytes = fs::read(path)?;
    let fallback = fallback_name_from_path(path, "FL Studio Project");
    import_flp_bytes(&bytes, &fallback)
}

/// Import FL Studio `.flp` binary bytes into a Virgo [`ImportReport`].
pub fn import_flp_bytes(bytes: &[u8], fallback_name: &str) -> Result<ImportReport, InteropError> {
    if bytes.len() < 22 {
        return Err(InteropError::Flp(
            "Input buffer is too short to be a valid .flp file".to_string(),
        ));
    }
    if &bytes[0..4] != b"FLhd" {
        return Err(InteropError::Flp(
            "Missing 'FLhd' magic header at byte 0".to_string(),
        ));
    }

    let header_len = read_u32_le(bytes, 4)? as usize;
    if header_len < 6 {
        return Err(InteropError::Flp(format!(
            "Invalid FLhd header length {header_len} (expected >= 6)"
        )));
    }
    let header_end = 8_usize
        .checked_add(header_len)
        .ok_or_else(|| InteropError::Flp("FLhd header length overflow".to_string()))?;
    if header_end + 8 > bytes.len() {
        return Err(InteropError::Flp(
            "Truncated FLhd header or missing FLdt chunk".to_string(),
        ));
    }

    let _format = read_u16_le(bytes, 8)?;
    let declared_channels = read_u16_le(bytes, 10)?;
    let ppq = f64::from(read_u16_le(bytes, 12)?.max(1));

    // Locate the `FLdt` data chunk right after `FLhd`.
    if &bytes[header_end..header_end + 4] != b"FLdt" {
        return Err(InteropError::Flp(
            "Missing 'FLdt' data chunk following FLhd header".to_string(),
        ));
    }
    let data_len = read_u32_le(bytes, header_end + 4)? as usize;
    let data_start = header_end + 8;
    let data_end = data_start.saturating_add(data_len).min(bytes.len());
    let stream = &bytes[data_start..data_end];

    let mut state = FlpParseState::new(ppq, declared_channels);
    parse_fldt_stream(stream, &mut state)?;

    // Build Virgo project from parsed FLP state.
    let project_name = state
        .title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if fallback_name.trim().is_empty() {
                "FL Studio Project".to_string()
            } else {
                fallback_name.trim().to_string()
            }
        });

    let mut note_lines = Vec::new();
    if let Some(ver) = state.version.filter(|s| !s.trim().is_empty()) {
        note_lines.push(format!("Imported from FL Studio {ver} (.flp, {} PPQ).", ppq as u32));
    } else {
        note_lines.push(format!("Imported from FL Studio (.flp, {} PPQ).", ppq as u32));
    }
    if let Some(author) = state.author.filter(|s| !s.trim().is_empty()) {
        note_lines.push(format!("Author: {author}"));
    }
    if let Some(comment) = state.comment.filter(|s| !s.trim().is_empty()) {
        note_lines.push(comment);
    }

    let mut project = ProjectState {
        name: project_name,
        genre: state
            .genre
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Imported".to_string()),
        notes: note_lines.join("\n"),
        ..ProjectState::default()
    };

    project.transport.bpm = state.bpm.clamp(20.0, 300.0);
    project.transport.time_signature_num = state.time_sig_num.clamp(1, 16);
    project.transport.time_signature_den = match state.time_sig_den {
        1 | 2 | 4 | 8 | 16 => state.time_sig_den,
        _ => 4,
    };

    let bpb = (f64::from(project.transport.time_signature_num)
        * (4.0 / f64::from(project.transport.time_signature_den)))
    .max(1.0);

    // Compute sequential arrangement offsets for each pattern that contains notes.
    let mut pattern_offsets: BTreeMap<u16, (f64, f64)> = BTreeMap::new(); // pat_id -> (start_beat, duration_beats)
    let mut cursor_beat = 0.0_f64;
    for (&pat_id, pat) in &state.patterns {
        let max_end = pat
            .notes_by_channel
            .values()
            .flat_map(|v| v.iter())
            .map(|n| n.start_beat + n.duration_beat)
            .fold(0.0_f64, f64::max);
        if max_end > 0.0 {
            let pat_len = ((max_end / bpb).ceil() * bpb).max(bpb).max(max_end);
            pattern_offsets.insert(pat_id, (cursor_beat, pat_len));
            cursor_beat += pat_len;
        }
    }

    // Collect warnings after resolving final channel names.
    let mut warnings: Vec<ImportWarning> = Vec::new();
    let mut tracks: Vec<Track> = Vec::new();

    for (&chan_idx, ch) in &state.channels {
        let has_notes = state
            .patterns
            .values()
            .any(|p| p.notes_by_channel.get(&chan_idx).is_some_and(|v| !v.is_empty()));
        if !has_notes && !ch.explicitly_defined {
            continue;
        }

        let track_name = ch
            .name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| ch.plugins.first().cloned())
            .unwrap_or_else(|| format!("Channel {}", chan_idx + 1));

        for plugin in &ch.plugins {
            if !plugin.trim().is_empty() {
                warnings.push(ImportWarning::dropped_device(
                    track_name.clone(),
                    plugin.clone(),
                    fl_plugin_recommendation(plugin),
                ));
            }
        }

        let is_audio = ch.chan_type == Some(5) && !has_notes;
        let is_drums = !is_audio
            && (looks_like_drum_name(&track_name)
                || ch.plugins.iter().any(|p| looks_like_drum_name(p)));
        let track_type = if is_audio {
            "audio"
        } else if is_drums {
            "drums"
        } else {
            "midi"
        };
        let bus = infer_bus(&track_name, track_type);

        let mut clips: Vec<Clip> = Vec::new();
        for (&pat_id, &(start_beat, duration_beats)) in &pattern_offsets {
            if let Some(pat) = state.patterns.get(&pat_id)
                && let Some(raw_notes) = pat.notes_by_channel.get(&chan_idx)
                && !raw_notes.is_empty()
            {
                let mut notes: Vec<MidiNote> = raw_notes
                    .iter()
                    .map(|n| MidiNote {
                        id: new_id("note"),
                        pitch: n.pitch,
                        start_beat: n.start_beat,
                        duration_beat: n.duration_beat,
                        velocity: n.velocity,
                        lyric: None,
                    })
                    .collect();
                notes.sort_by(|a, b| {
                    a.start_beat
                        .total_cmp(&b.start_beat)
                        .then_with(|| a.pitch.cmp(&b.pitch))
                });

                let clip_name = pat
                    .name
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| format!("Pattern {pat_id}"));

                clips.push(Clip {
                    id: new_id("clip"),
                    name: clip_name,
                    clip_type: "midi".to_string(),
                    start_beat,
                    duration_beats,
                    notes,
                    ..Clip::default()
                });
            }
        }

        if is_audio && clips.is_empty()
            && let Some(ref sample) = ch.sample_filename
        {
            clips.push(Clip {
                id: new_id("clip"),
                name: track_name.clone(),
                clip_type: "audio".to_string(),
                start_beat: 0.0,
                duration_beats: bpb * 4.0,
                raw_audio_path: Some(sample.clone()),
                use_processed: false,
                ..Clip::default()
            });
        }

        let instrument = if is_audio {
            InstrumentConfig {
                engine: "audio".to_string(),
                preset_name: "Audio Track".to_string(),
                sample_path: ch.sample_filename.clone(),
                ..InstrumentConfig::default()
            }
        } else if is_drums {
            InstrumentConfig {
                engine: "drums".to_string(),
                preset_name: "synthpop_80s".to_string(),
                drum_kit: "synthpop_80s".to_string(),
                sample_path: ch.sample_filename.clone(),
                ..InstrumentConfig::default()
            }
        } else {
            InstrumentConfig {
                sample_path: ch.sample_filename.clone(),
                ..InstrumentConfig::default()
            }
        };

        let color = ch
            .color_hex
            .clone()
            .unwrap_or_else(|| palette_color(tracks.len()));

        tracks.push(Track {
            id: new_id("trk"),
            name: track_name,
            track_type: track_type.to_string(),
            bus,
            color,
            volume: ch.volume.clamp(0.0, 2.0),
            pan: ch.pan.clamp(-1.0, 1.0),
            mute: ch.muted,
            instrument,
            clips,
            ..Track::default()
        });
    }

    // Emit warnings for dropped mixer insert FX plugins.
    for (insert_name, plugin_name) in state.mixer_plugins {
        if !plugin_name.trim().is_empty() {
            warnings.push(ImportWarning::dropped_device(
                insert_name,
                plugin_name.clone(),
                fl_plugin_recommendation(&plugin_name),
            ));
        }
    }

    project.tracks = tracks;

    Ok(build_import_report("flp", project, Vec::new(), warnings))
}

#[derive(Debug, Clone)]
struct FlpParsedNote {
    pitch: i32,
    start_beat: f64,
    duration_beat: f64,
    velocity: i32,
    _pan: u8,
    _flags: u16,
}

#[derive(Default)]
struct FlpChannel {
    name: Option<String>,
    plugins: Vec<String>,
    sample_filename: Option<String>,
    chan_type: Option<u8>,
    volume: f64,
    pan: f64,
    muted: bool,
    color_hex: Option<String>,
    explicitly_defined: bool,
}

impl FlpChannel {
    fn new(explicitly_defined: bool) -> Self {
        Self {
            volume: 0.8,
            pan: 0.0,
            explicitly_defined,
            ..Self::default()
        }
    }
}

#[derive(Default)]
struct FlpPattern {
    name: Option<String>,
    notes_by_channel: BTreeMap<u16, Vec<FlpParsedNote>>,
}

struct FlpParseState {
    ppq: f64,
    bpm: f64,
    time_sig_num: u32,
    time_sig_den: u32,
    title: Option<String>,
    genre: Option<String>,
    author: Option<String>,
    comment: Option<String>,
    version: Option<String>,
    current_channel: Option<u16>,
    current_pattern: u16,
    in_mixer_section: bool,
    current_insert_name: String,
    channels: BTreeMap<u16, FlpChannel>,
    patterns: BTreeMap<u16, FlpPattern>,
    mixer_plugins: Vec<(String, String)>,
}

impl FlpParseState {
    fn new(ppq: f64, declared_channels: u16) -> Self {
        let mut channels = BTreeMap::new();
        for i in 0..declared_channels.min(256) {
            channels.insert(i, FlpChannel::new(false));
        }
        Self {
            ppq,
            bpm: 130.0, // FL Studio default BPM
            time_sig_num: 4,
            time_sig_den: 4,
            title: None,
            genre: None,
            author: None,
            comment: None,
            version: None,
            current_channel: None,
            current_pattern: 1,
            in_mixer_section: false,
            current_insert_name: "Mixer".to_string(),
            channels,
            patterns: BTreeMap::new(),
            mixer_plugins: Vec::new(),
        }
    }

    fn current_channel_mut(&mut self) -> &mut FlpChannel {
        let idx = *self.current_channel.get_or_insert(0);
        let ch = self
            .channels
            .entry(idx)
            .or_insert_with(|| FlpChannel::new(true));
        ch.explicitly_defined = true;
        ch
    }
}

fn parse_fldt_stream(stream: &[u8], state: &mut FlpParseState) -> Result<(), InteropError> {
    let mut pos = 0_usize;

    while pos < stream.len() {
        let event_id = stream[pos];
        pos += 1;

        match event_id {
            0..=63 => {
                if pos >= stream.len() {
                    break;
                }
                let val = stream[pos];
                pos += 1;
                handle_byte_event(event_id, val, state);
            }
            64..=127 => {
                if pos + 2 > stream.len() {
                    break;
                }
                let val = u16::from_le_bytes([stream[pos], stream[pos + 1]]);
                pos += 2;
                handle_word_event(event_id, val, state);
            }
            128..=191 => {
                if pos + 4 > stream.len() {
                    break;
                }
                let val = u32::from_le_bytes([
                    stream[pos],
                    stream[pos + 1],
                    stream[pos + 2],
                    stream[pos + 3],
                ]);
                pos += 4;
                handle_dword_event(event_id, val, state);
            }
            192..=255 => {
                let (data_len, next_pos) = read_flp_varint(stream, pos)?;
                pos = next_pos;
                if pos.saturating_add(data_len) > stream.len() {
                    return Err(InteropError::Flp(format!(
                        "Truncated variable-length FLP event {event_id}: needs {data_len} bytes at offset {pos}"
                    )));
                }
                let payload = &stream[pos..pos + data_len];
                pos += data_len;
                handle_data_event(event_id, payload, state);
            }
        }
    }

    Ok(())
}

fn handle_byte_event(event_id: u8, val: u8, state: &mut FlpParseState) {
    match event_id {
        FLP_BYTE_ENABLED => {
            if state.current_channel.is_some() && !state.in_mixer_section {
                state.current_channel_mut().muted = val == 0;
            }
        }
        FLP_TIME_SIG_NUM => {
            if (1..=16).contains(&val) {
                state.time_sig_num = u32::from(val);
            }
        }
        FLP_TIME_SIG_DEN => {
            let d = u32::from(val);
            if matches!(d, 1 | 2 | 4 | 8 | 16) {
                state.time_sig_den = d;
            }
        }
        FLP_CHAN_TYPE if state.current_channel.is_some() && !state.in_mixer_section => {
            state.current_channel_mut().chan_type = Some(val);
        }
        _ => {}
    }
}

fn handle_word_event(event_id: u8, val: u16, state: &mut FlpParseState) {
    match event_id {
        FLP_NEW_CHAN => {
            state.in_mixer_section = false;
            state.current_channel = Some(val);
            let ch = state
                .channels
                .entry(val)
                .or_insert_with(|| FlpChannel::new(true));
            ch.explicitly_defined = true;
        }
        FLP_NEW_PAT => {
            state.current_pattern = val.max(1);
            state.patterns.entry(state.current_pattern).or_default();
        }
        FLP_INT_TEMPO => {
            let bpm = f64::from(val);
            if (20.0..=300.0).contains(&bpm) {
                state.bpm = bpm;
            }
        }
        FLP_CHAN_VOL => {
            if state.current_channel.is_some() && !state.in_mixer_section {
                let norm = if val <= 128 {
                    f64::from(val) / 128.0
                } else {
                    f64::from(val) / 12800.0
                };
                state.current_channel_mut().volume = norm.clamp(0.0, 2.0);
            }
        }
        FLP_CHAN_PAN if state.current_channel.is_some() && !state.in_mixer_section => {
            let pan = if val <= 128 {
                (f64::from(val) / 64.0) - 1.0
            } else {
                (f64::from(val) / 6400.0) - 1.0
            };
            state.current_channel_mut().pan = pan.clamp(-1.0, 1.0);
        }
        _ => {}
    }
}

fn handle_dword_event(event_id: u8, val: u32, state: &mut FlpParseState) {
    match event_id {
        FLP_FINE_TEMPO => {
            let bpm = f64::from(val) / 1000.0;
            if (20.0..=300.0).contains(&bpm) {
                state.bpm = bpm;
            }
        }
        FLP_COLOR if state.current_channel.is_some() && !state.in_mixer_section => {
            let r = (val & 0xFF) as u8;
            let g = ((val >> 8) & 0xFF) as u8;
            let b = ((val >> 16) & 0xFF) as u8;
            if r != 0 || g != 0 || b != 0 {
                state.current_channel_mut().color_hex = Some(format!("#{r:02x}{g:02x}{b:02x}"));
            }
        }
        _ => {}
    }
}

fn handle_data_event(event_id: u8, payload: &[u8], state: &mut FlpParseState) {
    match event_id {
        FLP_TEXT_TITLE => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state.title = Some(s);
            }
        }
        FLP_TEXT_GENRE => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state.genre = Some(s);
            }
        }
        FLP_TEXT_AUTHOR => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state.author = Some(s);
            }
        }
        FLP_TEXT_COMMENT => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state.comment = Some(s);
            }
        }
        FLP_TEXT_VERSION => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state.version = Some(s);
            }
        }
        FLP_TEXT_PAT_NAME => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state
                    .patterns
                    .entry(state.current_pattern)
                    .or_default()
                    .name = Some(s);
            }
        }
        FLP_TEXT_CHAN_NAME | FLP_TEXT_CHAN_NAME_LEGACY => {
            let s = decode_flp_string(payload);
            if !s.is_empty() && !state.in_mixer_section {
                state.current_channel_mut().name = Some(s);
            }
        }
        FLP_TEXT_SAMPLE_FILENAME => {
            let s = decode_flp_string(payload);
            if !s.is_empty() && !state.in_mixer_section {
                state.current_channel_mut().sample_filename = Some(s);
            }
        }
        FLP_TEXT_PLUGIN_NAME => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                if state.in_mixer_section || state.current_channel.is_none() {
                    state
                        .mixer_plugins
                        .push((state.current_insert_name.clone(), s));
                } else {
                    let ch = state.current_channel_mut();
                    if !ch.plugins.contains(&s) {
                        ch.plugins.push(s);
                    }
                }
            }
        }
        FLP_TEXT_FX_NAME => {
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state
                    .mixer_plugins
                    .push((state.current_insert_name.clone(), s));
            }
        }
        FLP_TEXT_INSERT_NAME => {
            state.in_mixer_section = true;
            let s = decode_flp_string(payload);
            if !s.is_empty() {
                state.current_insert_name = s;
            }
        }
        FLP_BASIC_CHAN_PARAMS => {
            if payload.len() >= 8 && state.current_channel.is_some() && !state.in_mixer_section {
                let pan_raw =
                    u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
                let vol_raw =
                    u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
                let pan = ((f64::from(pan_raw) / 6400.0) - 1.0).clamp(-1.0, 1.0);
                let vol = (f64::from(vol_raw) / 12800.0).clamp(0.0, 2.0);
                let ch = state.current_channel_mut();
                ch.pan = pan;
                ch.volume = vol;
            }
        }
        FLP_NOTE => {
            parse_flp_note_records(payload, state);
        }
        _ => {}
    }
}

fn parse_flp_note_records(payload: &[u8], state: &mut FlpParseState) {
    if payload.len() < 20 {
        return;
    }

    // Determine whether this payload holds 24-byte (modern FL 10+/20/21/24) or 20-byte records.
    let stride = if payload.len().is_multiple_of(24) && !payload.len().is_multiple_of(20) {
        24
    } else if payload.len().is_multiple_of(20) && !payload.len().is_multiple_of(24) {
        20
    } else if payload.len().is_multiple_of(24) {
        // Multiple of both 24 and 20 (LCM = 120): prefer 24-byte unless keys look out of range.
        let keys_valid_24 = payload.as_chunks::<24>().0.iter().all(|rec| {
            let k = u16::from_le_bytes([rec[12], rec[13]]);
            k <= 127
        });
        if keys_valid_24 { 24 } else { 20 }
    } else if payload.len() >= 24 {
        24
    } else {
        20
    };

    let ppq = state.ppq;
    let pat = state.patterns.entry(state.current_pattern).or_default();

    for rec in payload.chunks_exact(stride) {
        let pos_ticks = u32::from_le_bytes([rec[0], rec[1], rec[2], rec[3]]);
        let flags = u16::from_le_bytes([rec[4], rec[5]]);
        let rack_channel = u16::from_le_bytes([rec[6], rec[7]]);
        let dur_ticks = u32::from_le_bytes([rec[8], rec[9], rec[10], rec[11]]);
        let key = u16::from_le_bytes([rec[12], rec[13]]);

        let (pan, raw_vel) = if stride == 24 {
            (rec[19], rec[20])
        } else {
            (rec[17], rec[18])
        };

        let start_beat = f64::from(pos_ticks) / ppq;
        let duration_beat = if dur_ticks == 0 {
            // FL Studio step-sequencer hits encode duration=0 -> 16th-note pulse.
            0.25
        } else {
            (f64::from(dur_ticks) / ppq).max(1.0 / 32.0)
        };
        let velocity = if raw_vel == 0 {
            100
        } else {
            i32::from(raw_vel).clamp(1, 127)
        };

        state
            .channels
            .entry(rack_channel)
            .or_insert_with(|| FlpChannel::new(true))
            .explicitly_defined = true;

        pat.notes_by_channel
            .entry(rack_channel)
            .or_default()
            .push(FlpParsedNote {
                pitch: i32::from(key).clamp(0, 127),
                start_beat,
                duration_beat,
                velocity,
                _pan: pan,
                _flags: flags,
            });
    }
}

fn read_flp_varint(buf: &[u8], start: usize) -> Result<(usize, usize), InteropError> {
    let mut pos = start;
    let mut value: usize = 0;
    let mut shift: u32 = 0;

    loop {
        if pos >= buf.len() {
            return Err(InteropError::Flp(
                "Unexpected EOF while reading FLP varint length".to_string(),
            ));
        }
        let byte = buf[pos];
        pos += 1;

        if shift >= usize::BITS {
            return Err(InteropError::Flp(
                "FLP varint length overflowed platform usize".to_string(),
            ));
        }

        let part = usize::from(byte & 0x7F)
            .checked_shl(shift)
            .ok_or_else(|| InteropError::Flp("FLP varint shift overflow".to_string()))?;
        value |= part;

        if (byte & 0x80) == 0 {
            return Ok((value, pos));
        }
        shift += 7;
    }
}

fn decode_flp_string(data: &[u8]) -> String {
    if data.is_empty() {
        return String::new();
    }

    // Explicit UTF-16LE BOM
    if data.len() >= 2 && data[0] == 0xFF && data[1] == 0xFE {
        return decode_utf16le(&data[2..]);
    }

    // Detect FL Studio 11.5+ null-terminated UTF-16LE text vs ASCII/UTF-8.
    if data.len() >= 4 && data.len().is_multiple_of(2) {
        let mut non_null_pairs = 0_usize;
        let mut ascii_utf16_pairs = 0_usize;
        for pair in data.as_chunks::<2>().0 {
            if *pair == [0, 0] {
                break;
            }
            non_null_pairs += 1;
            if pair[1] == 0 && pair[0] != 0 {
                ascii_utf16_pairs += 1;
            }
        }
        if non_null_pairs > 0 && ascii_utf16_pairs * 2 >= non_null_pairs && (data.ends_with(&[0, 0]) || ascii_utf16_pairs == non_null_pairs) {
            return decode_utf16le(data);
        }
    }

    let trimmed = match data.iter().position(|&b| b == 0) {
        Some(idx) => &data[..idx],
        None => data,
    };
    String::from_utf8_lossy(trimmed).trim().to_string()
}

fn decode_utf16le(data: &[u8]) -> String {
    let mut units = Vec::with_capacity(data.len() / 2);
    for pair in data.as_chunks::<2>().0 {
        let u = u16::from_le_bytes(*pair);
        if u == 0 {
            break;
        }
        units.push(u);
    }
    String::from_utf16_lossy(&units).trim().to_string()
}

fn fl_plugin_recommendation(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.contains("wrapper") {
        "Reload third-party VST/CLAP plugin in a Virgo CLAP/VST3 plugin slot"
    } else if lower.contains("fpc") || lower.contains("slicex") {
        "Virgo Drum Machine (drums engine)"
    } else if lower.contains("eq") || lower.contains("filter") {
        "Virgo Built-in EQ FX"
    } else if lower.contains("reeverb") || lower.contains("reverb") || lower.contains("convolver") {
        "Virgo Built-in Reverb FX"
    } else if lower.contains("delay") {
        "Virgo Built-in Delay FX"
    } else if lower.contains("limiter") {
        "Virgo Built-in Limiter FX"
    } else if lower.contains("comp") || lower.contains("maximus") || lower.contains("soundgoodizer") {
        "Virgo Built-in Compressor / Saturation FX"
    } else if lower.contains("chorus") || lower.contains("flang") || lower.contains("phas") {
        "Virgo Built-in Chorus FX"
    } else if lower.contains("gross beat") || lower.contains("effector") || lower.contains("love philter") {
        "Virgo Built-in FX / Automation or compatible CLAP/VST3 effect"
    } else if lower.contains("sytrus")
        || lower.contains("harmor")
        || lower.contains("harmless")
        || lower.contains("3x")
        || lower.contains("flex")
        || lower.contains("sakura")
        || lower.contains("gms")
        || lower.contains("poizone")
        || lower.contains("sawer")
        || lower.contains("keys")
        || lower.contains("directwave")
    {
        "Virgo Built-in Synth (subtractive/FM/wavetable) or compatible CLAP/VST3 synth"
    } else {
        "Virgo Built-in Synth/FX or compatible CLAP/VST3 plugin"
    }
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, InteropError> {
    if offset + 2 > bytes.len() {
        return Err(InteropError::Flp(format!(
            "Unexpected EOF reading u16 at offset {offset}"
        )));
    }
    Ok(u16::from_le_bytes([bytes[offset], bytes[offset + 1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, InteropError> {
    if offset + 4 > bytes.len() {
        return Err(InteropError::Flp(format!(
            "Unexpected EOF reading u32 at offset {offset}"
        )));
    }
    Ok(u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]))
}
