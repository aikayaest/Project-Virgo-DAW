//! Pure-Rust DAW interchange exporters:
//! - `.mid`        — Standard Multi-Track MIDI File (SMF Format 1, 480 TPQ) via `midly`
//! - `.dawproject` — Open Universal DAWproject v1.0 ZIP+XML archive via `quick-xml` + `zip`
//! - `.virgodaw`   — Self-contained portable Virgo Studio verification bundle (`project.json` +
//!   `assets/audio/*` + `.mid` + `.dawproject` + SHA-256 `manifest.json`)

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use midly::num::{u4, u7, u15, u24, u28};
use midly::{Format, Header, MetaMessage, MidiMessage, Smf, Timing, TrackEvent, TrackEventKind};
use quick_xml::Writer;
use quick_xml::events::{BytesDecl, BytesText, Event};
use serde::{Deserialize, Serialize};
use serde_json::json;
use virgo_model::{ProjectState, Track, utc_now};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::decode::decode_audio_file;
use crate::error::MediaError;

/// Standard MIDI ticks per quarter note (480 TPQ / PPQ).
pub const PPQ: u16 = 480;

/// Result summary returned by `export_daw_package`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DawExportResult {
    pub format: String,
    pub include_stems: bool,
    pub output_dir: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub midi_path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dawproject_path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub virgodaw_path: Option<PathBuf>,
}

/// Sanitize a project or track name into a safe cross-platform filename slug.
#[must_use]
pub fn safe_filename(name: &str) -> String {
    let keep: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let slug = keep.trim().replace(' ', "_");
    if slug.is_empty() {
        "export".to_string()
    } else {
        slug
    }
}

/// Compute the total timeline duration of a project in beats (matching Virgo v1 `renderer.py`).
#[must_use]
pub fn compute_project_total_beats(project: &ProjectState) -> f64 {
    let min_four_bars = project.transport.total_beats_for_bars(4).max(16.0);
    let mut max_beat = 0.0_f64;

    for track in &project.tracks {
        for clip in &track.clips {
            let end = clip.start_beat + clip.duration_beats;
            if end.is_finite() && end > max_beat {
                max_beat = end;
            }
        }
        if let Some(ref seq) = track.step_sequencer
            && seq.lanes.iter().any(|l| l.steps.iter().any(|&s| s))
        {
            max_beat = max_beat.max(16.0_f64.max(project.transport.loop_end_beat));
        }
    }

    if max_beat < 4.0 {
        max_beat = min_four_bars.max(project.transport.loop_end_beat);
    }

    max_beat
}

// ===========================================================================
// 1. STANDARD MULTI-TRACK MIDI (.mid SMF Format 1, 480 TPQ)
// ===========================================================================

#[derive(Debug, Clone)]
struct CollectedNote {
    pitch: i32,
    start_beat: f64,
    duration_beat: f64,
    velocity: i32,
}

fn is_audio_track(track: &Track) -> bool {
    track.track_type == "audio" || track.instrument.engine == "audio"
}

fn is_drum_track(track: &Track) -> bool {
    track.track_type == "drums" || track.instrument.engine == "drums"
}

fn collect_track_midi_events(track: &Track, total_beats: f64) -> Vec<CollectedNote> {
    let mut notes = Vec::new();

    for clip in &track.clips {
        if clip.clip_type != "midi" {
            continue;
        }
        for n in &clip.notes {
            if n.start_beat < clip.duration_beats {
                let dur = n
                    .duration_beat
                    .min((clip.duration_beats - n.start_beat).max(0.05));
                notes.push(CollectedNote {
                    pitch: n.pitch,
                    start_beat: clip.start_beat + n.start_beat,
                    duration_beat: dur,
                    velocity: n.velocity,
                });
            }
        }
    }

    if is_drum_track(track)
        && let Some(ref seq) = track.step_sequencer
        && seq.lanes.iter().any(|l| l.steps.iter().any(|&s| s))
    {
        let step_beats = 0.25_f64;
        let pat_len = seq.length.max(1);
        let total_steps = (total_beats / step_beats).ceil().max(0.0) as usize;

        for gi in 0..total_steps {
            let s_idx = gi % pat_len;
            let swing_off = if s_idx % 2 == 1 {
                seq.swing * 0.5 * step_beats
            } else {
                0.0
            };
            let beat = (gi as f64) * step_beats + swing_off;
            if beat >= total_beats {
                break;
            }
            for lane in &seq.lanes {
                if lane.steps.get(s_idx).copied().unwrap_or(false) {
                    let vel = lane.velocities.get(s_idx).copied().unwrap_or(105);
                    notes.push(CollectedNote {
                        pitch: lane.midi_note,
                        start_beat: beat,
                        duration_beat: 0.20,
                        velocity: vel,
                    });
                }
            }
        }
    }

    notes
}

fn key_to_fifths(key: &str, is_minor: bool) -> i8 {
    let major_fifths: i8 = match key.trim() {
        "C" => 0,
        "G" => 1,
        "D" => 2,
        "A" => 3,
        "E" => 4,
        "B" => 5,
        "F#" => 6,
        "Gb" => -6,
        "Db" => -5,
        "C#" => 7,
        "Ab" | "G#" => -4,
        "Eb" | "D#" => -3,
        "Bb" | "A#" => -2,
        "F" => -1,
        _ => 0,
    };
    if !is_minor {
        return major_fifths;
    }
    // Relative major is 3 fifths flatward (e.g. A minor -> 0, C minor -> -3, E minor -> +1).
    let mut minor_fifths = major_fifths - 3;
    if minor_fifths < -7 {
        minor_fifths += 12;
    } else if minor_fifths > 7 {
        minor_fifths -= 12;
    }
    minor_fifths
}

