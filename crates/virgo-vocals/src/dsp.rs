//! Pure-Rust audio DSP helpers for vocal polish, resampling, formant filtering, chorus, and plate reverb.

use std::f64::consts::PI;

/// Convert a MIDI note number (`69.0 == A4 == 440 Hz`) to frequency in Hz.
#[inline]
pub fn midi_to_hz(midi: f64) -> f64 {
    440.0 * 2.0_f64.powf((midi - 69.0) / 12.0)
}

/// Deterministic XorShift64 PRNG for zero-dependency noise / humanization.
#[derive(Debug, Clone)]
pub(crate) struct FastRng {
    state: u64,
}

impl FastRng {
    pub(crate) fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 {
                0x9E37_79B9_7F4A_7C15
            } else {
                seed
            },
        }
    }

    #[inline]
    pub(crate) fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    /// Uniform float in `(0.0, 1.0)`.
    #[inline]
    pub(crate) fn next_f64(&mut self) -> f64 {
        let v = (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64);
        v.clamp(1e-12, 1.0 - 1e-12)
    }

    /// Approximate standard normal sample via Box-Muller transform.
    #[inline]
    pub(crate) fn next_normal(&mut self) -> f32 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        let r = (-2.0 * u1.ln()).sqrt();
        (r * (2.0 * PI * u2).cos()) as f32
    }
}

/// RBJ Audio EQ Cookbook biquad coefficients (`b0, b1, b2, a1, a2` normalized by `a0`).
#[derive(Debug, Clone, Copy)]
pub(crate) struct BiquadCoeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

impl BiquadCoeffs {
    pub(crate) fn highpass(freq: f64, sr: f64, q: f64) -> Self {
        let f = freq.clamp(18.0, sr * 0.46);
        let w0 = 2.0 * PI * f / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q.max(0.1));
        let b0 = (1.0 + cos_w0) * 0.5;
        let b1 = -(1.0 + cos_w0);
        let b2 = (1.0 + cos_w0) * 0.5;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        Self::normalize(b0, b1, b2, a0, a1, a2)
    }

    pub(crate) fn bandpass(low_hz: f64, high_hz: f64, sr: f64) -> Self {
        let lo = low_hz.clamp(40.0, sr * 0.42);
        let hi = high_hz.clamp(lo + 20.0, sr * 0.46);
        let fc = (lo * hi).sqrt();
        let bw_oct = (hi / lo).log2().max(0.15);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * ((2.0_f64.ln() * 0.5) * bw_oct * (w0 / sin_w0.max(1e-6))).sinh();
        let b0 = alpha;
        let b1 = 0.0;
        let b2 = -alpha;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        Self::normalize(b0, b1, b2, a0, a1, a2)
    }

    pub(crate) fn highshelf(freq: f64, sr: f64, q: f64, gain_db: f64) -> Self {
        let f = freq.clamp(18.0, sr * 0.46);
        let w0 = 2.0 * PI * f / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q.max(0.1));
        let a_lin = 10.0_f64.powf(gain_db / 40.0);
        let sq = 2.0 * a_lin.sqrt() * alpha;
        let b0 = a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cos_w0 + sq);
        let b1 = -2.0 * a_lin * ((a_lin - 1.0) + (a_lin + 1.0) * cos_w0);
        let b2 = a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cos_w0 - sq);
        let a0 = (a_lin + 1.0) - (a_lin - 1.0) * cos_w0 + sq;
        let a1 = 2.0 * ((a_lin - 1.0) - (a_lin + 1.0) * cos_w0);
        let a2 = (a_lin + 1.0) - (a_lin - 1.0) * cos_w0 - sq;
        Self::normalize(b0, b1, b2, a0, a1, a2)
    }

    pub(crate) fn peaking(freq: f64, sr: f64, q: f64, gain_db: f64) -> Self {
        let f = freq.clamp(18.0, sr * 0.46);
        let w0 = 2.0 * PI * f / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q.max(0.1));
        let a_lin = 10.0_f64.powf(gain_db / 40.0);
        let b0 = 1.0 + alpha * a_lin;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a_lin;
        let a0 = 1.0 + alpha / a_lin;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a_lin;
        Self::normalize(b0, b1, b2, a0, a1, a2)
    }

    #[inline]
    fn normalize(b0: f64, b1: f64, b2: f64, a0: f64, a1: f64, a2: f64) -> Self {
        let inv = 1.0 / a0;
        Self {
            b0: b0 * inv,
            b1: b1 * inv,
            b2: b2 * inv,
            a1: a1 * inv,
            a2: a2 * inv,
        }
    }
}

/// Apply a biquad filter in-place on a mono slice using Direct Form II Transposed (`f64` state).
pub(crate) fn apply_biquad_mono(buf: &mut [f32], c: BiquadCoeffs) {
    let mut z1 = 0.0_f64;
    let mut z2 = 0.0_f64;
    for s in buf.iter_mut() {
        let x = f64::from(*s);
        let y = c.b0 * x + z1;
        z1 = c.b1 * x - c.a1 * y + z2;
        z2 = c.b2 * x - c.a2 * y;
        *s = y as f32;
    }
}

