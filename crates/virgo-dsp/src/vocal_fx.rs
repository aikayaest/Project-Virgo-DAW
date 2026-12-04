//! Pure-Rust Vocal Studio DSP:
//! - FFT-accelerated **YIN** fundamental pitch estimator (`detect_pitch_yin`)
//! - **TD-PSOLA** pitch & independent formant shifter (`psola_pitch_formant_shift`)
//! - Scale-quantized **Auto-Tune** (`apply_autotune`) with vibrato humanize & UI pitch curve
//! - `realfft` **STFT Wiener Spectral Denoiser** (`spectral_denoise`)
//! - All 38+ Virgo **Voice Changer presets** (`apply_voice_changer`)
//! - Full **Vocal FX Chain** (`apply_vocal_fx_chain`) & end-to-end `process_vocal_audio`.

use std::f64::consts::{PI, SQRT_2};

use realfft::RealFftPlanner;
use realfft::num_complex::Complex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use virgo_model::{AutoTuneConfig, PitchCurvePoint, VocalChainConfig, VoiceChangerConfig};

use crate::biquad::{Biquad, BiquadCoeffs, StereoBiquad};
use crate::fx::FxProcessor;
use crate::{db_to_linear, diatonic_shift_midi, hz_to_midi, midi_to_hz, snap_midi_to_scale};

/// Result of YIN fundamental frequency analysis.
#[derive(Debug, Clone)]
pub struct YinPitchResult {
    pub times_s: Vec<f64>,
    pub f0_hz: Vec<f64>,
    pub voiced: Vec<bool>,
}

/// Complete output of the non-destructive vocal studio pipeline.
#[derive(Debug, Clone)]
pub struct VocalProcessOutput {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub pitch_curve: Vec<PitchCurvePoint>,
    pub waveform_peaks: Vec<f64>,
    pub duration_s: f64,
}

/// Metadata for a built-in Virgo Voice Changer preset.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct VoiceChangerPresetMeta {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    pub pitch: f64,
    pub formant: f64,
    pub strength: f64,
    pub intensity: f64,
    pub desc: &'static str,
}

/// Full Virgo Voice Changer preset catalog (1:1 parity with `voice_changer_presets.py` + v2 presets).
pub const VOICE_CHANGER_PRESETS: &[VoiceChangerPresetMeta] = &[
    // --- Voice Filters ---
    VoiceChangerPresetMeta { id: "off", name: "Original", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 1.0, intensity: 0.0, desc: "Unprocessed dry audio" },
    VoiceChangerPresetMeta { id: "sweet", name: "Sweet", category: "voice_filters", pitch: 1.5, formant: 2.4, strength: 0.85, intensity: 0.55, desc: "Warm airy shimmer & gentle lift" },
    VoiceChangerPresetMeta { id: "bass_boost", name: "Bass Boost", category: "voice_filters", pitch: -0.5, formant: -1.5, strength: 0.9, intensity: 0.7, desc: "Rich chest resonance & sub punch" },
    VoiceChangerPresetMeta { id: "echo", name: "Echo", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.85, intensity: 0.55, desc: "Clean rhythmic stereo echo" },
    VoiceChangerPresetMeta { id: "infinite_echoes", name: "Infinite Echoes", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.9, intensity: 0.8, desc: "Long cascading psychedelic feedback" },
    VoiceChangerPresetMeta { id: "radiant_echo", name: "Radiant Echo", category: "voice_filters", pitch: 0.0, formant: 1.0, strength: 0.85, intensity: 0.65, desc: "Bright ping-pong shimmer delay" },
    VoiceChangerPresetMeta { id: "studio_mic", name: "Studio Mic", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.9, intensity: 0.6, desc: "Broadcast condenser clarity & warmth" },
    VoiceChangerPresetMeta { id: "crystal_clear", name: "Crystal Clear", category: "voice_filters", pitch: 0.0, formant: 0.6, strength: 0.9, intensity: 0.65, desc: "Crisp top-end air & tight dynamics" },
    VoiceChangerPresetMeta { id: "telephone", name: "Telephone", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.95, intensity: 0.7, desc: "Narrow 350Hz-3.2kHz landline filter" },
    VoiceChangerPresetMeta { id: "radio", name: "Military Radio", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.95, intensity: 0.75, desc: "Bandlimited comms + grit & squelch" },
    VoiceChangerPresetMeta { id: "pa_announcer", name: "PA Announcer", category: "voice_filters", pitch: 0.0, formant: -0.5, strength: 0.9, intensity: 0.7, desc: "Stadium loudspeaker horn + slapback" },
    VoiceChangerPresetMeta { id: "1950s_announcer", name: "1950s Radio", category: "voice_filters", pitch: 0.0, formant: -0.8, strength: 0.95, intensity: 0.65, desc: "Vintage tube broadcast tone" },
    VoiceChangerPresetMeta { id: "lofi", name: "Lo-Fi", category: "voice_filters", pitch: 0.0, formant: -0.5, strength: 0.9, intensity: 0.65, desc: "Warm tape roll-off & subtle bitcrush" },
    VoiceChangerPresetMeta { id: "distorted_mic", name: "Distorted Mic", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.9, intensity: 0.8, desc: "Overdriven clipped mic crunch" },
    VoiceChangerPresetMeta { id: "broken_mic", name: "Broken Mic", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.95, intensity: 0.8, desc: "Crushed lo-bit static & dropouts" },
    VoiceChangerPresetMeta { id: "cave", name: "Cave", category: "voice_filters", pitch: -0.5, formant: -0.5, strength: 0.9, intensity: 0.75, desc: "Deep cavernous stone reflections" },
    VoiceChangerPresetMeta { id: "church", name: "Church", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.9, intensity: 0.7, desc: "Tall cathedral hall sustain" },
    VoiceChangerPresetMeta { id: "room", name: "Room", category: "voice_filters", pitch: 0.0, formant: 0.0, strength: 0.8, intensity: 0.5, desc: "Intimate natural studio ambience" },
    VoiceChangerPresetMeta { id: "underwater", name: "Underwater", category: "voice_filters", pitch: -1.0, formant: -2.0, strength: 0.95, intensity: 0.75, desc: "Submerged 650Hz lowpass + liquid sway" },
    VoiceChangerPresetMeta { id: "whisper", name: "Wispy Whisper", category: "voice_filters", pitch: 0.0, formant: 1.2, strength: 0.85, intensity: 0.7, desc: "Ethereal airy breath texture" },
    // --- Voice Characters ---
    VoiceChangerPresetMeta { id: "deep", name: "Deep", category: "voice_characters", pitch: -4.0, formant: -4.2, strength: 0.95, intensity: 0.65, desc: "Low resonant baritone" },
    VoiceChangerPresetMeta { id: "booming", name: "Booming Giant", category: "voice_characters", pitch: -7.0, formant: -6.0, strength: 0.95, intensity: 0.75, desc: "Colossal sub-heavy voice + hall" },
    VoiceChangerPresetMeta { id: "helium", name: "Helium", category: "voice_characters", pitch: 6.5, formant: 6.0, strength: 0.95, intensity: 0.7, desc: "High bright chipmunk lift" },
    VoiceChangerPresetMeta { id: "bright", name: "Teenager / Bright", category: "voice_characters", pitch: 3.0, formant: 3.8, strength: 0.9, intensity: 0.55, desc: "Youthful lighter timbre" },
    VoiceChangerPresetMeta { id: "anime", name: "Anime / Nightcore", category: "voice_characters", pitch: 3.0, formant: 2.4, strength: 0.9, intensity: 0.7, desc: "Bright anime / Nightcore vocal lift" },
    VoiceChangerPresetMeta { id: "octave_down", name: "Octave Down", category: "voice_characters", pitch: -12.0, formant: -3.5, strength: 0.95, intensity: 0.7, desc: "Full octave pitch drop" },
    VoiceChangerPresetMeta { id: "octave_up", name: "Octave Up", category: "voice_characters", pitch: 12.0, formant: 3.5, strength: 0.95, intensity: 0.7, desc: "Full octave pitch lift" },
    VoiceChangerPresetMeta { id: "robotic", name: "Flat Bot", category: "voice_characters", pitch: 0.0, formant: -1.0, strength: 0.9, intensity: 0.75, desc: "Metallic comb-filter android" },
    VoiceChangerPresetMeta { id: "cute_droid", name: "Cute Droid", category: "voice_characters", pitch: 4.5, formant: 4.5, strength: 0.9, intensity: 0.7, desc: "Playful high-pitched synth droid" },
    VoiceChangerPresetMeta { id: "alien_radio", name: "Alien Radio", category: "voice_characters", pitch: -2.0, formant: 5.0, strength: 0.95, intensity: 0.8, desc: "Ring-modulated extraterrestrial comms" },
    VoiceChangerPresetMeta { id: "dark_dragon", name: "Dark Dragon", category: "voice_characters", pitch: -8.0, formant: -7.5, strength: 0.95, intensity: 0.85, desc: "Growling demonic sub-bass + cavern" },
    VoiceChangerPresetMeta { id: "phantom", name: "Phantom", category: "voice_characters", pitch: -2.0, formant: -3.0, strength: 0.9, intensity: 0.8, desc: "Ghostly wide chorus + haunting hall" },
    VoiceChangerPresetMeta { id: "glitchy", name: "Glitchy", category: "voice_characters", pitch: 0.0, formant: 1.0, strength: 0.9, intensity: 0.8, desc: "Rhythmic micro-stutter & bit-crush" },
    VoiceChangerPresetMeta { id: "skipping", name: "Skipping", category: "voice_characters", pitch: 0.0, formant: 0.0, strength: 0.9, intensity: 0.75, desc: "Choppy gated tremolo pulse" },
    // --- Speech to Song / Musical ---
    VoiceChangerPresetMeta { id: "cyber_singer", name: "Cyber Singer", category: "speech_to_song", pitch: 0.0, formant: 1.5, strength: 0.9, intensity: 0.75, desc: "Futuristic shiny vocoder + stereo glow" },
    VoiceChangerPresetMeta { id: "vocoder", name: "Magic Chords", category: "speech_to_song", pitch: 0.0, formant: 0.0, strength: 0.92, intensity: 0.85, desc: "14-band rich chordal vocoder" },
    VoiceChangerPresetMeta { id: "harmony_bot", name: "Harmony Bot", category: "speech_to_song", pitch: 0.0, formant: 0.5, strength: 0.88, intensity: 0.7, desc: "Stacked 3rd + 5th synthetic harmony" },
    VoiceChangerPresetMeta { id: "ethereal_choir", name: "Ethereal Choir", category: "speech_to_song", pitch: 0.0, formant: 2.0, strength: 0.9, intensity: 0.8, desc: "Lush angelic choir spread + hall" },
    VoiceChangerPresetMeta { id: "cyber_pulse", name: "Cyber Pulse", category: "speech_to_song", pitch: 0.0, formant: 0.0, strength: 0.9, intensity: 0.8, desc: "Tempo-pulsed synth trance gate" },
];

