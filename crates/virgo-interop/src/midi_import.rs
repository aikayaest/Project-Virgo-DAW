//! Standard MIDI File (`.mid` SMF Format 0 & Format 1) importer using `midly`.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs;
use std::path::Path;

use midly::{Format, MetaMessage, MidiMessage, Smf, Timing, TrackEventKind};
use virgo_model::{
    Clip, InstrumentConfig, MidiNote, ProjectState, TempoChange, TempoCurve, TimeSignatureChange,
    Track, new_id, presets,
};

use crate::error::InteropError;
use crate::report::{
    ImportReport, ImportWarning, build_import_report, fallback_name_from_path, infer_bus,
    looks_like_drum_name, palette_color,
};

/// Import a Standard MIDI File (`.mid` / `.midi`) from disk into a Virgo [`ImportReport`].
pub fn import_mid_file(path: &Path) -> Result<ImportReport, InteropError> {
    let bytes = fs::read(path)?;
    let fallback = fallback_name_from_path(path, "Imported MIDI");
    import_mid_bytes(&bytes, &fallback)
}

/// Import Standard MIDI File bytes (SMF Format 0 or Format 1) into a Virgo [`ImportReport`].
pub fn import_mid_bytes(bytes: &[u8], fallback_name: &str) -> Result<ImportReport, InteropError> {
    if bytes.is_empty() {
        return Err(InteropError::Midi("MIDI byte buffer is empty".to_string()));
    }

    let smf = Smf::parse(bytes).map_err(|e| InteropError::Midi(format!("SMF parse failed: {e}")))?;

    let mut warnings: Vec<ImportWarning> = Vec::new();
    let tpq = match smf.header.timing {
        Timing::Metrical(ticks) => f64::from(ticks.as_int().max(1)),
        Timing::Timecode(fps, subframes) => {
            let ticks_per_sec = f64::from(fps.as_f32()) * f64::from(subframes.max(1));
            warnings.push(ImportWarning::warning(
                None,
                format!(
                    "SMF uses SMPTE timecode ({ticks_per_sec:.2} ticks/sec); converted to quarter-note beats at 120 BPM reference."
                ),
            ));
            // At 120 BPM, 1 beat = 0.5 seconds.
            (ticks_per_sec * 0.5).max(1.0)
        }
    };

    if smf.header.format == Format::Sequential {
        warnings.push(ImportWarning::info(
            None,
            "SMF Format 2 (sequential patterns) imported as parallel tracks.",
        ));
    }

    // Pass 1: Extract global meta events (tempo, time signature, key signature) across all tracks.
    let mut raw_tempos: BTreeMap<u64, f64> = BTreeMap::new();
    let mut raw_time_sigs: BTreeMap<u64, (u32, u32)> = BTreeMap::new();
    let mut first_key_sig: Option<(u64, i8, bool)> = None;
    let mut conductor_name: Option<String> = None;

    for (track_idx, events) in smf.tracks.iter().enumerate() {
        let mut abs_tick: u64 = 0;
        let mut has_midi_events = false;
        let mut track_name: Option<String> = None;

        for ev in events {
            abs_tick = abs_tick.saturating_add(u64::from(ev.delta.as_int()));
            match ev.kind {
                TrackEventKind::Midi { .. } => {
                    has_midi_events = true;
                }
                TrackEventKind::Meta(MetaMessage::TrackName(raw)) => {
                    let s = decode_midi_text(raw);
                    if !s.is_empty() && track_name.is_none() {
                        track_name = Some(s);
                    }
                }
                TrackEventKind::Meta(MetaMessage::Tempo(us_per_qtr)) => {
                    let us = us_per_qtr.as_int().max(1);
                    let bpm = (60_000_000.0 / f64::from(us)).clamp(20.0, 300.0);
                    raw_tempos.insert(abs_tick, bpm);
                }
                TrackEventKind::Meta(MetaMessage::TimeSignature(num, den_pow, _, _)) => {
                    let raw_num = u32::from(num.max(1));
                    let raw_den = 1_u32.checked_shl(u32::from(den_pow.min(7))).unwrap_or(4);
                    let clamped_num = raw_num.clamp(1, 16);
                    let valid_den = match raw_den {
                        1 | 2 | 4 | 8 | 16 => raw_den,
                        _ => {
                            warnings.push(ImportWarning::info(
                                None,
                                format!(
                                    "Adjusted unsupported MIDI time signature {raw_num}/{raw_den} to {clamped_num}/4."
                                ),
                            ));
                            4
                        }
                    };
                    raw_time_sigs.insert(abs_tick, (clamped_num, valid_den));
                }
                TrackEventKind::Meta(MetaMessage::KeySignature(sf, is_minor)) => {
                    let should_replace = first_key_sig.is_none_or(|(t, _, _)| abs_tick < t);
                    if should_replace {
                        first_key_sig = Some((abs_tick, sf, is_minor));
                    }
                }
                _ => {}
            }
        }

        if track_idx == 0
            && (smf.header.format == Format::SingleTrack || !has_midi_events)
            && let Some(name) = track_name
        {
            conductor_name = Some(name);
        }
    }

    let project_name = conductor_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if fallback_name.trim().is_empty() {
                "Imported MIDI".to_string()
            } else {
                fallback_name.trim().to_string()
            }
        });

    let mut project = ProjectState {
        name: project_name,
        genre: "Imported".to_string(),
        notes: format!(
            "Imported from Standard MIDI File ({:?}, {} TPQ).",
            smf.header.format, tpq as u32
        ),
        ..ProjectState::default()
    };

    // Populate transport BPM & tempo_map.
    if !raw_tempos.is_empty() {
        let mut tempo_map = Vec::with_capacity(raw_tempos.len());
        for (idx, (&tick, &bpm)) in raw_tempos.iter().enumerate() {
            let beat = tick as f64 / tpq;
            if idx == 0 {
                project.transport.bpm = bpm;
            }
            tempo_map.push(TempoChange {
                beat,
                bpm,
                curve: TempoCurve::Step,
            });
        }
        project.transport.tempo_map = tempo_map;
    } else {
        // SMF default tempo per MIDI 1.0 spec is 120 BPM.
        project.transport.bpm = 120.0;
    }

    // Populate transport time signature & time_sig_map (1-based bar numbers).
    if !raw_time_sigs.is_empty() {
        let mut time_sig_map: Vec<TimeSignatureChange> = Vec::with_capacity(raw_time_sigs.len());
        let mut cur_bar: u32 = 1;
        let mut cur_beat: f64 = 0.0;
        let mut cur_num: u32 = 4;
        let mut cur_den: u32 = 4;

        for (idx, (&tick, &(num, den))) in raw_time_sigs.iter().enumerate() {
            let ev_beat = tick as f64 / tpq;
            let bpb = (f64::from(cur_num) * (4.0 / f64::from(cur_den))).max(1.0);
            let delta_bars = ((ev_beat - cur_beat).max(0.0) / bpb).round() as u32;
            cur_bar = cur_bar.saturating_add(delta_bars);
            cur_beat = ev_beat;
            cur_num = num;
            cur_den = den;

            if idx == 0 {
                project.transport.time_signature_num = num;
                project.transport.time_signature_den = den;
            }

            if let Some(last) = time_sig_map.last_mut()
                && last.bar == cur_bar
            {
                last.numerator = num;
                last.denominator = den;
            } else {
                time_sig_map.push(TimeSignatureChange {
                    bar: cur_bar,
                    numerator: num,
                    denominator: den,
                });
            }
        }
        project.transport.time_sig_map = time_sig_map;
    }

    // Populate transport key & scale.
    if let Some((_, sf, is_minor)) = first_key_sig {
        let (key, scale) = fifths_to_key(sf, is_minor);
        project.transport.key = key.to_string();
        project.transport.scale = scale.to_string();
    }

    let bpb = (f64::from(project.transport.time_signature_num)
        * (4.0 / f64::from(project.transport.time_signature_den)))
    .max(1.0);

    // Pass 2: Convert MIDI tracks into Virgo tracks & clips.
    let mut virgo_tracks: Vec<Track> = Vec::new();

    for (track_idx, events) in smf.tracks.iter().enumerate() {
        let parsed = parse_smf_track(events, tpq);

        // Skip conductor-only Track 0 in Format 1 files.
        if smf.header.format != Format::SingleTrack
            && track_idx == 0
            && !parsed.has_any_midi
        {
            continue;
        }
        // Skip completely empty metadata-only auxiliary tracks.
        if !parsed.has_any_midi {
            continue;
        }

        let channels_with_notes: Vec<u8> = parsed
            .channels
            .iter()
            .filter(|(_, ch)| !ch.notes.is_empty())
            .map(|(&ch_num, _)| ch_num)
            .collect();

        let split_channels: Vec<u8> = if smf.header.format == Format::SingleTrack {
            if !channels_with_notes.is_empty() {
                channels_with_notes
            } else {
                parsed.channels.keys().copied().collect()
            }
        } else if channels_with_notes.len() > 1 {
            // Multiple channels with notes inside one Format 1 track -> split cleanly by channel.
            channels_with_notes
        } else if channels_with_notes.len() == 1 {
            channels_with_notes
        } else {
            // Track had controller/program events without notes (e.g. empty exported instrument track).
            parsed.channels.keys().take(1).copied().collect()
        };

        let multi_channel_split = split_channels.len() > 1;

        for ch_num in split_channels {
            let Some(ch_data) = parsed.channels.get(&ch_num) else {
                continue;
            };
            let color_idx = virgo_tracks.len();
            let base_name = if smf.header.format == Format::SingleTrack {
                if ch_num == 9 {
                    "Drums".to_string()
                } else if let Some(prog) = ch_data.program {
                    gm_program_name(prog).to_string()
                } else {
                    format!("MIDI Ch {}", ch_num + 1)
                }
            } else {
                let raw = parsed
                    .track_name
                    .clone()
                    .unwrap_or_else(|| format!("Track {}", color_idx + 1));
                if multi_channel_split {
                    if ch_num == 9 {
                        format!("{raw} (Drums)")
                    } else {
                        format!("{raw} (Ch {})", ch_num + 1)
                    }
                } else {
                    raw
                }
            };

            let track = build_virgo_track_from_channel(
                &base_name,
                parsed.instrument_name.as_deref(),
                ch_num,
                ch_data,
                bpb,
                color_idx,
            );
            virgo_tracks.push(track);
        }
    }

    project.tracks = virgo_tracks;

    Ok(build_import_report("midi", project, Vec::new(), warnings))
}

