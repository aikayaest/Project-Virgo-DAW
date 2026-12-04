# AGENTS.md — AI Agent Handbook for Virgo Studio

**Virgo Studio v2 (`2.0.0`)** is a **100% MIT, zero-Python, zero-Electron**, **agent-native desktop Digital Audio Workstation (DAW)** for Windows powered by a **pure-Rust WASAPI Shared/Exclusive audio core + process-isolated 64-bit CLAP/VST3 plugin hosting + pure-Rust DiffSinger ONNX vocal engine (`ort` v2) + Tauri v2 native shell**, split-folder live projects (`MySong.virgo/`), SQLite WAL history, an in-app transactional **AI Producer Dry/Wet Workspace**, and a local Windows **named-pipe MCP server** (`virgo-cli mcp --attach`).

This handbook is written so any AI agent (**Antigravity, Claude Code, Codex, Cursor**, etc.) can accurately **explain**, **install**, **test**, **extend**, and **co-produce music in** Virgo Studio with minimal back-and-forth.

---

## 1. How to Explain Virgo Studio Accurately to a User

When a user sends you this repository URL and asks what Virgo Studio is:
- **Core identity:** A free, open-source Windows desktop DAW built for both beginners and producers — and designed from the ground up so AI agents can collaborate live inside the open app.
- **How it differs from traditional DAWs & prompt-only AI music generators:**
  - Unlike complex traditional DAWs, it includes **Play Mode** (instant pads, chords, scales, drum kits) plus a searchable **Beginner's Guide & interactive Spotlight Walkthrough tutorials** right inside the app, while still giving producers a fast **Pro Studio** (`F5`/`F6`/`F7`/`F9` full-screen focus toggles, FL-inspired Piano Roll with Ghost Notes, Clip Paint Brush + Linked Patterns, floating Channel Rack, Track Grouping for 1-click Group Mute/Solo/Exclusive A/B, and Console Mixer).
  - Unlike prompt-only AI music generators that output flat, uneditable audio, everything in Virgo Studio is real multi-track MIDI, SoundFont instruments, drum patterns, local neural vocals, mixer channels, and FX chains — 100% editable by the user or AI with single-step `Ctrl+Z` undo.
- **Inspirations:** FL Studio, Ableton Live, CapCut, and OpenUtau / DiffSinger.
- **Plugin & Format Scope:** Supports modern **64-bit CLAP and VST3 plugins** hosted inside isolated out-of-process `virgo-plugin-host.exe` workers (`ByBinary` / `ByVendor` / `PerInstance`) with `< 1.5 s` crash auto-recovery, plus built-in 23-archetype synths, SoundFont 2 (`.sf2`), WAV/MP3/FLAC drum kits, pure-Rust DiffSinger ONNX singing, Multi-Take Comping, Dynamic Tempo/Meter Maps, and `.dawproject`/`.mid`/`.als`/`.flp` project import. Legacy 32-bit/VST2 plugins and proprietary Steinberg ASIO SDK are intentionally omitted to stay **100% MIT** and rock-solid.

---

## 2. Step-by-Step Automated Setup & Test (Windows 10/11)

When a user asks you to download, set up, and test Virgo Studio:

### Step A — Check Prerequisites
Verify `git`, `cargo` (stable MSVC Rust toolchain), and `node` (v18+) are on `PATH` (zero Python needed!). If any are missing, install via `winget`:
```powershell
winget install Git.Git
winget install Rustlang.Rustup
winget install OpenJS.NodeJS.LTS
```

### Step B — Clone & Run One-Command Installer (Headless)
```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch
```
Optional flags (ask or use when user wants a smaller/faster install):
- `-SkipVoicebank` — skips the ~490 MB starter CHiAKi DiffSinger download (can be added later via `npm.cmd run setup:extras`, or the user can import any custom DiffSinger voicebank).
- `-SkipOrchestra` — skips starter CC0 orchestral SoundFonts.
- `-RegisterFileType` — associates `.virgodaw` files in Windows Explorer.

### Step C — Verify Installation & Run Tests
Before telling the user setup is complete, confirm all of the following:
1. `app\Virgo Studio.exe`, `app\virgo-cli.exe`, and `app\virgo-plugin-host.exe` exist.
2. Run the automated Rust + TypeScript verification suite:
   ```powershell
   cargo clippy --workspace --all-targets -- -D warnings
   cargo test --workspace
   npm.cmd run typecheck
   ```
3. Run `.\app\virgo-cli.exe --version` and confirm it reports `2.0.0` (or newer).
4. Tell the user how to launch Virgo Studio (Desktop shortcut **Virgo Studio** or `.\app\Virgo Studio.exe`).

---

## 3. Connecting MCP & Optional Markdown Vault