fn canonical_voice_changer_mode(mode: &str) -> &str {
    match mode.trim().to_ascii_lowercase().as_str() {
        "off" | "original" | "" => "off",
        "nightcore" | "anime" => "anime",
        "deep_cinematic" => "deep",
        "demon" | "monster" => "dark_dragon",
        "radio_lofi" => "telephone",
        "megaphone" => "pa_announcer",
        "robot" => "robotic",
        "synth_vocoder" => "cyber_singer",
        "choir" | "ethereal" => "ethereal_choir",
        "lo-fi" => "lofi",
        other => {
            for p in VOICE_CHANGER_PRESETS {
                if p.id == other {
                    return p.id;
                }
            }
            "off"
        }
    }
}

fn find_preset(mode: &str) -> &'static VoiceChangerPresetMeta {
    let canon = canonical_voice_changer_mode(mode);
    for p in VOICE_CHANGER_PRESETS {
        if p.id == canon {
            return p;
        }
    }
    &VOICE_CHANGER_PRESETS[0]
}

// ===========================================================================
// Small math / filter helpers
// ===========================================================================

fn median_filter_1d(data: &[f64], kernel: usize) -> Vec<f64> {
    let n = data.len();
    if n < 3 || kernel < 3 {
        return data.to_vec();
    }
    let k = (kernel | 1).min(n | 1);
    let half = k / 2;
    let mut out = Vec::with_capacity(n);
    let mut scratch = Vec::with_capacity(k);
    for i in 0..n {
        scratch.clear();
        let lo = i.saturating_sub(half);
        let hi = (i + half + 1).min(n);
        for &v in &data[lo..hi] {
            scratch.push(v);
        }
        scratch.sort_by(f64::total_cmp);
        out.push(scratch[scratch.len() / 2]);
    }
    out
}

fn linear_interp(x: f64, xs: &[f64], ys: &[f64]) -> f64 {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return 0.0;
    }
    if n == 1 || x <= xs[0] {
        return ys[0];
    }
    if x >= xs[n - 1] {
        return ys[n - 1];
    }
    let idx = xs.partition_point(|&v| v < x);
    if idx == 0 {
        return ys[0];
    }
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let denom = (x1 - x0).max(1e-12);
    let t = ((x - x0) / denom).clamp(0.0, 1.0);
    ys[idx - 1] * (1.0 - t) + ys[idx] * t
}

fn apply_mono_biquad(buf: &mut [f32], coeffs: BiquadCoeffs) {
    let mut f = Biquad::new(coeffs);
    f.process_block(buf);
}

fn apply_mono_bandpass(buf: &mut [f32], lo_hz: f64, hi_hz: f64, sr: f64, stages: usize) {
    let (hp, lp) = BiquadCoeffs::bandpass_pair(lo_hz, hi_hz, sr);
    for _ in 0..stages.max(1) {
        apply_mono_biquad(buf, hp);
        apply_mono_biquad(buf, lp);
    }
}

fn apply_stereo_biquad(left: &mut [f32], right: &mut [f32], coeffs: BiquadCoeffs) {
    let mut f = StereoBiquad::new(coeffs);
    f.process_block(left, right);
}

fn json_map(v: Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

fn run_fx_once(
    left: &mut [f32],
    right: &mut [f32],
    fx_type: &str,
    params: Value,
    bpm: f64,
    sample_rate: u32,
) {
    if let Some(mut proc) = FxProcessor::new("vocal_fx", fx_type, bpm, sample_rate) {
        proc.update_params(&json_map(params), bpm);
        proc.process_block(left, right, None);
    }
}

// Deterministic xorshift64 normal-ish noise (sum of 3 uniforms -> approx Gaussian std ~ 1)
fn deterministic_noise(len: usize, seed: u64) -> Vec<f32> {
    let mut state = seed.max(1);
    let mut next_u = || -> f64 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let u = ((state >> 11) as f64) / ((1_u64 << 53) as f64);
        u * 2.0 - 1.0
    };
    let mut out = Vec::with_capacity(len);
    for _ in 0..len {
        let g = (next_u() + next_u() + next_u()) * 0.577_35;
        out.push(g as f32);
    }
    out
}

// ===========================================================================
// 1. FFT-Accelerated YIN Fundamental Pitch Estimator
// ===========================================================================

/// Detect fundamental frequency contour using FFT-accelerated YIN with parabolic interpolation
/// and 3-frame median outlier rejection.
#[must_use]
pub fn detect_pitch_yin(mono: &[f32], sample_rate: u32) -> YinPitchResult {
    detect_pitch_yin_with_params(mono, sample_rate, 2048, 256, 75.0, 950.0, 0.16)
}

