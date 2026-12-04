//! Complete real-time zero-allocation Track / Bus / Master FX Chain (`FxChain`, `FxProcessor`).
//!
//! Supports all Virgo FX types:
//! - `eq`: 5-band (HPF + low shelf + low-mid bell + high-mid bell + high shelf) RBJ parametric EQ
//! - `compressor`: soft-knee stereo-linked compressor with optional external sidechain key
//! - `reverb`: stereo 8-comb / 4-allpass Freeverb/FDN with predelay, damping, and style presets
//! - `delay`: tempo-synced stereo ping-pong delay with feedback damping filter
//! - `saturation`: warm tape / tube amp / crunch / soft clip drive + tone lowpass
//! - `chorus`: modulated stereo delay line + Mid/Side width
//! - `limiter`: lookahead 4x true-peak brickwall limiter with exact PDC `latency_samples()`
//! - `filter`: resonant Cytomic TPT State-Variable Filter (LP / HP / BP / Notch)
//! - `deesser`: split-band sibilance suppressor
//! - `stereo_widener`: Mid/Side stereo width with optional bass-mono crossover.

use std::f64::consts::{PI, SQRT_2};

use serde_json::{Map, Value};
use virgo_model::FXModule;

use crate::biquad::{BiquadCoeffs, StereoBiquad, StereoSvf, SvfMode};
use crate::{db_to_linear, linear_to_db};

fn param_f64(params: &Map<String, Value>, key: &str, default: f64) -> f64 {
    params
        .get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(default)
}

fn param_bool(params: &Map<String, Value>, key: &str, default: bool) -> bool {
    params
        .get(key)
        .and_then(Value::as_bool)
        .unwrap_or(default)
}

fn param_str<'a>(params: &'a Map<String, Value>, key: &str, default: &'a str) -> &'a str {
    params.get(key).and_then(Value::as_str).unwrap_or(default)
}

// ===========================================================================
// 1. Parametric / 5-Band EQ
// ===========================================================================

#[derive(Debug, Clone)]
struct EqDsp {
    sr: f64,
    hpf_enabled: bool,
    low_enabled: bool,
    lm_enabled: bool,
    hm_enabled: bool,
    high_enabled: bool,
    hpf: StereoBiquad,
    low: StereoBiquad,
    low_mid: StereoBiquad,
    high_mid: StereoBiquad,
    high: StereoBiquad,
}

impl EqDsp {
    fn new(sr: f64) -> Self {
        Self {
            sr,
            hpf_enabled: false,
            low_enabled: false,
            lm_enabled: false,
            hm_enabled: false,
            high_enabled: false,
            hpf: StereoBiquad::default(),
            low: StereoBiquad::default(),
            low_mid: StereoBiquad::default(),
            high_mid: StereoBiquad::default(),
            high: StereoBiquad::default(),
        }
    }

    fn update(&mut self, params: &Map<String, Value>) {
        let hpf_freq = param_f64(params, "hpf_freq", 28.0);
        self.hpf_enabled = hpf_freq > 22.0;
        if self.hpf_enabled {
            self.hpf
                .set_coeffs(BiquadCoeffs::highpass(hpf_freq, self.sr, 1.0 / SQRT_2));
        }

        let low_freq = param_f64(params, "low_freq", 110.0);
        let low_db = param_f64(params, "low_gain_db", 0.0);
        self.low_enabled = low_db.abs() > 0.05;
        if self.low_enabled {
            self.low.set_coeffs(BiquadCoeffs::lowshelf(
                low_freq,
                self.sr,
                1.0 / SQRT_2,
                low_db,
            ));
        }

        // Supports both 5-band (low_mid / high_mid) and 3-band (mid_freq / mid_gain_db) keys
        let lm_freq = param_f64(params, "low_mid_freq", param_f64(params, "mid_freq", 320.0));
        let lm_db = param_f64(
            params,
            "low_mid_gain_db",
            param_f64(params, "mid_gain_db", 0.0),
        );
        let lm_q = param_f64(params, "low_mid_q", param_f64(params, "mid_q", 1.1));
        self.lm_enabled = lm_db.abs() > 0.05;
        if self.lm_enabled {
            self.low_mid
                .set_coeffs(BiquadCoeffs::peaking(lm_freq, self.sr, lm_q, lm_db));
        }

        let hm_freq = param_f64(params, "high_mid_freq", 2600.0);
        let hm_db = param_f64(params, "high_mid_gain_db", 0.0);
        let hm_q = param_f64(params, "high_mid_q", 1.1);
        self.hm_enabled = hm_db.abs() > 0.05;
        if self.hm_enabled {
            self.high_mid
                .set_coeffs(BiquadCoeffs::peaking(hm_freq, self.sr, hm_q, hm_db));
        }

        let high_freq = param_f64(params, "high_freq", 8200.0);
        let hi_db = param_f64(params, "high_gain_db", 0.0);
        self.high_enabled = hi_db.abs() > 0.05;
        if self.high_enabled {
            self.high.set_coeffs(BiquadCoeffs::highshelf(
                high_freq,
                self.sr,
                1.0 / SQRT_2,
                hi_db,
            ));
        }
    }

    fn reset(&mut self) {
        self.hpf.reset();
        self.low.reset();
        self.low_mid.reset();
        self.high_mid.reset();
        self.high.reset();
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        let n = left.len().min(right.len());
        let dry_g = 1.0 - mix;
        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let (mut wl, mut wr) = (dl, dr);
            if self.hpf_enabled {
                (wl, wr) = self.hpf.process_frame(wl, wr);
            }
            if self.low_enabled {
                (wl, wr) = self.low.process_frame(wl, wr);
            }
            if self.lm_enabled {
                (wl, wr) = self.low_mid.process_frame(wl, wr);
            }
            if self.hm_enabled {
                (wl, wr) = self.high_mid.process_frame(wl, wr);
            }
            if self.high_enabled {
                (wl, wr) = self.high.process_frame(wl, wr);
            }
            left[i] = dl * dry_g + wl * mix;
            right[i] = dr * dry_g + wr * mix;
        }
    }
}

// ===========================================================================
// 2. Soft-Knee Stereo Compressor (with optional External Sidechain)
// ===========================================================================

#[derive(Debug, Clone)]
struct CompressorDsp {
    sr: f64,
    threshold_db: f64,
    ratio: f64,
    knee_db: f64,
    att_coeff: f64,
    rel_coeff: f64,
    makeup_lin: f64,
    sidechain_amount: f64,
    gr_db: f64,
}

impl CompressorDsp {
    fn new(sr: f64) -> Self {
        let mut c = Self {
            sr,
            threshold_db: -16.0,
            ratio: 3.5,
            knee_db: 4.0,
            att_coeff: 0.99,
            rel_coeff: 0.999,
            makeup_lin: 1.0,
            sidechain_amount: 1.0,
            gr_db: 0.0,
        };
        c.update(&Map::new());
        c
    }

