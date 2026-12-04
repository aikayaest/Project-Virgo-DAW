//! High-level thread-safe [`AudioEngine`] controller combining audio device streaming,
//! wait-free RT graph control, atomic metering, native MIDI input, and disk recording.

use crate::device::{
    ActiveStreamInfo, AudioDeviceInfo, AudioEngineConfig, DriverMode, RunningAudioStream,
    list_audio_devices, start_output_stream,
};
use crate::error::{EngineError, EngineResult};
use crate::meters::{MeterBank, MeterSnapshot};
use crate::midi::{MidiInputManager, MidiPortInfo, RecordedMidiEvent};
use crate::processor::{
    AudioGraphProcessor, LiveFxModuleUpdate, LiveMidiEvent, LiveParamUpdate, SilentProcessor,
    TransportSnapshot,
};
use crate::recorder::{AudioRecorder, RecordingResult};
use crate::rt_bridge::{
    DEFAULT_COMMAND_RING_CAPACITY, DEFAULT_RECLAIM_RING_CAPACITY, RtCommand, RtRenderCore,
    RtSender, TransportSettings, create_rt_bridge,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::Path;
use std::sync::{Arc, Mutex};
use virgo_model::{CompiledTempoMap, SynthParams, TransportState};

/// Serializable high-level runtime status of [`AudioEngine`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EngineStatus {
    pub running: bool,
    pub requested_driver_mode: DriverMode,
    pub active_driver_mode: DriverMode,
    pub fell_back_to_shared: bool,
    pub backend: String,
    pub output_device_id: Option<String>,
    pub output_device_name: Option<String>,
    pub input_device_id: Option<String>,
    pub sample_rate: u32,
    pub buffer_frames: u32,
    pub recording: bool,
    pub connected_midi_port: Option<MidiPortInfo>,
}

/// Thread-safe Virgo Studio real-time audio engine facade (`Send + Sync`).
///
/// The real-time audio callback thread never acquires any mutex inside `AudioEngine`; all UI,
/// MIDI, and MCP control threads push wait-free commands through `rtrb` and read telemetry from
/// the atomic [`MeterBank`].
pub struct AudioEngine {
    config: Mutex<AudioEngineConfig>,
    stream: Mutex<Option<RunningAudioStream>>,
    rt_sender: Arc<Mutex<RtSender>>,
    meters: Arc<MeterBank>,
    midi: Mutex<MidiInputManager>,
    recorder: Mutex<AudioRecorder>,
    cached_transport: Mutex<TransportSnapshot>,
    pending_processor: Mutex<Option<Box<dyn AudioGraphProcessor>>>,
}

impl AudioEngine {
    /// Create a new [`AudioEngine`] with default configuration and attempt to start live audio
    /// output on the host's default device.
    ///
    /// If the host has no audio output device (e.g., headless CI), returns an initialized idle
    /// engine (`status().running == false`) rather than failing startup.
    pub fn new() -> EngineResult<Self> {
        let engine = Self::new_offline(AudioEngineConfig::default());
        match engine.configure(AudioEngineConfig::default()) {
            Ok(_) => Ok(engine),
            Err(EngineError::NoOutputDevice) => Ok(engine),
            Err(err) => Err(err),
        }
    }

    /// Create an [`AudioEngine`] without opening a live OS audio stream (until [`Self::configure`]
    /// is called). Useful for headless tests or deferred audio startup.
    #[must_use]
    pub fn new_offline(config: AudioEngineConfig) -> Self {
        let meters = Arc::new(MeterBank::new());
        meters.set_stream_format(config.sample_rate.max(1), config.buffer_frames.max(1));
        let (sender, _dropped_rx) =
            create_rt_bridge(DEFAULT_COMMAND_RING_CAPACITY, DEFAULT_RECLAIM_RING_CAPACITY);

        Self {
            config: Mutex::new(config),
            stream: Mutex::new(None),
            rt_sender: Arc::new(Mutex::new(sender)),
            meters,
            midi: Mutex::new(MidiInputManager::new()),
            recorder: Mutex::new(AudioRecorder::new()),
            cached_transport: Mutex::new(TransportSnapshot::default()),
            pending_processor: Mutex::new(None),
        }
    }

