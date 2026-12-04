//! Wait-free UI <-> Real-Time Audio Thread bridge (`rtrb`) and sample-accurate [`RtRenderCore`].
//!
//! Architecture guarantees:
//! - Zero mutexes, zero heap allocations, and zero destructor drops on the real-time audio thread.
//! - Replaced `Box<dyn AudioGraphProcessor>` instances are sent back to the UI thread via a
//!   dedicated reclaim ring buffer so deallocation always happens off the audio thread.

use crate::error::{EngineError, EngineResult};
use crate::meters::{MAX_TRACK_METERS, MeterBank};
use crate::processor::{
    AudioGraphProcessor, LiveFxModuleUpdate, LiveMidiEvent, LiveParamUpdate, MetronomeGenerator,
    SilentProcessor, TransportSnapshot,
};
use rtrb::{Consumer, Producer, RingBuffer};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::sync::Arc;
use std::time::Instant;
use virgo_model::{CompiledTempoMap, SynthParams, TransportState};

/// Heap-owning objects bounced back from the RT thread to the UI thread for off-RT deallocation.
#[allow(dead_code)]
enum ReclaimItem {
    Processor(Box<dyn AudioGraphProcessor>),
    SynthParams(Box<SynthParams>),
    FxUpdate(Box<LiveFxModuleUpdate>),
    TempoMap(Box<CompiledTempoMap>),
}

/// Default capacity of the UI -> RT command ring buffer.
pub const DEFAULT_COMMAND_RING_CAPACITY: usize = 1024;

/// Default capacity of the RT -> UI garbage-reclamation ring buffer.
pub const DEFAULT_RECLAIM_RING_CAPACITY: usize = 64;

/// Transport configuration payload sent atomically to the RT render core.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TransportSettings {
    pub bpm: f64,
    pub time_sig_num: u8,
    pub time_sig_den: u8,
    pub loop_enabled: bool,
    pub loop_start_beat: f64,
    pub loop_end_beat: f64,
    pub metronome_enabled: bool,
}

impl Default for TransportSettings {
    fn default() -> Self {
        Self {
            bpm: 118.0,
            time_sig_num: 4,
            time_sig_den: 4,
            loop_enabled: true,
            loop_start_beat: 0.0,
            loop_end_beat: 16.0,
            metronome_enabled: false,
        }
    }
}

impl From<&TransportState> for TransportSettings {
    fn from(state: &TransportState) -> Self {
        let snap = TransportSnapshot::from_model(state);
        Self {
            bpm: snap.bpm,
            time_sig_num: snap.time_sig_num,
            time_sig_den: snap.time_sig_den,
            loop_enabled: snap.loop_enabled,
            loop_start_beat: snap.loop_start_beat,
            loop_end_beat: snap.loop_end_beat,
            metronome_enabled: snap.metronome_enabled,
        }
    }
}

impl From<TransportSettings> for RtCommand {
    fn from(s: TransportSettings) -> Self {
        Self::SetTransport {
            bpm: s.bpm,
            time_sig_num: s.time_sig_num,
            time_sig_den: s.time_sig_den,
            loop_enabled: s.loop_enabled,
            loop_start_beat: s.loop_start_beat,
            loop_end_beat: s.loop_end_beat,
            metronome_enabled: s.metronome_enabled,
        }
    }
}

/// Commands dispatched lock-free from the UI / MIDI / MCP threads to the audio callback thread.
pub enum RtCommand {
    /// Hot-swap the active audio graph processor; the replaced processor is returned via reclaim ring.
    SwapProcessor(Box<dyn AudioGraphProcessor>),
    /// Start or resume playback from the current playhead position.
    Play,
    /// Pause playback at the current playhead position and silence hanging notes.
    Pause,
    /// Stop playback, cancel recording/count-in, silence hanging notes, and rewind to beat 0.
    Stop,
    /// Move the playhead immediately to `beat` (clamped `>= 0.0`).
    SeekBeat(f64),
    /// Update tempo, meter, loop region, and metronome click settings.
    SetTransport {
        bpm: f64,
        time_sig_num: u8,
        time_sig_den: u8,
        loop_enabled: bool,
        loop_start_beat: f64,
        loop_end_beat: f64,
        metronome_enabled: bool,
    },
    /// Start a bar-aligned count-in and optionally engage recording when count-in reaches zero.
    StartCountIn { bars: u32, record_after: bool },
    /// Disengage recording (and cancel any in-progress count-in) while keeping playback running.
    StopRecording,
    /// Deliver a live MIDI event immediately into the active audio graph.
    LiveMidi(LiveMidiEvent),
    /// Apply an in-place live parameter update without replacing the active audio graph.
    LiveParam(LiveParamUpdate),
    /// Trigger a brief studio reference chime directly through the active output stream.
    PlayTestTone,
    /// Hot-swap the active dynamic tempo & time-signature map (previous map reclaimed off-RT).
    SetTempoMap(Box<CompiledTempoMap>),
}