fn is_minor_scale(scale: &str) -> bool {
    let lower = scale.to_ascii_lowercase();
    ["minor", "dorian", "phrygian", "locrian", "aeolian"]
        .iter()
        .any(|k| lower.contains(k))
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> Vec<u8> {
    let mut end = 0;
    for (idx, ch) in s.char_indices() {
        let next = idx + ch.len_utf8();
        if next > max_bytes {
            break;
        }
        end = next;
    }
    s.as_bytes()[..end].to_vec()
}

/// Build an SMF Format 1 (480 TPQ) `.mid` byte buffer in memory using `midly`.
pub fn build_mid_bytes(project: &ProjectState) -> Result<Vec<u8>, MediaError> {
    let tr = &project.transport;
    let total_beats = compute_project_total_beats(project);

    let us_per_quarter = (60_000_000.0 / tr.bpm.max(20.0))
        .round()
        .clamp(100_000.0, 16_777_215.0) as u32;
    let den_pow = (f64::from(tr.time_signature_den.max(1)))
        .log2()
        .round()
        .clamp(0.0, 7.0) as u8;
    let ts_num = tr.time_signature_num.clamp(1, 255) as u8;
    let minor = is_minor_scale(&tr.scale);
    let sf_val = key_to_fifths(&tr.key, minor);

    // Pre-allocate all owned byte buffers for meta text events so `Smf<'_>` can borrow cleanly.
    let project_name_bytes = truncate_utf8_bytes(&project.name, 120);

    struct OwnedTrackMeta {
        track_name: Vec<u8>,
        instrument_name: Vec<u8>,
        channel: u8,
        is_drums: bool,
        vol_cc: u8,
        pan_cc: u8,
        program: u8,
        notes: Vec<CollectedNote>,
        ccs: Vec<(f64, u8, u8)>,
    }

    let mut owned_tracks = Vec::new();
    let mut next_ch: u8 = 0;

    for trk in &project.tracks {
        if is_audio_track(trk) {
            continue;
        }
        let drums = is_drum_track(trk);
        let ch = if drums {
            9
        } else {
            if next_ch == 9 {
                next_ch = 10;
            }
            let assigned = next_ch % 16;
            next_ch = next_ch.wrapping_add(1);
            assigned
        };

        let vol_cc = ((trk.volume / 1.25).clamp(0.0, 1.0) * 127.0)
            .round()
            .clamp(0.0, 127.0) as u8;
        let pan_cc = (((trk.pan + 1.0) * 0.5).clamp(0.0, 1.0) * 127.0)
            .round()
            .clamp(0.0, 127.0) as u8;
        let program = if trk.instrument.engine == "sf2" {
            trk.instrument.sf2_program.clamp(0, 127) as u8
        } else {
            0
        };

        let mut ccs = Vec::new();
        for clip in &trk.clips {
            if clip.clip_type == "midi" && !clip.muted {
                for ev in &clip.cc_events {
                    if ev.beat.is_finite() && ev.beat >= 0.0 && ev.beat <= clip.duration_beats + 0.01 {
                        ccs.push((
                            (clip.start_beat + ev.beat).max(0.0),
                            ev.cc.min(127),
                            ev.value.min(127),
                        ));
                    }
                }
            }
        }

        owned_tracks.push(OwnedTrackMeta {
            track_name: truncate_utf8_bytes(&trk.name, 120),
            instrument_name: truncate_utf8_bytes(&trk.instrument.preset_name, 120),
            channel: ch,
            is_drums: drums,
            vol_cc,
            pan_cc,
            program,
            notes: collect_track_midi_events(trk, total_beats),
            ccs,
        });
    }

    let header = Header::new(Format::Parallel, Timing::Metrical(u15::new(PPQ)));
    let mut smf = Smf::new(header);

    // Track 0: Conductor track (Name, Tempo map + sampled ramps, Time Signature map, Key Signature)
    let compiled_map = tr.compile_tempo_map();
    let mut cond_timed: Vec<(u32, u8, TrackEventKind<'_>)> = vec![
        (
            0,
            0,
            TrackEventKind::Meta(MetaMessage::TrackName(&project_name_bytes)),
        ),
        (
            0,
            3,
            TrackEventKind::Meta(MetaMessage::KeySignature(sf_val, minor)),
        ),
    ];

    let bpm_to_us = |b: f64| -> u32 {
        (60_000_000.0 / b.clamp(20.0, 300.0))
            .round()
            .clamp(100_000.0, 16_777_215.0) as u32
    };
    let beat_to_tick = |b: f64| -> u32 { (b.max(0.0) * f64::from(PPQ)).round() as u32 };

    let init_tempo_us = bpm_to_us(compiled_map.bpm_at_beat(0.0));
    cond_timed.push((
        0,
        1,
        TrackEventKind::Meta(MetaMessage::Tempo(u24::new(init_tempo_us))),
    ));
    let _ = us_per_quarter;
    let mut prev_b = 0.0_f64;
    for pt in compiled_map.tempo_points() {
        if pt.beat <= 1e-6 {
            continue;
        }
        if pt.curve == virgo_model::TempoCurve::Ramp && pt.beat > prev_b + 0.5 {
            let mut b = prev_b + 0.5;
            while b < pt.beat - 1e-3 {
                cond_timed.push((
                    beat_to_tick(b),
                    1,
                    TrackEventKind::Meta(MetaMessage::Tempo(u24::new(bpm_to_us(
                        compiled_map.bpm_at_beat(b),
                    )))),
                ));
                b += 0.5;
            }
        }
        cond_timed.push((
            beat_to_tick(pt.beat),
            1,
            TrackEventKind::Meta(MetaMessage::Tempo(u24::new(bpm_to_us(pt.bpm)))),
        ));
        prev_b = pt.beat;
    }

    if compiled_map.meter_segments().is_empty() {
        cond_timed.push((
            0,
            2,
            TrackEventKind::Meta(MetaMessage::TimeSignature(ts_num, den_pow, 24, 8)),
        ));
    } else {
        for &(seg_beat, _bar, num, den) in compiled_map.meter_segments() {
            let dp = (f64::from(den.max(1))).log2().round().clamp(0.0, 7.0) as u8;
            cond_timed.push((
                beat_to_tick(seg_beat),
                2,
                TrackEventKind::Meta(MetaMessage::TimeSignature(
                    num.clamp(1, 255) as u8,
                    dp,
                    24,
                    8,
                )),
            ));
        }
    }

    cond_timed.sort_by_key(|(tick, order, _)| (*tick, *order));
    let mut conductor: Vec<TrackEvent<'_>> = Vec::with_capacity(cond_timed.len() + 1);
    let mut last_tick = 0_u32;
    for (tick, _, kind) in cond_timed {
        let delta = tick.saturating_sub(last_tick);
        last_tick = tick;
        conductor.push(TrackEvent {
            delta: u28::new(delta.min(0x0FFF_FFFF)),
            kind,
        });
    }
    conductor.push(TrackEvent {
        delta: u28::new(0),
        kind: TrackEventKind::Meta(MetaMessage::EndOfTrack),
    });
    smf.tracks.push(conductor);

    // Instrument & drum tracks
    for meta in &owned_tracks {
        let ch = u4::new(meta.channel & 0x0F);
        let mut timed: Vec<(u32, u8, TrackEventKind<'_>)> = Vec::with_capacity(
            5 + meta.notes.len() * 2,
        );

        timed.push((
            0,
            0,
            TrackEventKind::Meta(MetaMessage::TrackName(&meta.track_name)),
        ));
        timed.push((
            0,
            1,
            TrackEventKind::Meta(MetaMessage::InstrumentName(&meta.instrument_name)),
        ));
        timed.push((
            0,
            2,
            TrackEventKind::Midi {
                channel: ch,
                message: MidiMessage::Controller {
                    controller: u7::new(7),
                    value: u7::new(meta.vol_cc),
                },
            },
        ));
        timed.push((
            0,
            3,
            TrackEventKind::Midi {
                channel: ch,
                message: MidiMessage::Controller {
                    controller: u7::new(10),
                    value: u7::new(meta.pan_cc),
                },
            },
        ));
        if !meta.is_drums {
            timed.push((
                0,
                4,
                TrackEventKind::Midi {
                    channel: ch,
                    message: MidiMessage::ProgramChange {
                        program: u7::new(meta.program),
                    },
                },
            ));
        }

        for &(cc_beat, cc_num, cc_val) in &meta.ccs {
            let tick = (cc_beat * f64::from(PPQ))
                .round()
                .clamp(0.0, f64::from(u32::MAX - 24)) as u32;
            timed.push((
                tick,
                15,
                TrackEventKind::Midi {
                    channel: ch,
                    message: MidiMessage::Controller {
                        controller: u7::new(cc_num.min(127)),
                        value: u7::new(cc_val.min(127)),
                    },
                },
            ));
        }

        for note in &meta.notes {
            let st_tick = (note.start_beat * f64::from(PPQ))
                .round()
                .clamp(0.0, f64::from(u32::MAX - 24)) as u32;
            let raw_en = ((note.start_beat + note.duration_beat) * f64::from(PPQ))
                .round()
                .clamp(0.0, f64::from(u32::MAX)) as u32;
            let en_tick = raw_en.max(st_tick.saturating_add(12));
            let key = u7::new(note.pitch.clamp(0, 127) as u8);
            let vel = u7::new(note.velocity.clamp(1, 127) as u8);

            // Sort NoteOff (order 10) before NoteOn (order 20) at identical tick.
            timed.push((
                st_tick,
                20,
                TrackEventKind::Midi {
                    channel: ch,
                    message: MidiMessage::NoteOn { key, vel },
                },
            ));
            timed.push((
                en_tick,
                10,
                TrackEventKind::Midi {
                    channel: ch,
                    message: MidiMessage::NoteOff {
                        key,
                        vel: u7::new(0),
                    },
                },
            ));
        }

        timed.sort_by_key(|&(tick, order, _)| (tick, order));

        let mut track_events: Vec<TrackEvent<'_>> = Vec::with_capacity(timed.len() + 1);
        let mut prev_tick: u32 = 0;
        for (tick, _, kind) in timed {
            let delta = tick.saturating_sub(prev_tick).min(0x0FFF_FFFF);
            prev_tick = tick;
            track_events.push(TrackEvent {
                delta: u28::new(delta),
                kind,
            });
        }
        track_events.push(TrackEvent {
            delta: u28::new(0),
            kind: TrackEventKind::Meta(MetaMessage::EndOfTrack),
        });

        smf.tracks.push(track_events);
    }

    let mut out = Vec::new();
    smf.write_std(&mut out)
        .map_err(|e| MediaError::Midi(format!("Failed writing SMF binary: {e}")))?;
    Ok(out)
}

/// Export a Virgo project as a spec-compliant Multi-Track Standard MIDI File
/// (SMF Format 1, 480 TPQ) using `midly`.
pub fn export_mid_file(project: &ProjectState, dest_path: &Path) -> Result<PathBuf, MediaError> {
    let bytes = build_mid_bytes(project)?;
    ensure_parent_dir(dest_path)?;
    fs::write(dest_path, bytes)?;
    Ok(dest_path.to_path_buf())
}

// ===========================================================================
// 2. OPEN UNIVERSAL .DAWPROJECT v1.0 (ZIP + XML)
// ===========================================================================

struct AudioHeaderMeta {
    sample_rate: u32,
    channels: u16,
    duration_sec: f64,
}

fn resolve_audio_file(raw_path: Option<&str>, project_dir: &Path) -> Option<PathBuf> {
    let raw = raw_path?.trim();
    if raw.is_empty() {
        return None;
    }
    let p = Path::new(raw);
    let candidate = if p.is_absolute() {
        p.to_path_buf()
    } else {
        project_dir.join(p)
    };
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

fn inspect_audio_metadata(path: &Path) -> Result<AudioHeaderMeta, MediaError> {
    if let Ok(reader) = hound::WavReader::open(path) {
        let spec = reader.spec();
        if spec.channels > 0 && spec.sample_rate > 0 {
            let frames = u64::from(reader.len()) / u64::from(spec.channels);
            let duration_sec = (frames as f64) / f64::from(spec.sample_rate);
            return Ok(AudioHeaderMeta {
                sample_rate: spec.sample_rate,
                channels: spec.channels,
                duration_sec,
            });
        }
    }

    let decoded = decode_audio_file(path)?;
    Ok(AudioHeaderMeta {
        sample_rate: decoded.sample_rate,
        channels: 2,
        duration_sec: decoded.duration_sec(),
    })
}

fn build_dawproject_metadata_xml(project: &ProjectState) -> Result<Vec<u8>, MediaError> {
    let tr = &project.transport;
    let comment = format!(
        "Created in Virgo Studio \u{00b7} {} BPM \u{00b7} {}/{} \u{00b7} {} {} \u{00b7} Exported {}",
        tr.bpm, tr.time_signature_num, tr.time_signature_den, tr.key, tr.scale, utc_now()
    );

    let mut writer = Writer::new_with_indent(Vec::new(), b' ', 2);
    writer
        .write_event(Event::Decl(BytesDecl::new(
            "1.0",
            Some("UTF-8"),
            Some("yes"),
        )))
        .map_err(|e| MediaError::Xml(e.to_string()))?;

    writer
        .create_element("MetaData")
        .write_inner_content(|w| -> Result<(), std::io::Error> {
            w.create_element("Title")
                .write_text_content(BytesText::new(&project.name))?;
            w.create_element("Artist")
                .write_text_content(BytesText::new("Virgo DAW Producer"))?;
            w.create_element("Genre")
                .write_text_content(BytesText::new(&project.genre))?;
            w.create_element("Comment")
                .write_text_content(BytesText::new(&comment))?;
            Ok(())
        })
        .map_err(|e| MediaError::Xml(e.to_string()))?;

    Ok(writer.into_inner())
}

type EmbeddedAudioList = Vec<(String, PathBuf)>;

fn build_dawproject_project_xml(
    project: &ProjectState,
    project_dir: &Path,
    include_audio: bool,
    rendered_track_stems: Option<&HashMap<String, PathBuf>>,
) -> Result<(Vec<u8>, EmbeddedAudioList), MediaError> {
    let tr = &project.transport;
    let total_beats = compute_project_total_beats(project);

    let mut embedded_audio: Vec<(String, PathBuf)> = Vec::new();
    let mut writer = Writer::new_with_indent(Vec::new(), b' ', 2);

    writer
        .write_event(Event::Decl(BytesDecl::new(
            "1.0",
            Some("UTF-8"),
            Some("yes"),
        )))
        .map_err(|e| MediaError::Xml(e.to_string()))?;

    let bpm_str = format!("{:.3}", tr.bpm);
    let ts_num_str = tr.time_signature_num.to_string();
    let ts_den_str = tr.time_signature_den.to_string();
    let master_vol_str = format!("{:.4}", tr.master_volume);

    let mut xml_err: Option<MediaError> = None;

    writer
        .create_element("Project")
        .with_attribute(("version", "1.0"))
        .write_inner_content(|w| -> Result<(), std::io::Error> {
            w.create_element("Application")
                .with_attributes([("name", "Virgo Studio"), ("version", "2.0.0")])
                .write_empty()?;

            // <Transport>
            w.create_element("Transport")
                .write_inner_content(|tw| {
                    tw.create_element("Tempo")
                        .with_attributes([
                            ("id", "tempo_main"),
                            ("value", bpm_str.as_str()),
                            ("unit", "bpm"),
                        ])
                        .write_empty()?;
                    tw.create_element("TimeSignature")
                        .with_attributes([
                            ("id", "ts_main"),
                            ("numerator", ts_num_str.as_str()),
                            ("denominator", ts_den_str.as_str()),
                        ])
                        .write_empty()?;
                    Ok(())
                })?;

            // <Structure>
            w.create_element("Structure")
                .write_inner_content(|sw| {
                    // Master track
                    sw.create_element("Track")
                        .with_attributes([
                            ("id", "trk_master"),
                            ("name", "Master"),
                            ("contentType", "audio"),
                            ("loaded", "true"),
                        ])
                        .write_inner_content(|mw| {
                            mw.create_element("Channel")
                                .with_attributes([
                                    ("id", "ch_master"),
                                    ("role", "master"),
                                    ("audioChannels", "2"),
                                    ("solo", "false"),
                                ])
                                .write_inner_content(|cw| {
                                    cw.create_element("Volume")
                                        .with_attributes([
                                            ("id", "vol_master"),
                                            ("value", master_vol_str.as_str()),
                                            ("unit", "linear"),
                                        ])
                                        .write_empty()?;
                                    cw.create_element("Pan")
                                        .with_attributes([
                                            ("id", "pan_master"),
                                            ("value", "0.5000"),
                                            ("unit", "normalized"),
                                        ])
                                        .write_empty()?;
                                    cw.create_element("Mute")
                                        .with_attributes([("id", "mute_master"), ("value", "false")])
                                        .write_empty()?;
                                    Ok(())
                                })?;
                            Ok(())
                        })?;

                    for trk in &project.tracks {
                        let audio_trk = is_audio_track(trk);
                        let has_stem = include_audio
                            && rendered_track_stems
                                .and_then(|m| m.get(&trk.id))
                                .is_some_and(|p| p.is_file());
                        let content_type = if audio_trk {
                            "audio"
                        } else if has_stem {
                            "notes audio"
                        } else {
                            "notes"
                        };

                        let ch_id = format!("ch_{}", trk.id);
                        let vol_id = format!("vol_{}", trk.id);
                        let pan_id = format!("pan_{}", trk.id);
                        let mute_id = format!("mute_{}", trk.id);
                        let vol_val = format!("{:.4}", trk.volume);
                        let pan_val = format!("{:.4}", (trk.pan + 1.0) * 0.5);
                        let solo_str = if trk.solo { "true" } else { "false" };
                        let mute_str = if trk.mute { "true" } else { "false" };

                        sw.create_element("Track")
                            .with_attributes([
                                ("id", trk.id.as_str()),
                                ("name", trk.name.as_str()),
                                ("color", trk.color.as_str()),
                                ("contentType", content_type),
                                ("loaded", "true"),
                            ])
                            .write_inner_content(|tw| {
                                tw.create_element("Channel")
                                    .with_attributes([
                                        ("id", ch_id.as_str()),
                                        ("role", "regular"),
                                        ("audioChannels", "2"),
                                        ("destination", "ch_master"),
                                        ("solo", solo_str),
                                    ])
                                    .write_inner_content(|cw| {
                                        cw.create_element("Volume")
                                            .with_attributes([
                                                ("id", vol_id.as_str()),
                                                ("value", vol_val.as_str()),
                                                ("unit", "linear"),
                                            ])
                                            .write_empty()?;
                                        cw.create_element("Pan")
                                            .with_attributes([
                                                ("id", pan_id.as_str()),
                                                ("value", pan_val.as_str()),
                                                ("unit", "normalized"),
                                            ])
                                            .write_empty()?;
                                        cw.create_element("Mute")
                                            .with_attributes([
                                                ("id", mute_id.as_str()),
                                                ("value", mute_str),
                                            ])
                                            .write_empty()?;
                                        Ok(())
                                    })?;
                                Ok(())
                            })?;
                    }
                    Ok(())
                })?;

            // <Arrangement id="arr_main">
            w.create_element("Arrangement")
                .with_attribute(("id", "arr_main"))
                .write_inner_content(|aw| {
                    aw.create_element("Lanes")
                        .with_attribute(("timeUnit", "beats"))
                        .write_inner_content(|alw| {
                            for (idx, trk) in project.tracks.iter().enumerate() {
                                let audio_trk = is_audio_track(trk);
                                let vol_param_id = format!("vol_{}", trk.id);
                                let pan_param_id = format!("pan_{}", trk.id);

                                alw.create_element("Lanes")
                                    .with_attribute(("track", trk.id.as_str()))
                                    .write_inner_content(|lw| {
                                        lw.create_element("Clips").write_inner_content(|cw| {
                                            if audio_trk {
                                                for (c_i, clip) in trk.clips.iter().enumerate() {
                                                    let chosen = if clip.use_processed
                                                        && clip.processed_audio_path.is_some()
                                                    {
                                                        clip.processed_audio_path.as_deref()
                                                    } else {
                                                        clip.raw_audio_path.as_deref()
                                                    };
                                                    let Some(src_p) =
                                                        resolve_audio_file(chosen, project_dir)
                                                    else {
                                                        continue;
                                                    };

                                                    let meta = match inspect_audio_metadata(&src_p)
                                                    {
                                                        Ok(m) => m,
                                                        Err(err) => {
                                                            xml_err = Some(err);
                                                            continue;
                                                        }
                                                    };

                                                    let ext = src_p
                                                        .extension()
                                                        .and_then(|e| e.to_str())
                                                        .map(|e| format!(".{}", e.to_ascii_lowercase()))
                                                        .unwrap_or_else(|| ".wav".to_string());
                                                    let arc_name = format!(
                                                        "audio/{:02}_{}_{}{}",
                                                        idx + 1,
                                                        safe_filename(&trk.name),
                                                        c_i + 1,
                                                        ext
                                                    );

                                                    let file_path_attr = if include_audio {
                                                        embedded_audio
                                                            .push((arc_name.clone(), src_p));
                                                        arc_name
                                                    } else {
                                                        chosen
                                                            .unwrap_or(&arc_name)
                                                            .replace('\\', "/")
                                                    };

                                                    let time_s = format!("{:.4}", clip.start_beat);
                                                    let dur_s =
                                                        format!("{:.4}", clip.duration_beats);
                                                    let play_s =
                                                        format!("{:.4}", clip.offset_beats);
                                                    let sr_s = meta.sample_rate.to_string();
                                                    let ch_s = meta.channels.to_string();
                                                    let adur_s =
                                                        format!("{:.4}", meta.duration_sec);

                                                    cw.create_element("Clip")
                                                        .with_attributes([
                                                            ("name", clip.name.as_str()),
                                                            ("time", time_s.as_str()),
                                                            ("duration", dur_s.as_str()),
                                                            ("playStart", play_s.as_str()),
                                                        ])
                                                        .write_inner_content(|clip_w| {
                                                            clip_w
                                                                .create_element("Audio")
                                                                .with_attributes([
                                                                    ("sampleRate", sr_s.as_str()),
                                                                    ("channels", ch_s.as_str()),
                                                                    ("duration", adur_s.as_str()),
                                                                ])
                                                                .write_inner_content(|aud_w| {
                                                                    let mut el = aud_w
                                                                        .create_element("File")
                                                                        .with_attribute((
                                                                            "path",
                                                                            file_path_attr.as_str(),
                                                                        ));
                                                                    if !include_audio {
                                                                        el = el.with_attribute((
                                                                            "external", "true",
                                                                        ));
                                                                    }
                                                                    el.write_empty()?;
                                                                    Ok(())
                                                                })?;
                                                            Ok(())
                                                        })?;
                                                }
                                            } else {
                                                let midi_clips: Vec<_> = trk
                                                    .clips
                                                    .iter()
                                                    .filter(|c| c.clip_type == "midi")
                                                    .collect();
                                                let ch_str =
                                                    if is_drum_track(trk) { "9" } else { "0" };

                                                if !midi_clips.is_empty() {
                                                    for clip in midi_clips {
                                                        let time_s =
                                                            format!("{:.4}", clip.start_beat);
                                                        let dur_s =
                                                            format!("{:.4}", clip.duration_beats);
                                                        cw.create_element("Clip")
                                                            .with_attributes([
                                                                ("name", clip.name.as_str()),
                                                                ("time", time_s.as_str()),
                                                                ("duration", dur_s.as_str()),
                                                            ])
                                                            .write_inner_content(|clip_w| {
                                                                clip_w
                                                                    .create_element("Notes")
                                                                    .write_inner_content(|nw| {
                                                                        for n in &clip.notes {
                                                                            let nt = format!(
                                                                                "{:.4}",
                                                                                n.start_beat
                                                                            );
                                                                            let nd = format!(
                                                                                "{:.4}",
                                                                                n.duration_beat
                                                                            );
                                                                            let nk =
                                                                                n.pitch.to_string();
                                                                            let nv = format!(
                                                                                "{:.4}",
                                                                                f64::from(
                                                                                    n.velocity
                                                                                ) / 127.0
                                                                            );
                                                                            nw.create_element(
                                                                                "Note",
                                                                            )
                                                                            .with_attributes([
                                                                                ("time", nt.as_str()),
                                                                                (
                                                                                    "duration",
                                                                                    nd.as_str(),
                                                                                ),
                                                                                ("channel", ch_str),
                                                                                ("key", nk.as_str()),
                                                                                ("vel", nv.as_str()),
                                                                                ("rel", "0.5000"),
                                                                            ])
                                                                            .write_empty()?;
                                                                        }
                                                                        Ok(())
                                                                    })?;
                                                                Ok(())
                                                            })?;
                                                    }
                                                } else {
                                                    let step_notes =
                                                        collect_track_midi_events(trk, total_beats);
                                                    if !step_notes.is_empty() {
                                                        let clip_name =
                                                            format!("{} Pattern", trk.name);
                                                        let dur_s = format!("{total_beats:.4}");
                                                        cw.create_element("Clip")
                                                            .with_attributes([
                                                                ("name", clip_name.as_str()),
                                                                ("time", "0.0000"),
                                                                ("duration", dur_s.as_str()),
                                                            ])
                                                            .write_inner_content(|clip_w| {
                                                                clip_w
                                                                    .create_element("Notes")
                                                                    .write_inner_content(|nw| {
                                                                        for n in &step_notes {
                                                                            let nt = format!(
                                                                                "{:.4}",
                                                                                n.start_beat
                                                                            );
                                                                            let nd = format!(
                                                                                "{:.4}",
                                                                                n.duration_beat
                                                                            );
                                                                            let nk =
                                                                                n.pitch.to_string();
                                                                            let nv = format!(
                                                                                "{:.4}",
                                                                                f64::from(
                                                                                    n.velocity
                                                                                ) / 127.0
                                                                            );
                                                                            nw.create_element(
                                                                                "Note",
                                                                            )
                                                                            .with_attributes([
                                                                                ("time", nt.as_str()),
                                                                                (
                                                                                    "duration",
                                                                                    nd.as_str(),
                                                                                ),
                                                                                ("channel", "9"),
                                                                                ("key", nk.as_str()),
                                                                                ("vel", nv.as_str()),
                                                                                ("rel", "0.5000"),
                                                                            ])
                                                                            .write_empty()?;
                                                                        }
                                                                        Ok(())
                                                                    })?;
                                                                Ok(())
                                                            })?;
                                                    }
                                                }

                                                if include_audio
                                                    && let Some(stem_path) = rendered_track_stems
                                                        .and_then(|m| m.get(&trk.id))
                                                    && stem_path.is_file()
                                                {
                                                    let arc_name = format!(
                                                        "audio/{:02}_{}_stem.wav",
                                                        idx + 1,
                                                        safe_filename(&trk.name)
                                                    );
                                                    embedded_audio
                                                        .push((arc_name, stem_path.clone()));
                                                }
                                            }
                                            Ok(())
                                        })?;

                                        // Volume & Pan automation curves
                                        for lane in &trk.automation {
                                            if !lane.enabled
                                                || lane.points.is_empty()
                                                || (lane.target != "volume"
                                                    && lane.target != "pan")
                                            {
                                                continue;
                                            }
                                            let is_vol = lane.target == "volume";
                                            let target_param = if is_vol {
                                                vol_param_id.as_str()
                                            } else {
                                                pan_param_id.as_str()
                                            };
                                            let unit = if is_vol { "linear" } else { "normalized" };

                                            let mut pts = lane.points.clone();
                                            pts.sort_by(|a, b| a.beat.total_cmp(&b.beat));

                                            lw.create_element("Points")
                                                .with_attribute(("unit", unit))
                                                .write_inner_content(|pw| {
                                                    pw.create_element("Target")
                                                        .with_attribute(("parameter", target_param))
                                                        .write_empty()?;
                                                    for pt in &pts {
                                                        let val = if is_vol {
                                                            pt.value * 1.5
                                                        } else {
                                                            pt.value
                                                        };
                                                        let t_s = format!("{:.4}", pt.beat);
                                                        let v_s = format!("{val:.4}");
                                                        pw.create_element("RealPoint")
                                                            .with_attributes([
                                                                ("time", t_s.as_str()),
                                                                ("value", v_s.as_str()),
                                                            ])
                                                            .write_empty()?;
                                                    }
                                                    Ok(())
                                                })?;
                                        }
                                        Ok(())
                                    })?;
                            }
                            Ok(())
                        })?;
                    Ok(())
                })?;

            Ok(())
        })
        .map_err(|e| MediaError::Xml(e.to_string()))?;

    if let Some(err) = xml_err {
        return Err(err);
    }

    Ok((writer.into_inner(), embedded_audio))
}

/// Build a `.dawproject` v1.0 ZIP archive in memory.
pub fn build_dawproject_bytes(
    project: &ProjectState,
    project_dir: &Path,
    include_audio: bool,
    rendered_track_stems: Option<&HashMap<String, PathBuf>>,
) -> Result<Vec<u8>, MediaError> {
    let metadata_xml = build_dawproject_metadata_xml(project)?;
    let (project_xml, embedded_audio) =
        build_dawproject_project_xml(project, project_dir, include_audio, rendered_track_stems)?;

    let mut buf = Cursor::new(Vec::new());
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    {
        let mut zip = ZipWriter::new(&mut buf);
        zip.start_file("metadata.xml", opts)?;
        zip.write_all(&metadata_xml)?;

        zip.start_file("project.xml", opts)?;
        zip.write_all(&project_xml)?;

        let mut seen = HashSet::new();
        for (arc_name, src_path) in embedded_audio {
            if seen.insert(arc_name.clone()) {
                let bytes = fs::read(&src_path)?;
                zip.start_file(&arc_name, opts)?;
                zip.write_all(&bytes)?;
            }
        }

        zip.finish()?;
    }

    Ok(buf.into_inner())
}

/// Export a Virgo project as a valid **`.dawproject` v1.0** ZIP+XML archive
/// (`metadata.xml` + `project.xml` + optional embedded audio assets).
pub fn export_dawproject(
    project: &ProjectState,
    project_dir: &Path,
    dest_path: &Path,
    include_audio: bool,
) -> Result<PathBuf, MediaError> {
    export_dawproject_with_stems(project, project_dir, dest_path, include_audio, None)
}

/// Export `.dawproject` v1.0 with optional pre-rendered per-track stem WAVs.
pub fn export_dawproject_with_stems(
    project: &ProjectState,
    project_dir: &Path,
    dest_path: &Path,
    include_audio: bool,
    rendered_track_stems: Option<&HashMap<String, PathBuf>>,
) -> Result<PathBuf, MediaError> {
    let bytes = build_dawproject_bytes(project, project_dir, include_audio, rendered_track_stems)?;
    ensure_parent_dir(dest_path)?;
    fs::write(dest_path, bytes)?;
    Ok(dest_path.to_path_buf())
}

// ===========================================================================
// 3. PORTABLE SELF-CONTAINED .VIRGODAW ARCHIVE
// ===========================================================================

/// Export a portable single-file `.virgodaw` ZIP bundle containing `project.json`,
/// `assets/audio/*`, embedded `.mid` & `.dawproject` interchange files, and a
/// SHA-256 `manifest.json`.
pub fn export_virgodaw_archive(
    project: &ProjectState,
    project_dir: &Path,
    dest_path: &Path,
) -> Result<PathBuf, MediaError> {
    export_virgodaw_archive_internal(project, project_dir, dest_path, false, None, None)
}

fn export_virgodaw_archive_internal(
    project: &ProjectState,
    project_dir: &Path,
    dest_path: &Path,
    include_stems: bool,
    master_stem_path: Option<&Path>,
    rendered_track_stems: Option<&HashMap<String, PathBuf>>,
) -> Result<PathBuf, MediaError> {
    ensure_parent_dir(dest_path)?;

    let slug = safe_filename(&project.name);
    let mut portable_proj = project.clone();
    let mut bundle_audio: Vec<(String, PathBuf)> = Vec::new();
    let mut seen_audio: HashSet<String> = HashSet::new();

    // Rewrite resolved clip audio paths to portable `assets/audio/...` paths.
    for trk in &mut portable_proj.tracks {
        for clip in &mut trk.clips {
            if let Some(src_p) = resolve_audio_file(clip.raw_audio_path.as_deref(), project_dir)
                && let Some(fname) = src_p.file_name().and_then(|n| n.to_str())
            {
                let arc = format!("assets/audio/{}_{fname}", trk.id);
                clip.raw_audio_path = Some(arc.clone());
                if seen_audio.insert(arc.clone()) {
                    bundle_audio.push((arc, src_p));
                }
            }
            if let Some(src_p) =
                resolve_audio_file(clip.processed_audio_path.as_deref(), project_dir)
                && let Some(fname) = src_p.file_name().and_then(|n| n.to_str())
            {
                let arc = format!("assets/audio/{}_{fname}", trk.id);
                clip.processed_audio_path = Some(arc.clone());
                if seen_audio.insert(arc.clone()) {
                    bundle_audio.push((arc, src_p));
                }
            }
        }
    }

    // Also include all files present under `project_dir/assets/audio/`.
    let assets_audio_dir = project_dir.join("assets").join("audio");
    if assets_audio_dir.is_dir()
        && let Ok(entries) = fs::read_dir(&assets_audio_dir)
    {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file()
                && let Some(fname) = p.file_name().and_then(|n| n.to_str())
            {
                let arc = format!("assets/audio/{fname}");
                if seen_audio.insert(arc.clone()) {
                    bundle_audio.push((arc, p));
                }
            }
        }
    }

    let proj_json_bytes = serde_json::to_vec_pretty(&portable_proj)?;
    let mid_bytes = build_mid_bytes(project)?;
    let dp_bytes =
        build_dawproject_bytes(project, project_dir, true, rendered_track_stems)?;

    let mid_arc = format!("{slug}.mid");
    let dp_arc = format!("{slug}.dawproject");

    let mut checksums: BTreeMap<String, String> = BTreeMap::new();
    checksums.insert("project.json".into(), sha256_hex(&proj_json_bytes));
    checksums.insert(mid_arc.clone(), sha256_hex(&mid_bytes));
    checksums.insert(dp_arc.clone(), sha256_hex(&dp_bytes));

    let file = File::create(dest_path)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file("project.json", opts)?;
    zip.write_all(&proj_json_bytes)?;

    zip.start_file(&mid_arc, opts)?;
    zip.write_all(&mid_bytes)?;

    zip.start_file(&dp_arc, opts)?;
    zip.write_all(&dp_bytes)?;

    for (arc, src_p) in bundle_audio {
        let data = fs::read(&src_p)?;
        checksums.insert(arc.clone(), sha256_hex(&data));
        zip.start_file(&arc, opts)?;
        zip.write_all(&data)?;
    }

    if include_stems {
        if let Some(mp) = master_stem_path
            && mp.is_file()
            && let Some(fname) = mp.file_name().and_then(|n| n.to_str())
        {
            let arc_m = format!("stems/{fname}");
            let data = fs::read(mp)?;
            checksums.insert(arc_m.clone(), sha256_hex(&data));
            zip.start_file(&arc_m, opts)?;
            zip.write_all(&data)?;
        }
        if let Some(stems_map) = rendered_track_stems {
            for (idx, trk) in project.tracks.iter().enumerate() {
                if let Some(sp) = stems_map.get(&trk.id)
                    && sp.is_file()
                {
                    let arc_s = format!("stems/{:02}_{}.wav", idx + 1, safe_filename(&trk.name));
                    let data = fs::read(sp)?;
                    checksums.insert(arc_s.clone(), sha256_hex(&data));
                    zip.start_file(&arc_s, opts)?;
                    zip.write_all(&data)?;
                }
            }
        }
    }

    let total_midi_notes: usize = project
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .map(|c| c.notes.len())
        .sum();

    let manifest = json!({
        "format": "virgo-daw-bundle",
        "extension": ".virgodaw",
        "schema_version": project.schema_version,
        "exported_at": utc_now(),
        "application": "Virgo Studio 2.0",
        "project_name": project.name,
        "genre": project.genre,
        "bpm": project.transport.bpm,
        "time_signature": format!("{}/{}", project.transport.time_signature_num, project.transport.time_signature_den),
        "key": format!("{} {}", project.transport.key, project.transport.scale),
        "track_count": project.tracks.len(),
        "total_midi_notes": total_midi_notes,
        "includes_stems": include_stems,
        "sha256": checksums,
    });

    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    zip.start_file("manifest.json", opts)?;
    zip.write_all(&manifest_bytes)?;
    zip.finish()?;

    Ok(dest_path.to_path_buf())
}

// ===========================================================================
// 4. UNIFIED DAW PACKAGE EXPORTER
// ===========================================================================

/// Export verifiable DAW interchange files matching `python/dsp/daw_exporter.py`.
///
/// Supported `format` values: `"virgodaw"` (or `"vdaw"`/`"vrgo"`/`"virdaw"`),
/// `"dawproject"`, `"midi"` (or `"mid"`), and `"all"`.
pub fn export_daw_package(
    project: &ProjectState,
    project_dir: &Path,
    output_dir: &Path,
    format: &str,
    include_stems: bool,
    export_name: Option<&str>,
) -> Result<DawExportResult, MediaError> {
    export_daw_package_with_stems(
        project,
        project_dir,
        output_dir,
        format,
        include_stems,
        export_name,
        None,
        None,
    )
}

/// Unified DAW package exporter accepting optional pre-rendered master & track stem WAVs.
#[allow(clippy::too_many_arguments)]
pub fn export_daw_package_with_stems(
    project: &ProjectState,
    project_dir: &Path,
    output_dir: &Path,
    format: &str,
    include_stems: bool,
    export_name: Option<&str>,
    master_stem_path: Option<&Path>,
    rendered_track_stems: Option<&HashMap<String, PathBuf>>,
) -> Result<DawExportResult, MediaError> {
    fs::create_dir_all(output_dir)?;

    let raw_name = export_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&project.name);
    let slug = safe_filename(raw_name);

    let norm_fmt = match format.trim().to_ascii_lowercase().as_str() {
        "vdaw" | "vrgo" | "virdaw" | "virgodaw" => "virgodaw",
        "dawproject" => "dawproject",
        "mid" | "midi" => "midi",
        "all" => "all",
        other => {
            return Err(MediaError::UnsupportedFormat(format!(
                "Unsupported DAW export format '{other}' (expected virgodaw, dawproject, midi, or all)"
            )));
        }
    };

    let mut result = DawExportResult {
        format: norm_fmt.to_string(),
        include_stems,
        output_dir: output_dir.to_path_buf(),
        midi_path: None,
        dawproject_path: None,
        virgodaw_path: None,
    };

    if matches!(norm_fmt, "midi" | "all") {
        let mid_path = output_dir.join(format!("{slug}.mid"));
        export_mid_file(project, &mid_path)?;
        result.midi_path = Some(mid_path);
    }

    if matches!(norm_fmt, "dawproject" | "all") {
        let dp_path = output_dir.join(format!("{slug}.dawproject"));
        export_dawproject_with_stems(
            project,
            project_dir,
            &dp_path,
            include_stems,
            if include_stems {
                rendered_track_stems
            } else {
                None
            },
        )?;
        result.dawproject_path = Some(dp_path);
    }

    if matches!(norm_fmt, "virgodaw" | "all") {
        let v_path = output_dir.join(format!("{slug}.virgodaw"));
        export_virgodaw_archive_internal(
            project,
            project_dir,
            &v_path,
            include_stems,
            master_stem_path,
            rendered_track_stems,
        )?;
        result.virgodaw_path = Some(v_path);
    }

    Ok(result)
}

fn ensure_parent_dir(path: &Path) -> Result<(), MediaError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

// ===========================================================================
// PURE-RUST SAFE FIPS 180-4 SHA-256 (for .virgodaw manifest.json checksums)
// ===========================================================================

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4,
        0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe,
        0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f,
        0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da, 0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
        0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc,
        0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
        0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070, 0x19a4_c116,
        0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
        0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7,
        0xc671_78f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09_e667, 0xbb67_ae85, 0x3c6e_f372, 0xa54f_f53a, 0x510e_527f, 0x9b05_688c, 0x1f83_d9ab,
        0x5be0_cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0_u32; 64];
        for i in 0..16 {
            let b = &chunk[i * 4..i * 4 + 4];
            w[i] = u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(hex, "{word:08x}");
    }
    hex
}
