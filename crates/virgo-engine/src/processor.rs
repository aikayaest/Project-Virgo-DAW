//! Audio graph processor trait, live MIDI event types, transport snapshot, and
//! built-in metronome / silent processor.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::f32::consts::TAU;
use virgo_model::{SynthParams, TransportState};

/// Heap-allocated FX slot parameter payload bounced back to the UI thread via reclaim ring
/// so the real-time audio thread NEVER drops `String` or `serde_json::Map`.
#[derive(Debug, Clone)]
pub struct LiveFxModuleUpdate {
    pub fx_id: String,
    pub enabled: bool,
    pub params: Map<String, Value>,
}

/// Lock-free, in-place live parameter update delivered to [`AudioGraphProcessor::apply_live_param`]
/// so fader drags, pan knobs, mute/solo, send tweaks, master volume, synth knobs, and FX knobs
/// NEVER destroy/recreate the running audio graph or drop ringing voices/reverb tails.
#[derive(Debug, Clone)]
pub enum LiveParamUpdate {
    /// Update a track's mixer channel state in place by track index.
    TrackMixer {
        track_index: usize,
        audible: bool,
        armed: bool,
        volume: f32,
        pan: f32,
        send_reverb: f32,
        send_delay: f32,
    },
    /// Update only a track's effective audibility (after mute/solo toggles).
    TrackAudible { track_index: usize, audible: bool },
    /// Update master output volume scalar.
    MasterVolume(f32),
    /// Update a `PolySynth` track's parameters in place; caller's `Box` is returned via reclaim ring
    /// so zero deallocation ever occurs on the real-time audio thread.
    TrackSynth {
        track_index: usize,
        params: Box<SynthParams>,
    },
    /// Update an existing track insert FX module in place; `Box` is returned via reclaim ring.
    TrackFx {
        track_index: usize,
        module: Box<LiveFxModuleUpdate>,
    },
    /// Update an existing master insert FX module in place; `Box` is returned via reclaim ring.
    MasterFx { module: Box<LiveFxModuleUpdate> },
}

/// Real-time live MIDI event routed directly into the active [`AudioGraphProcessor`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LiveMidiEvent {
    /// Trigger a note on an optional specific track (or the currently armed track when `None`).
    NoteOn {
        track_index: Option<usize>,
        pitch: u8,
        velocity: u8,
    },
    /// Release a note on an optional specific track (or all active tracks when `None`).
    NoteOff {
        track_index: Option<usize>,
        pitch: u8,
    },
    /// Immediately silence all sounding live voices (MIDI CC 123 / Panic).
    AllNotesOff,
    /// Continuous controller message (e.g., CC 64 sustain pedal, CC 1 mod wheel).
    ControlChange { cc: u8, value: u8 },
    /// 14-bit signed pitch bend centered at `0` (`-8192..=8191`).
    PitchBend { value: i16 },
}

/// Immutable transport state passed to [`AudioGraphProcessor::process_block`] for each render block.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TransportSnapshot {
    pub playing: bool,
    pub recording: bool,
    pub bpm: f64,
    pub time_sig_num: u8,
    pub time_sig_den: u8,
    pub sample_pos: u64,
    pub beat_pos: f64,
    pub loop_enabled: bool,
    pub loop_start_beat: f64,
    pub loop_end_beat: f64,
    pub metronome_enabled: bool,
    pub count_in_beats_remaining: f64,
}

impl Default for TransportSnapshot {
    fn default() -> Self {
        Self {
            playing: false,
            recording: false,
            bpm: 118.0,
            time_sig_num: 4,
            time_sig_den: 4,
            sample_pos: 0,
            beat_pos: 0.0,
            loop_enabled: true,
            loop_start_beat: 0.0,
            loop_end_beat: 16.0,
            metronome_enabled: false,
            count_in_beats_remaining: 0.0,
        }
    }
}