    fn update(&mut self, params: &Map<String, Value>) {
        self.threshold_db = param_f64(params, "threshold_db", -16.0).clamp(-60.0, 0.0);
        self.ratio = param_f64(params, "ratio", 3.5).clamp(1.0, 24.0);
        self.knee_db = param_f64(params, "knee_db", 4.0).clamp(0.0, 24.0);
        let attack_ms = param_f64(params, "attack_ms", 12.0).clamp(0.2, 250.0);
        let release_ms = param_f64(params, "release_ms", 140.0).clamp(5.0, 2000.0);
        let makeup_db = param_f64(params, "makeup_db", 0.0).clamp(-12.0, 24.0);
        self.sidechain_amount = param_f64(params, "sidechain_amount", 1.0).clamp(0.0, 1.0);

        self.att_coeff = (-1.0 / (attack_ms * 0.001 * self.sr)).exp();
        self.rel_coeff = (-1.0 / (release_ms * 0.001 * self.sr)).exp();
        self.makeup_lin = db_to_linear(makeup_db);
    }

    fn reset(&mut self) {
        self.gr_db = 0.0;
    }

    fn process(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        sidechain: Option<(&[f32], &[f32])>,
        mix: f32,
    ) {
        let n = left.len().min(right.len());
        let slope = 1.0 - 1.0 / self.ratio;
        let half_knee = self.knee_db * 0.5;
        let dry_g = 1.0 - mix;

        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let det = if let Some((sc_l, sc_r)) = sidechain {
                let sl = sc_l.get(i).copied().unwrap_or(0.0).abs();
                let sr = sc_r.get(i).copied().unwrap_or(0.0).abs();
                f64::from(sl.max(sr)) * self.sidechain_amount
                    + f64::from(dl.abs().max(dr.abs())) * (1.0 - self.sidechain_amount)
            } else {
                f64::from(dl.abs().max(dr.abs()))
            };

            let level_db = linear_to_db(det.max(1e-7));
            let over = level_db - self.threshold_db;
            let gr_target = if self.knee_db > 0.01 && over > -half_knee && over < half_knee {
                let x = over + half_knee;
                slope * (x * x) / (2.0 * self.knee_db)
            } else if over >= half_knee {
                over * slope
            } else {
                0.0
            };

            let coeff = if gr_target > self.gr_db {
                self.att_coeff
            } else {
                self.rel_coeff
            };
            self.gr_db = coeff * self.gr_db + (1.0 - coeff) * gr_target;
            let gain = (db_to_linear(-self.gr_db) * self.makeup_lin) as f32;

            left[i] = dl * dry_g + (dl * gain) * mix;
            right[i] = dr * dry_g + (dr * gain) * mix;
        }
    }
}

// ===========================================================================
// 3. Saturation (Warm Tape / Tube Amp / Crunch / Soft Clip)
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SatMode {
    WarmTape,
    TubeAmp,
    Crunch,
    SoftClip,
}

#[derive(Debug, Clone)]
struct SaturationDsp {
    sr: f64,
    drive: f32,
    mode: SatMode,
    tone_lpf: StereoBiquad,
}

impl SaturationDsp {
    fn new(sr: f64) -> Self {
        let mut s = Self {
            sr,
            drive: 0.25,
            mode: SatMode::WarmTape,
            tone_lpf: StereoBiquad::default(),
        };
        s.update(&Map::new());
        s
    }

    fn update(&mut self, params: &Map<String, Value>) {
        self.drive = param_f64(params, "drive", 0.25).clamp(0.0, 1.0) as f32;
        let tone = param_f64(params, "tone", 0.65).clamp(0.0, 1.0);
        self.mode = match param_str(params, "mode", "warm_tape")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "tube_amp" | "tube" => SatMode::TubeAmp,
            "crunch" | "overdrive" => SatMode::Crunch,
            "soft_clip" | "soft" => SatMode::SoftClip,
            _ => SatMode::WarmTape,
        };
        let lp_freq = 1600.0 + tone * 14_500.0;
        self.tone_lpf
            .set_coeffs(BiquadCoeffs::lowpass(lp_freq, self.sr, 1.0 / SQRT_2));
    }

    fn reset(&mut self) {
        self.tone_lpf.reset();
    }

    #[inline]
    fn shape(x: f32, drive: f32, pre: f32, tape_norm: f32, mode: SatMode) -> f32 {
        let s = x * pre;
        match mode {
            SatMode::TubeAmp => {
                let wet = (s + 0.18 * s * s).tanh() - 0.06 * s.tanh();
                wet / (1.0 + 0.35 * drive)
            }
            SatMode::Crunch => (s * 1.4).atan() * (2.0 / std::f32::consts::PI),
            SatMode::SoftClip => {
                let c = s.clamp(-1.0, 1.0);
                c - (c * c * c) / 3.0
            }
            SatMode::WarmTape => s.tanh() / tape_norm,
        }
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        if self.drive < 0.005 || mix < 0.005 {
            return;
        }
        let n = left.len().min(right.len());
        let pre = 1.0 + self.drive * if self.mode == SatMode::Crunch { 5.5 } else { 3.2 };
        let tape_norm = (pre * 0.65).tanh().max(0.6);
        let dry_g = 1.0 - mix;
        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let wl = Self::shape(dl, self.drive, pre, tape_norm, self.mode);
            let wr = Self::shape(dr, self.drive, pre, tape_norm, self.mode);
            let (fl, fr) = self.tone_lpf.process_frame(wl, wr);
            left[i] = dl * dry_g + fl * mix;
            right[i] = dr * dry_g + fr * mix;
        }
    }
}

// ===========================================================================
// 4. Stereo Modulated Chorus
// ===========================================================================

#[derive(Debug, Clone)]
struct ChorusDsp {
    sr: f64,
    rate_hz: f64,
    depth_ms: f64,
    stereo_width: f32,
    phase: f64,
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    write_pos: usize,
}

impl ChorusDsp {
    fn new(sr: f64) -> Self {
        let max_delay = ((0.080 * sr).ceil() as usize).max(256);
        Self {
            sr,
            rate_hz: 1.1,
            depth_ms: 4.5,
            stereo_width: 1.3,
            phase: 0.0,
            buf_l: vec![0.0; max_delay],
            buf_r: vec![0.0; max_delay],
            write_pos: 0,
        }
    }

    fn update(&mut self, params: &Map<String, Value>) {
        self.rate_hz = param_f64(params, "rate_hz", 1.1).clamp(0.05, 12.0);
        self.depth_ms = param_f64(params, "depth_ms", 4.5).clamp(0.1, 20.0);
        self.stereo_width = param_f64(params, "stereo_width", 1.3).clamp(0.0, 2.0) as f32;
    }

    fn reset(&mut self) {
        self.buf_l.fill(0.0);
        self.buf_r.fill(0.0);
        self.write_pos = 0;
        self.phase = 0.0;
    }

