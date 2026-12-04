//! Lock-free atomic metering & transport telemetry bank for 60 Hz UI streaming.
//!
//! Uses exclusively `AtomicBool`, `AtomicU32`, and `AtomicU64` — ZERO mutexes on the RT thread.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

/// Maximum number of individual stereo track meters tracked in [`MeterBank`].
pub const MAX_TRACK_METERS: usize = 64;

/// EWMA smoothing factor for real-time DSP CPU load reporting.
const CPU_EWMA_ALPHA: f32 = 0.15;

/// Convert a non-negative finite linear peak sample to a monotonically ordered `u32` bit pattern.
///
/// For IEEE-754 `f32` values `>= +0.0` (finite), unsigned integer ordering matches floating-point
/// ordering identically, allowing single-instruction wait-free `fetch_max` peak latching.
#[inline]
fn peak_to_ordered_bits(peak: f32) -> u32 {
    if peak.is_finite() && peak > 0.0 {
        peak.to_bits()
    } else {
        0
    }
}

/// Serializable telemetry snapshot captured at ~60 Hz for React `<canvas>` meters & playhead.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MeterSnapshot {
    pub playing: bool,
    pub recording: bool,
    pub bpm: f64,
    pub beat_pos: f64,
    pub sample_pos: u64,
    pub count_in_beats_remaining: f32,
    pub master_peak_l: f32,
    pub master_peak_r: f32,
    pub track_peaks: Vec<(f32, f32)>,
    pub cpu_load_pct: f32,
    pub underruns: u64,
    pub active_sample_rate: u32,
    pub active_buffer_frames: u32,
}

/// Lock-free atomic telemetry shared between the real-time audio thread and the UI/MIDI threads.
///
/// Peak values use wait-free max-latching (`fetch_max`) so transient peaks occurring between
/// 60 Hz UI frames are never missed, and are atomically cleared on read via [`MeterBank::take_snapshot`].
#[derive(Debug)]
pub struct MeterBank {
    playing: AtomicBool,
    recording: AtomicBool,
    bpm_bits: AtomicU64,
    beat_pos_bits: AtomicU64,
    sample_pos: AtomicU64,
    count_in_beats_bits: AtomicU32,
    master_peak_l_bits: AtomicU32,
    master_peak_r_bits: AtomicU32,
    track_peaks: [(AtomicU32, AtomicU32); MAX_TRACK_METERS],
    cpu_load_pct_bits: AtomicU32,
    underruns: AtomicU64,
    active_sample_rate: AtomicU32,
    active_buffer_frames: AtomicU32,
}

impl Default for MeterBank {
    fn default() -> Self {
        Self::new()
    }
}

impl MeterBank {
    /// Allocate a zero-initialized lock-free [`MeterBank`].
    #[must_use]
    pub fn new() -> Self {
        Self {
            playing: AtomicBool::new(false),
            recording: AtomicBool::new(false),
            bpm_bits: AtomicU64::new(118.0_f64.to_bits()),
            beat_pos_bits: AtomicU64::new(0.0_f64.to_bits()),
            sample_pos: AtomicU64::new(0),
            count_in_beats_bits: AtomicU32::new(0.0_f32.to_bits()),
            master_peak_l_bits: AtomicU32::new(0),
            master_peak_r_bits: AtomicU32::new(0),
            track_peaks: std::array::from_fn(|_| (AtomicU32::new(0), AtomicU32::new(0))),
            cpu_load_pct_bits: AtomicU32::new(0.0_f32.to_bits()),
            underruns: AtomicU64::new(0),
            active_sample_rate: AtomicU32::new(48_000),
            active_buffer_frames: AtomicU32::new(256),
        }
    }

    /// Publish live transport playhead state from the RT thread.
    #[inline]
    pub fn publish_transport(
        &self,
        playing: bool,
        recording: bool,
        bpm: f64,
        beat_pos: f64,
        sample_pos: u64,
        count_in_beats_remaining: f32,
    ) {
        self.playing.store(playing, Ordering::Release);
        self.recording.store(recording, Ordering::Release);
        self.bpm_bits.store(bpm.to_bits(), Ordering::Relaxed);
        self.beat_pos_bits.store(beat_pos.to_bits(), Ordering::Relaxed);
        self.sample_pos.store(sample_pos, Ordering::Relaxed);
        self.count_in_beats_bits
            .store(count_in_beats_remaining.to_bits(), Ordering::Relaxed);
    }

    /// Latch master stereo peak levels using wait-free atomic max.
    #[inline]
    pub fn latch_master_peaks(&self, peak_l: f32, peak_r: f32) {
        self.master_peak_l_bits
            .fetch_max(peak_to_ordered_bits(peak_l), Ordering::Relaxed);
        self.master_peak_r_bits
            .fetch_max(peak_to_ordered_bits(peak_r), Ordering::Relaxed);
    }

