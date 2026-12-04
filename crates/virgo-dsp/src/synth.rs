//! Real-time sample-accurate PolyBLEP/PolyBLAMP polyphonic synthesizer (`PolySynth`).
//!
//! Features:
//! - Zero-allocation `process_block(&mut [f32], &mut [f32])` suitable for lock-free audio callbacks
//! - All Virgo synth archetypes (`sine`, `saw`, `square`, `triangle`, `supersaw`, `fm`, `sub_bass`,
//!   `pluck`, `pad`, `warm_pad`, `bell`, `organ`, `strings`, `brass`, `choir`, `acid_303`,
//!   `rhodes`, `piano`, `arp`, `lead`, `808`, `noise`, `wavetable`, `warm_saw`, `glass`)
//! - Dual oscillators, up to 7-voice stereo unison detune, sub oscillator, and deterministic noise
//! - Cytomic TPT zero-delay-feedback resonant State-Variable Filter (LP / HP / BP / Notch)
//! - Independent Amp & Filter ADSR envelopes, multi-shape LFO, pitch bend, CC64 sustain,
//!   and click-free voice stealing.

use std::f64::consts::{FRAC_1_SQRT_2, PI};

use virgo_model::{MidiNote, SynthParams};

use crate::biquad::{StereoSvf, SvfMode};
use crate::midi_to_hz;

/// Maximum simultaneous polyphonic voices per `PolySynth` instance.
pub const MAX_SYNTH_VOICES: usize = 32;
/// Maximum unison sub-voices per polyphonic voice (fixed-size for zero-alloc rendering).
pub const MAX_UNISON_VOICES: usize = 7;

