//! 1-click Vocal Harmony & Choir Stack Generator.
//!
//! Generates scale-locked diatonic harmony note lines from a lead vocal melody with
//! deterministic micro-timing humanization, velocity contour, stereo pan spread,
//! and formant-shift offsets for natural vocal layering.

use serde::{Deserialize, Serialize};
use virgo_model::{
    Clip, MidiNote, new_id,
    theory::{note_name_to_semitone, scale_intervals},
};

use crate::dsp::FastRng;
use crate::g2p::split_text_to_singable_syllables;

/// Available 1-click harmony & choir stack arrangements.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarmonyPreset {
    /// Single diatonic 3rd above the lead vocal.
    ThirdAbove,
    /// Single diatonic 3rd below the lead vocal.
    ThirdBelow,
    /// Single diatonic 5th above the lead vocal.
    FifthAbove,
    /// Single octave above the lead vocal (+12 semitones).
    OctaveUp,
    /// Single octave below the lead vocal (-12 semitones).
    OctaveDown,
    /// Modern stereo Pop Duo: wide 3rd above (L) + warm 3rd below (R).
    PopDuo,
    /// Full 4-part SATB choir stack (Soprano, Alto, Tenor, Bass).
    ChoirSatb,
}

/// A single generated harmony vocal line ready to synthesize or place on a track.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HarmonyVoiceLine {
    /// Display name (e.g. `"Harmony 3rd Above"`, `"Choir Soprano"`).
    pub name: String,
    /// Machine-readable role slug (e.g. `"third_above"`, `"soprano"`, `"alto"`, `"tenor"`, `"bass"`).
    pub role: String,
    /// Scale-locked humanized harmony notes with lyrics preserved.
    pub notes: Vec<MidiNote>,
    /// Recommended stereo pan position (`-1.0` hard left .. `+1.0` hard right).
    pub pan: f64,
    /// Recommended relative track/clip gain (`0.0..=1.5`).
    pub gain: f64,
    /// Recommended DiffSinger formant/gender shift in semitones so voices sound distinct.
    pub formant_shift_st: f64,
    /// Recommended breathiness offset relative to the lead vocal.
    pub breathiness_offset: f64,
    /// Recommended vibrato rate offset in Hz so stacked voices don't phase-lock.
    pub vibrato_rate_offset_hz: f64,
    /// Subtle pitch detune in cents for chorus richness.
    pub detune_cents: f64,
}

/// Complete harmony stack generated from a lead vocal line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HarmonyStack {
    pub preset: HarmonyPreset,
    pub key: String,
    pub scale: String,
    pub voices: Vec<HarmonyVoiceLine>,
}

#[derive(Debug, Clone, Copy)]
enum PitchOffsetSpec {
    /// Shift by diatonic scale steps (`+2` = 3rd above, `-2` = 3rd below, `+4` = 5th above).
    DiatonicDegrees(i32),
    /// Exact chromatic semitone shift (`+12` = octave up, `-12` = octave down).
    Semitones(i32),
}

#[derive(Debug, Clone, Copy)]
struct VoiceRecipe {
    name: &'static str,
    role: &'static str,
    offset: PitchOffsetSpec,
    pan: f64,
    gain: f64,
    formant_shift_st: f64,
    breathiness_offset: f64,
    vibrato_rate_offset_hz: f64,
    detune_cents: f64,
    velocity_scale: f64,
    timing_jitter_beats: f64,
    min_midi: i32,
    max_midi: i32,
    seed: u64,
}

