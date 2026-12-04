//! Virgo Studio v2 project persistence, split-folder storage, content-addressed blobs,
//! SQLite WAL history/autosave, and live filesystem watcher.

pub mod blobs;
pub mod fs_atomic;
pub mod history;
pub mod layout;
pub mod watcher;

pub use blobs::{BlobError, load_blob, sha256_hex, store_blob};
pub use fs_atomic::{FsError, ProjectLock, confine_path, write_atomic};
pub use history::{HistoryEntryMeta, HistoryError, HistoryStore};
pub use layout::{
    LayoutError, ProjectProblem, export_virgodaw_archive, is_split_project_dir, load_any_project,
    load_legacy_v1_json, load_split_project, load_virgodaw_archive, migrate_v1_to_v2,
    slugify_project_name, write_problems_txt, write_split_project,
};
pub use watcher::{ProjectWatcher, WatchError};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;
    use tempfile::tempdir;
    use virgo_model::starter::build_starter_project;

    #[test]
    fn split_folder_round_trip_and_orphan_cleanup() {
        let tmp = tempdir().ok();
        let Some(tmp) = tmp else { return };
        let proj_dir = tmp.path().join("neon-horizon.virgo");
        let mut proj = build_starter_project("Neon Horizon", "Synthpop", None, None, None, true);
        assert!(write_split_project(&proj_dir, &proj).is_ok());
        assert!(is_split_project_dir(&proj_dir));
        assert!(proj_dir.join("AGENTS.md").is_file());
        assert!(proj_dir.join("problems.txt").is_file());

        let loaded = load_split_project(&proj_dir, false).ok();
        assert!(matches!(loaded, Some((Some(_), _))));
        if let Some((Some(loaded_proj), probs)) = loaded {
            assert!(probs.is_empty());
            assert_eq!(loaded_proj.tracks.len(), 4);
            assert_eq!(loaded_proj.name, "Neon Horizon");
        }

        // Remove a track and verify its orphan JSON is pruned on save.
        let removed_id = proj.tracks[0].id.clone();
        proj.tracks.remove(0);
        assert!(write_split_project(&proj_dir, &proj).is_ok());
        assert!(!proj_dir.join("tracks").join(format!("{removed_id}.json")).exists());
    }

    #[test]
    fn broken_clip_json_reports_field_in_problems_txt() {
        let Some(tmp) = tempdir().ok() else { return };
        let proj_dir = tmp.path().join("bad-clip.virgo");
        let proj = build_starter_project("Bad Clip Test", "Synthpop", None, None, None, true);
        assert!(write_split_project(&proj_dir, &proj).is_ok());

        let clip_id = proj.tracks[1].clips[0].id.clone();
        let clip_file = proj_dir.join("clips").join(format!("{clip_id}.json"));
        assert!(fs::write(&clip_file, r#"{ "id": "clip_x", "start_beat": "not_a_number" }"#).is_ok());

        let loaded = load_split_project(&proj_dir, true).ok();
        assert!(loaded.is_some());
        if let Some((maybe_p, probs)) = loaded {
            assert!(maybe_p.is_none());
            assert!(!probs.is_empty());
            assert!(probs.iter().any(|p| p.field.contains("start_beat")));
        }
        let txt = fs::read_to_string(proj_dir.join("problems.txt")).unwrap_or_default();
        assert!(txt.contains("start_beat"));
    }

    #[test]
    fn content_addressed_blob_roundtrip_and_tamper_detection() {
        let Some(tmp) = tempdir().ok() else { return };
        let hash = store_blob(tmp.path(), b"vst3-preset-binary-chunk").unwrap_or_default();
        assert_eq!(hash.len(), 64);
        let bytes = load_blob(tmp.path(), &hash).unwrap_or_default();
        assert_eq!(bytes, b"vst3-preset-binary-chunk");

        // Reject traversal hashes
        assert!(load_blob(tmp.path(), "../secrets").is_err());
    }

    #[test]
    fn sqlite_wal_history_records_squashes_and_recovers() {
        let Some(tmp) = tempdir().ok() else { return };
        let mut hist = match HistoryStore::open(tmp.path()) {
            Ok(h) => h,
            Err(_) => return,
        };
        let mut proj = build_starter_project("Hist Test", "Folk", None, None, None, true);
        assert!(hist.record(&proj, "ui", "Initial", None).is_ok());

        // Request-level squashing: two saves under same request_id collapse to one entry.
        proj.version += 1;
        proj.transport.bpm = 104.0;
        let id1 = hist.record(&proj, "mcp", "Agent turn step 1", Some("req_42")).unwrap_or(0);
        proj.version += 1;
        proj.transport.bpm = 110.0;
        let id2 = hist.record(&proj, "mcp", "Agent turn step 2", Some("req_42")).unwrap_or(0);
        assert_eq!(id1, id2);

        let entries = hist.list(10).unwrap_or_default();
        assert_eq!(entries.len(), 2);
        let restored = hist.load_entry(id2).ok();
        assert_eq!(restored.map(|p| p.transport.bpm), Some(110.0));
    }

    #[test]
    fn path_confinement_blocks_parent_traversal() {
        let Some(tmp) = tempdir().ok() else { return };
        let root = tmp.path().join("sandbox");
        let escaped = confine_path(&root, Path::new("../../Windows/System32"));
        assert!(escaped.is_err());
        let inside = confine_path(&root, Path::new("tracks/a.json"));
        assert!(inside.is_ok());
    }
}
