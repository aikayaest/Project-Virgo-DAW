//! Audio clip playback, cubic Hermite resampler, WSOLA pitch-preserving time-stretcher,
//! and real-time polyphonic one-shot / chromatic sample player.

use std::f64::consts::PI;
use std::sync::Arc;

use virgo_model::Clip;

/// Maximum simultaneous voices in the real-time [`SamplePlayer`].
pub const MAX_SAMPLER_VOICES: usize = 32;

/// Immutable stereo audio buffer shared cheaply across real-time sampler voices.
#[derive(Debug, Clone)]
pub struct StereoSampleBuffer {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub sample_rate: u32,
}

impl StereoSampleBuffer {
    #[must_use]
    pub fn new(left: Vec<f32>, right: Vec<f32>, sample_rate: u32) -> Self {
        let len = left.len().min(right.len());
        Self {
            left: left[..len].to_vec(),
            right: right[..len].to_vec(),
            sample_rate: sample_rate.max(8000),
        }
    }

    #[must_use]
    pub fn from_mono(mono: &[f32], sample_rate: u32) -> Self {
        Self {
            left: mono.to_vec(),
            right: mono.to_vec(),
            sample_rate: sample_rate.max(8000),
        }
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.left.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.left.is_empty()
    }
}

/// Complete playback specification for rendering an audio clip onto a timeline.
#[derive(Debug, Clone, PartialEq)]
pub struct ClipPlaybackSpec {
    pub start_sample: usize,
    pub offset_samples: usize,
    pub duration_samples: Option<usize>,
    pub gain: f32,
    pub playback_rate: f64,
    pub keep_pitch: bool,
    pub reversed: bool,
    pub fade_in_samples: usize,
    pub fade_out_samples: usize,
    pub declick_samples: usize,
    pub pan: f32,
}

impl Default for ClipPlaybackSpec {
    fn default() -> Self {
        Self {
            start_sample: 0,
            offset_samples: 0,
            duration_samples: None,
            gain: 1.0,
            playback_rate: 1.0,
            keep_pitch: false,
            reversed: false,
            fade_in_samples: 0,
            fade_out_samples: 0,
            declick_samples: 96, // ~2.2 ms @ 44.1 kHz
            pan: 0.0,
        }
    }
}

impl ClipPlaybackSpec {
    /// Convert a Virgo `Clip` model object into sample-accurate playback parameters.
    #[must_use]
    pub fn from_clip(clip: &Clip, bpm: f64, sample_rate: u32) -> Self {
        let sr = f64::from(sample_rate.max(8000));
        let spb = 60.0 / bpm.max(20.0);
        let beat_to_samples = |beats: f64| -> usize { (beats.max(0.0) * spb * sr).round() as usize };
        let dur_n = beat_to_samples(clip.duration_beats).max(1);
        let declick = ((0.0025 * sr).round() as usize).max(16);

        Self {
            start_sample: beat_to_samples(clip.start_beat),
            offset_samples: beat_to_samples(clip.offset_beats),
            duration_samples: Some(dur_n),
            gain: (clip.gain as f32).clamp(0.0, 4.0),
            playback_rate: clip.playback_rate.clamp(0.25, 4.0),
            keep_pitch: clip.keep_pitch,
            reversed: clip.reversed,
            fade_in_samples: beat_to_samples(clip.fade_in_beats),
            fade_out_samples: beat_to_samples(clip.fade_out_beats),
            declick_samples: declick,
            pan: 0.0,
        }
    }
}

/// Evaluate a 4-point Catmull-Rom cubic Hermite interpolated sample at fractional index `pos`.
#[inline]
#[must_use]
pub fn hermite_sample(buf: &[f32], pos: f64) -> f32 {
    let n = buf.len();
    if n == 0 {
        return 0.0;
    }
    if n == 1 || pos <= 0.0 {
        return buf[0];
    }
    let last = (n - 1) as f64;
    if pos >= last {
        return buf[n - 1];
    }

    let i1 = pos.floor() as usize;
    let t = (pos - i1 as f64) as f32;
    let i0 = i1.saturating_sub(1);
    let i2 = (i1 + 1).min(n - 1);
    let i3 = (i1 + 2).min(n - 1);

    let y0 = buf[i0];
    let y1 = buf[i1];
    let y2 = buf[i2];
    let y3 = buf[i3];

    let c0 = y1;
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

    ((c3 * t + c2) * t + c1) * t + c0
}