fn preset_recipes(preset: HarmonyPreset) -> &'static [VoiceRecipe] {
    match preset {
        HarmonyPreset::ThirdAbove => &[VoiceRecipe {
            name: "Harmony 3rd Above",
            role: "third_above",
            offset: PitchOffsetSpec::DiatonicDegrees(2),
            pan: 0.28,
            gain: 0.72,
            formant_shift_st: 0.6,
            breathiness_offset: 0.03,
            vibrato_rate_offset_hz: 0.25,
            detune_cents: 4.0,
            velocity_scale: 0.86,
            timing_jitter_beats: 0.014,
            min_midi: 48,
            max_midi: 86,
            seed: 0x3A10_1101,
        }],
        HarmonyPreset::ThirdBelow => &[VoiceRecipe {
            name: "Harmony 3rd Below",
            role: "third_below",
            offset: PitchOffsetSpec::DiatonicDegrees(-2),
            pan: -0.28,
            gain: 0.74,
            formant_shift_st: -0.7,
            breathiness_offset: 0.02,
            vibrato_rate_offset_hz: -0.22,
            detune_cents: -4.0,
            velocity_scale: 0.85,
            timing_jitter_beats: 0.015,
            min_midi: 45,
            max_midi: 84,
            seed: 0x3B20_2202,
        }],
        HarmonyPreset::FifthAbove => &[VoiceRecipe {
            name: "Harmony 5th Above",
            role: "fifth_above",
            offset: PitchOffsetSpec::DiatonicDegrees(4),
            pan: 0.35,
            gain: 0.68,
            formant_shift_st: 0.9,
            breathiness_offset: 0.04,
            vibrato_rate_offset_hz: 0.30,
            detune_cents: 5.0,
            velocity_scale: 0.82,
            timing_jitter_beats: 0.016,
            min_midi: 50,
            max_midi: 88,
            seed: 0x5A30_3303,
        }],
        HarmonyPreset::OctaveUp => &[VoiceRecipe {
            name: "Harmony Octave Up",
            role: "octave_up",
            offset: PitchOffsetSpec::Semitones(12),
            pan: 0.16,
            gain: 0.58,
            formant_shift_st: 1.4,
            breathiness_offset: 0.06,
            vibrato_rate_offset_hz: 0.35,
            detune_cents: 6.0,
            velocity_scale: 0.78,
            timing_jitter_beats: 0.018,
            min_midi: 52,
            max_midi: 91,
            seed: 0x8A40_4404,
        }],
        HarmonyPreset::OctaveDown => &[VoiceRecipe {
            name: "Harmony Octave Down",
            role: "octave_down",
            offset: PitchOffsetSpec::Semitones(-12),
            pan: -0.16,
            gain: 0.64,
            formant_shift_st: -1.8,
            breathiness_offset: 0.01,
            vibrato_rate_offset_hz: -0.30,
            detune_cents: -5.0,
            velocity_scale: 0.84,
            timing_jitter_beats: 0.016,
            min_midi: 38,
            max_midi: 79,
            seed: 0x8B50_5505,
        }],
        HarmonyPreset::PopDuo => &[
            VoiceRecipe {
                name: "Pop Duo High (3rd+)",
                role: "pop_high",
                offset: PitchOffsetSpec::DiatonicDegrees(2),
                pan: -0.45,
                gain: 0.68,
                formant_shift_st: 0.55,
                breathiness_offset: 0.04,
                vibrato_rate_offset_hz: 0.28,
                detune_cents: 5.5,
                velocity_scale: 0.84,
                timing_jitter_beats: 0.018,
                min_midi: 48,
                max_midi: 88,
                seed: 0xD001_6606,
            },
            VoiceRecipe {
                name: "Pop Duo Low (3rd-)",
                role: "pop_low",
                offset: PitchOffsetSpec::DiatonicDegrees(-2),
                pan: 0.45,
                gain: 0.68,
                formant_shift_st: -0.75,
                breathiness_offset: 0.03,
                vibrato_rate_offset_hz: -0.26,
                detune_cents: -5.5,
                velocity_scale: 0.83,
                timing_jitter_beats: 0.020,
                min_midi: 45,
                max_midi: 84,
                seed: 0xD002_7707,
            },
        ],
        HarmonyPreset::ChoirSatb => &[
            VoiceRecipe {
                name: "Choir Soprano",
                role: "soprano",
                offset: PitchOffsetSpec::Semitones(12),
                pan: -0.55,
                gain: 0.56,
                formant_shift_st: 1.3,
                breathiness_offset: 0.07,
                vibrato_rate_offset_hz: 0.42,
                detune_cents: 7.0,
                velocity_scale: 0.78,
                timing_jitter_beats: 0.024,
                min_midi: 60,
                max_midi: 88,
                seed: 0xC001_8808,
            },
            VoiceRecipe {
                name: "Choir Alto",
                role: "alto",
                offset: PitchOffsetSpec::DiatonicDegrees(2),
                pan: -0.22,
                gain: 0.66,
                formant_shift_st: 0.45,
                breathiness_offset: 0.05,
                vibrato_rate_offset_hz: 0.18,
                detune_cents: 3.5,
                velocity_scale: 0.84,
                timing_jitter_beats: 0.020,
                min_midi: 53,
                max_midi: 82,
                seed: 0xC002_9909,
            },
            VoiceRecipe {
                name: "Choir Tenor",
                role: "tenor",
                offset: PitchOffsetSpec::DiatonicDegrees(-2),
                pan: 0.22,
                gain: 0.66,
                formant_shift_st: -0.95,
                breathiness_offset: 0.04,
                vibrato_rate_offset_hz: -0.20,
                detune_cents: -3.5,
                velocity_scale: 0.84,
                timing_jitter_beats: 0.022,
                min_midi: 48,
                max_midi: 77,
                seed: 0xC003_AA0A,
            },
            VoiceRecipe {
                name: "Choir Bass",
                role: "bass",
                offset: PitchOffsetSpec::Semitones(-12),
                pan: 0.55,
                gain: 0.62,
                formant_shift_st: -2.1,
                breathiness_offset: 0.02,
                vibrato_rate_offset_hz: -0.38,
                detune_cents: -6.5,
                velocity_scale: 0.82,
                timing_jitter_beats: 0.024,
                min_midi: 40,
                max_midi: 69,
                seed: 0xC004_BB0B,
            },
        ],
    }
}