impl fmt::Debug for RtCommand {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SwapProcessor(_) => f.write_str("RtCommand::SwapProcessor(<AudioGraphProcessor>)"),
            Self::Play => f.write_str("RtCommand::Play"),
            Self::Pause => f.write_str("RtCommand::Pause"),
            Self::Stop => f.write_str("RtCommand::Stop"),
            Self::SeekBeat(b) => f.debug_tuple("RtCommand::SeekBeat").field(b).finish(),
            Self::SetTransport {
                bpm,
                time_sig_num,
                time_sig_den,
                loop_enabled,
                loop_start_beat,
                loop_end_beat,
                metronome_enabled,
            } => f
                .debug_struct("RtCommand::SetTransport")
                .field("bpm", bpm)
                .field("time_sig_num", time_sig_num)
                .field("time_sig_den", time_sig_den)
                .field("loop_enabled", loop_enabled)
                .field("loop_start_beat", loop_start_beat)
                .field("loop_end_beat", loop_end_beat)
                .field("metronome_enabled", metronome_enabled)
                .finish(),
            Self::StartCountIn { bars, record_after } => f
                .debug_struct("RtCommand::StartCountIn")
                .field("bars", bars)
                .field("record_after", record_after)
                .finish(),
            Self::StopRecording => f.write_str("RtCommand::StopRecording"),
            Self::LiveMidi(ev) => f.debug_tuple("RtCommand::LiveMidi").field(ev).finish(),
            Self::LiveParam(upd) => f.debug_tuple("RtCommand::LiveParam").field(upd).finish(),
            Self::PlayTestTone => f.write_str("RtCommand::PlayTestTone"),
            Self::SetTempoMap(_) => f.write_str("RtCommand::SetTempoMap(<CompiledTempoMap>)"),
        }
    }
}

/// Non-RT side of the dual wait-free bridge (owned by the controller / UI side).
pub struct RtSender {
    cmd_tx: Producer<RtCommand>,
    reclaim_rx: Consumer<ReclaimItem>,
}

impl fmt::Debug for RtSender {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RtSender")
            .field("cmd_slots_free", &self.cmd_tx.slots())
            .field("reclaim_pending", &self.reclaim_rx.slots())
            .finish()
    }
}

impl RtSender {
    /// Push a command into the wait-free UI -> RT ring buffer.
    ///
    /// Also reclaims any previously replaced processors waiting in the RT -> UI reclaim ring.
    pub fn send(&mut self, cmd: RtCommand) -> EngineResult<()> {
        let _ = self.reclaim_garbage();
        self.cmd_tx
            .push(cmd)
            .map_err(|_| EngineError::CommandQueueFull)
    }

    /// Hot-swap the active [`AudioGraphProcessor`] on the audio thread without blocking.
    pub fn swap_processor(&mut self, processor: Box<dyn AudioGraphProcessor>) -> EngineResult<()> {
        self.send(RtCommand::SwapProcessor(processor))
    }

    /// Drain and drop all replaced processors returned by the RT thread.
    ///
    /// Returns the number of reclaimed processor objects dropped on the calling thread.
    pub fn reclaim_garbage(&mut self) -> usize {
        let mut count = 0usize;
        while let Ok(old_processor) = self.reclaim_rx.pop() {
            drop(old_processor);
            count += 1;
        }
        count
    }

    /// Returns `true` while the audio thread still holds the paired [`RtReceiver`].
    #[must_use]
    pub fn is_connected(&self) -> bool {
        !self.cmd_tx.is_abandoned()
    }
}

/// RT-thread side of the dual wait-free bridge (owned exclusively by [`RtRenderCore`]).
pub struct RtReceiver {
    cmd_rx: Consumer<RtCommand>,
    reclaim_tx: Producer<ReclaimItem>,
}

impl fmt::Debug for RtReceiver {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RtReceiver")
            .field("cmd_pending", &self.cmd_rx.slots())
            .field("reclaim_slots_free", &self.reclaim_tx.slots())
            .finish()
    }
}

/// Construct a paired wait-free (`RtSender`, `RtReceiver`) bridge.
#[must_use]
pub fn create_rt_bridge(
    command_capacity: usize,
    reclaim_capacity: usize,
) -> (RtSender, RtReceiver) {
    let (cmd_tx, cmd_rx) = RingBuffer::new(command_capacity.max(8));
    let (reclaim_tx, reclaim_rx) = RingBuffer::new(reclaim_capacity.max(4));
    (
        RtSender { cmd_tx, reclaim_rx },
        RtReceiver { cmd_rx, reclaim_tx },
    )
}

/// Exclusive audio-thread render core.
///
/// Drains incoming commands wait-free, advances sample-accurate transport (including exact
/// mid-block count-in completion and loop wrapping), invokes the active [`AudioGraphProcessor`],
/// mixes the metronome click when enabled, measures exact DSP timing, and publishes atomic
/// telemetry to [`MeterBank`].
pub struct RtRenderCore {
    receiver: RtReceiver,
    meters: Arc<MeterBank>,
    processor: Box<dyn AudioGraphProcessor>,
    transport: TransportSnapshot,
    tempo_map: CompiledTempoMap,
    sample_rate: u32,
    buffer_frames: u32,
    count_in_samples_remaining: u64,
    pending_record_after_count_in: bool,
    metronome: MetronomeGenerator,
    metronome_overlay_enabled: bool,
    track_peaks_scratch: [(f32, f32); MAX_TRACK_METERS],
    test_tone_samples_remaining: u32,
    test_tone_total_samples: u32,
    test_tone_phase: f64,
}

