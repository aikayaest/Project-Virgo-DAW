<p align="center">
  <img src="docs/assets/virgo-studio-hero.jpg" alt="Virgo Studio — Agent-Native Desktop DAW" width="100%" />
</p>

<h1 align="center">Virgo Studio</h1>

<p align="center">
  <strong>The open-source, agent-native desktop DAW for Windows.</strong><br />
  Pure-Rust audio engine. Isolated 64-bit CLAP &amp; VST3 plugins. Local neural singing. Built-in WebGL music visualizer. Live AI co-production over local named-pipe MCP.
</p>

<p align="center">
  <a href="https://github.com/aikayaest/Project-Virgo-Studio/releases"><img src="https://img.shields.io/badge/release-v2.0.1-4ade80?style=flat-square&logo=github" alt="Release v2.0.1" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-facc15?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-38bdf8?style=flat-square&logo=windows" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/core-Pure%20Rust%20%2B%20Tauri%20v2-fb923c?style=flat-square&logo=rust" alt="Pure Rust + Tauri v2" />
  <img src="https://img.shields.io/badge/plugins-Isolated%20CLAP%20%2B%20VST3-ec4899?style=flat-square" alt="Isolated CLAP + VST3" />
  <img src="https://img.shields.io/badge/MCP-Named%20Pipe%20%2B%20Atomic%20Tx-a78bfa?style=flat-square" alt="Named-Pipe MCP" />
</p>

<p align="center">
  <a href="#download--install">Download</a> ·
  <a href="#four-modes-one-session">Studio Modes</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#ai-agent--mcp-integration">AI &amp; MCP</a> ·
  <a href="AGENTS.md">Agent Handbook</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/assets/virgo-studio-showcase.png" alt="Virgo Studio v2.0.1 — Pro Studio with Starlight Horizon Demo Session" width="100%" />
</p>

---

## Why Virgo Studio

- **Real Multi-Track DAW, Zero Black Boxes:** Every drum hit, MIDI note, synth parameter, automation curve, vocal phrase, and mixer channel stays 100% editable — by you or your AI agent — with unified `Ctrl+Z` undo and live = offline bit-accurate rendering.
- **100% Pure Rust & MIT (Zero Python, Zero Electron):** Built on a 14-crate Rust workspace (`unsafe_code = "forbid"`), native Tauri v2 desktop shell, allocation-free WASAPI Shared/Exclusive audio, and out-of-process 64-bit CLAP/VST3 plugin workers with `< 1.5 s` crash auto-recovery.
- **Agent-Native by Architecture:** Projects live as human- and agent-readable split folders (`MySong.virgo/`) with live hot-reload, SQLite WAL revision history, and a zero-TCP local Windows named-pipe MCP server (`virgo-cli mcp --attach`) gated by interactive Allow/Deny consent.

---

## Four Modes, One Session

Switch seamlessly across the entire production pipeline — from first chord idea to finished music video — without leaving your project:

| Mode | Purpose |
| --- | --- |
| **Pro Studio** | Modular collapsible/floating dock DAW with Arrangement, Piano Roll Pro, Step Sequencer, Console Mixer, Track Presets, Curved Universal Automation, Compound Clips, Take Lanes, Track Freeze, and a docked AI Producer sidebar. |
| **Play Mode** | Instant musical sketchpad with Live Drum Pads (`1–8`), scale-locked Piano, 7-Chord Picker, auto-persisted sketches, and 1-click Append/Replace export straight into Pro Studio. |
| **Vocal Studio** | Native Piano-Roll Vocal Note & Syllable Canvas with live Pitch + Vibrato curves, local **DiffSinger ONNX** singing (`CUDA 12` / `DirectML` / `CPU`), expression sliders, and 1-click Diatonic Harmony & 4-Part Choir stacks. |
| **Visualizer Studio** | Resizable NLE music video studio with pure-GLSL HiDPI shader scenes, 64-band per-bus audio physics, 26+ fonts + custom font import, 12 word/line kinetic lyric engines, live **Tap-to-Sync**, visual Beat Timeline, custom sandboxed scenes, and **MP4 export**. |

---

## Capabilities

