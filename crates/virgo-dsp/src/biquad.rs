//! Precision RBJ biquad filters, cascaded SOS filters, and Cytomic TPT state-variable filters.
//!
//! All filter states use `f64` internally to prevent denormal noise and low-frequency
//! quantization drift (especially critical for 28-85 Hz HPFs and ITU-R BS.1770 K-weighting).

use std::f64::consts::{PI, SQRT_2};

/// Normalized Direct-Form II Transposed biquad coefficients (`a0 = 1.0`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BiquadCoeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

impl Default for BiquadCoeffs {
    fn default() -> Self {
        Self::identity()
    }
}

impl BiquadCoeffs {
    /// Unity pass-through coefficients.
    #[must_use]
    pub const fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
        }
    }

    #[inline]
    fn clamp_freq(freq_hz: f64, sample_rate: f64) -> f64 {
        let sr = sample_rate.max(8000.0);
        freq_hz.clamp(12.0, sr * 0.475)
    }

    /// RBJ 2nd-order low-pass filter.
    #[must_use]
    pub fn lowpass(freq_hz: f64, sample_rate: f64, q: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - cos_w0) * 0.5) / a0,
            b1: (1.0 - cos_w0) / a0,
            b2: ((1.0 - cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
        }
    }

    /// RBJ 2nd-order high-pass filter.
    #[must_use]
    pub fn highpass(freq_hz: f64, sample_rate: f64, q: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: (-(1.0 + cos_w0)) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
        }
    }

    /// RBJ 2nd-order band-pass filter with 0 dB peak gain.
    #[must_use]
    pub fn bandpass(freq_hz: f64, sample_rate: f64, q: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: alpha / a0,
            b1: 0.0,
            b2: -alpha / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
        }
    }

    /// RBJ 2nd-order notch filter.
    #[must_use]
    pub fn notch(freq_hz: f64, sample_rate: f64, q: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: 1.0 / a0,
            b1: (-2.0 * cos_w0) / a0,
            b2: 1.0 / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
        }
    }

    /// RBJ peaking bell EQ filter.
    #[must_use]
    pub fn peaking(freq_hz: f64, sample_rate: f64, q: f64, gain_db: f64) -> Self {
        if gain_db.abs() < 1e-4 {
            return Self::identity();
        }
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a_lin = 10.0_f64.powf(gain_db / 40.0);
        let a0 = 1.0 + alpha / a_lin;
        Self {
            b0: (1.0 + alpha * a_lin) / a0,
            b1: (-2.0 * cos_w0) / a0,
            b2: (1.0 - alpha * a_lin) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha / a_lin) / a0,
        }
    }

    /// RBJ low-shelf EQ filter.
    #[must_use]
    pub fn lowshelf(freq_hz: f64, sample_rate: f64, q: f64, gain_db: f64) -> Self {
        if gain_db.abs() < 1e-4 {
            return Self::identity();
        }
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a_lin = 10.0_f64.powf(gain_db / 40.0);
        let sq = 2.0 * a_lin.sqrt() * alpha;
        let a0 = (a_lin + 1.0) + (a_lin - 1.0) * cos_w0 + sq;
        Self {
            b0: (a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * cos_w0 + sq)) / a0,
            b1: (2.0 * a_lin * ((a_lin - 1.0) - (a_lin + 1.0) * cos_w0)) / a0,
            b2: (a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * cos_w0 - sq)) / a0,
            a1: (-2.0 * ((a_lin - 1.0) + (a_lin + 1.0) * cos_w0)) / a0,
            a2: ((a_lin + 1.0) + (a_lin - 1.0) * cos_w0 - sq) / a0,
        }
    }

    /// RBJ high-shelf EQ filter.
    #[must_use]
    pub fn highshelf(freq_hz: f64, sample_rate: f64, q: f64, gain_db: f64) -> Self {
        if gain_db.abs() < 1e-4 {
            return Self::identity();
        }
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let q = q.max(0.1);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a_lin = 10.0_f64.powf(gain_db / 40.0);
        let sq = 2.0 * a_lin.sqrt() * alpha;
        let a0 = (a_lin + 1.0) - (a_lin - 1.0) * cos_w0 + sq;
        Self {
            b0: (a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cos_w0 + sq)) / a0,
            b1: (-2.0 * a_lin * ((a_lin - 1.0) + (a_lin + 1.0) * cos_w0)) / a0,
            b2: (a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cos_w0 - sq)) / a0,
            a1: (2.0 * ((a_lin - 1.0) - (a_lin + 1.0) * cos_w0)) / a0,
            a2: ((a_lin + 1.0) - (a_lin - 1.0) * cos_w0 - sq) / a0,
        }
    }

    /// 1st-order Butterworth low-pass (stored as biquad with b2 = a2 = 0).
    #[must_use]
    pub fn lowpass_1st(freq_hz: f64, sample_rate: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let fc = Self::clamp_freq(freq_hz, sr);
        let k = (PI * fc / sr).tan();
        let norm = 1.0 / (1.0 + k);
        Self {
            b0: k * norm,
            b1: k * norm,
            b2: 0.0,
            a1: (k - 1.0) * norm,
            a2: 0.0,
        }
    }

    /// Exact ITU-R BS.1770-4 Stage 1 K-weighting pre-filter (high shelf +4 dB)
    /// generalized via exact bilinear transform for arbitrary sample rates.
    #[must_use]
    pub fn bs1770_k_stage1(sample_rate: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let db = 3.999_843_853_973_347_f64;
        let f0 = 1_681.974_450_955_533_f64;
        let q = 0.707_175_236_955_419_6_f64;
        let k = (PI * f0 / sr).tan();
        let vh = 10.0_f64.powf(db / 20.0);
        let vb = vh.powf(0.499_666_774_154_541_6);
        let a0 = 1.0 + k / q + k * k;
        Self {
            b0: (vh + vb * k / q + k * k) / a0,
            b1: 2.0 * (k * k - vh) / a0,
            b2: (vh - vb * k / q + k * k) / a0,
            a1: 2.0 * (k * k - 1.0) / a0,
            a2: (1.0 - k / q + k * k) / a0,
        }
    }

    /// Exact ITU-R BS.1770-4 Stage 2 K-weighting RLB high-pass filter
    /// generalized via exact bilinear transform for arbitrary sample rates.
    #[must_use]
    pub fn bs1770_k_stage2(sample_rate: f64) -> Self {
        let sr = sample_rate.max(8000.0);
        let f0 = 38.135_470_876_024_44_f64;
        let q = 0.500_327_037_323_877_3_f64;
        let k = (PI * f0 / sr).tan();
        let a0 = 1.0 + k / q + k * k;
        Self {
            b0: 1.0,
            b1: -2.0,
            b2: 1.0,
            a1: 2.0 * (k * k - 1.0) / a0,
            a2: (1.0 - k / q + k * k) / a0,
        }
    }

    /// Compute a clean 2-section Butterworth band-pass (HPF @ lo_hz cascaded with LPF @ hi_hz).
    #[must_use]
    pub fn bandpass_pair(lo_hz: f64, hi_hz: f64, sample_rate: f64) -> (Self, Self) {
        let sr = sample_rate.max(8000.0);
        let lo = lo_hz.clamp(20.0, sr * 0.44);
        let hi = hi_hz.clamp(lo + 20.0, sr * 0.47);
        let q = 1.0 / SQRT_2;
        (
            Self::highpass(lo, sr, q),
            Self::lowpass(hi, sr, q),
        )
    }
}