impl RtRenderCore {
    /// Create a new render core initialized with a pure-silence default processor.
    #[must_use]
    pub fn new(
        receiver: RtReceiver,
        meters: Arc<MeterBank>,
        sample_rate: u32,
        buffer_frames: u32,
    ) -> Self {
        Self::with_processor(
            receiver,
            meters,
            sample_rate,
            buffer_frames,
            Box::new(SilentProcessor::pure_silence()),
            TransportSnapshot::default(),
        )
    }

    /// Create a new render core with an explicit initial processor and transport snapshot.
    #[must_use]
    pub fn with_processor(
        receiver: RtReceiver,
        meters: Arc<MeterBank>,
        sample_rate: u32,
        buffer_frames: u32,
        initial_processor: Box<dyn AudioGraphProcessor>,
        initial_transport: TransportSnapshot,
    ) -> Self {
        let sr = sample_rate.max(1);
        let bf = buffer_frames.max(1);
        meters.set_stream_format(sr, bf);
        meters.publish_transport(
            initial_transport.playing,
            initial_transport.recording,
            initial_transport.bpm,
            initial_transport.beat_pos,
            initial_transport.sample_pos,
            initial_transport.count_in_beats_remaining as f32,
        );

        let count_in_samples_remaining = if initial_transport.count_in_beats_remaining > 0.0 {
            (initial_transport.count_in_beats_remaining * initial_transport.samples_per_beat(sr))
                .round()
                .max(0.0) as u64
        } else {
            0
        };

        let initial_tempo_map = CompiledTempoMap::constant(
            initial_transport.bpm,
            u32::from(initial_transport.time_sig_num),
            u32::from(initial_transport.time_sig_den),
        );

        Self {
            receiver,
            meters,
            processor: initial_processor,
            transport: initial_transport,
            tempo_map: initial_tempo_map,
            sample_rate: sr,
            buffer_frames: bf,
            count_in_samples_remaining,
            pending_record_after_count_in: false,
            metronome: MetronomeGenerator::new(),
            metronome_overlay_enabled: true,
            track_peaks_scratch: [(0.0, 0.0); MAX_TRACK_METERS],
            test_tone_samples_remaining: 0,
            test_tone_total_samples: 0,
            test_tone_phase: 0.0,
        }
    }

    /// Update the negotiated hardware sample rate and nominal buffer size.
    pub fn set_stream_format(&mut self, sample_rate: u32, buffer_frames: u32) {
        self.sample_rate = sample_rate.max(1);
        self.buffer_frames = buffer_frames.max(1);
        if self.transport.count_in_beats_remaining > 0.0 {
            self.count_in_samples_remaining = (self.transport.count_in_beats_remaining
                * self.transport.samples_per_beat(self.sample_rate))
            .round()
            .max(0.0) as u64;
        }
        self.meters
            .set_stream_format(self.sample_rate, self.buffer_frames);
    }

    /// Enable or disable the built-in sample-accurate metronome overlay.
    pub fn set_metronome_overlay(&mut self, enabled: bool) {
        self.metronome_overlay_enabled = enabled;
    }

    /// Inspect the current real-time transport state.
    #[must_use]
    pub fn transport(&self) -> &TransportSnapshot {
        &self.transport
    }

    /// Consume the render core (after the audio thread exits) and return its processor and
    /// latest transport snapshot so device reconfiguration preserves session state.
    #[must_use]
    pub fn into_parts(self) -> (Box<dyn AudioGraphProcessor>, TransportSnapshot) {
        (self.processor, self.transport)
    }

    #[inline]
    fn beats_to_samples(&self, beats: f64) -> u64 {
        self.tempo_map.beat_to_sample(beats, self.sample_rate)
    }

    #[inline]
    fn sync_instantaneous_tempo_and_meter(&mut self) {
        let inst_bpm = self.tempo_map.bpm_at_beat(self.transport.beat_pos);
        if inst_bpm.is_finite() {
            self.transport.bpm = inst_bpm.clamp(20.0, 300.0);
        }
        let (num, den) = self.tempo_map.time_sig_at_beat(self.transport.beat_pos);
        self.transport.time_sig_num = num.clamp(1, 16) as u8;
        self.transport.time_sig_den = match den {
            1 | 2 | 4 | 8 | 16 => den as u8,
            _ => 4,
        };
    }

    /// Drain all queued UI -> RT commands without allocating or dropping heap objects on RT thread.
    fn drain_commands(&mut self) {
        while let Ok(next_cmd) = self.receiver.cmd_rx.peek() {
            let needs_reclaim_slot = matches!(
                next_cmd,
                RtCommand::SwapProcessor(_)
                    | RtCommand::SetTempoMap(_)
                    | RtCommand::LiveParam(
                        LiveParamUpdate::TrackSynth { .. }
                            | LiveParamUpdate::TrackFx { .. }
                            | LiveParamUpdate::MasterFx { .. }
                    )
            );
            if needs_reclaim_slot && self.receiver.reclaim_tx.is_full() {
                // Leave swap/boxed-param queued until the UI thread frees space in the reclaim ring,
                // guaranteeing the audio thread NEVER invokes `Drop` on heap objects.
                break;
            }

            let Ok(cmd) = self.receiver.cmd_rx.pop() else {
                break;
            };
            self.apply_command(cmd);
        }
    }