| Subsystem | What's Built In |
| --- | --- |
| **Real-Time Audio & DSP** | WASAPI Shared/Exclusive (`virgo-engine`), 23-archetype PolyBLEP synth, SoundFont 2 (`.sf2`), WSOLA time-stretch, sidechain FX + lead-based PDC, native WinMM MIDI input, and latency-compensated 24-bit WAV recording with count-in. |
| **Isolated 64-bit CLAP & VST3** | Out-of-process `virgo-plugin-host.exe` workers over lock-free shared memory (`ByBinary` / `ByVendor` / `PerInstance`), 24h crash-quarantine parallel scanner, native Win32 floating editors, SHA-256 preset blobs, and `< 1.5 s` crash recovery. |
| **Arrangement & Piano Roll Pro** | Direct-object drag & marquee multi-select, Section Markers, Time-Range ops (Insert Silence / Ripple Delete / Duplicate), graphical Tempo & Meter Maps, Compound Clips, Inline Take Lanes with equal-power crossfades, 1-click Track Freeze, Piano Roll Fold/Legato/Strum, MIDI CC lanes, and 30 s Retrospective Capture. |
| **Curved Universal Automation** | `-1..+1` tension curves with draggable midpoints across Volume, Pan, Filter, Sends, Synth params, Insert FX, and CLAP/VST3 plugin parameters — right-click any control to automate. |
| **In-App AI Producer** | Transactional Dry/Wet sandbox (**Offline Built-in**, **Local Ollama**, or **BYOK OpenAI** stored in Windows DPAPI Credential Manager) with before/after audio auditioning, LUFS/Peak/Notes diff cards, and 1-click Apply or Rollback. |
| **Home Hub & Project Management** | Deduplicated session gallery with custom Cover Art, Scratch Pad notes, Custom Templates, portable full-track Presets, 30-day auto-expiring Trashcan, and 6 studio themes (*Cosmic Temple*, *Botanical Sanctuary*, *Neon Mythwave*, *Alabaster Light*, *Carbon Gray*, *Pitch Black*). |
| **Import, Mix Doctor & Export** | Import `.dawproject`, `.mid`, Ableton `.als`, and FL Studio `.flp`. Calibrated ITU-R BS.1770-4 LUFS / 4× True Peak / 6-band Mix Analyzer + Auto-Fix Mix Doctor. Export 24-bit WAV, FLAC, 320 kbps MP3, bus stems, `.mid`, `.dawproject`, `.virgodaw`, or Visualizer MP4. |
| **Signed Auto-Updater & Diagnostics** | Ed25519-signed Windows updates via GitHub Releases, single-instance guard, rolling disk logs, panic crash backtraces, and 1-click sanitized Bug Report Bundle export. |

---

## Download & Install

### Option 1 — Signed Windows Installer (Recommended)
Download the latest **NSIS (`.exe`)** or **MSI (`.msi`)** installer from **[GitHub Releases](https://github.com/aikayaest/Project-Virgo-Studio/releases)**. Includes automatic Ed25519-signed in-app updates.

### Option 2 — Build from Source (Windows 10/11)
Requires **Git**, **Rust (stable MSVC)**, and **Node.js 18+ LTS** *(no Python required)*:

```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

Pass `-SkipVoicebank`, `-SkipOrchestra`, `-NoLaunch`, or `-RegisterFileType` as needed (see [SETUP.md](SETUP.md)). Update later with `.\update.ps1` — projects, custom `.sf2`/kits/voicebanks, and secrets are always preserved.

---

## AI Agent & MCP Integration

Virgo Studio exposes **61 typed commands** through **8 compact MCP meta-tools** (`project_inspect`, `command_list`, `command_run`, `command_tx_run`, `tx_begin/commit/rollback`, `history_list`) over a **zero-TCP local Windows named pipe** with atomic multi-step transactions and optional local Markdown/Obsidian Vault memory (`VIRGO_VAULT`).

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

**Using Claude Code, Antigravity, Codex, or Cursor?** Paste this prompt to have your agent set up and connect Virgo Studio automatically:

```text
Inspect https://github.com/aikayaest/Project-Virgo-Studio (start with README.md and AGENTS.md).
1. Install it on Windows via setup.ps1 -NoLaunch (or check my existing install).
2. Wire its named-pipe MCP server (`app/virgo-cli.exe mcp --attach`) into my MCP config.
3. Run `cargo test --workspace` and `npm.cmd run typecheck` to verify, then tell me how to launch Virgo Studio.
```

See **[AGENTS.md](AGENTS.md)** for the full agent playbook, command families, and co-production workflow.

---

## Essential Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Fuzzy Command Palette |
| `Tab` / `Alt+B` | Switch Pro Studio ↔ Play Mode / Toggle Left Browser Rail |
| `F5` / `F6` / `F7` / `F9` | Arrangement / Floating Channel Rack / Piano Roll / Mixer |
| `Space` / `Home` / `L` | Play-Pause / Bar 1 / Toggle Loop |
| `B` / `Ctrl+Scroll` | Select ↔ Paint Brush / Cursor-Anchored Horizontal Zoom |
| `Ctrl+Z` / `Ctrl+Y` / `F1` | Undo / Redo (including AI & MCP edits) / Guidebook |

---

## License & Credits

- **Virgo Studio:** [MIT License](LICENSE) — 100% clean-room Rust + TypeScript (see [NOTICE](NOTICE) for optional starter asset licenses).
- **Optional Starter Assets:** [CHiAKi DiffSinger](https://huggingface.co/chiakic/chiaki-diffsinger) (`"Vocal: Chiaki"`, `chiaki_vocoder` Apache 2.0), Versilian Studios CC0 Orchestra ([VSCO-2-CE](https://github.com/sgossner/VSCO-2-CE) / [VCSL](https://github.com/sgossner/VCSL)), and [Arianna's Violin](https://musical-artifacts.com/artifacts/1253) (CC0).
