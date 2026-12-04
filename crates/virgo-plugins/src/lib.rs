//! DAW-side out-of-process 64-bit CLAP & VST3 plugin supervisor, parallel quarantine scanner,
//! 32-block hang watchdog, and `< 1.5 s` crash auto-recovery reloading content-addressed `.bin` blobs.
//!
//! This crate enforces `#![forbid(unsafe_code)]` via workspace lints — zero `unsafe` inside the DAW process.

pub mod bridge;
pub mod error;
pub mod scanner;
pub mod supervisor;

pub use bridge::{
    ManagedPluginProcessor, hydrate_project_plugin_slots, project_has_active_plugins,
};
pub use error::PluginError;
pub use scanner::{
    DEFAULT_SCAN_TIMEOUT_SECS, MAX_PARALLEL_SCAN_WORKERS, PluginQuarantine, PluginRegistry,
    QUARANTINE_FILENAME, QUARANTINE_HOURS, QuarantineEntry, REGISTRY_FILENAME, ScanReport,
    builtin_synthetic_plugins, default_plugin_search_dirs, discover_plugin_candidates,
    parse_vst3_moduleinfo_fast, scan_dirs_parallel, scan_plugins_parallel,
};
pub use supervisor::{
    IsolationMode, PluginBlobStore, PluginHostManager, PluginSlotRuntimeInfo,
    PluginSupervisorStats, ProcessSlotOutcome, WATCHDOG_MAX_HANG_BLOCKS,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;
    use virgo_ipc::PluginFormat;
    use virgo_project::blobs::blob_path;

    #[test]
    fn out_of_process_synthetic_gain_dsp_latency_and_params()
    -> Result<(), Box<dyn std::error::Error>> {
        let ws = tempdir()?;
        let project_dir = ws.path().join("project.virgo");
        fs::create_dir_all(&project_dir)?;

        let mut mgr = PluginHostManager::new(ws.path(), None);
        let info = mgr.load_slot(
            "slot_gain_1",
            PluginFormat::Synthetic,
            "builtin://virgo.synthetic.gain",
            "virgo.synthetic.gain",
            48_000.0,
            &project_dir,
            None,
        )?;
        assert_eq!(info.latency_samples, 64);
        assert_eq!(info.cached_params.len(), 3);
        assert_eq!(info.cached_params[0].name, "Gain");

        // Set gain to 1.60 and verify parameter readback across IPC.
        mgr.set_param("slot_gain_1", 0, 1.60)?;
        let params = mgr.get_params("slot_gain_1")?;
        assert!((params[0].value - 1.60).abs() < 1e-6);

        let in_l = [0.25_f32; 64];
        let in_r = [-0.50_f32; 64];
        let mut out_l = [0.0_f32; 64];
        let mut out_r = [0.0_f32; 64];
        let outcome = mgr.process_slot(
            "slot_gain_1",
            &in_l,
            &in_r,
            None,
            &mut out_l,
            &mut out_r,
            124.0,
            0,
            &[],
            &project_dir,
        )?;
        assert_eq!(outcome.latency_samples, 64);
        assert!(!outcome.bypassed);
        assert!(!outcome.recovered);

        for i in 0..64 {
            assert!((out_l[i] - 0.40).abs() < 1e-5);
            assert!((out_r[i] - (-0.80)).abs() < 1e-5);
        }

        mgr.shutdown_all();
        Ok(())
    }

    #[test]
    fn real_worker_crash_triggers_sub_1500ms_blobstore_recovery()
    -> Result<(), Box<dyn std::error::Error>> {
        let ws = tempdir()?;
        let project_dir = ws.path().join("crash-recovery.virgo");
        fs::create_dir_all(&project_dir)?;
        let blob_store = PluginBlobStore::new(&project_dir);

        let mut mgr = PluginHostManager::new(ws.path(), None);
        mgr.set_isolation_mode(IsolationMode::PerInstance);

        let info = mgr.load_slot(
            "slot_crash_1",
            PluginFormat::Synthetic,
            "builtin://virgo.synthetic.crash_test",
            "virgo.synthetic.crash_test",
            48_000.0,
            &blob_store,
            None,
        )?;
        assert_eq!(info.latency_samples, 64);

        let pid_before = mgr
            .worker_pid_for_slot("slot_crash_1")
            .ok_or("missing worker pid before crash")?;

        // Configure distinctive non-default Gain (1.37x) and persist exact opaque bytes to BlobStore.
        let target_gain = 1.37_f64;
        mgr.set_param("slot_crash_1", 0, target_gain)?;
        let sha256 = mgr.save_slot_state_blob("slot_crash_1", &blob_store)?;
        assert_eq!(sha256.len(), 64);
        assert!(blob_path(&project_dir, &sha256)?.is_file());

        // Verify audio BEFORE crash.
        let in_l = [0.5_f32; 64];
        let in_r = [0.25_f32; 64];
        let mut out_l = [0.0_f32; 64];
        let mut out_r = [0.0_f32; 64];
        let pre = mgr.process_slot(
            "slot_crash_1",
            &in_l,
            &in_r,
            None,
            &mut out_l,
            &mut out_r,
            120.0,
            0,
            &[],
            &blob_store,
        )?;
        assert!(!pre.recovered);
        assert!((out_l[0] - (0.5 * target_gain as f32)).abs() < 1e-4);
        assert!((out_r[0] - (0.25 * target_gain as f32)).abs() < 1e-4);

        // DELIBERATE WORKER PROCESS CRASH (`std::process::exit(99)` inside `virgo-plugin-host.exe`)!
        mgr.trigger_test_crash("slot_crash_1")?;

        // Next block detects dead worker, outputs clean bypass, respawns `virgo-plugin-host.exe`,
        // and reloads the exact SHA-256 `.bin` preset blob in < 1,500 ms.
        let mut bypass_l = [0.0_f32; 64];
        let mut bypass_r = [0.0_f32; 64];
        let rec_outcome = mgr.process_slot(
            "slot_crash_1",
            &in_l,
            &in_r,
            None,
            &mut bypass_l,
            &mut bypass_r,
            120.0,
            64,
            &[],
            &blob_store,
        )?;
        assert!(rec_outcome.recovered);
        assert!(rec_outcome.bypassed);
        let recovery_ms = rec_outcome
            .recovery_ms
            .ok_or("missing recovery_ms metric")?;
        eprintln!(
            "[Phase 4 E2E] Measured out-of-process crash recovery time: {recovery_ms} ms (budget < 1500 ms)"
        );
        assert!(
            recovery_ms < 1_500,
            "Crash recovery took {recovery_ms} ms, exceeding 1500 ms SLA"
        );
        // Clean bypass during the interrupted block (no silence glitch / NaN).
        assert!((bypass_l[0] - 0.5).abs() < 1e-6);
        assert!((bypass_r[0] - 0.25).abs() < 1e-6);

        // Verify a genuinely new OS worker process was spawned.
        let pid_after = mgr
            .worker_pid_for_slot("slot_crash_1")
            .ok_or("missing worker pid after recovery")?;
        assert_ne!(pid_before, pid_after);

        // Next block runs on the fresh worker with the EXACT restored gain from `assets/blobs/<sha256>.bin`!
        let mut post_l = [0.0_f32; 64];
        let mut post_r = [0.0_f32; 64];
        let post = mgr.process_slot(
            "slot_crash_1",
            &in_l,
            &in_r,
            None,
            &mut post_l,
            &mut post_r,
            120.0,
            128,
            &[],
            &blob_store,
        )?;
        assert!(!post.bypassed);
        assert!(!post.recovered);
        assert_eq!(post.latency_samples, 64);

        for i in 0..64 {
            assert!(
                (post_l[i] - (0.5 * target_gain as f32)).abs() < 1e-4,
                "post_l[{i}]={} expected {}",
                post_l[i],
                0.5 * target_gain as f32
            );
            assert!(
                (post_r[i] - (0.25 * target_gain as f32)).abs() < 1e-4,
                "post_r[{i}]={} expected {}",
                post_r[i],
                0.25 * target_gain as f32
            );
        }

        let stats = mgr.stats();
        assert_eq!(stats.total_crashes, 1);
        assert_eq!(stats.last_recovery_ms, Some(recovery_ms));
        let slot_rt = mgr
            .slot_info("slot_crash_1")
            .ok_or("missing runtime slot info")?;
        assert_eq!(slot_rt.crash_count, 1);
        assert_eq!(slot_rt.state_blob_sha256.as_deref(), Some(sha256.as_str()));

        mgr.shutdown_all();
        Ok(())
    }

    #[test]
    fn parallel_scanner_vst3_moduleinfo_fast_path_and_24h_quarantine()
    -> Result<(), Box<dyn std::error::Error>> {
        let ws = tempdir()?;
        let scan_root = ws.path().join("plugins");
        let cache_dir = ws.path().join("cache");
        fs::create_dir_all(&scan_root)?;

        // 1. Valid VST3 bundle with `moduleinfo.json` (zero DLL loading fast-path).
        let good_vst3 = scan_root.join("NeonLead.vst3");
        let res_dir = good_vst3.join("Contents").join("Resources");
        fs::create_dir_all(&res_dir)?;
        fs::write(
            res_dir.join("moduleinfo.json"),
            r#"{
                "Name": "NeonLead",
                "Version": "2.1.0",
                "Factory Info": { "Vendor": "Aether DSP" },
                "Classes": [
                    {
                        "CID": "11223344556677889900AABBCCDDEEFF",
                        "Category": "Audio Module Class",
                        "Name": "Neon Lead Synth",
                        "Version": "2.1.0",
                        "Sub Categories": ["Instrument", "Synth"]
                    }
                ]
            }"#,
        )?;

        // 2. Corrupt/invalid `.clap` file that will fail out-of-process scan and get quarantined for 24h.
        let bad_clap = scan_root.join("BrokenPlugin.clap");
        fs::write(&bad_clap, b"not-a-valid-pe-dll")?;

        let mgr = PluginHostManager::new(ws.path(), None);
        let host_exe = mgr.locate_host_exe()?;

        // First scan: NeonLead hits fast-path, BrokenPlugin fails subprocess scan and enters 24h quarantine.
        let report1 =
            scan_dirs_parallel(&host_exe, std::slice::from_ref(&scan_root), &cache_dir, 15)?;
        assert_eq!(report1.fast_path_hits, 1);
        assert_eq!(report1.plugins.len(), 1);
        assert_eq!(report1.plugins[0].name, "Neon Lead Synth");
        assert_eq!(report1.plugins[0].vendor, "Aether DSP");
        assert!(report1.plugins[0].is_instrument);
        assert_eq!(report1.quarantined.len(), 1);
        assert_eq!(report1.skipped_quarantined, 0);

        // Verify quarantine JSON persisted to disk with 24h expiry.
        let persisted_q = PluginQuarantine::load(&cache_dir.join(QUARANTINE_FILENAME));
        assert!(persisted_q.is_quarantined(&bad_clap));
        let entry = &persisted_q.entries()[0];
        let hours = (entry.expires_at - entry.quarantined_at).num_hours();
        assert_eq!(hours, QUARANTINE_HOURS);

        // Verify registry JSON persisted to disk.
        let persisted_reg = PluginRegistry::load(&cache_dir.join(REGISTRY_FILENAME));
        assert_eq!(persisted_reg.len(), 1);

        // Second scan: BrokenPlugin is skipped immediately via persisted 24h quarantine!
        let report2 = scan_dirs_parallel(&host_exe, &[scan_root], &cache_dir, 15)?;
        assert_eq!(report2.skipped_quarantined, 1);
        assert_eq!(report2.quarantined.len(), 0);
        assert_eq!(report2.plugins.len(), 1);

        Ok(())
    }

    #[test]
    fn isolation_modes_sidechain_midi_and_model_slot_bridge()
    -> Result<(), Box<dyn std::error::Error>> {
        let ws = tempdir()?;
        let project_dir = ws.path().join("iso.virgo");
        fs::create_dir_all(&project_dir)?;

        let mut mgr = PluginHostManager::new(ws.path(), None);
        mgr.set_isolation_mode(IsolationMode::ByBinary);

        let mut model_a = virgo_model::PluginSlot {
            id: "plg_a".to_string(),
            format: "synthetic".to_string(),
            plugin_id: "virgo.synthetic.gain".to_string(),
            name: "Gain A".to_string(),
            vendor: "Virgo Studio".to_string(),
            ..Default::default()
        };
        let _ = mgr.load_from_model_slot(
            &model_a,
            "builtin://virgo.synthetic.gain",
            48_000.0,
            &project_dir,
        )?;
        let _ = mgr.load_slot(
            "plg_b",
            PluginFormat::Synthetic,
            "builtin://virgo.synthetic.gain",
            "virgo.synthetic.gain",
            48_000.0,
            &project_dir,
            None,
        )?;
        // Under ByBinary, two instances of the same binary share one worker PID.
        assert_eq!(
            mgr.worker_pid_for_slot("plg_a"),
            mgr.worker_pid_for_slot("plg_b")
        );

        // Sidechain ducking over SHM: duck=0.5 with sidechain=1.0 halves the output.
        mgr.set_param("plg_a", 0, 1.0)?;
        mgr.set_param("plg_a", 2, 0.5)?;
        let sha = mgr.sync_to_model_slot("plg_a", &mut model_a, &project_dir)?;
        assert_eq!(model_a.state_blob_sha256.as_deref(), Some(sha.as_str()));

        let in_l = [0.8_f32; 32];
        let in_r = [0.8_f32; 32];
        let sc = [1.0_f32; 32];
        let mut out_l = [0.0_f32; 32];
        let mut out_r = [0.0_f32; 32];
        let _ = mgr.process_slot(
            "plg_a",
            &in_l,
            &in_r,
            Some((&sc, &sc)),
            &mut out_l,
            &mut out_r,
            128.0,
            0,
            &[],
            &project_dir,
        )?;
        assert!((out_l[0] - 0.4).abs() < 1e-5);
        assert!((out_r[0] - 0.4).abs() < 1e-5);

        // Under PerInstance, a MIDI synth spawns its own distinct worker PID.
        mgr.set_isolation_mode(IsolationMode::PerInstance);
        let _ = mgr.load_slot(
            "plg_synth",
            PluginFormat::Synthetic,
            "builtin://virgo.synthetic.sine_synth",
            "virgo.synthetic.sine_synth",
            48_000.0,
            &project_dir,
            None,
        )?;
        assert_ne!(
            mgr.worker_pid_for_slot("plg_a"),
            mgr.worker_pid_for_slot("plg_synth")
        );

        let zeros = [0.0_f32; 64];
        let mut synth_l = [0.0_f32; 64];
        let mut synth_r = [0.0_f32; 64];
        let midi = [virgo_ipc::PluginMidiEvent {
            sample_offset: 0,
            status: 0x90,
            data1: 69,
            data2: 120,
        }];
        let _ = mgr.process_slot(
            "plg_synth",
            &zeros,
            &zeros,
            None,
            &mut synth_l,
            &mut synth_r,
            128.0,
            0,
            &midi,
            &project_dir,
        )?;
        let peak = synth_l.iter().fold(0.0_f32, |acc, &x| acc.max(x.abs()));
        assert!(peak > 0.05);

        mgr.unload_slot("plg_synth")?;
        mgr.unload_slot("plg_a")?;
        mgr.unload_slot("plg_b")?;
        assert_eq!(mgr.stats().active_workers, 0);
        Ok(())
    }

    #[test]
    fn graph_renderer_routes_audio_through_out_of_process_plugin_host()
    -> Result<(), Box<dyn std::error::Error>> {
        use std::sync::{Arc, Mutex};
        use virgo_media::{OfflineRenderOptions, PluginSlotProcessor, render_project_offline_with_plugins};
        use virgo_model::{Clip, MidiNote, PluginSlot, ProjectState, Track};

        let ws = tempdir()?;
        let project_dir = ws.path().join("plg-render.virgo");
        fs::create_dir_all(&project_dir)?;

        let mut pinned = serde_json::Map::new();
        pinned.insert("0".into(), serde_json::Value::from(0.35));

        let mut proj = ProjectState::default();
        proj.transport.bpm = 120.0;
        let mut trk = Track {
            volume: 0.8,
            ..Track::default()
        };
        trk.instrument.engine = "synth".into();
        trk.plugin_slots.push(PluginSlot {
            id: "slot_e2e_gain".into(),
            format: "synthetic".into(),
            plugin_id: "virgo.synthetic.gain".into(),
            name: "Synthetic Gain".into(),
            vendor: "Virgo".into(),
            enabled: true,
            bypass: false,
            state_blob_sha256: None,
            pinned_params: pinned,
        });
        let mut clip = Clip {
            clip_type: "midi".into(),
            start_beat: 0.0,
            duration_beats: 1.0,
            ..Clip::default()
        };
        clip.notes.push(MidiNote {
            id: "n1".into(),
            pitch: 62,
            start_beat: 0.0,
            duration_beat: 0.75,
            velocity: 100,
            lyric: None,
        });
        trk.clips.push(clip);
        proj.tracks.push(trk);

        let mut mgr = PluginHostManager::new(ws.path(), None);
        let hydrated = hydrate_project_plugin_slots(&mut mgr, ws.path(), &proj, &project_dir, 44_100.0);
        assert_eq!(hydrated, 1);

        let mgr_arc = Arc::new(Mutex::new(mgr));
        let host: Arc<dyn PluginSlotProcessor> =
            Arc::new(ManagedPluginProcessor::new(Arc::clone(&mgr_arc), project_dir.clone()));

        let opts = OfflineRenderOptions {
            start_beat: 0.0,
            end_beat: Some(0.5),
            tail_seconds: 0.05,
            target_lufs: None,
            sample_rate: 44_100,
            collect_stems: false,
        };
        let dry = render_project_offline_with_plugins(&proj, &project_dir, ws.path(), &opts, None, None);
        let wet = render_project_offline_with_plugins(&proj, &project_dir, ws.path(), &opts, None, Some(host));
        if let Ok(mut g) = mgr_arc.lock() {
            g.shutdown_all();
        }
        let dry_rms = (dry.master_left.iter().map(|s| s * s).sum::<f32>()
            / dry.master_left.len().max(1) as f32)
            .sqrt();
        let wet_rms = (wet.master_left.iter().map(|s| s * s).sum::<f32>()
            / wet.master_left.len().max(1) as f32)
            .sqrt();
        assert!(dry_rms > 0.01);
        assert!(
            (wet_rms / dry_rms - 0.35).abs() < 0.04,
            "expected ~0.35x out-of-process plugin ratio, got dry={dry_rms:.4} wet={wet_rms:.4}"
        );
        Ok(())
    }
}
