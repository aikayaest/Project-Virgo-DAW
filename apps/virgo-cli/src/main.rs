//! `virgo-cli` — Headless CLI for Virgo Studio v2 (`inspect`, `commands`, `migrate`, `mcp`).

use clap::{Parser, Subcommand};
use serde_json::json;
use std::path::PathBuf;
use std::process::ExitCode;
use virgo_mcp::run_stdio_server;
use virgo_project::{is_split_project_dir, load_any_project, load_split_project, migrate_v1_to_v2};
use virgo_session::COMMAND_SPECS;

#[derive(Parser)]
#[command(
    name = "virgo-cli",
    version,
    about = "Virgo Studio v2 headless CLI & named-pipe MCP server"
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
        /// Path to a MySong.virgo/ folder, v1 project.json, or .virgodaw archive.
        path: PathBuf,
        /// Include full waveform_peaks & pitch_curve arrays.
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
    Migrate {
        /// Source v1 project folder, project.json, or .virgodaw file.
        source: PathBuf,
        /// Destination split-folder directory (e.g. projects/my-song.virgo).
        dest: PathBuf,
    },
    /// Run the Model Context Protocol (MCP) stdio server.
    Mcp {
        /// Attach live to the running Virgo Studio desktop app via local named pipe.
        #[arg(long)]
        attach: bool,
        /// Client name displayed in Virgo Studio's consent prompt.
        #[arg(long, default_value = "mcp-agent")]
        client_name: String,
    },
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
