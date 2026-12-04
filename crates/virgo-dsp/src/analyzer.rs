//! Calibrated ITU-R BS.1770-4 Loudness Meter, 4x Oversampled True-Peak Meter,
//! 6-Band Welch Spectral Mix Analyzer, and Non-Destructive Auto-Fix Mix Doctor.
//!
//! 1:1 JSON parity with `python/dsp/mix_analyzer.py`, `python/dsp/mix_fixer.py`,
//! and `src/components/MixAnalyzerModal.tsx`.

use std::f64::consts::PI;

use realfft::RealFftPlanner;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use virgo_model::{FXModule, ProjectState, Track, new_id};

use crate::biquad::{Biquad, BiquadCoeffs};

/// Detailed ITU-R BS.1770-4 loudness metrics.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LoudnessMetrics {
    pub integrated_lufs: f64,
    pub short_term_max_lufs: f64,
    pub momentary_max_lufs: f64,
}

/// Single spectral band energy measurement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BandEnergy {
    pub label: String,
    pub db: f64,
    pub pct: f64,
}

/// 6-band frequency balance matching Virgo Studio's Mix Analyzer UI (`sub`, `bass`,
/// `low_mid`, `high_mid`, `presence`, `air`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MixBands {
    pub sub: BandEnergy,
    pub bass: BandEnergy,
    pub low_mid: BandEnergy,
    pub high_mid: BandEnergy,
    pub presence: BandEnergy,
    pub air: BandEnergy,
}

impl MixBands {
    #[must_use]
    pub fn silent() -> Self {
        Self {
            sub: BandEnergy {
                label: "Sub (20-60 Hz)".to_string(),
                db: -90.0,
                pct: 0.0,
            },
            bass: BandEnergy {
                label: "Bass (60-250 Hz)".to_string(),
                db: -90.0,
                pct: 0.0,
            },
            low_mid: BandEnergy {
                label: "Low-Mid (250-500 Hz)".to_string(),
                db: -90.0,
                pct: 0.0,
            },
            high_mid: BandEnergy {
                label: "High-Mid (500-2k Hz)".to_string(),
                db: -90.0,
                pct: 0.0,
            },
            presence: BandEnergy {
                label: "Presence (2k-6k Hz)".to_string(),
                db: -90.0,
                pct: 0.0,
            },
            air: BandEnergy {
                label: "Air (6k-18k Hz)".to_string(),
                db: -90.0,
                pct: 0.0,
            },
        }
    }

    /// Lookup a band by key name (`"mid"` aliases `"high_mid"`).
    #[must_use]
    pub fn get(&self, key: &str) -> Option<&BandEnergy> {
        match key {
            "sub" => Some(&self.sub),
            "bass" => Some(&self.bass),
            "low_mid" => Some(&self.low_mid),
            "high_mid" | "mid" => Some(&self.high_mid),
            "presence" => Some(&self.presence),
            "air" => Some(&self.air),
            _ => None,
        }
    }
}

/// Complete Mix Analyzer report (serializes 1:1 to Virgo Studio's `MixAnalysis` JSON schema).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MixAnalysis {
    pub duration_s: f64,
    pub is_silent: bool,
    pub integrated_lufs: f64,
    pub short_term_max_lufs: f64,
    pub momentary_max_lufs: f64,
    pub true_peak_dbtp: f64,
    pub sample_peak_dbfs: f64,
    pub clipping_events: usize,
    pub stereo_width: f64,
    pub stereo_correlation: f64,
    pub dynamic_range_db: f64,
    pub crest_factor_db: f64,
    pub bands: MixBands,
    pub diagnostics: Vec<String>,
}

/// Record of a single surgical fix applied by the Mix Doctor (`compute_and_apply_mix_fixes`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MixFixRecord {
    pub id: String,
    pub title: String,
    pub detail: String,
}

#[inline]
fn db_floor(val: f64, floor: f64) -> f64 {
    if val <= 1e-9 {
        floor
    } else {
        (20.0 * val.log10()).max(floor)
    }
}

#[inline]
fn round_n(val: f64, places: i32) -> f64 {
    let scale = 10.0_f64.powi(places);
    (val * scale).round() / scale
}

// ===========================================================================
// 1. ITU-R BS.1770-4 K-Weighting + Gated Integrated / Short-Term / Momentary LUFS
// ===========================================================================