/// Configurable YIN fundamental pitch estimator.
#[must_use]
pub fn detect_pitch_yin_with_params(
    mono: &[f32],
    sample_rate: u32,
    frame_size: usize,
    hop_size: usize,
    fmin: f64,
    fmax: f64,
    threshold: f64,
) -> YinPitchResult {
    let sr = f64::from(sample_rate.max(8000));
    let fsize = frame_size.max(256) & !1;
    let hop = hop_size.max(32);

    let mut x: Vec<f64> = mono.iter().map(|&s| f64::from(s)).collect();
    if x.len() < fsize {
        x.resize(fsize, 0.0);
    }
    let n = x.len();

    let w_half = fsize / 2;
    let tau_min = ((sr / fmax.max(50.0)) as usize).max(2);
    let tau_max = ((sr / fmin.max(20.0)) as usize)
        .min(w_half.saturating_sub(2))
        .max(tau_min + 1);
    let n_frames = 1 + (n - fsize) / hop;

    let mut times_s = vec![0.0_f64; n_frames];
    let mut f0_hz = vec![0.0_f64; n_frames];
    let mut voiced = vec![false; n_frames];

    let max_abs = x.iter().fold(0.0_f64, |acc, &v| acc.max(v.abs()));
    let rms_floor = (0.008 * (max_abs + 1e-8)).max(1e-4);

    let fft_len = (fsize * 2).next_power_of_two();
    let mut planner = RealFftPlanner::<f64>::new();
    let r2c = planner.plan_fft_forward(fft_len);
    let c2r = planner.plan_fft_inverse(fft_len);

    let mut buf_full = vec![0.0_f64; fft_len];
    let mut buf_win = vec![0.0_f64; fft_len];
    let mut spec_full = r2c.make_output_vec();
    let mut spec_win = r2c.make_output_vec();
    let mut spec_prod = r2c.make_output_vec();
    let mut acf_buf = c2r.make_output_vec();
    let mut scratch_fwd = r2c.make_scratch_vec();
    let mut scratch_inv = c2r.make_scratch_vec();

    let mut csq = vec![0.0_f64; fsize + 1];
    let mut d = vec![0.0_f64; tau_max + 1];
    let mut cmnd = vec![1.0_f64; tau_max + 1];
    let inv_fft_len = 1.0 / (fft_len as f64);

    for fi in 0..n_frames {
        let s = fi * hop;
        let frame = &x[s..s + fsize];
        times_s[fi] = (s as f64 + (fsize as f64) * 0.5) / sr;

        let mut energy = 0.0_f64;
        csq[0] = 0.0;
        for (j, &v) in frame.iter().enumerate() {
            let sq = v * v;
            energy += sq;
            csq[j + 1] = energy;
        }
        let rms = (energy / (fsize as f64)).sqrt();
        if rms < rms_floor {
            continue;
        }

        // FFT-accelerated autocorrelation: acf[tau] = sum_{j=0}^{W-1} frame[j] * frame[j + tau]
        buf_full[..fsize].copy_from_slice(frame);
        buf_full[fsize..].fill(0.0);
        buf_win[..w_half].copy_from_slice(&frame[..w_half]);
        buf_win[w_half..].fill(0.0);

        if r2c
            .process_with_scratch(&mut buf_full, &mut spec_full, &mut scratch_fwd)
            .is_err()
        {
            continue;
        }
        if r2c
            .process_with_scratch(&mut buf_win, &mut spec_win, &mut scratch_fwd)
            .is_err()
        {
            continue;
        }
        for k in 0..spec_prod.len() {
            spec_prod[k] = spec_full[k] * spec_win[k].conj();
        }
        spec_prod[0].im = 0.0;
        if let Some(last) = spec_prod.last_mut() {
            last.im = 0.0;
        }
        if c2r
            .process_with_scratch(&mut spec_prod, &mut acf_buf, &mut scratch_inv)
            .is_err()
        {
            continue;
        }

        let e0 = csq[w_half];
        cmnd[0] = 1.0;
        let mut running = 0.0_f64;
        for tau in 0..=tau_max {
            let et = csq[w_half + tau] - csq[tau];
            let acf = acf_buf[tau] * inv_fft_len;
            d[tau] = (e0 + et - 2.0 * acf).max(0.0);
            if tau >= 1 {
                running += d[tau];
                cmnd[tau] = if running > 1e-12 {
                    d[tau] * (tau as f64) / running
                } else {
                    1.0
                };
            }
        }

        // First local dip below threshold in [tau_min, tau_max]
        let mut chosen_tau: Option<usize> = None;
        for tau in tau_min..=tau_max {
            if cmnd[tau] < threshold {
                let mut t = tau;
                while t < tau_max && cmnd[t + 1] < cmnd[t] {
                    t += 1;
                }
                chosen_tau = Some(t);
                break;
            }
        }
        if chosen_tau.is_none() {
            let mut min_tau = tau_min;
            let mut min_val = cmnd[tau_min];
            for (t, &val) in cmnd.iter().enumerate().take(tau_max + 1).skip(tau_min + 1) {
                if val < min_val {
                    min_val = val;
                    min_tau = t;
                }
            }
            if min_val < 0.35 {
                chosen_tau = Some(min_tau);
            }
        }

        let Some(tau) = chosen_tau else {
            continue;
        };

        // Parabolic interpolation around tau
        let tau_exact = if tau >= 1 && tau < tau_max {
            let y0 = cmnd[tau - 1];
            let y1 = cmnd[tau];
            let y2 = cmnd[tau + 1];
            let denom = 2.0 * (2.0 * y1 - y0 - y2);
            let delta = if denom.abs() > 1e-12 {
                ((y2 - y0) / denom).clamp(-0.5, 0.5)
            } else {
                0.0
            };
            (tau as f64) + delta
        } else {
            tau as f64
        };

        let freq = sr / tau_exact.max(1.0);
        if freq >= fmin && freq <= fmax {
            f0_hz[fi] = freq;
            voiced[fi] = true;
        }
    }

    // 3-frame median smooth over voiced frames to suppress octave glitches
    let voiced_indices: Vec<usize> = voiced
        .iter()
        .enumerate()
        .filter_map(|(i, &v)| if v { Some(i) } else { None })
        .collect();
    if voiced_indices.len() >= 5 {
        let voiced_vals: Vec<f64> = voiced_indices.iter().map(|&i| f0_hz[i]).collect();
        let smoothed = median_filter_1d(&voiced_vals, 3);
        for (&idx, val) in voiced_indices.iter().zip(smoothed) {
            f0_hz[idx] = val;
        }
    }

    YinPitchResult {
        times_s,
        f0_hz,
        voiced,
    }
}

// ===========================================================================
// 2. TD-PSOLA Pitch & Independent Formant Shifter
// ===========================================================================

fn find_pitch_marks(
    mono: &[f32],
    f0_per_sample: &[f64],
    voiced_per_sample: &[bool],
    sr: f64,
) -> Vec<(usize, f64, bool)> {
    let n = mono.len();
    let mut marks = Vec::new();
    let mut pos: usize = 0;
    let default_period = ((0.008 * sr) as usize).max(40);

    while pos < n {
        if voiced_per_sample[pos] && f0_per_sample[pos] > 50.0 {
            let period = sr / f0_per_sample[pos];
            let p_int = (period.round() as usize).max(20);
            let lo = pos.saturating_sub(p_int / 5);
            let hi = (pos + p_int / 5 + 1).min(n);
            let mut epoch = pos;
            let mut best_val = f32::NEG_INFINITY;
            for (idx, &v) in mono.iter().enumerate().take(hi).skip(lo) {
                if v > best_val {
                    best_val = v;
                    epoch = idx;
                }
            }
            marks.push((epoch, period, true));
            let min_next = pos + (p_int / 2).max(16);
            pos = min_next.max(epoch + p_int);
        } else {
            marks.push((pos, default_period as f64, false));
            pos += default_period;
        }
    }
    marks
}

/// Time-Domain PSOLA pitch shifter with independent formant shifting (`formant_shift_st`).
#[must_use]
pub fn psola_pitch_formant_shift(
    mono: &[f32],
    f0_src_frames: &[f64],
    f0_tgt_frames: &[f64],
    voiced_frames: &[bool],
    times_frames: &[f64],
    sample_rate: u32,
    formant_shift_st: f64,
) -> Vec<f32> {
    let n = mono.len();
    if n < 64 || times_frames.is_empty() {
        return mono.to_vec();
    }
    let sr = f64::from(sample_rate.max(8000));
    let voiced_f64: Vec<f64> = voiced_frames
        .iter()
        .map(|&v| if v { 1.0 } else { 0.0 })
        .collect();

    let mut f0_src = vec![0.0_f64; n];
    let mut f0_tgt = vec![0.0_f64; n];
    let mut v_interp = vec![false; n];
    for i in 0..n {
        let t = (i as f64) / sr;
        f0_src[i] = linear_interp(t, times_frames, f0_src_frames);
        f0_tgt[i] = linear_interp(t, times_frames, f0_tgt_frames);
        v_interp[i] = linear_interp(t, times_frames, &voiced_f64) > 0.5;
    }

    let marks = find_pitch_marks(mono, &f0_src, &v_interp, sr);
    if marks.len() < 3 {
        return mono.to_vec();
    }
    let mark_pos: Vec<f64> = marks.iter().map(|m| m.0 as f64).collect();
    let formant_alpha = 2.0_f64.powf(formant_shift_st.clamp(-18.0, 18.0) / 12.0);

    let mut out = vec![0.0_f64; n];
    let mut norm = vec![0.0_f64; n];

    let mut synth_pos = 0.0_f64;
    while synth_pos < (n - 1) as f64 {
        let si = (synth_pos.round() as usize).min(n - 1);
        let mut idx = mark_pos.partition_point(|&m| m < synth_pos);
        if idx >= marks.len() {
            idx = marks.len() - 1;
        } else if idx > 0
            && (mark_pos[idx - 1] - synth_pos).abs() < (mark_pos[idx] - synth_pos).abs()
        {
            idx -= 1;
        }

        let (a_pos, a_period, is_voiced) = marks[idx];
        if is_voiced && v_interp[si] && f0_tgt[si] > 50.0 {
            let t_period = sr / f0_tgt[si];
            let half_w = (a_period.round() as isize).max(16);
            let grain_half_out = (((half_w as f64) / formant_alpha).round() as isize).max(12);
            let grain_len = (grain_half_out * 2 + 1) as usize;
            let win_denom = (grain_len.saturating_sub(1)).max(1) as f64;

            for g in 0..grain_len {
                let rel = (g as isize) - grain_half_out;
                let dst = (si as isize) + rel;
                if dst < 0 || dst >= n as isize {
                    continue;
                }
                let src_coord = (a_pos as f64) + (rel as f64) * formant_alpha;
                if src_coord < 0.0 || src_coord >= (n - 1) as f64 {
                    continue;
                }
                let i0 = src_coord.floor() as usize;
                let frac = src_coord - (i0 as f64);
                let sample =
                    f64::from(mono[i0]) * (1.0 - frac) + f64::from(mono[i0 + 1]) * frac;
                let w = 0.5 * (1.0 - (2.0 * PI * (g as f64) / win_denom).cos());
                out[dst as usize] += sample * w;
                norm[dst as usize] += w;
            }
            synth_pos += t_period.max(16.0);
        } else {
            let hop_u = (a_period.round() as isize).max(32);
            let half_w = hop_u;
            let grain_len = (half_w * 2 + 1) as usize;
            let win_denom = (grain_len.saturating_sub(1)).max(1) as f64;
            for g in 0..grain_len {
                let rel = (g as isize) - half_w;
                let dst = (si as isize) + rel;
                if dst < 0 || dst >= n as isize {
                    continue;
                }
                let w = 0.5 * (1.0 - (2.0 * PI * (g as f64) / win_denom).cos());
                out[dst as usize] += f64::from(mono[dst as usize]) * w;
                norm[dst as usize] += w;
            }
            synth_pos += hop_u as f64;
        }
    }

    let mut res = vec![0.0_f32; n];
    for i in 0..n {
        if norm[i] > 1e-4 {
            res[i] = (out[i] / norm[i]).clamp(-1.5, 1.5) as f32;
        } else {
            res[i] = mono[i];
        }
    }
    res
}

