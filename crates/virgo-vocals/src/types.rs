//! Core singing event, synthesis option, and render result types.

use serde::{Deserialize, Serialize};
use virgo_model::{Clip, MidiNote};

/// A single musical singing note aligned to the DAW beat timeline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SingingNoteEvent {
    /// MIDI note pitch (`0..=127`, typically `48..=84` for vocals).
    pub pitch: i32,
    /// Note onset in musical beats (relative to clip/phrase start).
    pub start_beat: f64,
    /// Note duration in musical beats.
    pub duration_beat: f64,
    /// Singable lyric text or syllable (e.g. `"star"`, `"ほし"`, `"gece"`, `"SP"`, `"AP"`).
    pub lyric: String,
    /// MIDI velocity (`1..=127`).
    #[serde(default = "default_velocity")]
    pub velocity: i32,
    /// Optional explicit space-separated voicebank phonemes bypassing G2P
    /// (e.g. `Some("en/s en/t en/aa en/r".into())`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phoneme_override: Option<String>,
}

fn default_velocity() -> i32 {
    100
}

impl SingingNoteEvent {
    /// Construct a new singing event with default velocity `100` and no phoneme override.
    pub fn new(pitch: i32, start_beat: f64, duration_beat: f64, lyric: impl Into<String>) -> Self {
        Self {
            pitch,
            start_beat,
            duration_beat,
            lyric: lyric.into(),
            velocity: 100,
            phoneme_override: None,
        }
    }

    /// Builder helper to set velocity (`1..=127`).
    #[must_use]
    pub fn with_velocity(mut self, velocity: i32) -> Self {
        self.velocity = velocity.clamp(1, 127);
        self
    }

    /// Builder helper to attach explicit phoneme overrides.
    #[must_use]
    pub fn with_phoneme_override(mut self, phonemes: impl Into<String>) -> Self {
        self.phoneme_override = Some(phonemes.into());
        self
    }
}

/// Parameters controlling neural DiffSinger and formant singing synthesis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VoiceSynthesisOptions {
    /// Project tempo in beats per minute.
    pub bpm: f64,
    /// Vibrato modulation rate in Hz.
    pub vibrato_rate_hz: f64,
    /// Vibrato modulation depth in cents (`100 cents = 1 semitone`).
    pub vibrato_depth_cents: f64,
    /// Breathiness (`0.0..=1.0`, neutral CHiAKi baseline `0.14..0.16`).
    pub breathiness: f64,
    /// Formant / gender shift in semitones (mapped to voicebank `key_shift_range`).
    pub formant_shift_st: f64,
    /// Vocal brightness / chest closure (`0.0..=1.0`, neutral baseline `0.65`).
    pub brightness: f64,
    /// Additional explicit tension delta (`-10.0..=10.0`, default `0.0`).
    pub tension: f64,
    /// Subtle 3 kHz vocal presence EQ boost/cut in dB (default `0.0` for neutral baseline;
    /// e.g. `+1.5` for pop cut-through).
    pub presence_db: f64,
    /// Preferred voicebank directory name or display name (e.g. `"Chiaki"`). Empty uses default.
    pub voicebank_name: String,
    /// Requested synthesis backend: `"diffsinger_onnx"`, `"auto"`, or `"formant_synth"`.
    pub backend: String,
    /// Language hint: `"auto"`, `"en"`, `"ja"`, or `"tr"`.
    pub language: String,
    /// Whether to prepend a soft natural `AP` breath inhale before phrase start.
    pub lead_breath: bool,
    /// Diffusion / rectified-flow steps for variance predictor (CHiAKi recommended: `40`).
    pub variance_steps: u32,
    /// Diffusion / rectified-flow steps for acoustic model (CHiAKi recommended: `20`).
    pub acoustic_steps: u32,
}

impl Default for VoiceSynthesisOptions {
    fn default() -> Self {
        Self {
            bpm: 120.0,
            vibrato_rate_hz: 5.4,
            vibrato_depth_cents: 28.0,
            breathiness: 0.14,
            formant_shift_st: 0.0,
            brightness: 0.65,
            tension: 0.0,
            presence_db: 0.0,
            voicebank_name: String::new(),
            backend: "diffsinger_onnx".to_string(),
            language: "auto".to_string(),
            lead_breath: true,
            variance_steps: 40,
            acoustic_steps: 20,
        }
    }
}