/// All supported Virgo synthesizer archetypes.
pub const SYNTH_ARCHETYPES: &[&str] = &[
    "sine",
    "saw",
    "square",
    "triangle",
    "supersaw",
    "fm",
    "sub_bass",
    "pluck",
    "pad",
    "warm_pad",
    "bell",
    "organ",
    "strings",
    "brass",
    "choir",
    "acid_303",
    "rhodes",
    "piano",
    "arp",
    "lead",
    "808",
    "noise",
    "wavetable",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SynthMode {
    Subtractive,
    Fm,
    Wavetable,
    Bass808,
    Acid303,
    Piano,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OscWave {
    Sine,
    Triangle,
    Saw,
    Square,
    WarmSaw,
    Glass,
    Organ,
    Choir,
    Bell,
    Brass,
    Strings,
    Noise,
    Wavetable,
}

impl OscWave {
    fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "sine" | "sub_bass" | "808" | "rhodes" => Self::Sine,
            "triangle" | "tri" => Self::Triangle,
            "saw" | "sawtooth" | "supersaw" | "lead" | "arp" | "acid_303" | "pluck" => Self::Saw,
            "square" | "pulse" => Self::Square,
            "warm_saw" | "pad" | "warm_pad" => Self::WarmSaw,
            "glass" => Self::Glass,
            "organ" => Self::Organ,
            "choir" => Self::Choir,
            "bell" | "piano" => Self::Bell,
            "brass" => Self::Brass,
            "strings" => Self::Strings,
            "noise" | "white_noise" => Self::Noise,
            "wavetable" => Self::Wavetable,
            _ => Self::Saw,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LfoShape {
    Sine,
    Triangle,
    Square,
    Sawtooth,
}

impl LfoShape {
    fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "triangle" | "tri" => Self::Triangle,
            "square" => Self::Square,
            "saw" | "sawtooth" => Self::Sawtooth,
            _ => Self::Sine,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LfoTarget {
    None,
    Pitch,
    Filter,
    Amp,
    Pan,
    Fm,
}

impl LfoTarget {
    fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "pitch" | "vibrato" => Self::Pitch,
            "filter" | "cutoff" => Self::Filter,
            "amp" | "tremolo" | "volume" => Self::Amp,
            "pan" => Self::Pan,
            "fm" | "wavetable" => Self::Fm,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnvStage {
    Idle,
    Attack,
    Decay,
    Sustain,
    Release,
}

#[derive(Debug, Clone, Copy)]
struct AdsrEnvelope {
    stage: EnvStage,
    value: f64,
    release_start: f64,
    release_elapsed: f64,
}

impl Default for AdsrEnvelope {
    fn default() -> Self {
        Self {
            stage: EnvStage::Idle,
            value: 0.0,
            release_start: 0.0,
            release_elapsed: 0.0,
        }
    }
}

impl AdsrEnvelope {
    fn trigger(&mut self) {
        self.stage = EnvStage::Attack;
        // Start from current residual level if retriggered to prevent discontinuities
        self.release_elapsed = 0.0;
    }

    fn note_off(&mut self) {
        if self.stage != EnvStage::Idle {
            self.stage = EnvStage::Release;
            self.release_start = self.value;
            self.release_elapsed = 0.0;
        }
    }

    fn reset(&mut self) {
        self.stage = EnvStage::Idle;
        self.value = 0.0;
        self.release_start = 0.0;
        self.release_elapsed = 0.0;
    }

    #[inline]
    fn is_idle(&self) -> bool {
        self.stage == EnvStage::Idle
    }

    #[inline]
    fn next_sample(
        &mut self,
        attack_s: f64,
        decay_s: f64,
        sustain: f64,
        release_s: f64,
        inv_sr: f64,
    ) -> f64 {
        let sus = sustain.clamp(0.0, 1.0);
        match self.stage {
            EnvStage::Idle => {
                self.value = 0.0;
            }
            EnvStage::Attack => {
                let att = attack_s.max(0.001);
                self.value += inv_sr / att;
                if self.value >= 1.0 {
                    self.value = 1.0;
                    self.stage = EnvStage::Decay;
                }
            }
            EnvStage::Decay => {
                let dec = decay_s.max(0.001);
                let step = (1.0 - sus) * (inv_sr / dec);
                self.value -= step;
                if self.value <= sus {
                    self.value = sus;
                    self.stage = EnvStage::Sustain;
                }
            }
            EnvStage::Sustain => {
                self.value = sus;
            }
            EnvStage::Release => {
                let rel = release_s.max(0.004);
                self.release_elapsed += inv_sr;
                // Smooth exponential release matching Virgo synth_engine (-4.5 * t/release)
                let decay_factor = (-4.5 * self.release_elapsed / rel).exp();
                self.value = self.release_start * decay_factor;
                if self.value < 1e-4 {
                    self.value = 0.0;
                    self.stage = EnvStage::Idle;
                }
            }
        }
        self.value
    }
}

/// 2nd-order PolyBLEP residual for a unit discontinuity at `t = 0`.
#[inline]
fn poly_blep(t: f64, dt: f64) -> f64 {
    if dt <= 0.0 {
        return 0.0;
    }
    if t < dt {
        let x = t / dt;
        x + x - x * x - 1.0
    } else if t > 1.0 - dt {
        let x = (t - 1.0) / dt;
        x * x + x + x + 1.0
    } else {
        0.0
    }
}

/// 2nd-order PolyBLAMP residual for a slope change of `+1` at `t = 0`.
#[inline]
fn poly_blamp(t: f64, dt: f64) -> f64 {
    if dt <= 0.0 {
        return 0.0;
    }
    if t < dt {
        let x = 1.0 - t / dt;
        (dt / 6.0) * x * x * x
    } else if t > 1.0 - dt {
        let x = 1.0 - (1.0 - t) / dt;
        (dt / 6.0) * x * x * x
    } else {
        0.0
    }
}

#[inline]
fn next_noise(rng_state: &mut u64) -> f64 {
    let mut x = *rng_state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *rng_state = x;
    let unit = ((x >> 11) as f64) * (1.0 / ((1_u64 << 53) as f64));
    unit * 2.0 - 1.0
}

#[inline]
fn eval_osc(
    phase: f64,
    dt: f64,
    wave: OscWave,
    wt_pos: f64,
    rng: &mut u64,
) -> f64 {
    let p = phase.rem_euclid(1.0);
    let rad = p * 2.0 * PI;
    match wave {
        OscWave::Sine => rad.sin(),
        OscWave::Saw => (2.0 * p - 1.0) - poly_blep(p, dt),
        OscWave::Square => {
            let pw = 0.5;
            let raw = if p < pw { 1.0 } else { -1.0 };
            let p2 = (p + 1.0 - pw).rem_euclid(1.0);
            raw + poly_blep(p, dt) - poly_blep(p2, dt)
        }
        OscWave::Triangle => {
            let raw = if p < 0.5 {
                4.0 * p - 1.0
            } else {
                3.0 - 4.0 * p
            };
            let p_half = (p + 0.5).rem_euclid(1.0);
            raw + 8.0 * poly_blamp(p, dt) - 8.0 * poly_blamp(p_half, dt)
        }
        OscWave::WarmSaw => {
            // Band-limited additive warm saw (skip partials above Nyquist)
            let mut s = 0.55 * rad.sin();
            if dt * 2.0 < 0.48 {
                s += 0.28 * (2.0 * rad).sin();
            }
            if dt * 3.0 < 0.48 {
                s += 0.16 * (3.0 * rad).sin();
            }
            if dt * 4.0 < 0.48 {
                s += 0.09 * (4.0 * rad).sin();
            }
            if dt * 5.0 < 0.48 {
                s += 0.05 * (5.0 * rad).sin();
            }
            s
        }
        OscWave::Glass => {
            let mut s = 0.60 * rad.sin();
            if dt * 3.0 < 0.48 {
                s += 0.25 * (3.0 * rad + wt_pos * 2.0).sin();
            }
            if dt * 5.0 < 0.48 {
                s += 0.18 * (5.0 * rad).sin();
            }
            if dt * 7.0 < 0.48 {
                s += 0.12 * (7.0 * rad).sin();
            }
            s * 0.85
        }
        OscWave::Organ => {
            let mut s = 0.55 * rad.sin();
            if dt * 2.0 < 0.48 {
                s += 0.45 * (2.0 * rad).sin();
            }
            if dt * 3.0 < 0.48 {
                s += 0.30 * (3.0 * rad).sin();
            }
            if dt * 4.0 < 0.48 {
                s += 0.22 * (4.0 * rad).sin();
            }
            if dt * 6.0 < 0.48 {
                s += 0.12 * (6.0 * rad).sin();
            }
            if dt * 8.0 < 0.48 {
                s += 0.08 * (8.0 * rad).sin();
            }
            s * 0.62
        }
        OscWave::Choir => {
            let mut s = 0.50 * rad.sin();
            if dt * 2.0 < 0.48 {
                s += 0.35 * (2.0 * rad + 0.4).sin();
            }
            if dt * 3.0 < 0.48 {
                s += 0.28 * (3.0 * rad + 0.9).sin();
            }
            if dt * 5.0 < 0.48 {
                s += 0.15 * (5.0 * rad).sin();
            }
            s * 0.72
        }
        OscWave::Bell => {
            let mut s = 0.55 * rad.sin();
            if dt * 2.0 < 0.48 {
                s += 0.24 * (2.0 * rad).sin();
            }
            if dt * 3.5 < 0.48 {
                s += 0.20 * (3.5 * rad).sin();
            }
            if dt * 5.4 < 0.48 {
                s += 0.12 * (5.4 * rad).sin();
            }
            s * 0.85
        }
        OscWave::Brass => {
            let saw = (2.0 * p - 1.0) - poly_blep(p, dt);
            let sq = {
                let p2 = (p + 0.35).rem_euclid(1.0);
                (if p < 0.35 { 1.0 } else { -1.0 }) + poly_blep(p, dt) - poly_blep(p2, dt)
            };
            0.7 * saw + 0.3 * sq
        }
        OscWave::Strings => {
            let saw = (2.0 * p - 1.0) - poly_blep(p, dt);
            let tri = if p < 0.5 { 4.0 * p - 1.0 } else { 3.0 - 4.0 * p };
            0.78 * saw + 0.22 * tri
        }
        OscWave::Noise => next_noise(rng),
        OscWave::Wavetable => {
            // Smooth 4-stage harmonic wavetable morph from sine -> tri -> warm_saw -> bright PolyBLEP saw
            let pos = wt_pos.clamp(0.0, 1.0) * 3.0;
            if pos < 1.0 {
                let a = rad.sin();
                let b = if p < 0.5 { 4.0 * p - 1.0 } else { 3.0 - 4.0 * p };
                a * (1.0 - pos) + b * pos
            } else if pos < 2.0 {
                let f = pos - 1.0;
                let a = if p < 0.5 { 4.0 * p - 1.0 } else { 3.0 - 4.0 * p };
                let b = eval_osc(p, dt, OscWave::WarmSaw, wt_pos, rng);
                a * (1.0 - f) + b * f
            } else {
                let f = pos - 2.0;
                let a = eval_osc(p, dt, OscWave::WarmSaw, wt_pos, rng);
                let b = (2.0 * p - 1.0) - poly_blep(p, dt);
                a * (1.0 - f) + b * f
            }
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Voice {
    active: bool,
    note: i32,
    velocity_gain: f64,
    age: u64,
    sustained_release: bool,
    note_elapsed_s: f64,
    // Per-unison-slot phase accumulators (osc1, osc2, fm modulator, sub)
    phase1: [f64; MAX_UNISON_VOICES],
    phase2: [f64; MAX_UNISON_VOICES],
    mod_phase: [f64; MAX_UNISON_VOICES],
    sub_phase: [f64; MAX_UNISON_VOICES],
    lfo_phase: f64,
    amp_env: AdsrEnvelope,
    flt_env: AdsrEnvelope,
    filter: StereoSvf,
    // Short crossfade residual when stealing an active voice so there is never a click
    steal_l: f64,
    steal_r: f64,
    steal_fade: f64,
    last_l: f64,
    last_r: f64,
    rng_state: u64,
}

impl Default for Voice {
    fn default() -> Self {
        Self {
            active: false,
            note: 60,
            velocity_gain: 0.0,
            age: 0,
            sustained_release: false,
            note_elapsed_s: 0.0,
            phase1: [0.0; MAX_UNISON_VOICES],
            phase2: [0.0; MAX_UNISON_VOICES],
            mod_phase: [0.0; MAX_UNISON_VOICES],
            sub_phase: [0.0; MAX_UNISON_VOICES],
            lfo_phase: 0.0,
            amp_env: AdsrEnvelope::default(),
            flt_env: AdsrEnvelope::default(),
            filter: StereoSvf::default(),
            steal_l: 0.0,
            steal_r: 0.0,
            steal_fade: 0.0,
            last_l: 0.0,
            last_r: 0.0,
            rng_state: 0x9E37_79B9_7F4A_7C15,
        }
    }
}

/// Build a curated `SynthParams` preset for any Virgo synth archetype name.
#[must_use]
pub fn synth_params_for_archetype(archetype: &str) -> SynthParams {
    let mut p = SynthParams::default();
    match archetype.trim().to_ascii_lowercase().as_str() {
        "sine" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.0;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.filter_cutoff = 14_000.0;
            p.filter_env_amount = 0.0;
            p.filter_resonance = 0.707;
            p.attack = 0.008;
            p.decay = 0.15;
            p.sustain = 0.85;
            p.release = 0.22;
        }
        "saw" | "sawtooth" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "sawtooth".into();
            p.osc2_mix = 0.2;
            p.osc2_detune_cents = 6.0;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.filter_cutoff = 5200.0;
            p.filter_env_amount = 1800.0;
        }
        "square" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "square".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.15;
            p.osc2_detune_cents = 5.0;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.filter_cutoff = 4200.0;
            p.filter_env_amount = 1400.0;
        }
        "triangle" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "triangle".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.15;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.filter_cutoff = 6000.0;
            p.filter_env_amount = 400.0;
            p.filter_resonance = 0.707;
        }
        "supersaw" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "sawtooth".into();
            p.osc2_mix = 0.35;
            p.osc2_semitones = 0;
            p.osc2_detune_cents = 14.0;
            p.unison_voices = 7;
            p.unison_detune_cents = 26.0;
            p.sub_osc_level = 0.15;
            p.attack = 0.012;
            p.decay = 0.35;
            p.sustain = 0.78;
            p.release = 0.45;
            p.filter_cutoff = 6800.0;
            p.filter_resonance = 1.2;
            p.filter_env_amount = 2400.0;
        }
        "fm" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.0;
            p.fm_ratio = 2.0;
            p.fm_index = 3.2;
            p.unison_voices = 2;
            p.unison_detune_cents = 7.0;
            p.attack = 0.006;
            p.decay = 0.32;
            p.sustain = 0.55;
            p.release = 0.30;
            p.filter_cutoff = 6800.0;
            p.filter_env_amount = 1800.0;
        }
        "sub_bass" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.22;
            p.osc2_semitones = 0;
            p.unison_voices = 1;
            p.sub_osc_level = 0.65;
            p.attack = 0.010;
            p.decay = 0.20;
            p.sustain = 0.85;
            p.release = 0.20;
            p.filter_cutoff = 420.0;
            p.filter_resonance = 0.9;
            p.filter_env_amount = 240.0;
            p.gain = 0.85;
        }
        "pluck" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.35;
            p.osc2_semitones = 12;
            p.unison_voices = 2;
            p.unison_detune_cents = 8.0;
            p.attack = 0.002;
            p.decay = 0.24;
            p.sustain = 0.08;
            p.release = 0.28;
            p.filter_cutoff = 900.0;
            p.filter_resonance = 1.6;
            p.filter_env_amount = 5200.0;
            p.filter_attack = 0.002;
            p.filter_decay = 0.16;
            p.filter_sustain = 0.05;
        }
        "pad" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "warm_saw".into();
            p.osc2_wave = "choir".into();
            p.osc2_mix = 0.45;
            p.osc2_semitones = 12;
            p.unison_voices = 5;
            p.unison_detune_cents = 18.0;
            p.wavetable_pos = 0.5;
            p.attack = 0.45;
            p.decay = 0.80;
            p.sustain = 0.82;
            p.release = 1.35;
            p.filter_cutoff = 2000.0;
            p.filter_resonance = 1.1;
            p.filter_env_amount = 1100.0;
            p.filter_attack = 0.65;
            p.lfo_rate = 0.4;
            p.lfo_depth = 0.22;
            p.lfo_target = "filter".into();
            p.gain = 0.60;
        }
        "warm_pad" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "warm_saw".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.4;
            p.osc2_detune_cents = 11.0;
            p.unison_voices = 4;
            p.unison_detune_cents = 16.0;
            p.sub_osc_level = 0.25;
            p.attack = 0.55;
            p.decay = 0.9;
            p.sustain = 0.85;
            p.release = 1.5;
            p.filter_cutoff = 1350.0;
            p.filter_resonance = 0.9;
            p.filter_env_amount = 750.0;
            p.filter_attack = 0.7;
            p.lfo_rate = 0.35;
            p.lfo_depth = 0.18;
            p.lfo_target = "filter".into();
            p.gain = 0.62;
        }
        "bell" => {
            p.mode = "fm".into();
            p.osc1_wave = "bell".into();
            p.osc2_wave = "glass".into();
            p.osc2_mix = 0.22;
            p.osc2_semitones = 12;
            p.fm_ratio = 3.5;
            p.fm_index = 4.2;
            p.unison_voices = 2;
            p.unison_detune_cents = 5.0;
            p.attack = 0.002;
            p.decay = 0.95;
            p.sustain = 0.08;
            p.release = 1.1;
            p.filter_cutoff = 7500.0;
            p.filter_resonance = 1.0;
            p.filter_env_amount = 2200.0;
        }
        "organ" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "organ".into();
            p.osc2_wave = "organ".into();
            p.osc2_mix = 0.25;
            p.osc2_semitones = 12;
            p.unison_voices = 2;
            p.unison_detune_cents = 5.0;
            p.sub_osc_level = 0.2;
            p.attack = 0.006;
            p.decay = 0.1;
            p.sustain = 0.92;
            p.release = 0.08;
            p.filter_cutoff = 4600.0;
            p.filter_resonance = 0.8;
            p.filter_env_amount = 200.0;
            p.lfo_rate = 5.8;
            p.lfo_depth = 0.06;
            p.lfo_target = "amp".into();
        }
        "strings" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "strings".into();
            p.osc2_wave = "warm_saw".into();
            p.osc2_mix = 0.45;
            p.osc2_detune_cents = 9.0;
            p.unison_voices = 5;
            p.unison_detune_cents = 15.0;
            p.attack = 0.28;
            p.decay = 0.5;
            p.sustain = 0.85;
            p.release = 0.75;
            p.filter_cutoff = 3400.0;
            p.filter_resonance = 0.9;
            p.filter_env_amount = 1400.0;
            p.filter_attack = 0.35;
            p.lfo_rate = 4.8;
            p.lfo_depth = 0.07;
            p.lfo_target = "pitch".into();
            p.gain = 0.64;
        }
        "brass" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "brass".into();
            p.osc2_wave = "sawtooth".into();
            p.osc2_mix = 0.5;
            p.osc2_detune_cents = 11.0;
            p.unison_voices = 4;
            p.unison_detune_cents = 15.0;
            p.sub_osc_level = 0.22;
            p.attack = 0.09;
            p.decay = 0.35;
            p.sustain = 0.82;
            p.release = 0.38;
            p.filter_cutoff = 1150.0;
            p.filter_resonance = 1.9;
            p.filter_env_amount = 3800.0;
            p.filter_attack = 0.11;
            p.filter_decay = 0.35;
            p.filter_sustain = 0.55;
        }
        "choir" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "choir".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.3;
            p.unison_voices = 4;
            p.unison_detune_cents = 14.0;
            p.attack = 0.35;
            p.decay = 0.6;
            p.sustain = 0.85;
            p.release = 1.1;
            p.filter_cutoff = 3000.0;
            p.filter_resonance = 1.1;
            p.filter_env_amount = 800.0;
            p.lfo_rate = 4.4;
            p.lfo_depth = 0.06;
            p.lfo_target = "pitch".into();
            p.gain = 0.65;
        }
        "acid_303" => {
            p.mode = "acid_303".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.2;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.attack = 0.002;
            p.decay = 0.22;
            p.sustain = 0.35;
            p.release = 0.12;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 480.0;
            p.filter_resonance = 6.5;
            p.filter_env_amount = 4400.0;
            p.filter_attack = 0.002;
            p.filter_decay = 0.18;
            p.filter_sustain = 0.05;
            p.gain = 0.78;
        }
        "rhodes" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.0;
            p.fm_ratio = 1.0;
            p.fm_index = 1.4;
            p.unison_voices = 2;
            p.unison_detune_cents = 5.0;
            p.noise_level = 0.01;
            p.attack = 0.006;
            p.decay = 0.65;
            p.sustain = 0.28;
            p.release = 0.55;
            p.filter_cutoff = 2400.0;
            p.filter_resonance = 0.9;
            p.filter_env_amount = 1500.0;
            p.lfo_rate = 3.4;
            p.lfo_depth = 0.14;
            p.lfo_target = "amp".into();
        }
        "piano" => {
            p.mode = "piano".into();
            p.osc1_wave = "warm_saw".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.45;
            p.osc2_detune_cents = 3.5;
            p.unison_voices = 2;
            p.unison_detune_cents = 4.0;
            p.noise_level = 0.04;
            p.attack = 0.003;
            p.decay = 0.85;
            p.sustain = 0.18;
            p.release = 0.45;
            p.filter_cutoff = 1800.0;
            p.filter_resonance = 0.85;
            p.filter_env_amount = 4200.0;
            p.filter_attack = 0.002;
            p.filter_decay = 0.32;
            p.filter_sustain = 0.12;
        }
        "arp" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.4;
            p.osc2_semitones = 12;
            p.unison_voices = 2;
            p.unison_detune_cents = 9.0;
            p.attack = 0.003;
            p.decay = 0.18;
            p.sustain = 0.18;
            p.release = 0.22;
            p.filter_cutoff = 1600.0;
            p.filter_resonance = 2.0;
            p.filter_env_amount = 3800.0;
            p.filter_decay = 0.15;
        }
        "lead" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.4;
            p.osc2_detune_cents = 10.0;
            p.unison_voices = 4;
            p.unison_detune_cents = 14.0;
            p.sub_osc_level = 0.2;
            p.attack = 0.006;
            p.decay = 0.25;
            p.sustain = 0.78;
            p.release = 0.25;
            p.filter_cutoff = 5200.0;
            p.filter_resonance = 2.2;
            p.filter_env_amount = 2400.0;
            p.lfo_rate = 5.4;
            p.lfo_depth = 0.09;
            p.lfo_target = "pitch".into();
        }
        "808" => {
            p.mode = "808".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.0;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.attack = 0.002;
            p.decay = 0.85;
            p.sustain = 0.12;
            p.release = 0.35;
            p.filter_cutoff = 380.0;
            p.filter_resonance = 0.8;
            p.filter_env_amount = 900.0;
            p.filter_decay = 0.06;
            p.gain = 0.90;
        }
        "noise" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "noise".into();
            p.osc2_wave = "noise".into();
            p.osc2_mix = 0.0;
            p.unison_voices = 1;
            p.sub_osc_level = 0.0;
            p.noise_level = 0.5;
            p.attack = 0.01;
            p.decay = 0.3;
            p.sustain = 0.7;
            p.release = 0.3;
            p.filter_type = "bandpass".into();
            p.filter_cutoff = 2400.0;
            p.filter_resonance = 1.4;
            p.filter_env_amount = 1500.0;
        }
        "wavetable" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "wavetable".into();
            p.osc2_wave = "glass".into();
            p.osc2_mix = 0.35;
            p.unison_voices = 3;
            p.unison_detune_cents = 12.0;
            p.wavetable_pos = 0.45;
            p.lfo_rate = 0.8;
            p.lfo_depth = 0.35;
            p.lfo_target = "fm".into();
            p.filter_cutoff = 4200.0;
            p.filter_env_amount = 2000.0;
        }
        _ => {}
    }
    p
}