impl TransportSnapshot {
    /// Build a transport snapshot initialized from a serializable [`virgo_model::TransportState`].
    #[must_use]
    pub fn from_model(state: &TransportState) -> Self {
        let bpm = if state.bpm.is_finite() {
            state.bpm.clamp(20.0, 300.0)
        } else {
            118.0
        };
        let time_sig_num = state.time_signature_num.clamp(1, 16) as u8;
        let time_sig_den = match state.time_signature_den {
            1 | 2 | 4 | 8 | 16 => state.time_signature_den as u8,
            _ => 4,
        };
        let loop_start = if state.loop_start_beat.is_finite() {
            state.loop_start_beat.max(0.0)
        } else {
            0.0
        };
        let loop_end = if state.loop_end_beat.is_finite() {
            state.loop_end_beat.max(loop_start)
        } else {
            loop_start + 16.0
        };

        Self {
            playing: false,
            recording: false,
            bpm,
            time_sig_num,
            time_sig_den,
            sample_pos: 0,
            beat_pos: 0.0,
            loop_enabled: state.loop_enabled,
            loop_start_beat: loop_start,
            loop_end_beat: loop_end,
            metronome_enabled: state.metronome_enabled,
            count_in_beats_remaining: 0.0,
        }
    }

    /// Number of quarter-note beats in one musical bar under the active time signature.
    #[must_use]
    pub fn beats_per_bar(&self) -> f64 {
        let num = f64::from(self.time_sig_num.max(1));
        let den = f64::from(self.time_sig_den.max(1));
        num * (4.0 / den)
    }

    /// Number of audio samples per quarter-note beat at `sample_rate`.
    #[must_use]
    pub fn samples_per_beat(&self, sample_rate: u32) -> f64 {
        let sr = f64::from(sample_rate.max(1));
        let bpm = if self.bpm.is_finite() {
            self.bpm.clamp(20.0, 300.0)
        } else {
            118.0
        };
        sr * 60.0 / bpm
    }

    /// Number of quarter-note beats elapsed per single audio sample at `sample_rate`.
    #[must_use]
    pub fn beats_per_sample(&self, sample_rate: u32) -> f64 {
        1.0 / self.samples_per_beat(sample_rate)
    }
}

/// Real-time audio rendering graph owned exclusively by the audio callback thread.
///
/// Implementations MUST be completely lock-free and allocation-free inside all trait methods.
pub trait AudioGraphProcessor: Send + 'static {
    /// Render one stereo audio block into `left` and `right` (which start zero-initialized).
    ///
    /// Per-track linear peak levels `(peak_l, peak_r)` may be written into `track_peaks_out`
    /// (up to `track_peaks_out.len()` tracks).
    fn process_block(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        sample_rate: u32,
        transport: &TransportSnapshot,
        track_peaks_out: &mut [(f32, f32)],
    );

    /// Handle an incoming real-time MIDI event (virtual keyboard, MIDI controller, preview note).
    fn handle_live_midi(&mut self, event: LiveMidiEvent);

    /// Called when the transport playhead jumps (seek, loop wrap, or stop-to-zero).
    fn on_seek(&mut self, beat: f64, sample_pos: u64);

    /// Called when transport playback pauses or stops; implementations must silence hanging notes.
    fn on_stop(&mut self);

    /// Apply a lock-free in-place parameter update without resetting voices or FX tails.
    fn apply_live_param(&mut self, _update: &LiveParamUpdate) {}
}

/// Zero-allocation, sample-accurate stereo metronome click synthesizer.
///
/// Generates a crisp percussive click with an accented high-pitched downbeat on beat 1 of each bar
/// and a softer click on subsequent beats, active during count-in or when metronome playback is on.
#[derive(Debug, Clone)]
pub struct MetronomeGenerator {
    phase: f32,
    phase_inc: f32,
    env: f32,
    env_decay: f32,
    gain: f32,
    last_playback_beat: Option<i64>,
    last_count_in_tick: Option<i64>,
}

impl Default for MetronomeGenerator {
    fn default() -> Self {
        Self::new()
    }
}