/// Measure calibrated ITU-R BS.1770-4 integrated (400 ms 75%-overlap absolute+relative gated),
/// short-term max (3.0 s), and momentary max (400 ms) LUFS for stereo audio.
#[must_use]
pub fn measure_lufs_bs1770(left: &[f32], right: &[f32], sample_rate: u32) -> LoudnessMetrics {
    let n = left.len().min(right.len());
    if n == 0 {
        return LoudnessMetrics {
            integrated_lufs: -70.0,
            short_term_max_lufs: -70.0,
            momentary_max_lufs: -70.0,
        };
    }

    let sr = f64::from(sample_rate.max(8000));
    let c1 = BiquadCoeffs::bs1770_k_stage1(sr);
    let c2 = BiquadCoeffs::bs1770_k_stage2(sr);
    let mut fl1 = Biquad::new(c1);
    let mut fl2 = Biquad::new(c2);
    let mut fr1 = Biquad::new(c1);
    let mut fr2 = Biquad::new(c2);

    // Prefix sum of summed K-weighted squared channels (G_L = 1.0, G_R = 1.0)
    let mut prefix = Vec::with_capacity(n + 1);
    prefix.push(0.0_f64);
    let mut acc = 0.0_f64;
    for i in 0..n {
        let kl = fl2.process_sample(fl1.process_sample(f64::from(left[i])));
        let kr = fr2.process_sample(fr1.process_sample(f64::from(right[i])));
        acc += kl * kl + kr * kr;
        prefix.push(acc);
    }

    let block_400ms = ((0.400 * sr).round() as usize).max(1);
    let hop_100ms = ((0.100 * sr).round() as usize).max(1);

    if n < block_400ms {
        let mean_sq = acc / (n as f64);
        let lufs = if mean_sq > 1e-12 {
            (-0.691 + 10.0 * mean_sq.log10()).max(-70.0)
        } else {
            -70.0
        };
        return LoudnessMetrics {
            integrated_lufs: lufs,
            short_term_max_lufs: lufs,
            momentary_max_lufs: lufs,
        };
    }

    // 400 ms blocks with 75% overlap (100 ms hop)
    let mut block_powers = Vec::new();
    let mut block_lufs = Vec::new();
    let mut momentary_max = -70.0_f64;

    let mut s = 0_usize;
    while s + block_400ms <= n {
        let z = (prefix[s + block_400ms] - prefix[s]) / (block_400ms as f64);
        let l = if z > 1e-12 {
            -0.691 + 10.0 * z.log10()
        } else {
            f64::NEG_INFINITY
        };
        if l > momentary_max {
            momentary_max = l;
        }
        block_powers.push(z);
        block_lufs.push(l);
        s += hop_100ms;
    }

    // Stage 1: Absolute gate > -70.0 LUFS
    let mut abs_sum = 0.0_f64;
    let mut abs_cnt = 0_usize;
    for (&z, &l) in block_powers.iter().zip(&block_lufs) {
        if l > -70.0 {
            abs_sum += z;
            abs_cnt += 1;
        }
    }

    let integrated_lufs = if abs_cnt == 0 {
        -70.0
    } else {
        let z_abs = abs_sum / (abs_cnt as f64);
        let gamma_r = -0.691 + 10.0 * z_abs.max(1e-12).log10() - 10.0;

        // Stage 2: Relative gate > gamma_r (and > -70.0)
        let mut rel_sum = 0.0_f64;
        let mut rel_cnt = 0_usize;
        for (&z, &l) in block_powers.iter().zip(&block_lufs) {
            if l > -70.0 && l > gamma_r {
                rel_sum += z;
                rel_cnt += 1;
            }
        }
        if rel_cnt == 0 {
            (-0.691 + 10.0 * z_abs.max(1e-12).log10()).max(-70.0)
        } else {
            let z_rel = rel_sum / (rel_cnt as f64);
            (-0.691 + 10.0 * z_rel.max(1e-12).log10()).max(-70.0)
        }
    };

    // Short-term max (3.0 s window, 100 ms hop; falls back to full length if < 3.0 s)
    let win_3s = ((3.0 * sr).round() as usize).min(n).max(block_400ms);
    let mut short_term_max = -70.0_f64;
    let mut st = 0_usize;
    while st + win_3s <= n {
        let z = (prefix[st + win_3s] - prefix[st]) / (win_3s as f64);
        if z > 1e-12 {
            let l = -0.691 + 10.0 * z.log10();
            if l > short_term_max {
                short_term_max = l;
            }
        }
        st += hop_100ms;
    }
    if short_term_max <= -69.9 {
        short_term_max = integrated_lufs;
    }

    LoudnessMetrics {
        integrated_lufs: integrated_lufs.max(-70.0),
        short_term_max_lufs: short_term_max.max(-70.0),
        momentary_max_lufs: momentary_max.max(-70.0),
    }
}

// ===========================================================================
// 2. 4x Oversampled Polyphase Windowed-Sinc True-Peak Meter (ITU-R BS.1770-4)
// ===========================================================================

const TP_TAPS: usize = 12;

