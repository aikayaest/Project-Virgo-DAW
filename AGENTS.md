# AGENTS.md — AI Agent Handbook for Virgo Studio

**Virgo Studio v2 (`2.0.1`)** is a **100% MIT, zero-Python, zero-Electron**, **agent-native desktop Digital Audio Workstation (DAW)** for Windows powered by a **14-crate pure-Rust workspace** (WASAPI Shared/Exclusive audio core, process-isolated 64-bit CLAP/VST3 plugin hosting, pure-Rust DiffSinger ONNX neural singing via `ort` v2, WebGL GLSL Visualizer Studio with MP4 export, Tauri v2 native shell), split-folder live projects (`MySong.virgo/`), SQLite WAL history, an in-app transactional **AI Producer Dry/Wet Workspace**, and a zero-TCP local Windows **named-pipe MCP server** (`virgo-cli mcp --attach`).

This handbook gives any AI agent (**Antigravity, Claude Code, Codex, Cursor**, etc.) everything needed to **explain**, **install**, **verify**, **extend**, and **co-produce music & music videos in** Virgo Studio.

---

## 1. Product Positioning (How to Explain Virgo Studio)

- **What it is:** An open-source, MIT-licensed Windows desktop DAW built in pure Rust + Tauri v2 + React 19, designed equally for musicians and live AI agent co-production.
- **Four integrated native studio modes in one session:**
  1. **Pro Studio:** Modular collapsible/split-stackable/floating dock DAW with **6 workspace layout presets** (*Default Studio*, *Sound Design*, *Beatmaker*, *Vocal Booth*, *Mixing*, *Minimal*), Quick-Tools Rail, Arrangement, Piano Roll Pro, Step Sequencer, Console Mixer, Curved Universal Automation, Compound Clips, Section Markers, Tempo/Meter Maps, Take Lanes, Track Freeze, Track Presets, and a docked AI Producer sidebar.
  2. **Play Mode:** Guided musical sketchpad with Live Drum Pads (`1–8`), scale-locked Piano, 7-Chord Picker, and Append/Replace export into Pro Studio.
  3. **Vocal Studio:** Native Piano-Roll Vocal Note & Syllable Canvas with Pitch + Vibrato curves, local pure-Rust DiffSinger ONNX synthesis (`CUDA 12` / `DirectML` / `CPU`), expression sliders, and 1-click Diatonic Harmony / 4-Part Choir stacks.
  4. **Visualizer Studio:** Resizable NLE music video studio with pure-GLSL HiDPI shader scenes, 64-band audio physics, 26+ fonts + custom font import, 12 word/whole-line kinetic lyric engines, live Tap-to-Sync, Beat Timeline, custom sandboxed scenes, and MP4 export.

### Workspace Crate Map (14 Crates)
- `crates/virgo-model` — Schema v2 `ProjectState`, Tempo/Meter Maps, Take Lanes, Compound Clips, `PluginSlot`, presets, music theory
- `crates/virgo-project` — Split-folder `MySong.virgo/` atomic I/O, SHA-256 blobs, SQLite WAL history, `problems.txt`, live watcher
- `crates/virgo-session` — 61-command Unified Command Engine, atomic transactions, permissions, Markdown Vault, confined asset loader
- `crates/virgo-mcp` — Local Windows named-pipe bridge & JSON-RPC 2.0 stdio MCP server (8 compact meta-tools)
- `crates/virgo-dsp` — 23-archetype PolyBLEP synth, `rustysynth` SF2, WSOLA stretch, sidechain FX + PDC, Auto-Tune/Voice Changer, BS.1770 LUFS + Mix Doctor
- `crates/virgo-media` — Unified live = offline `GraphRenderer`, Take Comp flattener, WAV/FLAC/320k MP3/`.mid`/`.dawproject`/`.virgodaw` I/O
- `crates/virgo-engine` — Real-time WASAPI Shared/Exclusive audio, lock-free `rtrb` bridge, atomic `MeterBank`, WinMM MIDI, 24-bit disk recorder
- `crates/virgo-vocals` — Pure-Rust DiffSinger ONNX singing (`ort` v2 CUDA/DirectML/CPU), EN/JA/TR G2P, SHA-256 phrase cache, harmony stacks
- `crates/virgo-ipc` / `virgo-plugins` / `apps/virgo-plugin-host` — Shared-memory out-of-process 64-bit CLAP & VST3 hosting with `< 1.5 s` crash recovery
- `crates/virgo-interop` — Clean-room `.dawproject`, `.mid`, Ableton `.als`, and FL Studio `.flp` importers
- `apps/virgo-desktop` / `apps/virgo-cli` — Tauri v2 desktop app (`Virgo Studio.exe`) + headless CLI & MCP client (`virgo-cli.exe`)
- **Why it beats black-box AI music generators:** Every note, drum hit, synth knob, vocal syllable, automation tension curve, FX parameter, and visual cue stays 100% editable in a real multi-track project with atomic `Ctrl+Z` undo.
- **Plugin & Format Scope:** Out-of-process **64-bit CLAP and VST3** hosting (`virgo-plugin-host.exe` with `ByBinary`/`ByVendor`/`PerInstance` isolation and `< 1.5 s` crash recovery), 23-archetype PolyBLEP synths, SoundFont 2 (`.sf2`), WAV/MP3/FLAC drum kits, DiffSinger ONNX voicebanks, and `.dawproject`/`.mid`/`.als`/`.flp` project import. Legacy 32-bit/VST2 and proprietary Steinberg ASIO SDK are intentionally omitted to remain **100% MIT**.

