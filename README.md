<p align="center">
  <img src="docs/assets/virgo-studio-hero.jpg" alt="Virgo Studio — Agent-Native Desktop DAW" width="100%" />
</p>

<p align="center">
  <strong>An open-source, agent-native desktop Digital Audio Workstation (DAW) for Windows.</strong><br />
  Beginner-friendly out of the box. Fast, tactile Pro Studio for producers. Live-controllable by AI agents via MCP.
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-2.0.1-4ade80?style=flat-square&logo=github" alt="Version 2.0.1" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-facc15?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-38bdf8?style=flat-square&logo=windows" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/plugins-Isolated%20CLAP%20%2B%20VST3-ec4899?style=flat-square" alt="Isolated CLAP + VST3" />
  <img src="https://img.shields.io/badge/MCP-Named%20Pipe%20%2B%20Atomic%20Tx-a78bfa?style=flat-square" alt="MCP Native" />
  <img src="https://img.shields.io/badge/shell-Rust%20%2B%20Tauri%20v2-fb923c?style=flat-square&logo=rust" alt="Rust + Tauri v2" />
</p>

<p align="center">
  <a href="#what-makes-virgo-studio-different">Why Virgo Studio</a> ·
  <a href="#send-this-repo-to-your-ai-agent">AI Agent Setup Prompt</a> ·
  <a href="#quick-install-windows">Quick Install</a> ·
  <a href="#adding-your-own-sounds-instruments-kits--voicebanks">Custom Sounds</a> ·
  <a href="SETUP.md">Setup Guide</a> ·
  <a href="AGENTS.md">Agent Handbook</a> ·
  <a href="CHANGELOG.md">Update Log</a>
</p>

---

## What Makes Virgo Studio Different?