    /// Enumerate all available host audio output and input endpoints.
    pub fn list_devices(&self) -> EngineResult<Vec<AudioDeviceInfo>> {
        list_audio_devices()
    }

    /// Configure (or reconfigure) driver mode, output/input devices, sample rate, and buffer size.
    ///
    /// Cleanly stops any active stream, preserves the loaded [`AudioGraphProcessor`] and transport
    /// state across the switch, and starts the newly configured real-time stream.
    pub fn configure(&self, config: AudioEngineConfig) -> EngineResult<EngineStatus> {
        let prev_config = self.config();

        // Step 1: Stop existing stream cleanly and recover its processor + transport state.
        let existing_stream = self
            .stream
            .lock()
            .map_err(|_| EngineError::LockPoisoned("stream".to_string()))?
            .take();

        let recovered = existing_stream.and_then(RunningAudioStream::stop);

        // Drain any pending reclaimed processors from the previous bridge before replacing it.
        if let Ok(mut sender) = self.rt_sender.lock() {
            let _ = sender.reclaim_garbage();
        }

        let (initial_processor, initial_transport) = if let Some((proc, tr)) = recovered {
            let mut transport = tr;
            // Ensure transport starts paused cleanly if stream was recreated, or keep position.
            if let Ok(mut cached) = self.cached_transport.lock() {
                transport.bpm = cached.bpm;
                transport.time_sig_num = cached.time_sig_num;
                transport.time_sig_den = cached.time_sig_den;
                transport.loop_enabled = cached.loop_enabled;
                transport.loop_start_beat = cached.loop_start_beat;
                transport.loop_end_beat = cached.loop_end_beat;
                transport.metronome_enabled = cached.metronome_enabled;
                *cached = transport;
            }
            (proc, transport)
        } else {
            let proc = self
                .pending_processor
                .lock()
                .ok()
                .and_then(|mut guard| guard.take())
                .unwrap_or_else(|| Box::new(SilentProcessor::pure_silence()));
            let transport = self
                .cached_transport
                .lock()
                .map(|g| *g)
                .unwrap_or_default();
            (proc, transport)
        };

        // Step 2: Create fresh wait-free bridge & RT render core.
        let (new_sender, new_receiver) =
            create_rt_bridge(DEFAULT_COMMAND_RING_CAPACITY, DEFAULT_RECLAIM_RING_CAPACITY);
        let core = RtRenderCore::with_processor(
            new_receiver,
            Arc::clone(&self.meters),
            config.sample_rate.max(1),
            config.buffer_frames.max(1),
            initial_processor,
            initial_transport,
        );

        // Step 3: Start the real-time output stream (WASAPI Shared/Exclusive or cpal fallback).
        let running_stream = match start_output_stream(&config, core) {
            Ok(stream) => stream,
            Err(err) => {
                // Attempt to restore previous audio configuration so the engine does not stay dead.
                let (restore_tx, restore_rx) = create_rt_bridge(
                    DEFAULT_COMMAND_RING_CAPACITY,
                    DEFAULT_RECLAIM_RING_CAPACITY,
                );
                let restore_core = RtRenderCore::with_processor(
                    restore_rx,
                    Arc::clone(&self.meters),
                    prev_config.sample_rate.max(1),
                    prev_config.buffer_frames.max(1),
                    Box::new(SilentProcessor::pure_silence()),
                    initial_transport,
                );
                if let Ok(restored) = start_output_stream(&prev_config, restore_core) {
                    if let Ok(mut sender_guard) = self.rt_sender.lock() {
                        *sender_guard = restore_tx;
                    }
                    if let Ok(mut stream_guard) = self.stream.lock() {
                        *stream_guard = Some(restored);
                    }
                }
                return Err(err);
            }
        };

        // Step 4: Publish the new sender, stream handle, and active config.
        if let Ok(mut sender_guard) = self.rt_sender.lock() {
            *sender_guard = new_sender;
        }
        if let Ok(mut stream_guard) = self.stream.lock() {
            *stream_guard = Some(running_stream);
        }
        if let Ok(mut cfg_guard) = self.config.lock() {
            *cfg_guard = config;
        }

        Ok(self.status())
    }

