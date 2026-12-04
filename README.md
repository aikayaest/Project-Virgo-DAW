<p align="center">
  <img src="docs/assets/virgo-studio-hero.jpg" alt="Virgo Studio — Agent-Native Desktop DAW" width="100%" />
</p>

<p align="center">
  <strong>An open-source, agent-native desktop Digital Audio Workstation (DAW) for Windows.</strong><br />
  Play-ready for beginners. Fast, FL-inspired Pro Studio for producers. Live-controllable by AI agents via MCP.
</p>

<p align="center">
  <a href="https://github.com/aikayaest/Project-Virgo-Studio/releases"><img src="https://img.shields.io/badge/version-1.9.0-4ade80?style=flat-square&logo=github" alt="Version 1.9.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-facc15?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-38bdf8?style=flat-square&logo=windows" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/MCP-30%2B%20Live%20Tools-a78bfa?style=flat-square" alt="MCP Native" />
  <img src="https://img.shields.io/badge/Vocals-CHiAKi%20DiffSinger-f472b6?style=flat-square" alt="CHiAKi DiffSinger" />
</p>

<p align="center">
  <a href="#quick-install-windows">Quick Install</a> ·
  <a href="#for-ai-agents-paste-this-repo-to-your-agent">For AI Agents</a> ·
  <a href="#whats-inside">Features</a> ·
  <a href="SETUP.md">Full Setup Guide</a> ·
  <a href="AGENTS.md">Agent & MCP Handbook</a>
</p>

---

## Why Virgo Studio?

Most DAWs either overwhelm newcomers with 400 menus or lock out automation behind closed binaries. **Virgo Studio** bridges both worlds:

- **Start in seconds** with **Play Mode** (instant pads, chords, 13 scales, 8 WAV drum kits, and 23 synth archetypes), then toggle straight into **Pro Studio** with one keypress (`Tab`).
- **Produce without friction** using full-screen focus toggles (`F5` Arrangement, `F6` Channel Rack, `F7` Piano Roll, `F9` Mixer), FL-style Clip Paint Brush + Ghost Notes, and 1-click **Track Grouping** for A/B vocal & mix testing.
- **Co-produce live with AI** through a built-in **Model Context Protocol (MCP)** server synced over WebSockets — your AI agent can write melodies, synthesize multilingual neural singing vocals, dial in FX chains, run calibrated LUFS mix diagnostics, and watch every edit appear live in the desktop window.

<p align="center">
  <img src="docs/assets/virgo-studio-showcase.jpg" alt="Virgo Studio Workspace — Arrangement, Piano Roll, Mixer & Live AI Sync" width="100%" />
</p>

---

## For AI Agents (Paste This Repo to Your Agent)

> **Using Claude Code, Antigravity, Codex, Cursor, or another AI coding agent?**
> Just paste this repository URL into your chat and say:
> *"Explain Virgo Studio to me, then install it and connect its MCP server."*

**Agent Fast-Path Summary:**
1. **Explain:** Read [README.md](README.md) and [AGENTS.md](AGENTS.md) for the full feature overview, architecture, and 30+ MCP tool list.
2. **Install (Windows 10/11):**
   ```powershell
   git clone https://github.com/aikayaest/Project-Virgo-Studio.git
   cd Project-Virgo-Studio
   powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch
   ```