/// Two-pole Klatt formant resonator matching `formant_synth.py::_resonator`.
pub(crate) fn apply_klatt_resonator(input: &[f32], freq: f64, bw: f64, sr: f64) -> Vec<f32> {
    let f = freq.clamp(80.0, sr * 0.44);
    let r = (-PI * bw / sr).exp();
    let a1 = -2.0 * r * (2.0 * PI * f / sr).cos();
    let a2 = r * r;
    let b0 = 1.0 - r;
    let mut out = Vec::with_capacity(input.len());
    let mut y1 = 0.0_f64;
    let mut y2 = 0.0_f64;
    for &s in input {
        let y = b0 * f64::from(s) - a1 * y1 - a2 * y2;
        y2 = y1;
        y1 = y;
        out.push(y as f32);
    }
    out
}

/// High-quality Catmull-Rom cubic resampler for mono buffers when target `sample_rate != native_sr`.
pub(crate) fn resample_mono(input: &[f32], src_sr: u32, dst_sr: u32) -> Vec<f32> {
    if src_sr == dst_sr || input.len() < 4 || src_sr == 0 || dst_sr == 0 {
        return input.to_vec();
    }
    let ratio = f64::from(src_sr) / f64::from(dst_sr);
    let out_len = ((input.len() as f64) * (f64::from(dst_sr) / f64::from(src_sr))).round() as usize;
    let out_len = out_len.max(1);
    let mut out = Vec::with_capacity(out_len);
    let max_idx = input.len() - 1;
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let idx = pos.floor() as usize;
        let t = (pos - idx as f64) as f32;
        let p0 = input[idx.saturating_sub(1).min(max_idx)];
        let p1 = input[idx.min(max_idx)];
        let p2 = input[(idx + 1).min(max_idx)];
        let p3 = input[(idx + 2).min(max_idx)];
        let t2 = t * t;
        let t3 = t2 * t;
        let sample = 0.5
            * ((2.0 * p1)
                + (-p0 + p2) * t
                + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3);
        out.push(sample);
    }
    out
}

/// Silky stereo chorus matching `fx_engine.py::fx_chorus` (interleaved stereo `[L, R, ...]`).
pub(crate) fn apply_stereo_chorus(
    stereo: &[f32],
    rate_hz: f64,
    depth_ms: f64,
    stereo_width: f64,
    mix: f64,
    sr: f64,
) -> Vec<f32> {
    let frames = stereo.len() / 2;
    if frames < 32 || mix < 0.001 {
        return stereo.to_vec();
    }
    let width = stereo_width.clamp(0.0, 2.0) as f32;
    let mix_f = mix.clamp(0.0, 1.0) as f32;
    let dry_f = 1.0 - mix_f;
    let base_delay = 0.012 * sr;
    let mod_amp = depth_ms * 0.001 * sr;
    let max_pos = (frames as f64) - 1.001;

    let mut out = vec![0.0_f32; frames * 2];
    for i in 0..frames {
        let t = i as f64 / sr;
        let dl = (i as f64 - (base_delay + mod_amp * (2.0 * PI * rate_hz * t).sin()))
            .clamp(0.0, max_pos);
        let dr = (i as f64 - (base_delay + mod_amp * (2.0 * PI * rate_hz * t + PI * 0.6).sin()))
            .clamp(0.0, max_pos);

        let il = dl.floor() as usize;
        let fl = (dl - il as f64) as f32;
        let wet_l = stereo[il * 2] * (1.0 - fl) + stereo[(il + 1) * 2] * fl;

        let ir = dr.floor() as usize;
        let fr = (dr - ir as f64) as f32;
        let wet_r = stereo[ir * 2 + 1] * (1.0 - fr) + stereo[(ir + 1) * 2 + 1] * fr;

        let l = stereo[i * 2] * dry_f + wet_l * mix_f;
        let r = stereo[i * 2 + 1] * dry_f + wet_r * mix_f;
        let mid = 0.5 * (l + r);
        let side = 0.5 * (l - r) * width;
        out[i * 2] = mid + side;
        out[i * 2 + 1] = mid - side;
    }
    out
}

/// Lowpass-damped comb filter for the Freeverb/plate stereo reverb tank.
struct CombFilter {
    buf: Vec<f32>,
    idx: usize,
    filter_store: f32,
    feedback: f32,
    damp1: f32,
    damp2: f32,
}

impl CombFilter {
    fn new(delay_samples: usize, feedback: f32, damping: f32) -> Self {
        Self {
            buf: vec![0.0_f32; delay_samples.max(8)],
            idx: 0,
            filter_store: 0.0,
            feedback,
            damp1: damping,
            damp2: 1.0 - damping,
        }
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let output = self.buf[self.idx];
        self.filter_store = output * self.damp2 + self.filter_store * self.damp1;
        self.buf[self.idx] = input + self.filter_store * self.feedback;
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        output
    }
}