// ===========================================================================
// 3. Scale-Quantized Auto-Tune
// ===========================================================================

/// Apply scale-quantized TD-PSOLA Auto-Tune to stereo vocal audio.
/// Returns `(out_left, out_right, pitch_curve)`.
#[must_use]
pub fn apply_autotune(
    left: &[f32],
    right: &[f32],
    cfg: &AutoTuneConfig,
    project_key: &str,
    project_scale: &str,
    sample_rate: u32,
) -> (Vec<f32>, Vec<f32>, Vec<PitchCurvePoint>) {
    let n = left.len().min(right.len());
    if n == 0 {
        return (Vec::new(), Vec::new(), Vec::new());
    }
    let mut mono = vec![0.0_f32; n];
    for i in 0..n {
        mono[i] = 0.5 * (left[i] + right[i]);
    }

    let yin = detect_pitch_yin(&mono, sample_rate);
    let nf = yin.f0_hz.len();
    let key = cfg.key.as_deref().unwrap_or(project_key);
    let scale = cfg.scale.as_deref().unwrap_or(project_scale);
    let custom = if cfg.mode == "manual_snap" && !cfg.custom_notes.is_empty() {
        Some(cfg.custom_notes.as_slice())
    } else {
        None
    };

    let mut eff_speed_ms = cfg.retune_speed_ms;
    let mut eff_humanize = cfg.humanize.clamp(0.0, 1.0);
    match cfg.mode.as_str() {
        "hard_tune" => {
            eff_speed_ms = eff_speed_ms.min(8.0);
            eff_humanize = eff_humanize.min(0.08);
        }
        "folk_gentle" => {
            eff_speed_ms = eff_speed_ms.max(65.0);
            eff_humanize = eff_humanize.max(0.55);
        }
        _ => {}
    }

    let mut raw_midi = vec![0.0_f64; nf];
    for (i, slot) in raw_midi.iter_mut().enumerate() {
        if yin.voiced[i] && yin.f0_hz[i] > 0.0 {
            *slot = hz_to_midi(yin.f0_hz[i]);
        }
    }

    // Preserve natural vibrato deviation from local ~180 ms moving median
    let dt_ms = if nf > 1 {
        (yin.times_s[1] - yin.times_s[0]) * 1000.0
    } else {
        6.0
    };
    let vib_win = (((180.0 / dt_ms.max(1.0)).round() as usize) | 1).max(5);
    let mut vib_offset = vec![0.0_f64; nf];
    let v_indices: Vec<usize> = yin
        .voiced
        .iter()
        .enumerate()
        .filter_map(|(i, &v)| if v { Some(i) } else { None })
        .collect();
    if v_indices.len() >= vib_win {
        let v_midi: Vec<f64> = v_indices.iter().map(|&i| raw_midi[i]).collect();
        let smooth_m = median_filter_1d(&v_midi, vib_win.min(v_indices.len() | 1));
        for (&idx, sm) in v_indices.iter().zip(smooth_m) {
            vib_offset[idx] = (raw_midi[idx] - sm).clamp(-0.45, 0.45);
        }
    }

    let mut snapped_midi = vec![0.0_f64; nf];
    for i in 0..nf {
        if yin.voiced[i] && raw_midi[i] > 0.0 {
            let tgt = snap_midi_to_scale(raw_midi[i], key, scale, custom);
            snapped_midi[i] = tgt + vib_offset[i] * eff_humanize;
        }
    }

    let mut corrected_midi = raw_midi.clone();
    if eff_speed_ms <= 2.0 {
        for i in 0..nf {
            corrected_midi[i] = if yin.voiced[i] { snapped_midi[i] } else { 0.0 };
        }
    } else {
        let alpha = (-dt_ms / eff_speed_ms.max(1.0)).exp();
        let mut cur_shift = 0.0_f64;
        for i in 0..nf {
            if yin.voiced[i] && raw_midi[i] > 0.0 {
                let desired = snapped_midi[i] - raw_midi[i];
                cur_shift = alpha * cur_shift + (1.0 - alpha) * desired;
                corrected_midi[i] = raw_midi[i] + cur_shift;
            } else {
                cur_shift = 0.0;
                corrected_midi[i] = 0.0;
            }
        }
    }

    let mut f0_tgt = yin.f0_hz.clone();
    for i in 0..nf {
        if yin.voiced[i] && corrected_midi[i] > 10.0 {
            f0_tgt[i] = midi_to_hz(corrected_midi[i]);
        }
    }

    // Build compact UI pitch curve (~240 points)
    let step = (nf / 240).max(1);
    let mut curve = Vec::with_capacity((nf / step) + 1);
    let mut idx = 0;
    while idx < nf {
        let t_round = (yin.times_s[idx] * 1000.0).round() / 1000.0;
        if yin.voiced[idx] && raw_midi[idx] > 10.0 {
            curve.push(PitchCurvePoint {
                time_s: t_round,
                raw_midi: Some((raw_midi[idx] * 1000.0).round() / 1000.0),
                corrected_midi: Some((corrected_midi[idx] * 1000.0).round() / 1000.0),
            });
        } else {
            curve.push(PitchCurvePoint {
                time_s: t_round,
                raw_midi: None,
                corrected_midi: None,
            });
        }
        idx += step;
    }

    if !cfg.enabled || cfg.mix <= 0.005 {
        return (left[..n].to_vec(), right[..n].to_vec(), curve);
    }

    let tuned = psola_pitch_formant_shift(
        &mono,
        &yin.f0_hz,
        &f0_tgt,
        &yin.voiced,
        &yin.times_s,
        sample_rate,
        cfg.formant_shift_st,
    );
    let mix = cfg.mix.clamp(0.0, 1.0) as f32;
    let mut out = vec![0.0_f32; n];
    for i in 0..n {
        out[i] = mono[i] * (1.0 - mix) + tuned[i] * mix;
    }
    (out.clone(), out, curve)
}

// ===========================================================================
// 4. STFT Wiener Spectral Denoiser (`realfft`)
// ===========================================================================

fn apply_noise_gate_stereo(left: &mut [f32], right: &mut [f32], thresh_db: f64, sample_rate: u32) {
    let n = left.len().min(right.len());
    if n == 0 {
        return;
    }
    let sr = f64::from(sample_rate.max(8000));
    let thresh = db_to_linear(thresh_db);
    let att_c = (-1.0 / (0.005 * sr)).exp();
    let rel_c = (-1.0 / (0.110 * sr)).exp();
    let env_c = (-1.0 / (0.006 * sr)).exp();
    let mut rms_sq = 0.0_f64;
    let mut gain = 1.0_f64;

    for i in 0..n {
        let l = f64::from(left[i]);
        let r = f64::from(right[i]);
        let power = 0.5 * (l * l + r * r);
        rms_sq = env_c * rms_sq + (1.0 - env_c) * power;
        let tgt = if rms_sq.sqrt() >= thresh { 1.0 } else { 0.06 };
        let c = if tgt > gain { att_c } else { rel_c };
        gain = c * gain + (1.0 - c) * tgt;
        let g = gain as f32;
        left[i] *= g;
        right[i] *= g;
    }
}