    /// Gracefully stop the active audio stream, MIDI connection, and any ongoing recording.
    pub fn shutdown(&self) {
        if let Ok(mut rec) = self.recorder.lock()
            && rec.is_recording()
        {
            let _ = rec.stop_capture();
        }
        if let Ok(mut midi) = self.midi.lock() {
            midi.disconnect();
        }
        let stopped = self
            .stream
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
            .and_then(RunningAudioStream::stop);

        if let Some((proc, tr)) = stopped {
            if let Ok(mut pending) = self.pending_processor.lock() {
                *pending = Some(proc);
            }
            if let Ok(mut cached) = self.cached_transport.lock() {
                *cached = tr;
            }
        }

        let _ = self.reclaim_garbage();
    }

    /// Hot-swap the active [`AudioGraphProcessor`] on the audio thread lock-free.
    ///
    /// If no audio stream is running yet, the processor is staged and automatically activated
    /// when [`Self::configure`] opens a stream.
    pub fn swap_processor(&self, processor: Box<dyn AudioGraphProcessor>) -> EngineResult<()> {
        let mut sender = self
            .rt_sender
            .lock()
            .map_err(|_| EngineError::LockPoisoned("rt_sender".to_string()))?;

        if sender.is_connected() {
            sender.swap_processor(processor)
        } else {
            drop(sender);
            let mut pending = self
                .pending_processor
                .lock()
                .map_err(|_| EngineError::LockPoisoned("pending_processor".to_string()))?;
            *pending = Some(processor);
            Ok(())
        }
    }

    /// Reclaim and drop any replaced [`AudioGraphProcessor`] instances returned by the audio thread.
    pub fn reclaim_garbage(&self) -> usize {
        self.rt_sender
            .lock()
            .map(|mut sender| sender.reclaim_garbage())
            .unwrap_or(0)
    }

    fn send_command(&self, cmd: RtCommand) -> EngineResult<()> {
        let mut sender = self
            .rt_sender
            .lock()
            .map_err(|_| EngineError::LockPoisoned("rt_sender".to_string()))?;
        if !sender.is_connected() {
            return Err(EngineError::NotRunning);
        }
        sender.send(cmd)
    }

    /// Start or resume playback.
    pub fn play(&self) -> EngineResult<()> {
        self.send_command(RtCommand::Play)
    }

    /// Pause playback at the current playhead and silence hanging notes.
    pub fn pause(&self) -> EngineResult<()> {
        self.send_command(RtCommand::Pause)
    }

    /// Stop playback, cancel recording/count-in, silence hanging notes, and rewind to beat 0.
    pub fn stop(&self) -> EngineResult<()> {
        self.send_command(RtCommand::Stop)
    }

    /// Jump the playhead immediately to `beat`.
    pub fn seek_beat(&self, beat: f64) -> EngineResult<()> {
        if let Ok(mut cached) = self.cached_transport.lock() {
            cached.beat_pos = if beat.is_finite() { beat.max(0.0) } else { 0.0 };
        }
        self.send_command(RtCommand::SeekBeat(beat))
    }

    /// Update tempo, time signature, loop region, and metronome click state.
    pub fn update_transport(&self, settings: TransportSettings) -> EngineResult<()> {
        if let Ok(mut cached) = self.cached_transport.lock() {
            if settings.bpm.is_finite() {
                cached.bpm = settings.bpm.clamp(20.0, 300.0);
            }
            cached.time_sig_num = settings.time_sig_num.clamp(1, 16);
            cached.time_sig_den = match settings.time_sig_den {
                1 | 2 | 4 | 8 | 16 => settings.time_sig_den,
                _ => 4,
            };
            cached.loop_enabled = settings.loop_enabled;
            cached.loop_start_beat = if settings.loop_start_beat.is_finite() {
                settings.loop_start_beat.max(0.0)
            } else {
                0.0
            };
            cached.loop_end_beat = if settings.loop_end_beat.is_finite() {
                settings.loop_end_beat.max(cached.loop_start_beat)
            } else {
                cached.loop_start_beat
            };
            cached.metronome_enabled = settings.metronome_enabled;
        }
        self.send_command(RtCommand::from(settings))
    }