/// Resample a mono buffer at `rate` using 4-point cubic Hermite interpolation.
///
/// `rate > 1.0` plays faster (shorter output, higher pitch); `rate < 1.0` plays slower
/// (longer output, lower pitch). Output length is `round(input.len() / rate)`.
#[must_use]
pub fn resample_hermite(input: &[f32], rate: f64) -> Vec<f32> {
    if input.is_empty() {
        return Vec::new();
    }
    let r = rate.clamp(0.125, 8.0);
    if (r - 1.0).abs() < 1e-6 {
        return input.to_vec();
    }
    let out_len = ((input.len() as f64) / r).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = (i as f64) * r;
        out.push(hermite_sample(input, pos));
    }
    out
}

/// Resample a stereo buffer pair at `rate` using 4-point cubic Hermite interpolation.
#[must_use]
pub fn resample_hermite_stereo(left: &[f32], right: &[f32], rate: f64) -> (Vec<f32>, Vec<f32>) {
    (resample_hermite(left, rate), resample_hermite(right, rate))
}

/// Pitch-preserving **WSOLA (Waveform Similarity Overlap-Add)** time-stretcher for mono audio.
///
/// Uses the same playback-rate convention as [`resample_hermite`]:
/// - `rate = 1.5` plays 1.5x faster (output length `~input.len() / 1.5`) while preserving pitch.
/// - `rate = 0.75` plays 0.75x slower (output length `~input.len() / 0.75`) while preserving pitch.
#[must_use]
pub fn wsola_time_stretch(input: &[f32], rate: f64, sample_rate: u32) -> Vec<f32> {
    let (out, _) = wsola_time_stretch_stereo(input, input, rate, sample_rate);
    out
}

/// Phase-locked stereo **WSOLA** time-stretcher.
///
/// Computes waveform similarity lags from the mono sum and applies identical window offsets
/// to both left and right channels so stereo imaging stays rock-solid with zero comb-phasing.
#[must_use]
pub fn wsola_time_stretch_stereo(
    left: &[f32],
    right: &[f32],
    rate: f64,
    sample_rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    let n = left.len().min(right.len());
    if n == 0 {
        return (Vec::new(), Vec::new());
    }
    let r = rate.clamp(0.25, 4.0);
    if (r - 1.0).abs() < 1e-4 {
        return (left[..n].to_vec(), right[..n].to_vec());
    }

    let target_len = ((n as f64) / r).round().max(1.0) as usize;
    if n < 128 {
        return resample_hermite_stereo(&left[..n], &right[..n], r);
    }

    let sr = f64::from(sample_rate.max(8000));
    let mut win_len = ((0.036 * sr).round() as usize).clamp(256, 4096);
    if win_len > n / 2 {
        win_len = (n / 2).max(64);
    }
    win_len &= !1; // enforce even length for exact 50% COLA Hann overlap
    let hs = win_len / 2;
    let ha = (hs as f64) * r;
    let search_delta = (win_len / 3).clamp(32, 768) as isize;
    let max_start = n.saturating_sub(win_len);

    // Periodic Hann window guarantees win[i] + win[i + hs] == 1.0 identically
    let mut win = vec![0.0_f64; win_len];
    for (i, w) in win.iter_mut().enumerate() {
        *w = 0.5 * (1.0 - (2.0 * PI * (i as f64) / (win_len as f64)).cos());
    }

    // Mono guide track for stereo phase-locked similarity search
    let mut mono = vec![0.0_f32; n];
    for i in 0..n {
        mono[i] = 0.5 * (left[i] + right[i]);
    }

    let alloc_len = target_len + win_len;
    let mut out_l = vec![0.0_f64; alloc_len];
    let mut out_r = vec![0.0_f64; alloc_len];
    let mut norm = vec![0.0_f64; alloc_len];

    // Frame 0: anchor at sample 0
    for i in 0..win_len {
        let w = win[i];
        out_l[i] += f64::from(left[i]) * w;
        out_r[i] += f64::from(right[i]) * w;
        norm[i] += w;
    }

    let mut prev_pos: usize = 0;
    let mut frame_idx: usize = 1;
    loop {
        let out_pos = frame_idx * hs;
        if out_pos >= target_len {
            break;
        }

        let nom = ((frame_idx as f64) * ha).round() as isize;
        let lo = (nom - search_delta).clamp(0, max_start as isize) as usize;
        let hi = (nom + search_delta).clamp(0, max_start as isize) as usize;
        let nat_pos = prev_pos + hs;

        let best_pos = if nat_pos + win_len <= n && hi > lo {
            find_best_wsola_offset(&mono, nat_pos, lo, hi, win_len)
        } else {
            (nom.clamp(0, max_start as isize)) as usize
        };

        for i in 0..win_len {
            let w = win[i];
            let src = best_pos + i;
            out_l[out_pos + i] += f64::from(left[src]) * w;
            out_r[out_pos + i] += f64::from(right[src]) * w;
            norm[out_pos + i] += w;
        }

        prev_pos = best_pos;
        frame_idx += 1;
    }

    let mut res_l = vec![0.0_f32; target_len];
    let mut res_r = vec![0.0_f32; target_len];
    for i in 0..target_len {
        let nw = norm[i];
        if nw > 1e-4 {
            res_l[i] = (out_l[i] / nw) as f32;
            res_r[i] = (out_r[i] / nw) as f32;
        }
    }
    (res_l, res_r)
}

