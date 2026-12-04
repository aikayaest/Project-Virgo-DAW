//! Structured machine-readable command errors for UI, CLI, and AI agents.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    UnknownCommand,
    InvalidParams,
    NotFound,
    ValidationFailed,
    RevisionConflict,
    PermissionDenied,
    PathOutOfBounds,
    TransactionActive,
    NoActiveTransaction,
    IoError,
    InternalError,
}

#[derive(Debug, Clone, Serialize, Deserialize, Error)]
#[error("[{code:?}] {message}")]
pub struct CommandError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl CommandError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(code: ErrorCode, message: impl Into<String>, details: Value) -> Self {
        Self {
            code,
            message: message.into(),
            details: Some(details),
        }
    }
}
