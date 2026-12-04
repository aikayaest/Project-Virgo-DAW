//! `virgo-cli` — Headless CLI & Named-Pipe MCP Server for Virgo Studio v2 (100% Pure Rust).
//!
//! Subcommands:
//! - `inspect <path>` — Read-only project inspection (never takes a write lock)
//! - `commands [--markdown]` — Print unified typed command reference
//! - `migrate <source> <dest>` — Convert legacy v1 `project.json` / `.virgodaw` -> v2 `MySong.virgo/`
//! - `render <path> --out <dir>` — Pure-Rust offline render & WAV/FLAC/320k MP3 + stem export
//! - `analyze <path>` — Pure-Rust headless BS.1770 LUFS / True Peak / 6-band Mix Analysis
//! - `devices` — List native Windows WASAPI audio endpoints and WinMM MIDI inputs
//! - `voicebanks` — List installed DiffSinger voicebanks & active ONNX Runtime provider
//! - `mcp [--attach]` — Run the compact 8-tool JSON-RPC 2.0 MCP stdio server

use clap::{Parser, Subcommand};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use virgo_engine::{MidiInputManager, list_audio_devices};
use virgo_interop::import_external_project;
use virgo_ipc::PluginFormat;
use virgo_mcp::run_stdio_server;
use virgo_media::{
    AudioExportOptions, OfflineRenderOptions, PluginSlotProcessor,
    export_project_audio_with_plugins, render_project_offline_with_plugins,
};
use virgo_model::ProjectState;
use virgo_plugins::{
    ManagedPluginProcessor, PluginHostManager, hydrate_project_plugin_slots,
    project_has_active_plugins,
};
use virgo_project::{
    is_split_project_dir, load_any_project, load_split_project, migrate_v1_to_v2,
    write_split_project,
};
use virgo_session::COMMAND_SPECS;
use virgo_vocals::DiffSingerEngine;

struct CliPluginSession {
    manager: Option<Arc<Mutex<PluginHostManager>>>,
    processor: Option<Arc<dyn PluginSlotProcessor>>,
}

impl CliPluginSession {
    fn open(workspace: &Path, proj: &ProjectState, proj_dir: &Path, sample_rate: f64) -> Self {
        if !project_has_active_plugins(proj) {
            return Self {
                manager: None,
                processor: None,
            };
        }
        let mut mgr = PluginHostManager::new(workspace, None);
        let _ = hydrate_project_plugin_slots(&mut mgr, workspace, proj, proj_dir, sample_rate);
        let arc = Arc::new(Mutex::new(mgr));
        let proc: Arc<dyn PluginSlotProcessor> =
            Arc::new(ManagedPluginProcessor::new(Arc::clone(&arc), proj_dir.to_path_buf()));
        Self {
            manager: Some(arc),
            processor: Some(proc),
        }
    }

    fn shutdown(self) {
        if let Some(arc) = self.manager
            && let Ok(mut mgr) = arc.lock()
        {
            mgr.shutdown_all();
        }
    }
}

#[derive(Parser)]
#[command(
    name = "virgo-cli",
    version,
    about = "Virgo Studio v2 headless pure-Rust DAW CLI & named-pipe MCP server"
)]
struct Cli {
    /// Virgo Studio workspace root (defaults to current working directory).
    #[arg(long)]
    workspace: Option<PathBuf>,

    #[command(subcommand)]
    command: CliAction,
}

#[derive(Subcommand)]
enum CliAction {
    /// Read-only inspection of a project folder or file (never takes a write lock).
    Inspect {
        path: PathBuf,
        #[arg(long)]
        full: bool,
    },
    /// Print all typed Virgo Studio commands (JSON or Markdown table).
    #[command(name = "commands")]
    ListCommands {
        #[arg(long)]
        markdown: bool,
    },
    /// Migrate a legacy v1 project.json or .virgodaw into a v2 split-folder MySong.virgo/.
    Migrate { source: PathBuf, dest: PathBuf },
    /// Import an external DAW project (.dawproject, .mid, .als, .flp) into a v2 MySong.virgo/ folder.
    Import { source: PathBuf, dest: PathBuf },
    /// Headless pure-Rust audio render & export (WAV / FLAC / 320 kbps MP3 + optional stems).
    Render {
        path: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long, default_value = "wav")]
        format: String,
        #[arg(long, allow_hyphen_values = true)]
        lufs: Option<f64>,
        #[arg(long, default_value = "none")]
        stems: String,
        #[arg(long)]
        name: Option<String>,
    },
    /// Headless pure-Rust BS.1770 LUFS / True Peak / 6-band Mix Analysis.
    Analyze { path: PathBuf },
    /// Enumerate native Windows WASAPI audio endpoints and WinMM MIDI input ports.
    Devices,
    /// List installed DiffSinger voicebanks and active ONNX Runtime GPU/CPU provider.
    Voicebanks,
    /// Manage and test isolated 64-bit CLAP/VST3 plugins out-of-process.
    Plugin {
        #[command(subcommand)]
        action: PluginCliAction,
    },
    /// Run the Model Context Protocol (MCP) stdio server.
    Mcp {
        #[arg(long)]
        attach: bool,
        #[arg(long, default_value = "mcp-agent")]
        client_name: String,
    },
}

