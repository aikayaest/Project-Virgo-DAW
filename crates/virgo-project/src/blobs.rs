//! Content-addressed immutable binary blob store (`assets/blobs/<sha256>.bin`).
//!
//! Used for opaque CLAP/VST3 plugin state chunks and binary sidecars so undo/redo
//! and version history always restore the exact plugin preset rather than overwriting in place.

use crate::fs_atomic::{FsError, write_atomic};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum BlobError {
    #[error("Invalid SHA-256 blob hash: '{0}'")]
    InvalidHash(String),
    #[error("Blob not found: {0}")]
    NotFound(String),
    #[error("Blob integrity mismatch for {hash}: expected {hash}, got {actual}")]
    IntegrityMismatch { hash: String, actual: String },
    #[error(transparent)]
    Fs(#[from] FsError),
    #[error("I/O error reading {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn validate_hash(hash: &str) -> Result<(), BlobError> {
    if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(BlobError::InvalidHash(hash.to_string()))
    }
}

pub fn blob_path(project_dir: &Path, hash: &str) -> Result<PathBuf, BlobError> {
    validate_hash(hash)?;
    Ok(project_dir
        .join("assets")
        .join("blobs")
        .join(format!("{}.bin", hash.to_ascii_lowercase())))
}

/// Store bytes immutably by SHA-256 digest. If the identical blob already exists, skips writing.
pub fn store_blob(project_dir: &Path, bytes: &[u8]) -> Result<String, BlobError> {
    let hash = sha256_hex(bytes);
    let path = blob_path(project_dir, &hash)?;
    if !path.exists() {
        write_atomic(&path, bytes)?;
    }
    Ok(hash)
}

/// Load and verify integrity of a stored blob by its SHA-256 digest.
pub fn load_blob(project_dir: &Path, hash: &str) -> Result<Vec<u8>, BlobError> {
    let path = blob_path(project_dir, hash)?;
    if !path.exists() {
        return Err(BlobError::NotFound(hash.to_string()));
    }
    let bytes = fs::read(&path).map_err(|source| BlobError::Io { path, source })?;
    let actual = sha256_hex(&bytes);
    if !actual.eq_ignore_ascii_case(hash) {
        return Err(BlobError::IntegrityMismatch {
            hash: hash.to_string(),
            actual,
        });
    }
    Ok(bytes)
}