    fn apply_command(&mut self, cmd: RtCommand) {
        match cmd {
            RtCommand::SwapProcessor(new_processor) => {
                let old_processor = std::mem::replace(&mut self.processor, new_processor);
                // Safe: we verified `!reclaim_tx.is_full()` immediately before popping.
                let _ = self
                    .receiver
                    .reclaim_tx
                    .push(ReclaimItem::Processor(old_processor));
                self.processor
                    .on_seek(self.transport.beat_pos, self.transport.sample_pos);
            }
            RtCommand::Play => {
                self.transport.playing = true;
                self.metronome.reset_trigger_state();
            }
            RtCommand::Pause => {
                self.transport.playing = false;
                self.transport.recording = false;
                self.transport.count_in_beats_remaining = 0.0;
                self.count_in_samples_remaining = 0;
                self.pending_record_after_count_in = false;
                self.processor.on_stop();
                self.metronome.reset_all();
            }
            RtCommand::Stop => {
                self.transport.playing = false;
                self.transport.recording = false;
                self.transport.count_in_beats_remaining = 0.0;
                self.count_in_samples_remaining = 0;
                self.pending_record_after_count_in = false;
                self.transport.beat_pos = 0.0;
                self.transport.sample_pos = 0;
                self.processor.on_stop();
                self.processor.on_seek(0.0, 0);
                self.metronome.reset_all();
            }
            RtCommand::SeekBeat(beat) => {
                let target = if beat.is_finite() { beat.max(0.0) } else { 0.0 };
                self.transport.beat_pos = target;
                self.transport.sample_pos = self.beats_to_samples(target);
                self.processor
                    .on_seek(self.transport.beat_pos, self.transport.sample_pos);
                self.metronome.reset_trigger_state();
            }
            RtCommand::SetTransport {
                bpm,
                time_sig_num,
                time_sig_den,
                loop_enabled,
                loop_start_beat,
                loop_end_beat,
                metronome_enabled,
            } => {
                let clamped_num = time_sig_num.clamp(1, 16);
                let clamped_den = match time_sig_den {
                    1 | 2 | 4 | 8 | 16 => time_sig_den,
                    _ => 4,
                };
                if bpm.is_finite() {
                    let prev_base = self.tempo_map.base_bpm();
                    let next_base = bpm.clamp(20.0, 300.0);
                    self.tempo_map
                        .set_base(next_base, u32::from(clamped_num), u32::from(clamped_den));
                    self.sync_instantaneous_tempo_and_meter();
                    if (next_base - prev_base).abs() > 1e-6 && self.transport.beat_pos > 0.0 {
                        self.transport.sample_pos = self.beats_to_samples(self.transport.beat_pos);
                    }
                    if self.transport.count_in_beats_remaining > 0.0 {
                        self.count_in_samples_remaining = (self.transport.count_in_beats_remaining
                            * self.transport.samples_per_beat(self.sample_rate))
                        .round()
                        .max(0.0) as u64;
                    }
                } else {
                    self.tempo_map.set_base(
                        self.tempo_map.base_bpm(),
                        u32::from(clamped_num),
                        u32::from(clamped_den),
                    );
                    self.sync_instantaneous_tempo_and_meter();
                }
                self.transport.loop_enabled = loop_enabled;
                let start = if loop_start_beat.is_finite() {
                    loop_start_beat.max(0.0)
                } else {
                    0.0
                };
                let end = if loop_end_beat.is_finite() {
                    loop_end_beat.max(start)
                } else {
                    start
                };
                self.transport.loop_start_beat = start;
                self.transport.loop_end_beat = end;
                self.transport.metronome_enabled = metronome_enabled;
            }
            RtCommand::StartCountIn { bars, record_after } => {
                if bars == 0 {
                    self.transport.count_in_beats_remaining = 0.0;
                    self.count_in_samples_remaining = 0;
                    self.pending_record_after_count_in = false;
                    self.transport.playing = true;
                    self.transport.recording = record_after;
                } else {
                    let count_in_beats = f64::from(bars) * self.transport.beats_per_bar();
                    self.transport.count_in_beats_remaining = count_in_beats;
                    self.count_in_samples_remaining = (count_in_beats
                        * self.transport.samples_per_beat(self.sample_rate))
                    .round()
                    .max(1.0) as u64;
                    self.pending_record_after_count_in = record_after;
                    self.transport.playing = true;
                    self.transport.recording = false;
                }
                self.metronome.reset_trigger_state();
            }
            RtCommand::StopRecording => {
                self.transport.recording = false;
                self.pending_record_after_count_in = false;
                if self.transport.count_in_beats_remaining > 0.0 {
                    self.transport.count_in_beats_remaining = 0.0;
                    self.count_in_samples_remaining = 0;
                }
            }
            RtCommand::LiveMidi(event) => {
                self.processor.handle_live_midi(event);
            }
            RtCommand::LiveParam(update) => {
                self.processor.apply_live_param(&update);
                match update {
                    LiveParamUpdate::TrackSynth { params, .. } => {
                        // Bounce boxed `SynthParams` back to UI thread so strings never drop on RT thread.
                        let _ = self
                            .receiver
                            .reclaim_tx
                            .push(ReclaimItem::SynthParams(params));
                    }
                    LiveParamUpdate::TrackFx { module, .. }
                    | LiveParamUpdate::MasterFx { module } => {
                        // Bounce boxed FX payload back to UI thread so `String`/`Map` never drop on RT thread.
                        let _ = self
                            .receiver
                            .reclaim_tx
                            .push(ReclaimItem::FxUpdate(module));
                    }
                    LiveParamUpdate::TrackMixer { .. }
                    | LiveParamUpdate::TrackAudible { .. }
                    | LiveParamUpdate::MasterVolume(_) => {}
                }
            }
            RtCommand::PlayTestTone => {
                let total = ((f64::from(self.sample_rate) * 0.68).round() as u32).max(1);
                self.test_tone_total_samples = total;
                self.test_tone_samples_remaining = total;
                self.test_tone_phase = 0.0;
            }
            RtCommand::SetTempoMap(mut new_map) => {
                std::mem::swap(&mut self.tempo_map, &mut *new_map);
                let _ = self
                    .receiver
                    .reclaim_tx
                    .push(ReclaimItem::TempoMap(new_map));
                self.sync_instantaneous_tempo_and_meter();
                self.transport.sample_pos = self.beats_to_samples(self.transport.beat_pos);
            }
        }
    }