    /// Apply transport settings (including dynamic `tempo_map` and `time_sig_map`) directly
    /// from a [`virgo_model::TransportState`].
    pub fn apply_project_transport(&self, state: &TransportState) -> EngineResult<()> {
        self.update_transport(TransportSettings::from(state))?;
        self.send_command(RtCommand::SetTempoMap(Box::new(
            CompiledTempoMap::from_transport(state),
        )))
    }

    /// Forward a live MIDI event immediately into the active audio graph.
    pub fn send_live_midi(&self, event: LiveMidiEvent) -> EngineResult<()> {
        self.send_command(RtCommand::LiveMidi(event))
    }

    /// Apply a lock-free in-place parameter update to the active audio graph without
    /// rebuilding/swapping the graph or dropping ringing voices and FX tails.
    pub fn send_live_param(&self, update: LiveParamUpdate) -> EngineResult<()> {
        self.send_command(RtCommand::LiveParam(update))
    }

    /// Update a track's mixer settings in place on the audio thread.
    #[allow(clippy::too_many_arguments)]
    pub fn update_track_mixer(
        &self,
        track_index: usize,
        audible: bool,
        armed: bool,
        volume: f32,
        pan: f32,
        send_reverb: f32,
        send_delay: f32,
    ) -> EngineResult<()> {
        self.send_live_param(LiveParamUpdate::TrackMixer {
            track_index,
            audible,
            armed,
            volume,
            pan,
            send_reverb,
            send_delay,
        })
    }

    /// Update a track's audibility flag in place (e.g. after mute/solo toggle).
    pub fn update_track_audible(&self, track_index: usize, audible: bool) -> EngineResult<()> {
        self.send_live_param(LiveParamUpdate::TrackAudible {
            track_index,
            audible,
        })
    }

    /// Update master output volume scalar in place on the audio thread.
    pub fn update_master_volume(&self, volume: f32) -> EngineResult<()> {
        self.send_live_param(LiveParamUpdate::MasterVolume(volume))
    }

    /// Update a synth track's parameters in place on the audio thread (zero RT drop).
    pub fn update_track_synth(&self, track_index: usize, params: SynthParams) -> EngineResult<()> {
        self.send_live_param(LiveParamUpdate::TrackSynth {
            track_index,
            params: Box::new(params),
        })
    }

    /// Update an existing track insert FX slot's parameters in place on the audio thread (zero RT drop).
    pub fn update_track_fx(
        &self,
        track_index: usize,
        fx_id: String,
        enabled: bool,
        params: Map<String, Value>,
    ) -> EngineResult<()> {
        self.send_live_param(LiveParamUpdate::TrackFx {
            track_index,
            module: Box::new(LiveFxModuleUpdate {
                fx_id,
                enabled,
                params,
            }),
        })
    }

    /// Update an existing master insert FX slot's parameters in place on the audio thread (zero RT drop).
    pub fn update_master_fx(
        &self,
        fx_id: String,
        enabled: bool,
        params: Map<String, Value>,
    ) -> EngineResult<()> {
        self.send_live_param(LiveParamUpdate::MasterFx {
            module: Box::new(LiveFxModuleUpdate {
                fx_id,
                enabled,
                params,
            }),
        })
    }

    /// Enumerate all available native host MIDI input ports.
    pub fn list_midi_inputs(&self) -> EngineResult<Vec<MidiPortInfo>> {
        MidiInputManager::list_midi_inputs()
    }

    /// Connect to a host MIDI input port (or the first available port when `port_name` is `None`),
    /// routing live MIDI messages straight into the real-time audio engine.
    pub fn connect_midi_input(&self, port_name: Option<&str>) -> EngineResult<MidiPortInfo> {
        let sender_arc = Arc::clone(&self.rt_sender);
        let meters_arc = Arc::clone(&self.meters);
        let mut midi = self
            .midi
            .lock()
            .map_err(|_| EngineError::LockPoisoned("midi".to_string()))?;

        midi.connect(port_name, meters_arc, move |event| {
            if let Ok(mut sender) = sender_arc.lock()
                && sender.is_connected()
            {
                let _ = sender.send(RtCommand::LiveMidi(event));
            }
        })
    }

    /// Disconnect any active MIDI input controller.
    pub fn disconnect_midi_input(&self) {
        if let Ok(mut midi) = self.midi.lock() {
            midi.disconnect();
        }
    }

