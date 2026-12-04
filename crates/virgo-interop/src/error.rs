//! Error types for Phase 5 DAW project interoperability importers.

use thiserror::Error;

/// Unified error type returned by all `virgo-interop` project importers.
#[derive(Debug, Error)]
pub enum InteropError {
    /// Filesystem I/O failure while reading source projects or extracting embedded audio.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// ZIP archive failure while reading `.dawproject` containers.
    #[error("ZIP archive error: {0}")]
    Zip(#[from] zip::result::ZipError),

    /// Malformed XML in `.dawproject` or Ableton `.als` payloads.
    #[error("XML parse error: {0}")]
    Xml(String),

    /// Standard MIDI File (`.mid`) parsing failure.
    #[error("MIDI parse error: {0}")]
    Midi(String),

    /// Ableton Live (`.als`) decompression or structure error.
    #[error("Ableton Live (.als) parse error: {0}")]
    Als(String),

    /// FL Studio (`.flp`) binary header or event stream error.
    #[error("FL Studio (.flp) parse error: {0}")]
    Flp(String),

    /// Embedded audio decoding or waveform analysis error.
    #[error("Media error: {0}")]
    Media(#[from] virgo_media::MediaError),

    /// Unsupported or unrecognized external DAW project extension/header.
    #[error("Unsupported DAW project format: {0}")]
    UnsupportedFormat(String),

    /// Blocked archive entry or file reference attempting path traversal or absolute writes.
    #[error("Blocked unsafe archive path: {0}")]
    UnsafePath(String),

    /// General malformed or missing required data inside an imported project.
    #[error("Invalid project data: {0}")]
    InvalidData(String),
}