/// Real-time sample-accurate PolyBLEP polyphonic synthesizer.
#[derive(Debug, Clone)]
pub struct PolySynth {
    sample_rate: f64,
    inv_sr: f64,
    params: SynthParams,
    mode: SynthMode,
    osc1_wave: OscWave,
    osc2_wave: OscWave,
    filter_mode: SvfMode,
    lfo_shape: LfoShape,
    lfo_target: LfoTarget,
    unison_count: usize,
    unison_ratios: [f64; MAX_UNISON_VOICES],
    unison_pan_l: [f64; MAX_UNISON_VOICES],
    unison_pan_r: [f64; MAX_UNISON_VOICES],
    unison_norm: f64,
    osc2_pitch_ratio: f64,
    voices: [Voice; MAX_SYNTH_VOICES],
    age_counter: u64,
    pitch_bend_norm: f64,
    pitch_bend_range_st: f64,
    sustain_down: bool,
    mod_wheel: f64,
    expression_gain: f64,
}

impl PolySynth {
    /// Construct a new polyphonic synthesizer from `SynthParams`.
    #[must_use]
    pub fn new(params: SynthParams, sample_rate: u32) -> Self {
        let sr = f64::from(sample_rate.max(8000));
        let mut voices = [Voice::default(); MAX_SYNTH_VOICES];
        for (i, v) in voices.iter_mut().enumerate() {
            v.rng_state = 0x9E37_79B9_7F4A_7C15_u64
                .wrapping_add(((i as u64) + 1).wrapping_mul(0xBF58_476D_1CE4_E5B9));
        }
        let mut synth = Self {
            sample_rate: sr,
            inv_sr: 1.0 / sr,
            params: SynthParams::default(),
            mode: SynthMode::Subtractive,
            osc1_wave: OscWave::Saw,
            osc2_wave: OscWave::Square,
            filter_mode: SvfMode::Lowpass,
            lfo_shape: LfoShape::Sine,
            lfo_target: LfoTarget::Filter,
            unison_count: 1,
            unison_ratios: [1.0; MAX_UNISON_VOICES],
            unison_pan_l: [FRAC_1_SQRT_2; MAX_UNISON_VOICES],
            unison_pan_r: [FRAC_1_SQRT_2; MAX_UNISON_VOICES],
            unison_norm: 1.0,
            osc2_pitch_ratio: 1.0,
            voices,
            age_counter: 0,
            pitch_bend_norm: 0.0,
            pitch_bend_range_st: 2.0,
            sustain_down: false,
            mod_wheel: 0.0,
            expression_gain: 1.0,
        };
        synth.set_params(params);
        synth
    }