impl MetronomeGenerator {
    /// Create a fresh idle metronome click generator.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            phase: 0.0,
            phase_inc: 0.0,
            env: 0.0,
            env_decay: 0.995,
            gain: 0.0,
            last_playback_beat: None,
            last_count_in_tick: None,
        }
    }

    /// Reset beat-boundary tracking (called on seek, play start, or loop wrap) without
    /// hard-clipping any currently decaying click tail.
    pub fn reset_trigger_state(&mut self) {
        self.last_playback_beat = None;
        self.last_count_in_tick = None;
    }

    /// Hard-silence any ringing click and reset all trigger state.
    pub fn reset_all(&mut self) {
        self.phase = 0.0;
        self.env = 0.0;
        self.gain = 0.0;
        self.last_playback_beat = None;
        self.last_count_in_tick = None;
    }

    /// Trigger a crisp digital woodblock click (`accent = true` for bar downbeat).
    fn trigger(&mut self, sample_rate: u32, accent: bool) {
        let sr = (sample_rate.max(1)) as f32;
        let freq_hz: f32 = if accent { 1560.0 } else { 1040.0 };
        let decay_tau_s: f32 = if accent { 0.0065 } else { 0.0052 };

        self.phase = 0.0;
        self.phase_inc = TAU * freq_hz / sr;
        self.env = 1.0;
        self.env_decay = (-1.0 / (decay_tau_s * sr)).exp();
        self.gain = if accent { 0.36 } else { 0.22 };
    }

    /// Synthesize and mix metronome clicks additively into `left` and `right` for a sub-block
    /// whose starting transport state is `transport`.
    pub fn process_add(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        sample_rate: u32,
        transport: &TransportSnapshot,
    ) {
        let frames = left.len().min(right.len());
        if frames == 0 {
            return;
        }

        let in_count_in = transport.count_in_beats_remaining > 0.0;
        let click_active = in_count_in || (transport.playing && transport.metronome_enabled);

        if !click_active && self.env <= 1e-5 {
            self.last_playback_beat = None;
            self.last_count_in_tick = None;
            return;
        }

        let beats_per_sample = transport.beats_per_sample(sample_rate);
        let beats_per_bar = transport.beats_per_bar().round().max(1.0) as i64;
        let mut count_in_rem = transport.count_in_beats_remaining;
        let mut beat = transport.beat_pos;

        for i in 0..frames {
            if click_active {
                if count_in_rem > 0.0 {
                    // Count-in ticks on every integer ceiling: e.g. 4, 3, 2, 1.
                    let tick = count_in_rem.ceil() as i64;
                    if self.last_count_in_tick != Some(tick) && tick > 0 {
                        let accent = tick.rem_euclid(beats_per_bar) == 0;
                        self.trigger(sample_rate, accent);
                        self.last_count_in_tick = Some(tick);
                    }
                    count_in_rem = (count_in_rem - beats_per_sample).max(0.0);
                    self.last_playback_beat = None;
                } else if transport.playing && transport.metronome_enabled {
                    let beat_idx = (beat + 1e-9).floor() as i64;
                    if self.last_playback_beat != Some(beat_idx) {
                        let accent = beat_idx.rem_euclid(beats_per_bar) == 0;
                        self.trigger(sample_rate, accent);
                        self.last_playback_beat = Some(beat_idx);
                    }
                    beat += beats_per_sample;
                    self.last_count_in_tick = None;
                }
            }

            if self.env > 1e-5 {
                // Fundamental + subtle 2nd harmonic gives a clean, cutting click even on small speakers.
                let osc = self.phase.sin() + 0.22 * (self.phase * 2.0).sin();
                let sample = osc * self.env * self.gain;
                left[i] += sample;
                right[i] += sample;

                self.phase += self.phase_inc;
                if self.phase >= TAU {
                    self.phase -= TAU;
                }
                self.env *= self.env_decay;
            } else {
                self.env = 0.0;
            }
        }
    }
}

/// Default [`AudioGraphProcessor`] used before a project graph is loaded or in tests.
///
/// When `metronome_enabled` is `true` (default via [`SilentProcessor::new`]), it emits crisp
/// metronome clicks during playback/count-in when enabled in [`TransportSnapshot`], and outputs
/// pure silence otherwise. When hosted inside [`crate::RtRenderCore`], use
/// [`SilentProcessor::pure_silence`] so the render core's own sample-accurate metronome overlay
/// handles clicks without doubling.
#[derive(Debug, Clone)]
pub struct SilentProcessor {
    metronome: MetronomeGenerator,
    emit_metronome: bool,
}

impl Default for SilentProcessor {
    fn default() -> Self {
        Self::new()
    }
}

