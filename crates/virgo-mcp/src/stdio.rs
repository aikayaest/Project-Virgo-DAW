//! Compact JSON-RPC 2.0 Model Context Protocol (MCP) stdio server.
//!
//! Exposes 8 compact meta-tools (`project_inspect`, `command_list`, `command_run`,
//! `command_tx_run`, `tx_begin`, `tx_commit`, `tx_rollback`, `history_list`) instead of
//! dumping 40+ tool schemas into agent context.

use crate::pipe::send_pipe_command;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use virgo_session::{
    COMMAND_SPECS, CommandError, CommandRequest, CommandResponse, CommandSource, ErrorCode, Session,
};

const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Debug, Deserialize)]
struct RpcRequest {
    #[serde(default)]
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct RpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Value>,
}

pub enum McpTarget {
    Attach {
        workspace_root: PathBuf,
        client_name: String,
    },
    Headless {
        session: Box<Session>,
    },
}

impl McpTarget {
    fn execute(&mut self, req: CommandRequest) -> Result<CommandResponse, CommandError> {
        match self {
            McpTarget::Attach {
                workspace_root,
                client_name,
            } => send_pipe_command(workspace_root, client_name, req),
            McpTarget::Headless { session } => session.execute(req, CommandSource::Mcp),
        }
    }
}

pub fn mcp_tool_definitions() -> Value {
    json!({
        "tools": [
            {
                "name": "project_inspect",
                "description": "Inspect the active Virgo Studio project state, project directory, autosave status, and any problems.txt validation issues.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "compact": { "type": "boolean", "description": "Omit large waveform peak arrays (default true)." }
                    }
                }
            },
            {
                "name": "command_list",
                "description": "List all available typed Virgo Studio DAW commands and their parameter schemas.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "category": { "type": "string", "description": "Optional filter: read | project | transport | mix | arrangement | midi | history | transaction | vault | assets | plugins | vocals | ai_producer | visualizer" }
                    }
                }
            },
            {
                "name": "command_run",
                "description": "Execute any single typed Virgo Studio command with optional optimistic concurrency (expected_revision) and request_id undo squashing.",
                "inputSchema": {
                    "type": "object",
                    "required": ["id"],
                    "properties": {
                        "id": { "type": "string", "description": "Command id from command_list (e.g. 'track.add', 'midi.write', 'track.fx')." },
                        "params": { "type": "object", "description": "Typed command parameters." },
                        "expected_revision": { "type": "integer", "description": "Optional concurrency guard; fails with REVISION_CONFLICT if stale." },
                        "request_id": { "type": "string", "description": "Optional turn id to squash consecutive calls into one undo snapshot." }
                    }
                }
            },
            {
                "name": "command_tx_run",
                "description": "Execute a multi-step array of commands as ONE true atomic transaction (all-or-nothing, single Ctrl+Z undo step, auto-rollback on any error).",
                "inputSchema": {
                    "type": "object",
                    "required": ["steps"],
                    "properties": {
                        "label": { "type": "string", "description": "Human summary for this atomic transaction." },
                        "expected_revision": { "type": "integer", "description": "Optional base revision guard before starting." },
                        "steps": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "required": ["id"],
                                "properties": {
                                    "id": { "type": "string" },
                                    "params": { "type": "object" }
                                }
                            }
                        }
                    }
                }
            },
            {
                "name": "tx_begin",
                "description": "Start an explicit multi-turn atomic transaction.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "label": { "type": "string" }
                    }
                }
            },
            {
                "name": "tx_commit",
                "description": "Validate and commit the active transaction as one single undo step.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "summary": { "type": "string" }
                    }
                }
            },
            {
                "name": "tx_rollback",
                "description": "Discard all staged changes in the active transaction.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "history_list",
                "description": "List persistent SQLite WAL snapshot history entries for the open project.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "limit": { "type": "integer", "description": "Max entries (default 30)." }
                    }
                }
            }
        ]
    })
}