/// Coarse-to-fine normalized cross-correlation search for WSOLA overlap matching.
fn find_best_wsola_offset(
    mono: &[f32],
    nat_pos: usize,
    lo: usize,
    hi: usize,
    win_len: usize,
) -> usize {
    let tmpl = &mono[nat_pos..nat_pos + win_len];
    let coarse_stride: usize = if win_len >= 512 { 4 } else { 2 };

    let mut tmpl_energy = 0.0_f64;
    let mut j = 0;
    while j < win_len {
        let v = f64::from(tmpl[j]);
        tmpl_energy += v * v;
        j += coarse_stride;
    }
    if tmpl_energy < 1e-10 {
        return lo.midpoint(hi);
    }

    let mut best_pos = lo;
    let mut best_score = f64::NEG_INFINITY;

    // Stage 1: coarse search (step = 4 samples)
    let mut cand = lo;
    while cand <= hi {
        let mut dot = 0.0_f64;
        let mut cand_e = 0.0_f64;
        let mut k = 0;
        while k < win_len {
            let a = f64::from(tmpl[k]);
            let b = f64::from(mono[cand + k]);
            dot += a * b;
            cand_e += b * b;
            k += coarse_stride;
        }
        let denom = (tmpl_energy * cand_e).sqrt() + 1e-9;
        let score = dot / denom;
        if score > best_score {
            best_score = score;
            best_pos = cand;
        }
        cand += 4;
    }

    // Stage 2: exact sample-level refinement around coarse winner
    let ref_lo = best_pos.saturating_sub(4).max(lo);
    let ref_hi = (best_pos + 4).min(hi);
    let mut full_tmpl_e = 0.0_f64;
    for &s in tmpl {
        let v = f64::from(s);
        full_tmpl_e += v * v;
    }
    let mut fine_best = best_pos;
    let mut fine_score = f64::NEG_INFINITY;
    for pos in ref_lo..=ref_hi {
        let mut dot = 0.0_f64;
        let mut ce = 0.0_f64;
        for k in 0..win_len {
            let a = f64::from(tmpl[k]);
            let b = f64::from(mono[pos + k]);
            dot += a * b;
            ce += b * b;
        }
        let score = dot / ((full_tmpl_e * ce).sqrt() + 1e-9);
        if score > fine_score {
            fine_score = score;
            fine_best = pos;
        }
    }
    fine_best
}

