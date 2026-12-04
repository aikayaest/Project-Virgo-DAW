//! Persistent SQLite WAL + zlib snapshot history & crash-recovery autosave store.
//!
//! Stored in `<project_dir>/.virgo/history.sqlite`. Avoids both full-project RAM bloat
//! and Sound Tools' O(N) synchronous loose-Git hashing pitfall.

use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;
use virgo_model::{ProjectState, utc_now};

#[derive(Debug, Error)]
pub enum HistoryError {
    #[error("SQLite history error: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("Compression error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("History entry {0} not found")]
    NotFound(i64),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntryMeta {
    pub id: i64,
    pub revision: u64,
    pub source: String,
    pub summary: String,
    pub request_id: Option<String>,
    pub created_at: String,
    pub payload_bytes: usize,
}

pub struct HistoryStore {
    conn: Connection,
    db_path: PathBuf,
    max_entries: usize,
}

impl HistoryStore {
    pub fn open(project_dir: &Path) -> Result<Self, HistoryError> {
        let meta_dir = project_dir.join(".virgo");
        fs::create_dir_all(&meta_dir)?;
        let db_path = meta_dir.join("history.sqlite");
        let conn = Connection::open(&db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS snapshots (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 revision INTEGER NOT NULL,
                 source TEXT NOT NULL,
                 summary TEXT NOT NULL,
                 request_id TEXT,
                 created_at TEXT NOT NULL,
                 payload_zlib BLOB NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_snapshots_rev ON snapshots(revision DESC);
             CREATE INDEX IF NOT EXISTS idx_snapshots_req ON snapshots(request_id);",
        )?;
        Ok(Self {
            conn,
            db_path,
            max_entries: 256,
        })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn compress_project(project: &ProjectState) -> Result<Vec<u8>, HistoryError> {
        // Strip transient waveform_peaks before compressing into history snapshots.
        let mut slim = project.clone();
        for t in &mut slim.tracks {
            for c in &mut t.clips {
                c.waveform_peaks.clear();
            }
        }
        let json = serde_json::to_vec(&slim)?;
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(&json)?;
        Ok(enc.finish()?)
    }

    fn decompress_project(bytes: &[u8]) -> Result<ProjectState, HistoryError> {
        let mut dec = ZlibDecoder::new(bytes);
        let mut out = Vec::new();
        dec.read_to_end(&mut out)?;
        Ok(serde_json::from_slice(&out)?)
    }

    /// Append a new compressed snapshot, or squash into the head entry if `request_id` matches.
    pub fn record(
        &mut self,
        project: &ProjectState,
        source: &str,
        summary: &str,
        request_id: Option<&str>,
    ) -> Result<i64, HistoryError> {
        let compressed = Self::compress_project(project)?;
        let now = utc_now();

        if let Some(req_id) = request_id {
            let head: Option<(i64, Option<String>)> = self
                .conn
                .query_row(
                    "SELECT id, request_id FROM snapshots ORDER BY id DESC LIMIT 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if let Some((head_id, Some(head_req))) = head
                && head_req == req_id {
                    self.conn.execute(
                        "UPDATE snapshots SET revision = ?1, summary = ?2, created_at = ?3, payload_zlib = ?4 WHERE id = ?5",
                        params![project.version as i64, summary, now, compressed, head_id],
                    )?;
                    return Ok(head_id);
                }
        }

        self.conn.execute(
            "INSERT INTO snapshots (revision, source, summary, request_id, created_at, payload_zlib)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                project.version as i64,
                source,
                summary,
                request_id,
                now,
                compressed
            ],
        )?;
        let new_id = self.conn.last_insert_rowid();

        // Prune oldest entries past cap cleanly.
        self.conn.execute(
            "DELETE FROM snapshots WHERE id NOT IN (
                 SELECT id FROM snapshots ORDER BY id DESC LIMIT ?1
             )",
            params![self.max_entries as i64],
        )?;

        Ok(new_id)
    }

    pub fn list(&self, limit: usize) -> Result<Vec<HistoryEntryMeta>, HistoryError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, revision, source, summary, request_id, created_at, length(payload_zlib)
             FROM snapshots ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.max(1) as i64], |row| {
            let rev: i64 = row.get(1)?;
            let sz: i64 = row.get(6)?;
            Ok(HistoryEntryMeta {
                id: row.get(0)?,
                revision: rev.max(0) as u64,
                source: row.get(2)?,
                summary: row.get(3)?,
                request_id: row.get(4)?,
                created_at: row.get(5)?,
                payload_bytes: sz.max(0) as usize,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn load_entry(&self, entry_id: i64) -> Result<ProjectState, HistoryError> {
        let blob: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT payload_zlib FROM snapshots WHERE id = ?1",
                params![entry_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(bytes) = blob else {
            return Err(HistoryError::NotFound(entry_id));
        };
        Self::decompress_project(&bytes)
    }

    pub fn latest_recovery(&self) -> Result<Option<(HistoryEntryMeta, ProjectState)>, HistoryError> {
        let list = self.list(1)?;
        let Some(meta) = list.into_iter().next() else {
            return Ok(None);
        };
        let proj = self.load_entry(meta.id)?;
        Ok(Some((meta, proj)))
    }
}