fn stft_wiener_denoise_mono(input: &[f32], amount: f64) -> Vec<f32> {
    let n = input.len();
    let nperseg = 1024_usize;
    let hop = 256_usize;
    if n < nperseg {
        return input.to_vec();
    }

    let alpha = 1.2 + amount * 2.8;
    let floor = (0.28 * (1.0 - amount * 0.92)).max(0.02);

    // Periodic Hann window
    let mut win = vec![0.0_f32; nperseg];
    for (i, w) in win.iter_mut().enumerate() {
        *w = (0.5 * (1.0 - (2.0 * PI * (i as f64) / (nperseg as f64)).cos())) as f32;
    }

    let pad_start = nperseg / 2;
    let mut padded = vec![0.0_f32; pad_start + n + nperseg];
    padded[pad_start..pad_start + n].copy_from_slice(input);
    let n_frames = (padded.len() - nperseg) / hop + 1;
    let n_bins = nperseg / 2 + 1;

    let mut planner = RealFftPlanner::<f32>::new();
    let r2c = planner.plan_fft_forward(nperseg);
    let c2r = planner.plan_fft_inverse(nperseg);
    let mut scratch_f = r2c.make_scratch_vec();
    let mut scratch_i = c2r.make_scratch_vec();

    let mut frames_spec: Vec<Vec<Complex<f32>>> = Vec::with_capacity(n_frames);
    let mut frame_energies = vec![0.0_f64; n_frames];
    let mut time_buf = vec![0.0_f32; nperseg];

    for (fi, energy_slot) in frame_energies.iter_mut().enumerate() {
        let start = fi * hop;
        for j in 0..nperseg {
            time_buf[j] = padded[start + j] * win[j];
        }
        let mut spec = r2c.make_output_vec();
        if r2c
            .process_with_scratch(&mut time_buf, &mut spec, &mut scratch_f)
            .is_err()
        {
            spec.fill(Complex::new(0.0, 0.0));
        }
        let e: f64 = spec
            .iter()
            .map(|c| f64::from(c.re) * f64::from(c.re) + f64::from(c.im) * f64::from(c.im))
            .sum::<f64>()
            / (n_bins as f64);
        *energy_slot = e;
        frames_spec.push(spec);
    }

    // Estimate noise PSD per bin from median of quietest 25% of frames
    let mut order: Vec<usize> = (0..n_frames).collect();
    order.sort_by(|&a, &b| frame_energies[a].total_cmp(&frame_energies[b]));
    let q_cnt = ((n_frames as f64 * 0.25) as usize).clamp(2, n_frames);
    let quiet = &order[..q_cnt];

    let mut noise_psd = vec![1e-12_f64; n_bins];
    let mut bin_vals = Vec::with_capacity(q_cnt);
    for (b, n_psd) in noise_psd.iter_mut().enumerate().take(n_bins) {
        bin_vals.clear();
        for &fi in quiet {
            let c = frames_spec[fi][b];
            bin_vals.push(f64::from(c.re) * f64::from(c.re) + f64::from(c.im) * f64::from(c.im));
        }
        bin_vals.sort_by(f64::total_cmp);
        *n_psd = bin_vals[bin_vals.len() / 2] + 1e-12;
    }

    // Compute per-(frame, bin) Wiener gain & apply 3-frame temporal median smoothing
    let mut gains = vec![vec![1.0_f64; n_bins]; n_frames];
    for fi in 0..n_frames {
        for b in 0..n_bins {
            let c = frames_spec[fi][b];
            let pwr = f64::from(c.re) * f64::from(c.re) + f64::from(c.im) * f64::from(c.im);
            let g = (1.0 - alpha * (noise_psd[b] / (pwr + 1e-12))).max(floor);
            gains[fi][b] = g.clamp(floor, 1.0);
        }
    }
    let mut smoothed_gains = gains.clone();
    if n_frames >= 3 {
        for fi in 1..(n_frames - 1) {
            for b in 0..n_bins {
                let mut triple = [gains[fi - 1][b], gains[fi][b], gains[fi + 1][b]];
                triple.sort_by(f64::total_cmp);
                smoothed_gains[fi][b] = triple[1];
            }
        }
    }

    // ISTFT overlap-add reconstruction
    let mut out_pad = vec![0.0_f64; padded.len()];
    let mut norm_pad = vec![0.0_f64; padded.len()];
    let mut spec_work = r2c.make_output_vec();
    let mut inv_buf = c2r.make_output_vec();
    let inv_scale = 1.0 / (nperseg as f64);

    for fi in 0..n_frames {
        for b in 0..n_bins {
            let g = smoothed_gains[fi][b] as f32;
            spec_work[b] = frames_spec[fi][b] * g;
        }
        spec_work[0].im = 0.0;
        spec_work[n_bins - 1].im = 0.0;
        if c2r
            .process_with_scratch(&mut spec_work, &mut inv_buf, &mut scratch_i)
            .is_err()
        {
            continue;
        }
        let start = fi * hop;
        for j in 0..nperseg {
            let w = f64::from(win[j]);
            out_pad[start + j] += f64::from(inv_buf[j]) * inv_scale * w;
            norm_pad[start + j] += w * w;
        }
    }

    let mut out = vec![0.0_f32; n];
    for i in 0..n {
        let nw = norm_pad[pad_start + i];
        out[i] = if nw > 1e-6 {
            (out_pad[pad_start + i] / nw) as f32
        } else {
            input[i]
        };
    }
    out
}

/// Studio STFT Wiener spectral denoiser + 85 Hz rumble HPF + breathing-gap gate.
#[must_use]
pub fn spectral_denoise(
    left: &[f32],
    right: &[f32],
    amount: f64,
    sample_rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    let n = left.len().min(right.len());
    let amt = amount.clamp(0.0, 1.0);
    if amt <= 0.01 || n < 512 {
        return (left[..n].to_vec(), right[..n].to_vec());
    }
    let sr = f64::from(sample_rate.max(8000));
    let mut l = left[..n].to_vec();
    let mut r = right[..n].to_vec();
    apply_stereo_biquad(&mut l, &mut r, BiquadCoeffs::highpass(85.0, sr, 1.0 / SQRT_2));

    let mut cl = stft_wiener_denoise_mono(&l, amt);
    let mut cr = stft_wiener_denoise_mono(&r, amt);
    apply_noise_gate_stereo(&mut cl, &mut cr, -52.0 + amt * 14.0, sample_rate);
    (cl, cr)
}

// ===========================================================================
// 5. All Virgo Voice Changer Presets
// ===========================================================================

fn bitcrush_mono(input: &[f32], bits: f64, downsample: usize) -> Vec<f32> {
    let step = (2.0 / 2.0_f64.powf(bits).max(2.0)) as f32;
    let ds = downsample.max(1);
    let mut out = vec![0.0_f32; input.len()];
    let mut held = 0.0_f32;
    for (i, &s) in input.iter().enumerate() {
        if i % ds == 0 {
            held = (s / step).round() * step;
        }
        out[i] = held;
    }
    out
}

fn vocoder_mono(mono: &[f32], sr: f64, freqs: &[f64], intensity: f64) -> Vec<f32> {
    let n = mono.len();
    if n == 0 {
        return Vec::new();
    }
    let mut carrier = vec![0.0_f32; n];
    let scale = 1.0 / (freqs.len().max(1) as f64);
    for &f0 in freqs {
        for (i, c) in carrier.iter_mut().enumerate() {
            let p = ((f0 * (i as f64)) / sr).rem_euclid(1.0);
            *c += ((2.0 * p - 1.0) * scale) as f32;
        }
    }

    // 14 geometric bands spanning 120 Hz .. 6800 Hz
    let f_start = 120.0_f64;
    let f_end = 6800.0_f64.min(sr * 0.44);
    let ratio = (f_end / f_start).powf(1.0 / 14.0);
    let env_coeffs = BiquadCoeffs::lowpass(35.0, sr, 1.0 / SQRT_2);
    let gain = (4.0 + 1.5 * intensity) as f32;

    let mut voc = vec![0.0_f32; n];
    let mut mod_band = vec![0.0_f32; n];
    let mut car_band = vec![0.0_f32; n];

    for bi in 0..14 {
        let lo = f_start * ratio.powi(bi);
        let hi = f_start * ratio.powi(bi + 1);
        if hi <= lo + 10.0 {
            continue;
        }
        mod_band.copy_from_slice(mono);
        car_band.copy_from_slice(&carrier);
        apply_mono_bandpass(&mut mod_band, lo, hi, sr, 1);
        apply_mono_bandpass(&mut car_band, lo, hi, sr, 1);

        let mut env_flt = Biquad::new(env_coeffs);
        for i in 0..n {
            let env = env_flt.process_f32(mod_band[i].abs()).max(0.0);
            voc[i] += car_band[i] * env * gain;
        }
    }
    for s in &mut voc {
        *s = (*s * 1.4).tanh();
    }
    voc
}

