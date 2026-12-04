//! Error types for `virgo-media`.

use thiserror::Error;

/// Unified error type for audio decoding, encoding, DAW interchange export,
/// and ElevenLabs TTS operations.
#[derive(Debug, Error)]
pub enum MediaError {
    /// Filesystem or stream I/O error.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// Audio decoding error (WAV, FLAC, MP3, OGG, AAC, AIFF, CAF).
    #[error("Audio decode error: {0}")]
    Decode(String),

    /// Audio encoding error (WAV, FLAC, MP3).
    #[error("Audio encode error: {0}")]
    Encode(String),

    /// Unsupported file format, codec, bit depth, or sample rate.
    #[error("Unsupported format: {0}")]
    UnsupportedFormat(String),

    /// Invalid input parameters or empty payload.
    #[error("Invalid input: {0}")]
    InvalidInput(String),

    /// Base64 decoding error on uploaded audio payloads.
    #[error("Base64 decode error: {0}")]
    Base64(#[from] base64::DecodeError),

    /// Standard MIDI File generation or serialization error.
    #[error("MIDI export error: {0}")]
    Midi(String),

    /// XML serialization error during `.dawproject` generation.
    #[error("XML error: {0}")]
    Xml(String),

    /// ZIP archive creation or inspection error.
    #[error("ZIP archive error: {0}")]
    Zip(#[from] zip::result::ZipError),

    /// JSON serialization or deserialization error.
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    /// HTTP transport or network error (ElevenLabs API).
    #[error("HTTP error: {0}")]
    Http(String),

    /// Missing or rejected API key (HTTP 401).
    #[error("Unauthorized: {0}")]
    Unauthorized(String),

    /// Non-success HTTP response from an external API.
    #[error("API error (HTTP {status}): {message}")]
    Api { status: u16, message: String },
}