    /// Construct a `PolySynth` pre-configured for one of Virgo's built-in archetypes.
    #[must_use]
    pub fn from_archetype(archetype: &str, sample_rate: u32) -> Self {
        Self::new(synth_params_for_archetype(archetype), sample_rate)
    }

    /// Hot-update all synthesizer parameters without allocating or dropping active voices.
    pub fn set_params(&mut self, params: SynthParams) {
        self.mode = match params.mode.trim().to_ascii_lowercase().as_str() {
            "fm" => SynthMode::Fm,
            "wavetable" => SynthMode::Wavetable,
            "808" => SynthMode::Bass808,
            "acid_303" | "acid" | "303" => SynthMode::Acid303,
            "piano" => SynthMode::Piano,
            _ => {
                // Also recognize special modes if passed via osc1_wave
                match params.osc1_wave.trim().to_ascii_lowercase().as_str() {
                    "808" => SynthMode::Bass808,
                    "acid_303" => SynthMode::Acid303,
                    "piano" => SynthMode::Piano,
                    "fm" => SynthMode::Fm,
                    "wavetable" => SynthMode::Wavetable,
                    _ => SynthMode::Subtractive,
                }
            }
        };
        self.osc1_wave = OscWave::from_name(&params.osc1_wave);
        self.osc2_wave = OscWave::from_name(&params.osc2_wave);
        self.filter_mode = SvfMode::from_name(&params.filter_type);
        self.lfo_shape = LfoShape::from_name(&params.lfo_shape);
        self.lfo_target = LfoTarget::from_name(&params.lfo_target);

        let u_cnt = (params.unison_voices as usize).clamp(1, MAX_UNISON_VOICES);
        self.unison_count = u_cnt;
        self.unison_norm = 1.0 / (u_cnt as f64).sqrt();
        if u_cnt == 1 {
            self.unison_ratios[0] = 1.0;
            let rad = 0.25 * PI;
            self.unison_pan_l[0] = rad.cos();
            self.unison_pan_r[0] = rad.sin();
        } else {
            let detune_max = params.unison_detune_cents.clamp(0.0, 120.0);
            for i in 0..u_cnt {
                let t = (i as f64) / ((u_cnt - 1) as f64); // 0..1
                let cents = -detune_max + 2.0 * detune_max * t;
                let pan = -0.78 + 1.56 * t;
                let pan_rad = (pan + 1.0) * 0.25 * PI;
                self.unison_ratios[i] = 2.0_f64.powf(cents / 1200.0);
                self.unison_pan_l[i] = pan_rad.cos();
                self.unison_pan_r[i] = pan_rad.sin();
            }
        }

        self.osc2_pitch_ratio = 2.0_f64.powf(f64::from(params.osc2_semitones) / 12.0)
            * 2.0_f64.powf(params.osc2_detune_cents / 1200.0);
        self.params = params;
    }