/// Apply any Virgo Voice Changer preset to stereo audio.
#[must_use]
pub fn apply_voice_changer(
    left: &[f32],
    right: &[f32],
    cfg: &VoiceChangerConfig,
    sample_rate: u32,
    bpm: f64,
) -> (Vec<f32>, Vec<f32>) {
    let n = left.len().min(right.len());
    if n == 0 {
        return (Vec::new(), Vec::new());
    }
    let canon = canonical_voice_changer_mode(&cfg.mode);
    let strength = cfg.strength.clamp(0.0, 1.0);
    if !cfg.enabled || canon == "off" || strength <= 0.005 {
        return (left[..n].to_vec(), right[..n].to_vec());
    }

    let preset = find_preset(canon);
    let intensity = cfg.intensity.clamp(0.0, 1.0);
    let sr = f64::from(sample_rate.max(8000));

    let pitch_st = if cfg.pitch_shift_st.abs() < 0.05 && preset.pitch.abs() >= 0.05 {
        preset.pitch
    } else {
        cfg.pitch_shift_st
    };
    let formant_st = if cfg.formant_shift_st.abs() < 0.05 && preset.formant.abs() >= 0.05 {
        preset.formant
    } else {
        cfg.formant_shift_st
    };

    let mut mono = vec![0.0_f32; n];
    for i in 0..n {
        mono[i] = 0.5 * (left[i] + right[i]);
    }

    // 1. Pitch & Formant shifting via TD-PSOLA
    let mut out_mono = if pitch_st.abs() > 0.05 || formant_st.abs() > 0.05 {
        let yin = detect_pitch_yin(&mono, sample_rate);
        let ratio = 2.0_f64.powf(pitch_st / 12.0);
        let f0_tgt: Vec<f64> = yin.f0_hz.iter().map(|&f| f * ratio).collect();
        psola_pitch_formant_shift(
            &mono,
            &yin.f0_hz,
            &f0_tgt,
            &yin.voiced,
            &yin.times_s,
            sample_rate,
            formant_st,
        )
    } else {
        mono.clone()
    };

    // 2. Mode-specific mono shaping
    if matches!(canon, "robotic" | "cute_droid")
        || (cfg.robot_mix > 0.05 && !matches!(canon, "vocoder" | "cyber_singer"))
    {
        let car_hz = if canon == "cute_droid" { 220.0 } else { 130.81 };
        let d_n = ((sr / (car_hz * 1.12)) as usize).max(16);
        let comb_g = (0.45 + 0.35 * intensity) as f32;
        let rm = cfg.robot_mix.max(0.5 + 0.4 * intensity).clamp(0.0, 1.0) as f32;
        let src = out_mono.clone();
        for i in 0..n {
            let t = (i as f64) / sr;
            let car = ((2.0 * PI * car_hz * t).sin() + 0.45 * (4.0 * PI * car_hz * t).sin()) as f32;
            let comb = src[i] + if i >= d_n { comb_g * src[i - d_n] } else { 0.0 };
            let robot = 0.6 * (src[i] * car) + 0.4 * comb;
            out_mono[i] = src[i] * (1.0 - rm) + robot * rm;
        }
    } else if canon == "alien_radio" {
        let mut phase = 0.0_f64;
        let mod_rate = 3.5 + 4.0 * intensity;
        for (i, s) in out_mono.iter_mut().enumerate() {
            let t = (i as f64) / sr;
            let wobble = 65.0 + 45.0 * (2.0 * PI * mod_rate * t).sin();
            phase += 2.0 * PI * wobble / sr;
            let ring = *s * (phase.sin() as f32);
            *s = 0.35 * *s + 0.85 * ring;
        }
        apply_mono_bandpass(&mut out_mono, 350.0, 3400.0, sr, 2);
    } else if matches!(canon, "vocoder" | "cyber_singer") {
        let freqs: &[f64] = if canon == "vocoder" {
            &[130.81, 196.0, 261.63, 329.63]
        } else {
            &[146.83, 220.0, 293.66]
        };
        let voc = vocoder_mono(&out_mono, sr, freqs, intensity);
        let mix_v = (if canon == "cyber_singer" {
            0.55 + 0.4 * intensity
        } else {
            0.70 + 0.25 * intensity
        })
        .clamp(0.0, 1.0) as f32;
        for i in 0..n {
            out_mono[i] = out_mono[i] * (1.0 - mix_v) + voc[i] * mix_v;
        }
    } else if canon == "harmony_bot" {
        let yin = detect_pitch_yin(&out_mono, sample_rate);
        let f3: Vec<f64> = yin.f0_hz.iter().map(|&f| f * 2.0_f64.powf(4.0 / 12.0)).collect();
        let f5: Vec<f64> = yin.f0_hz.iter().map(|&f| f * 2.0_f64.powf(7.0 / 12.0)).collect();
        let third = psola_pitch_formant_shift(
            &out_mono,
            &yin.f0_hz,
            &f3,
            &yin.voiced,
            &yin.times_s,
            sample_rate,
            0.5,
        );
        let fifth = psola_pitch_formant_shift(
            &out_mono,
            &yin.f0_hz,
            &f5,
            &yin.voiced,
            &yin.times_s,
            sample_rate,
            1.0,
        );
        let w = (0.32 + 0.28 * intensity) as f32;
        let denom = 1.0 + 1.2 * w;
        for i in 0..n {
            out_mono[i] = (out_mono[i] + third[i] * w + fifth[i] * (w * 0.85)) / denom;
        }
    } else if matches!(
        canon,
        "telephone" | "radio" | "1950s_announcer" | "pa_announcer"
    ) {
        let (lo, hi) = match canon {
            "telephone" => (360.0, 3100.0),
            "radio" => (450.0, 2900.0),
            "1950s_announcer" => (260.0, 3900.0),
            _ => (320.0, 4400.0),
        };
        apply_mono_bandpass(&mut out_mono, lo, hi, sr, 2);
        if canon == "radio" {
            let static_noise = deterministic_noise(n, 42);
            let static_lvl = (0.008 + 0.015 * intensity) as f32;
            let drive = (1.8 + 1.5 * intensity) as f32;
            for i in 0..n {
                out_mono[i] = ((out_mono[i] + static_noise[i] * static_lvl) * drive).tanh();
            }
        }
    } else if canon == "underwater" {
        let cutoff = (760.0 - 320.0 * intensity).max(280.0);
        let lp = BiquadCoeffs::lowpass(cutoff, sr, 1.0 / SQRT_2);
        apply_mono_biquad(&mut out_mono, lp);
        apply_mono_biquad(&mut out_mono, lp);
        let rate = 1.8 + 1.5 * intensity;
        for (i, s) in out_mono.iter_mut().enumerate() {
            let t = (i as f64) / sr;
            let lfo = (0.72 + 0.28 * (2.0 * PI * rate * t).sin()) as f32;
            *s *= lfo;
        }
    } else if canon == "whisper" {
        let mut breath = deterministic_noise(n, 77);
        apply_mono_bandpass(&mut breath, 650.0, 6500.0, sr, 1);
        let mut env_flt = Biquad::new(BiquadCoeffs::lowpass(45.0, sr, 1.0 / SQRT_2));
        let b_gain = (2.6 + 1.8 * intensity) as f32;
        let dry_w = (1.0 - 0.7 * intensity) as f32;
        let wet_w = (0.4 + 0.55 * intensity) as f32;
        for i in 0..n {
            let env = env_flt.process_f32(out_mono[i].abs()).max(0.0);
            out_mono[i] = dry_w * out_mono[i] + wet_w * breath[i] * env * b_gain;
        }
    } else if matches!(canon, "lofi" | "broken_mic") {
        let bits = if canon == "lofi" {
            8.0 - 3.5 * intensity
        } else {
            4.5 - 1.8 * intensity
        };
        let ds = if canon == "lofi" {
            (3.0 + 4.0 * intensity) as usize
        } else {
            (5.0 + 7.0 * intensity) as usize
        };
        out_mono = bitcrush_mono(&out_mono, bits, ds.max(2));
        let hi = if canon == "lofi" { 3800.0 } else { 2800.0 };
        apply_mono_bandpass(&mut out_mono, 180.0, hi, sr, 1);
        if canon == "broken_mic" {
            let gate_len = ((0.04 * sr) as usize).max(256);
            let drop_prob = 0.12 + 0.22 * intensity;
            let mut rng: u64 = 99;
            let mut keep = true;
            for (i, s) in out_mono.iter_mut().enumerate() {
                if i % gate_len == 0 {
                    rng ^= rng << 13;
                    rng ^= rng >> 7;
                    rng ^= rng << 17;
                    let u = ((rng >> 11) as f64) / ((1_u64 << 53) as f64);
                    keep = u > drop_prob;
                }
                if !keep {
                    *s = 0.0;
                }
            }
        }
    } else if matches!(canon, "glitchy" | "skipping" | "cyber_pulse") {
        let mult = match canon {
            "cyber_pulse" => 4.0,
            "skipping" => 6.0,
            _ => 10.0,
        };
        let rate_hz = (bpm.max(20.0) / 60.0) * mult;
        let mut sm_flt = Biquad::new(BiquadCoeffs::lowpass_1st(140.0, sr));
        if canon == "glitchy" {
            out_mono = bitcrush_mono(&out_mono, 7.0, 3);
        }
        let inten = intensity as f32;
        for (i, s) in out_mono.iter_mut().enumerate() {
            let t = (i as f64) / sr;
            let sq = if (2.0 * PI * rate_hz * t).sin() >= 0.0 {
                1.0_f32
            } else {
                0.0_f32
            };
            let env = sm_flt.process_f32(sq).clamp(0.08, 1.0);
            if canon == "glitchy" {
                *s *= env;
            } else {
                *s *= (1.0 - inten) + inten * env;
            }
        }
    }

    // 3. Stereo spatial & tonal finishing
    let mut wet_l = out_mono.clone();
    let mut wet_r = out_mono;

    if matches!(canon, "bass_boost" | "booming" | "dark_dragon") {
        apply_stereo_biquad(
            &mut wet_l,
            &mut wet_r,
            BiquadCoeffs::lowshelf(130.0, sr, 1.0 / SQRT_2, 4.5 + 5.0 * intensity),
        );
    }
    if matches!(canon, "studio_mic" | "crystal_clear" | "sweet" | "anime") {
        apply_stereo_biquad(
            &mut wet_l,
            &mut wet_r,
            BiquadCoeffs::highpass(85.0, sr, 1.0 / SQRT_2),
        );
        apply_stereo_biquad(
            &mut wet_l,
            &mut wet_r,
            BiquadCoeffs::peaking(3200.0, sr, 1.1, 2.5 + 2.5 * intensity),
        );
        apply_stereo_biquad(
            &mut wet_l,
            &mut wet_r,
            BiquadCoeffs::highshelf(9500.0, sr, 1.0 / SQRT_2, 2.0 + 3.0 * intensity),
        );
        run_fx_once(
            &mut wet_l,
            &mut wet_r,
            "compressor",
            json!({
                "threshold_db": -18.0,
                "ratio": 3.5,
                "attack_ms": 8.0,
                "release_ms": 90.0,
                "makeup_db": 2.5
            }),
            bpm,
            sample_rate,
        );
    }

    let preset_drive = if matches!(canon, "distorted_mic" | "dark_dragon") {
        0.72 * intensity
    } else if matches!(canon, "radio" | "pa_announcer" | "1950s_announcer") {
        0.35 * intensity
    } else {
        0.0
    };
    let drive_amt = cfg.drive.max(preset_drive);
    if drive_amt > 0.05 {
        run_fx_once(
            &mut wet_l,
            &mut wet_r,
            "saturation",
            json!({"drive": drive_amt, "tone": 0.62, "mode": "crunch", "mix": 0.85}),
            bpm,
            sample_rate,
        );
    }

    if matches!(
        canon,
        "sweet" | "anime" | "phantom" | "ethereal_choir" | "cyber_singer" | "harmony_bot"
    ) {
        run_fx_once(
            &mut wet_l,
            &mut wet_r,
            "chorus",
            json!({
                "rate_hz": 1.1 + 1.0 * intensity,
                "depth_ms": 4.0 + 5.0 * intensity,
                "stereo_width": 1.35,
                "mix": (0.35 + 0.3 * intensity).min(0.85)
            }),
            bpm,
            sample_rate,
        );
    }

    if matches!(canon, "echo" | "infinite_echoes" | "radiant_echo" | "pa_announcer") {
        let fb = match canon {
            "infinite_echoes" => 0.72,
            "radiant_echo" => 0.48,
            "pa_announcer" => 0.18,
            _ => 0.38,
        };
        let div = match canon {
            "pa_announcer" => "1/16",
            "radiant_echo" => "1/8D",
            _ => "1/4",
        };
        run_fx_once(
            &mut wet_l,
            &mut wet_r,
            "delay",
            json!({
                "division": div,
                "feedback": (fb * (0.6 + 0.5 * intensity)).min(0.85),
                "ping_pong": canon != "pa_announcer",
                "filter_hz": 4200.0,
                "mix": (0.25 + 0.38 * intensity).min(0.85)
            }),
            bpm,
            sample_rate,
        );
    }

    if matches!(
        canon,
        "cave" | "church" | "room" | "phantom" | "ethereal_choir" | "booming" | "dark_dragon"
    ) {
        let style = if matches!(canon, "church" | "ethereal_choir") {
            "cathedral"
        } else if canon == "room" {
            "room"
        } else {
            "hall"
        };
        let decay = if matches!(canon, "cave" | "church" | "ethereal_choir") {
            3.8
        } else if canon == "room" {
            1.05
        } else {
            2.6
        };
        run_fx_once(
            &mut wet_l,
            &mut wet_r,
            "reverb",
            json!({
                "style": style,
                "decay_s": decay,
                "predelay_ms": if canon == "room" { 10.0 } else { 28.0 },
                "damping": 0.35,
                "mix": (0.28 + 0.45 * intensity).min(0.85)
            }),
            bpm,
            sample_rate,
        );
    }

    // Strength wet/dry blend + peak guard
    let st = strength as f32;
    let dry_g = 1.0 - st;
    let mut out_l = vec![0.0_f32; n];
    let mut out_r = vec![0.0_f32; n];
    let mut pk = 0.0_f32;
    for i in 0..n {
        out_l[i] = left[i] * dry_g + wet_l[i] * st;
        out_r[i] = right[i] * dry_g + wet_r[i] * st;
        pk = pk.max(out_l[i].abs()).max(out_r[i].abs());
    }
    if pk > 0.96 {
        let sc = 0.96 / pk;
        for i in 0..n {
            out_l[i] *= sc;
            out_r[i] *= sc;
        }
    }
    (out_l, out_r)
}