/// Render an audio clip with reverse, rate/WSOLA stretch, offset, duration, fades, de-click,
/// gain, and constant-power pan.
#[must_use]
pub fn render_clip(
    left: &[f32],
    right: &[f32],
    spec: &ClipPlaybackSpec,
    sample_rate: u32,
) -> (Vec<f32>, Vec<f32>) {
    let n = left.len().min(right.len());
    if n == 0 {
        return (Vec::new(), Vec::new());
    }

    let (mut buf_l, mut buf_r) = if spec.reversed {
        (
            left[..n].iter().copied().rev().collect::<Vec<f32>>(),
            right[..n].iter().copied().rev().collect::<Vec<f32>>(),
        )
    } else {
        (left[..n].to_vec(), right[..n].to_vec())
    };

    let rate = spec.playback_rate.clamp(0.25, 4.0);
    if (rate - 1.0).abs() > 1e-4 {
        (buf_l, buf_r) = if spec.keep_pitch {
            wsola_time_stretch_stereo(&buf_l, &buf_r, rate, sample_rate)
        } else {
            resample_hermite_stereo(&buf_l, &buf_r, rate)
        };
    }

    if spec.offset_samples >= buf_l.len() {
        return (Vec::new(), Vec::new());
    }
    if spec.offset_samples > 0 {
        buf_l.drain(..spec.offset_samples);
        buf_r.drain(..spec.offset_samples);
    }

    if let Some(max_dur) = spec.duration_samples {
        let keep = max_dur.min(buf_l.len());
        buf_l.truncate(keep);
        buf_r.truncate(keep);
    }

    let len = buf_l.len();
    if len == 0 {
        return (buf_l, buf_r);
    }

    // Fade-in & de-click
    let eff_fi = spec.fade_in_samples.max(spec.declick_samples).min(len / 2);
    if eff_fi > 1 {
        let denom = (eff_fi - 1) as f32;
        for i in 0..eff_fi {
            let g = (i as f32) / denom;
            buf_l[i] *= g;
            buf_r[i] *= g;
        }
    }

    // Fade-out & de-click
    let eff_fo = spec.fade_out_samples.max(spec.declick_samples).min(len / 2);
    if eff_fo > 1 {
        let denom = (eff_fo - 1) as f32;
        for i in 0..eff_fo {
            let idx = len - eff_fo + i;
            let g = 1.0 - (i as f32) / denom;
            buf_l[idx] *= g;
            buf_r[idx] *= g;
        }
    }

    // Gain & constant-power pan
    let pan_rad = (f64::from(spec.pan.clamp(-1.0, 1.0)) + 1.0) * 0.25 * PI;
    let gl = (pan_rad.cos() * std::f64::consts::SQRT_2) as f32 * spec.gain;
    let gr = (pan_rad.sin() * std::f64::consts::SQRT_2) as f32 * spec.gain;
    for i in 0..len {
        buf_l[i] *= gl;
        buf_r[i] *= gr;
    }

    (buf_l, buf_r)
}

/// Map a General MIDI drum pitch number (`35..=56`) to Virgo's drum kit sample key.
#[must_use]
pub const fn midi_note_to_drum_key(pitch: i32) -> &'static str {
    match pitch {
        35 | 36 => "kick",
        37 | 39 => "clap",
        38 | 40 => "snare",
        41 | 43 | 45 | 47 => "tom",
        42 | 44 => "chh",
        46 => "ohh",
        49 | 51 => "crash",
        _ => "perc",
    }
}

#[derive(Debug, Clone)]
struct SamplerVoice {
    active: bool,
    note: i32,
    buffer: Option<Arc<StereoSampleBuffer>>,
    pos: f64,
    rate: f64,
    gain_l: f32,
    gain_r: f32,
    releasing: bool,
    env: f32,
    release_step: f32,
    age: u64,
}

impl Default for SamplerVoice {
    fn default() -> Self {
        Self {
            active: false,
            note: 60,
            buffer: None,
            pos: 0.0,
            rate: 1.0,
            gain_l: 1.0,
            gain_r: 1.0,
            releasing: false,
            env: 1.0,
            release_step: 0.001,
            age: 0,
        }
    }
}