    #[inline]
    fn read_frac(buf: &[f32], write_pos: usize, delay_samples: f64) -> f32 {
        let len = buf.len();
        let d = delay_samples.clamp(1.0, (len.saturating_sub(2)) as f64);
        let mut r = (write_pos as f64) - d;
        while r < 0.0 {
            r += len as f64;
        }
        let i0 = (r.floor() as usize) % len;
        let i1 = (i0 + 1) % len;
        let frac = (r - r.floor()) as f32;
        buf[i0] * (1.0 - frac) + buf[i1] * frac
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        let n = left.len().min(right.len());
        let len = self.buf_l.len();
        if len < 4 {
            return;
        }
        let base_delay = 0.012 * self.sr;
        let mod_amp = (self.depth_ms * 0.001 * self.sr).min(base_delay - 2.0).max(0.5);
        let phase_inc = 2.0 * PI * self.rate_hz / self.sr;
        let dry_g = 1.0 - mix;

        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            self.buf_l[self.write_pos] = dl;
            self.buf_r[self.write_pos] = dr;

            let d_l = base_delay + mod_amp * self.phase.sin();
            let d_r = base_delay + mod_amp * (self.phase + PI * 0.6).sin();
            let wet_l = Self::read_frac(&self.buf_l, self.write_pos, d_l);
            let wet_r = Self::read_frac(&self.buf_r, self.write_pos, d_r);

            let out_l = dl * dry_g + wet_l * mix;
            let out_r = dr * dry_g + wet_r * mix;

            // Mid/Side stereo width matching fx_engine.py
            let mid = 0.5 * (out_l + out_r);
            let side = 0.5 * (out_l - out_r) * self.stereo_width;
            left[i] = mid + side;
            right[i] = mid - side;

            self.write_pos = (self.write_pos + 1) % len;
            self.phase = (self.phase + phase_inc).rem_euclid(2.0 * PI);
        }
    }
}

// ===========================================================================
// 5. Tempo-Synced Stereo Ping-Pong Delay
// ===========================================================================

#[derive(Debug, Clone)]
struct DelayDsp {
    sr: f64,
    bpm: f64,
    division_beats: f64,
    custom_delay_ms: Option<f64>,
    delay_samples: usize,
    feedback: f32,
    ping_pong: bool,
    filter: StereoBiquad,
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    write_pos: usize,
}

impl DelayDsp {
    fn new(sr: f64, bpm: f64) -> Self {
        let max_len = ((4.0 * sr).ceil() as usize).max(4096);
        let mut d = Self {
            sr,
            bpm: bpm.max(20.0),
            division_beats: 0.75,
            custom_delay_ms: None,
            delay_samples: (0.375 * sr) as usize,
            feedback: 0.35,
            ping_pong: true,
            filter: StereoBiquad::new(BiquadCoeffs::lowpass(4200.0, sr, 1.0 / SQRT_2)),
            buf_l: vec![0.0; max_len],
            buf_r: vec![0.0; max_len],
            write_pos: 0,
        };
        d.recompute_delay_len();
        d
    }

    fn recompute_delay_len(&mut self) {
        let delay_s = if let Some(ms) = self.custom_delay_ms {
            (ms * 0.001).clamp(0.005, 3.9)
        } else {
            (self.division_beats * (60.0 / self.bpm.max(20.0))).clamp(0.01, 3.9)
        };
        self.delay_samples =
            ((delay_s * self.sr).round() as usize).clamp(1, self.buf_l.len().saturating_sub(1));
    }

    fn set_bpm(&mut self, bpm: f64) {
        self.bpm = bpm.clamp(20.0, 300.0);
        self.recompute_delay_len();
    }

    fn update(&mut self, params: &Map<String, Value>, bpm: f64) {
        self.bpm = bpm.clamp(20.0, 300.0);
        if let Some(ms) = params.get("delay_ms").and_then(Value::as_f64) {
            self.custom_delay_ms = Some(ms);
        } else {
            self.custom_delay_ms = None;
            let div = param_str(params, "division", "1/8D");
            self.division_beats = match div {
                "1/2" => 2.0,
                "1/4" => 1.0,
                "1/4T" => 2.0 / 3.0,
                "1/8" => 0.5,
                "1/8D" => 0.75,
                "1/16" => 0.25,
                _ => 0.75,
            };
        }
        self.feedback = param_f64(params, "feedback", 0.35).clamp(0.0, 0.90) as f32;
        self.ping_pong = param_bool(params, "ping_pong", true);
        let filter_hz = param_f64(params, "filter_hz", 4200.0);
        self.filter
            .set_coeffs(BiquadCoeffs::lowpass(filter_hz, self.sr, 1.0 / SQRT_2));
        self.recompute_delay_len();
    }

    fn reset(&mut self) {
        self.buf_l.fill(0.0);
        self.buf_r.fill(0.0);
        self.write_pos = 0;
        self.filter.reset();
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        let n = left.len().min(right.len());
        let len = self.buf_l.len();
        if len < 2 {
            return;
        }
        let dry_g = 1.0 - mix;
        let fb = self.feedback;
        let d = self.delay_samples;

        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let read_pos = (self.write_pos + len - d) % len;
            let tap_l = self.buf_l[read_pos];
            let tap_r = self.buf_r[read_pos];
            let (fl, fr) = self.filter.process_frame(tap_l, tap_r);

            if self.ping_pong {
                // First repeat crosses stereo; subsequent repeats bounce L <-> R
                self.buf_l[self.write_pos] = dr + fr * fb;
                self.buf_r[self.write_pos] = dl + fl * fb;
            } else {
                self.buf_l[self.write_pos] = dl + fl * fb;
                self.buf_r[self.write_pos] = dr + fr * fb;
            }

            left[i] = dl * dry_g + fl * mix;
            right[i] = dr * dry_g + fr * mix;
            self.write_pos = (self.write_pos + 1) % len;
        }
    }
}

// ===========================================================================
// 6. Stereo Freeverb / FDN Reverb (Zero-Allocation Real-Time)
// ===========================================================================

const FREEVERB_COMBS: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const FREEVERB_ALLPASS: [usize; 4] = [556, 441, 341, 225];
const STEREO_SPREAD_44K: usize = 23;

#[derive(Debug, Clone)]
struct CombFilter {
    buf: Vec<f32>,
    idx: usize,
    filter_store: f32,
    feedback: f32,
    damp1: f32,
    damp2: f32,
}

impl CombFilter {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(8)],
            idx: 0,
            filter_store: 0.0,
            feedback: 0.84,
            damp1: 0.3,
            damp2: 0.7,
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
        self.filter_store = 0.0;
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let out = self.buf[self.idx];
        self.filter_store = out * self.damp2 + self.filter_store * self.damp1;
        if self.filter_store.abs() < 1e-20 {
            self.filter_store = 0.0;
        }
        self.buf[self.idx] = input + self.filter_store * self.feedback;
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }
}

#[derive(Debug, Clone)]
struct AllpassFilter {
    buf: Vec<f32>,
    idx: usize,
}

impl AllpassFilter {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(8)],
            idx: 0,
        }
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let buf_out = self.buf[self.idx];
        let out = -input + buf_out;
        self.buf[self.idx] = input + buf_out * 0.5;
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }
}