    /// Zero-allocation, zero-drop real-time parameter update (safe for audio callback thread).
    ///
    /// Updates all numeric synthesis parameters, unison tuning/pan tables, and parsed `Copy`
    /// oscillator/filter/LFO mode enums without touching or dropping heap `String` fields.
    pub fn apply_params_rt(&mut self, params: &SynthParams) {
        let mode_s = params.mode.trim();
        let w1_s = params.osc1_wave.trim();
        self.mode = if mode_s.eq_ignore_ascii_case("fm") {
            SynthMode::Fm
        } else if mode_s.eq_ignore_ascii_case("wavetable") {
            SynthMode::Wavetable
        } else if mode_s.eq_ignore_ascii_case("808") {
            SynthMode::Bass808
        } else if mode_s.eq_ignore_ascii_case("acid_303")
            || mode_s.eq_ignore_ascii_case("acid")
            || mode_s.eq_ignore_ascii_case("303")
        {
            SynthMode::Acid303
        } else if mode_s.eq_ignore_ascii_case("piano") {
            SynthMode::Piano
        } else if w1_s.eq_ignore_ascii_case("808") {
            SynthMode::Bass808
        } else if w1_s.eq_ignore_ascii_case("acid_303") {
            SynthMode::Acid303
        } else if w1_s.eq_ignore_ascii_case("piano") {
            SynthMode::Piano
        } else if w1_s.eq_ignore_ascii_case("fm") {
            SynthMode::Fm
        } else if w1_s.eq_ignore_ascii_case("wavetable") {
            SynthMode::Wavetable
        } else {
            SynthMode::Subtractive
        };

        let parse_wave = |raw: &str| -> OscWave {
            let s = raw.trim();
            if s.eq_ignore_ascii_case("sine")
                || s.eq_ignore_ascii_case("sin")
                || s.eq_ignore_ascii_case("sub_bass")
                || s.eq_ignore_ascii_case("808")
                || s.eq_ignore_ascii_case("rhodes")
            {
                OscWave::Sine
            } else if s.eq_ignore_ascii_case("triangle") || s.eq_ignore_ascii_case("tri") {
                OscWave::Triangle
            } else if s.eq_ignore_ascii_case("square")
                || s.eq_ignore_ascii_case("sqr")
                || s.eq_ignore_ascii_case("pulse")
            {
                OscWave::Square
            } else if s.eq_ignore_ascii_case("warm_saw")
                || s.eq_ignore_ascii_case("warmsaw")
                || s.eq_ignore_ascii_case("pad")
                || s.eq_ignore_ascii_case("warm_pad")
            {
                OscWave::WarmSaw
            } else if s.eq_ignore_ascii_case("glass") {
                OscWave::Glass
            } else if s.eq_ignore_ascii_case("organ") {
                OscWave::Organ
            } else if s.eq_ignore_ascii_case("choir") || s.eq_ignore_ascii_case("vox") {
                OscWave::Choir
            } else if s.eq_ignore_ascii_case("bell") || s.eq_ignore_ascii_case("piano") {
                OscWave::Bell
            } else if s.eq_ignore_ascii_case("brass") {
                OscWave::Brass
            } else if s.eq_ignore_ascii_case("strings") {
                OscWave::Strings
            } else if s.eq_ignore_ascii_case("noise") || s.eq_ignore_ascii_case("white_noise") {
                OscWave::Noise
            } else if s.eq_ignore_ascii_case("wavetable") {
                OscWave::Wavetable
            } else {
                OscWave::Saw
            }
        };
        self.osc1_wave = parse_wave(&params.osc1_wave);
        self.osc2_wave = parse_wave(&params.osc2_wave);

        let ft = params.filter_type.trim();
        self.filter_mode = if ft.eq_ignore_ascii_case("highpass") || ft.eq_ignore_ascii_case("hp") {
            SvfMode::Highpass
        } else if ft.eq_ignore_ascii_case("bandpass") || ft.eq_ignore_ascii_case("bp") {
            SvfMode::Bandpass
        } else if ft.eq_ignore_ascii_case("notch") {
            SvfMode::Notch
        } else {
            SvfMode::Lowpass
        };

        let ls = params.lfo_shape.trim();
        self.lfo_shape = if ls.eq_ignore_ascii_case("triangle") || ls.eq_ignore_ascii_case("tri") {
            LfoShape::Triangle
        } else if ls.eq_ignore_ascii_case("square") || ls.eq_ignore_ascii_case("sqr") {
            LfoShape::Square
        } else if ls.eq_ignore_ascii_case("saw") || ls.eq_ignore_ascii_case("sawtooth") {
            LfoShape::Sawtooth
        } else {
            LfoShape::Sine
        };

        let lt = params.lfo_target.trim();
        self.lfo_target = if lt.eq_ignore_ascii_case("pitch") || lt.eq_ignore_ascii_case("vibrato") {
            LfoTarget::Pitch
        } else if lt.eq_ignore_ascii_case("amp") || lt.eq_ignore_ascii_case("tremolo") {
            LfoTarget::Amp
        } else if lt.eq_ignore_ascii_case("pan") {
            LfoTarget::Pan
        } else {
            LfoTarget::Filter
        };

        let u_cnt = (params.unison_voices as usize).clamp(1, MAX_UNISON_VOICES);
        self.unison_count = u_cnt;
        self.unison_norm = 1.0 / (u_cnt as f64).sqrt();
        if u_cnt == 1 {
            self.unison_ratios[0] = 1.0;
            let rad = 0.25 * PI;
            self.unison_pan_l[0] = rad.cos();
            self.unison_pan_r[0] = rad.sin();
        } else {
            let detune_max = params.unison_detune_cents.clamp(0.0, 120.0);
            for i in 0..u_cnt {
                let t = (i as f64) / ((u_cnt - 1) as f64);
                let cents = -detune_max + 2.0 * detune_max * t;
                let pan = -0.78 + 1.56 * t;
                let pan_rad = (pan + 1.0) * 0.25 * PI;
                self.unison_ratios[i] = 2.0_f64.powf(cents / 1200.0);
                self.unison_pan_l[i] = pan_rad.cos();
                self.unison_pan_r[i] = pan_rad.sin();
            }
        }

        self.osc2_pitch_ratio = 2.0_f64.powf(f64::from(params.osc2_semitones) / 12.0)
            * 2.0_f64.powf(params.osc2_detune_cents / 1200.0);

        // Copy scalar numeric parameters without allocating/dropping any String fields.
        self.params.osc2_mix = params.osc2_mix;
        self.params.osc2_semitones = params.osc2_semitones;
        self.params.osc2_detune_cents = params.osc2_detune_cents;
        self.params.unison_voices = params.unison_voices;
        self.params.unison_detune_cents = params.unison_detune_cents;
        self.params.fm_ratio = params.fm_ratio;
        self.params.fm_index = params.fm_index;
        self.params.wavetable_pos = params.wavetable_pos;
        self.params.sub_osc_level = params.sub_osc_level;
        self.params.noise_level = params.noise_level;
        self.params.attack = params.attack;
        self.params.decay = params.decay;
        self.params.sustain = params.sustain;
        self.params.release = params.release;
        self.params.filter_cutoff = params.filter_cutoff;
        self.params.filter_resonance = params.filter_resonance;
        self.params.filter_env_amount = params.filter_env_amount;
        self.params.filter_attack = params.filter_attack;
        self.params.filter_decay = params.filter_decay;
        self.params.filter_sustain = params.filter_sustain;
        self.params.filter_release = params.filter_release;
        self.params.lfo_rate = params.lfo_rate;
        self.params.lfo_depth = params.lfo_depth;
        self.params.gain = params.gain;
    }