fn build_polyphase_4x_kernel() -> [[f64; TP_TAPS]; 3] {
    // Phases 1/4, 2/4, 3/4 using 12-tap Hann-windowed sinc (48-tap prototype)
    let mut phases = [[0.0_f64; TP_TAPS]; 3];
    let half = (TP_TAPS as f64) * 0.5;
    for (phase, frac) in phases.iter_mut().zip([0.25_f64, 0.50, 0.75]) {
        let mut sum = 0.0_f64;
        for (k, slot) in phase.iter_mut().enumerate() {
            let offset = (k as f64) - (half - 1.0) - frac;
            let sinc = if offset.abs() < 1e-9 {
                1.0
            } else {
                let x = PI * offset;
                x.sin() / x
            };
            // Smooth Hann window centered across the 12 taps
            let u = ((offset + half) / (TP_TAPS as f64)).clamp(0.0, 1.0);
            let win = 0.5 * (1.0 - (2.0 * PI * u).cos());
            let coeff = sinc * win;
            *slot = coeff;
            sum += coeff;
        }
        if sum.abs() > 1e-12 {
            for c in phase.iter_mut() {
                *c /= sum;
            }
        }
    }
    phases
}

fn channel_true_peak_4x(samples: &[f32], phases: &[[f64; TP_TAPS]; 3]) -> f64 {
    let n = samples.len();
    if n == 0 {
        return 0.0;
    }
    let mut peak = 0.0_f64;
    let half_left = (TP_TAPS / 2 - 1) as isize;
    for i in 0..n {
        let s0 = f64::from(samples[i]).abs();
        if s0 > peak {
            peak = s0;
        }
        for phase in phases {
            let mut acc = 0.0_f64;
            for (k, &coeff) in phase.iter().enumerate() {
                let idx = (i as isize) + (k as isize) - half_left;
                let clamped = idx.clamp(0, (n - 1) as isize) as usize;
                acc += f64::from(samples[clamped]) * coeff;
            }
            let a = acc.abs();
            if a > peak {
                peak = a;
            }
        }
    }
    peak
}

/// Measure 4x oversampled linear true peak across stereo channels.
#[must_use]
pub fn measure_true_peak_4x(left: &[f32], right: &[f32]) -> f64 {
    let phases = build_polyphase_4x_kernel();
    let tp_l = channel_true_peak_4x(left, &phases);
    let tp_r = channel_true_peak_4x(right, &phases);
    tp_l.max(tp_r)
}

// ===========================================================================
// 3. Welch 6-Band Spectral Balance (`realfft`)
// ===========================================================================

const BAND_SPECS: [(&str, &str, f64, f64); 6] = [
    ("sub", "Sub (20-60 Hz)", 20.0, 60.0),
    ("bass", "Bass (60-250 Hz)", 60.0, 250.0),
    ("low_mid", "Low-Mid (250-500 Hz)", 250.0, 500.0),
    ("high_mid", "High-Mid (500-2k Hz)", 500.0, 2000.0),
    ("presence", "Presence (2k-6k Hz)", 2000.0, 6000.0),
    ("air", "Air (6k-18k Hz)", 6000.0, 18_000.0),
];

fn compute_six_bands_welch(mono: &[f64], sr: f64) -> MixBands {
    let n = mono.len();
    if n < 32 {
        return MixBands::silent();
    }

    let mut nperseg = 8192_usize;
    while nperseg > n && nperseg > 64 {
        nperseg /= 2;
    }
    if n < nperseg {
        nperseg = n.next_power_of_two().min(8192);
    }
    let hop = (nperseg / 2).max(1);
    let n_bins = nperseg / 2 + 1;

    let mut win = vec![0.0_f64; nperseg];
    let mut win_sq_sum = 0.0_f64;
    for (i, w) in win.iter_mut().enumerate() {
        let v = 0.5 * (1.0 - (2.0 * PI * (i as f64) / (nperseg as f64)).cos());
        *w = v;
        win_sq_sum += v * v;
    }

    let mut planner = RealFftPlanner::<f64>::new();
    let r2c = planner.plan_fft_forward(nperseg);
    let mut scratch = r2c.make_scratch_vec();
    let mut frame = vec![0.0_f64; nperseg];
    let mut spec = r2c.make_output_vec();
    let mut psd_acc = vec![0.0_f64; n_bins];
    let mut seg_count = 0_usize;

    let mut start = 0_usize;
    loop {
        for j in 0..nperseg {
            let s = mono.get(start + j).copied().unwrap_or(0.0);
            frame[j] = s * win[j];
        }
        if r2c
            .process_with_scratch(&mut frame, &mut spec, &mut scratch)
            .is_ok()
        {
            for (k, c) in spec.iter().enumerate() {
                psd_acc[k] += c.re * c.re + c.im * c.im;
            }
            seg_count += 1;
        }
        if start + nperseg >= n {
            break;
        }
        start += hop;
    }

    if seg_count == 0 || win_sq_sum <= 1e-12 {
        return MixBands::silent();
    }

    let scale = 1.0 / ((seg_count as f64) * sr * win_sq_sum);
    let df = sr / (nperseg as f64);
    let mut energies = [0.0_f64; 6];
    let mut total_energy = 1e-12_f64;

    for (k, &p_raw) in psd_acc.iter().enumerate() {
        let one_sided = if k == 0 || k == n_bins - 1 { 1.0 } else { 2.0 };
        let psd_k = p_raw * scale * one_sided;
        let freq = (k as f64) * df;
        let bin_e = psd_k * df;
        for (bi, &(_, _, f_lo, f_hi)) in BAND_SPECS.iter().enumerate() {
            if freq >= f_lo && freq < f_hi {
                energies[bi] += bin_e;
                total_energy += bin_e;
                break;
            }
        }
    }

    let mk = |bi: usize| -> BandEnergy {
        let e = energies[bi];
        let rms_band = e.max(0.0).sqrt();
        BandEnergy {
            label: BAND_SPECS[bi].1.to_string(),
            db: round_n(db_floor(rms_band, -90.0), 2),
            pct: round_n(100.0 * e / total_energy, 1),
        }
    };

    MixBands {
        sub: mk(0),
        bass: mk(1),
        low_mid: mk(2),
        high_mid: mk(3),
        presence: mk(4),
        air: mk(5),
    }
}

