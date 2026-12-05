<p align="center">
  <img src="docs/assets/virgo-studio-hero.jpg" alt="Virgo Studio — Free Open-Source Music Studio for Windows" width="100%" />
</p>

<h1 align="center">Virgo Studio</h1>

<p align="center">
  <strong>A free, open-source music studio for Windows.</strong><br />
  Make beats, write melodies, synthesize singing vocals, design synced lyric videos, and collaborate live with AI — all in one app.
</p>

<p align="center">
  <a href="https://github.com/aikayaest/Project-Virgo-Studio/releases"><img src="https://img.shields.io/badge/release-v2.0.1%20Alpha-f59e0b?style=flat-square&logo=github" alt="Release v2.0.1 Alpha" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT%20(Free)-facc15?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20Only-38bdf8?style=flat-square&logo=windows" alt="Windows 10/11 Only" />
</p>

<p align="center">
  <a href="#download--get-started">Download</a> ·
  <a href="#four-integrated-studio-modes">Studio Modes</a> ·
  <a href="#ai-co-production-editable-not-black-box">AI Co-Production</a> ·
  <a href="#sounds-plugins--interoperability">Sounds &amp; Plugins</a> ·
  <a href="#for-developers--ai-agents">Developers &amp; AI Agents</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/assets/virgo-studio-showcase.png" alt="Virgo Studio v2.0.1 — Pro Studio with Starlight Horizon Demo Session" width="100%" />
</p>

> [!WARNING]
> **Early Alpha — Heavy Active Development**
> Virgo Studio is a very young project under heavy active development. While its workflows are feature-ready, **it is not finished, battle-tested, or production-stable.** Many features have only been tested in isolation — **bugs, rough edges, and breaking changes are expected.** Do not trust it with irreplaceable or mission-critical projects; always work on **copies** and back up your stems/MIDI.

---

## Current Status, Limitations & Disclaimers

We want to be upfront about where Virgo Studio stands today so you know what to expect:

- **Feature-Ready ≠ Stable:** Most v2 features (Pro Studio, Vocal Studio, Visualizer Studio, isolated plugins, AI Producer, MCP) are implemented and working, but many have only been verified in isolation rather than across long, complex real-world sessions. Expect bugs and please report anything you hit via GitHub Issues (Settings → Diagnostics & Logs includes a 1-click sanitized Bug Report Bundle).
- **Use Copies, Not Irreplaceable Originals:** Because the project is young and evolving quickly, avoid putting critical client or album masters exclusively in Virgo Studio. Work on copies and export backups regularly.
- **Windows Only (No macOS or Linux Planned):** Virgo Studio is built specifically around Windows 10/11 (64-bit) APIs (WASAPI audio, WebView2, Win32 plugin windows, Windows named pipes, Windows Credential Manager). There is **no foreseeable macOS or Linux support** planned.
- **Plugin & Audio Driver Scope:** Supports modern **64-bit CLAP and VST3** plugins over WASAPI Shared/Exclusive. Legacy 32-bit plugins, VST2, Audio Units (AU), and Steinberg's proprietary ASIO SDK are not supported in order to stay 100% MIT. Third-party plugin compatibility is still maturing.
- **External DAW Imports (`.als` / `.flp` / `.dawproject`):** Best-effort clean-room importers. MIDI, clips, tempo, and structure transfer over, while proprietary DAW-specific instruments/effects cannot be replicated 1:1 (dropped devices are listed on import).
- **Windows SmartScreen Prompt:** Installers are Ed25519-signed for in-app updates, but not yet Authenticode code-signed, so Windows Defender SmartScreen may display an *"Unknown publisher"* warning on first launch.
- **Local Neural Singing Speed:** Local DiffSinger ONNX synthesis runs fastest on an NVIDIA GPU (CUDA 12). CPU-only synthesis works, but takes noticeably longer on first render before phrases are cached.

---

## Why Virgo Studio?

Most music software forces a trade-off: traditional DAWs bury beginners under dense menus, while prompt-only AI music generators spit out flat audio files where you can't fix a single note or instrument.