/// Series Schroeder allpass diffuser for smooth plate echo density.
struct AllpassFilter {
    buf: Vec<f32>,
    idx: usize,
    feedback: f32,
}

impl AllpassFilter {
    fn new(delay_samples: usize, feedback: f32) -> Self {
        Self {
            buf: vec![0.0_f32; delay_samples.max(8)],
            idx: 0,
            feedback,
        }
    }

    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let bufout = self.buf[self.idx];
        let output = -input + bufout;
        self.buf[self.idx] = input + bufout * self.feedback;
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        output
    }
}

/// Silky, fast O(N) stereo plate reverb (predelay + 8 stereo-spread damped combs + 4 allpasses + 140 Hz HPF).
pub(crate) fn apply_plate_reverb(
    stereo: &[f32],
    decay_s: f64,
    predelay_ms: f64,
    damping: f64,
    mix: f64,
    sr: f64,
) -> Vec<f32> {
    let frames = stereo.len() / 2;
    if frames == 0 || mix < 0.004 {
        return stereo.to_vec();
    }

    let mix_f = mix.clamp(0.0, 1.0) as f32;
    let dry_f = 1.0 - mix_f;
    let scale = sr / 44100.0;
    let pre_n = ((predelay_ms.clamp(0.0, 150.0) * 0.001 * sr).round() as usize).max(1);
    let damp = (damping.clamp(0.0, 0.95) * 0.55) as f32;
    let rt60 = decay_s.clamp(0.25, 6.0);

    // Classic mutually-prime plate comb tunings at 44.1 kHz
    const COMB_TUNINGS: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
    const ALLPASS_TUNINGS: [usize; 4] = [556, 441, 341, 225];
    const STEREO_SPREAD: usize = 23;

    let mut combs_l: Vec<CombFilter> = COMB_TUNINGS
        .iter()
        .map(|&t| {
            let d = ((t as f64 * scale).round() as usize).max(8);
            let fb = 10.0_f64.powf((-3.0 * d as f64) / (rt60 * sr)).clamp(0.5, 0.96) as f32;
            CombFilter::new(d, fb, damp)
        })
        .collect();
    let mut combs_r: Vec<CombFilter> = COMB_TUNINGS
        .iter()
        .map(|&t| {
            let d = (((t + STEREO_SPREAD) as f64 * scale).round() as usize).max(8);
            let fb = 10.0_f64.powf((-3.0 * d as f64) / (rt60 * sr)).clamp(0.5, 0.96) as f32;
            CombFilter::new(d, fb, damp)
        })
        .collect();

    let mut ap_l: Vec<AllpassFilter> = ALLPASS_TUNINGS
        .iter()
        .map(|&t| AllpassFilter::new(((t as f64 * scale).round() as usize).max(8), 0.5))
        .collect();
    let mut ap_r: Vec<AllpassFilter> = ALLPASS_TUNINGS
        .iter()
        .map(|&t| {
            AllpassFilter::new(
                (((t + STEREO_SPREAD) as f64 * scale).round() as usize).max(8),
                0.5,
            )
        })
        .collect();

    let mut pre_buf_l = vec![0.0_f32; pre_n];
    let mut pre_buf_r = vec![0.0_f32; pre_n];
    let mut pre_idx = 0usize;

    let mut wet_l = vec![0.0_f32; frames];
    let mut wet_r = vec![0.0_f32; frames];

    for i in 0..frames {
        let in_l = stereo[i * 2];
        let in_r = stereo[i * 2 + 1];
        let feed_l = pre_buf_l[pre_idx];
        let feed_r = pre_buf_r[pre_idx];
        pre_buf_l[pre_idx] = (in_l * 0.7 + in_r * 0.3) * 0.042;
        pre_buf_r[pre_idx] = (in_r * 0.7 + in_l * 0.3) * 0.042;
        pre_idx += 1;
        if pre_idx >= pre_n {
            pre_idx = 0;
        }

        let mut acc_l = 0.0_f32;
        let mut acc_r = 0.0_f32;
        for c in &mut combs_l {
            acc_l += c.process(feed_l);
        }
        for c in &mut combs_r {
            acc_r += c.process(feed_r);
        }
        for a in &mut ap_l {
            acc_l = a.process(acc_l);
        }
        for a in &mut ap_r {
            acc_r = a.process(acc_r);
        }
        wet_l[i] = acc_l;
        wet_r[i] = acc_r;
    }

    // Highpass mud below 140 Hz on wet tail
    let hpf = BiquadCoeffs::highpass(140.0, sr, 0.707);
    apply_biquad_mono(&mut wet_l, hpf);
    apply_biquad_mono(&mut wet_r, hpf);

    let mut out = vec![0.0_f32; frames * 2];
    for i in 0..frames {
        out[i * 2] = stereo[i * 2] * dry_f + wet_l[i] * mix_f;
        out[i * 2 + 1] = stereo[i * 2 + 1] * dry_f + wet_r[i] * mix_f;
    }
    out
}
