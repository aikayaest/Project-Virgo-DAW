//! Atomic file writes, symlink-safe path confinement, and single-writer locks.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use thiserror::Error;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Error)]
pub enum FsError {
    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("Path '{candidate}' escapes allowed root '{root}'")]
    PathEscape { candidate: PathBuf, root: PathBuf },
    #[error("Project is already locked by another Virgo Studio instance: {0}")]
    AlreadyLocked(PathBuf),
}

/// Write `bytes` atomically via sibling temp file + `sync_all` + rename.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), FsError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|source| FsError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let tmp_name = format!(".{file_name}.{pid}.{seq}.tmp");
    let tmp_path = target.with_file_name(tmp_name);

    {
        let mut f = File::create(&tmp_path).map_err(|source| FsError::Io {
            path: tmp_path.clone(),
            source,
        })?;
        f.write_all(bytes).map_err(|source| FsError::Io {
            path: tmp_path.clone(),
            source,
        })?;
        f.sync_all().map_err(|source| FsError::Io {
            path: tmp_path.clone(),
            source,
        })?;
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        // On Windows, a transient reader can briefly hold a handle; clean up temp on failure.
        let _ = fs::remove_file(&tmp_path);
        return Err(FsError::Io {
            path: target.to_path_buf(),
            source: err,
        });
    }
    Ok(())
}

/// Normalize lexical components (resolving `.` and rejecting escaping `..`) before disk check.
fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolve `candidate` relative to `root` (or absolute) and verify it strictly stays inside `root`.
/// Handles both existing paths (full symlink resolution via `canonicalize`) and not-yet-created targets.
pub fn confine_path(root: &Path, candidate: &Path) -> Result<PathBuf, FsError> {
    fs::create_dir_all(root).map_err(|source| FsError::Io {
        path: root.to_path_buf(),
        source,
    })?;
    let canon_root = fs::canonicalize(root).map_err(|source| FsError::Io {
        path: root.to_path_buf(),
        source,
    })?;

    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        canon_root.join(candidate)
    };

    if joined.exists() {
        let resolved = fs::canonicalize(&joined).map_err(|source| FsError::Io {
            path: joined.clone(),
            source,
        })?;
        if !resolved.starts_with(&canon_root) {
            return Err(FsError::PathEscape {
                candidate: candidate.to_path_buf(),
                root: canon_root,
            });
        }
        return Ok(resolved);
    }

    // Target does not exist yet: canonicalize deepest existing ancestor and append clean tail.
    let mut existing = joined.clone();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else {
            return Err(FsError::PathEscape {
                candidate: candidate.to_path_buf(),
                root: canon_root,
            });
        };
        if name == ".." {
            return Err(FsError::PathEscape {
                candidate: candidate.to_path_buf(),
                root: canon_root,
            });
        }
        tail.push(name.to_os_string());
        let Some(parent) = existing.parent() else {
            return Err(FsError::PathEscape {
                candidate: candidate.to_path_buf(),
                root: canon_root,
            });
        };
        existing = parent.to_path_buf();
    }

    let mut resolved = fs::canonicalize(&existing).map_err(|source| FsError::Io {
        path: existing,
        source,
    })?;
    for seg in tail.into_iter().rev() {
        resolved.push(seg);
    }
    let normalized = normalize_lexical(&resolved);
    if !normalized.starts_with(&canon_root) {
        return Err(FsError::PathEscape {
            candidate: candidate.to_path_buf(),
            root: canon_root,
        });
    }
    Ok(normalized)
}

/// Exclusive advisory OS file lock for a live `.virgo/` project folder (zero `unsafe`).
pub struct ProjectLock {
    _file: File,
    path: PathBuf,
}

impl ProjectLock {
    pub fn acquire(project_dir: &Path) -> Result<Self, FsError> {
        let meta_dir = project_dir.join(".virgo");
        fs::create_dir_all(&meta_dir).map_err(|source| FsError::Io {
            path: meta_dir.clone(),
            source,
        })?;
        let lock_path = meta_dir.join("lock");
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|source| FsError::Io {
                path: lock_path.clone(),
                source,
            })?;
        file.try_lock()
            .map_err(|_| FsError::AlreadyLocked(lock_path.clone()))?;
        Ok(Self {
            _file: file,
            path: lock_path,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}