**Virgo Studio bridges both worlds.** It is a full multi-track desktop DAW inspired by the familiar workflows of beloved DAWs and creative apps — welcoming enough to jam on in your first 5 minutes, deep enough to mix and master full songs with 64-bit plugins and curved automation, and built from the ground up so AI can edit real tracks, notes, vocals, and mixes alongside you with single-click `Ctrl+Z` undo.

---

## Four Integrated Studio Modes

Every project gives you four connected modes in the top bar — move smoothly from a rough chord idea to a mastered track and finished music video without leaving the app.

### 1. Play Mode — Jam Without Music Theory
Designed for instant inspiration and beginners:
- **Live Drum Pads (`1–8`):** Tap beats on your keyboard or mouse with built-in drum kits.
- **Scale-Locked Piano & 7-Chord Picker:** Pick a key and scale so every note you play sounds musical, and drop rich chord progressions with a single click.
- **Seamless Handoff:** Your sketch auto-saves as you switch modes, and exports directly into Pro Studio with **Append** or **Replace** control.

### 2. Pro Studio — Full Multi-Track Production
A fast, customizable workspace that adapts to how you work:
- **Modular Docks & 6 Layout Presets:** Switch instantly between *Default Studio*, *Sound Design*, *Beatmaker*, *Vocal Booth*, *Mixing*, and *Minimal* layouts. Collapse, resize, split-stack, or float panels into separate windows, lock your dock layout, and keep common editing tools at hand on the **Quick-Tools Rail**.
- **Arrangement Timeline:** Direct-object clip dragging, marquee multi-select, **Section Markers**, **Time-Range Operations** (*Insert Silence*, *Ripple Delete*, *Duplicate Range*), **Compound Clips** with an inline sub-timeline editor, graphical **Tempo & Time-Signature Maps**, **Inline Take Lanes** with automatic equal-power crossfades and swipe-comp flattening, and **1-Click Track Freeze** to save CPU.
- **Piano Roll Pro:** Marquee multi-note editing, **Ghost Notes** from other tracks, **Fold Modes** (*All / Scale / Used*), **Legato** & **Strum** tools, bottom **Velocity + MIDI CC Lanes** (*Sustain CC64*, *Expression CC11*, *Mod CC1*), and **30-second Retrospective Capture MIDI** so you never lose an improvised take.
- **Curved Universal Automation:** Right-click any mixer fader, pan, send, synth knob, insert FX parameter, or CLAP/VST3 plugin parameter to automate it with smooth `-1..+1` tension curves and draggable midpoint handles.
- **Console Mixer & Mix Doctor:** Full channel strips, track grouping (group mute/solo and `Alt+Click` exclusive solo), send/bus FX with external sidechain compression, and a calibrated **Mix Analyzer + Auto-Fix Mix Doctor** to measure loudness (LUFS), true peak, and 6-band tonal balance.

### 3. Vocal Studio — Local Neural Singing Without a Microphone
Write expressive vocal lines directly inside your song — 100% free and offline:
- **Interactive Vocal Note & Syllable Canvas:** Draw vocal notes, drag pitch and timing, double-click to type lyrics inline (with `Enter`/`Tab` auto-advance), and inspect live Pitch + Vibrato curves.
- **Local DiffSinger ONNX Singing:** Synthesizes realistic vocals locally on your GPU or CPU (auto-detecting NVIDIA CUDA 12, DirectML, or CPU) with an automatic SHA-256 phrase cache so unchanged lines render instantaneously.
- **Expression, Harmonies & Polish:** Dial in vibrato depth/rate, breathiness, gender/formant, and brightness; generate **1-Click Diatonic Harmonies & 4-Part Choir Stacks**; and refine vocals with built-in Auto-Tune, spectral denoiser, vocal FX chains, and 38 voice changer presets.
- **Direct Routing:** Audition in place, **Save to Sound Library**, or **Send to Pro Studio** directly into your active session.

