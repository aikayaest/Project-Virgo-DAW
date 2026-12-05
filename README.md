<p align="center">
  <img src="docs/assets/virgo-studio-hero.jpg" alt="Virgo Studio — Free Open-Source Music Studio for Windows" width="100%" />
</p>

<h1 align="center">Virgo Studio</h1>

<p align="center">
  <strong>A free, open-source music studio for Windows.</strong><br />
  Make beats, write melodies, synthesize singing vocals, design synced lyric videos, and collaborate live with AI — all in one app.
</p>

<p align="center">
  <a href="https://github.com/aikayaest/Project-Virgo-Studio/releases"><img src="https://img.shields.io/badge/download-v2.0.1-4ade80?style=flat-square&logo=github" alt="Download v2.0.1" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT%20(Free)-facc15?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-38bdf8?style=flat-square&logo=windows" alt="Windows 10/11" />
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#what-you-can-make">What You Can Make</a> ·
  <a href="#key-features">Features</a> ·
  <a href="#for-developers--ai-agents">Developers &amp; AI Agents</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/assets/virgo-studio-showcase.png" alt="Virgo Studio v2.0.1 — Pro Studio with Starlight Horizon Demo Session" width="100%" />
</p>

---

## What You Can Make

Whether you've never touched a DAW before or you've been producing for years, Virgo Studio gives you four connected workspaces inside one project:

- **Play Mode — Jam Without Music Theory:** Tap out beats on live drum pads (`1–8`), play scale-locked melodies that never hit a wrong note, and drop full chord progressions with one click. When you like what you hear, send it straight into Pro Studio.
- **Pro Studio — Full Multi-Track Production:** Arrange instruments, vocals, and drums on a fast, customizable timeline. Shape notes in the Piano Roll, sculpt your sound with built-in synths, SoundFonts, effects, and your favorite 64-bit plugins, and balance everything in the Console Mixer.
- **Vocal Studio — Sing Without a Microphone:** Draw a melody, type your lyrics, and generate expressive local AI singing vocals with live pitch and vibrato curves, voice controls, and 1-click multi-part harmonies — completely free and offline.
- **Visualizer Studio — Turn Songs Into Music Videos:** Pair your track with reactive animated scenes, custom fonts, kinetic lyric animations, and live **Tap-to-Sync** timing, then export a ready-to-share **MP4** video directly from your song.

---

## Key Features

- **Familiar & Beginner-Friendly by Design:** Inspired by the workflows of beloved DAWs and creative apps so switching feels natural and first-time musicians never feel lost — with a clean **Home** hub, **6 workspace layout presets** (*Default Studio*, *Sound Design*, *Beatmaker*, *Vocal Booth*, *Mixing*, *Minimal*), customizable collapsible/floating docks, plain-English hover tooltips with shortcuts, interactive walkthroughs, a searchable **Beginner's Guide**, and 6 studio themes (*Cosmic Temple*, *Botanical Sanctuary*, *Neon Mythwave*, *Alabaster Light*, *Carbon Gray*, *Pitch Black*).
- **Real Editable Tracks (Not Black-Box AI):** Use the built-in **AI Producer** to brainstorm chords, drums, arrangements, or mix polish — preview before/after audio, then keep or undo everything in one click. Every single note and knob stays 100% yours to edit.
- **Bring Your Own Sounds & Plugins:** Load your own **64-bit CLAP & VST3 plugins** (crash-isolated so a bad plugin never crashes your song), import **`.sf2` SoundFonts**, custom drum kits, and community DiffSinger voicebanks, or import existing projects from **`.dawproject`**, **`.mid`**, **Ableton `.als`**, and **FL Studio `.flp`**.
- **Pro Tools When You're Ready:** Curved automation on any knob or fader, section markers, tempo & time-signature maps, compound clips, multi-take vocal comping, 1-click track freeze, track presets, and a built-in **Mix Doctor** to check loudness and clean up your mix.
- **Export Anywhere:** Export studio-quality **WAV**, **FLAC**, **320 kbps MP3**, individual track stems, MIDI, `.dawproject`, or **MP4** lyric videos.

---

## Download

1. Go to **[GitHub Releases](https://github.com/aikayaest/Project-Virgo-Studio/releases)** and download the latest Windows installer (`.exe` or `.msi`).
2. Run the installer and open **Virgo Studio**.
3. Start in **Play Mode** to jam right away, or open a starter template from **Home**.

Automatic in-app updates keep you up to date without ever touching your projects, custom sounds, or voicebanks.

### Handy Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Quick Search / Command Palette |
| `Tab` | Switch between **Pro Studio** and **Play Mode** |
| `Space` / `Home` / `L` | Play-Pause / Jump to Bar 1 / Loop |
| `F5` / `F6` / `F7` / `F9` | Arrangement / Channel Rack / Piano Roll / Mixer |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo (including AI edits) |
| `F1` | Open the Beginner's Guide |

---

## For Developers & AI Agents

> Technical overview for contributors, power users, and MCP agent workflows. See **[AGENTS.md](AGENTS.md)** and **[SETUP.md](SETUP.md)** for full documentation.

### Architecture
- **Core:** Native Rust + Tauri v2 desktop shell + React 19 / TypeScript UI (100% MIT licensed).
- **Audio & Plugins:** Real-time WASAPI Shared/Exclusive audio engine, unified live/offline DSP graph, out-of-process 64-bit CLAP & VST3 plugin hosting (`virgo-plugin-host.exe`) over lock-free shared memory with `< 1.5 s` crash auto-recovery, and local DiffSinger ONNX synthesis (`CUDA 12` / `DirectML` / `CPU`).
- **Project Format:** Human- and agent-readable split-folder workspaces (`MySong.virgo/`) with live hot-reload, content-addressed blobs, `problems.txt` validation, and SQLite revision history.

### Live AI Agent Control (MCP)
Virgo Studio ships a local Windows **named-pipe MCP server** (`app/virgo-cli.exe`, zero open TCP ports) with interactive in-app Allow/Deny consent, **61 typed commands** exposed through **8 compact meta-tools**, atomic multi-step transactions (1 `Ctrl+Z` undo step), and optional Markdown/Obsidian Vault memory (`VIRGO_VAULT`).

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

### Build From Source (Windows 10/11)
Requires **Git**, **Rust (stable MSVC)**, and **Node.js 18+ LTS**:

```powershell
git clone https://github.com/aikayaest/Project-Virgo-Studio.git
cd Project-Virgo-Studio
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

Use `-SkipVoicebank`, `-SkipOrchestra`, `-NoLaunch`, or `-RegisterFileType` as needed (see [SETUP.md](SETUP.md)), and run `.\update.ps1` for incremental updates.

---

## License & Credits

- **Virgo Studio:** [MIT License](LICENSE) (see [NOTICE](NOTICE) for optional starter asset attributions).
- **Optional Starter Assets:** [CHiAKi DiffSinger](https://huggingface.co/chiakic/chiaki-diffsinger) (`"Vocal: Chiaki"`, `chiaki_vocoder` Apache 2.0), Versilian Studios CC0 Orchestra ([VSCO-2-CE](https://github.com/sgossner/VSCO-2-CE) / [VCSL](https://github.com/sgossner/VCSL)), and [Arianna's Violin](https://musical-artifacts.com/artifacts/1253) (CC0).