// ===========================================================================
// 4. Full Studio Mix Analyzer
// ===========================================================================

/// Analyze a stereo master buffer without per-bus stems.
#[must_use]
pub fn analyze_mix(left: &[f32], right: &[f32], sample_rate: u32) -> MixAnalysis {
    analyze_mix_with_stems(left, right, sample_rate, None)
}

/// Borrowed stereo stem tuple `(bus_name, left_channel, right_channel)` for relative bus analysis.
pub type BusStemSlice<'a> = (&'a str, &'a [f32], &'a [f32]);

/// Analyze a stereo master buffer with optional per-bus stems for relative bus balance
/// diagnostics (`vocals` vs `drums`, `bass` vs `drums`).
#[must_use]
pub fn analyze_mix_with_stems(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    bus_stems: Option<&[BusStemSlice<'_>]>,
) -> MixAnalysis {
    let n = left.len().min(right.len());
    let sr = f64::from(sample_rate.max(8000));
    let dur_s = (n as f64) / sr;

    let mut sample_peak = 0.0_f64;
    for i in 0..n {
        sample_peak = sample_peak
            .max(f64::from(left[i]).abs())
            .max(f64::from(right[i]).abs());
    }

    if n < 16 || sample_peak < 1e-7 {
        return MixAnalysis {
            duration_s: round_n(dur_s, 3),
            is_silent: true,
            integrated_lufs: -70.0,
            short_term_max_lufs: -70.0,
            momentary_max_lufs: -70.0,
            true_peak_dbtp: -90.0,
            sample_peak_dbfs: -90.0,
            clipping_events: 0,
            stereo_width: 0.0,
            stereo_correlation: 1.0,
            dynamic_range_db: 0.0,
            crest_factor_db: 0.0,
            bands: MixBands::silent(),
            diagnostics: vec![
                "Render is silent — check that tracks are unmuted and contain notes or audio clips."
                    .to_string(),
            ],
        };
    }

    // 1. Sample peak & contiguous clipping bursts
    let sample_peak_dbfs = round_n(db_floor(sample_peak, -90.0), 2);
    let mut clipping_events = 0_usize;
    let mut in_clip = false;
    for i in 0..n {
        let clipped = left[i].abs() >= 0.999 || right[i].abs() >= 0.999;
        if clipped && !in_clip {
            clipping_events += 1;
        }
        in_clip = clipped;
    }

    // 2. 4x Oversampled True Peak (dBTP)
    let true_peak = measure_true_peak_4x(&left[..n], &right[..n]);
    let true_peak_dbtp = round_n(db_floor(true_peak, -90.0), 2);

    // 3. ITU-R BS.1770-4 Integrated / Short-Term / Momentary LUFS
    let lufs = measure_lufs_bs1770(&left[..n], &right[..n], sample_rate);
    let int_lufs = round_n(lufs.integrated_lufs, 2);
    let short_term_max = round_n(lufs.short_term_max_lufs, 2);
    let momentary_max = round_n(lufs.momentary_max_lufs, 2);

    // 4. Stereo Width, Phase Correlation, and RMS Crest Factor
    let mut mid_sq = 0.0_f64;
    let mut side_sq = 0.0_f64;
    let mut l_sq = 0.0_f64;
    let mut r_sq = 0.0_f64;
    let mut lr_dot = 0.0_f64;
    let mut mono = Vec::with_capacity(n);

    for i in 0..n {
        let l = f64::from(left[i]);
        let r = f64::from(right[i]);
        let m = 0.5 * (l + r);
        let s = 0.5 * (l - r);
        mono.push(m);
        mid_sq += m * m;
        side_sq += s * s;
        l_sq += l * l;
        r_sq += r * r;
        lr_dot += l * r;
    }
    let inv_n = 1.0 / (n as f64);
    let mid_rms = (mid_sq * inv_n).sqrt() + 1e-12;
    let side_rms = (side_sq * inv_n).sqrt();
    let stereo_width = round_n((side_rms / (mid_rms + side_rms + 1e-12) * 2.0).min(1.5), 3);

    let corr_denom = ((l_sq * inv_n) * (r_sq * inv_n)).sqrt() + 1e-12;
    let stereo_correlation = round_n(((lr_dot * inv_n) / corr_denom).clamp(-1.0, 1.0), 3);

    let overall_rms = (0.5 * (l_sq + r_sq) * inv_n).sqrt();
    let rms_dbfs = db_floor(overall_rms, -90.0);
    let crest_factor_db = round_n((sample_peak_dbfs - rms_dbfs).max(0.0), 2);
    let plr_db = round_n((true_peak_dbtp - int_lufs).max(0.0), 2);

    // 5. 6-Band Frequency Energy Balance
    let bands = compute_six_bands_welch(&mono, sr);

    // 6. Actionable Mix Diagnostics (exact thresholds matching mix_analyzer.py)
    let mut diagnostics = Vec::new();
    if clipping_events > 0 || true_peak_dbtp > -0.2 {
        diagnostics.push(format!(
            "True peak reaches {true_peak_dbtp:.1} dBTP ({clipping_events} clipping events) — engage Master Limiter at -1.0 dBTP ceiling."
        ));
    }
    if int_lufs < -20.0 {
        diagnostics.push(format!(
            "Mix is quiet at {int_lufs:.1} LUFS — consider +{:.1} dB master gain or -14 LUFS normalization.",
            -14.0 - int_lufs
        ));
    } else if int_lufs > -7.5 {
        diagnostics.push(format!(
            "Mix is very hot ({int_lufs:.1} LUFS, dynamic range {plr_db:.1} dB) — back off limiter threshold to preserve punch."
        ));
    }

    if stereo_correlation < 0.15 {
        diagnostics.push(format!(
            "Low stereo phase correlation ({stereo_correlation:.2}) — check stereo wideners or chorus for mono phase cancellation."
        ));
    } else if stereo_width < 0.08 {
        diagnostics.push(
            "Mix is nearly mono — try panning instruments or adding subtle stereo chorus/reverb sends for width."
                .to_string(),
        );
    }

    if bands.low_mid.pct > 30.0 {
        diagnostics.push(format!(
            "Low-mid buildup around 250-500 Hz ({:.0}% energy) — cut 2-3 dB around 300 Hz on pads/guitars for clarity.",
            bands.low_mid.pct
        ));
    }
    if bands.sub.pct > 28.0 {
        diagnostics.push(format!(
            "Heavy sub energy below 60 Hz ({:.0}%) — high-pass non-bass tracks at 80-120 Hz.",
            bands.sub.pct
        ));
    }
    if bands.presence.pct > 26.0 {
        diagnostics.push(format!(
            "Bright/harsh upper-mids in 2-6 kHz ({:.0}%) — tame 3-4 kHz or apply de-esser.",
            bands.presence.pct
        ));
    }
    if bands.air.pct < 1.2 && bands.presence.pct < 4.0 {
        diagnostics.push(
            "Top-end air (6-18 kHz) is dark — add a gentle +1.5 to +2.5 dB high shelf on vocals or master bus."
                .to_string(),
        );
    }

    // Per-bus relative balance diagnostics
    if let Some(stems) = bus_stems {
        let mut vocals_db: Option<f64> = None;
        let mut drums_db: Option<f64> = None;
        let mut bass_db: Option<f64> = None;
        for &(name, sl, sr_buf) in stems {
            let m = sl.len().min(sr_buf.len());
            if m == 0 {
                continue;
            }
            let mut sq = 0.0_f64;
            for i in 0..m {
                let a = f64::from(sl[i]);
                let b = f64::from(sr_buf[i]);
                sq += 0.5 * (a * a + b * b);
            }
            let rms = (sq / (m as f64)).sqrt();
            if rms > 1e-5 {
                let db = db_floor(rms, -90.0);
                match name {
                    "vocals" => vocals_db = Some(db),
                    "drums" => drums_db = Some(db),
                    "bass" => bass_db = Some(db),
                    _ => {}
                }
            }
        }
        if let (Some(v), Some(d)) = (vocals_db, drums_db) {
            let diff = v - d;
            if diff < -3.5 {
                diagnostics.push(format!(
                    "Vocals sit {:.1} dB below drums — boost vocal track or carve 2-3 kHz in instruments.",
                    diff.abs()
                ));
            } else if diff > 5.5 {
                diagnostics.push(format!(
                    "Vocals sit {diff:.1} dB above drums — lower vocal fader slightly so rhythm punches through."
                ));
            }
        }
        if let (Some(b), Some(d)) = (bass_db, drums_db) {
            let diff_bd = b - d;
            if diff_bd > 5.0 {
                diagnostics.push(format!(
                    "Bass bus is {diff_bd:.1} dB louder than drums — tighten bass level for balanced low-end."
                ));
            }
        }
    }

    if diagnostics.is_empty() {
        diagnostics.push(format!(
            "Balanced stereo studio mix ({int_lufs:.1} LUFS, {true_peak_dbtp:.1} dBTP true peak, {plr_db:.1} dB dynamic range)."
        ));
    }

    MixAnalysis {
        duration_s: round_n(dur_s, 3),
        is_silent: false,
        integrated_lufs: int_lufs,
        short_term_max_lufs: short_term_max,
        momentary_max_lufs: momentary_max,
        true_peak_dbtp,
        sample_peak_dbfs,
        clipping_events,
        stereo_width,
        stereo_correlation,
        dynamic_range_db: plr_db,
        crest_factor_db,
        bands,
        diagnostics,
    }
}

// ===========================================================================
// 5. Auto-Fix Mix Doctor (1:1 port of `python/dsp/mix_fixer.py`)
// ===========================================================================

fn get_param_f64(params: &Map<String, Value>, key: &str, default: f64) -> f64 {
    params
        .get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(default)
}

fn ensure_master_fx<'a>(
    project: &'a mut ProjectState,
    fx_type: &str,
    default_id: &str,
    default_params: &[(&str, f64)],
) -> &'a mut FXModule {
    if let Some(pos) = project.master_fx.iter().position(|m| m.fx_type == fx_type) {
        project.master_fx[pos].enabled = true;
        return &mut project.master_fx[pos];
    }
    let mut params = Map::new();
    for &(k, v) in default_params {
        params.insert(k.to_string(), Value::from(v));
    }
    project.master_fx.push(FXModule {
        id: default_id.to_string(),
        fx_type: fx_type.to_string(),
        enabled: true,
        params,
    });
    let last = project.master_fx.len() - 1;
    &mut project.master_fx[last]
}