/// Real-time zero-allocation polyphonic one-shot & chromatic sample playback engine.
#[derive(Debug, Clone)]
pub struct SamplePlayer {
    sample_rate: u32,
    voices: Vec<SamplerVoice>,
    age_counter: u64,
}

impl SamplePlayer {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        Self {
            sample_rate: sample_rate.max(8000),
            voices: vec![SamplerVoice::default(); MAX_SAMPLER_VOICES],
            age_counter: 0,
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        self.sample_rate = sample_rate.max(8000);
    }

    fn allocate_slot(&self) -> usize {
        for (i, v) in self.voices.iter().enumerate() {
            if !v.active {
                return i;
            }
        }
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

    /// Trigger a drum/SFX one-shot sample at native pitch.
    pub fn trigger_oneshot(
        &mut self,
        buffer: Arc<StereoSampleBuffer>,
        velocity: i32,
        pan: f32,
        gain: f32,
    ) {
        self.trigger_pitched(buffer, 60, 60, velocity, pan, gain);
    }

    /// Trigger a chromatic sample pitched relative to `root_note`.
    pub fn trigger_pitched(
        &mut self,
        buffer: Arc<StereoSampleBuffer>,
        midi_note: i32,
        root_note: i32,
        velocity: i32,
        pan: f32,
        gain: f32,
    ) {
        if buffer.is_empty() {
            return;
        }
        let slot = self.allocate_slot();
        self.age_counter = self.age_counter.wrapping_add(1);
        let pitch_ratio = 2.0_f64.powf(f64::from(midi_note - root_note) / 12.0);
        let sr_ratio = f64::from(buffer.sample_rate) / f64::from(self.sample_rate);
        let vel_gain = (f32::from(velocity.clamp(1, 127) as u8) / 127.0).powf(1.15) * gain;
        let pan_rad = (f64::from(pan.clamp(-1.0, 1.0)) + 1.0) * 0.25 * PI;
        let gl = (pan_rad.cos() * std::f64::consts::SQRT_2) as f32 * vel_gain;
        let gr = (pan_rad.sin() * std::f64::consts::SQRT_2) as f32 * vel_gain;

        let v = &mut self.voices[slot];
        v.active = true;
        v.note = midi_note;
        v.buffer = Some(buffer);
        v.pos = 0.0;
        v.rate = (pitch_ratio * sr_ratio).clamp(0.0625, 16.0);
        v.gain_l = gl;
        v.gain_r = gr;
        v.releasing = false;
        v.env = 1.0;
        v.release_step = 1.0 / (0.12 * self.sample_rate as f32).max(16.0);
        v.age = self.age_counter;
    }

    /// Begin smooth release fade on any active voices matching `midi_note`.
    pub fn note_off(&mut self, midi_note: i32) {
        for v in &mut self.voices {
            if v.active && v.note == midi_note {
                v.releasing = true;
            }
        }
    }

    /// Stop all voices immediately.
    pub fn stop_all(&mut self) {
        for v in &mut self.voices {
            v.active = false;
            v.buffer = None;
        }
    }

    /// Zero-allocation stereo block synthesis (overwrites `left` and `right`).
    pub fn process_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        let n = left.len().min(right.len());
        left[..n].fill(0.0);
        right[..n].fill(0.0);
        if n == 0 {
            return;
        }

        for v in &mut self.voices {
            if !v.active {
                continue;
            }
            let Some(ref buf) = v.buffer else {
                v.active = false;
                continue;
            };
            let max_pos = buf.len().saturating_sub(1) as f64;
            for i in 0..n {
                if v.pos >= max_pos {
                    v.active = false;
                    break;
                }
                let sl = hermite_sample(&buf.left, v.pos);
                let sr = hermite_sample(&buf.right, v.pos);
                let env = v.env;
                left[i] += sl * v.gain_l * env;
                right[i] += sr * v.gain_r * env;
                v.pos += v.rate;
                if v.releasing {
                    v.env -= v.release_step;
                    if v.env <= 0.0 {
                        v.active = false;
                        break;
                    }
                }
            }
            if !v.active {
                v.buffer = None;
            }
        }
    }
}