/// Interleaved stereo `f32` vocal render plus diagnostic metrics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VocalRenderResult {
    /// Interleaved stereo samples `[L0, R0, L1, R1, ...]`.
    #[serde(skip)]
    pub samples: Vec<f32>,
    /// Number of stereo frames (`samples.len() / 2`).
    pub frame_count: usize,
    /// Output sample rate in Hz (typically `44100`).
    pub sample_rate: u32,
    /// Channel count (always `2` stereo).
    pub channels: u16,
    /// Backend that produced the render (`"diffsinger_onnx"` or `"formant_synth"`).
    pub backend_used: String,
    /// Active ONNX Runtime execution provider (e.g. `"CUDAExecutionProvider"`,
    /// `"DmlExecutionProvider"`, `"CPUExecutionProvider"`, or `"FormantDSP"`).
    pub active_provider: String,
    /// Voicebank name used (empty if formant fallback).
    pub voicebank_used: String,
    /// Resolved language (`"en"`, `"ja"`, `"tr"`).
    pub language_used: String,
    /// Number of phrases served from the SHA-256 disk cache.
    pub cache_hits: usize,
    /// Number of phrases synthesized fresh via neural inference.
    pub cache_misses: usize,
    /// Root-mean-square amplitude across the stereo render.
    pub rms: f32,
    /// Maximum absolute sample peak across the stereo render.
    pub peak: f32,
}

impl VocalRenderResult {
    /// Duration of the rendered audio in seconds.
    pub fn duration_secs(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.frame_count as f64 / f64::from(self.sample_rate)
        }
    }
}

/// Convert a DAW `Clip`'s MIDI notes and optional clip-level lyric string into `SingingNoteEvent`s.
pub fn events_from_clip(clip: &Clip, language: &str) -> Vec<SingingNoteEvent> {
    events_from_notes(&clip.notes, clip.vocaloid_lyrics.as_deref(), language)
}

/// Convert `MidiNote`s and an optional phrase lyric string into sorted `SingingNoteEvent`s.
pub fn events_from_notes(
    notes: &[MidiNote],
    lyrics: Option<&str>,
    language: &str,
) -> Vec<SingingNoteEvent> {
    let mut sorted: Vec<&MidiNote> = notes.iter().collect();
    sorted.sort_by(|a, b| a.start_beat.total_cmp(&b.start_beat));

    let fallback_syllables: Vec<String> = lyrics
        .map(|text| crate::g2p::split_text_to_singable_syllables(text, language))
        .unwrap_or_default();

    let mut out = Vec::with_capacity(sorted.len());
    for (idx, note) in sorted.iter().enumerate() {
        let lyric = note
            .lyric
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| {
                if fallback_syllables.is_empty() {
                    None
                } else {
                    fallback_syllables
                        .get(idx % fallback_syllables.len())
                        .cloned()
                }
            })
            .unwrap_or_else(|| "a".to_string());

        out.push(SingingNoteEvent {
            pitch: note.pitch,
            start_beat: note.start_beat,
            duration_beat: note.duration_beat,
            lyric,
            velocity: note.velocity.clamp(1, 127),
            phoneme_override: None,
        });
    }
    out
}

/// Compute `(rms, peak)` across a sample buffer (mono or interleaved stereo).
pub fn measure_rms_peak(samples: &[f32]) -> (f32, f32) {
    if samples.is_empty() {
        return (0.0, 0.0);
    }
    let mut sum_sq = 0.0_f64;
    let mut peak = 0.0_f32;
    for &s in samples {
        let a = s.abs();
        if a > peak {
            peak = a;
        }
        sum_sq += f64::from(s) * f64::from(s);
    }
    let rms = (sum_sq / samples.len() as f64).sqrt() as f32;
    (rms, peak)
}

/// Write an interleaved stereo `f32` buffer to a 16-bit PCM or 32-bit float WAV file.
pub fn write_stereo_wav_f32(
    path: &std::path::Path,
    samples: &[f32],
    sample_rate: u32,
) -> Result<(), crate::VocalError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(path, spec)?;
    for &s in samples {
        writer.write_sample(s)?;
    }
    writer.finalize()?;
    Ok(())
}