#[derive(Default)]
struct ChannelAccum {
    volume_cc: Option<u8>,
    pan_cc: Option<u8>,
    bank_msb: u8,
    program: Option<u8>,
    notes: Vec<MidiNote>,
}

struct ParsedSmfTrack {
    track_name: Option<String>,
    instrument_name: Option<String>,
    has_any_midi: bool,
    channels: BTreeMap<u8, ChannelAccum>,
}

fn parse_smf_track(events: &[midly::TrackEvent<'_>], tpq: f64) -> ParsedSmfTrack {
    let mut track_name: Option<String> = None;
    let mut instrument_name: Option<String> = None;
    let mut has_any_midi = false;
    let mut channels: BTreeMap<u8, ChannelAccum> = BTreeMap::new();
    let mut active_notes: HashMap<(u8, u8), VecDeque<(u64, u8)>> = HashMap::new();

    let mut abs_tick: u64 = 0;

    for ev in events {
        abs_tick = abs_tick.saturating_add(u64::from(ev.delta.as_int()));
        match ev.kind {
            TrackEventKind::Meta(MetaMessage::TrackName(raw)) => {
                let s = decode_midi_text(raw);
                if !s.is_empty() && track_name.is_none() {
                    track_name = Some(s);
                }
            }
            TrackEventKind::Meta(MetaMessage::InstrumentName(raw)) => {
                let s = decode_midi_text(raw);
                if !s.is_empty() && instrument_name.is_none() {
                    instrument_name = Some(s);
                }
            }
            TrackEventKind::Midi { channel, message } => {
                has_any_midi = true;
                let ch = channel.as_int();
                let entry = channels.entry(ch).or_default();

                match message {
                    MidiMessage::NoteOn { key, vel } => {
                        let k = key.as_int();
                        let v = vel.as_int();
                        if v > 0 {
                            active_notes.entry((ch, k)).or_default().push_back((abs_tick, v));
                        } else if let Some(queue) = active_notes.get_mut(&(ch, k))
                            && let Some((start_tick, start_vel)) = queue.pop_front()
                        {
                            entry.notes.push(make_midi_note(start_tick, abs_tick, k, start_vel, tpq));
                        }
                    }
                    MidiMessage::NoteOff { key, .. } => {
                        let k = key.as_int();
                        if let Some(queue) = active_notes.get_mut(&(ch, k))
                            && let Some((start_tick, start_vel)) = queue.pop_front()
                        {
                            entry.notes.push(make_midi_note(start_tick, abs_tick, k, start_vel, tpq));
                        }
                    }
                    MidiMessage::Controller { controller, value } => match controller.as_int() {
                        0 => entry.bank_msb = value.as_int(),
                        7 => {
                            if entry.volume_cc.is_none() {
                                entry.volume_cc = Some(value.as_int());
                            }
                        }
                        10 if entry.pan_cc.is_none() => {
                            entry.pan_cc = Some(value.as_int());
                        }
                        _ => {}
                    },
                    MidiMessage::ProgramChange { program } if entry.program.is_none() => {
                        entry.program = Some(program.as_int());
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    // Close any hanging NoteOn events cleanly at EndOfTrack.
    let min_tail_ticks = (tpq * 0.25).round().max(1.0) as u64;
    for ((ch, key), mut queue) in active_notes {
        let entry = channels.entry(ch).or_default();
        while let Some((start_tick, start_vel)) = queue.pop_front() {
            let end_tick = abs_tick.max(start_tick.saturating_add(min_tail_ticks));
            entry
                .notes
                .push(make_midi_note(start_tick, end_tick, key, start_vel, tpq));
        }
    }

    for ch in channels.values_mut() {
        ch.notes.sort_by(|a, b| {
            a.start_beat
                .total_cmp(&b.start_beat)
                .then_with(|| a.pitch.cmp(&b.pitch))
        });
    }

    ParsedSmfTrack {
        track_name,
        instrument_name,
        has_any_midi,
        channels,
    }
}

fn make_midi_note(start_tick: u64, end_tick: u64, key: u8, vel: u8, tpq: f64) -> MidiNote {
    let start_beat = start_tick as f64 / tpq;
    let raw_dur = end_tick.saturating_sub(start_tick) as f64 / tpq;
    let duration_beat = raw_dur.max(1.0 / 32.0);
    MidiNote {
        id: new_id("note"),
        pitch: i32::from(key.min(127)),
        start_beat,
        duration_beat,
        velocity: i32::from(vel).clamp(1, 127),
        lyric: None,
    }
}

fn build_virgo_track_from_channel(
    name: &str,
    instrument_name: Option<&str>,
    ch_num: u8,
    ch_data: &ChannelAccum,
    beats_per_bar: f64,
    color_idx: usize,
) -> Track {
    let is_drums = ch_num == 9 || looks_like_drum_name(name);
    let track_type = if is_drums { "drums" } else { "midi" };
    let bus = infer_bus(name, track_type);

    // Exact inverse of `virgo_media::daw_export::build_mid_bytes` CC7/CC10 scaling.
    let volume = ch_data
        .volume_cc
        .map_or(0.8, |v| (f64::from(v) / 127.0) * 1.25)
        .clamp(0.0, 2.0);
    let pan = ch_data
        .pan_cc
        .map_or(0.0, |p| (f64::from(p) / 127.0) * 2.0 - 1.0)
        .clamp(-1.0, 1.0);

    let instrument = build_instrument_config(is_drums, instrument_name, ch_data);

    let mut clips = Vec::new();
    if !ch_data.notes.is_empty() {
        let max_end = ch_data
            .notes
            .iter()
            .map(|n| n.start_beat + n.duration_beat)
            .fold(0.0_f64, f64::max);
        let duration_beats = ((max_end / beats_per_bar).ceil() * beats_per_bar)
            .max(beats_per_bar)
            .max(max_end);

        clips.push(Clip {
            id: new_id("clip"),
            name: format!("{name} Clip"),
            clip_type: "midi".to_string(),
            start_beat: 0.0,
            duration_beats,
            notes: ch_data.notes.clone(),
            ..Clip::default()
        });
    }

    Track {
        id: new_id("trk"),
        name: name.to_string(),
        track_type: track_type.to_string(),
        bus,
        color: palette_color(color_idx),
        volume,
        pan,
        instrument,
        clips,
        ..Track::default()
    }
}

fn build_instrument_config(
    is_drums: bool,
    instrument_name: Option<&str>,
    ch_data: &ChannelAccum,
) -> InstrumentConfig {
    if is_drums {
        return InstrumentConfig {
            engine: "drums".to_string(),
            preset_name: instrument_name
                .filter(|s| !s.is_empty())
                .unwrap_or("synthpop_80s")
                .to_string(),
            drum_kit: "synthpop_80s".to_string(),
            ..InstrumentConfig::default()
        };
    }

    // If the MIDI InstrumentName matches a built-in Virgo synth preset, restore it faithfully.
    if let Some(inst_name) = instrument_name
        && let Some(synth_params) = presets::synth_preset_params(inst_name)
    {
        return InstrumentConfig {
            engine: "synth".to_string(),
            preset_name: inst_name.to_string(),
            synth: synth_params,
            ..InstrumentConfig::default()
        };
    }

    if let Some(program) = ch_data.program {
        let preset_name = instrument_name
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| gm_program_name(program).to_string());
        return InstrumentConfig {
            engine: "sf2".to_string(),
            preset_name,
            sf2_bank: i32::from(ch_data.bank_msb),
            sf2_program: i32::from(program),
            ..InstrumentConfig::default()
        };
    }

    let mut cfg = InstrumentConfig::default();
    if let Some(inst_name) = instrument_name
        && !inst_name.is_empty()
    {
        cfg.preset_name = inst_name.to_string();
    }
    cfg
}

fn decode_midi_text(raw: &[u8]) -> String {
    String::from_utf8_lossy(raw)
        .trim_matches(|c: char| c == '\0' || c.is_whitespace())
        .to_string()
}

/// Exact inverse of `virgo_media::daw_export::key_to_fifths`.
fn fifths_to_key(sf: i8, is_minor: bool) -> (&'static str, &'static str) {
    if is_minor {
        let key = match sf {
            -7 => "Ab",
            -6 => "Eb",
            -5 => "Bb",
            -4 => "F",
            -3 => "C",
            -2 => "G",
            -1 => "D",
            0 => "A",
            1 => "E",
            2 => "B",
            3 => "F#",
            4 => "C#",
            5 => "G#",
            6 => "D#",
            7 => "A#",
            _ => "A",
        };
        (key, "minor")
    } else {
        let key = match sf {
            -7 => "Cb",
            -6 => "Gb",
            -5 => "Db",
            -4 => "Ab",
            -3 => "Eb",
            -2 => "Bb",
            -1 => "F",
            0 => "C",
            1 => "G",
            2 => "D",
            3 => "A",
            4 => "E",
            5 => "B",
            6 => "F#",
            7 => "C#",
            _ => "C",
        };
        (key, "major")
    }
}

/// General MIDI Level 1 instrument names (programs 0..=127).
fn gm_program_name(program: u8) -> &'static str {
    const GM_NAMES: [&str; 128] = [
        "Acoustic Grand Piano", "Bright Acoustic Piano", "Electric Grand Piano", "Honky-tonk Piano",
        "Electric Piano 1", "Electric Piano 2", "Harpsichord", "Clavinet",
        "Celesta", "Glockenspiel", "Music Box", "Vibraphone",
        "Marimba", "Xylophone", "Tubular Bells", "Dulcimer",
        "Drawbar Organ", "Percussive Organ", "Rock Organ", "Church Organ",
        "Reed Organ", "Accordion", "Harmonica", "Tango Accordion",
        "Acoustic Guitar (nylon)", "Acoustic Guitar (steel)", "Electric Guitar (jazz)", "Electric Guitar (clean)",
        "Electric Guitar (muted)", "Overdriven Guitar", "Distortion Guitar", "Guitar Harmonics",
        "Acoustic Bass", "Electric Bass (finger)", "Electric Bass (pick)", "Fretless Bass",
        "Slap Bass 1", "Slap Bass 2", "Synth Bass 1", "Synth Bass 2",
        "Violin", "Viola", "Cello", "Contrabass",
        "Tremolo Strings", "Pizzicato Strings", "Orchestral Harp", "Timpani",
        "String Ensemble 1", "String Ensemble 2", "Synth Strings 1", "Synth Strings 2",
        "Choir Aahs", "Voice Oohs", "Synth Choir", "Orchestra Hit",
        "Trumpet", "Trombone", "Tuba", "Muted Trumpet",
        "French Horn", "Brass Section", "Synth Brass 1", "Synth Brass 2",
        "Soprano Sax", "Alto Sax", "Tenor Sax", "Baritone Sax",
        "Oboe", "English Horn", "Bassoon", "Clarinet",
        "Piccolo", "Flute", "Recorder", "Pan Flute",
        "Blown Bottle", "Shakuhachi", "Whistle", "Ocarina",
        "Lead 1 (square)", "Lead 2 (sawtooth)", "Lead 3 (calliope)", "Lead 4 (chiff)",
        "Lead 5 (charang)", "Lead 6 (voice)", "Lead 7 (fifths)", "Lead 8 (bass + lead)",
        "Pad 1 (new age)", "Pad 2 (warm)", "Pad 3 (polysynth)", "Pad 4 (choir)",
        "Pad 5 (bowed)", "Pad 6 (metallic)", "Pad 7 (halo)", "Pad 8 (sweep)",
        "FX 1 (rain)", "FX 2 (soundtrack)", "FX 3 (crystal)", "FX 4 (atmosphere)",
        "FX 5 (brightness)", "FX 6 (goblins)", "FX 7 (echoes)", "FX 8 (sci-fi)",
        "Sitar", "Banjo", "Shamisen", "Koto",
        "Kalimba", "Bagpipe", "Fiddle", "Shanai",
        "Tinkle Bell", "Agogo", "Steel Drums", "Woodblock",
        "Taiko Drum", "Melodic Tom", "Synth Drum", "Reverse Cymbal",
        "Guitar Fret Noise", "Breath Noise", "Seashore", "Bird Tweet",
        "Telephone Ring", "Helicopter", "Applause", "Gunshot",
    ];
    GM_NAMES[usize::from(program & 0x7F)]
}
