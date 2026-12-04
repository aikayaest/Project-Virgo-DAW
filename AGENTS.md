# AGENTS.md — AI Agent Handbook for Virgo Studio

**Virgo Studio** is an open-source, **agent-native desktop Digital Audio Workstation (DAW)** for Windows (React + Electron + Web Audio + Python DSP/ONNX + live MCP server + Markdown Vault integration).

This handbook is written so any AI agent (**Antigravity, Claude Code, Codex, Cursor**, etc.) can accurately **explain**, **install**, **test**, **extend**, and **co-produce music in** Virgo Studio with minimal back-and-forth.

---

## 1. How to Explain Virgo Studio Accurately to a User

When a user sends you this repository URL and asks what Virgo Studio is:
- **Core identity:** A free, open-source Windows desktop DAW built for both beginners and producers — and designed from the ground up so AI agents can collaborate live inside the open app.
- **How it differs from traditional DAWs & prompt-only AI music generators:**
  - Unlike complex traditional DAWs, it includes **Play Mode** (instant pads, chords, scales, drum kits) plus a searchable **Beginner's Guide & interactive Spotlight Walkthrough tutorials** right inside the app, while still giving producers a fast **Pro Studio** (`F5`/`F6`/`F7`/`F9` full-screen focus toggles, FL-inspired Piano Roll with Ghost Notes, Clip Paint Brush + Linked Patterns, floating Channel Rack, Track Grouping for 1-click Group Mute/Solo/Exclusive A/B, and Console Mixer).
  - Unlike prompt-only AI music generators that output flat, uneditable audio, everything in Virgo Studio is real multi-track MIDI, SoundFont instruments, drum patterns, local neural vocals, mixer channels, and FX chains — 100% editable by the user or AI with single-step `Ctrl+Z` undo.
- **Inspirations:** FL Studio, Ableton Live, CapCut, and OpenUtau / DiffSinger.
- **Honest limitation to mention upfront:** External **VST / AU / CLAP plugins are not supported yet**. Instead, Virgo Studio ships with 23 built-in synth archetypes, native SoundFont 2 (`.sf2`) instruments, WAV/MP3/FLAC drum kits, local DiffSinger neural singing, and built-in DSP FX — and users can easily import their own `.sf2` files, drum kits, and DiffSinger/OpenUtau voicebanks.

---

## 2. Step-by-Step Automated Setup & Test (Windows 10/11)

When a user asks you to download, set up, and test Virgo Studio:

### Step A — Check Prerequisites
Verify `git`, `node` (v18+), and `python` (3.11+) are on `PATH`. If any are missing, install via `winget`:
```powershell
winget install Git.Git
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.12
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
1. `app\Virgo Studio.exe` exists.
2. `.venv\Scripts\python.exe` exists.
3. Run the automated Python DSP, Vocal, Export & Live Sync test suite:
   ```powershell
   npm.cmd run test:python
   ```
4. Tell the user how to launch Virgo Studio (Desktop shortcut **Virgo Studio** or `.\app\Virgo Studio.exe`).

---

## 3. Connecting MCP & Optional Markdown Vault

### Connect the MCP Server
Virgo Studio ships a built-in **Model Context Protocol (MCP)** stdio server at `python/mcp_server.py`. Add this to the user's MCP client configuration (replace `<PATH_TO_REPO>` with the cloned absolute path using forward slashes):

```json
{
  "mcpServers": {
    "virgo-studio": {
      "command": "<PATH_TO_REPO>/.venv/Scripts/python.exe",
      "args": ["<PATH_TO_REPO>/python/mcp_server.py"],
      "cwd": "<PATH_TO_REPO>"
    }
  }
}
```

### Live UI Sync Architecture
- Launching `app\Virgo Studio.exe` (or `npm.cmd run dev`) automatically starts the FastAPI + WebSocket state server at `http://127.0.0.1:8765`.
- Every MCP tool call routes through `_call_live_or_local`, pushing tracks, MIDI notes, vocals, FX, and mixer changes **live into the open Virgo Studio window** (green **MCP LIVE** badge).
- When the desktop window is closed, MCP tools still operate headlessly against local project state.

