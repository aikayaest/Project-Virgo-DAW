//! Error types for the DAW-side plugin supervisor and parallel quarantine scanner.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum PluginError {
    #[error("Plugin I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Plugin metadata JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Plugin IPC error: {0}")]
    Ipc(#[from] virgo_ipc::IpcError),
    #[error("Plugin SHM error: {0}")]
    Shm(#[from] virgo_ipc::ShmError),
    #[error("Plugin state blob error: {0}")]
    Blob(#[from] virgo_project::BlobError),
    #[error("Project filesystem error: {0}")]
    Fs(#[from] virgo_project::FsError),
    #[error("Could not locate virgo-plugin-host executable: {0}")]
    HostBinaryNotFound(String),
    #[error("Plugin slot not found: '{0}'")]
    SlotNotFound(String),
    #[error("Plugin slot already loaded: '{0}'")]
    SlotAlreadyLoaded(String),
    #[error("Failed to spawn or connect isolated plugin host worker: {0}")]
    WorkerSpawnFailed(String),
    #[error("Isolated plugin host worker timed out: {0}")]
    WorkerTimeout(String),
    #[error("Isolated plugin host returned error: {0}")]
    HostReturnedError(String),
    #[error("Unexpected IPC response from plugin host: {0}")]
    UnexpectedResponse(String),
    #[error("Audio channel length mismatch: left={left}, right={right}")]
    InvalidBufferLength { left: usize, right: usize },
    #[error("Unsupported plugin format: '{0}'")]
    UnsupportedFormat(String),
}