    /// Switch to a named Virgo archetype preset.
    pub fn set_archetype(&mut self, archetype: &str) {
        self.set_params(synth_params_for_archetype(archetype));
    }

    #[must_use]
    pub fn params(&self) -> &SynthParams {
        &self.params
    }

    #[must_use]
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate as u32
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let sr = f64::from(sample_rate.max(8000));
        self.sample_rate = sr;
        self.inv_sr = 1.0 / sr;
    }

    /// Set pitch bend in normalized range `[-1.0, 1.0]`.
    pub fn set_pitch_bend(&mut self, normalized: f32) {
        self.pitch_bend_norm = f64::from(normalized).clamp(-1.0, 1.0);
    }

    /// Set pitch bend from 14-bit MIDI value `0..=16383` (center = `8192`).
    pub fn set_pitch_bend_raw(&mut self, value_14bit: u16) {
        let centered = (f64::from(value_14bit.min(16_383)) - 8192.0) / 8192.0;
        self.pitch_bend_norm = centered.clamp(-1.0, 1.0);
    }

    /// Set pitch bend range in semitones (default `2.0`).
    pub fn set_pitch_bend_range(&mut self, semitones: f32) {
        self.pitch_bend_range_st = f64::from(semitones).clamp(0.0, 24.0);
    }

    /// Handle MIDI sustain pedal (CC64).
    pub fn set_sustain_pedal(&mut self, down: bool) {
        let was_down = self.sustain_down;
        self.sustain_down = down;
        if was_down && !down {
            for v in &mut self.voices {
                if v.active && v.sustained_release {
                    v.sustained_release = false;
                    v.amp_env.note_off();
                    v.flt_env.note_off();
                }
            }
        }
    }

    /// Handle standard MIDI Control Change messages (CC1 Mod Wheel, CC11 Expression, CC64 Sustain, CC120/123 All Off).
    pub fn control_change(&mut self, cc: u8, value: u8) {
        match cc {
            1 => {
                self.mod_wheel = f64::from(value.min(127)) / 127.0;
            }
            11 => {
                self.expression_gain = (f64::from(value.min(127)) / 127.0).clamp(0.0, 1.0);
            }
            64 => {
                self.set_sustain_pedal(value >= 64);
            }
            120 => self.reset(),
            123 => self.all_notes_off(),
            _ => {}
        }
    }

    /// Zero-allocation block-rate parameter automation from normalized `[0.0, 1.0]`.
    pub fn apply_automated_param(&mut self, param: &str, norm_0_1: f64) {
        let n = if norm_0_1.is_finite() {
            norm_0_1.clamp(0.0, 1.0)
        } else {
            0.5
        };
        match param {
            "filter_cutoff" => {
                self.params.filter_cutoff = 60.0 * (18_000.0 / 60.0_f64).powf(n);
            }
            "filter_resonance" => {
                self.params.filter_resonance = 0.5 + n * 11.5;
            }
            "filter_env_amount" => {
                self.params.filter_env_amount = -6000.0 + n * 14_000.0;
            }
            "lfo_depth" => {
                self.params.lfo_depth = n;
            }
            "lfo_rate" => {
                self.params.lfo_rate = 0.1 + n * 16.0;
            }
            "osc2_mix" => {
                self.params.osc2_mix = n;
            }
            "fm_index" => {
                self.params.fm_index = n * 12.0;
            }
            "wavetable_pos" => {
                self.params.wavetable_pos = n;
            }
            "sub_osc_level" => {
                self.params.sub_osc_level = n;
            }
            "noise_level" => {
                self.params.noise_level = n;
            }
            "attack" => {
                self.params.attack = 0.002 + n * 1.5;
            }
            "decay" => {
                self.params.decay = 0.01 + n * 2.0;
            }
            "sustain" => {
                self.params.sustain = n;
            }
            "release" => {
                self.params.release = 0.01 + n * 2.5;
            }
            "gain" => {
                self.params.gain = n * 1.5;
            }
            _ => {}
        }
    }

    /// Trigger a MIDI note (`velocity == 0` is treated as `note_off`).
    pub fn note_on(&mut self, note: i32, velocity: i32) {
        if velocity <= 0 {
            self.note_off(note);
            return;
        }
        let vel_norm = (f64::from(velocity.clamp(1, 127)) / 127.0).powf(1.3);
        let slot = self.allocate_voice_slot(note);
        self.age_counter = self.age_counter.wrapping_add(1);
        let age = self.age_counter;
        let is_stealing = self.voices[slot].active;

        let v = &mut self.voices[slot];
        if is_stealing {
            v.steal_l = v.last_l;
            v.steal_r = v.last_r;
            v.steal_fade = 1.0;
        } else {
            v.steal_fade = 0.0;
            v.phase1 = [0.0; MAX_UNISON_VOICES];
            v.phase2 = [0.0; MAX_UNISON_VOICES];
            v.mod_phase = [0.0; MAX_UNISON_VOICES];
            v.sub_phase = [0.0; MAX_UNISON_VOICES];
            // Slight spread of initial unison phases avoids harsh DC comb click on chord attack
            for u in 1..MAX_UNISON_VOICES {
                let offset = (u as f64) * 0.137;
                v.phase1[u] = offset;
                v.phase2[u] = (offset + 0.23) % 1.0;
            }
            v.filter.reset();
        }
        v.active = true;
        v.note = note.clamp(0, 127);
        v.velocity_gain = vel_norm;
        v.age = age;
        v.sustained_release = false;
        v.note_elapsed_s = 0.0;
        v.lfo_phase = 0.0;
        v.amp_env.trigger();
        v.flt_env.trigger();
    }

    /// Release a MIDI note (held if sustain pedal CC64 is depressed).
    pub fn note_off(&mut self, note: i32) {
        let target = note.clamp(0, 127);
        for v in &mut self.voices {
            if v.active && v.note == target && v.amp_env.stage != EnvStage::Release {
                if self.sustain_down {
                    v.sustained_release = true;
                } else {
                    v.amp_env.note_off();
                    v.flt_env.note_off();
                }
            }
        }
    }

    /// Release all currently playing voices smoothly.
    pub fn all_notes_off(&mut self) {
        self.sustain_down = false;
        for v in &mut self.voices {
            if v.active {
                v.sustained_release = false;
                v.amp_env.note_off();
                v.flt_env.note_off();
            }
        }
    }

    /// Immediately silence all voices and clear filter state.
    pub fn reset(&mut self) {
        self.sustain_down = false;
        for v in &mut self.voices {
            v.active = false;
            v.sustained_release = false;
            v.steal_fade = 0.0;
            v.last_l = 0.0;
            v.last_r = 0.0;
            v.amp_env.reset();
            v.flt_env.reset();
            v.filter.reset();
        }
    }

    /// Count of currently active polyphonic voices.
    #[must_use]
    pub fn active_voice_count(&self) -> usize {
        self.voices.iter().filter(|v| v.active).count()
    }

    fn allocate_voice_slot(&self, note: i32) -> usize {
        // 1. Free slot
        for (i, v) in self.voices.iter().enumerate() {
            if !v.active {
                return i;
            }
        }
        // 2. Retrigger same note if already in release
        for (i, v) in self.voices.iter().enumerate() {
            if v.note == note && v.amp_env.stage == EnvStage::Release {
                return i;
            }
        }
        // 3. Quietest releasing voice
        let mut best_rel: Option<(usize, f64)> = None;
        for (i, v) in self.voices.iter().enumerate() {
            if v.amp_env.stage == EnvStage::Release {
                let amp = v.amp_env.value;
                if best_rel.is_none_or(|(_, cur)| amp < cur) {
                    best_rel = Some((i, amp));
                }
            }
        }
        if let Some((idx, _)) = best_rel {
            return idx;
        }
        // 4. Oldest active voice
        let mut oldest_idx = 0;
        let mut oldest_age = u64::MAX;
        for (i, v) in self.voices.iter().enumerate() {
            if v.age < oldest_age {
                oldest_age = v.age;
                oldest_idx = i;
            }
        }
        oldest_idx
    }

    /// Render stereo audio into `left` and `right` (additive or overwrite? Overwrites to zero first
    /// then sums active voices — zero heap allocations!).
    pub fn process_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.process_block_with_cutoff(left, right, None);
    }

    /// Zero-allocation stereo block synthesis with optional per-sample normalized (`0..=1`) filter
    /// cutoff automation.
    pub fn process_block_with_cutoff(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        cutoff_automation: Option<&[f32]>,
    ) {
        let n = left.len().min(right.len());
        left[..n].fill(0.0);
        right[..n].fill(0.0);
        if n == 0 {
            return;
        }

        let bend_ratio = 2.0_f64.powf((self.pitch_bend_norm * self.pitch_bend_range_st) / 12.0);
        let inv_sr = self.inv_sr;
        let sr = self.sample_rate;
        let u_cnt = self.unison_count;
        let u_norm = self.unison_norm;
        let osc2_mix = self.params.osc2_mix.clamp(0.0, 1.0);
        let osc2_ratio = self.osc2_pitch_ratio;
        let sub_lvl = self.params.sub_osc_level.clamp(0.0, 1.5);
        let noise_lvl = self.params.noise_level.clamp(0.0, 1.5);
        let lfo_rate = self.params.lfo_rate.max(0.0);
        let lfo_depth = (self.params.lfo_depth + self.mod_wheel * 0.35).clamp(0.0, 1.5);
        let fm_ratio = self.params.fm_ratio.clamp(0.125, 16.0);
        let fm_index = self.params.fm_index.clamp(0.0, 20.0);
        let wt_pos_base = self.params.wavetable_pos.clamp(0.0, 1.0);
        let base_cutoff = self.params.filter_cutoff.clamp(35.0, sr * 0.45);
        let filter_res = self.params.filter_resonance.clamp(0.45, 14.0);
        let filter_env_amt = self.params.filter_env_amount;
        let gain_param = self.params.gain.clamp(0.0, 2.0) * 0.48 * self.expression_gain;
        let steal_step = inv_sr / 0.004; // 4 ms de-click crossfade

        let att = self.params.attack;
        let dec = self.params.decay;
        let sus = self.params.sustain;
        let rel = self.params.release;
        let f_att = self.params.filter_attack;
        let f_dec = self.params.filter_decay;
        let f_sus = self.params.filter_sustain;
        let f_rel = self.params.filter_release;

        let mode = self.mode;
        let osc1_w = self.osc1_wave;
        let osc2_w = self.osc2_wave;
        let filter_mode = self.filter_mode;
        let lfo_shape = self.lfo_shape;
        let lfo_target = self.lfo_target;
        let u_ratios = self.unison_ratios;
        let u_pan_l = self.unison_pan_l;
        let u_pan_r = self.unison_pan_r;

        for voice in &mut self.voices {
            if !voice.active {
                continue;
            }
            let base_freq = midi_to_hz(f64::from(voice.note)) * bend_ratio;
            let voice_gain = voice.velocity_gain * gain_param;

            for i in 0..n {
                let amp_e = voice.amp_env.next_sample(att, dec, sus, rel, inv_sr);
                let flt_e = voice.flt_env.next_sample(f_att, f_dec, f_sus, f_rel, inv_sr);

                if voice.amp_env.is_idle() && voice.steal_fade <= 0.0 {
                    voice.active = false;
                    voice.last_l = 0.0;
                    voice.last_r = 0.0;
                    break;
                }

                // LFO sample
                let lfo_p = voice.lfo_phase;
                voice.lfo_phase = (voice.lfo_phase + lfo_rate * inv_sr).rem_euclid(1.0);
                let lfo_raw = match lfo_shape {
                    LfoShape::Sine => (lfo_p * 2.0 * PI).sin(),
                    LfoShape::Triangle => {
                        if lfo_p < 0.5 {
                            4.0 * lfo_p - 1.0
                        } else {
                            3.0 - 4.0 * lfo_p
                        }
                    }
                    LfoShape::Square => {
                        if lfo_p < 0.5 {
                            1.0
                        } else {
                            -1.0
                        }
                    }
                    LfoShape::Sawtooth => 2.0 * lfo_p - 1.0,
                };
                let lfo = lfo_raw * lfo_depth;

                let pitch_mod = if lfo_target == LfoTarget::Pitch {
                    2.0_f64.powf(lfo * 0.5 / 12.0)
                } else {
                    1.0
                };

                // 808 pitch drop envelope (fast exponential pitch drop at attack)
                let mode_pitch_mult = if mode == SynthMode::Bass808 {
                    1.0 + 2.2 * (-voice.note_elapsed_s / 0.028).exp()
                } else {
                    1.0
                };

                let mut sum_l = 0.0_f64;
                let mut sum_r = 0.0_f64;

                for u in 0..u_cnt {
                    let freq1 = base_freq * u_ratios[u] * pitch_mod * mode_pitch_mult;
                    let dt1 = (freq1 * inv_sr).clamp(0.0, 0.49);
                    let p1 = voice.phase1[u];
                    voice.phase1[u] = (p1 + dt1).rem_euclid(1.0);

                    let freq2 = freq1 * osc2_ratio;
                    let dt2 = (freq2 * inv_sr).clamp(0.0, 0.49);
                    let p2 = voice.phase2[u];
                    voice.phase2[u] = (p2 + dt2).rem_euclid(1.0);

                    let mut sig = match mode {
                        SynthMode::Fm => {
                            let mod_dt = (freq1 * fm_ratio * inv_sr).clamp(0.0, 0.49);
                            let mp = voice.mod_phase[u];
                            voice.mod_phase[u] = (mp + mod_dt).rem_euclid(1.0);
                            let idx_mod = fm_index
                                * (1.0 + if lfo_target == LfoTarget::Fm { 0.6 * lfo } else { 0.0 });
                            let fm_env = 0.45 + 0.55 * (-voice.note_elapsed_s / dec.max(0.05)).exp();
                            let carrier = (p1 * 2.0 * PI + idx_mod * fm_env * (mp * 2.0 * PI).sin()).sin();
                            if osc2_mix > 0.01 {
                                let o2 = eval_osc(p2, dt2, osc2_w, wt_pos_base, &mut voice.rng_state);
                                (1.0 - osc2_mix) * carrier + osc2_mix * o2
                            } else {
                                carrier
                            }
                        }
                        SynthMode::Wavetable => {
                            let morph = (wt_pos_base
                                + if lfo_target == LfoTarget::Fm { 0.3 * lfo } else { 0.0 })
                            .clamp(0.0, 1.0);
                            let w1 = eval_osc(p1, dt1, osc1_w, morph, &mut voice.rng_state);
                            let w2 = eval_osc(p1, dt1, osc2_w, morph, &mut voice.rng_state);
                            let mut blended = (1.0 - morph) * w1 + morph * w2;
                            if osc2_mix > 0.01 && self.params.osc2_semitones != 0 {
                                let o2 = eval_osc(p2, dt2, osc2_w, morph, &mut voice.rng_state);
                                blended = (1.0 - osc2_mix * 0.6) * blended + (osc2_mix * 0.6) * o2;
                            }
                            blended
                        }
                        SynthMode::Bass808 => {
                            let body = (p1 * 2.0 * PI).sin();
                            let click = (-voice.note_elapsed_s / 0.004).exp() * 0.35 * (p1 * 6.0 * PI).sin();
                            ((body + click) * 1.35).tanh()
                        }
                        SynthMode::Acid303 => {
                            let v1 = eval_osc(p1, dt1, osc1_w, wt_pos_base, &mut voice.rng_state);
                            let v2 = eval_osc(p2, dt2, osc2_w, wt_pos_base, &mut voice.rng_state);
                            (((1.0 - osc2_mix) * v1 + osc2_mix * v2) * 1.3).tanh()
                        }
                        SynthMode::Piano => {
                            let v1 = eval_osc(p1, dt1, osc1_w, wt_pos_base, &mut voice.rng_state);
                            let v2 = eval_osc(p2, dt2, osc2_w, wt_pos_base, &mut voice.rng_state);
                            let hammer = (-voice.note_elapsed_s / 0.012).exp()
                                * 0.25
                                * next_noise(&mut voice.rng_state);
                            (1.0 - osc2_mix) * v1 + osc2_mix * v2 + hammer
                        }
                        SynthMode::Subtractive => {
                            let v1 = eval_osc(p1, dt1, osc1_w, wt_pos_base, &mut voice.rng_state);
                            if osc2_mix > 0.005 {
                                let v2 = eval_osc(p2, dt2, osc2_w, wt_pos_base, &mut voice.rng_state);
                                (1.0 - osc2_mix) * v1 + osc2_mix * v2
                            } else {
                                v1
                            }
                        }
                    };

                    if sub_lvl > 0.005 {
                        let sub_dt = (freq1 * 0.5 * inv_sr).clamp(0.0, 0.49);
                        let sp = voice.sub_phase[u];
                        voice.sub_phase[u] = (sp + sub_dt).rem_euclid(1.0);
                        sig += sub_lvl * (sp * 2.0 * PI).sin();
                    }

                    if noise_lvl > 0.005 {
                        sig += noise_lvl * next_noise(&mut voice.rng_state);
                    }

                    sum_l += sig * u_pan_l[u];
                    sum_r += sig * u_pan_r[u];
                }

                sum_l *= u_norm;
                sum_r *= u_norm;

                // Filter cutoff modulation (automation + filter ADSR + LFO)
                let cut_base = if let Some(auto) = cutoff_automation {
                    let a_val = f64::from(*auto.get(i).unwrap_or(&0.5)).clamp(0.0, 1.0);
                    80.0 * 200.0_f64.powf(a_val)
                } else {
                    base_cutoff
                };
                let mut cutoff = cut_base + filter_env_amt * flt_e;
                if lfo_target == LfoTarget::Filter {
                    cutoff *= 1.0 + 0.65 * lfo;
                }
                cutoff = cutoff.clamp(35.0, sr * 0.45);
                voice.filter.set_params(cutoff, filter_res, sr, filter_mode);

                let flt_l = voice.filter.left.process_sample(sum_l);
                let flt_r = voice.filter.right.process_sample(sum_r);

                let amp_mod = if lfo_target == LfoTarget::Amp {
                    (1.0 - 0.5 * lfo_depth + 0.5 * lfo).clamp(0.1, 1.2)
                } else {
                    1.0
                };
                let env_gain = amp_e * amp_mod * voice_gain;

                let (mut out_l, mut out_r) = if lfo_target == LfoTarget::Pan {
                    let p_ang = (lfo.clamp(-1.0, 1.0) + 1.0) * 0.25 * PI;
                    (
                        flt_l * env_gain * p_ang.cos() * 1.35,
                        flt_r * env_gain * p_ang.sin() * 1.35,
                    )
                } else {
                    (flt_l * env_gain, flt_r * env_gain)
                };

                // Blend out stolen voice tail cleanly over 4 ms
                if voice.steal_fade > 0.0 {
                    out_l += voice.steal_l * voice.steal_fade;
                    out_r += voice.steal_r * voice.steal_fade;
                    voice.steal_fade = (voice.steal_fade - steal_step).max(0.0);
                }

                voice.last_l = out_l;
                voice.last_r = out_r;
                voice.note_elapsed_s += inv_sr;

                left[i] += out_l as f32;
                right[i] += out_r as f32;
            }
        }
    }

    /// Offline batch renderer for a list of `MidiNote`s at a given BPM, sample-accurately scheduling
    /// NoteOn and NoteOff events across the timeline.
    #[must_use]
    pub fn render_notes(
        &mut self,
        notes: &[MidiNote],
        bpm: f64,
        total_samples: usize,
        cutoff_automation: Option<&[f32]>,
    ) -> (Vec<f32>, Vec<f32>) {
        let mut left = vec![0.0_f32; total_samples];
        let mut right = vec![0.0_f32; total_samples];
        if notes.is_empty() || total_samples == 0 {
            return (left, right);
        }

        self.reset();
        let sec_per_beat = 60.0 / bpm.max(20.0);

        // (sample_index, is_note_on, pitch, velocity)
        // Sort NoteOff before NoteOn at the same timestamp so retriggered notes cleanly re-attack
        let mut events: Vec<(usize, bool, i32, i32)> = Vec::with_capacity(notes.len() * 2);
        for n in notes {
            let start_s = (n.start_beat * sec_per_beat).max(0.0);
            let dur_s = (n.duration_beat * sec_per_beat).max(0.03);
            let s_idx = (start_s * self.sample_rate).round() as usize;
            if s_idx >= total_samples {
                continue;
            }
            let e_idx = ((start_s + dur_s) * self.sample_rate)
                .round()
                .min(total_samples as f64) as usize;
            events.push((s_idx, true, n.pitch, n.velocity));
            if e_idx < total_samples {
                events.push((e_idx, false, n.pitch, 0));
            }
        }
        events.sort_by_key(|&(sample, is_on, _, _)| (sample, is_on));

        let mut cursor = 0_usize;
        let mut ev_idx = 0_usize;
        while cursor < total_samples {
            while ev_idx < events.len() && events[ev_idx].0 <= cursor {
                let (_, is_on, pitch, vel) = events[ev_idx];
                if is_on {
                    self.note_on(pitch, vel);
                } else {
                    self.note_off(pitch);
                }
                ev_idx += 1;
            }
            let next_ev = if ev_idx < events.len() {
                events[ev_idx].0.min(total_samples)
            } else {
                total_samples
            };
            let chunk_end = next_ev.min(cursor + 256).max(cursor + 1).min(total_samples);
            let cut_slice = cutoff_automation.and_then(|a| a.get(cursor..chunk_end));
            self.process_block_with_cutoff(
                &mut left[cursor..chunk_end],
                &mut right[cursor..chunk_end],
                cut_slice,
            );
            cursor = chunk_end;
        }

        (left, right)
    }
}
