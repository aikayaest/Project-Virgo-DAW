# Setup & Installation Guide — Virgo Studio

Everything you need to install, customize, update, and troubleshoot **Virgo Studio** on Windows 10/11.

---

## 1. Prerequisites (Windows 10 / 11 64-bit)

Make sure these three tools are installed and available in your `PATH` (zero Python needed!):

| Tool | Minimum Version | Quick Install (`winget`) |
| --- | --- | --- |
| **Git** | Any recent | `winget install Git.Git` |
| **Rust (MSVC)** | Stable (`1.85+`) | `winget install Rustlang.Rustup` |
| **Node.js** | 18+ (LTS recommended) | `winget install OpenJS.NodeJS.LTS` |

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
1. Verifies Node.js and Rust (`cargo`) are available (zero Python or `.venv` required!).
2. Installs frontend React 19 / Tauri v2 API packages (`npm.cmd install`).
3. Builds the Vite frontend (`npm.cmd run build:renderer`) and compiles the 100% pure-Rust + Tauri v2 binaries (`Virgo Studio.exe`, `virgo-cli.exe`, and `virgo-plugin-host.exe`).
4. Packages `app\Virgo Studio.exe`, `app\virgo-cli.exe`, `app\virgo-plugin-host.exe`, any optional MIT `onnxruntime.dll` from `runtime\onnxruntime\`, and creates a **Virgo Studio** Desktop shortcut.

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
# 1. Node.js dependencies (React 19 + TypeScript + Tauri v2 API)
npm.cmd install

# 2. Build Vite frontend + 100% Pure-Rust Tauri v2 binaries (Virgo Studio.exe, virgo-cli.exe & virgo-plugin-host.exe)
powershell -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1

# 3. Optional: Package standalone NSIS (.exe) & MSI (.msi) Windows installers + Ed25519 updater signatures
npm.cmd run build:installer
```
*(If a local Ed25519 signing key exists at `%USERPROFILE%\.tauri\virgo-studio.key` or `TAURI_SIGNING_PRIVATE_KEY` is set, `build-installer.ps1` automatically signs the updater bundles and generates `.sig` files. Pushing a `v*.*.*` tag triggers `.github/workflows/release-windows.yml` to publish a signed GitHub Release with `latest.json`.)*

---

## 4. Adding Your Own Instruments, Drum Kits & Voicebanks

Virgo Studio lets you load your entire studio ecosystem natively (100% MIT, zero legacy VST2 / ASIO SDK):

- **64-bit CLAP & VST3 Plugins (Process-Isolated):** Open any track's **Instrument Inspector → Isolated CLAP / VST3 Rack** and click **Scan** (automatically scans `C:\Program Files\Common Files\CLAP` and `VST3` out-of-process with 24-hour crash quarantine and `< 1.5 s` crash auto-recovery).
- **External DAW Projects:** Click **File → Import External Project** to import **`.dawproject` v1.0**, **`.mid` SMF**, **Ableton Live `.als`**, or **FL Studio `.flp`** sessions (or run `virgo-cli import <file> <dest.virgo>`).

- **Custom SoundFonts (`.sf2`):** Click **`Import .sf2`** inside the Instrument Inspector on any `Real Inst (SF2)` track, drop `.sf2` files into `assets/soundfonts/`, or ask your AI agent to run `import_custom_instrument`.
- **Custom Drum Kits:** Click **`Import Kit`** inside the Instrument Inspector on any `Drums` track and pick your `.wav`/`.mp3`/`.flac` hits, drop a folder into `assets/samples/kits/<kit-name>/`, or ask your AI agent to run `import_custom_drum_kit`.
- **Custom Vocaloids / DiffSinger Voicebanks:** Click **`Import Voicebank (.zip)`** inside **Vocal Studio**, drop an extracted folder into `assets/voicebanks/<name>/`, or ask your AI agent to run `import_custom_voicebank`.
- **Custom SFX:** Drop `.wav`, `.mp3`, `.ogg`, `.flac`, or `.m4a` files into `assets/sfx/`.

---

## 5. Connecting an AI Agent (MCP) & Markdown Vault

- **MCP Server:** See [AGENTS.md](AGENTS.md#3-connecting-mcp--optional-markdown-vault) for the copy-paste named-pipe MCP config JSON (`app/virgo-cli.exe mcp --attach`) and Unified Command Engine reference.
- **Markdown / Obsidian Vault (Optional):** Click **Vault** in the top-right bar of Pro Studio to connect any local Markdown or Obsidian folder (or set `VIRGO_VAULT`). Notes marked `visibility: private` are strictly ignored.
- **ElevenLabs Cloud Vocals (Optional):** Enter your own API key in **Vocal Studio → Settings**. Stored securely in **Windows Credential Manager** (OS DPAPI via `keyring`, never in plaintext JSON).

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
- **No sound / silent playback:** Verify your Windows default audio output device is active, then press Play.
- **Verify health with tests:** Run `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, and `npm.cmd run typecheck` to verify the Rust core, split-folder project engine, named-pipe MCP bridge, and UI types.