    /// Set which track index incoming live MIDI notes target (`None` = armed track).
    pub fn set_midi_target_track(&self, track_index: Option<usize>) {
        if let Ok(midi) = self.midi.lock() {
            midi.set_target_track(track_index);
        }
    }

    /// Start latency-compensated disk-streaming audio recording (+ MIDI capture) into `dest_wav`
    /// with `count_in_bars` of metronome count-in and `latency_ms` of head latency trim.
    pub fn start_recording(
        &self,
        dest_wav: impl AsRef<Path>,
        count_in_bars: u32,
        latency_ms: f64,
    ) -> EngineResult<()> {
        let (input_device_id, preferred_sr) = {
            let cfg = self
                .config
                .lock()
                .map_err(|_| EngineError::LockPoisoned("config".to_string()))?;
            let sr = self.meters.active_sample_rate();
            (
                cfg.input_device_id.clone(),
                if sr >= 8_000 { sr } else { cfg.sample_rate },
            )
        };

        if let Ok(midi) = self.midi.lock() {
            midi.set_latency_compensation_ms(latency_ms as f32);
            midi.start_recording();
        }

        {
            let mut recorder = self
                .recorder
                .lock()
                .map_err(|_| EngineError::LockPoisoned("recorder".to_string()))?;
            let _capture_sr = recorder.start_capture(
                dest_wav,
                input_device_id.as_deref(),
                Some(preferred_sr),
                latency_ms,
                Some(Arc::clone(&self.meters)),
            )?;
        }

        if let Err(err) = self.send_command(RtCommand::StartCountIn {
            bars: count_in_bars,
            record_after: true,
        }) {
            // Roll back audio & MIDI recorder if the RT stream is not running.
            if let Ok(mut recorder) = self.recorder.lock() {
                let _ = recorder.stop_capture();
            }
            if let Ok(midi) = self.midi.lock() {
                let _ = midi.stop_recording();
            }
            return Err(err);
        }

        Ok(())
    }

    /// Stop active recording, finalize the 24-bit stereo WAV file on disk, and return
    /// [`RecordingResult`].
    pub fn stop_recording(&self) -> EngineResult<RecordingResult> {
        let _ = self.send_command(RtCommand::StopRecording);
        if let Ok(midi) = self.midi.lock() {
            let _ = midi.stop_recording();
        }
        let mut recorder = self
            .recorder
            .lock()
            .map_err(|_| EngineError::LockPoisoned("recorder".to_string()))?;
        recorder.stop_capture()
    }

    /// Play a brief studio reference chime directly through the active WASAPI/cpal output stream.
    pub fn play_test_tone(&self) -> EngineResult<()> {
        self.send_command(RtCommand::PlayTestTone)
    }

    /// Stop MIDI capture and return all latency-compensated recorded MIDI events.
    #[must_use]
    pub fn stop_midi_recording(&self) -> Vec<RecordedMidiEvent> {
        self.midi
            .lock()
            .map(|midi| midi.stop_recording())
            .unwrap_or_default()
    }

    /// Drain buffered recorded MIDI events without stopping capture.
    #[must_use]
    pub fn take_recorded_midi(&self) -> Vec<RecordedMidiEvent> {
        self.midi
            .lock()
            .map(|midi| midi.take_recorded_events())
            .unwrap_or_default()
    }

    /// Capture an atomic [`MeterSnapshot`] (clearing latched peak meters for the next UI frame)
    /// and opportunistically reclaim any dropped audio graphs off the audio thread.
    #[must_use]
    pub fn meter_snapshot(&self) -> MeterSnapshot {
        if let Ok(mut sender) = self.rt_sender.try_lock() {
            let _ = sender.reclaim_garbage();
        }
        self.meters.take_snapshot()
    }

    /// Access the shared lock-free [`MeterBank`] handle directly.
    #[must_use]
    pub fn meters(&self) -> Arc<MeterBank> {
        Arc::clone(&self.meters)
    }