#[derive(Subcommand)]
enum PluginCliAction {
    /// Scan 64-bit CLAP and VST3 system folders out-of-process with 24h quarantine.
    Scan {
        #[arg(long)]
        dir: Vec<PathBuf>,
    },
    /// List cached CLAP, VST3, and built-in synthetic plugins.
    List,
    /// Run an out-of-process crash-isolation & <1.5 s state recovery self-test.
    TestCrash,
}

fn load_project_and_dir(path: &Path) -> Result<(ProjectState, PathBuf), String> {
    if is_split_project_dir(path) {
        let (proj_opt, problems) = load_split_project(path, false).map_err(|e| e.to_string())?;
        let proj = proj_opt.ok_or_else(|| {
            format!(
                "Project failed validation with {} problem(s)",
                problems.len()
            )
        })?;
        Ok((proj, path.to_path_buf()))
    } else {
        let proj = load_any_project(path).map_err(|e| e.to_string())?;
        let dir = if path.is_dir() {
            path.to_path_buf()
        } else {
            path.parent().unwrap_or_else(|| Path::new(".")).to_path_buf()
        };
        Ok((proj, dir))
    }
}

fn is_virgo_workspace(dir: &Path) -> bool {
    dir.join("assets").join("soundfonts").is_dir()
        || dir.join("assets").join("samples").is_dir()
        || (dir.join("assets").is_dir() && dir.join("projects").is_dir())
}