#[derive(Debug, Clone)]
struct ReverbDsp {
    sr: f64,
    combs_l: Vec<CombFilter>,
    combs_r: Vec<CombFilter>,
    allpass_l: Vec<AllpassFilter>,
    allpass_r: Vec<AllpassFilter>,
    predelay_l: Vec<f32>,
    predelay_r: Vec<f32>,
    predelay_pos: usize,
    predelay_samples: usize,
    input_hpf: StereoBiquad,
    wet_lpf: StereoBiquad,
    shimmer: bool,
    width: f32,
}

impl ReverbDsp {
    fn new(sr: f64) -> Self {
        let scale = sr / 44_100.0;
        let spread = ((STEREO_SPREAD_44K as f64) * scale).round().max(1.0) as usize;
        let combs_l = FREEVERB_COMBS
            .iter()
            .map(|&l| CombFilter::new(((l as f64) * scale).round() as usize))
            .collect();
        let combs_r = FREEVERB_COMBS
            .iter()
            .map(|&l| CombFilter::new(((l as f64) * scale).round() as usize + spread))
            .collect();
        let allpass_l = FREEVERB_ALLPASS
            .iter()
            .map(|&l| AllpassFilter::new(((l as f64) * scale).round() as usize))
            .collect();
        let allpass_r = FREEVERB_ALLPASS
            .iter()
            .map(|&l| AllpassFilter::new(((l as f64) * scale).round() as usize + spread))
            .collect();
        let max_pre = ((0.200 * sr).ceil() as usize).max(64);
        let mut r = Self {
            sr,
            combs_l,
            combs_r,
            allpass_l,
            allpass_r,
            predelay_l: vec![0.0; max_pre],
            predelay_r: vec![0.0; max_pre],
            predelay_pos: 0,
            predelay_samples: ((0.018 * sr).round() as usize).min(max_pre - 1),
            input_hpf: StereoBiquad::new(BiquadCoeffs::highpass(140.0, sr, 1.0 / SQRT_2)),
            wet_lpf: StereoBiquad::new(BiquadCoeffs::lowpass(8500.0, sr, 1.0 / SQRT_2)),
            shimmer: false,
            width: 1.0,
        };
        r.update(&Map::new());
        r
    }

    fn update(&mut self, params: &Map<String, Value>) {
        let style = param_str(params, "style", "hall").trim().to_ascii_lowercase();
        let style_decay_mult = match style.as_str() {
            "room" => 0.65,
            "plate" => 0.90,
            "cathedral" => 1.35,
            "shimmer" => 1.15,
            _ => 1.0,
        };
        let decay_s = (param_f64(params, "decay_s", 2.2) * style_decay_mult).clamp(0.15, 12.0);
        let predelay_ms = param_f64(params, "predelay_ms", 18.0).clamp(0.0, 180.0);
        let damping = param_f64(params, "damping", 0.45).clamp(0.0, 0.95);
        self.width = param_f64(params, "width", 1.0).clamp(0.0, 1.5) as f32;
        self.shimmer = style == "shimmer";

        let max_pre = self.predelay_l.len().saturating_sub(1);
        self.predelay_samples = ((predelay_ms * 0.001 * self.sr).round() as usize).min(max_pre);

        // Exact RT60 feedback per comb line: g = 10^(-3 * L / (RT60 * fs))
        let damp1 = (damping * 0.72) as f32;
        let damp2 = 1.0 - damp1;
        for c in self.combs_l.iter_mut().chain(self.combs_r.iter_mut()) {
            let g = 10.0_f64
                .powf(-3.0 * (c.buf.len() as f64) / (decay_s * self.sr))
                .clamp(0.15, 0.985) as f32;
            c.feedback = g;
            c.damp1 = damp1;
            c.damp2 = damp2;
        }

        let mut damp_fc = (12_500.0 * (1.0 - 0.76 * damping)).max(1400.0);
        if style == "plate" || self.shimmer {
            damp_fc = (damp_fc * 1.35).min(15_000.0);
        }
        self.wet_lpf
            .set_coeffs(BiquadCoeffs::lowpass(damp_fc, self.sr, 1.0 / SQRT_2));
    }

    fn reset(&mut self) {
        for c in self.combs_l.iter_mut().chain(self.combs_r.iter_mut()) {
            c.reset();
        }
        for a in self.allpass_l.iter_mut().chain(self.allpass_r.iter_mut()) {
            a.reset();
        }
        self.predelay_l.fill(0.0);
        self.predelay_r.fill(0.0);
        self.predelay_pos = 0;
        self.input_hpf.reset();
        self.wet_lpf.reset();
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        if mix < 0.005 {
            return;
        }
        let n = left.len().min(right.len());
        let pre_len = self.predelay_l.len();
        let dry_g = 1.0 - mix;
        let wet1 = 0.5 * (self.width + 1.0);
        let wet2 = 0.5 * (1.0 - self.width);

        for i in 0..n {
            let dl = left[i];
            let dr = right[i];

            // Clean sub-140 Hz mud before entering reverb tank
            let (hp_l, hp_r) = self.input_hpf.process_frame(dl, dr);

            // Pre-delay line
            let (in_l, in_r) = if self.predelay_samples > 0 && pre_len > 1 {
                self.predelay_l[self.predelay_pos] = hp_l;
                self.predelay_r[self.predelay_pos] = hp_r;
                let r_pos = (self.predelay_pos + pre_len - self.predelay_samples) % pre_len;
                self.predelay_pos = (self.predelay_pos + 1) % pre_len;
                (self.predelay_l[r_pos], self.predelay_r[r_pos])
            } else {
                (hp_l, hp_r)
            };

            let mono_in = (in_l + in_r) * 0.018;
            let mut acc_l = 0.0_f32;
            let mut acc_r = 0.0_f32;
            for c in &mut self.combs_l {
                acc_l += c.process(mono_in + in_l * 0.008);
            }
            for c in &mut self.combs_r {
                acc_r += c.process(mono_in + in_r * 0.008);
            }
            for a in &mut self.allpass_l {
                acc_l = a.process(acc_l);
            }
            for a in &mut self.allpass_r {
                acc_r = a.process(acc_r);
            }

            if self.shimmer {
                // Subtle octave shimmer harmonic sheen from rectified upper tail
                let sh_l = (acc_l * acc_l * 2.0).clamp(-0.6, 0.6);
                let sh_r = (acc_r * acc_r * 2.0).clamp(-0.6, 0.6);
                acc_l += sh_l * 0.18;
                acc_r += sh_r * 0.18;
            }

            let (wl, wr) = self.wet_lpf.process_frame(acc_l * 1.4, acc_r * 1.4);
            let out_wl = wl * wet1 + wr * wet2;
            let out_wr = wr * wet1 + wl * wet2;

            left[i] = dl * dry_g + out_wl * mix;
            right[i] = dr * dry_g + out_wr * mix;
        }
    }
}

// ===========================================================================
// 7. Lookahead 4x True-Peak Brickwall Limiter (with exact PDC latency!)
// ===========================================================================