    /// Latch per-track stereo peak levels (up to [`MAX_TRACK_METERS`]) using wait-free atomic max.
    #[inline]
    pub fn latch_track_peaks(&self, peaks: &[(f32, f32)]) {
        for (slot, &(peak_l, peak_r)) in self.track_peaks.iter().zip(peaks.iter()) {
            let bits_l = peak_to_ordered_bits(peak_l);
            let bits_r = peak_to_ordered_bits(peak_r);
            if bits_l != 0 {
                slot.0.fetch_max(bits_l, Ordering::Relaxed);
            }
            if bits_r != 0 {
                slot.1.fetch_max(bits_r, Ordering::Relaxed);
            }
        }
    }

    /// Update EWMA DSP CPU load percentage and increment the underrun counter if the block
    /// processing time exceeded the audio buffer budget.
    #[inline]
    pub fn record_dsp_timing(&self, block_duration_secs: f64, buffer_budget_secs: f64) {
        if !buffer_budget_secs.is_finite() || buffer_budget_secs <= 0.0 {
            return;
        }
        let inst_pct = ((block_duration_secs / buffer_budget_secs) * 100.0).clamp(0.0, 999.9) as f32;
        let prev_pct = f32::from_bits(self.cpu_load_pct_bits.load(Ordering::Relaxed));
        let smoothed = if prev_pct == 0.0 || !prev_pct.is_finite() {
            inst_pct
        } else {
            prev_pct * (1.0 - CPU_EWMA_ALPHA) + inst_pct * CPU_EWMA_ALPHA
        };
        self.cpu_load_pct_bits
            .store(smoothed.to_bits(), Ordering::Relaxed);

        if block_duration_secs > buffer_budget_secs {
            self.underruns.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Increment the audio underrun counter directly.
    #[inline]
    pub fn increment_underruns(&self) {
        self.underruns.fetch_add(1, Ordering::Relaxed);
    }

    /// Reset the cumulative underrun counter to zero.
    pub fn reset_underruns(&self) {
        self.underruns.store(0, Ordering::Relaxed);
    }

    /// Publish active hardware sample rate and callback buffer frame count.
    #[inline]
    pub fn set_stream_format(&self, sample_rate: u32, buffer_frames: u32) {
        self.active_sample_rate.store(sample_rate, Ordering::Relaxed);
        self.active_buffer_frames
            .store(buffer_frames, Ordering::Relaxed);
    }

    /// Returns whether transport playback is currently active.
    #[must_use]
    #[inline]
    pub fn is_playing(&self) -> bool {
        self.playing.load(Ordering::Acquire)
    }

    /// Returns whether active audio/MIDI recording is currently engaged (after any count-in).
    #[must_use]
    #[inline]
    pub fn is_recording(&self) -> bool {
        self.recording.load(Ordering::Acquire)
    }

    /// Current transport tempo in BPM.
    #[must_use]
    #[inline]
    pub fn bpm(&self) -> f64 {
        f64::from_bits(self.bpm_bits.load(Ordering::Relaxed))
    }

    /// Current transport playhead position in quarter-note beats.
    #[must_use]
    #[inline]
    pub fn beat_pos(&self) -> f64 {
        f64::from_bits(self.beat_pos_bits.load(Ordering::Relaxed))
    }

    /// Current transport sample counter.
    #[must_use]
    #[inline]
    pub fn sample_pos(&self) -> u64 {
        self.sample_pos.load(Ordering::Relaxed)
    }

    /// Remaining count-in beats (`0.0` when not counting in).
    #[must_use]
    #[inline]
    pub fn count_in_beats_remaining(&self) -> f32 {
        f32::from_bits(self.count_in_beats_bits.load(Ordering::Relaxed))
    }

    /// Active stream sample rate in Hz.
    #[must_use]
    #[inline]
    pub fn active_sample_rate(&self) -> u32 {
        self.active_sample_rate.load(Ordering::Relaxed)
    }

    /// Active stream buffer size in frames.
    #[must_use]
    #[inline]
    pub fn active_buffer_frames(&self) -> u32 {
        self.active_buffer_frames.load(Ordering::Relaxed)
    }

    /// Total observed audio buffer underruns.
    #[must_use]
    #[inline]
    pub fn underruns(&self) -> u64 {
        self.underruns.load(Ordering::Relaxed)
    }

    /// Atomically capture a [`MeterSnapshot`] and clear all latched master and track peaks
    /// (`swap(0)`) for the next UI display interval.
    #[must_use]
    pub fn take_snapshot(&self) -> MeterSnapshot {
        let master_peak_l = f32::from_bits(self.master_peak_l_bits.swap(0, Ordering::AcqRel));
        let master_peak_r = f32::from_bits(self.master_peak_r_bits.swap(0, Ordering::AcqRel));

        let mut track_peaks = Vec::with_capacity(MAX_TRACK_METERS);
        for (l_atom, r_atom) in &self.track_peaks {
            let l = f32::from_bits(l_atom.swap(0, Ordering::AcqRel));
            let r = f32::from_bits(r_atom.swap(0, Ordering::AcqRel));
            track_peaks.push((l, r));
        }

        MeterSnapshot {
            playing: self.playing.load(Ordering::Acquire),
            recording: self.recording.load(Ordering::Acquire),
            bpm: f64::from_bits(self.bpm_bits.load(Ordering::Relaxed)),
            beat_pos: f64::from_bits(self.beat_pos_bits.load(Ordering::Relaxed)),
            sample_pos: self.sample_pos.load(Ordering::Relaxed),
            count_in_beats_remaining: f32::from_bits(
                self.count_in_beats_bits.load(Ordering::Relaxed),
            ),
            master_peak_l,
            master_peak_r,
            track_peaks,
            cpu_load_pct: f32::from_bits(self.cpu_load_pct_bits.load(Ordering::Relaxed)),
            underruns: self.underruns.load(Ordering::Relaxed),
            active_sample_rate: self.active_sample_rate.load(Ordering::Relaxed),
            active_buffer_frames: self.active_buffer_frames.load(Ordering::Relaxed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meter_bank_latches_max_peaks_and_clears_on_take_snapshot() -> Result<(), serde_json::Error> {
        let bank = MeterBank::new();

        bank.publish_transport(true, true, 128.0, 12.25, 588_000, 1.5);
        bank.set_stream_format(48_000, 128);

        // Latch multiple callbacks between UI frames: peak hold must keep the maximum.
        bank.latch_master_peaks(0.35, 0.20);
        bank.latch_master_peaks(0.92, 0.77);
        bank.latch_master_peaks(0.41, 0.15);
        // Non-finite / negative values must never poison atomic peak bits.
        bank.latch_master_peaks(f32::NAN, f32::INFINITY);
        bank.latch_master_peaks(-5.0, -0.0);

        let mut trk = [(0.0_f32, 0.0_f32); MAX_TRACK_METERS];
        trk[0] = (0.60, 0.55);
        trk[63] = (0.12, 0.88);
        bank.latch_track_peaks(&trk);
        trk[0] = (0.20, 0.85);
        bank.latch_track_peaks(&trk);

        let snap1 = bank.take_snapshot();
        assert!(snap1.playing);
        assert!(snap1.recording);
        assert!((snap1.bpm - 128.0).abs() < 1e-9);
        assert!((snap1.beat_pos - 12.25).abs() < 1e-9);
        assert_eq!(snap1.sample_pos, 588_000);
        assert!((snap1.count_in_beats_remaining - 1.5).abs() < 1e-6);
        assert!((snap1.master_peak_l - 0.92).abs() < 1e-6);
        assert!((snap1.master_peak_r - 0.77).abs() < 1e-6);
        assert_eq!(snap1.track_peaks.len(), MAX_TRACK_METERS);
        assert!((snap1.track_peaks[0].0 - 0.60).abs() < 1e-6);
        assert!((snap1.track_peaks[0].1 - 0.85).abs() < 1e-6);
        assert!((snap1.track_peaks[63].0 - 0.12).abs() < 1e-6);
        assert!((snap1.track_peaks[63].1 - 0.88).abs() < 1e-6);
        assert_eq!(snap1.active_sample_rate, 48_000);
        assert_eq!(snap1.active_buffer_frames, 128);

        // JSON round-trip check for 60 Hz UI transport.
        let json = serde_json::to_string(&snap1)?;
        let decoded: MeterSnapshot = serde_json::from_str(&json)?;
        assert_eq!(decoded.sample_pos, snap1.sample_pos);
        assert_eq!(decoded.track_peaks.len(), MAX_TRACK_METERS);

        // Second snapshot immediately after must observe cleared peak latches (swap(0)).
        let snap2 = bank.take_snapshot();
        assert_eq!(snap2.master_peak_l, 0.0);
        assert_eq!(snap2.master_peak_r, 0.0);
        assert_eq!(snap2.track_peaks[0], (0.0, 0.0));
        assert_eq!(snap2.track_peaks[63], (0.0, 0.0));
        Ok(())
    }

    #[test]
    fn meter_bank_tracks_ewma_cpu_and_underruns() {
        let bank = MeterBank::new();

        // 1ms block in 5ms budget => 20% CPU, 0 underruns.
        bank.record_dsp_timing(0.001, 0.005);
        let s1 = bank.take_snapshot();
        assert!((s1.cpu_load_pct - 20.0).abs() < 0.01);
        assert_eq!(s1.underruns, 0);

        // 7ms block in 5ms budget => 140% instantaneous -> EWMA moves up, underruns increments.
        bank.record_dsp_timing(0.007, 0.005);
        let s2 = bank.take_snapshot();
        let expected = 20.0 * 0.85 + 140.0 * 0.15;
        assert!((s2.cpu_load_pct - expected).abs() < 0.05);
        assert_eq!(s2.underruns, 1);

        bank.reset_underruns();
        assert_eq!(bank.underruns(), 0);
    }
}
