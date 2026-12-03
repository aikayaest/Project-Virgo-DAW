# Virgo DAW

An open-source, agent-native desktop Digital Audio Workstation (DAW) for Windows — built with React, Electron, Web Audio, a Python DSP & Neural Singing backend, and full MCP control for AI agents.

- **Full Setup & Troubleshooting Guide:** [SETUP.md](SETUP.md)
- **AI Agent & MCP Control Guide:** [AGENTS.md](AGENTS.md)

## Features

- **Play Mode & Pro Studio** — Switch between beginner-friendly mix-and-match building blocks (8 studio WAV drum kits, 13 scales, 23 synth archetypes) and full multi-track arrangement, Piano Roll, Mixer, and FX racks.
- **Built-in Neural Singing (CHiAKi DiffSinger)** — Local ONNX singing synthesis supporting English, Japanese, Turkish, and 25+ languages via `onnxruntime-directml` (GPU) or CPU.
- **Conservatory Orchestral SoundFonts** — Native pure-Python & Web Audio SoundFont 2 (`.sf2`) engine with CC0 Versilian Studios orchestral instruments.
- **Mix Analyzer, Auto-Fix & Mastering Export** — Real-time metering, loudness analysis (LUFS / True Peak), and WAV / `.virgodaw` project export.
- **Interactive Spotlight Walkthroughs & Themes** — Guided tours for Play Mode & Pro Studio plus 3 live-switchable studio themes.
- **MCP Live Integration** — Built-in Model Context Protocol server (`python/mcp_server.py`) for AI-assisted composition and mixing.

---

## Quick Install (Windows — One Command)

### Prerequisites
- **Windows 10 / 11 (64-bit)**
- **Node.js 18+** (`winget install OpenJS.NodeJS.LTS`)
- **Python 3.11+** (`winget install Python.Python.3.12`)
- **Git** (`winget install Git.Git`)

### Install & Launch

```powershell
git clone https://github.com/aikayaest/Project-Virgo-DAW.git
cd Project-Virgo-DAW
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

That's it! `setup.ps1` automatically:
1. Creates a local Python `.venv` and installs all DSP / ONNX dependencies (`python/requirements.txt`).
2. Installs Node.js & Electron dependencies (`npm install`).
3. Synthesizes the **8 WAV Drum Kits** and **Starter GM SoundFont** locally.
4. Downloads the official **CHiAKi Neural DiffSinger voicebank** (~490 MB) from Hugging Face (`chiakic/chiaki-diffsinger`).
5. Fetches or builds the **CC0 Versilian Studios Orchestral SoundFonts** (`Virgo_Real_Medieval_Orchestra.sf2` & `Virgo_Dark_Gothic_Orchestra.sf2`).
6. Compiles the renderer & Electron app, builds native `app\Virgo DAW.exe`, and creates a **Desktop shortcut** (`Virgo DAW`).

### Setup Options

```powershell
# Skip downloading the ~490 MB CHiAKi voicebank (you can add it later with: npm run setup:extras)
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipVoicebank

# Skip orchestral SoundFonts for a faster initial install
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipOrchestra

# Install without launching at the end
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch

# Also register .virgodaw project file association in Windows
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -RegisterFileType
```

---

## Optional Integrations

- **ElevenLabs Cloud Vocals (Optional):** Enter your own API key in **Vocal Studio → Settings** inside the app. Keys are saved locally in `.virgo-secrets.json` (gitignored and never exported in `.virgodaw` files).
- **Custom SoundFonts & SFX:** Drop any `.sf2` into `assets/soundfonts/` or `.wav/.mp3/.ogg/.flac` into `assets/sfx/` and they appear automatically in Virgo DAW.
- **Parthenos Brain (Optional):** Disabled by default. Set the `PARTHENOS_VAULT` environment variable to your local Parthenos Brain vault path if you want to enable vault memory integration.

---

## Development

```powershell
# Run in live-reload dev mode (Vite + Electron)
npm run dev

# Type-check frontend & Electron
npm run typecheck

# Run Python DSP & backend tests
npm run test:python

# Re-download / rebuild extras anytime
npm run setup:extras
```

---

## Credits & Licenses

- **Virgo DAW:** Licensed under the [MIT License](LICENSE).
- **CHiAKi DiffSinger Voicebank:** Downloaded directly from [chiakic/chiaki-diffsinger](https://huggingface.co/chiakic/chiaki-diffsinger) ([chiaki.ch](https://chiaki.ch)). Please credit `"Vocal: Chiaki"` in released works and follow the included `terms.txt` (`chiaki_vocoder` is Apache 2.0).
- **Orchestral SoundFonts:** Built from CC0 1.0 Public Domain recordings by Versilian Studios ([VSCO-2-CE](https://github.com/sgossner/VSCO-2-CE) & [VCSL](https://github.com/sgossner/VCSL)).
- **Arianna's Violin (Optional):** CC0 Public Domain by Arianna Cunningham ([Musical Artifacts](https://musical-artifacts.com/artifacts/1253)).
