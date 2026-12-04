//! Length-prefixed `postcard` binary framing over Windows Named Pipes (and Unix sockets).

use crate::protocol::{HostRequest, HostResponse};
use interprocess::local_socket::{
    GenericFilePath, GenericNamespaced, ListenerOptions, ToFsName, ToNsName,
    traits::{Listener as _, Stream as _},
};
pub use interprocess::local_socket::{Listener, Stream};
use serde::{Serialize, de::DeserializeOwned};
use std::io::{ErrorKind, Read, Write};
use thiserror::Error;

/// Maximum single IPC frame size (16 MiB safety cap).
pub const MAX_IPC_FRAME_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum IpcError {
    #[error("IPC I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("IPC binary codec error: {0}")]
    Codec(#[from] postcard::Error),
    #[error("IPC frame size {size} exceeds maximum allowed {max} bytes")]
    FrameTooLarge { size: usize, max: usize },
    #[error("IPC peer closed connection unexpectedly")]
    UnexpectedEof,
    #[error("Invalid IPC pipe name: {0}")]
    InvalidPipeName(String),
}

/// Canonical named-pipe identifier for a plugin host worker (`virgo-plugin-host-<id>`).
#[must_use]
pub fn host_pipe_name(worker_id: &str) -> String {
    let trimmed = worker_id.trim();
    if trimmed.starts_with("virgo-plugin-host-") {
        trimmed.to_string()
    } else {
        format!("virgo-plugin-host-{trimmed}")
    }
}

/// Bind a synchronous local named-pipe listener for `pipe_name`.
pub fn bind_host_pipe(pipe_name: &str) -> Result<Listener, IpcError> {
    let normalized = normalize_pipe_name(pipe_name)?;
    let opts = if cfg!(windows) {
        let name = normalized.to_ns_name::<GenericNamespaced>()?;
        ListenerOptions::new().name(name)
    } else {
        let sock_path = std::env::temp_dir().join(format!("{normalized}.sock"));
        let _ = std::fs::remove_file(&sock_path);
        let name = sock_path.to_fs_name::<GenericFilePath>()?;
        ListenerOptions::new().name(name)
    };
    Ok(opts.create_sync()?)
}

/// Connect to a bound local named-pipe listener for `pipe_name`.
pub fn connect_host_pipe(pipe_name: &str) -> Result<Stream, IpcError> {
    let normalized = normalize_pipe_name(pipe_name)?;
    let stream = if cfg!(windows) {
        let name = normalized.to_ns_name::<GenericNamespaced>()?;
        Stream::connect(name)?
    } else {
        let sock_path = std::env::temp_dir().join(format!("{normalized}.sock"));
        let name = sock_path.to_fs_name::<GenericFilePath>()?;
        Stream::connect(name)?
    };
    Ok(stream)
}

/// Accept a single incoming client connection on a bound local named-pipe listener.
pub fn accept_host_pipe(listener: &Listener) -> Result<Stream, IpcError> {
    Ok(listener.accept()?)
}

/// Write a 4-byte little-endian length-prefixed `postcard` frame.
pub fn write_frame<W: Write, T: Serialize>(writer: &mut W, value: &T) -> Result<(), IpcError> {
    let payload = postcard::to_stdvec(value)?;
    if payload.len() > MAX_IPC_FRAME_BYTES {
        return Err(IpcError::FrameTooLarge {
            size: payload.len(),
            max: MAX_IPC_FRAME_BYTES,
        });
    }
    let len_u32 = u32::try_from(payload.len()).map_err(|_| IpcError::FrameTooLarge {
        size: payload.len(),
        max: MAX_IPC_FRAME_BYTES,
    })?;
    writer.write_all(&len_u32.to_le_bytes())?;
    writer.write_all(&payload)?;
    writer.flush()?;
    Ok(())
}

/// Read a 4-byte little-endian length-prefixed `postcard` frame.
pub fn read_frame<R: Read, T: DeserializeOwned>(reader: &mut R) -> Result<T, IpcError> {
    let mut len_buf = [0u8; 4];
    match reader.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::UnexpectedEof => {
            return Err(IpcError::UnexpectedEof);
        }
        Err(err) => return Err(IpcError::Io(err)),
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    if len > MAX_IPC_FRAME_BYTES {
        return Err(IpcError::FrameTooLarge {
            size: len,
            max: MAX_IPC_FRAME_BYTES,
        });
    }
    let mut payload = vec![0u8; len];
    match reader.read_exact(&mut payload) {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::UnexpectedEof => {
            return Err(IpcError::UnexpectedEof);
        }
        Err(err) => return Err(IpcError::Io(err)),
    }
    Ok(postcard::from_bytes(&payload)?)
}

/// Send a `HostRequest` over a connected pipe stream and await its `HostResponse`.
pub fn exchange_request(
    stream: &mut Stream,
    request: &HostRequest,
) -> Result<HostResponse, IpcError> {
    write_frame(stream, request)?;
    read_frame(stream)
}

fn normalize_pipe_name(pipe_name: &str) -> Result<String, IpcError> {
    let trimmed = pipe_name.trim();
    if trimmed.is_empty()
        || trimmed.contains('\\')
        || trimmed.contains('/')
        || trimmed.contains('\0')
    {
        return Err(IpcError::InvalidPipeName(pipe_name.to_string()));
    }
    Ok(trimmed.to_string())
}