---

## 2. Automated Setup & Verification (Windows 10/11)

### Option A — Signed Installer
Users who just want to run Virgo Studio can install the latest Ed25519-signed NSIS `.exe` or `.msi` from GitHub Releases.

### Option B — Build from Source (Headless)
Verify `git`, `cargo` (stable MSVC Rust toolchain), and `node` (v18+) are on `PATH` *(zero Python required)*:
```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch
```
Optional flags: `-SkipVoicebank`, `-SkipOrchestra`, `-RegisterFileType`.

### Verify Before Reporting Ready
1. Confirm `app\Virgo Studio.exe`, `app\virgo-cli.exe`, and `app\virgo-plugin-host.exe` exist.
2. Run the full verification suite:
   ```powershell
   cargo clippy --workspace --all-targets -- -D warnings
   cargo test --workspace
   npm.cmd run typecheck
   npm.cmd run build:renderer
   ```
3. Confirm `.\app\virgo-cli.exe --version` reports `2.0.1` (or newer).

---

## 3. Named-Pipe MCP & Split-Folder Architecture

### MCP Configuration (Zero Open TCP Ports)
Add `virgo-cli.exe` as a stdio MCP server (replace `<PATH_TO_INSTALL>` using forward slashes):
```json
{
  "mcpServers": {
    "virgo-studio": {
      "command": "<PATH_TO_INSTALL>/app/virgo-cli.exe",
      "args": ["--workspace", "<PATH_TO_INSTALL>", "mcp", "--attach", "--client-name", "my-agent"]
    }
  }
}
```

### Live Sync, Consent & Split-Folder Projects
- Launching `Virgo Studio.exe` opens a workspace-scoped **local Windows named pipe** (`virgo-studio-v2-<hash>`). First-time agents trigger an in-app **Allow / Deny** consent prompt.
- Every UI, CLI, and MCP mutation flows through the single Rust **Unified Command Engine** (`virgo-session`) with typed `ErrorCode` responses, `expected_revision` optimistic concurrency, scoped permissions (`read_only`, `mix_only`, `selected_track`, `full_arrangement`), and true atomic multi-step transactions (`command_tx_run` = 1 `Ctrl+Z` undo step).
- Projects live as split-folder `MySong.virgo/` directories (`project.json`, `tracks/`, `clips/`, `automation/`, `assets/blobs/<sha256>.bin`, `problems.txt`, `.virgo/history.sqlite`). Direct disk edits hot-reload live; invalid JSON is reported in `problems.txt` without crashing the audio graph.
- Use `virgo-cli inspect <path>` for zero-lock read-only inspection, `virgo-cli render` / `analyze` for headless audio verification, and `virgo-cli migrate <v1> <dest.virgo>` to upgrade legacy v1 projects.

### Optional Local Markdown / Obsidian Vault
Connect any local Markdown or Obsidian folder via `VIRGO_VAULT` or the in-app **Music Vault** panel. Any note with `visibility: private` in YAML frontmatter is strictly skipped.

---

## 4. MCP Meta-Tools & 61 Unified Typed Commands

