//! Error types for the `virgo-vocals` neural singing engine.

use std::path::PathBuf;
use thiserror::Error;

/// Unified error type returned by `virgo-vocals` operations.
#[derive(Debug, Error)]
pub enum VocalError {
    /// ONNX Runtime dynamic library was not found or failed to initialize.
    #[error("ONNX Runtime unavailable: {0}")]
    RuntimeUnavailable(String),

    /// ONNX Runtime returned an error during session creation or inference.
    #[error("ONNX Runtime error: {0}")]
    Ort(String),

    /// Voicebank directory or required asset is missing.
    #[error("Voicebank not found at {path}: {reason}")]
    VoicebankNotFound { path: PathBuf, reason: String },

    /// Voicebank YAML/JSON configuration failed to parse.
    #[error("Invalid voicebank config ({path}): {reason}")]
    InvalidConfig { path: PathBuf, reason: String },

    /// Tensor shape or extraction mismatch during inference.
    #[error("Inference tensor error: {0}")]
    Tensor(String),

    /// Filesystem or WAV I/O error.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// WAV encode/decode error.
    #[error("WAV error: {0}")]
    Wav(String),

    /// Invalid synthesis arguments or empty input.
    #[error("Invalid synthesis input: {0}")]
    InvalidInput(String),
}

impl From<ort::Error> for VocalError {
    fn from(value: ort::Error) -> Self {
        Self::Ort(value.to_string())
    }
}

impl From<hound::Error> for VocalError {
    fn from(value: hound::Error) -> Self {
        Self::Wav(value.to_string())
    }
}