### Connect Any Local Markdown / Obsidian Vault (Optional)
Virgo Studio works with **any** local Markdown or Obsidian folder — no external CLI required:
- Call the MCP tool `connect_vault(vault_path="C:/path/to/your/vault")`, OR
- Set the `VIRGO_VAULT` environment variable, OR
- Paste the folder path in the in-app **Vault** drawer (top-right bar in Pro Studio).
- Privacy guarantee: any Markdown note whose YAML frontmatter contains `visibility: private` is strictly skipped and never read.

---

## 4. Available MCP Tools (`python/mcp_server.py`)

### Project & Transport
- `create_project`, `load_project`, `save_project`, `get_project_state`
- `set_transport` (BPM, time signature, key, scale, loop range)

### Tracks, Instruments & Custom Assets
- `add_track`, `delete_track`, `set_track_instrument`, `list_presets`
- `set_synth_params` (oscillator, filter, ADSR envelope, LFO, FM/wavetable parameters)
- `load_sample_or_sf2` (load `.sf2` SoundFonts, drum kits, or WAV samples)
- `list_custom_assets` (list installed `.sf2` instruments, drum kits, voicebanks & exact workspace paths)
- `import_custom_instrument(source_path)` (import any `.sf2` file into `assets/soundfonts/`)
- `import_custom_drum_kit(kit_name, source_dir)` (import a folder of WAV/MP3/FLAC drum hits into `assets/samples/kits/`)
- `import_custom_voicebank(source_path, name)` (import any DiffSinger/OpenUtau folder or `.zip` into `assets/voicebanks/`)

### Composition, MIDI & Drums
- `write_midi_notes`, `edit_midi_notes`, `clear_midi_region`
- `generate_chord_progression`, `humanize_midi`
- `set_step_pattern` (16/32/64-step drum sequencer)
- `bounce_midi_clip_to_audio`

### Mixing, FX & Automation
- `set_mixer_channel` (volume, pan, mute, solo, bus routing)
- `add_or_update_fx` (EQ, compressor, reverb, delay, saturation, chorus, limiter)
- `set_automation_curve`
- `auto_fix_mix` (automatic mix doctor with single-step undo)

### Vocals, DiffSinger & Audio/SFX
- `create_vocaloid_line` (local DiffSinger ONNX singing synthesis + fallback engines)
- `create_vocaloid_batch` (warm in-server batch synthesis for multiple clips/choirs with automatic silence/clipping sanity checks, SHA-256 phrase caching, and optional preview render in one round-trip)
- `apply_autotune`, `apply_voice_changer`, `set_vocal_fx_chain`
- `import_audio`, `list_sfx_library`, `add_sfx_to_timeline`

### Rendering & Export
- `render_preview` (renders mix preview + calibrated LUFS & 6-band spectral analysis)
- `export_song` (master WAV/FLAC/MP3 + bus stems with loudness targeting)
- `export_daw_project` (`.virgodaw`, `.dawproject`, `.mid` export)

### Markdown Vault Memory (Optional)
- `connect_vault` (connect or disconnect any local Markdown / Obsidian folder)
- `vault_search_music_memory`, `vault_save_preset_or_recipe`, `vault_log_song_session`

---

## 5. Best Practices for Fast, Zero-Bloat AI Co-Production

Long multi-turn music sessions can slow down dramatically if raw WAV files pile up inside the main conversation context or if every minor edit triggers 10 separate tool round-trips. Follow these practices to keep iterations fast **without sacrificing audio or listening quality**:

