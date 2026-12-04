# Setup & Installation Guide — Virgo Studio

Everything you need to install, configure, update, and troubleshoot **Virgo Studio** on Windows 10/11.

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
   - Synthesize **8 studio WAV drum kits** and `AetherStudio_GM_Starter.sf2` locally.
   - Download the official **CHiAKi Neural DiffSinger voicebank** (~490 MB) from Hugging Face (`chiakic/chiaki-diffsinger`) into `assets/voicebanks/Chiaki/`.
   - Fetch or build CC0 **Versilian Studios Orchestral SoundFonts** (`Virgo_Real_Medieval_Orchestra.sf2` & `Virgo_Dark_Gothic_Orchestra.sf2`).
5. Builds the Vite renderer and Electron main process (`npm.cmd run build`).
6. Packages the native taskbar-pinnable `app\Virgo Studio.exe` and creates a **Virgo Studio** Desktop shortcut.

### Setup Flags

| Flag | Effect |
| --- | --- |
| `-SkipVoicebank` | Skips downloading the ~490 MB CHiAKi DiffSinger voicebank (install later with `npm.cmd run setup:extras`). |
| `-SkipOrchestra` | Skips downloading/building the orchestral SoundFonts. |
| `-SkipExtras` | Skips all extras (kits, voicebank, SoundFonts). |
| `-NoExe` | Skips building `app\Virgo Studio.exe` and shortcuts (run with `npm.cmd start` or `npm.cmd run dev` instead). |
| `-NoLaunch` | Finishes setup without auto-launching Virgo Studio. |
| `-RegisterFileType` | Registers `.virgodaw` project files to open directly in Virgo Studio. |
| `-ForceExtras` | Forces re-downloading and rebuilding all extras. |

---

## 3. Manual / Step-by-Step Setup (Alternative)

```powershell
# 1. Python environment
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r python\requirements.txt

# 2. Node.js dependencies
npm.cmd install

# 3. Download & build extras (drum kits, CHiAKi voicebank, SoundFonts)
npm.cmd run setup:extras

# 4. Build frontend + Electron + native Virgo Studio.exe
npm.cmd run build
powershell -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1
```

---

## 4. Connecting an AI Agent (MCP)

Virgo Studio includes a built-in MCP server (`python/mcp_server.py`) so AI agents can compose, synthesize vocals, mix, and control the DAW live. See [AGENTS.md](AGENTS.md#3-connecting-your-ai-agent-to-virgo-studio-via-mcp) for the copy-paste MCP config JSON and full tool reference.

---

## 5. Optional Configuration

- **ElevenLabs Cloud Vocals:** Open **Vocal Studio → Settings** inside Virgo Studio and enter your own API key. It is stored locally in `.virgo-secrets.json` (gitignored and never included in exports). See `.virgo-secrets.example.json`.
- **Custom SoundFonts (`.sf2`):** Drop any `.sf2` file into `assets/soundfonts/`.
- **Custom SFX:** Drop `.wav`, `.mp3`, `.ogg`, `.flac`, or `.m4a` files into `assets/sfx/`.
- **Parthenos Brain (Optional):** Disabled by default. Set the `PARTHENOS_VAULT` environment variable to your vault folder if you want to enable vault memory sync.

---

## 6. Updating Virgo Studio

To pull the latest version and rebuild incrementally (preserving `.venv`, downloaded voicebanks, SoundFonts, secrets, and your `projects/` folder):

```powershell
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\update.ps1
```

---

## 7. Troubleshooting

- **PowerShell script execution policy blocks `npm`:** Use `npm.cmd` and `npx.cmd` instead of `npm`/`npx`, or launch installers with `powershell -ExecutionPolicy Bypass -File .\setup.ps1`.
- **Windows UAC prompts during `winget`:** Click **Yes** when prompted so prerequisite installation completes.
- **`onnxruntime-directml` install fails:** `setup.ps1` automatically falls back to standard CPU `onnxruntime`. CHiAKi DiffSinger still works on CPU.
- **No sound / silent playback:** Make sure your Windows default audio output device is active, then press Play (Electron automatically checks and recovers the Python audio backend on wake/reconnect).
- **CHiAKi download interrupted:** Simply re-run `npm.cmd run setup:extras` — already-installed assets are skipped and only missing ones are fetched.
- **Verify health with tests:** Run `npm.cmd run test:python` to verify the DSP, vocal, export, and live MCP sync engines.