fn resolve_cli_workspace(explicit: Option<PathBuf>) -> PathBuf {
    if let Some(p) = explicit {
        return p;
    }
    if let Ok(env_root) = std::env::var("VIRGO_WORKSPACE_ROOT") {
        let p = PathBuf::from(env_root);
        if p.is_dir() {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(app_dir) = exe.parent()
    {
        if let Some(parent) = app_dir.parent()
            && is_virgo_workspace(parent)
        {
            return parent.to_path_buf();
        }
        if is_virgo_workspace(app_dir) {
            return app_dir.to_path_buf();
        }
    }
    if let Ok(cwd) = std::env::current_dir()
        && is_virgo_workspace(&cwd)
    {
        return cwd;
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let workspace = resolve_cli_workspace(cli.workspace);

    match cli.command {
        CliAction::Inspect { path, full } => {
            if is_split_project_dir(&path) {
                match load_split_project(&path, false) {
                    Ok((Some(proj), problems)) => {
                        let pval = if full {
                            serde_json::to_value(&proj)
                        } else {
                            proj.to_compact_value()
                        };
                        match pval {
                            Ok(v) => {
                                let out = json!({
                                    "ok": true,
                                    "format": "virgo-v2-split",
                                    "problems": problems,
                                    "project": v
                                });
                                println!(
                                    "{}",
                                    serde_json::to_string_pretty(&out)
                                        .unwrap_or_else(|_| "{}".into())
                                );
                                ExitCode::SUCCESS
                            }
                            Err(e) => {
                                eprintln!("Serialization error: {e}");
                                ExitCode::FAILURE
                            }
                        }
                    }
                    Ok((None, problems)) => {
                        let out = json!({
                            "ok": false,
                            "format": "virgo-v2-split",
                            "problems": problems
                        });
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into())
                        );
                        ExitCode::FAILURE
                    }
                    Err(e) => {
                        eprintln!("Inspect failed: {e}");
                        ExitCode::FAILURE
                    }
                }
            } else {
                match load_any_project(&path) {
                    Ok(proj) => {
                        let pval = if full {
                            serde_json::to_value(&proj)
                        } else {
                            proj.to_compact_value()
                        };
                        match pval {
                            Ok(v) => {
                                let out = json!({
                                    "ok": true,
                                    "format": "legacy-or-archive",
                                    "problems": [],
                                    "project": v
                                });
                                println!(
                                    "{}",
                                    serde_json::to_string_pretty(&out)
                                        .unwrap_or_else(|_| "{}".into())
                                );
                                ExitCode::SUCCESS
                            }
                            Err(e) => {
                                eprintln!("Serialization error: {e}");
                                ExitCode::FAILURE
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!("Inspect failed: {e}");
                        ExitCode::FAILURE
                    }
                }
            }
        }
        CliAction::ListCommands { markdown } => {
            if markdown {
                println!("# Virgo Studio v2 Typed Command Reference\n");
                println!("| Command | Category | Mutates | Agent | Description |");
                println!("| --- | --- | --- | --- | --- |");
                for s in COMMAND_SPECS {
                    println!(
                        "| `{}` | `{:?}` | {} | {} | {} |",
                        s.id,
                        s.category,
                        if s.mutates { "Yes" } else { "No" },
                        if s.agent_allowed { "Yes" } else { "UI only" },
                        s.description
                    );
                }
            } else {
                println!(
                    "{}",
                    serde_json::to_string_pretty(COMMAND_SPECS).unwrap_or_else(|_| "[]".into())
                );
            }
            ExitCode::SUCCESS
        }
        CliAction::Migrate { source, dest } => match migrate_v1_to_v2(&source, &dest) {
            Ok(proj) => {
                println!(
                    "Migrated '{}' ({} tracks) -> {}",
                    proj.name,
                    proj.tracks.len(),
                    dest.display()
                );
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("Migration failed: {e}");
                ExitCode::FAILURE
            }
        },
        CliAction::Import { source, dest } => {
            let dest_audio = dest.join("assets").join("audio");
            match import_external_project(&source, Some(&dest_audio)) {
                Ok(report) => match write_split_project(&dest, &report.project) {
                    Ok(()) => {
                        let out = json!({
                            "ok": true,
                            "source_format": report.source_format,
                            "dest": dest.to_string_lossy(),
                            "project_name": report.project.name,
                            "imported_tracks": report.imported_tracks,
                            "imported_clips": report.imported_clips,
                            "imported_notes": report.imported_notes,
                            "warnings": report.warnings
                        });
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into())
                        );
                        ExitCode::SUCCESS
                    }
                    Err(e) => {
                        eprintln!("Write imported project failed: {e}");
                        ExitCode::FAILURE
                    }
                },
                Err(e) => {
                    eprintln!("Import failed: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        CliAction::Render {
            path,
            out,
            format,
            lufs,
            stems,
            name,
        } => match load_project_and_dir(&path) {
            Ok((proj, proj_dir)) => {
                let exp_opts = AudioExportOptions {
                    format: &format,
                    target_lufs: lufs,
                    export_stems: &stems,
                    start_beat: 0.0,
                    end_beat: None,
                    export_name: name.as_deref(),
                };
                let plugins = CliPluginSession::open(&workspace, &proj, &proj_dir, 44_100.0);
                let result = export_project_audio_with_plugins(
                    &proj,
                    &proj_dir,
                    &workspace,
                    &out,
                    &exp_opts,
                    None,
                    plugins.processor.clone(),
                );
                plugins.shutdown();
                match result {
                    Ok(res) => {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&res).unwrap_or_else(|_| "{}".into())
                        );
                        ExitCode::SUCCESS
                    }
                    Err(e) => {
                        eprintln!("Render failed: {e}");
                        ExitCode::FAILURE
                    }
                }
            }
            Err(e) => {
                eprintln!("Load failed: {e}");
                ExitCode::FAILURE
            }
        },
        CliAction::Analyze { path } => match load_project_and_dir(&path) {
            Ok((proj, proj_dir)) => {
                let opts = OfflineRenderOptions::default();
                let plugins = CliPluginSession::open(
                    &workspace,
                    &proj,
                    &proj_dir,
                    f64::from(opts.sample_rate),
                );
                let res = render_project_offline_with_plugins(
                    &proj,
                    &proj_dir,
                    &workspace,
                    &opts,
                    None,
                    plugins.processor.clone(),
                );
                plugins.shutdown();
                println!(
                    "{}",
                    serde_json::to_string_pretty(&res.analysis).unwrap_or_else(|_| "{}".into())
                );
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("Analyze failed: {e}");
                ExitCode::FAILURE
            }
        },
        CliAction::Devices => {
            let audio = list_audio_devices().unwrap_or_default();
            let midi = MidiInputManager::list_midi_inputs().unwrap_or_default();
            let out = json!({
                "audio_devices": audio,
                "midi_inputs": midi
            });
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into())
            );
            ExitCode::SUCCESS
        }
        CliAction::Voicebanks => {
            let eng = DiffSingerEngine::from_workspace(&workspace);
            let status = eng.runtime_status();
            let vbs = eng.list_voicebanks();
            let out = json!({
                "runtime": status,
                "voicebanks": vbs
            });
            println!(
                "{}",
                serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into())
            );
            ExitCode::SUCCESS
        }
        CliAction::Plugin { action } => {
            let mut mgr = PluginHostManager::new(&workspace, None);
            let code = match action {
                PluginCliAction::Scan { dir } => match mgr.scan_all(&dir) {
                    Ok(report) => {
                        let out = json!({
                            "ok": true,
                            "plugins": mgr.registry().plugins(),
                            "quarantined": mgr.quarantine().entries(),
                            "scanned_count": report.plugins.len(),
                            "quarantined_count": report.quarantined.len(),
                            "fast_path_hits": report.fast_path_hits
                        });
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into())
                        );
                        ExitCode::SUCCESS
                    }
                    Err(e) => {
                        eprintln!("Plugin scan failed: {e}");
                        ExitCode::FAILURE
                    }
                },
                PluginCliAction::List => {
                    let out = json!({
                        "ok": true,
                        "plugins": mgr.registry().plugins(),
                        "quarantined": mgr.quarantine().entries()
                    });
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".into())
                    );
                    ExitCode::SUCCESS
                }
                PluginCliAction::TestCrash => {
                    let tmp_dir = std::env::temp_dir().join("virgo-cli-crash-test");
                    let _ = std::fs::create_dir_all(&tmp_dir);
                    let run_res: Result<serde_json::Value, String> = (|| {
                        let info = mgr
                            .load_slot(
                                "cli_crash_slot",
                                PluginFormat::Synthetic,
                                "builtin://virgo.synthetic.crash_test",
                                "virgo.synthetic.crash_test",
                                48_000.0,
                                &tmp_dir,
                                None,
                            )
                            .map_err(|e| e.to_string())?;
                        let old_pid = mgr.worker_pid_for_slot(&info.slot_id);
                        mgr.set_param(&info.slot_id, 0, 1.5).map_err(|e| e.to_string())?;
                        let sha = mgr
                            .save_slot_state_blob(&info.slot_id, &tmp_dir)
                            .map_err(|e| e.to_string())?;
                        mgr.trigger_test_crash(&info.slot_id).map_err(|e| e.to_string())?;
                        let in_buf = vec![0.25_f32; 128];
                        let mut out_l = vec![0.0_f32; 128];
                        let mut out_r = vec![0.0_f32; 128];
                        let outcome = mgr
                            .process_slot(
                                &info.slot_id,
                                &in_buf,
                                &in_buf,
                                None,
                                &mut out_l,
                                &mut out_r,
                                120.0,
                                0,
                                &[],
                                &tmp_dir,
                            )
                            .map_err(|e| e.to_string())?;
                        let new_pid = mgr.worker_pid_for_slot(&info.slot_id);
                        let _ = mgr
                            .process_slot(
                                &info.slot_id,
                                &in_buf,
                                &in_buf,
                                None,
                                &mut out_l,
                                &mut out_r,
                                120.0,
                                128,
                                &[],
                                &tmp_dir,
                            )
                            .map_err(|e| e.to_string())?;
                        let measured_gain = out_l[16] / 0.25_f32;
                        Ok(json!({
                            "ok": outcome.recovered && (measured_gain - 1.5).abs() < 0.01,
                            "old_worker_pid": old_pid,
                            "new_worker_pid": new_pid,
                            "state_blob_sha256": sha,
                            "recovery_ms": outcome.recovery_ms,
                            "restored_gain": measured_gain
                        }))
                    })();
                    let _ = std::fs::remove_dir_all(&tmp_dir);
                    match run_res {
                        Ok(v) => {
                            println!(
                                "{}",
                                serde_json::to_string_pretty(&v).unwrap_or_else(|_| "{}".into())
                            );
                            if v["ok"].as_bool() == Some(true) {
                                ExitCode::SUCCESS
                            } else {
                                ExitCode::FAILURE
                            }
                        }
                        Err(e) => {
                            eprintln!("Crash-recovery test failed: {e}");
                            ExitCode::FAILURE
                        }
                    }
                }
            };
            mgr.shutdown_all();
            code
        }
        CliAction::Mcp {
            attach,
            client_name,
        } => match run_stdio_server(&workspace, attach, &client_name) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("MCP server error: {e}");
                ExitCode::FAILURE
            }
        },
    }
}