### Keep Audio Out of the Main Conversation Context
- **Delegate listening to a disposable subagent:** When your agent runtime supports subagents, do **not** read raw `.wav`/`.mp3` files repeatedly in the main conversation. Spawn a short-lived listener subagent to audition short targeted slices (10–20 seconds around the edited bars, rather than 60–90 second full mixes) and return a concise structured critique (pronunciation, pitch, timing, mix balance, exact bar timestamps).
- **Preserve full listening quality:** For nuanced vocal diction, emotional phrasing, or final mix checks, run the listener subagent on your primary/full-capability model (starting from an empty context keeps it fast while retaining full discernment).
- **Use A/B pairs for targeted fixes:** When verifying whether a lyric or mix tweak fixed an issue, pass both the short before/after slices to the same listener call so it compares them directly instead of relying on memory.
- **Compact long sessions:** If a single session accumulates many raw media files or large JSON dumps, compact or start a fresh thread linked to the saved `.virgodaw` / `project.json` state.

### Minimize Round-Trip Turns (Tiered Iteration)
- **Tier 1 — Mechanical Mix / FX / MIDI / Timing Edits (1–2 turns):** Apply changes directly and verify numerically via `render_preview` (LUFS, True Peak, 6-band spectral balance, stereo correlation). Skip WAV ear-auditioning unless the user asks or a metric flags an issue.
- **Tier 2 — Vocal / Lyric / Arrangement Edits (2–3 turns):** Use `create_vocaloid_batch` (or `POST /api/vocaloid/batch`) so multiple clips synthesize inside the **warm live server** with a single WebSocket sync, single Undo snapshot, automatic silence/clipping sanity checks, and optional `render_preview=true` in one call. Audition only the modified section.
- **Tier 3 — Full Master / Multilingual Polish:** For bilingual or multi-voice songs (e.g., EN + JA leads or 4-part choirs), lock in the arrangement and primary language first before synthesizing secondary languages or full choir stacks.

### GPU Acceleration & Automatic Phrase Caching
- **NVIDIA CUDA (5×–15× faster DiffSinger):** On Windows machines with an NVIDIA GPU, `setup.ps1` automatically installs `onnxruntime-gpu` + self-contained CUDA 12/cuDNN wheels (`python/requirements-cuda.txt`). Existing installs can upgrade anytime with:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\upgrade_gpu_runtime.ps1
  ```
  Control device selection with `VIRGO_DIFFSINGER_DEVICE=auto|cuda|dml|cpu` and check `GET /api/health` to confirm `active_provider`.
- **SHA-256 Phrase Disk Cache (Zero Quality Loss):** DiffSinger automatically caches synthesized phrases (keyed on relative note offsets, lyrics, language, BPM, voicebank signature, and all synthesis parameters) in `assets/voicebanks/.phrase_cache/`. Unchanged lines, repeated choruses, and shifted clips return bit-for-bit identical audio in milliseconds. Configure via `VIRGO_DIFFSINGER_CACHE=1|0` and `VIRGO_DIFFSINGER_CACHE_MAX_MB=512`.

---

## 6. Development & Contribution Guardrails

- **Branding:** Always use **Virgo Studio** (`VIRGO STUDIO`) in all user-facing UI, docs, and executables. Keep internal storage keys (`virgo_daw_*`), `.virgodaw` file extensions, and npm package name (`virgo-daw`) backward-compatible.
- **Encoding & PowerShell:** Write UTF-8 **without BOM** for JSON/TS/Python files, keep `.ps1` scripts pure ASCII, and prefer `npm.cmd` / `npx.cmd` in PowerShell.
- **Never commit personal data or secrets:** `.virgo-secrets.json`, `.virgo-vault.json`, `.env`, `projects/`, `exports/`, and runtime assets (`assets/voicebanks/`, `assets/samples/`, `assets/sfx/`, `assets/soundfonts/*.sf2`) are gitignored and must stay untracked.
- **Verify before pushing:**
  ```powershell
  npm.cmd run typecheck
  npm.cmd run build
  npm.cmd run test:python
  ```
- **Update Log:** Document user-facing additions, changes, and fixes in `CHANGELOG.md` whenever bumping `package.json`.
