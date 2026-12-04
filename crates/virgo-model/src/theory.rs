//! Music theory helpers: scale intervals, chord progression builder, and MIDI humanizer.

use crate::{MidiNote, new_id};

pub fn note_name_to_semitone(key: &str) -> i32 {
    match key.trim() {
        "C" => 0,
        "C#" | "Db" => 1,
        "D" => 2,
        "D#" | "Eb" => 3,
        "E" => 4,
        "F" => 5,
        "F#" | "Gb" => 6,
        "G" => 7,
        "G#" | "Ab" => 8,
        "A" => 9,
        "A#" | "Bb" => 10,
        "B" => 11,
        _ => 0,
    }
}

pub fn scale_intervals(scale: &str) -> &'static [i32] {
    match scale.trim().to_lowercase().as_str() {
        "major" | "ionian" => &[0, 2, 4, 5, 7, 9, 11],
        "dorian" => &[0, 2, 3, 5, 7, 9, 10],
        "phrygian" => &[0, 1, 3, 5, 7, 8, 10],
        "lydian" => &[0, 2, 4, 6, 7, 9, 11],
        "mixolydian" => &[0, 2, 4, 5, 7, 9, 10],
        "harmonic_minor" => &[0, 2, 3, 5, 7, 8, 11],
        "melodic_minor" => &[0, 2, 3, 5, 7, 9, 11],
        "pentatonic_major" => &[0, 2, 4, 7, 9],
        "pentatonic_minor" => &[0, 3, 5, 7, 10],
        _ => &[0, 2, 3, 5, 7, 8, 10], // natural minor / aeolian
    }
}

fn default_progression(genre: &str) -> Vec<&'static str> {
    match genre {
        "Folk" => vec!["I", "V", "vi", "IV"],
        "Chill" => vec!["i7", "IV7", "bVII", "i7"],
        "Cinematic" => vec!["i", "bVI", "bIII", "bVII"],
        "Rock" => vec!["i", "bVII", "bVI", "V"],
        _ => vec!["i", "bVI", "bIII", "bVII"],
    }
}

fn roman_to_chord(symbol: &str, root_pc: i32, intervals: &[i32], octave: i32) -> Vec<i32> {
    let s = symbol.trim();
    let (accidental, rest) = if let Some(r) = s.strip_prefix('b') {
        (-1, r)
    } else if let Some(r) = s.strip_prefix('#') {
        (1, r)
    } else {
        (0, s)
    };
    let is_seventh = rest.ends_with('7');
    let numeral = rest.trim_end_matches('7');
    let degree_idx: usize = match numeral.to_lowercase().as_str() {
        "i" => 0,
        "ii" => 1,
        "iii" => 2,
        "iv" => 3,
        "v" => 4,
        "vi" => 5,
        "vii" => 6,
        _ => 0,
    };
    let is_minor = numeral.chars().next().is_some_and(|c| c.is_lowercase());
    let base_semi = intervals
        .get(degree_idx % intervals.len().max(1))
        .copied()
        .unwrap_or(0);
    let chord_root = 12 * (octave + 1) + ((root_pc + base_semi + accidental).rem_euclid(12));
    let third = if is_minor { 3 } else { 4 };
    let fifth = 7;
    let mut notes = vec![chord_root, chord_root + third, chord_root + fifth];
    if is_seventh {
        let seventh = if is_minor { 10 } else { 11 };
        notes.push(chord_root + seventh);
    }
    notes.into_iter().map(|n| n.clamp(24, 108)).collect()
}

#[allow(clippy::too_many_arguments)]
pub fn build_chord_progression(
    key: &str,
    scale: &str,
    genre: &str,
    progression: Option<&[String]>,
    octave: i32,
    bars_per_chord: f64,
    voicing: &str,
    velocity: i32,
    start_beat: f64,
) -> Vec<MidiNote> {
    let root_pc = note_name_to_semitone(key);
    let intervals = scale_intervals(scale);
    let owned_defaults: Vec<String> = default_progression(genre)
        .into_iter()
        .map(String::from)
        .collect();
    let chords: &[String] = progression.unwrap_or(&owned_defaults);
    let beats_per_chord = (bars_per_chord * 4.0).max(0.5);
    let vel = velocity.clamp(1, 127);

    let mut out = Vec::new();
    for (idx, sym) in chords.iter().enumerate() {
        let chord_start = start_beat + (idx as f64) * beats_per_chord;
        let pitches = roman_to_chord(sym, root_pc, intervals, octave);
        match voicing {
            "arp" | "arpeggio" => {
                let steps = (beats_per_chord / 0.5).round().max(1.0) as usize;
                for step in 0..steps {
                    if let Some(&pitch) = pitches.get(step % pitches.len().max(1)) {
                        out.push(MidiNote {
                            id: new_id("note"),
                            pitch,
                            start_beat: chord_start + (step as f64) * 0.5,
                            duration_beat: 0.45,
                            velocity: vel,
                            lyric: None,
                        });
                    }
                }
            }
            "strum" => {
                for (i, &pitch) in pitches.iter().enumerate() {
                    let offset = (i as f64) * 0.04;
                    let dur = (beats_per_chord - offset - 0.08).max(0.2);
                    out.push(MidiNote {
                        id: new_id("note"),
                        pitch,
                        start_beat: chord_start + offset,
                        duration_beat: dur,
                        velocity: (vel - (i as i32) * 3).clamp(20, 127),
                        lyric: None,
                    });
                }
            }
            _ => {
                let dur = (beats_per_chord - 0.1).max(0.25);
                for &pitch in &pitches {
                    out.push(MidiNote {
                        id: new_id("note"),
                        pitch,
                        start_beat: chord_start,
                        duration_beat: dur,
                        velocity: vel,
                        lyric: None,
                    });
                }
            }
        }
    }
    out
}

/// Deterministic LCG humanization so tests & replays stay predictable without external rand deps.
pub fn humanize_notes(notes: &mut [MidiNote], timing_jitter_beats: f64, velocity_jitter: i32) {
    let mut state: u64 = 0x5EED_CAFE_1234_5678;
    let mut next_unit = || -> f64 {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let bits = (state >> 33) as u32;
        (f64::from(bits) / f64::from(u32::MAX >> 1)) * 2.0 - 1.0
    };
    for note in notes.iter_mut() {
        let dt = next_unit() * timing_jitter_beats.abs();
        note.start_beat = (note.start_beat + dt).max(0.0);
        let dv = (next_unit() * f64::from(velocity_jitter.abs())).round() as i32;
        note.velocity = (note.velocity + dv).clamp(1, 127);
    }
}