impl SilentProcessor {
    /// Create a default `SilentProcessor` that generates metronome clicks when enabled.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            metronome: MetronomeGenerator::new(),
            emit_metronome: true,
        }
    }

    /// Create a pure-silence processor (delegating metronome clicks to `RtRenderCore`).
    #[must_use]
    pub const fn pure_silence() -> Self {
        Self {
            metronome: MetronomeGenerator::new(),
            emit_metronome: false,
        }
    }
}

impl AudioGraphProcessor for SilentProcessor {
    fn process_block(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        sample_rate: u32,
        transport: &TransportSnapshot,
        track_peaks_out: &mut [(f32, f32)],
    ) {
        let frames = left.len().min(right.len());
        left[..frames].fill(0.0);
        right[..frames].fill(0.0);
        track_peaks_out.fill((0.0, 0.0));

        if self.emit_metronome {
            self.metronome
                .process_add(&mut left[..frames], &mut right[..frames], sample_rate, transport);
        }
    }

    fn handle_live_midi(&mut self, _event: LiveMidiEvent) {}

    fn on_seek(&mut self, _beat: f64, _sample_pos: u64) {
        self.metronome.reset_trigger_state();
    }

    fn on_stop(&mut self) {
        self.metronome.reset_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_snapshot_beat_math_matches_time_signatures() {
        let mut t = TransportSnapshot {
            bpm: 120.0,
            time_sig_num: 4,
            time_sig_den: 4,
            ..TransportSnapshot::default()
        };
        assert!((t.beats_per_bar() - 4.0).abs() < 1e-9);
        assert!((t.samples_per_beat(48_000) - 24_000.0).abs() < 1e-9);

        t.time_sig_num = 3;
        t.time_sig_den = 4;
        assert!((t.beats_per_bar() - 3.0).abs() < 1e-9);

        t.time_sig_num = 6;
        t.time_sig_den = 8;
        assert!((t.beats_per_bar() - 3.0).abs() < 1e-9);
    }

    #[test]
    fn silent_processor_emits_silence_when_metronome_disabled_and_click_when_enabled() {
        let mut proc = SilentProcessor::new();
        let mut left = vec![0.0_f32; 256];
        let mut right = vec![0.0_f32; 256];
        let mut peaks = [(0.0_f32, 0.0_f32); 4];

        let silent_transport = TransportSnapshot {
            playing: true,
            metronome_enabled: false,
            ..TransportSnapshot::default()
        };
        proc.process_block(&mut left, &mut right, 48_000, &silent_transport, &mut peaks);
        assert!(left.iter().all(|&s| s == 0.0));
        assert!(right.iter().all(|&s| s == 0.0));

        let click_transport = TransportSnapshot {
            playing: true,
            metronome_enabled: true,
            beat_pos: 0.0,
            ..TransportSnapshot::default()
        };
        proc.process_block(&mut left, &mut right, 48_000, &click_transport, &mut peaks);
        let peak_l = left.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
        let peak_r = right.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
        assert!(peak_l > 0.1, "expected audible metronome click, got {peak_l}");
        assert!((peak_l - peak_r).abs() < 1e-6);

        proc.on_stop();
        let stopped_transport = TransportSnapshot {
            playing: false,
            metronome_enabled: true,
            ..TransportSnapshot::default()
        };
        proc.process_block(&mut left, &mut right, 48_000, &stopped_transport, &mut peaks);
        assert!(left.iter().all(|&s| s == 0.0));
    }

    #[test]
    fn transport_from_virgo_model_clamps_values() {
        let model_tr = TransportState {
            bpm: 132.5,
            time_signature_num: 7,
            time_signature_den: 8,
            loop_start_beat: 4.0,
            loop_end_beat: 20.0,
            metronome_enabled: true,
            ..TransportState::default()
        };

        let snap = TransportSnapshot::from_model(&model_tr);
        assert!((snap.bpm - 132.5).abs() < 1e-9);
        assert_eq!(snap.time_sig_num, 7);
        assert_eq!(snap.time_sig_den, 8);
        assert!((snap.loop_start_beat - 4.0).abs() < 1e-9);
        assert!((snap.loop_end_beat - 20.0).abs() < 1e-9);
        assert!(snap.metronome_enabled);
    }
}