#[derive(Debug, Clone)]
struct LimiterDsp {
    sr: f64,
    ceiling: f64,
    pre_boost: f64,
    rel_coeff: f64,
    lookahead: usize,
    delay_l: Vec<f32>,
    delay_r: Vec<f32>,
    /// Fixed-capacity monotonic decreasing deque for O(1) amortized sliding-window max peak.
    deque_idx: Vec<u64>,
    deque_val: Vec<f64>,
    deque_head: usize,
    deque_len: usize,
    sample_counter: u64,
    write_pos: usize,
    // 4-sample history per channel for zero-alloc 4x cubic true-peak estimation
    hist_l: [f32; 4],
    hist_r: [f32; 4],
    current_gain: f64,
}

impl LimiterDsp {
    fn new(sr: f64) -> Self {
        let la = ((0.003 * sr).round() as usize).clamp(1, 512);
        let mut l = Self {
            sr,
            ceiling: db_to_linear(-1.0),
            pre_boost: 1.0,
            rel_coeff: 0.999,
            lookahead: la,
            delay_l: vec![0.0; la],
            delay_r: vec![0.0; la],
            deque_idx: vec![0; la],
            deque_val: vec![0.0; la],
            deque_head: 0,
            deque_len: 0,
            sample_counter: 0,
            write_pos: 0,
            hist_l: [0.0; 4],
            hist_r: [0.0; 4],
            current_gain: 1.0,
        };
        l.update(&Map::new());
        l
    }

    fn update(&mut self, params: &Map<String, Value>) {
        let ceiling_db = param_f64(params, "ceiling_db", -1.0).clamp(-24.0, -0.05);
        let thresh_db = param_f64(params, "threshold_db", -2.5).clamp(-36.0, 0.0);
        let release_ms = param_f64(params, "release_ms", 80.0).clamp(10.0, 1000.0);
        self.ceiling = db_to_linear(ceiling_db);
        let thresh = db_to_linear(thresh_db);
        self.pre_boost = (self.ceiling / thresh.max(1e-5)).min(3.5);
        self.rel_coeff = (-1.0 / (release_ms * 0.001 * self.sr)).exp();
    }

    fn reset(&mut self) {
        self.delay_l.fill(0.0);
        self.delay_r.fill(0.0);
        self.deque_head = 0;
        self.deque_len = 0;
        self.sample_counter = 0;
        self.write_pos = 0;
        self.hist_l = [0.0; 4];
        self.hist_r = [0.0; 4];
        self.current_gain = 1.0;
    }

    #[inline]
    fn latency_samples(&self) -> usize {
        self.lookahead
    }

    /// 4x oversampled inter-sample peak via Catmull-Rom cubic interpolation at t = 0.25, 0.5, 0.75.
    #[inline]
    fn estimate_true_peak_4x(hist: &mut [f32; 4], sample: f32) -> f64 {
        hist[0] = hist[1];
        hist[1] = hist[2];
        hist[2] = hist[3];
        hist[3] = sample;

        let y0 = f64::from(hist[0]);
        let y1 = f64::from(hist[1]);
        let y2 = f64::from(hist[2]);
        let y3 = f64::from(hist[3]);

        let mut pk = y1.abs().max(y2.abs()).max(f64::from(sample).abs());
        let c0 = y1;
        let c1 = 0.5 * (y2 - y0);
        let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
        let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
        for &t in &[0.25_f64, 0.50, 0.75] {
            let v = (((c3 * t + c2) * t + c1) * t + c0).abs();
            if v > pk {
                pk = v;
            }
        }
        pk
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        let n = left.len().min(right.len());
        let la = self.lookahead;
        if la == 0 {
            return;
        }
        let boost = self.pre_boost as f32;
        let ceil = self.ceiling;
        let ceil_f32 = ceil as f32;

        for i in 0..n {
            let in_l = left[i] * boost;
            let in_r = right[i] * boost;

            // Delayed sample emerging from lookahead buffer
            let out_l = self.delay_l[self.write_pos];
            let out_r = self.delay_r[self.write_pos];

            // Compute 4x inter-sample true peak of incoming frame
            let tp_l = Self::estimate_true_peak_4x(&mut self.hist_l, in_l);
            let tp_r = Self::estimate_true_peak_4x(&mut self.hist_r, in_r);
            let frame_tp = tp_l.max(tp_r);

            self.delay_l[self.write_pos] = in_l;
            self.delay_r[self.write_pos] = in_r;

            // O(1) amortized sliding-window maximum over the last `la` samples via monotonic deque.
            let cur_idx = self.sample_counter;
            self.sample_counter = self.sample_counter.wrapping_add(1);
            let min_valid = cur_idx.saturating_sub((la - 1) as u64);
            while self.deque_len > 0 && self.deque_idx[self.deque_head] < min_valid {
                self.deque_head += 1;
                if self.deque_head == la {
                    self.deque_head = 0;
                }
                self.deque_len -= 1;
            }
            while self.deque_len > 0 {
                let back = (self.deque_head + self.deque_len - 1) % la;
                if self.deque_val[back] <= frame_tp {
                    self.deque_len -= 1;
                } else {
                    break;
                }
            }
            let push_pos = (self.deque_head + self.deque_len) % la;
            self.deque_idx[push_pos] = cur_idx;
            self.deque_val[push_pos] = frame_tp;
            self.deque_len += 1;
            let win_max = self.deque_val[self.deque_head];

            let target_gain = if win_max > ceil {
                ceil / win_max.max(1e-8)
            } else {
                1.0
            };

            if target_gain < self.current_gain {
                // Fast attack proportional to lookahead so gain reaches target before peak exits
                let step = (self.current_gain - target_gain) / (la as f64 * 0.35).max(1.0);
                self.current_gain = (self.current_gain - step).max(target_gain);
            } else {
                self.current_gain =
                    self.rel_coeff * self.current_gain + (1.0 - self.rel_coeff) * target_gain;
            }

            let g = self.current_gain as f32;
            left[i] = (out_l * g).clamp(-ceil_f32, ceil_f32);
            right[i] = (out_r * g).clamp(-ceil_f32, ceil_f32);

            self.write_pos += 1;
            if self.write_pos >= la {
                self.write_pos = 0;
            }
        }
    }
}

// ===========================================================================
// 8. Resonant SVF Filter FX
// ===========================================================================

#[derive(Debug, Clone)]
struct FilterDsp {
    sr: f64,
    svf: StereoSvf,
}

impl FilterDsp {
    fn new(sr: f64) -> Self {
        Self {
            sr,
            svf: StereoSvf::new(2400.0, 1.0, sr, SvfMode::Lowpass),
        }
    }

    fn update(&mut self, params: &Map<String, Value>) {
        let cutoff = param_f64(params, "cutoff", param_f64(params, "freq_hz", 2400.0));
        let res = param_f64(params, "resonance", param_f64(params, "q", 1.0));
        let mode = SvfMode::from_name(param_str(params, "filter_type", "lowpass"));
        self.svf.set_params(cutoff, res, self.sr, mode);
    }

    fn reset(&mut self) {
        self.svf.reset();
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        let n = left.len().min(right.len());
        let dry_g = 1.0 - mix;
        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let (wl, wr) = self.svf.process_frame(dl, dr);
            left[i] = dl * dry_g + wl * mix;
            right[i] = dr * dry_g + wr * mix;
        }
    }
}