fn dispatch_tool_call(target: &mut McpTarget, name: &str, args: &Value) -> Value {
    let result: Result<Value, CommandError> = match name {
        "project_inspect" => {
            let mut params = Map::new();
            if let Some(c) = args.get("compact") {
                params.insert("compact".into(), c.clone());
            }
            target
                .execute(CommandRequest {
                    id: "project.inspect".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                })
                .and_then(|r| {
                    serde_json::to_value(r)
                        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))
                })
        }
        "command_list" => {
            let cat_filter = args
                .get("category")
                .and_then(Value::as_str)
                .map(|s| s.to_ascii_lowercase());
            let filtered: Vec<_> = COMMAND_SPECS
                .iter()
                .filter(|s| s.agent_allowed)
                .filter(|s| {
                    cat_filter.as_ref().is_none_or(|cf| {
                        serde_json::to_value(s.category)
                            .ok()
                            .and_then(|v| v.as_str().map(|x| x == cf))
                            .unwrap_or(false)
                    })
                })
                .collect();
            Ok(json!({ "count": filtered.len(), "commands": filtered }))
        }
        "command_run" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let params = args
                .get("params")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let expected_revision = args.get("expected_revision").and_then(Value::as_u64);
            let request_id = args
                .get("request_id")
                .and_then(Value::as_str)
                .map(String::from);
            target
                .execute(CommandRequest {
                    id,
                    params,
                    expected_revision,
                    request_id,
                })
                .and_then(|r| {
                    serde_json::to_value(r)
                        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))
                })
        }
        "command_tx_run" => {
            let label = args
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("Agent atomic batch")
                .to_string();
            let expected_revision = args.get("expected_revision").and_then(Value::as_u64);
            let steps = args
                .get("steps")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();

            let mut begin_params = Map::new();
            begin_params.insert("label".into(), Value::String(label.clone()));
            match target.execute(CommandRequest {
                id: "tx.begin".into(),
                params: begin_params,
                expected_revision,
                request_id: None,
            }) {
                Err(e) => Err(e),
                Ok(_) => {
                    let mut step_results = Vec::new();
                    let mut failed: Option<(usize, CommandError)> = None;
                    for (idx, step) in steps.iter().enumerate() {
                        let sid = step
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let sparams = step
                            .get("params")
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        match target.execute(CommandRequest {
                            id: sid,
                            params: sparams,
                            expected_revision: None,
                            request_id: None,
                        }) {
                            Ok(r) => step_results.push(json!({
                                "step": idx,
                                "summary": r.summary,
                                "data": r.data
                            })),
                            Err(err) => {
                                failed = Some((idx, err));
                                break;
                            }
                        }
                    }
                    if let Some((idx, err)) = failed {
                        let _ = target.execute(CommandRequest {
                            id: "tx.rollback".into(),
                            params: Map::new(),
                            expected_revision: None,
                            request_id: None,
                        });
                        Err(CommandError::with_details(
                            err.code,
                            format!(
                                "Atomic transaction rolled back at step {idx}: {}",
                                err.message
                            ),
                            json!({ "failed_step": idx, "cause": err }),
                        ))
                    } else {
                        let mut commit_params = Map::new();
                        commit_params.insert("summary".into(), Value::String(label));
                        target
                            .execute(CommandRequest {
                                id: "tx.commit".into(),
                                params: commit_params,
                                expected_revision: None,
                                request_id: None,
                            })
                            .map(|r| {
                                json!({
                                    "ok": true,
                                    "revision": r.revision,
                                    "summary": r.summary,
                                    "steps_committed": step_results.len(),
                                    "step_results": step_results
                                })
                            })
                    }
                }
            }
        }
        "tx_begin" => {
            let mut params = Map::new();
            if let Some(l) = args.get("label") {
                params.insert("label".into(), l.clone());
            }
            target
                .execute(CommandRequest {
                    id: "tx.begin".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                })
                .and_then(|r| {
                    serde_json::to_value(r)
                        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))
                })
        }
        "tx_commit" => {
            let mut params = Map::new();
            if let Some(s) = args.get("summary") {
                params.insert("summary".into(), s.clone());
            }
            target
                .execute(CommandRequest {
                    id: "tx.commit".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                })
                .and_then(|r| {
                    serde_json::to_value(r)
                        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))
                })
        }
        "tx_rollback" => target
            .execute(CommandRequest {
                id: "tx.rollback".into(),
                params: Map::new(),
                expected_revision: None,
                request_id: None,
            })
            .and_then(|r| {
                serde_json::to_value(r)
                    .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))
            }),
        "history_list" => {
            let mut params = Map::new();
            if let Some(l) = args.get("limit") {
                params.insert("limit".into(), l.clone());
            }
            target
                .execute(CommandRequest {
                    id: "history.list".into(),
                    params,
                    expected_revision: None,
                    request_id: None,
                })
                .and_then(|r| {
                    serde_json::to_value(r)
                        .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))
                })
        }
        other => Err(CommandError::new(
            ErrorCode::UnknownCommand,
            format!("Unknown MCP tool '{other}'"),
        )),
    };

    match result {
        Ok(val) => {
            let text = serde_json::to_string_pretty(&val).unwrap_or_else(|_| "{}".into());
            json!({
                "content": [{ "type": "text", "text": text }],
                "isError": false
            })
        }
        Err(err) => {
            let text = serde_json::to_string_pretty(&err).unwrap_or_else(|_| err.to_string());
            json!({
                "content": [{ "type": "text", "text": text }],
                "isError": true
            })
        }
    }
}