### Connect the v2 Native Named-Pipe MCP Server (`virgo-cli`)
Virgo Studio v2 ships a pure-Rust **Model Context Protocol (MCP)** stdio server (`app/virgo-cli.exe`) with **zero open TCP ports** and 8 compact meta-tools (`project_inspect`, `command_list`, `command_run`, `command_tx_run`, `tx_begin`, `tx_commit`, `tx_rollback`, `history_list`). Add this to your MCP config (replace `<PATH_TO_REPO>` using forward slashes):

```json
{
  "mcpServers": {
    "virgo-studio": {
      "command": "<PATH_TO_REPO>/app/virgo-cli.exe",
      "args": ["--workspace", "<PATH_TO_REPO>", "mcp", "--attach", "--client-name", "my-agent"]
    }
  }
}
```

### Live Named-Pipe Sync & Split-Folder Architecture
- Launching `app\Virgo Studio.exe` opens a workspace-scoped **local Windows named pipe** (`virgo-studio-v2-<hash>`). First-time agents trigger an in-app **Allow / Deny** consent prompt.
- Every UI, CLI, and MCP edit flows through the single Rust **Unified Command Engine** (`virgo-session`) with typed `ErrorCode` errors, `expected_revision` conflict detection, and true atomic multi-step transactions (`command_tx_run` = 1 `Ctrl+Z` undo step).
- Projects live as split-folder `MySong.virgo/` workspaces (`project.json`, `tracks/`, `clips/`, `automation/`, `assets/blobs/<sha256>.bin`, `problems.txt`). Direct edits to JSON files hot-reload live; invalid edits are reported in `problems.txt` while Virgo keeps the last valid state running.
- Use `virgo-cli inspect <path>` for read-only inspection without taking a write lock, and `virgo-cli migrate <v1> <dest.virgo>` to convert v1 projects.

### Connect Any Local Markdown / Obsidian Vault (Optional)
Virgo Studio works with **any** local Markdown or Obsidian folder — no external CLI required:
- Call the MCP tool `connect_vault(vault_path="C:/path/to/your/vault")`, OR
- Set the `VIRGO_VAULT` environment variable, OR
- Paste the folder path in the in-app **Vault** drawer (top-right bar in Pro Studio).
- Privacy guarantee: any Markdown note whose YAML frontmatter contains `visibility: private` is strictly skipped and never read.

---

## 4. Available v2 MCP Meta-Tools & Unified Command Engine (`virgo-cli`)

Instead of registering 35+ separate tool schemas, `virgo-cli mcp --attach` exposes **8 compact JSON-RPC 2.0 meta-tools** backed by the single Rust Unified Command Engine (`virgo-session`):

| Meta-Tool | Purpose |
| --- | --- |
| `project_inspect` | Read-only compact project snapshot (revision, tracks, clips, buses, `problems.txt`, permissions) without taking a write lock. |
| `command_list` | Discover all typed commands, parameter schemas, and required permission levels (also available via `virgo-cli commands --markdown`). |
| `command_run` | Execute a single typed command with optional `expected_revision` optimistic concurrency check and structured `ErrorCode` reporting. |
| `command_tx_run` | Execute an array of commands as one **atomic transaction** — either all commit as a single `Ctrl+Z` undo entry (`request_id`) or all roll back cleanly on failure. |
| `tx_begin` / `tx_commit` / `tx_rollback` | Explicit multi-step transaction boundaries with automatic rollback if any step fails. |
| `history_list` | Inspect the SQLite WAL project revision timeline (`.virgo/history.sqlite`) with human-readable summaries and timestamps. |

### Command Families (Run `virgo-cli commands --markdown` for Full Live Schema)
- **Project & Transport:** `project.new`, `project.save`, `project.undo`, `project.redo`, `project.restore_revision`, `transport.set`
- **Tracks, Instruments & Presets:** `track.add`, `track.update`, `track.delete`, `track.set_synth_params`, `track.load_preset`, `track.set_group`
- **Clips, Linked Patterns & MIDI:** `clip.add`, `clip.update`, `clip.delete`, `clip.make_unique`, `midi.write_notes`, `midi.clear_region`, `midi.generate_chords`, `midi.humanize`, `drums.set_pattern`
- **Mixing, FX & Automation:** `mixer.set_channel`, `fx.upsert`, `fx.remove`, `automation.set_curve`
- **Permissions & Markdown Vault:** `permissions.set_mode`, `vault.connect`, `vault.search`, `vault.save_recipe`
- **Custom Assets, DSP & Pure-Rust DiffSinger Vocals:** Safe confined asset loading (`virgo-session::assets`), pure-Rust WASAPI audio + BS.1770 Mix Doctor + WAV/FLAC/MP3/`.mid`/`.dawproject` exports (`virgo-dsp`, `virgo-media`, `virgo-engine`), and pure-Rust DiffSinger ONNX synthesis + 1-click Harmony Stacks (`virgo-vocals` via `ort` v2 — zero Python!).