- **Unlike traditional desktop DAWs** that bury beginners under complex routing and lock automation behind closed binaries, Virgo Studio starts you with **Play Mode** (instant pads, chords, scales, drum kits, and a built-in **Beginner's Guide & interactive Spotlight Walkthrough tutorials**) and lets you switch into a full multi-track **Pro Studio** with one keypress (`Tab`).
- **Unlike prompt-only AI music generators** that spit out a flat, uneditable audio file where you cannot fix a single note or instrument, Virgo Studio is a **real multi-track DAW**. Every drum hit, MIDI note, synth knob, vocal line, volume fader, and FX chain stays 100% editable by *you* or your AI agent — live in real time, with full `Ctrl+Z` undo.
- **Built for Human + AI Co-Production:** Connect any MCP-capable agent via `virgo-cli mcp --attach` over a **local Windows named pipe** (zero open TCP ports, interactive in-app Allow/Deny consent, atomic transactions with 1-click `Ctrl+Z` undo), edit split-folder `MySong.virgo/` JSON files live with `problems.txt` validation, and optionally connect any local **Markdown / Obsidian Vault** so your agent remembers your favorite synth recipes and song notes across sessions.

> **Virgo Studio v2.0 (100% MIT · Pure Rust · Zero Python · Zero Electron):** Powered by a native **Tauri v2** shell, **WASAPI Shared/Exclusive** real-time audio engine (`virgo-engine`), **process-isolated 64-bit CLAP & VST3 plugin hosting** (`virgo-plugin-host` + `virgo-plugins`) with `< 1.5 s` crash auto-recovery, pure-Rust **DiffSinger ONNX** neural singing (`virgo-vocals`), **Multi-Take Swipe Comping** & **Dynamic Tempo/Meter Maps**, external project import (**`.dawproject` / `.mid` / `.als` / `.flp`**), split-folder live projects with SQLite WAL history, an in-app **AI Producer Dry/Wet Sandbox**, and zero-TCP **named-pipe MCP**.

### Inspirations

Virgo Studio draws workflow inspiration from four beloved creative tools:
- **FL Studio** — full-screen focus views (`F5`/`F6`/`F7`/`F9`), tactile Piano Roll (last-note-length memory, right-click-drag erase, Ghost Notes), floating Channel Rack, and click-and-drag pattern painting.
- **Ableton Live** — clean split-screen arrangement + bottom editor dock and clip-centric live jamming.
- **CapCut** — intuitive right-side clip properties inspector (speed, reverse, fades, and 1-click voice changer presets).
- **OpenUtau / DiffSinger** — open, local neural singing synthesis supporting community voicebanks in multiple languages.

<p align="center">
  <img src="docs/assets/virgo-studio-showcase.png" alt="Virgo Studio Pro Studio Interface — Demo Session" width="100%" />
</p>

---

## Send This Repo to Your AI Agent

Using **Claude Code, Antigravity, Codex, Cursor**, or another MCP-capable AI agent? Paste this prompt into your agent chat — it will explain Virgo Studio clearly, install everything, wire up MCP, and run a verification test for you:

```text
Inspect https://github.com/aikayaest/Project-Virgo-Studio (start with README.md and AGENTS.md).
1. Briefly explain what Virgo Studio is and what it can do.
2. Clone and install it for me on Windows using setup.ps1 -NoLaunch.
3. Connect its built-in Rust named-pipe MCP server (`app/virgo-cli.exe mcp --attach`) to my MCP config, and ask me if I want to connect a local Markdown/Obsidian Vault folder too.
4. Run `cargo test --workspace` and `npm.cmd run typecheck` to verify everything works, and tell me how to launch Virgo Studio.
```

See [AGENTS.md](AGENTS.md) for the complete automated agent playbook, named-pipe MCP JSON snippet, and Unified Command Engine reference.

---

## What's Inside

| Area | Highlights |
| --- | --- |
| **Beginner-Friendly Learning** | Built-in searchable **Beginner's Guide & Music Basics**, interactive **Spotlight Walkthrough tutorials**, a live **20-Minute First Song Mission** tracker, and **Play Mode** for zero-theory jamming. |
| **Isolated 64-bit CLAP & VST3 Hosting** | Out-of-process `virgo-plugin-host.exe` workers over lock-free shared memory (`ByBinary` / `ByVendor` / `PerInstance`), parallel 24h crash-quarantine scanning, Win32 floating plugin editors, SHA-256 preset blobs, and **< 1.5 s crash auto-recovery** without dropping the DAW. |
| **In-App AI Producer (Dry/Wet Sandbox)** | Run **Built-in Offline Producer**, **Local Ollama**, or **BYOK OpenAI** (Windows DPAPI key) inside an atomic transaction with Dry/Wet audio auditioning, LUFS/Peak/Notes diff cards, and 1-click **Apply (1 Undo Step)** or **Discard (Rollback)**. |
| **FL-Inspired Pro Studio** | Switch seamlessly between Split View and full-screen focus canvases (`F5` Arrangement, `F6` floating Channel Rack, `F7` Piano Roll, `F9` Mixer), cursor-anchored `Ctrl+Scroll` zoom, and smooth ruler edge auto-scroll. |
| **Multi-Take Comping & Dynamic Tempo Map** | Non-destructive **Take Lanes** with equal-power 10 ms crossfade swipe-comp flattening to 24-bit WAV, plus step/ramp **Tempo Maps** and **Time-Signature Maps**. |
| **External DAW Project Import** | Import sessions directly from **`.dawproject` v1.0**, **`.mid` SMF**, **Ableton Live `.als`**, and **FL Studio `.flp`** with clear dropped-device warning reports. |
| **Piano Roll & Pattern Painting** | Last-used note length memory, drag-to-move notes, right-click/drag erase, **Ghost Notes** from other MIDI tracks, and **Clip Paint Brush (`B`)** with **Linked Patterns** + **Make Unique**. |
| **Track Grouping & A/B Switching** | Group tracks (e.g., Lead + Harmony + Choir) for 1-click **Group Mute**, **Group Solo**, **`Alt+Click` Exclusive Solo**, and lane collapse. |
| **Local Neural Singing & Vocal Studio** | Pure-Rust **DiffSinger ONNX** singing (`ort` v2 CUDA 12 / DirectML / CPU, EN/JA/TR/25+ languages), **1-Click Diatonic Harmony & 4-Part SATB Choir Stacks**, Auto-Tune, STFT Wiener Denoiser, 39 Voice Changers, Vocal FX Chain, and optional ElevenLabs TTS. |
| **Bring Your Own Sounds** | Load **64-bit CLAP/VST3 plugins**, import **`.sf2` SoundFonts**, **WAV/MP3/FLAC drum kits**, and **DiffSinger/OpenUtau `.zip` voicebanks** — manually in the UI or by asking your AI agent. |
| **6 Studio Themes** | 3 signature Virgo themes (*Cosmic Temple*, *Botanical Sanctuary*, *Neon Mythwave*) + 3 clean monochrome themes (*Alabaster Light*, *Carbon Gray*, *Pitch Black*), keeping track & clip colors customizable. |
| **Mix Analyzer & Mastering Export** | Real-time WASAPI Shared/Exclusive metering, calibrated BS.1770-4 LUFS / 4× True Peak / 6-band spectral diagnostics, 1-click Auto-Fix Mix Doctor, and 24-bit WAV / FLAC / 320 kbps MP3 / bus stems / `.mid` / `.dawproject` / `.virgodaw` export. |
| **Live Named-Pipe MCP + Markdown Vault** | Pure-Rust **Unified Command Engine** (`virgo-session`), zero-TCP local Windows named-pipe MCP (`virgo-cli mcp --attach`) with interactive Allow/Deny consent & atomic transactions, split-folder `MySong.virgo/` live reload, and optional **Vault** integration for any local Markdown / Obsidian folder (`VIRGO_VAULT`). |
| **Built-In Update Alerts & Log** | Displays an `UPDATE READY` badge beside Settings and a startup summary popup when a new release drops, plus an in-app **Update Log** ([CHANGELOG.md](CHANGELOG.md)). |

---

## Adding Your Own Sounds (Instruments, Kits & Voicebanks)

You are never limited to the starter pack — add your own libraries anytime:

- **Manually in the App:**
  - **Custom Instruments (`.sf2`):** Select any `Real Inst (SF2)` track → click **`Import .sf2`** in the Instrument Inspector (or drop `.sf2` files into `assets/soundfonts/`).
  - **Custom Drum Kits:** Select any `Drums` track → click **`Import Kit`** and pick your `.wav`/`.mp3`/`.flac` one-shots (or drop a folder into `assets/samples/kits/<kit-name>/`).
  - **Custom Vocaloids / Voicebanks:** Open **Vocal Studio** → click **`Import Voicebank (.zip)`** to install any DiffSinger / OpenUtau voicebank (or drop a folder into `assets/voicebanks/<name>/`).
- **By Asking Your AI Agent:**
  - Just point your agent to any `.sf2` file, drum sample folder, or voicebank `.zip`/folder — it can call `import_custom_instrument`, `import_custom_drum_kit`, `import_custom_voicebank`, and `list_custom_assets` via MCP!

---

## Connect Your Own Vault (Optional)

Want Virgo Studio and your AI agent to remember your favorite synth patches, vocal chains, and song notes across sessions?
- Open the **Vault** button in the top-right bar of Pro Studio and paste the path to **any local Markdown or Obsidian vault folder** (or set the `VIRGO_VAULT` environment variable, or ask your agent to call `connect_vault`).
- Recipes and Song Hubs are saved as clean Markdown notes with embedded JSON blocks under `<your-vault>/virgo-studio/`. Notes marked `visibility: private` are strictly ignored.

---

## Quick Install (Windows)

### Prerequisites
- **Windows 10 / 11 (64-bit)** (with built-in Edge WebView2)
- **Git** (`winget install Git.Git`)
- **Rust (stable MSVC)** (`winget install Rustlang.Rustup` + VS Build Tools C++ workload)
- **Node.js 18+ LTS** (`winget install OpenJS.NodeJS.LTS`) — *(zero Python or `.venv` required!)*

### One-Command Setup

```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

`setup.ps1` installs frontend packages, compiles the 100% pure-Rust + Tauri v2 binaries (`app\Virgo Studio.exe`, `app\virgo-cli.exe`, and `app\virgo-plugin-host.exe`), bundles optional MIT `onnxruntime.dll` if present in `runtime\onnxruntime\`, and creates a **Virgo Studio** Desktop shortcut.

<details>
<summary><strong>Setup flags & fast incremental updater</strong></summary>

```powershell
# Skip the ~490 MB starter voicebank download (add later via: npm.cmd run setup:extras)
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipVoicebank

# Skip starter orchestral SoundFonts for a lighter initial setup
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipOrchestra

# Headless install (ideal for scripts & AI agents)
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch

# Register .virgodaw file association in Windows Explorer
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -RegisterFileType

# Fast incremental update later (preserves projects, custom sounds, voicebanks & secrets)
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
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo (including live AI/MCP edits) |
| `F1` / `Ctrl+,` | Open Beginner's Guidebook / Studio Settings & Keybind Customizer |

---

## Project Structure

```text
Project-Virgo-Studio/
├── crates/               # 100% Pure-Rust workspace crates (MIT, Zero Python)
│   ├── virgo-model/      # Schema v2 ProjectState, Tempo/Meter Maps, Take Lanes, PluginSlot, presets, theory
│   ├── virgo-project/    # Split-folder MySong.virgo/, atomic I/O, SHA-256 blobs, SQLite WAL history, watcher
│   ├── virgo-session/    # Unified typed command engine, atomic tx, permissions, Markdown Vault & safe assets
│   ├── virgo-mcp/        # Zero-TCP local Windows named-pipe bridge & JSON-RPC 2.0 stdio MCP server
│   ├── virgo-dsp/        # PolyBLEP 23-archetype synth, rustysynth SF2, WSOLA stretch, FX+sidechain, Auto-Tune/Voice Changer, BS.1770 LUFS + Mix Doctor
│   ├── virgo-media/      # Unified live=offline GraphRenderer, Take Comp flattener, symphonia decode, WAV/FLAC/320k MP3 encode, .mid/.dawproject/.virgodaw & ElevenLabs TTS
│   ├── virgo-engine/     # WASAPI Shared/Exclusive real-time audio, lock-free rtrb bridge, atomic MeterBank, WinMM MIDI & disk-streaming recorder
│   ├── virgo-vocals/     # Pure-Rust DiffSinger ONNX singing engine (ort v2 CUDA/DirectML/CPU), EN/JA/TR G2P, SHA-256 cache, multi-voicebank & harmony stacks
│   ├── virgo-ipc/        # Lock-free shared-memory audio ring + Postcard control frames for out-of-process plugins
│   ├── virgo-plugins/    # Parallel 24h quarantine CLAP/VST3 scanner, isolation supervisor, hang watchdog & <1.5 s crash recovery
│   └── virgo-interop/    # Clean-room .dawproject, .mid, Ableton .als & FL Studio .flp importers with dropped-device warnings
├── apps/
│   ├── virgo-desktop/    # Native Tauri v2 shell (Virgo Studio.exe), OS Credential Manager, AI Producer, Plugin & Comp IPC
│   ├── virgo-cli/        # Headless CLI & MCP attach client (inspect, commands, migrate, render, analyze, devices, voicebanks, plugin, import, mcp)
│   └── virgo-plugin-host/# Out-of-process 64-bit CLAP (clack-host) + VST3 (vst3) worker with Win32 floating HWND editor
├── src/                  # React 19 + TypeScript UI, decoupled 60Hz playback store
├── scripts/              # Native release packager (build-exe.ps1) & file-type registration
├── assets/               # App icon, runtime SoundFonts, drum kits & voicebanks (gitignored)
├── docs/assets/          # README hero banner & demo screenshot
├── LICENSE & NOTICE      # 100% MIT License + optional starter asset attributions
├── CHANGELOG.md          # Full version update log (also viewable in-app)
├── setup.ps1             # One-command Windows installer (Zero Python)
├── update.ps1            # Fast incremental updater
├── SETUP.md              # Detailed setup, flags & troubleshooting
└── AGENTS.md             # AI Agent & MCP integration handbook
```

---

## Credits & Licenses

- **Virgo Studio:** [MIT License](LICENSE) (see [NOTICE](NOTICE) for optional starter voicebank and CC0 SoundFont attributions).
- **Starter CHiAKi DiffSinger Voicebank (Optional):** Downloaded from [chiakic/chiaki-diffsinger](https://huggingface.co/chiakic/chiaki-diffsinger) ([chiaki.ch](https://chiaki.ch)). Please credit `"Vocal: Chiaki"` in released works and follow the included `terms.txt` (`chiaki_vocoder` is Apache 2.0).
- **Starter Orchestral SoundFonts (Optional):** Built from CC0 1.0 Public Domain recordings by Versilian Studios ([VSCO-2-CE](https://github.com/sgossner/VSCO-2-CE) & [VCSL](https://github.com/sgossner/VCSL)).
- **Arianna's Violin (Optional):** CC0 Public Domain by Arianna Cunningham ([Musical Artifacts](https://musical-artifacts.com/artifacts/1253)).