/// Single-channel Direct-Form II Transposed biquad filter.
#[derive(Debug, Clone, Copy)]
pub struct Biquad {
    coeffs: BiquadCoeffs,
    z1: f64,
    z2: f64,
}

impl Default for Biquad {
    fn default() -> Self {
        Self::new(BiquadCoeffs::identity())
    }
}

impl Biquad {
    #[must_use]
    pub const fn new(coeffs: BiquadCoeffs) -> Self {
        Self {
            coeffs,
            z1: 0.0,
            z2: 0.0,
        }
    }

    pub fn set_coeffs(&mut self, coeffs: BiquadCoeffs) {
        self.coeffs = coeffs;
    }

    pub fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    #[inline]
    pub fn process_sample(&mut self, input: f64) -> f64 {
        let y = self.coeffs.b0 * input + self.z1;
        let z1_next = self.coeffs.b1 * input - self.coeffs.a1 * y + self.z2;
        let z2_next = self.coeffs.b2 * input - self.coeffs.a2 * y;
        // Flush denormals to zero
        self.z1 = if z1_next.abs() < 1e-24 { 0.0 } else { z1_next };
        self.z2 = if z2_next.abs() < 1e-24 { 0.0 } else { z2_next };
        y
    }

    #[inline]
    pub fn process_f32(&mut self, input: f32) -> f32 {
        self.process_sample(f64::from(input)) as f32
    }

    pub fn process_block(&mut self, buf: &mut [f32]) {
        for s in buf.iter_mut() {
            *s = self.process_sample(f64::from(*s)) as f32;
        }
    }
}

/// Stereo pair of matched biquad filters.
#[derive(Debug, Clone, Copy, Default)]
pub struct StereoBiquad {
    pub left: Biquad,
    pub right: Biquad,
}

impl StereoBiquad {
    #[must_use]
    pub const fn new(coeffs: BiquadCoeffs) -> Self {
        Self {
            left: Biquad::new(coeffs),
            right: Biquad::new(coeffs),
        }
    }

    pub fn set_coeffs(&mut self, coeffs: BiquadCoeffs) {
        self.left.set_coeffs(coeffs);
        self.right.set_coeffs(coeffs);
    }

    pub fn reset(&mut self) {
        self.left.reset();
        self.right.reset();
    }

