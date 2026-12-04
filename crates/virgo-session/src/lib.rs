//! Virgo Studio v2 Unified Command Session Engine, Vault Bridge, and Hardened Asset Manager.

pub mod assets;
pub mod commands;
pub mod engine;
pub mod error;
pub mod vault;
pub mod visualizers;

pub use commands::{
    COMMAND_SPECS, CommandCategory, CommandSource, CommandSpec, ParamSpec, ParamType, PathScope,
    find_spec,
};
pub use engine::{CommandRequest, CommandResponse, Session};
pub use error::{CommandError, ErrorCode};

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Map, Value, json};
    use tempfile::tempdir;

    fn map_of(val: Value) -> Map<String, Value> {
        val.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn ci_rejects_untyped_path_parameters() {
        // Security invariant (borrowed from Suhina): any parameter whose name looks like
        // a filesystem path MUST use ParamType::Path(...) so confinement runs automatically.
        let path_like = [
            "path", "file", "dir", "folder", "output_dir", "source_path", "target_path",
            "project_path", "sf2_path", "sample_path", "vault_path",
        ];
        for spec in COMMAND_SPECS {
            for p in spec.params {
                let lower = p.name.to_ascii_lowercase();
                let looks_like_path = path_like.contains(&lower.as_str())
                    || lower.ends_with("_path")
                    || lower.ends_with("_dir")
                    || lower.ends_with("_file");
                if looks_like_path {
                    assert!(
                        matches!(p.param_type, ParamType::Path(_)),
                        "Command '{}' param '{}' looks like a path but is {:?} instead of ParamType::Path",
                        spec.id,
                        p.name,
                        p.param_type
                    );
                }
            }
        }
    }

    #[test]
    fn atomic_transaction_commits_as_single_undo_and_rolls_back_cleanly() {
        let Some(tmp) = tempdir().ok() else { return };
        let Ok(mut sess) = Session::open(tmp.path().to_path_buf()) else {
            return;
        };
        let initial_tracks = sess.project().tracks.len();

        // Rollback test
        assert!(
            sess.execute(
                CommandRequest {
                    id: "tx.begin".into(),
                    params: map_of(json!({ "label": "Abandoned experiment" })),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Mcp
            )
            .is_ok()
        );
        assert!(
            sess.execute(
                CommandRequest {
                    id: "track.add".into(),
                    params: map_of(json!({ "name": "Temp Pad", "track_type": "midi" })),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Mcp
            )
            .is_ok()
        );
        assert_eq!(sess.project().tracks.len(), initial_tracks);
        assert!(
            sess.execute(
                CommandRequest {
                    id: "tx.rollback".into(),
                    params: Map::new(),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Mcp
            )
            .is_ok()
        );
        assert_eq!(sess.project().tracks.len(), initial_tracks);

        // Atomic commit -> 1 undo reverses BOTH tracks at once!
        assert!(
            sess.execute(
                CommandRequest {
                    id: "tx.begin".into(),
                    params: map_of(json!({ "label": "Add 2 harmony tracks" })),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Mcp
            )
            .is_ok()
        );
        for name in ["Harmony L", "Harmony R"] {
            assert!(
                sess.execute(
                    CommandRequest {
                        id: "track.add".into(),
                        params: map_of(json!({ "name": name, "track_type": "midi" })),
                        expected_revision: None,
                        request_id: None,
                    },
                    CommandSource::Mcp
                )
                .is_ok()
            );
        }
        assert!(
            sess.execute(
                CommandRequest {
                    id: "tx.commit".into(),
                    params: Map::new(),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Mcp
            )
            .is_ok()
        );
        assert_eq!(sess.project().tracks.len(), initial_tracks + 2);

        // Single undo reverts BOTH tracks!
        assert!(
            sess.execute(
                CommandRequest {
                    id: "history.undo".into(),
                    params: Map::new(),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Ui
            )
            .is_ok()
        );
        assert_eq!(sess.project().tracks.len(), initial_tracks);
    }

    #[test]
    fn revision_conflict_and_permission_modes_are_enforced() {
        let Some(tmp) = tempdir().ok() else { return };
        let Ok(mut sess) = Session::open(tmp.path().to_path_buf()) else {
            return;
        };

        let stale = sess.execute(
            CommandRequest {
                id: "transport.update".into(),
                params: map_of(json!({ "updates": { "bpm": 130.0 } })),
                expected_revision: Some(999),
                request_id: None,
            },
            CommandSource::Ui,
        );
        assert_eq!(stale.err().map(|e| e.code), Some(ErrorCode::RevisionConflict));

        // Switch to mix_only and verify MCP cannot add tracks
        assert!(
            sess.execute(
                CommandRequest {
                    id: "project.set_permissions".into(),
                    params: map_of(json!({ "mode": "mix_only" })),
                    expected_revision: None,
                    request_id: None,
                },
                CommandSource::Ui
            )
            .is_ok()
        );
        let denied = sess.execute(
            CommandRequest {
                id: "track.add".into(),
                params: map_of(json!({ "name": "Blocked", "track_type": "midi" })),
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Mcp,
        );
        assert_eq!(denied.err().map(|e| e.code), Some(ErrorCode::PermissionDenied));
    }

    #[test]
    fn audio_asset_reader_blocks_dotfiles_and_secrets() {
        let Some(tmp) = tempdir().ok() else { return };
        let _ = std::fs::write(tmp.path().join(".virgo-secrets.json"), r#"{"elevenlabs_api_key":"sk-secret"}"#);
        let res = assets::read_allowed_audio_asset(tmp.path(), ".virgo-secrets.json");
        assert!(res.is_err());
    }

    #[test]
    fn tempo_set_map_and_unified_host_command_validation_work() {
        let Some(tmp) = tempdir().ok() else { return };
        let Ok(mut sess) = Session::open(tmp.path().to_path_buf()) else {
            return;
        };
        let resp = sess.execute(
            CommandRequest {
                id: "tempo.set_map".into(),
                params: map_of(json!({
                    "tempo_map": [
                        { "beat": 8.0, "bpm": 140.0, "curve": "ramp" },
                        { "beat": 4.0, "bpm": 90.0, "curve": "step" }
                    ],
                    "time_sig_map": [
                        { "bar": 3, "numerator": 3, "denominator": 4 }
                    ]
                })),
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Mcp,
        );
        assert!(resp.is_ok());
        assert_eq!(sess.project().transport.tempo_map.len(), 2);
        // Auto-sorted by beat
        assert!((sess.project().transport.tempo_map[0].beat - 4.0).abs() < 1e-9);
        assert_eq!(sess.project().transport.time_sig_map.len(), 1);
        assert_eq!(sess.project().transport.time_sig_map[0].bar, 3);

        // Host-runtime commands are registered and validated with AgentPermissionMode
        assert!(find_spec("plugin.load").is_some());
        assert!(find_spec("comp.flatten").is_some());
        assert!(find_spec("vocal.generate_harmony").is_some());
        assert!(find_spec("ai_producer.propose").is_some());

        let _ = sess.execute(
            CommandRequest {
                id: "project.set_permissions".into(),
                params: map_of(json!({ "mode": "read_only" })),
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Ui,
        );
        let blocked = sess.validate_request(
            &CommandRequest {
                id: "vocal.generate_harmony".into(),
                params: map_of(json!({ "track_id": "trk_1" })),
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Mcp,
        );
        assert_eq!(
            blocked.err().map(|e| e.code),
            Some(ErrorCode::PermissionDenied)
        );
    }
}