// ===========================================================================
// 6. Full Vocal FX Chain & End-to-End Vocal Processor
// ===========================================================================

fn generate_harmony_layer(
    left: &[f32],
    right: &[f32],
    mode: &str,
    spread: f64,
    project_key: &str,
    project_scale: &str,
    sample_rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    let n = left.len().min(right.len());
    if n < 128 {
        return (vec![0.0; n], vec![0.0; n]);
    }
    let sr = f64::from(sample_rate.max(8000));
    let mut mono = vec![0.0_f32; n];
    for i in 0..n {
        mono[i] = 0.5 * (left[i] + right[i]);
    }

    let yin = detect_pitch_yin(&mono, sample_rate);
    let (h_l, h_r) = if mode == "unison_double" {
        let up: Vec<f64> = yin.f0_hz.iter().map(|&f| f * 2.0_f64.powf(9.0 / 1200.0)).collect();
        let dn: Vec<f64> = yin.f0_hz.iter().map(|&f| f * 2.0_f64.powf(-9.0 / 1200.0)).collect();
        let mut l = psola_pitch_formant_shift(
            &mono,
            &yin.f0_hz,
            &up,
            &yin.voiced,
            &yin.times_s,
            sample_rate,
            0.3,
        );
        let mut r = psola_pitch_formant_shift(
            &mono,
            &yin.f0_hz,
            &dn,
            &yin.voiced,
            &yin.times_s,
            sample_rate,
            -0.3,
        );
        let d1 = ((0.014 * sr) as usize).min(n);
        let d2 = ((0.023 * sr) as usize).min(n);
        l.rotate_right(d1);
        l[..d1].fill(0.0);
        r.rotate_right(d2);
        r[..d2].fill(0.0);
        (l, r)
    } else {
        let mut f0_harm = yin.f0_hz.clone();
        for (i, slot) in f0_harm.iter_mut().enumerate() {
            if yin.voiced[i] && yin.f0_hz[i] > 50.0 {
                let m = hz_to_midi(yin.f0_hz[i]).round() as i32;
                let hm = match mode {
                    "third_up" => diatonic_shift_midi(m, 2, project_key, project_scale),
                    "third_down" => diatonic_shift_midi(m, -2, project_key, project_scale),
                    "fifth_up" => m + 7,
                    _ => m + 12,
                };
                *slot = midi_to_hz(f64::from(hm));
            }
        }
        let harm = psola_pitch_formant_shift(
            &mono,
            &yin.f0_hz,
            &f0_harm,
            &yin.voiced,
            &yin.times_s,
            sample_rate,
            0.5,
        );
        let d_r = ((0.018 * sr) as usize).min(n);
        let mut r = harm.clone();
        r.rotate_right(d_r);
        r[..d_r].fill(0.0);
        (harm, r)
    };

    let width = (spread * 1.25).clamp(0.2, 1.5) as f32;
    let mut out_l = vec![0.0_f32; n];
    let mut out_r = vec![0.0_f32; n];
    for i in 0..n {
        let mid = 0.5 * (h_l[i] + h_r[i]);
        let side = 0.5 * (h_l[i] - h_r[i]) * width;
        out_l[i] = mid + side;
        out_r[i] = mid - side;
    }
    (out_l, out_r)
}