---

## 5. Best Practices for Fast, Zero-Bloat AI Co-Production

Long multi-turn music sessions can slow down dramatically if raw WAV files pile up inside the main conversation context or if every minor edit triggers 10 separate tool round-trips. Follow these practices to keep iterations fast **without sacrificing audio or listening quality**:

### Keep Audio Out of the Main Conversation Context
- **Delegate listening to a disposable subagent:** When your agent runtime supports subagents, do **not** read raw `.wav`/`.mp3` files repeatedly in the main conversation. Spawn a short-lived listener subagent to audition short targeted slices (10–20 seconds around the edited bars, rather than 60–90 second full mixes) and return a concise structured critique (pronunciation, pitch, timing, mix balance, exact bar timestamps).
- **Preserve full listening quality:** For nuanced vocal diction, emotional phrasing, or final mix checks, run the listener subagent on your primary/full-capability model (starting from an empty context keeps it fast while retaining full discernment).
- **Use A/B pairs for targeted fixes:** When verifying whether a lyric or mix tweak fixed an issue, pass both the short before/after slices to the same listener call so it compares them directly instead of relying on memory.
- **Compact long sessions:** If a single session accumulates many raw media files or large JSON dumps, compact or start a fresh thread linked to the saved `MySong.virgo/` split-folder project.

### Minimize Round-Trip Turns (Tiered Iteration)
- **Tier 1 — Atomic Multi-Step Edits (`command_tx_run`):** Bundle related MIDI, synth, mixer, and FX edits into a single `command_tx_run` call with `expected_revision` so they execute over the local named pipe in one round-trip and collapse into one `Ctrl+Z` undo step.
- **Tier 2 — Direct Split-Folder Inspection & Validation:** Use `virgo-cli inspect <path>` (zero write lock) or inspect individual `tracks/*.json` / `clips/*.json` files directly. Always check `problems.txt` after editing files on disk.
- **Tier 3 — Full Master / Multilingual Polish:** For bilingual or multi-voice songs (e.g., EN + JA leads or 4-part choirs), lock in the arrangement and primary language first before synthesizing secondary languages or full choir stacks.

### GPU Acceleration & Automatic Phrase Caching
- **NVIDIA CUDA (5×–15× faster DiffSinger):** On Windows machines with an NVIDIA GPU, `setup.ps1` automatically configures CUDA 12 GPU acceleration for DiffSinger (`VIRGO_DIFFSINGER_DEVICE=auto|cuda|dml|cpu`).
- **SHA-256 Phrase Disk Cache (Zero Quality Loss):** DiffSinger automatically caches synthesized phrases (keyed on relative note offsets, lyrics, language, BPM, voicebank signature, and all synthesis parameters) in `assets/voicebanks/.phrase_cache/`. Unchanged lines, repeated choruses, and shifted clips return bit-for-bit identical audio in milliseconds. Configure via `VIRGO_DIFFSINGER_CACHE=1|0` and `VIRGO_DIFFSINGER_CACHE_MAX_MB=512`.

---

## 6. Development & Contribution Guardrails

- **License & Clean-Room Policy:** Virgo Studio is **100% MIT**. Never copy third-party GPL/LGPL/AGPL code or proprietary SDKs (no VST2, no Steinberg ASIO SDK).
- **Branding:** Always use **Virgo Studio** (`VIRGO STUDIO`) in all user-facing UI, docs, and executables. Keep internal storage keys (`virgo_daw_*`), `.virgodaw` archive extension, and npm package name (`virgo-daw`) backward-compatible.
- **Encoding & PowerShell:** Write UTF-8 **without BOM** for Rust/JSON/TS/Python files, keep `.ps1` scripts pure ASCII, and prefer `npm.cmd` / `npx.cmd` in PowerShell.
- **Zero-Unsafe & Security Invariants:** Keep `unsafe_code = "forbid"` and strict clippy lints in `Cargo.toml`; never reintroduce open localhost TCP servers or plaintext secret files (use Windows Credential Manager via `keyring`).
- **Never commit personal data or secrets:** `.virgo-secrets.json`, `.virgo-vault.json`, `.env`, `projects/`, `exports/`, `target/`, `dist/`, and runtime assets (`assets/voicebanks/`, `assets/samples/`, `assets/sfx/`, `assets/soundfonts/*.sf2`) are gitignored and must stay untracked.
- **Verify before pushing:**
  ```powershell
  cargo clippy --workspace --all-targets -- -D warnings
  cargo test --workspace
  npm.cmd run typecheck
  npm.cmd run build:renderer
  ```
- **Update Log:** Document user-facing additions, changes, and fixes in `CHANGELOG.md` whenever bumping `Cargo.toml` / `package.json`.