3. **Verify:** Confirm `app\Virgo Studio.exe` and `.venv\Scripts\python.exe` exist, then run `npm.cmd run test:python`.
4. **Connect MCP:** Register `python/mcp_server.py` using the JSON snippet in [AGENTS.md](AGENTS.md#3-connecting-your-ai-agent-to-virgo-studio-via-mcp).

---

## What's Inside

| Area | Highlights |
| --- | --- |
| **Play Mode & Pro Studio** | Seamless toggle (`Tab`) between beginner-friendly jam/vibe building blocks and a full multi-track desktop DAW. |
| **FL-Inspired Speed Toggles** | Full-screen focus views (`Split` / `F5` Arrangement / `F6` floating Channel Rack / `F7` Piano Roll / `F9` Mixer), cursor-anchored `Ctrl+Scroll` zoom, and smooth ruler edge auto-scroll. |
| **Piano Roll & Pattern Painting** | Last-used note length memory, drag-to-move notes, right-click/drag erase, **Ghost Notes** from other MIDI tracks, and **Clip Paint Brush (`B`)** with **Linked Patterns** + **Make Unique**. |
| **Track Grouping & A/B Switching** | Group tracks (e.g., `JA Vocals` vs. `EN Vocals`) for 1-click **Group Mute**, **Group Solo**, **`Alt+Click` Exclusive Solo**, and lane collapse. |
| **Neural Singing & Vocal Studio** | Local **CHiAKi DiffSinger** ONNX synthesis (EN / JA / TR / 25+ languages via DirectML GPU or CPU), built-in Auto-Tune, Vocal FX Chain, Voice Changer, and optional ElevenLabs cloud TTS. |
| **Instruments & SoundFonts** | 23 synth archetypes, 8 synthesized WAV drum kits, and a native pure-Python + Web Audio **SoundFont 2 (`.sf2`)** engine with CC0 Versilian Studios orchestral libraries. |
| **Mix Analyzer & Mastering Export** | Real-time metering, calibrated LUFS / True Peak / 6-band spectral diagnostics, 1-click Auto-Fix Mix, and 24-bit WAV / FLAC / 320 kbps MP3 / bus stems / `.virgodaw` export. |
| **Live MCP Agent Sync** | FastAPI + WebSocket state server (`127.0.0.1:8765`) + 30+ MCP tools in `python/mcp_server.py` with live UI sync and single-step Undo/Redo. |

---

## Quick Install (Windows)

### Prerequisites
- **Windows 10 / 11 (64-bit)**
- **Git** (`winget install Git.Git`)
- **Node.js 18+ LTS** (`winget install OpenJS.NodeJS.LTS`)
- **Python 3.11+** (`winget install Python.Python.3.12`)

### One-Command Setup

```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

`setup.ps1` automatically creates `.venv`, installs Python + Node/Electron dependencies, generates the 8 WAV drum kits & starter GM SoundFont, downloads the **CHiAKi DiffSinger** voicebank (~490 MB) and CC0 orchestral SoundFonts, builds the app, and creates `app\Virgo Studio.exe` + a **Virgo Studio** Desktop shortcut.

<details>
<summary><strong>Useful setup flags & fast updater</strong></summary>

```powershell
# Fast install without the ~490 MB CHiAKi voicebank (add later via: npm run setup:extras)
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipVoicebank

# Skip orchestral SoundFonts for a lighter initial setup
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipOrchestra

# Headless install (great for scripts / AI agents)
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch

# Register .virgodaw project file association in Windows Explorer
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -RegisterFileType

# Fast incremental update later (preserves projects, SoundFonts, voicebanks & secrets)
powershell -ExecutionPolicy Bypass -File .\update.ps1
```

</details>

---

## Essential Shortcuts

| Shortcut | Action |
| --- | --- |
| `Tab` | Switch between **Pro Studio** and **Play Mode** |
| `F5` / `F7` / `F9` | Toggle full-screen **Arrangement** / **Piano Roll** / **Mixer** (press again for Split View) |
| `F6` | Toggle floating **Channel Rack** overlay |
| `B` | Toggle **Select** / **Clip Paint Brush** in Arrangement |
| `Space` / `Home` / `L` | Play-Pause / Return to Bar 1 / Toggle Loop |
| `Ctrl+Scroll` | Cursor-anchored horizontal zoom |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `F1` / `Ctrl+,` | Open Guidebook / Studio Settings & Keybind Customizer |

---

## Project Structure

```text
Project-Virgo-Studio/
├── src/                  # React + TypeScript UI, Web Audio engine, Zustand store
├── electron/             # Electron main process, native window & backend lifecycle
├── python/               # FastAPI live-sync server, DSP/Synth/Vocal lab, MCP server
│   └── dsp/              # Audio renderer, SF2, FX chain, Auto-Tune, DiffSinger, Mix Analyzer
├── scripts/              # Native .exe packager, extras downloader, file-type registration
├── tests/                # Pytest suite (DSP, vocals, export, mix analyzer, live MCP sync)
├── assets/               # App icons, runtime SoundFonts & voicebanks (gitignored)
├── docs/assets/          # Custom README artwork
├── setup.ps1             # One-command Windows installer
├── update.ps1            # Fast incremental updater
├── SETUP.md              # Detailed setup, options & troubleshooting
└── AGENTS.md             # AI Agent & MCP integration handbook
```

---

## Development

```powershell
# Live-reload development mode (Vite + Electron)
npm.cmd run dev

# Type-check React renderer & Electron main
npm.cmd run typecheck

# Run Python DSP, Vocal, Export & MCP test suite
npm.cmd run test:python

# Rebuild production bundle + native Virgo Studio.exe
npm.cmd run build
powershell -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1
```

---

## Optional Integrations

- **ElevenLabs Cloud Vocals (Optional):** Enter your own API key in **Vocal Studio → Settings**. Stored locally in `.virgo-secrets.json` (gitignored and never exported).
- **Custom SoundFonts & SFX:** Drop any `.sf2` into `assets/soundfonts/` or `.wav/.mp3/.ogg/.flac` into `assets/sfx/` — they appear automatically.
- **Parthenos Brain (Optional):** Disabled by default. Set `PARTHENOS_VAULT` to your local vault path to enable persistent music memory sync.

---

## Credits & Licenses

- **Virgo Studio:** [MIT License](LICENSE).
- **CHiAKi DiffSinger Voicebank:** Downloaded from [chiakic/chiaki-diffsinger](https://huggingface.co/chiakic/chiaki-diffsinger) ([chiaki.ch](https://chiaki.ch)). Please credit `"Vocal: Chiaki"` in released works and follow the included `terms.txt` (`chiaki_vocoder` is Apache 2.0).
- **Orchestral SoundFonts:** Built from CC0 1.0 Public Domain recordings by Versilian Studios ([VSCO-2-CE](https://github.com/sgossner/VSCO-2-CE) & [VCSL](https://github.com/sgossner/VCSL)).
- **Arianna's Violin (Optional):** CC0 Public Domain by Arianna Cunningham ([Musical Artifacts](https://musical-artifacts.com/artifacts/1253)).