    /// Render a single stereo audio block on the real-time audio thread.
    ///
    /// Performs sample-accurate sub-block splitting at count-in completion and loop-wrap
    /// boundaries, updates [`MeterBank`] atomically, and increments underruns if the measured
    /// DSP execution time exceeds the buffer's real-time budget.
    pub fn render_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        let frames = left.len().min(right.len());
        if frames == 0 {
            return;
        }

        let block_start = Instant::now();

        left[..frames].fill(0.0);
        right[..frames].fill(0.0);
        self.track_peaks_scratch.fill((0.0, 0.0));

        self.drain_commands();

        let samples_per_beat = self.transport.samples_per_beat(self.sample_rate);
        let beats_per_sample = 1.0 / samples_per_beat;

        let mut offset = 0usize;
        let mut sub_peaks = [(0.0_f32, 0.0_f32); MAX_TRACK_METERS];
        let max_iters = frames.saturating_add(4);
        let mut iter_count = 0usize;

        while offset < frames && iter_count < max_iters {
            iter_count += 1;
            let remaining = frames - offset;

            if self.count_in_samples_remaining > 0 {
                let sub_frames = remaining.min(self.count_in_samples_remaining as usize);

                let sub_l = &mut left[offset..offset + sub_frames];
                let sub_r = &mut right[offset..offset + sub_frames];
                sub_peaks.fill((0.0, 0.0));

                self.processor.process_block(
                    sub_l,
                    sub_r,
                    self.sample_rate,
                    &self.transport,
                    &mut sub_peaks,
                );
                merge_track_peaks(&mut self.track_peaks_scratch, &sub_peaks);

                if self.metronome_overlay_enabled {
                    self.metronome
                        .process_add(sub_l, sub_r, self.sample_rate, &self.transport);
                }

                self.count_in_samples_remaining =
                    self.count_in_samples_remaining.saturating_sub(sub_frames as u64);
                self.transport.count_in_beats_remaining =
                    (self.count_in_samples_remaining as f64) * beats_per_sample;

                if self.count_in_samples_remaining == 0 {
                    self.transport.count_in_beats_remaining = 0.0;
                    if self.pending_record_after_count_in {
                        self.transport.recording = true;
                        self.pending_record_after_count_in = false;
                    }
                    self.processor
                        .on_seek(self.transport.beat_pos, self.transport.sample_pos);
                    self.metronome.reset_trigger_state();
                }

                offset += sub_frames;
            } else if self.transport.playing {
                let loop_active = self.transport.loop_enabled
                    && self.transport.loop_end_beat > self.transport.loop_start_beat + 1e-6;

                if loop_active && self.transport.beat_pos >= self.transport.loop_end_beat - 1e-12 {
                    let loop_len = self.transport.loop_end_beat - self.transport.loop_start_beat;
                    let overshoot =
                        (self.transport.beat_pos - self.transport.loop_end_beat).max(0.0);
                    self.transport.beat_pos = self.transport.loop_start_beat + (overshoot % loop_len);
                    self.transport.sample_pos = self.beats_to_samples(self.transport.beat_pos);
                    self.processor
                        .on_seek(self.transport.beat_pos, self.transport.sample_pos);
                    self.metronome.reset_trigger_state();
                }

                let sub_frames = if loop_active
                    && self.transport.beat_pos < self.transport.loop_end_beat
                {
                    let loop_end_sample_f = self
                        .tempo_map
                        .beat_to_seconds(self.transport.loop_end_beat)
                        * f64::from(self.sample_rate);
                    let frames_to_end = (loop_end_sample_f - (self.transport.sample_pos as f64)
                        - 1e-7)
                        .ceil()
                        .max(1.0) as usize;
                    remaining.min(frames_to_end)
                } else {
                    remaining
                };

                self.sync_instantaneous_tempo_and_meter();

                let sub_l = &mut left[offset..offset + sub_frames];
                let sub_r = &mut right[offset..offset + sub_frames];
                sub_peaks.fill((0.0, 0.0));

                self.processor.process_block(
                    sub_l,
                    sub_r,
                    self.sample_rate,
                    &self.transport,
                    &mut sub_peaks,
                );
                merge_track_peaks(&mut self.track_peaks_scratch, &sub_peaks);

                if self.metronome_overlay_enabled {
                    self.metronome
                        .process_add(sub_l, sub_r, self.sample_rate, &self.transport);
                }

                self.transport.sample_pos =
                    self.transport.sample_pos.saturating_add(sub_frames as u64);
                self.transport.beat_pos = self
                    .tempo_map
                    .sample_to_beat(self.transport.sample_pos, self.sample_rate);
                self.sync_instantaneous_tempo_and_meter();

                if loop_active && self.transport.beat_pos >= self.transport.loop_end_beat - 1e-12 {
                    let loop_len = self.transport.loop_end_beat - self.transport.loop_start_beat;
                    let overshoot =
                        (self.transport.beat_pos - self.transport.loop_end_beat).max(0.0);
                    self.transport.beat_pos = self.transport.loop_start_beat + (overshoot % loop_len);
                    self.transport.sample_pos = self.beats_to_samples(self.transport.beat_pos);
                    self.processor
                        .on_seek(self.transport.beat_pos, self.transport.sample_pos);
                    self.metronome.reset_trigger_state();
                }

                offset += sub_frames;
            } else {
                // Stopped / paused: still invoke processor so live MIDI monitoring & FX tails render.
                let sub_l = &mut left[offset..frames];
                let sub_r = &mut right[offset..frames];
                sub_peaks.fill((0.0, 0.0));

                self.processor.process_block(
                    sub_l,
                    sub_r,
                    self.sample_rate,
                    &self.transport,
                    &mut sub_peaks,
                );
                merge_track_peaks(&mut self.track_peaks_scratch, &sub_peaks);

                if self.metronome_overlay_enabled {
                    self.metronome
                        .process_add(sub_l, sub_r, self.sample_rate, &self.transport);
                }

                offset = frames;
            }
        }