/// Transpose `midi_pitch` by `degree_offset` diatonic steps locked to `(key, scale)`.
///
/// If `midi_pitch` is a scale tone, the resulting pitch is guaranteed to be an exact
/// tone of `(key, scale)`. If `midi_pitch` is a chromatic passing tone, it snaps cleanly
/// to the nearest diatonic degree before applying `degree_offset`.
pub fn transpose_diatonic(midi_pitch: i32, degree_offset: i32, key: &str, scale: &str) -> i32 {
    let root_pc = note_name_to_semitone(key);
    let intervals = scale_intervals(scale);
    let n_deg = intervals.len() as i32;
    if n_deg <= 0 {
        return (midi_pitch + degree_offset).clamp(24, 108);
    }

    let rel = midi_pitch - root_pc;
    let octave = rel.div_euclid(12);
    let pc_in_scale = rel.rem_euclid(12);

    // Find the closest scale degree index
    let mut best_deg: i32 = 0;
    let mut best_dist: i32 = 99;
    for (idx, &iv) in intervals.iter().enumerate() {
        let raw_d = (pc_in_scale - iv).abs();
        let wrap_d = 12 - raw_d;
        let dist = raw_d.min(wrap_d);
        if dist < best_dist {
            best_dist = dist;
            best_deg = idx as i32;
        }
    }

    let total_deg = octave * n_deg + best_deg + degree_offset;
    let out_octave = total_deg.div_euclid(n_deg);
    let out_idx = total_deg.rem_euclid(n_deg) as usize;
    let out_semi = intervals.get(out_idx).copied().unwrap_or(0);
    (root_pc + out_octave * 12 + out_semi).clamp(24, 108)
}

/// Check whether `midi_pitch` belongs to the given `(key, scale)`.
pub fn is_in_scale(midi_pitch: i32, key: &str, scale: &str) -> bool {
    let root_pc = note_name_to_semitone(key);
    let pc = (midi_pitch - root_pc).rem_euclid(12);
    scale_intervals(scale).contains(&pc)
}

fn clamp_vocal_octave(mut pitch: i32, min_midi: i32, max_midi: i32) -> i32 {
    while pitch < min_midi && pitch + 12 <= 108 {
        pitch += 12;
    }
    while pitch > max_midi && pitch - 12 >= 24 {
        pitch -= 12;
    }
    pitch.clamp(24, 108)
}

