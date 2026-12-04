# Setup & Installation Guide — Virgo Studio

Everything you need to install, customize, update, and troubleshoot **Virgo Studio** on Windows 10/11.

---

## 1. Prerequisites (Windows 10 / 11 64-bit)

Make sure these three tools are installed and available in your `PATH`:

| Tool | Minimum Version | Quick Install (`winget`) |
| --- | --- | --- |
| **Git** | Any recent | `winget install Git.Git` |
| **Node.js** | 18+ (LTS recommended) | `winget install OpenJS.NodeJS.LTS` |
| **Python** | 3.11+ (3.12 recommended) | `winget install Python.Python.3.12` |

> **Tip:** After installing via `winget`, open a fresh PowerShell window so the updated `PATH` takes effect.

---

## 2. One-Command Install (Recommended)

Open PowerShell and run:

```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

### What `setup.ps1` Does Automatically
1. Verifies Node.js and Python are available.
2. Creates a local Python virtual environment (`.venv`) and installs `python/requirements.txt` (with automatic CPU `onnxruntime` fallback if DirectML isn't available).
3. Installs Node.js and Electron packages (`npm.cmd install`).
4. Runs `scripts/download_extras.py` to:
   - Synthesize **8 starter WAV drum kits** and the starter GM SoundFont locally.
   - Download the optional **CHiAKi Neural DiffSinger voicebank** (~490 MB) from Hugging Face (`chiakic/chiaki-diffsinger`) into `assets/voicebanks/Chiaki/`.
   - Fetch or build starter CC0 **Versilian Studios Orchestral SoundFonts**.
5. Builds the Vite renderer and Electron main process (`npm.cmd run build`).
6. Packages the native taskbar-pinnable `app\Virgo Studio.exe` and creates a **Virgo Studio** Desktop shortcut.

### Setup Flags

| Flag | Effect |
| --- | --- |
| `-SkipVoicebank` | Skips downloading the ~490 MB starter CHiAKi voicebank (install later with `npm.cmd run setup:extras` or import your own voicebank). |
| `-SkipOrchestra` | Skips downloading/building the starter orchestral SoundFonts. |
| `-SkipExtras` | Skips all starter extras (kits, voicebank, SoundFonts). |
| `-NoExe` | Skips building `app\Virgo Studio.exe` and shortcuts (run with `npm.cmd start` or `npm.cmd run dev` instead). |
| `-NoLaunch` | Finishes setup without auto-launching Virgo Studio. |
| `-RegisterFileType` | Registers `.virgodaw` project files to open directly in Virgo Studio. |
| `-ForceExtras` | Forces re-downloading and rebuilding all starter extras. |

---

## 3. Manual / Step-by-Step Setup (Alternative)

```powershell
# 1. Python environment
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r python\requirements.txt

# 2. Node.js dependencies
npm.cmd install

# 3. Download & build starter extras (optional)
npm.cmd run setup:extras

# 4. Build frontend + Electron + native Virgo Studio.exe
npm.cmd run build
powershell -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1
```

---

## 4. Adding Your Own Instruments, Drum Kits & Voicebanks

Virgo Studio does not require you to stick to the starter pack (note: external VST / AU / CLAP plugins are not supported yet):

- **Custom SoundFonts (`.sf2`):** Click **`Import .sf2`** inside the Instrument Inspector on any `Real Inst (SF2)` track, drop `.sf2` files into `assets/soundfonts/`, or ask your AI agent to run `import_custom_instrument`.
- **Custom Drum Kits:** Click **`Import Kit`** inside the Instrument Inspector on any `Drums` track and pick your `.wav`/`.mp3`/`.flac` hits, drop a folder into `assets/samples/kits/<kit-name>/`, or ask your AI agent to run `import_custom_drum_kit`.
- **Custom Vocaloids / DiffSinger Voicebanks:** Click **`Import Voicebank (.zip)`** inside **Vocal Studio**, drop an extracted folder into `assets/voicebanks/<name>/`, or ask your AI agent to run `import_custom_voicebank`.
- **Custom SFX:** Drop `.wav`, `.mp3`, `.ogg`, `.flac`, or `.m4a` files into `assets/sfx/`.

---

## 5. Connecting an AI Agent (MCP) & Markdown Vault

- **MCP Server:** See [AGENTS.md](AGENTS.md#3-connecting-mcp--optional-markdown-vault) for the copy-paste MCP config JSON (`python/mcp_server.py`) and 35+ tool list.
- **Markdown / Obsidian Vault (Optional):** Click **Vault** in the top-right bar of Pro Studio to connect any local Markdown or Obsidian folder (or set `VIRGO_VAULT`). Notes marked `visibility: private` are strictly ignored.
- **ElevenLabs Cloud Vocals (Optional):** Enter your own API key in **Vocal Studio → Settings**. Stored locally in `.virgo-secrets.json` (gitignored and never exported).

---

## 6. Updating Virgo Studio

Virgo Studio checks GitHub tags automatically on launch — when an update is available, you'll see an **`UPDATE READY`** badge next to Settings and a startup popup showing what's new from [CHANGELOG.md](CHANGELOG.md).

You can also update manually anytime from PowerShell (preserves `.venv`, custom sounds, voicebanks, secrets, and `projects/`):

```powershell
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\update.ps1
```

---

## 7. Troubleshooting

- **PowerShell blocks `npm` or `npx`:** Use `npm.cmd` and `npx.cmd`, or run scripts with `powershell -ExecutionPolicy Bypass -File .\setup.ps1`.
- **Windows UAC prompts during `winget`:** Click **Yes** when prompted so prerequisite installation completes.
- **`onnxruntime-directml` install fails:** `setup.ps1` automatically falls back to standard CPU `onnxruntime`. Local DiffSinger synthesis still works on CPU.
- **No sound / silent playback:** Verify your Windows default audio output device is active, then press Play (Electron automatically checks and recovers the Python audio backend on wake/reconnect).
- **Verify health with tests:** Run `npm.cmd run test:python` to verify the DSP, vocal, export, and live MCP sync engines.
