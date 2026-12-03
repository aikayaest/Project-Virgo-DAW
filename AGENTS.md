# AGENTS.md — AI Agent Guide for Virgo DAW

**Virgo DAW** is an **agent-native desktop DAW**. AI coding and creative agents (Antigravity, Claude Code, Codex, Cursor, etc.) can install Virgo DAW, compose full multi-track songs, synthesize CHiAKi DiffSinger vocals, sculpt synth patches, mix/master with loudness telemetry, and sync every edit live into the desktop UI over WebSockets + MCP.

---

## 1. Automated Installation (Windows)

When asked to install Virgo DAW on a user's Windows 10/11 machine:

1. **Check & install prerequisites** (if missing):
   ```powershell
   winget install Git.Git
   winget install OpenJS.NodeJS.LTS
   winget install Python.Python.3.12
   ```
2. **Clone and run the one-command installer** (use `-NoLaunch` if running headless):
   ```powershell
   git clone https://github.com/aikayaest/Project-Virgo-DAW.git
   cd Project-Virgo-DAW
   powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch
   ```
   Optional flags:
   - `-SkipVoicebank` — skips the ~490 MB CHiAKi DiffSinger download (can be added later via `npm run setup:extras`).
   - `-SkipOrchestra` — skips downloading/building the CC0 Versilian Studios orchestral SoundFonts.
   - `-RegisterFileType` — registers `.virgodaw` file association in Windows.

3. **Verify the installation** before reporting done:
   - `app\Virgo DAW.exe` exists
   - `.venv\Scripts\python.exe` exists
   - `assets\soundfonts\AetherStudio_GM_Starter.sf2` exists
   - `assets\voicebanks\Chiaki\dsconfig.yaml` exists (unless `-SkipVoicebank` was passed)
   - Run `npm run test:python` to confirm DSP, vocal, export, and MCP sync tests pass.

---

## 2. Connecting Your AI Agent to Virgo DAW via MCP

Virgo DAW ships a built-in **Model Context Protocol (MCP)** stdio server at `python/mcp_server.py`.

### MCP Client Configuration

Add this entry to your MCP client config (replace `<PATH_TO_REPO>` with the cloned folder path, e.g. `C:/Users/you/Documents/Project-Virgo-DAW`):

```json
{
  "mcpServers": {
    "virgo-daw": {
      "command": "<PATH_TO_REPO>/.venv/Scripts/python.exe",
      "args": ["<PATH_TO_REPO>/python/mcp_server.py"],
      "cwd": "<PATH_TO_REPO>"
    }
  }
}
```

### Live UI Sync Architecture

- When the user launches `app\Virgo DAW.exe` (or `npm run dev`), Electron automatically starts the FastAPI + WebSocket state server at `http://127.0.0.1:8765`.
- Every MCP tool call in `python/mcp_server.py` routes to the live state server (`_call_live_or_local`), so tracks, MIDI clips, chords, vocals, mixer settings, and FX appear **instantly in real time** inside the open Virgo DAW window (green **MCP LIVE** indicator in the top bar).
- If the desktop window isn't open, MCP tools still work headlessly against the local project state.

---

## 3. Available MCP Tools (`python/mcp_server.py`)

### Project & Transport
- `create_project`, `load_project`, `save_project`, `get_project_state`
- `set_transport` (BPM, time signature, key, scale, loop range)

### Tracks, Instruments & SoundFonts
- `add_track`, `delete_track`, `set_track_instrument`, `list_presets`
- `set_synth_params` (sculpt synth parameters)
- `load_sample_or_sf2` (load `.sf2` SoundFonts, drum kits, or WAV samples)

### Composition, MIDI & Drums
- `write_midi_notes`, `edit_midi_notes`, `clear_midi_region`
- `generate_chord_progression`, `humanize_midi`
- `set_step_pattern` (drum step sequencer)
- `bounce_midi_clip_to_audio`

### Mixing, FX & Automation
- `set_mixer_channel` (volume, pan, mute, solo, bus routing)
- `add_or_update_fx` (EQ, compressor, reverb, delay, saturation, etc.)
- `set_automation_curve`
- `auto_fix_mix` (automatic mix doctor with single-step undo)

### Vocals, DiffSinger & Audio/SFX
- `create_vocaloid_line` (CHiAKi Neural DiffSinger EN/JA/TR singing synthesis + fallback vocal engines)
- `apply_autotune`, `apply_voice_changer`, `set_vocal_fx_chain`
- `import_audio`, `list_sfx_library`, `add_sfx_to_timeline`

### Rendering & Export
- `render_preview` (renders mix preview + calibrated LUFS & 6-band spectral analysis)
- `export_song` (master WAV/FLAC/MP3 + bus stems with loudness targeting)
- `export_daw_project` (`.virgodaw` and external DAW project export)

### Optional Vault Memory (Disabled by Default)
- `vault_search_music_memory`, `vault_save_preset_or_recipe`, `vault_log_song_session`
  (Only active if the user explicitly sets the `PARTHENOS_VAULT` environment variable.)

---

## 4. Development & Contribution Guardrails

- **Never commit secrets or user data:** `.virgo-secrets.json`, `.env`, `projects/`, `exports/`, and downloaded assets (`assets/voicebanks/`, `assets/samples/`, `assets/soundfonts/*.sf2`) are gitignored and must remain untracked.
- **Type-check & test before pushing:**
  ```powershell
  npm run typecheck
  npm run test:python
  ```
- **Rebuilding the native Windows binary after UI/Electron edits:**
  ```powershell
  npm run build
  powershell -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1
  ```