// ===========================================================================
// 9. Split-Band De-Esser
// ===========================================================================

#[derive(Debug, Clone)]
struct DeEsserDsp {
    sr: f64,
    amount: f64,
    thresh_lin: f64,
    hp: StereoBiquad,
    lp: StereoBiquad,
    env: f64,
    att_c: f64,
    rel_c: f64,
}

impl DeEsserDsp {
    fn new(sr: f64) -> Self {
        let mut d = Self {
            sr,
            amount: 0.35,
            thresh_lin: 0.05,
            hp: StereoBiquad::default(),
            lp: StereoBiquad::default(),
            env: 0.0,
            att_c: (-1.0 / (0.002 * sr)).exp(),
            rel_c: (-1.0 / (0.040 * sr)).exp(),
        };
        d.update(&Map::new());
        d
    }

    fn update(&mut self, params: &Map<String, Value>) {
        self.amount = param_f64(params, "amount", 0.35).clamp(0.0, 1.0);
        let center_hz = param_f64(params, "freq_hz", 6800.0).clamp(3000.0, 12_000.0);
        let lo = (center_hz * 0.7).clamp(2500.0, self.sr * 0.40);
        let hi = (center_hz * 1.4).clamp(lo + 500.0, self.sr * 0.46);
        let (hp_c, lp_c) = BiquadCoeffs::bandpass_pair(lo, hi, self.sr);
        self.hp.set_coeffs(hp_c);
        self.lp.set_coeffs(lp_c);
        self.thresh_lin = if let Some(tdb) = params.get("threshold_db").and_then(Value::as_f64) {
            db_to_linear(tdb)
        } else {
            0.06 * (1.1 - 0.7 * self.amount)
        };
    }

    fn reset(&mut self) {
        self.hp.reset();
        self.lp.reset();
        self.env = 0.0;
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        if self.amount <= 0.01 || mix < 0.005 {
            return;
        }
        let n = left.len().min(right.len());
        let dry_g = 1.0 - mix;
        let exp_pow = 0.4 + 0.5 * self.amount;
        let sub_scale = (0.85 * self.amount) as f32;

        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let (h_l, h_r) = self.hp.process_frame(dl, dr);
            let (sib_l, sib_r) = self.lp.process_frame(h_l, h_r);
            let det = f64::from(sib_l.abs().max(sib_r.abs()));
            let c = if det > self.env { self.att_c } else { self.rel_c };
            self.env = c * self.env + (1.0 - c) * det;

            let red = if self.env > self.thresh_lin {
                (self.thresh_lin / self.env.max(1e-6)).powf(exp_pow)
            } else {
                1.0
            };
            let cut = (1.0 - red) as f32 * sub_scale;
            let wl = dl - sib_l * cut;
            let wr = dr - sib_r * cut;
            left[i] = dl * dry_g + wl * mix;
            right[i] = dr * dry_g + wr * mix;
        }
    }
}

// ===========================================================================
// 10. Stereo Widener (Mid/Side + Bass Mono Crossover)
// ===========================================================================

#[derive(Debug, Clone)]
struct StereoWidenerDsp {
    sr: f64,
    width: f32,
    bass_mono_enabled: bool,
    bass_lp: StereoBiquad,
}

impl StereoWidenerDsp {
    fn new(sr: f64) -> Self {
        let mut s = Self {
            sr,
            width: 1.25,
            bass_mono_enabled: false,
            bass_lp: StereoBiquad::default(),
        };
        s.update(&Map::new());
        s
    }

    fn update(&mut self, params: &Map<String, Value>) {
        self.width = param_f64(params, "width", 1.25).clamp(0.0, 2.5) as f32;
        let bass_hz = param_f64(params, "bass_mono_hz", 120.0);
        self.bass_mono_enabled = bass_hz > 25.0;
        if self.bass_mono_enabled {
            self.bass_lp
                .set_coeffs(BiquadCoeffs::lowpass(bass_hz, self.sr, 1.0 / SQRT_2));
        }
    }

    fn reset(&mut self) {
        self.bass_lp.reset();
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32], mix: f32) {
        let n = left.len().min(right.len());
        let dry_g = 1.0 - mix;
        for i in 0..n {
            let dl = left[i];
            let dr = right[i];
            let (wl, wr) = if self.bass_mono_enabled {
                let (lo_l, lo_r) = self.bass_lp.process_frame(dl, dr);
                let lo_mono = 0.5 * (lo_l + lo_r);
                let hi_l = dl - lo_l;
                let hi_r = dr - lo_r;
                let mid = 0.5 * (hi_l + hi_r);
                let side = 0.5 * (hi_l - hi_r) * self.width;
                (lo_mono + mid + side, lo_mono + mid - side)
            } else {
                let mid = 0.5 * (dl + dr);
                let side = 0.5 * (dl - dr) * self.width;
                (mid + side, mid - side)
            };
            left[i] = dl * dry_g + wl * mix;
            right[i] = dr * dry_g + wr * mix;
        }
    }
}

// ===========================================================================
// Unified FxProcessor & FxChain
// ===========================================================================

#[derive(Debug, Clone)]
enum FxKind {
    Eq(EqDsp),
    Compressor(CompressorDsp),
    Saturation(SaturationDsp),
    Chorus(ChorusDsp),
    Delay(DelayDsp),
    Reverb(ReverbDsp),
    Limiter(LimiterDsp),
    Filter(FilterDsp),
    DeEsser(DeEsserDsp),
    StereoWidener(StereoWidenerDsp),
}

/// Individual real-time FX processor supporting parameter hot-updates, bypass, dry/wet mix,
/// sidechain input, and PDC latency reporting.
#[derive(Debug, Clone)]
pub struct FxProcessor {
    pub id: String,
    pub fx_type: String,
    pub enabled: bool,
    pub bypass: bool,
    pub mix: f32,
    kind: FxKind,
}

impl FxProcessor {
    /// Construct a new FX processor from a Virgo `FXModule` descriptor.
    #[must_use]
    pub fn from_module(module: &FXModule, bpm: f64, sample_rate: u32) -> Option<Self> {
        let mut proc = Self::new(&module.id, &module.fx_type, bpm, sample_rate)?;
        proc.enabled = module.enabled;
        proc.update_params(&module.params, bpm);
        Some(proc)
    }