    #[inline]
    pub fn process_frame(&mut self, l: f32, r: f32) -> (f32, f32) {
        (self.left.process_f32(l), self.right.process_f32(r))
    }

    pub fn process_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.left.process_block(left);
        self.right.process_block(right);
    }
}

/// Operating mode of the Cytomic TPT State-Variable Filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SvfMode {
    #[default]
    Lowpass,
    Highpass,
    Bandpass,
    Notch,
}

impl SvfMode {
    #[must_use]
    pub fn from_name(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "highpass" | "hp" | "hpf" | "high" => Self::Highpass,
            "bandpass" | "bp" | "bpf" | "band" => Self::Bandpass,
            "notch" | "br" | "reject" => Self::Notch,
            _ => Self::Lowpass,
        }
    }
}

/// Cytomic Topology-Preserving Transform (TPT) zero-delay-feedback State-Variable Filter.
///
/// Unconditionally stable under rapid per-sample cutoff and resonance modulation.
#[derive(Debug, Clone, Copy)]
pub struct CytomicSvf {
    ic1eq: f64,
    ic2eq: f64,
    a1: f64,
    a2: f64,
    a3: f64,
    k: f64,
    mode: SvfMode,
}

impl Default for CytomicSvf {
    fn default() -> Self {
        let mut f = Self {
            ic1eq: 0.0,
            ic2eq: 0.0,
            a1: 0.0,
            a2: 0.0,
            a3: 0.0,
            k: SQRT_2,
            mode: SvfMode::Lowpass,
        };
        f.set_params(3600.0, 0.707, 44_100.0, SvfMode::Lowpass);
        f
    }
}

impl CytomicSvf {
    #[must_use]
    pub fn new(cutoff_hz: f64, resonance_q: f64, sample_rate: f64, mode: SvfMode) -> Self {
        let mut f = Self::default();
        f.set_params(cutoff_hz, resonance_q, sample_rate, mode);
        f
    }

    #[inline]
    pub fn set_params(&mut self, cutoff_hz: f64, resonance_q: f64, sample_rate: f64, mode: SvfMode) {
        let sr = sample_rate.max(8000.0);
        let fc = cutoff_hz.clamp(20.0, sr * 0.45);
        let q = resonance_q.clamp(0.4, 16.0);
        let g = (PI * fc / sr).tan();
        let k = 1.0 / q;
        let a1 = 1.0 / (1.0 + g * (g + k));
        let a2 = g * a1;
        let a3 = g * a2;
        self.a1 = a1;
        self.a2 = a2;
        self.a3 = a3;
        self.k = k;
        self.mode = mode;
    }

    pub fn reset(&mut self) {
        self.ic1eq = 0.0;
        self.ic2eq = 0.0;
    }

    #[inline]
    pub fn process_sample(&mut self, input: f64) -> f64 {
        let v3 = input - self.ic2eq;
        let v1 = self.a1 * self.ic1eq + self.a2 * v3;
        let v2 = self.ic2eq + self.a2 * self.ic1eq + self.a3 * v3;
        let next1 = 2.0 * v1 - self.ic1eq;
        let next2 = 2.0 * v2 - self.ic2eq;
        self.ic1eq = if next1.abs() < 1e-24 { 0.0 } else { next1 };
        self.ic2eq = if next2.abs() < 1e-24 { 0.0 } else { next2 };
        match self.mode {
            SvfMode::Lowpass => v2,
            SvfMode::Bandpass => v1,
            SvfMode::Highpass => input - self.k * v1 - v2,
            SvfMode::Notch => input - self.k * v1,
        }
    }

    #[inline]
    pub fn process_f32(&mut self, input: f32) -> f32 {
        self.process_sample(f64::from(input)) as f32
    }
}

/// Stereo pair of Cytomic TPT SVFs.
#[derive(Debug, Clone, Copy, Default)]
pub struct StereoSvf {
    pub left: CytomicSvf,
    pub right: CytomicSvf,
}

impl StereoSvf {
    #[must_use]
    pub fn new(cutoff_hz: f64, resonance_q: f64, sample_rate: f64, mode: SvfMode) -> Self {
        Self {
            left: CytomicSvf::new(cutoff_hz, resonance_q, sample_rate, mode),
            right: CytomicSvf::new(cutoff_hz, resonance_q, sample_rate, mode),
        }
    }

    #[inline]
    pub fn set_params(&mut self, cutoff_hz: f64, resonance_q: f64, sample_rate: f64, mode: SvfMode) {
        self.left.set_params(cutoff_hz, resonance_q, sample_rate, mode);
        self.right.set_params(cutoff_hz, resonance_q, sample_rate, mode);
    }

    pub fn reset(&mut self) {
        self.left.reset();
        self.right.reset();
    }

    #[inline]
    pub fn process_frame(&mut self, l: f32, r: f32) -> (f32, f32) {
        (self.left.process_f32(l), self.right.process_f32(r))
    }
}