### 4. Visualizer Studio — Turn Your Song Into a Music Video
Create ready-to-share lyric videos and audio-reactive visuals right from your DAW session:
- **Reactive WebGL Shader Scenes:** Built-in high-DPI animated scenes (including painterly *Winter Forest & Cabin*, *Virgo Constellation*, rain, and meteor scenes) driven by 64-band per-bus audio physics, plus support for **custom sandboxed visual scenes**.
- **Kinetic Lyrics & Timing:** Choose from **26+ fonts** (or import your own custom fonts), **12 word-level and whole-line lyric animation engines**, a word-by-word timing fine-tuner, live **Tap-to-Sync**, and a visual **Beat Timeline**.
- **Direct MP4 Export:** Render your finished music video straight to **MP4** synced to your song's master mix.

---

## AI Co-Production (Editable, Not Black-Box)

Virgo Studio gives you two ways to co-produce with AI while keeping 100% creative ownership:

1. **In-App AI Producer (Dry/Wet Sandbox):** Docked in the right sidebar (or popped out as a window), powered by the **Built-in Offline Producer** (no API key needed), **Local Ollama**, or your own **OpenAI API key** (stored securely in Windows Credential Manager). Every AI suggestion runs inside a safe sandbox that renders before/after **Dry & Wet audio previews** with loudness and note-count diff cards — click **Apply** (1 `Ctrl+Z` undo step) or **Discard** for instant rollback.
2. **External AI Agents via MCP:** Connect **Claude Code, Antigravity, Codex, Cursor**, or any MCP-capable agent directly to your running Virgo Studio window. Your agent can inspect your tracks, write chords/melodies/drums, tweak synth & mixer settings, configure Visualizer scenes, and run multi-step atomic transactions — all gated by an in-app **Allow / Deny** consent prompt.

---

## Sounds, Plugins & Interoperability

- **Crash-Isolated 64-bit CLAP & VST3 Plugins:** Load third-party instruments and effects inside isolated worker processes (`ByBinary`, `ByVendor`, or `PerInstance` grouping) with a 24-hour crash-quarantine scanner, native floating plugin editor windows, and **automatic `< 1.5 s` crash recovery** so a misbehaving plugin never crashes your session.
- **Built-In Instruments & Custom Libraries:** Includes a 23-archetype synthesizer, SoundFont 2 (`.sf2`) player, drum kits, and starter voicebank — plus 1-click import for your own `.sf2` SoundFonts, WAV/MP3/FLAC drum kits, DiffSinger/OpenUtau `.zip` voicebanks, and portable full-track **Track Presets**.
- **Import From Other DAWs:** Open projects from **`.dawproject`**, **Standard MIDI (`.mid`)**, **Ableton Live (`.als`)**, and **FL Studio (`.flp`)** with clear reports for any third-party devices.
- **Home Hub & Themes:** Manage sessions from a full-screen **Home** gallery with custom Cover Art, Scratch Pad notes, Custom Templates, a 30-day auto-expiring Trashcan, plain-English hover tooltips, interactive Spotlight tutorials, a searchable **Beginner's Guide**, and **6 Studio Themes** (*Cosmic Temple*, *Botanical Sanctuary*, *Neon Mythwave*, *Alabaster Light*, *Carbon Gray*, *Pitch Black*).
- **Export Formats:** Export 16/24/32-bit **WAV**, lossless **FLAC**, **320 kbps MP3**, individual bus stems, **`.mid`**, **`.dawproject`**, portable **`.virgodaw`** archives, or **MP4** visualizer videos.

---

## Download & Get Started