        // Mix optional native studio test chime (zero-allocation C5-E5-G5 harmonic bell).
        if self.test_tone_samples_remaining > 0 {
            let sr = f64::from(self.sample_rate.max(1));
            let total = f64::from(self.test_tone_total_samples.max(1));
            let tau = std::f64::consts::TAU;
            for i in 0..frames {
                if self.test_tone_samples_remaining == 0 {
                    break;
                }
                let elapsed = total - f64::from(self.test_tone_samples_remaining);
                let t = elapsed / sr;
                let env_attack = (t / 0.015).min(1.0);
                let env_decay = (-t * 4.5).exp();
                let env = (env_attack * env_decay) as f32;
                let s1 = (tau * 523.25 * t).sin();
                let s2 = if t > 0.09 {
                    (tau * 659.25 * (t - 0.09)).sin() * 0.72 * (-(t - 0.09) * 4.2).exp()
                } else {
                    0.0
                };
                let s3 = if t > 0.18 {
                    (tau * 783.99 * (t - 0.18)).sin() * 0.62 * (-(t - 0.18) * 3.8).exp()
                } else {
                    0.0
                };
                let sample = ((s1 * 0.55 + s2 + s3) as f32) * env * 0.22;
                left[i] += sample;
                right[i] += sample;
                self.test_tone_phase = t;
                self.test_tone_samples_remaining -= 1;
            }
        }

        // Sanitize non-finite samples and compute master stereo peak levels.
        let mut peak_l: f32 = 0.0;
        let mut peak_r: f32 = 0.0;
        for i in 0..frames {
            let sl = &mut left[i];
            if !sl.is_finite() {
                *sl = 0.0;
            } else {
                peak_l = peak_l.max(sl.abs());
            }

            let sr = &mut right[i];
            if !sr.is_finite() {
                *sr = 0.0;
            } else {
                peak_r = peak_r.max(sr.abs());
            }
        }

        let elapsed_secs = block_start.elapsed().as_secs_f64();
        let budget_secs = (frames as f64) / f64::from(self.sample_rate.max(1));

        self.meters.publish_transport(
            self.transport.playing,
            self.transport.recording,
            self.transport.bpm,
            self.transport.beat_pos,
            self.transport.sample_pos,
            self.transport.count_in_beats_remaining as f32,
        );
        self.meters.latch_master_peaks(peak_l, peak_r);
        self.meters.latch_track_peaks(&self.track_peaks_scratch);
        self.meters.record_dsp_timing(elapsed_secs, budget_secs);
        self.meters
            .set_stream_format(self.sample_rate, frames as u32);
    }
}