fn ensure_track_eq(track: &mut Track) -> &mut FXModule {
    if let Some(pos) = track.fx.iter().position(|m| m.fx_type == "eq") {
        track.fx[pos].enabled = true;
        return &mut track.fx[pos];
    }
    let mut params = Map::new();
    params.insert("hpf_freq".into(), Value::from(30.0));
    params.insert("low_gain_db".into(), Value::from(0.0));
    params.insert("low_mid_freq".into(), Value::from(310.0));
    params.insert("low_mid_gain_db".into(), Value::from(0.0));
    params.insert("high_mid_freq".into(), Value::from(2800.0));
    params.insert("high_mid_gain_db".into(), Value::from(0.0));
    params.insert("high_gain_db".into(), Value::from(0.0));
    track.fx.insert(
        0,
        FXModule {
            id: new_id("fx"),
            fx_type: "eq".to_string(),
            enabled: true,
            params,
        },
    );
    &mut track.fx[0]
}

/// Non-destructively compute and apply Mix Doctor fixes to a cloned `ProjectState` based on
/// a `MixAnalysis` report. Never mutates `project` in place.
#[must_use]
pub fn compute_and_apply_mix_fixes(
    project: &ProjectState,
    analysis: &MixAnalysis,
) -> (ProjectState, Vec<MixFixRecord>) {
    let mut fixed = project.clone();
    let mut applied = Vec::new();

    if analysis.is_silent {
        return (fixed, applied);
    }

    let diags_lower = analysis
        .diagnostics
        .iter()
        .map(|d| d.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join(" | ");

    // 1. Clipping / True Peak Safety
    if analysis.clipping_events > 0 || analysis.true_peak_dbtp > -0.25 {
        let lim = ensure_master_fx(
            &mut fixed,
            "limiter",
            "fx_master_lim",
            &[
                ("ceiling_db", -1.0),
                ("threshold_db", -2.0),
                ("release_ms", 85.0),
            ],
        );
        lim.params.insert("ceiling_db".into(), Value::from(-1.0));
        let cur_thr = get_param_f64(&lim.params, "threshold_db", -2.0);
        lim.params
            .insert("threshold_db".into(), Value::from(cur_thr.min(-1.5)));
        if fixed.transport.master_volume > 0.94 {
            fixed.transport.master_volume =
                round_n((fixed.transport.master_volume * 0.88).max(0.82), 3);
        }
        applied.push(MixFixRecord {
            id: "true_peak".to_string(),
            title: "Eliminated Clipping / True Peak Overs".to_string(),
            detail: "Engaged Master Brickwall Limiter at -1.0 dBTP ceiling and trimmed excess master gain.".to_string(),
        });
    }

    // 2. Loudness Headroom (Too Quiet or Too Hot)
    if analysis.integrated_lufs < -20.0 {
        fixed.transport.master_volume =
            round_n((fixed.transport.master_volume * 1.28).min(1.30), 3);
        let lim = ensure_master_fx(
            &mut fixed,
            "limiter",
            "fx_master_lim",
            &[
                ("ceiling_db", -1.0),
                ("threshold_db", -3.0),
                ("release_ms", 85.0),
            ],
        );
        let cur_thr = get_param_f64(&lim.params, "threshold_db", -2.5);
        lim.params
            .insert("threshold_db".into(), Value::from(cur_thr.min(-3.5)));
        applied.push(MixFixRecord {
            id: "loudness_lift".to_string(),
            title: "Lifted Quiet Mix Headroom".to_string(),
            detail: format!(
                "Raised master gain toward studio loudness (was {:.1} LUFS) with true-peak limiter protection.",
                analysis.integrated_lufs
            ),
        });
    } else if analysis.integrated_lufs > -7.5 {
        fixed.transport.master_volume =
            round_n((fixed.transport.master_volume * 0.80).max(0.55), 3);
        let lim = ensure_master_fx(
            &mut fixed,
            "limiter",
            "fx_master_lim",
            &[
                ("ceiling_db", -1.0),
                ("threshold_db", -1.5),
                ("release_ms", 95.0),
            ],
        );
        lim.params.insert("threshold_db".into(), Value::from(-1.5));
        applied.push(MixFixRecord {
            id: "loudness_tame".to_string(),
            title: "Restored Dynamic Headroom".to_string(),
            detail: format!(
                "Backed off hot master level (was {:.1} LUFS) and relaxed limiter threshold.",
                analysis.integrated_lufs
            ),
        });
    }

    // 3. Low-Mid Mud Cleanup (250-500 Hz)
    if analysis.bands.low_mid.pct > 30.0 {
        let eq = ensure_master_fx(
            &mut fixed,
            "eq",
            "fx_master_eq",
            &[
                ("hpf_freq", 30.0),
                ("low_gain_db", 0.0),
                ("low_mid_freq", 310.0),
                ("low_mid_gain_db", 0.0),
                ("high_mid_freq", 2800.0),
                ("high_mid_gain_db", 0.0),
                ("high_gain_db", 0.0),
            ],
        );
        let cur_lm = get_param_f64(&eq.params, "low_mid_gain_db", 0.0);
        eq.params.insert("low_mid_freq".into(), Value::from(310.0));
        eq.params.insert(
            "low_mid_gain_db".into(),
            Value::from(round_n((cur_lm - 2.8).max(-6.0), 2)),
        );

        let mut touched = 0_usize;
        for trk in &mut fixed.tracks {
            if !trk.mute && trk.bus == "instruments" {
                let teq = ensure_track_eq(trk);
                let c_t = get_param_f64(&teq.params, "low_mid_gain_db", 0.0);
                if c_t > -4.5 {
                    let freq = get_param_f64(&teq.params, "low_mid_freq", 310.0);
                    teq.params.insert("low_mid_freq".into(), Value::from(freq));
                    teq.params.insert(
                        "low_mid_gain_db".into(),
                        Value::from(round_n((c_t - 1.8).max(-4.8), 2)),
                    );
                    touched += 1;
                }
            }
        }
        applied.push(MixFixRecord {
            id: "low_mid_mud".to_string(),
            title: "Cleared Low-Mid Mud (250–500 Hz)".to_string(),
            detail: format!(
                "Cut 2.8 dB at 310 Hz on Master EQ and cleaned low-mids on {touched} instrument track(s) (was {:.0}%).",
                analysis.bands.low_mid.pct
            ),
        });
    }

    // 4. Heavy Sub Rumble (< 60 Hz)
    if analysis.bands.sub.pct > 28.0 {
        let eq = ensure_master_fx(&mut fixed, "eq", "fx_master_eq", &[("hpf_freq", 34.0)]);
        let cur_hpf = get_param_f64(&eq.params, "hpf_freq", 28.0);
        eq.params
            .insert("hpf_freq".into(), Value::from(cur_hpf.max(34.0)));
        for trk in &mut fixed.tracks {
            if !trk.mute && trk.bus != "bass" && trk.bus != "drums" {
                let teq = ensure_track_eq(trk);
                let t_hpf = get_param_f64(&teq.params, "hpf_freq", 30.0);
                teq.params
                    .insert("hpf_freq".into(), Value::from(t_hpf.max(95.0)));
            }
        }
        applied.push(MixFixRecord {
            id: "sub_cleanup".to_string(),
            title: "Tightened Sub-Bass (< 60 Hz)".to_string(),
            detail: format!(
                "High-passed non-bass tracks at 95 Hz and tightened Master HPF to 34 Hz (sub was {:.0}%).",
                analysis.bands.sub.pct
            ),
        });
    }

    // 5. Harsh Presence (2-6 kHz)
    if analysis.bands.presence.pct > 26.0 {
        let eq = ensure_master_fx(
            &mut fixed,
            "eq",
            "fx_master_eq",
            &[("high_mid_freq", 3200.0), ("high_mid_gain_db", 0.0)],
        );
        let cur_hm = get_param_f64(&eq.params, "high_mid_gain_db", 0.0);
        eq.params
            .insert("high_mid_freq".into(), Value::from(3200.0));
        eq.params.insert(
            "high_mid_gain_db".into(),
            Value::from(round_n((cur_hm - 2.2).max(-5.0), 2)),
        );
        applied.push(MixFixRecord {
            id: "presence_tame".to_string(),
            title: "Smoothed Harsh Upper-Mids (2–6 kHz)".to_string(),
            detail: format!(
                "Dipped 2.2 dB around 3.2 kHz on Master EQ to ease listener fatigue (was {:.0}%).",
                analysis.bands.presence.pct
            ),
        });
    }

    // 6. Dark Top-End Air (6-18 kHz)
    if analysis.bands.air.pct < 1.2 && analysis.bands.presence.pct < 4.5 {
        let eq = ensure_master_fx(
            &mut fixed,
            "eq",
            "fx_master_eq",
            &[
                ("hpf_freq", 28.0),
                ("high_mid_freq", 2800.0),
                ("high_mid_gain_db", 0.0),
                ("high_gain_db", 0.0),
            ],
        );
        let cur_hi = get_param_f64(&eq.params, "high_gain_db", 0.0);
        let cur_hm = get_param_f64(&eq.params, "high_mid_gain_db", 0.0);
        let hm_freq = get_param_f64(&eq.params, "high_mid_freq", 2800.0);
        eq.params.insert(
            "high_gain_db".into(),
            Value::from(round_n((cur_hi + 2.4).min(5.5), 2)),
        );
        eq.params
            .insert("high_mid_freq".into(), Value::from(hm_freq));
        eq.params.insert(
            "high_mid_gain_db".into(),
            Value::from(round_n((cur_hm + 1.5).min(4.5), 2)),
        );
        applied.push(MixFixRecord {
            id: "top_end_air".to_string(),
            title: "Opened Silky Top-End Clarity & Air".to_string(),
            detail: "Added +2.4 dB high-shelf air and +1.5 dB upper-mid presence on Master EQ."
                .to_string(),
        });
    }

    // 7. Stereo Phase Correlation / Narrow Width
    if analysis.stereo_correlation < 0.15 {
        for trk in &mut fixed.tracks {
            for fx in &mut trk.fx {
                if fx.fx_type == "chorus" && fx.enabled {
                    let cur = get_param_f64(&fx.params, "mix", 0.3);
                    fx.params.insert("mix".into(), Value::from(cur.min(0.16)));
                }
            }
            if trk.send_reverb > 0.28 {
                trk.send_reverb = round_n(trk.send_reverb * 0.72, 3);
            }
        }
        applied.push(MixFixRecord {
            id: "stereo_phase".to_string(),
            title: "Fixed Stereo Phase Correlation".to_string(),
            detail: format!(
                "Tamed heavy chorus/reverb width to protect mono compatibility (correlation was {:.2}).",
                analysis.stereo_correlation
            ),
        });
    } else if analysis.stereo_width < 0.08 {
        let melodic_count = fixed
            .tracks
            .iter()
            .filter(|t| !t.mute && t.bus != "bass" && t.bus != "drums")
            .count();
        let mut melodic_idx = 0_usize;
        for trk in &mut fixed.tracks {
            if !trk.mute && trk.bus != "bass" && trk.bus != "drums" {
                if trk.pan.abs() < 0.05 && melodic_count > 1 {
                    trk.pan = if melodic_idx.is_multiple_of(2) {
                        -0.24
                    } else {
                        0.24
                    };
                }
                if trk.send_reverb < 0.14 {
                    trk.send_reverb = 0.16;
                }
                melodic_idx += 1;
            }
        }
        applied.push(MixFixRecord {
            id: "stereo_width".to_string(),
            title: "Widened Narrow Stereo Stage".to_string(),
            detail: "Gently panned melodic tracks symmetrically and added subtle room reverb depth."
                .to_string(),
        });
    }

    // 8. Bus Balance Diagnostics
    if diags_lower.contains("bass bus is") && diags_lower.contains("louder than drums") {
        for trk in &mut fixed.tracks {
            if !trk.mute && trk.bus == "bass" {
                trk.volume = round_n((trk.volume * 0.85).max(0.25), 3);
            } else if !trk.mute && trk.bus == "drums" {
                trk.volume = round_n((trk.volume * 1.14).min(1.35), 3);
            }
        }
        applied.push(MixFixRecord {
            id: "bass_drum_balance".to_string(),
            title: "Balanced Bass & Drums Low-End".to_string(),
            detail: "Tightened bass bus tracks (-15%) and gently lifted drums (+14%) for cleaner punch."
                .to_string(),
        });
    }

    if diags_lower.contains("vocals sit") && diags_lower.contains("below drums") {
        for trk in &mut fixed.tracks {
            if !trk.mute && trk.bus == "vocals" {
                trk.volume = round_n((trk.volume * 1.18).min(1.40), 3);
                let teq = ensure_track_eq(trk);
                teq.params
                    .insert("high_mid_freq".into(), Value::from(3000.0));
                let cur = get_param_f64(&teq.params, "high_mid_gain_db", 0.0);
                teq.params.insert(
                    "high_mid_gain_db".into(),
                    Value::from(round_n((cur + 2.0).min(5.0), 2)),
                );
            }
        }
        applied.push(MixFixRecord {
            id: "vocal_lift".to_string(),
            title: "Brought Vocals Forward Over Drums".to_string(),
            detail: "Lifted vocal bus volume (+18%) and added +2.0 dB presence clarity at 3 kHz."
                .to_string(),
        });
    }

    (fixed, applied)
}