/// Run the stdio MCP JSON-RPC loop until EOF.
pub fn run_stdio_server(
    workspace_root: &Path,
    attach: bool,
    client_name: &str,
) -> Result<(), String> {
    let mut target = if attach {
        McpTarget::Attach {
            workspace_root: workspace_root.to_path_buf(),
            client_name: client_name.to_string(),
        }
    } else {
        let session = Session::open(workspace_root.to_path_buf()).map_err(|e| e.to_string())?;
        McpTarget::Headless {
            session: Box::new(session),
        }
    };

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line_res in stdin.lock().lines() {
        let line = line_res.map_err(|e| e.to_string())?;
        let trimmed = line.trim().trim_start_matches('\u{feff}').trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: RpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                let err_resp = RpcResponse {
                    jsonrpc: "2.0",
                    id: Value::Null,
                    result: None,
                    error: Some(json!({ "code": -32700, "message": format!("Parse error: {e}") })),
                };
                if let Ok(s) = serde_json::to_string(&err_resp) {
                    let _ = writeln!(out, "{s}");
                    let _ = out.flush();
                }
                continue;
            }
        };

        // Notifications have no `id` and expect no reply.
        let Some(id) = req.id else {
            continue;
        };

        let resp = match req.method.as_str() {
            "initialize" => RpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": {
                        "name": "virgo-studio",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "Virgo Studio v2 Agent-Native DAW. Use command_list to inspect typed commands, project_inspect to read state, and command_tx_run for atomic multi-step edits (single Ctrl+Z undo)."
                })),
                error: None,
            },
            "ping" => RpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(json!({})),
                error: None,
            },
            "tools/list" => RpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(mcp_tool_definitions()),
                error: None,
            },
            "tools/call" => {
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let args = req
                    .params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                RpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(dispatch_tool_call(&mut target, name, &args)),
                    error: None,
                }
            }
            other => RpcResponse {
                jsonrpc: "2.0",
                id,
                result: None,
                error: Some(json!({ "code": -32601, "message": format!("Method not found: {other}") })),
            },
        };

        if let Ok(encoded) = serde_json::to_string(&resp) {
            let _ = writeln!(out, "{encoded}");
            let _ = out.flush();
        }
    }
    Ok(())
}