#[inline]
fn merge_track_peaks(dst: &mut [(f32, f32)], src: &[(f32, f32)]) {
    for (d, &(sl, sr)) in dst.iter_mut().zip(src.iter()) {
        if sl.is_finite() && sl > d.0 {
            d.0 = sl;
        }
        if sr.is_finite() && sr > d.1 {
            d.1 = sr;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread::ThreadId;

    struct DropTrackingProcessor {
        amplitude: f32,
        rt_thread_id: Arc<std::sync::Mutex<Option<ThreadId>>>,
        dropped_on_rt: Arc<AtomicUsize>,
        dropped_off_rt: Arc<AtomicUsize>,
        seeks: Arc<std::sync::Mutex<Vec<(f64, u64)>>>,
        midi_events: Arc<std::sync::Mutex<Vec<LiveMidiEvent>>>,
        stop_count: Arc<AtomicUsize>,
    }

    impl AudioGraphProcessor for DropTrackingProcessor {
        fn process_block(
            &mut self,
            left: &mut [f32],
            right: &mut [f32],
            _sample_rate: u32,
            _transport: &TransportSnapshot,
            track_peaks_out: &mut [(f32, f32)],
        ) {
            left.fill(self.amplitude);
            right.fill(self.amplitude * 0.5);
            if let Some(slot) = track_peaks_out.first_mut() {
                *slot = (self.amplitude.abs(), (self.amplitude * 0.5).abs());
            }
        }

        fn handle_live_midi(&mut self, event: LiveMidiEvent) {
            if let Ok(mut list) = self.midi_events.lock() {
                list.push(event);
            }
        }

        fn on_seek(&mut self, beat: f64, sample_pos: u64) {
            if let Ok(mut list) = self.seeks.lock() {
                list.push((beat, sample_pos));
            }
        }

        fn on_stop(&mut self) {
            self.stop_count.fetch_add(1, Ordering::Relaxed);
        }
    }

    impl Drop for DropTrackingProcessor {
        fn drop(&mut self) {
            let cur = std::thread::current().id();
            let is_rt = self
                .rt_thread_id
                .lock()
                .ok()
                .and_then(|g| *g)
                .is_some_and(|rt_id| rt_id == cur);
            if is_rt {
                self.dropped_on_rt.fetch_add(1, Ordering::SeqCst);
            } else {
                self.dropped_off_rt.fetch_add(1, Ordering::SeqCst);
            }
        }
    }

    #[test]
    fn lock_free_processor_swap_never_drops_on_rt_thread() -> Result<(), Box<dyn std::error::Error>>
    {
        let (mut sender, receiver) = create_rt_bridge(64, 4);
        let meters = Arc::new(MeterBank::new());
        let rt_thread_id = Arc::new(std::sync::Mutex::new(None));
        let dropped_on_rt = Arc::new(AtomicUsize::new(0));
        let dropped_off_rt = Arc::new(AtomicUsize::new(0));
        let seeks = Arc::new(std::sync::Mutex::new(Vec::new()));
        let midi_events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let stop_count = Arc::new(AtomicUsize::new(0));

        let make_proc = |amp: f32| {
            Box::new(DropTrackingProcessor {
                amplitude: amp,
                rt_thread_id: Arc::clone(&rt_thread_id),
                dropped_on_rt: Arc::clone(&dropped_on_rt),
                dropped_off_rt: Arc::clone(&dropped_off_rt),
                seeks: Arc::clone(&seeks),
                midi_events: Arc::clone(&midi_events),
                stop_count: Arc::clone(&stop_count),
            }) as Box<dyn AudioGraphProcessor>
        };

        let meters_rt = Arc::clone(&meters);
        let rt_tid_clone = Arc::clone(&rt_thread_id);
        let (step_tx, step_rx) = std::sync::mpsc::channel::<()>();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<f32>();

        let rt_handle = std::thread::spawn(move || {
            if let Ok(mut guard) = rt_tid_clone.lock() {
                *guard = Some(std::thread::current().id());
            }
            let mut core = RtRenderCore::new(receiver, meters_rt, 48_000, 128);
            core.set_metronome_overlay(false);
            let mut left = vec![0.0_f32; 128];
            let mut right = vec![0.0_f32; 128];

            while step_rx.recv().is_ok() {
                core.render_block(&mut left, &mut right);
                let _ = done_tx.send(left[0]);
            }
            // Return final processor back to UI thread before dropping so even final drop is off-RT.
            core.into_parts()
        });

        // Swap 6 times while reclaim ring capacity is only 4: backpressure must prevent RT drops!
        for i in 1..=6 {
            sender.swap_processor(make_proc(i as f32 * 0.1))?;
        }

        // First render processes up to reclaim capacity (4 swaps).
        step_tx.send(())?;
        let first_amp = done_rx.recv()?;
        assert!(first_amp > 0.0);
        assert_eq!(dropped_on_rt.load(Ordering::SeqCst), 0);

        // UI reclaims the 4 returned processors on the UI thread.
        let reclaimed_1 = sender.reclaim_garbage();
        assert_eq!(reclaimed_1, 4);
        // 1 initial SilentProcessor + 3 DropTrackingProcessors dropped off-RT so far.
        assert_eq!(dropped_off_rt.load(Ordering::SeqCst), 3);
        assert_eq!(dropped_on_rt.load(Ordering::SeqCst), 0);

        // Second render drains the remaining 2 queued swaps cleanly.
        step_tx.send(())?;
        let final_amp = done_rx.recv()?;
        assert!((final_amp - 0.6).abs() < 1e-5);
        assert_eq!(dropped_on_rt.load(Ordering::SeqCst), 0);

        let reclaimed_2 = sender.reclaim_garbage();
        assert_eq!(reclaimed_2, 2);
        assert_eq!(dropped_off_rt.load(Ordering::SeqCst), 5);

        // Verify live MIDI and stop routing on the active processor.
        sender.send(RtCommand::LiveMidi(LiveMidiEvent::NoteOn {
            track_index: Some(1),
            pitch: 60,
            velocity: 110,
        }))?;
        sender.send(RtCommand::Stop)?;
        step_tx.send(())?;
        let _ = done_rx.recv()?;

        drop(step_tx);
        let (final_proc, _tr) = rt_handle
            .join()
            .map_err(|_| "RT test thread panicked")?;
        drop(final_proc);

        assert_eq!(dropped_on_rt.load(Ordering::SeqCst), 0);
        assert_eq!(dropped_off_rt.load(Ordering::SeqCst), 6);
        assert_eq!(stop_count.load(Ordering::Relaxed), 1);
        assert_eq!(midi_events.lock().map(|g| g.len()).unwrap_or(0), 1);
        Ok(())
    }

    #[test]
    fn transport_loop_wraps_sample_accurately_mid_block() -> Result<(), Box<dyn std::error::Error>>
    {
        let (mut sender, receiver) = create_rt_bridge(64, 8);
        let meters = Arc::new(MeterBank::new());
        let seeks = Arc::new(std::sync::Mutex::new(Vec::new()));

        let rt_id = Arc::new(std::sync::Mutex::new(None));
        let proc = Box::new(DropTrackingProcessor {
            amplitude: 0.25,
            rt_thread_id: rt_id,
            dropped_on_rt: Arc::new(AtomicUsize::new(0)),
            dropped_off_rt: Arc::new(AtomicUsize::new(0)),
            seeks: Arc::clone(&seeks),
            midi_events: Arc::new(std::sync::Mutex::new(Vec::new())),
            stop_count: Arc::new(AtomicUsize::new(0)),
        });

        let mut core = RtRenderCore::with_processor(
            receiver,
            Arc::clone(&meters),
            48_000,
            512,
            proc,
            TransportSnapshot::default(),
        );
        core.set_metronome_overlay(false);

        // 120 BPM @ 48 kHz => 24,000 samples/beat. Loop [2.0, 6.0).
        sender.send(RtCommand::SetTransport {
            bpm: 120.0,
            time_sig_num: 4,
            time_sig_den: 4,
            loop_enabled: true,
            loop_start_beat: 2.0,
            loop_end_beat: 6.0,
            metronome_enabled: false,
        })?;
        // 0.01 beat = 240 samples before loop_end (6.0).
        sender.send(RtCommand::SeekBeat(5.99))?;
        sender.send(RtCommand::Play)?;

        let mut left = vec![0.0_f32; 512];
        let mut right = vec![0.0_f32; 512];
        core.render_block(&mut left, &mut right);

        // Remaining 512 - 240 = 272 samples should advance from beat 2.0.
        let expected_beat = 2.0 + (272.0 / 24_000.0);
        assert!(
            (core.transport().beat_pos - expected_beat).abs() < 1e-9,
            "expected beat {expected_beat}, got {}",
            core.transport().beat_pos
        );
        assert!((meters.beat_pos() - expected_beat).abs() < 1e-9);

        // Processor should have seen Seek(5.99) and loop-wrap Seek(2.0).
        let recorded_seeks = seeks
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        assert!(recorded_seeks.len() >= 2);
        let wrapped_seek = recorded_seeks.last().copied().unwrap_or((0.0, 0));
        assert!((wrapped_seek.0 - 2.0).abs() < 1e-9);
        assert_eq!(wrapped_seek.1, 48_000);
        Ok(())
    }

    #[test]
    fn count_in_countdown_and_record_transition_is_sample_accurate()
    -> Result<(), Box<dyn std::error::Error>> {
        let (mut sender, receiver) = create_rt_bridge(64, 8);
        let meters = Arc::new(MeterBank::new());
        let mut core = RtRenderCore::new(receiver, Arc::clone(&meters), 48_000, 512);

        // 120 BPM @ 48 kHz, 4/4 => 4 beats = 96,000 samples for 1-bar count-in.
        sender.send(RtCommand::SetTransport {
            bpm: 120.0,
            time_sig_num: 4,
            time_sig_den: 4,
            loop_enabled: false,
            loop_start_beat: 0.0,
            loop_end_beat: 16.0,
            metronome_enabled: false,
        })?;
        sender.send(RtCommand::SeekBeat(8.0))?;
        sender.send(RtCommand::StartCountIn {
            bars: 1,
            record_after: true,
        })?;

        let mut left = vec![0.0_f32; 512];
        let mut right = vec![0.0_f32; 512];
        let mut saw_click = false;

        // Render 48,000 samples (half of 1-bar count-in = 2 beats).
        let mut rendered = 0usize;
        while rendered < 48_000 {
            let chunk = (48_000 - rendered).min(512);
            core.render_block(&mut left[..chunk], &mut right[..chunk]);
            if left[..chunk].iter().any(|&s| s.abs() > 0.05) {
                saw_click = true;
            }
            rendered += chunk;
        }

        assert!(saw_click, "expected metronome click during count-in");
        assert!(core.transport().playing);
        assert!(!core.transport().recording);
        assert!((core.transport().beat_pos - 8.0).abs() < 1e-9);
        assert!((core.transport().count_in_beats_remaining - 2.0).abs() < 1e-6);

        // Render another 48,256 samples (finishes count-in mid-block + 256 recording samples).
        let mut rendered_2 = 0usize;
        while rendered_2 < 48_256 {
            let chunk = (48_256 - rendered_2).min(512);
            core.render_block(&mut left[..chunk], &mut right[..chunk]);
            rendered_2 += chunk;
        }

        assert_eq!(core.transport().count_in_beats_remaining, 0.0);
        assert!(core.transport().recording);
        assert!(meters.is_recording());
        let expected_beat = 8.0 + (256.0 / 24_000.0);
        assert!(
            (core.transport().beat_pos - expected_beat).abs() < 1e-6,
            "expected {expected_beat}, got {}",
            core.transport().beat_pos
        );
        Ok(())
    }
}
