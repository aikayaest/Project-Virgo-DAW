//! Error types for the Virgo Studio real-time audio engine.

use thiserror::Error;

/// Unified error type returned by `virgo-engine` operations.
#[derive(Debug, Error)]
pub enum EngineError {
    /// Audio device enumeration, selection, or format negotiation failed.
    #[error("audio device error: {0}")]
    Device(String),

    /// No audio output device is available on the host.
    #[error("no audio output device available")]
    NoOutputDevice,

    /// No audio input device is available on the host.
    #[error("no audio input device available")]
    NoInputDevice,

    /// Audio stream initialization or runtime execution failed.
    #[error("audio stream error: {0}")]
    Stream(String),

    /// Native MIDI subsystem error.
    #[error("MIDI error: {0}")]
    Midi(String),

    /// Disk-streaming audio recorder error.
    #[error("audio recorder error: {0}")]
    Recorder(String),

    /// The wait-free UI -> RT command ring buffer is currently full.
    #[error("real-time command ring buffer is full")]
    CommandQueueFull,

    /// The audio engine is not currently attached to an active stream.
    #[error("audio engine stream is not running")]
    NotRunning,

    /// Standard filesystem / I/O error.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// WAV encoding / decoding error from `hound`.
    #[error("WAV error: {0}")]
    Wav(#[from] hound::Error),

    /// Internal mutex was poisoned by a panic on another thread.
    #[error("internal lock poisoned: {0}")]
    LockPoisoned(String),
}

/// Convenient result alias for `virgo-engine`.
pub type EngineResult<T> = Result<T, EngineError>;
