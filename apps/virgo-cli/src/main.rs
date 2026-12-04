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
use virgo_engine::{MidiInputManager, list_audio_devices};
use virgo_mcp::run_stdio_server;
use virgo_media::{
    AudioExportOptions, OfflineRenderOptions, export_project_audio, render_project_offline,
};
use virgo_model::ProjectState;
use virgo_project::{is_split_project_dir, load_any_project, load_split_project, migrate_v1_to_v2};
use virgo_session::COMMAND_SPECS;
use virgo_vocals::DiffSingerEngine;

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
    /// Run the Model Context Protocol (MCP) stdio server.
    Mcp {
        #[arg(long)]
        attach: bool,
        #[arg(long, default_value = "mcp-agent")]
        client_name: String,
    },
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

fn main() -> ExitCode {
    let cli = Cli::parse();
    let workspace = cli
        .workspace
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."));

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
                match export_project_audio(&proj, &proj_dir, &workspace, &out, &exp_opts, None) {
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
                let res = render_project_offline(&proj, &proj_dir, &workspace, &opts, None);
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