    /// Construct a new FX processor by type name (`eq`, `compressor`, `reverb`, `delay`,
    /// `saturation`, `chorus`, `limiter`, `filter`, `deesser`, `stereo_widener`).
    #[must_use]
    pub fn new(id: &str, fx_type: &str, bpm: f64, sample_rate: u32) -> Option<Self> {
        let sr = f64::from(sample_rate.max(8000));
        let norm = fx_type.trim().to_ascii_lowercase();
        let (canonical, default_mix, kind) = match norm.as_str() {
            "eq" | "parametric_eq" => ("eq", 1.0, FxKind::Eq(EqDsp::new(sr))),
            "compressor" | "comp" => ("compressor", 1.0, FxKind::Compressor(CompressorDsp::new(sr))),
            "saturation" | "sat" | "drive" => {
                ("saturation", 0.75, FxKind::Saturation(SaturationDsp::new(sr)))
            }
            "chorus" => ("chorus", 0.38, FxKind::Chorus(ChorusDsp::new(sr))),
            "delay" => ("delay", 0.25, FxKind::Delay(DelayDsp::new(sr, bpm))),
            "reverb" => ("reverb", 0.24, FxKind::Reverb(ReverbDsp::new(sr))),
            "limiter" => ("limiter", 1.0, FxKind::Limiter(LimiterDsp::new(sr))),
            "filter" | "svf" => ("filter", 1.0, FxKind::Filter(FilterDsp::new(sr))),
            "deesser" | "de_esser" | "de-esser" => {
                ("deesser", 1.0, FxKind::DeEsser(DeEsserDsp::new(sr)))
            }
            "stereo_widener" | "widener" | "stereo" => (
                "stereo_widener",
                1.0,
                FxKind::StereoWidener(StereoWidenerDsp::new(sr)),
            ),
            _ => return None,
        };
        Some(Self {
            id: id.to_string(),
            fx_type: canonical.to_string(),
            enabled: true,
            bypass: false,
            mix: default_mix,
            kind,
        })
    }

    /// Hot-update processor parameters without reallocating internal delay/reverb buffers.
    pub fn update_params(&mut self, params: &Map<String, Value>, bpm: f64) {
        if let Some(m) = params.get("mix").and_then(Value::as_f64) {
            self.mix = m.clamp(0.0, 1.0) as f32;
        }
        if let Some(b) = params.get("bypass").and_then(Value::as_bool) {
            self.bypass = b;
        }
        match &mut self.kind {
            FxKind::Eq(d) => d.update(params),
            FxKind::Compressor(d) => d.update(params),
            FxKind::Saturation(d) => d.update(params),
            FxKind::Chorus(d) => d.update(params),
            FxKind::Delay(d) => d.update(params, bpm),
            FxKind::Reverb(d) => d.update(params),
            FxKind::Limiter(d) => d.update(params),
            FxKind::Filter(d) => d.update(params),
            FxKind::DeEsser(d) => d.update(params),
            FxKind::StereoWidener(d) => d.update(params),
        }
    }

    pub fn set_bpm(&mut self, bpm: f64) {
        if let FxKind::Delay(d) = &mut self.kind {
            d.set_bpm(bpm);
        }
    }

    /// Zero-allocation block-rate parameter automation from normalized `[0.0, 1.0]`.
    pub fn modulate_param_rt(&mut self, param: &str, norm_0_1: f64) {
        let n = if norm_0_1.is_finite() {
            norm_0_1.clamp(0.0, 1.0)
        } else {
            0.5
        };
        if param == "mix" {
            self.mix = n as f32;
            return;
        }
        match &mut self.kind {
            FxKind::Eq(d) => match param {
                "hpf_freq" => {
                    let hz = 20.0 + n * 380.0;
                    d.hpf_enabled = hz > 22.0;
                    if d.hpf_enabled {
                        d.hpf.set_coeffs(BiquadCoeffs::highpass(hz, d.sr, 1.0 / SQRT_2));
                    }
                }
                "low_gain_db" => {
                    let db = -12.0 + n * 24.0;
                    d.low_enabled = db.abs() > 0.05;
                    if d.low_enabled {
                        d.low.set_coeffs(BiquadCoeffs::lowshelf(110.0, d.sr, 0.707, db));
                    }
                }
                "low_mid_gain_db" => {
                    let db = -12.0 + n * 24.0;
                    d.lm_enabled = db.abs() > 0.05;
                    if d.lm_enabled {
                        d.low_mid.set_coeffs(BiquadCoeffs::peaking(350.0, d.sr, 1.1, db));
                    }
                }
                "high_mid_gain_db" => {
                    let db = -12.0 + n * 24.0;
                    d.hm_enabled = db.abs() > 0.05;
                    if d.hm_enabled {
                        d.high_mid.set_coeffs(BiquadCoeffs::peaking(2800.0, d.sr, 1.1, db));
                    }
                }
                "high_gain_db" => {
                    let db = -12.0 + n * 24.0;
                    d.high_enabled = db.abs() > 0.05;
                    if d.high_enabled {
                        d.high.set_coeffs(BiquadCoeffs::highshelf(8500.0, d.sr, 0.707, db));
                    }
                }
                _ => {}
            },
            FxKind::Compressor(d) => match param {
                "threshold_db" => d.threshold_db = -36.0 + n * 36.0,
                "ratio" => d.ratio = 1.0 + n * 15.0,
                "makeup_db" => d.makeup_lin = db_to_linear(-4.0 + n * 20.0),
                "sidechain_amount" => d.sidechain_amount = n,
                _ => {}
            },
            FxKind::Saturation(d) => match param {
                "drive" => d.drive = n as f32,
                "tone" => {
                    let hz = 1200.0 + n * 16_800.0;
                    d.tone_lpf
                        .set_coeffs(BiquadCoeffs::lowpass(hz, d.sr, 1.0 / SQRT_2));
                }
                _ => {}
            },
            FxKind::Chorus(d) => match param {
                "rate_hz" => d.rate_hz = 0.05 + n * 6.0,
                "depth_ms" => d.depth_ms = 0.5 + n * 20.0,
                "width" => d.stereo_width = (n * 1.5) as f32,
                _ => {}
            },
            FxKind::Delay(d) => match param {
                "feedback" => d.feedback = (n * 0.92) as f32,
                "filter_hz" => {
                    let hz = 400.0 + n * 14_000.0;
                    d.filter
                        .set_coeffs(BiquadCoeffs::lowpass(hz, d.sr, 1.0 / SQRT_2));
                }
                _ => {}
            },
            FxKind::Reverb(d) => match param {
                "decay_s" => {
                    let decay = 0.25 + n * 7.75;
                    let damp = 0.45_f32;
                    for c in d.combs_l.iter_mut().chain(d.combs_r.iter_mut()) {
                        let len = c.buf.len().max(1) as f64;
                        let g = 10.0_f64.powf(-3.0 * len / (decay * d.sr)).clamp(0.15, 0.96);
                        c.feedback = g as f32;
                        c.damp1 = damp;
                        c.damp2 = 1.0 - damp;
                    }
                }
                "damping" => {
                    let damp = (0.05 + n * 0.90) as f32;
                    for c in d.combs_l.iter_mut().chain(d.combs_r.iter_mut()) {
                        c.damp1 = damp;
                        c.damp2 = 1.0 - damp;
                    }
                }
                "width" => d.width = (n * 1.5) as f32,
                _ => {}
            },
            FxKind::Filter(d) => match param {
                "cutoff" | "freq_hz" => {
                    let hz = 40.0 * (18_000.0 / 40.0_f64).powf(n);
                    d.svf.set_params(hz, 1.2, d.sr, SvfMode::Lowpass);
                }
                "resonance" => {
                    d.svf.set_params(2400.0, 0.5 + n * 10.0, d.sr, SvfMode::Lowpass);
                }
                _ => {}
            },
            FxKind::StereoWidener(d) => {
                if param == "width" {
                    d.width = (n * 2.5) as f32;
                }
            }
            FxKind::Limiter(_) | FxKind::DeEsser(_) => {}
        }
    }

