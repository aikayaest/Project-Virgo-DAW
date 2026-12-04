//! Live file watcher for split-folder `MySong.virgo/` workspaces.
//!
//! Uses `notify` raw events with 100 ms burst coalescing (borrowing Sound Tools' burst-grouping
//! pattern) and ignores `.virgo/`, `problems.txt`, `AGENTS.md`, and temporary `.tmp` files.

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use thiserror::Error;

pub const GROUPING_WINDOW: Duration = Duration::from_millis(100);

#[derive(Debug, Error)]
pub enum WatchError {
    #[error("Filesystem watcher error: {0}")]
    Notify(#[from] notify::Error),
}

pub struct ProjectWatcher {
    _watcher: RecommendedWatcher,
    rx: Receiver<notify::Result<Event>>,
    root: PathBuf,
    dirty: BTreeSet<PathBuf>,
    last_event_at: Option<Instant>,
}

impl ProjectWatcher {
    pub fn start(project_dir: &Path) -> Result<Self, WatchError> {
        let (tx, rx) = mpsc::channel();
        let mut watcher = RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            Config::default(),
        )?;
        watcher.watch(project_dir, RecursiveMode::Recursive)?;
        Ok(Self {
            _watcher: watcher,
            rx,
            root: project_dir.to_path_buf(),
            dirty: BTreeSet::new(),
            last_event_at: None,
        })
    }

    fn is_relevant(&self, path: &Path) -> bool {
        let Ok(rel) = path.strip_prefix(&self.root) else {
            return false;
        };
        let mut comps = rel.components();
        let Some(first) = comps.next().and_then(|c| c.as_os_str().to_str()) else {
            return false;
        };
        if first.starts_with('.') || first == "problems.txt" || first == "AGENTS.md" || first == "exports" {
            return false;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str())
            && (name.starts_with('.') || name.ends_with(".tmp")) {
                return false;
            }
        matches!(first, "project.json" | "tracks" | "clips" | "automation")
    }

    /// Discard any queued filesystem events (used to ignore Virgo's own atomic writes).
    pub fn drain_and_clear(&mut self) {
        while self.rx.try_recv().is_ok() {}
        self.dirty.clear();
        self.last_event_at = None;
    }

    /// Drain pending watcher events; returns `Some(changed_paths)` once quiet for `GROUPING_WINDOW`.
    pub fn poll_ready(&mut self) -> Option<Vec<PathBuf>> {
        while let Ok(res) = self.rx.try_recv() {
            if let Ok(ev) = res {
                if ev.kind.is_access() {
                    continue;
                }
                for p in ev.paths {
                    if self.is_relevant(&p) {
                        self.dirty.insert(p);
                        self.last_event_at = Some(Instant::now());
                    }
                }
            }
        }
        if !self.dirty.is_empty()
            && let Some(last) = self.last_event_at
                && last.elapsed() >= GROUPING_WINDOW {
                    self.last_event_at = None;
                    let batch: Vec<PathBuf> = std::mem::take(&mut self.dirty).into_iter().collect();
                    return Some(batch);
                }
        None
    }
}
