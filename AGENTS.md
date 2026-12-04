# AGENTS.md — AI Agent Handbook for Virgo Studio

**Virgo Studio** is an open-source, **agent-native desktop Digital Audio Workstation (DAW)** for Windows (React + Electron + Web Audio + Python DSP/ONNX + live MCP server).

This file is designed for AI coding and creative agents (**Antigravity, Claude Code, Codex, Cursor**, etc.) asked to **explain**, **install**, **operate**, or **contribute to** Virgo Studio.

---

## 1. Elevator Summary (How to Explain Virgo Studio to a User)

When a user sends you this repository and asks what it is:
- **What it is:** A free, open-source Windows desktop DAW built for both humans and AI agents.
- **Two modes in one app:** **Play Mode** (instant beginner-friendly pads, chords, 13 scales, 8 WAV drum kits, 23 synth archetypes) and **Pro Studio** (multi-track arrangement, FL-style `F5`/`F6`/`F7`/`F9` full-screen focus toggles, Clip Paint Brush + Linked Patterns, Piano Roll with Ghost Notes, floating Channel Rack, Track Grouping for 1-click Group Mute/Solo/Exclusive A/B, and Console Mixer).
- **Built-in Vocals & Instruments:** Local **CHiAKi Neural DiffSinger** singing synthesis (English, Japanese, Turkish, 25+ languages via DirectML GPU or CPU), Auto-Tune, Vocal FX Chain, Voice Changer, and native SoundFont 2 (`.sf2`) orchestral playback.
- **Live AI Co-Production:** Includes a built-in **MCP server** (`python/mcp_server.py`) connected to a live FastAPI + WebSocket state server (`http://127.0.0.1:8765`), so AI agents can compose, arrange, synthesize vocals, mix, analyze LUFS loudness, and watch every edit appear in real time inside the open app.

---

## 2. Automated Installation (Windows 10/11)

When asked to download and set up Virgo Studio on a user's Windows machine:

1. **Ensure prerequisites exist** (install any missing ones via `winget`):
   ```powershell
   winget install Git.Git
   winget install OpenJS.NodeJS.LTS
   winget install Python.Python.3.12
   ```
2. **Clone and run the one-command installer** (use `-NoLaunch` when running headlessly):
   ```powershell
   git clone https://github.com/aikayaest/Project-Virgo-Studio.git
   cd Project-Virgo-Studio
   powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch
   ```
   Optional flags:
   - `-SkipVoicebank` — skips the ~490 MB CHiAKi DiffSinger download (can be added later via `npm.cmd run setup:extras`).
   - `-SkipOrchestra` — skips downloading/building the CC0 Versilian Studios orchestral SoundFonts.
   - `-RegisterFileType` — registers `.virgodaw` file association in Windows Explorer.

3. **Verify before reporting done:**
   - `app\Virgo Studio.exe` exists
   - `.venv\Scripts\python.exe` exists
   - `assets\soundfonts\AetherStudio_GM_Starter.sf2` exists
   - `assets\voicebanks\Chiaki\dsconfig.yaml` exists (unless `-SkipVoicebank` was passed)
   - Run `npm.cmd run test:python` to confirm DSP, vocal, export, and live MCP sync tests pass.

---

## 3. Connecting Your AI Agent to Virgo Studio via MCP

Virgo Studio ships a built-in **Model Context Protocol (MCP)** stdio server at `python/mcp_server.py`.

### MCP Client Configuration

Add this entry to your MCP client config (replace `<PATH_TO_REPO>` with the cloned folder path, e.g., `C:/Users/you/Documents/Project-Virgo-Studio`):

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
- Every MCP tool call in `python/mcp_server.py` routes to the live server (`_call_live_or_local`), pushing updates immediately to the open Virgo Studio UI (green **MCP LIVE** badge in the top bar) with Undo/Redo support.
- If the desktop UI is closed, MCP tools still work headlessly against local project state.

---

## 4. Available MCP Tools (`python/mcp_server.py`)

### Project & Transport
- `create_project`, `load_project`, `save_project`, `get_project_state`
- `set_transport` (BPM, time signature, key, scale, loop range)

### Tracks, Instruments & SoundFonts
- `add_track`, `delete_track`, `set_track_instrument`, `list_presets`
- `set_synth_params` (sculpt oscillator, filter, envelope, LFO, FM/wavetable params)
- `load_sample_or_sf2` (load `.sf2` SoundFonts, drum kits, or WAV samples)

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
- `create_vocaloid_line` (CHiAKi Neural DiffSinger EN/JA/TR synthesis + fallback vocal engines)
- `apply_autotune`, `apply_voice_changer`, `set_vocal_fx_chain`
- `import_audio`, `list_sfx_library`, `add_sfx_to_timeline`

### Rendering & Export
- `render_preview` (renders mix preview + calibrated LUFS & 6-band spectral analysis)
- `export_song` (master WAV/FLAC/MP3 + bus stems with loudness targeting)
- `export_daw_project` (`.virgodaw`, `.dawproject`, `.mid` export)

### Optional Vault Memory (Disabled by Default)
- `vault_search_music_memory`, `vault_save_preset_or_recipe`, `vault_log_song_session`
  *(Active only if the user sets the `PARTHENOS_VAULT` environment variable.)*

---

## 5. Development & Contribution Guardrails

- **Branding:** Always use **Virgo Studio** (`VIRGO STUDIO`) for all user-facing UI, docs, and executables. Keep internal storage keys (`virgo_daw_*`), `.virgodaw` file extensions, and npm package name (`virgo-daw`) backward-compatible.
- **Encoding:** Write UTF-8 **without BOM** on JSON/TS/Python files, and keep PowerShell `.ps1` scripts pure ASCII so Windows PowerShell 5.1 never hits encoding parser errors.
- **PowerShell commands:** Prefer `npm.cmd` / `npx.cmd` in PowerShell scripts to avoid execution-policy errors on `npm.ps1`.
- **Never commit secrets or user data:** `.virgo-secrets.json`, `.env`, `projects/`, `exports/`, and downloaded runtime assets (`assets/voicebanks/`, `assets/samples/`, `assets/sfx/`, `assets/soundfonts/*.sf2`) are gitignored and must remain untracked.
- **Verify before pushing:**
  ```powershell
  npm.cmd run typecheck
  npm.cmd run build
  npm.cmd run test:python
  ```
- **Rebuild the native Windows binary after UI/Electron edits:**
  ```powershell
  npm.cmd run build
  powershell -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1
  ```