    /// Return a snapshot of the requested [`AudioEngineConfig`].
    #[must_use]
    pub fn config(&self) -> AudioEngineConfig {
        self.config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Return current engine status including active backend, driver mode fallback, and devices.
    #[must_use]
    pub fn status(&self) -> EngineStatus {
        let cfg = self.config();
        let active_info: Option<(ActiveStreamInfo, bool)> = self
            .stream
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|s| (s.info().clone(), s.is_alive())));
        let recorder_active = self
            .recorder
            .lock()
            .map(|r| r.is_recording())
            .unwrap_or(false);
        let connected_midi_port = self
            .midi
            .lock()
            .ok()
            .and_then(|m| m.connected_port());

        match active_info {
            Some((info, alive)) => EngineStatus {
                running: alive,
                requested_driver_mode: cfg.driver_mode,
                active_driver_mode: info.actual_driver_mode,
                fell_back_to_shared: info.fell_back_to_shared,
                backend: info.backend,
                output_device_id: Some(info.device_id),
                output_device_name: Some(info.device_name),
                input_device_id: cfg.input_device_id,
                sample_rate: info.sample_rate,
                buffer_frames: info.buffer_frames,
                recording: recorder_active || self.meters.is_recording(),
                connected_midi_port,
            },
            None => EngineStatus {
                running: false,
                requested_driver_mode: cfg.driver_mode,
                active_driver_mode: cfg.driver_mode,
                fell_back_to_shared: false,
                backend: "offline".to_string(),
                output_device_id: cfg.output_device_id,
                output_device_name: None,
                input_device_id: cfg.input_device_id,
                sample_rate: cfg.sample_rate,
                buffer_frames: cfg.buffer_frames,
                recording: recorder_active,
                connected_midi_port,
            },
        }
    }
}

impl Drop for AudioEngine {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    struct SilenceWithPeakProcessor;

    impl AudioGraphProcessor for SilenceWithPeakProcessor {
        fn process_block(
            &mut self,
            left: &mut [f32],
            right: &mut [f32],
            _sample_rate: u32,
            _transport: &TransportSnapshot,
            track_peaks_out: &mut [(f32, f32)],
        ) {
            left.fill(0.0);
            right.fill(0.0);
            if let Some(slot) = track_peaks_out.first_mut() {
                *slot = (0.42, 0.21);
            }
        }

        fn handle_live_midi(&mut self, _event: LiveMidiEvent) {}
        fn on_seek(&mut self, _beat: f64, _sample_pos: u64) {}
        fn on_stop(&mut self) {}
    }

    #[test]
    fn audio_engine_is_send_and_sync() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<AudioEngine>();
    }

    #[test]
    fn audio_engine_live_lifecycle_and_clean_shutdown() -> Result<(), Box<dyn std::error::Error>> {
        let engine = AudioEngine::new()?;
        let devices = engine.list_devices()?;
        let _midi_ports = engine.list_midi_inputs()?;
        let status = engine.status();

        if status.running {
            assert!(status.sample_rate >= 8_000);
            assert!(status.buffer_frames > 0);
            assert!(
                devices.iter().any(|d| !d.is_input),
                "running engine should correspond to at least one output device"
            );

            engine.swap_processor(Box::new(SilenceWithPeakProcessor))?;
            engine.update_transport(TransportSettings {
                bpm: 120.0,
                time_sig_num: 4,
                time_sig_den: 4,
                loop_enabled: true,
                loop_start_beat: 0.0,
                loop_end_beat: 16.0,
                metronome_enabled: false,
            })?;
            engine.play()?;

            // Give the real Windows WASAPI callback loop a moment to process live blocks.
            std::thread::sleep(Duration::from_millis(80));

            let snap = engine.meter_snapshot();
            assert!(snap.playing);
            assert!(
                snap.beat_pos > 0.0,
                "expected playhead beat_pos to advance during real WASAPI playback, got {}",
                snap.beat_pos
            );
            assert!(
                snap.track_peaks
                    .first()
                    .is_some_and(|&(l, r)| (l - 0.42).abs() < 1e-4 && (r - 0.21).abs() < 1e-4),
                "expected swapped processor track peaks to propagate to MeterBank"
            );

            engine.pause()?;
            engine.stop()?;
            let _ = engine.reclaim_garbage();
        }

        // Shutdown & Drop must complete promptly without hanging.
        engine.shutdown();
        assert!(!engine.status().running);
        Ok(())
    }
}