/// Full Studio Vocal FX Chain:
/// HPF/Noise Gate -> De-Esser -> Sculpted Vocal EQ -> Opto Comp -> Warmth -> Doubler/Harmony -> Delay -> Plate Reverb.
#[must_use]
pub fn apply_vocal_fx_chain(
    left: &[f32],
    right: &[f32],
    cfg: &VocalChainConfig,
    project_key: &str,
    project_scale: &str,
    bpm: f64,
    sample_rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    let n = left.len().min(right.len());
    if !cfg.enabled || n == 0 {
        return (left[..n].to_vec(), right[..n].to_vec());
    }

    let sr = f64::from(sample_rate.max(8000));
    let mut l = left[..n].to_vec();
    let mut r = right[..n].to_vec();

    // 1. Noise Gate
    apply_noise_gate_stereo(&mut l, &mut r, cfg.noise_gate_db, sample_rate);

    // 2. De-Esser
    if cfg.de_esser_amount > 0.01 {
        run_fx_once(
            &mut l,
            &mut r,
            "deesser",
            json!({"amount": cfg.de_esser_amount, "freq_hz": 6800.0}),
            bpm,
            sample_rate,
        );
    }

    // 3. Sculpted Vocal EQ (HPF + 210 Hz warmth + 3.2 kHz presence + 10.5 kHz air)
    apply_stereo_biquad(
        &mut l,
        &mut r,
        BiquadCoeffs::highpass(cfg.eq_hpf_hz.max(25.0), sr, 1.0 / SQRT_2),
    );
    if cfg.eq_warmth_db.abs() > 0.05 {
        apply_stereo_biquad(
            &mut l,
            &mut r,
            BiquadCoeffs::peaking(210.0, sr, 1.0, cfg.eq_warmth_db),
        );
    }
    if cfg.eq_presence_db.abs() > 0.05 {
        apply_stereo_biquad(
            &mut l,
            &mut r,
            BiquadCoeffs::peaking(3200.0, sr, 1.1, cfg.eq_presence_db),
        );
    }
    if cfg.eq_air_db.abs() > 0.05 {
        apply_stereo_biquad(
            &mut l,
            &mut r,
            BiquadCoeffs::highshelf(10_500.0, sr, 1.0 / SQRT_2, cfg.eq_air_db),
        );
    }

    // 4. Optical/FET Vocal Compressor
    run_fx_once(
        &mut l,
        &mut r,
        "compressor",
        json!({
            "threshold_db": cfg.comp_threshold_db,
            "ratio": cfg.comp_ratio,
            "attack_ms": 8.0,
            "release_ms": 95.0,
            "makeup_db": 2.5
        }),
        bpm,
        sample_rate,
    );

    // 5. Tube Warmth Saturation
    if cfg.warmth_drive > 0.02 {
        run_fx_once(
            &mut l,
            &mut r,
            "saturation",
            json!({"drive": cfg.warmth_drive, "tone": 0.72, "mode": "tube_amp", "mix": 0.55}),
            bpm,
            sample_rate,
        );
    }

    // 6. Doubler / Diatonic Harmony Layer
    if cfg.harmony_enabled && cfg.harmony_mix > 0.02 {
        let (hl, hr) = generate_harmony_layer(
            &l,
            &r,
            &cfg.harmony_mode,
            cfg.harmony_spread,
            project_key,
            project_scale,
            sample_rate,
        );
        let h_mix = cfg.harmony_mix.clamp(0.0, 1.0) as f32;
        for i in 0..n {
            l[i] += hl[i] * h_mix;
            r[i] += hr[i] * h_mix;
        }
    }

    // 7. Slapback / 1/8D Ping-Pong Delay & Plate Reverb Sends
    if cfg.delay_send > 0.01 {
        run_fx_once(
            &mut l,
            &mut r,
            "delay",
            json!({
                "division": "1/8D",
                "feedback": 0.28,
                "ping_pong": true,
                "filter_hz": 3200.0,
                "mix": (cfg.delay_send * 0.65).min(0.45)
            }),
            bpm,
            sample_rate,
        );
    }
    if cfg.reverb_send > 0.01 {
        run_fx_once(
            &mut l,
            &mut r,
            "reverb",
            json!({
                "style": "plate",
                "decay_s": 1.85,
                "predelay_ms": 26.0,
                "damping": 0.42,
                "mix": (cfg.reverb_send * 0.65).min(0.55)
            }),
            bpm,
            sample_rate,
        );
    }

    for i in 0..n {
        l[i] = l[i].clamp(-0.98, 0.98);
        r[i] = r[i].clamp(-0.98, 0.98);
    }
    (l, r)
}

/// Compute compact downsampled waveform peak envelope for UI clip rendering.
#[must_use]
pub fn compute_waveform_peaks(left: &[f32], right: &[f32], num_bins: usize) -> Vec<f64> {
    let n = left.len().min(right.len());
    if n == 0 || num_bins == 0 {
        return Vec::new();
    }
    let bin_size = (n / num_bins).max(1);
    let mut peaks = Vec::with_capacity(num_bins);
    let mut i = 0;
    while i < n && peaks.len() < num_bins {
        let end = (i + bin_size).min(n);
        let mut pk = 0.0_f64;
        for j in i..end {
            let m = 0.5 * (f64::from(left[j]) + f64::from(right[j]));
            pk = pk.max(m.abs());
        }
        peaks.push((pk * 10_000.0).round() / 10_000.0);
        i = end;
    }
    peaks
}

/// Complete non-destructive Vocal Studio processing pipeline:
/// Denoise -> Auto-Tune -> Voice Changer -> Vocal FX Chain -> UI peaks & pitch curve.
#[allow(clippy::too_many_arguments)]
#[must_use]
pub fn process_vocal_audio(
    left: &[f32],
    right: &[f32],
    autotune: &AutoTuneConfig,
    voice_changer: &VoiceChangerConfig,
    vocal_chain: &VocalChainConfig,
    project_key: &str,
    project_scale: &str,
    bpm: f64,
    sample_rate: u32,
) -> VocalProcessOutput {
    let n = left.len().min(right.len());
    let (mut cur_l, mut cur_r) = (left[..n].to_vec(), right[..n].to_vec());

    // Step 0: STFT Wiener Spectral Denoise before pitch tracking
    if vocal_chain.denoise_amount > 0.01 {
        (cur_l, cur_r) = spectral_denoise(&cur_l, &cur_r, vocal_chain.denoise_amount, sample_rate);
    }

    // Step 1: Auto-Tune + pitch contour
    let pitch_curve;
    (cur_l, cur_r, pitch_curve) = apply_autotune(
        &cur_l,
        &cur_r,
        autotune,
        project_key,
        project_scale,
        sample_rate,
    );

    // Step 2: Voice Changer
    (cur_l, cur_r) = apply_voice_changer(&cur_l, &cur_r, voice_changer, sample_rate, bpm);

    // Step 3: Vocal Mastering FX Chain
    (cur_l, cur_r) = apply_vocal_fx_chain(
        &cur_l,
        &cur_r,
        vocal_chain,
        project_key,
        project_scale,
        bpm,
        sample_rate,
    );

    let waveform_peaks = compute_waveform_peaks(&cur_l, &cur_r, 240);
    let duration_s = (cur_l.len() as f64) / f64::from(sample_rate.max(8000));

    VocalProcessOutput {
        left: cur_l,
        right: cur_r,
        pitch_curve,
        waveform_peaks,
        duration_s,
    }
}