`virgo-cli mcp --attach` exposes **8 compact JSON-RPC 2.0 meta-tools**:
- `project_inspect` — read-only compact project snapshot (zero write lock)
- `command_list` — live schema for all 61 typed commands (or run `virgo-cli commands`)
- `command_run` — execute one typed command with optional `expected_revision`
- `command_tx_run` — execute an array of commands as **one atomic transaction** (1 `Ctrl+Z` step, automatic rollback on error)
- `tx_begin` / `tx_commit` / `tx_rollback` — explicit multi-step transaction boundaries
- `history_list` — inspect SQLite WAL revision history

### Live Command Families (61 Commands)
- **`read`:** `project.inspect`, `project.list`, `history.list`
- **`project`:** `project.create`, `project.save`, `project.load`, `project.export_virgodaw`, `project.set_permissions`, `project.import_external`
- **`arrangement`:** `project.replace`, `track.add`, `track.delete`, `track.instrument`, `group.create`, `comp.flatten`, `marker.list`, `marker.add`, `marker.delete`, `arrangement.time_op`, `track.freeze`, `track.unfreeze`
- **`history` & `transaction`:** `history.undo`, `history.redo`, `history.restore`, `tx.begin`, `tx.commit`, `tx.rollback`
- **`transport`:** `transport.update`, `tempo.set_map`
- **`mix` & `midi`:** `track.mixer`, `track.synth`, `track.fx`, `track.automation`, `track.step_pattern`, `midi.write`, `midi.edit`, `midi.clear`, `midi.chords`, `midi.humanize`
- **`plugins`:** `plugin.list`, `plugin.scan`, `plugin.load`, `plugin.remove`, `plugin.get_params`, `plugin.set_param`, `plugin.save_state`
- **`vocals`:** `vocal.list_voicebanks`, `vocal.generate_harmony`
- **`visualizer`:** `visualizer.get`, `visualizer.configure`, `visualizer.list_custom`, `visualizer.get_custom`, `visualizer.save_custom`, `visualizer.delete_custom`
- **`ai_producer`:** `ai_producer.propose`, `ai_producer.apply`, `ai_producer.discard`
- **`vault` & `assets`:** `vault.search`, `vault.save_recipe`, `vault.log_session`, `assets.list`

---

## 5. Fast, Zero-Bloat AI Co-Production Workflow

- **Keep raw audio out of the main conversation context:** Delegate audio auditioning to a short-lived listener subagent on targeted 10–20 s slices (or before/after A/B pairs) rather than piling full WAV renders into the main thread.
- **Batch edits atomically:** Group related MIDI, synth, mixer, FX, marker, and automation edits into a single `command_tx_run` call with `expected_revision` to minimize round-trips and keep undo history clean.
- **Leverage GPU & SHA-256 Phrase Caching:** DiffSinger auto-accelerates on CUDA 12 / DirectML (`VIRGO_DIFFSINGER_DEVICE=auto|cuda|dml|cpu`) and caches unchanged phrases bit-for-bit in `assets/voicebanks/.phrase_cache/`.

---

## 6. Development & Contribution Guardrails

- **100% MIT Clean-Room:** Never copy GPL/LGPL/AGPL code or proprietary SDKs (no VST2, no Steinberg ASIO SDK). Never use competitor-style framing in UI copy.
- **Branding:** Always use **Virgo Studio** (`VIRGO STUDIO`) for user-facing UI, docs, and executables; keep internal keys (`virgo_daw_*`), `.virgodaw`, and npm name (`virgo-daw`) backward-compatible.
- **Security & Safety Invariants:** Maintain `unsafe_code = "forbid"`, strict clippy (`-D warnings`), `ParamType::Path` confinement, Windows DPAPI Credential Manager (`keyring`), and zero open localhost TCP ports.
- **Encoding & PowerShell:** Write UTF-8 **without BOM** for Rust/JSON/TS files, keep `.ps1` scripts pure ASCII, and use `npm.cmd` / `npx.cmd` in PowerShell.
- **Never commit secrets or user data:** `.virgo-secrets.json`, `.virgo-vault.json`, `.env`, `projects/`, `exports/`, `target/`, `dist/`, and runtime `assets/` stay untracked.
- **Always verify before pushing:** Run `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `npm.cmd run typecheck`, and `npm.cmd run build:renderer`, and update `CHANGELOG.md` on version bumps.