/// Generate a scale-locked multi-voice harmony stack from lead notes, optional clip lyrics,
/// project `key` & `scale`, and a `HarmonyPreset`.
pub fn generate_harmony_stack(
    lead_notes: &[MidiNote],
    lyrics: Option<&str>,
    key: &str,
    scale: &str,
    preset: HarmonyPreset,
) -> HarmonyStack {
    let mut sorted_lead: Vec<&MidiNote> = lead_notes.iter().collect();
    sorted_lead.sort_by(|a, b| a.start_beat.total_cmp(&b.start_beat));

    let fallback_syllables: Vec<String> = lyrics
        .map(|text| split_text_to_singable_syllables(text, "auto"))
        .unwrap_or_default();

    let recipes = preset_recipes(preset);
    let mut voices = Vec::with_capacity(recipes.len());
    let total_notes = sorted_lead.len().max(1);

    for recipe in recipes {
        let mut rng = FastRng::new(recipe.seed);
        let mut notes = Vec::with_capacity(sorted_lead.len());

        for (idx, lead) in sorted_lead.iter().enumerate() {
            let raw_pitch = match recipe.offset {
                PitchOffsetSpec::DiatonicDegrees(deg) => {
                    transpose_diatonic(lead.pitch, deg, key, scale)
                }
                PitchOffsetSpec::Semitones(st) => (lead.pitch + st).clamp(24, 108),
            };
            let pitch = clamp_vocal_octave(raw_pitch, recipe.min_midi, recipe.max_midi);

            // Subtle deterministic micro-timing humanization (±timing_jitter_beats)
            let dt = (rng.next_f64() * 2.0 - 1.0) * recipe.timing_jitter_beats;
            let start_beat = (lead.start_beat + dt).max(0.0);

            // Natural musical phrase velocity curve (slight arch swell in middle + subtle random nuance)
            let phrase_pos = if total_notes > 1 {
                idx as f64 / (total_notes - 1) as f64
            } else {
                0.5
            };
            let arch = 1.0 + 0.06 * (std::f64::consts::PI * phrase_pos).sin();
            let vel_jitter = ((rng.next_f64() * 2.0 - 1.0) * 4.0).round() as i32;
            let velocity = (((f64::from(lead.velocity) * recipe.velocity_scale * arch).round()
                as i32)
                + vel_jitter)
                .clamp(24, 127);

            let lyric = lead
                .lyric
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    if fallback_syllables.is_empty() {
                        None
                    } else {
                        fallback_syllables
                            .get(idx % fallback_syllables.len())
                            .cloned()
                    }
                });

            notes.push(MidiNote {
                id: new_id("note"),
                pitch,
                start_beat,
                duration_beat: lead.duration_beat.max(0.05),
                velocity,
                lyric,
            });
        }

        voices.push(HarmonyVoiceLine {
            name: recipe.name.to_string(),
            role: recipe.role.to_string(),
            notes,
            pan: recipe.pan,
            gain: recipe.gain,
            formant_shift_st: recipe.formant_shift_st,
            breathiness_offset: recipe.breathiness_offset,
            vibrato_rate_offset_hz: recipe.vibrato_rate_offset_hz,
            detune_cents: recipe.detune_cents,
        });
    }

    HarmonyStack {
        preset,
        key: key.to_string(),
        scale: scale.to_string(),
        voices,
    }
}

/// Convenience helper: convert a lead vocal `Clip` into ready-to-insert harmony `Clip`s
/// paired with each `HarmonyVoiceLine`'s pan/gain/formant metadata.
pub fn generate_harmony_clips(
    lead_clip: &Clip,
    key: &str,
    scale: &str,
    preset: HarmonyPreset,
) -> Vec<(Clip, HarmonyVoiceLine)> {
    let stack = generate_harmony_stack(
        &lead_clip.notes,
        lead_clip.vocaloid_lyrics.as_deref(),
        key,
        scale,
        preset,
    );

    stack
        .voices
        .into_iter()
        .map(|voice| {
            let clip = Clip {
                id: new_id("clip"),
                name: format!("{} - {}", lead_clip.name, voice.name),
                clip_type: lead_clip.clip_type.clone(),
                start_beat: lead_clip.start_beat,
                duration_beats: lead_clip.duration_beats,
                gain: voice.gain,
                notes: voice.notes.clone(),
                vocaloid_lyrics: lead_clip.vocaloid_lyrics.clone(),
                vocaloid_backend: lead_clip.vocaloid_backend.clone(),
                voicebank: lead_clip.voicebank.clone(),
                ..Clip::default()
            };
            (clip, voice)
        })
        .collect()
}