1. Download the latest Windows installer (`.exe` or `.msi`) from **[GitHub Releases](https://github.com/aikayaest/Project-Virgo-Studio/releases)**.
2. Run the installer and launch **Virgo Studio**.
3. Open a starter template from **Home** or switch to **Play Mode** to start jamming right away.

Automatic signed in-app updates keep Virgo Studio current without touching your projects, custom sounds, voicebanks, or settings.

### Essential Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Fuzzy Command Palette |
| `Tab` / `Alt+B` | Switch Pro Studio ↔ Play Mode / Toggle Left Browser Rail |
| `Space` / `Home` / `L` | Play-Pause / Jump to Bar 1 / Toggle Loop |
| `F5` / `F6` / `F7` / `F9` | Arrangement / Floating Channel Rack / Piano Roll / Mixer |
| `B` / `Ctrl+Scroll` | Select ↔ Clip Paint Brush / Cursor-Anchored Horizontal Zoom |
| `Ctrl+Z` / `Ctrl+Y` / `F1` | Undo / Redo (including AI & MCP edits) / Beginner's Guide |

---

## For Developers & AI Agents

> Technical reference for contributors, CLI automation, and AI agent integration. See **[AGENTS.md](AGENTS.md)** for the full agent playbook and **[SETUP.md](SETUP.md)** for detailed build flags and troubleshooting.

### Architecture Overview
Virgo Studio v2 is a **100% MIT**, **14-crate Rust workspace** (`unsafe_code = "forbid"`) paired with a **Tauri v2** native desktop shell and **React 19 / TypeScript** UI:

- **Audio & DSP:** Real-time **WASAPI Shared & Exclusive** audio (`virgo-engine`), unified live = offline `GraphRenderer` (`virgo-media`), PolyBLEP synth + `rustysynth` SF2 + WSOLA time-stretch + sidechain FX + lead-based PDC + BS.1770-4 LUFS analyzer (`virgo-dsp`), and `ort` v2 DiffSinger ONNX synthesis (`virgo-vocals`).
- **Out-of-Process Plugin Hosting:** Lock-free shared-memory audio rings + Postcard control pipes (`virgo-ipc`), parallel quarantine scanner & crash supervisor (`virgo-plugins`), and 64-bit `clack-host` CLAP + `vst3` worker (`virgo-plugin-host`).
- **Split-Folder Projects & History:** Projects save atomically as human- and agent-readable `MySong.virgo/` folders (`project.json`, `tracks/`, `clips/`, `automation/`, content-addressed `assets/blobs/<sha256>.bin`, `problems.txt` diagnostics, and `.virgo/history.sqlite` WAL revision history) with live filesystem hot-reload (`virgo-project`).
- **Unified Command Engine & Named-Pipe MCP:** Every UI, CLI, and MCP edit routes through **61 typed commands** in `virgo-session` with optimistic concurrency (`expected_revision`), scoped agent permissions (`read_only`, `mix_only`, `selected_track`, `full_arrangement`), atomic transactions, and a local Windows named-pipe MCP server (`virgo-mcp` + `virgo-cli`, zero open TCP ports).

### Connect an AI Agent via MCP
Add `virgo-cli.exe` to your MCP client config (using forward slashes):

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

**Using Claude Code, Antigravity, Codex, or Cursor?** Paste this prompt to let your agent set up and connect Virgo Studio for you:

```text
Inspect https://github.com/aikayaest/Project-Virgo-Studio (start with README.md and AGENTS.md).
1. Explain what Virgo Studio is and what I can build with it.
2. Install it on Windows via setup.ps1 -NoLaunch (or check my existing install).
3. Wire its named-pipe MCP server (`app/virgo-cli.exe mcp --attach`) into my MCP config, and ask if I want to connect a local Markdown/Obsidian Vault folder too.
4. Run `cargo test --workspace` and `npm.cmd run typecheck` to verify, then tell me how to launch Virgo Studio.
```

### Build From Source (Windows 10/11)
Requires **Git**, **Rust (stable MSVC)**, and **Node.js 18+ LTS**:

```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

Optional setup flags: `-SkipVoicebank`, `-SkipOrchestra`, `-NoLaunch`, `-RegisterFileType` (see [SETUP.md](SETUP.md)). Update later with `.\update.ps1`.

---

## License & Credits

- **Virgo Studio:** [MIT License](LICENSE) — 100% clean-room Rust + TypeScript (see [NOTICE](NOTICE) for optional starter asset licenses).
- **AI Development Partner:** Built with assistance from **Google Antigravity**.
- **Optional Starter Assets:** [CHiAKi DiffSinger](https://huggingface.co/chiakic/chiaki-diffsinger) (`"Vocal: Chiaki"`, `chiaki_vocoder` Apache 2.0), Versilian Studios CC0 Orchestra ([VSCO-2-CE](https://github.com/sgossner/VSCO-2-CE) / [VCSL](https://github.com/sgossner/VCSL)), and [Arianna's Violin](https://musical-artifacts.com/artifacts/1253) (CC0).