    /// Exact algorithmic lookahead latency in samples (for Plugin Delay Compensation / PDC).
    #[must_use]
    pub fn latency_samples(&self) -> usize {
        if !self.enabled || self.bypass {
            return 0;
        }
        match &self.kind {
            FxKind::Limiter(d) => d.latency_samples(),
            _ => 0,
        }
    }

    pub fn reset(&mut self) {
        match &mut self.kind {
            FxKind::Eq(d) => d.reset(),
            FxKind::Compressor(d) => d.reset(),
            FxKind::Saturation(d) => d.reset(),
            FxKind::Chorus(d) => d.reset(),
            FxKind::Delay(d) => d.reset(),
            FxKind::Reverb(d) => d.reset(),
            FxKind::Limiter(d) => d.reset(),
            FxKind::Filter(d) => d.reset(),
            FxKind::DeEsser(d) => d.reset(),
            FxKind::StereoWidener(d) => d.reset(),
        }
    }

    /// Zero-allocation in-place stereo block processing with optional external sidechain key.
    pub fn process_block(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        sidechain: Option<(&[f32], &[f32])>,
    ) {
        if !self.enabled || self.bypass {
            return;
        }
        let mix = self.mix.clamp(0.0, 1.0);
        match &mut self.kind {
            FxKind::Eq(d) => d.process(left, right, mix),
            FxKind::Compressor(d) => d.process(left, right, sidechain, mix),
            FxKind::Saturation(d) => d.process(left, right, mix),
            FxKind::Chorus(d) => d.process(left, right, mix),
            FxKind::Delay(d) => d.process(left, right, mix),
            FxKind::Reverb(d) => d.process(left, right, mix),
            FxKind::Limiter(d) => d.process(left, right),
            FxKind::Filter(d) => d.process(left, right, mix),
            FxKind::DeEsser(d) => d.process(left, right, mix),
            FxKind::StereoWidener(d) => d.process(left, right, mix),
        }
    }
}

/// Ordered Track / Bus / Master insert FX chain.
#[derive(Debug, Clone)]
pub struct FxChain {
    sample_rate: u32,
    bpm: f64,
    processors: Vec<FxProcessor>,
}

impl FxChain {
    #[must_use]
    pub fn new(sample_rate: u32, bpm: f64) -> Self {
        Self {
            sample_rate: sample_rate.max(8000),
            bpm: bpm.clamp(20.0, 300.0),
            processors: Vec::new(),
        }
    }

    /// Build a chain from a slice of `FXModule`s.
    #[must_use]
    pub fn from_modules(modules: &[FXModule], bpm: f64, sample_rate: u32) -> Self {
        let mut chain = Self::new(sample_rate, bpm);
        for m in modules {
            if let Some(p) = FxProcessor::from_module(m, bpm, sample_rate) {
                chain.processors.push(p);
            }
        }
        chain
    }

    /// Hot-synchronize the chain against updated `FXModule`s, preserving stateful tails
    /// (reverb/delay/compressor envelopes) for matching `(id, fx_type)` slots.
    pub fn sync_from_modules(&mut self, modules: &[FXModule], bpm: f64) {
        self.bpm = bpm.clamp(20.0, 300.0);
        let mut old = std::mem::take(&mut self.processors);
        let mut next = Vec::with_capacity(modules.len());

        for m in modules {
            let norm_type = m.fx_type.trim().to_ascii_lowercase();
            let reuse_pos = old
                .iter()
                .position(|p| p.id == m.id && p.fx_type == norm_type);
            if let Some(pos) = reuse_pos {
                let mut proc = old.remove(pos);
                proc.enabled = m.enabled;
                proc.update_params(&m.params, self.bpm);
                next.push(proc);
            } else if let Some(proc) = FxProcessor::from_module(m, self.bpm, self.sample_rate) {
                next.push(proc);
            }
        }
        self.processors = next;
    }

    pub fn push(&mut self, processor: FxProcessor) {
        self.processors.push(processor);
    }

    /// Zero-allocation in-place parameter update for an existing FX slot on the real-time
    /// audio thread (preserves reverb tails, delay lines, and compressor envelopes).
    /// Returns `true` when a matching `fx_id` slot was updated.
    pub fn update_module_rt(
        &mut self,
        fx_id: &str,
        enabled: bool,
        params: &Map<String, Value>,
        bpm: f64,
    ) -> bool {
        let clamped_bpm = if bpm.is_finite() {
            bpm.clamp(20.0, 300.0)
        } else {
            self.bpm
        };
        if let Some(proc) = self.processors.iter_mut().find(|p| p.id == fx_id) {
            proc.enabled = enabled;
            proc.update_params(params, clamped_bpm);
            return true;
        }
        false
    }

    /// Zero-allocation block-rate parameter automation for a single FX module by ID.
    pub fn modulate_module_param_rt(&mut self, fx_id: &str, param: &str, norm_0_1: f64) -> bool {
        if let Some(proc) = self.processors.iter_mut().find(|p| p.id == fx_id) {
            proc.modulate_param_rt(param, norm_0_1);
            return true;
        }
        false
    }

    pub fn set_bpm(&mut self, bpm: f64) {
        self.bpm = bpm.clamp(20.0, 300.0);
        for p in &mut self.processors {
            p.set_bpm(self.bpm);
        }
    }

    #[must_use]
    pub fn processors(&self) -> &[FxProcessor] {
        &self.processors
    }

    #[must_use]
    pub fn processors_mut(&mut self) -> &mut [FxProcessor] {
        &mut self.processors
    }

    /// Total Plugin Delay Compensation (PDC) latency in samples across active processors.
    #[must_use]
    pub fn latency_samples(&self) -> usize {
        self.processors.iter().map(FxProcessor::latency_samples).sum()
    }

    pub fn reset(&mut self) {
        for p in &mut self.processors {
            p.reset();
        }
    }

    /// Zero-allocation in-place stereo block processing.
    pub fn process_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.process_block_with_sidechain(left, right, None);
    }

    /// Zero-allocation in-place stereo block processing with optional external sidechain key
    /// routed to any compressor(s) in the chain.
    pub fn process_block_with_sidechain(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        sidechain: Option<(&[f32], &[f32])>,
    ) {
        for p in &mut self.processors {
            p.process_block(left, right, sidechain);
        }
    }
}

/// Offline helper applying an ordered list of `FXModule`s to stereo buffers in-place.
pub fn apply_fx_chain(
    left: &mut [f32],
    right: &mut [f32],
    modules: &[FXModule],
    bpm: f64,
    sample_rate: u32,
) {
    let mut chain = FxChain::from_modules(modules, bpm, sample_rate);
    chain.process_block(left, right);
}
