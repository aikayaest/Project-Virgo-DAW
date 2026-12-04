//! Pure-Rust Real-Time Audio Core for Virgo Studio v2.0 (100% MIT, clean-room).
//!
//! Modules:
//! - [`processor`]: [`AudioGraphProcessor`] trait, [`LiveMidiEvent`], [`TransportSnapshot`],
//!   [`MetronomeGenerator`], and [`SilentProcessor`].
//! - [`meters`]: Zero-mutex atomic [`MeterBank`] and 60 Hz [`MeterSnapshot`].
//! - [`rt_bridge`]: Dual wait-free `rtrb` ring buffers ([`RtSender`], [`RtReceiver`]) and
//!   sample-accurate [`RtRenderCore`].
//! - [`device`]: Windows WASAPI Shared/Exclusive backend with graceful fallback + `cpal` fallback.
//! - [`midi`]: Native WinMM / cross-platform MIDI input manager with latency-compensated recording.
//! - [`recorder`]: Latency-compensated 32-bit float -> 24-bit stereo WAV disk-streaming recorder.
//! - [`engine`]: Thread-safe [`AudioEngine`] controller facade.

pub mod device;
pub mod engine;
pub mod error;
pub mod meters;
pub mod midi;
pub mod processor;
pub mod recorder;
pub mod rt_bridge;

pub use device::{
    ActiveStreamInfo, AudioDeviceInfo, AudioEngineConfig, DriverMode, RunningAudioStream,
    list_audio_devices, start_output_stream,
};
pub use engine::{AudioEngine, EngineStatus};
pub use error::{EngineError, EngineResult};
pub use meters::{MAX_TRACK_METERS, MeterBank, MeterSnapshot};
pub use midi::{
    MidiInputManager, MidiPortInfo, RecordedMidiEvent, compensate_midi_beat, parse_midi_message,
};
pub use processor::{
    AudioGraphProcessor, LiveFxModuleUpdate, LiveMidiEvent, LiveParamUpdate, MetronomeGenerator,
    SilentProcessor, TransportSnapshot,
};
pub use recorder::{AudioRecorder, OfflineRecorderSession, RecordingResult};
pub use rt_bridge::{
    DEFAULT_COMMAND_RING_CAPACITY, DEFAULT_RECLAIM_RING_CAPACITY, RtCommand, RtReceiver,
    RtRenderCore, RtSender, TransportSettings, create_rt_bridge,
};
