//! Local Windows Named Pipe / Unix Socket bridge for live `--attach` MCP control.
//!
//! Replaces the unauthenticated `127.0.0.1:8765` TCP server completely.

use interprocess::local_socket::{
    GenericFilePath, GenericNamespaced, ListenerOptions, Stream, ToFsName, ToNsName,
    traits::Stream as _,
};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use thiserror::Error;
use virgo_project::sha256_hex;
use virgo_session::{CommandError, CommandRequest, CommandResponse, ErrorCode};

const MAX_PIPE_LINE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum PipeError {
    #[error("IPC I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("IPC JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("IPC frame exceeds 16 MiB safety cap")]
    FrameTooLarge,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipeEnvelope {
    pub client_name: String,
    pub request: CommandRequest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipeReply {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response: Option<CommandResponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<CommandError>,
}

/// Deterministic workspace-scoped local pipe identifier (no TCP port!).
pub fn pipe_identifier(workspace_root: &Path) -> String {
    let canon = std::fs::canonicalize(workspace_root)
        .unwrap_or_else(|_| workspace_root.to_path_buf());
    let digest = sha256_hex(canon.to_string_lossy().as_bytes());
    let short = digest.get(..12).unwrap_or("default");
    format!("virgo-studio-v2-{short}")
}

pub fn bind_pipe_listener(
    workspace_root: &Path,
) -> Result<interprocess::local_socket::Listener, PipeError> {
    let id = pipe_identifier(workspace_root);
    let opts = if cfg!(windows) {
        let name = id.to_ns_name::<GenericNamespaced>()?;
        ListenerOptions::new().name(name)
    } else {
        let sock_path = std::env::temp_dir().join(format!("{id}.sock"));
        let _ = std::fs::remove_file(&sock_path);
        let name = sock_path.to_fs_name::<GenericFilePath>()?;
        ListenerOptions::new().name(name)
    };
    Ok(opts.create_sync()?)
}

pub fn connect_pipe(workspace_root: &Path) -> Result<Stream, PipeError> {
    let id = pipe_identifier(workspace_root);
    let stream = if cfg!(windows) {
        let name = id.to_ns_name::<GenericNamespaced>()?;
        Stream::connect(name)?
    } else {
        let sock_path = std::env::temp_dir().join(format!("{id}.sock"));
        let name = sock_path.to_fs_name::<GenericFilePath>()?;
        Stream::connect(name)?
    };
    Ok(stream)
}

pub fn send_pipe_command(
    workspace_root: &Path,
    client_name: &str,
    request: CommandRequest,
) -> Result<CommandResponse, CommandError> {
    let mut stream = connect_pipe(workspace_root).map_err(|e| {
        CommandError::new(
            ErrorCode::IoError,
            format!("Could not attach to live Virgo Studio desktop pipe: {e}"),
        )
    })?;
    let env = PipeEnvelope {
        client_name: client_name.to_string(),
        request,
    };
    let mut line = serde_json::to_string(&env)
        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))?;
    line.push('\n');
    stream
        .write_all(line.as_bytes())
        .and_then(|()| stream.flush())
        .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;

    let mut reader = BufReader::new(stream);
    let mut resp_line = String::new();
    let n = (&mut reader)
        .take((MAX_PIPE_LINE_BYTES + 1) as u64)
        .read_line(&mut resp_line)
        .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
    if n == 0 {
        return Err(CommandError::new(
            ErrorCode::IoError,
            "Desktop pipe closed before replying",
        ));
    }
    if resp_line.len() > MAX_PIPE_LINE_BYTES {
        return Err(CommandError::new(
            ErrorCode::InternalError,
            "Pipe reply exceeded 16 MiB cap",
        ));
    }
    let reply: PipeReply = serde_json::from_str(&resp_line)
        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))?;
    if reply.ok {
        reply.response.ok_or_else(|| {
            CommandError::new(ErrorCode::InternalError, "Missing response payload")
        })
    } else {
        Err(reply.error.unwrap_or_else(|| {
            CommandError::new(ErrorCode::InternalError, "Unknown desktop pipe error")
        }))
    }
}

/// Handle a single incoming pipe stream connection using caller-provided dispatch closure.
pub fn serve_single_connection<F>(stream: Stream, handler: F) -> Result<(), PipeError>
where
    F: FnOnce(PipeEnvelope) -> Result<CommandResponse, CommandError>,
{
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    let n = (&mut reader)
        .take((MAX_PIPE_LINE_BYTES + 1) as u64)
        .read_line(&mut line)?;
    if n == 0 {
        return Ok(());
    }
    if line.len() > MAX_PIPE_LINE_BYTES {
        return Err(PipeError::FrameTooLarge);
    }
    let reply = match serde_json::from_str::<PipeEnvelope>(&line) {
        Ok(env) => match handler(env) {
            Ok(response) => PipeReply {
                ok: true,
                response: Some(response),
                error: None,
            },
            Err(err) => PipeReply {
                ok: false,
                response: None,
                error: Some(err),
            },
        },
        Err(err) => PipeReply {
            ok: false,
            response: None,
            error: Some(CommandError::new(
                ErrorCode::InvalidParams,
                format!("Malformed pipe JSON: {err}"),
            )),
        },
    };
    let mut out = serde_json::to_string(&reply)?;
    out.push('\n');
    let mut stream = reader.into_inner();
    stream.write_all(out.as_bytes())?;
    stream.flush()?;
    Ok(())
}
