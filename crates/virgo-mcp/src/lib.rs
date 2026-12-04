//! Virgo Studio v2 MCP server and local named-pipe attach IPC.

pub mod pipe;
pub mod stdio;

pub use pipe::{
    PipeEnvelope, PipeError, PipeReply, bind_pipe_listener, connect_pipe, pipe_identifier,
    send_pipe_command, serve_single_connection,
};
pub use stdio::{McpTarget, mcp_tool_definitions, run_stdio_server};

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use tempfile::tempdir;
    use virgo_session::{CommandRequest, CommandSource, Session};

    #[test]
    fn named_pipe_roundtrip_works_without_tcp() {
        let Some(tmp) = tempdir().ok() else { return };
        let root = tmp.path().to_path_buf();
        let Ok(listener) = bind_pipe_listener(&root) else {
            return;
        };
        let server_root = root.clone();
        let handle = thread::spawn(move || {
            use interprocess::local_socket::traits::Listener as _;
            if let Ok(stream) = listener.accept() {
                let _ = serve_single_connection(stream, |env| {
                    let mut sess = Session::open(server_root)?;
                    sess.execute(env.request, CommandSource::Mcp)
                });
            }
        });

        let reply = send_pipe_command(
            &root,
            "test-agent",
            CommandRequest {
                id: "project.inspect".into(),
                params: serde_json::Map::new(),
                expected_revision: None,
                request_id: None,
            },
        );
        assert!(reply.is_ok());
        let _ = handle.join();
    }
}
