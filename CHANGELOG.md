# Virgo Studio — Update Log (Changelog)

All notable additions, improvements, and bug fixes for **Virgo Studio** are documented here.

---

## [2.0.1] - 2026-12-05

### Added
- **Complete UI Layout Redesign & Beginner-Friendly Approach:** Rebuilt the entire workspace from the ground up with thoughtful inspirations from beloved DAWs and creative tools so Virgo Studio feels immediately familiar, approachable for first-time musicians, and effortless to switch into. Highlights include a full-screen **Home** hub with starter templates, **6 Workspace Layout Presets** (*Default Studio*, *Sound Design*, *Beatmaker*, *Vocal Booth*, *Mixing*, *Minimal*), collapsible/split-stackable/floating docks with dock lock, a dedicated **Quick-Tools Rail**, universal hover tooltips showing tool names, shortcuts, and plain-English descriptions, interactive Spotlight tutorials, and a guided **Play Mode** for zero-theory jamming.
- **Native Visualizer Studio Mode (WebGL GLSL Scenes, Lyric Engines & MP4 Export):** Added a dedicated 4th native studio mode (`Pro Studio | Play Mode | Vocal Studio | Visualizer`) with resizable NLE editor layout, pure-GLSL HiDPI shader scenes (including painterly **Winter Forest & Cabin** with live snow/hearth/smoke, accurate **Virgo Constellation**, pouring rain, and uninterrupted meteors), 64-band per-bus audio physics, 26+ font grid + custom font import, 12 word/whole-line kinetic lyric engines with word-by-word timing fine-tuner, live **Tap-to-Sync**, visual **Beat Timeline**, sandboxed custom scenes, MCP tools, and direct MP4 export.
- **Native Vocal Studio Mode:** Integrated a full interactive Piano-Roll Vocal Note & Syllable Canvas directly as a native Studio Mode (`Pro Studio | Play Mode | Vocal Studio`) with live Pitch + Vibrato curves, DiffSinger ONNX voicebanks, expression sliders, diatonic harmony layering, audition player, **Save to Sound Library**, and split **Send to Pro Studio** routing.
- **5 Pro DAW Upgrades:** Added **Universal Curved Automation** (`-1..+1` tension ramps with right-click *Automate Parameter* across Mixer, Synth, FX, and CLAP/VST3 plugins), **Arrangement Pro** (marquee multi-clip selection, Section Markers, Time-Range structural ops, graphical Tempo Curve lane), **Piano Roll Pro** (marquee multi-note selection, Fold modes, Legato/Strum, Velocity + MIDI CC lanes, 30 s Retrospective Capture MIDI), **Docked Non-Blocking AI Producer Sidebar & Left Browser Plugins Tab**, and **Inline Take Lanes, Automatic Equal-Power Clip Crossfades & 1-Click Track Freeze**.
- **Modular Dock Shell, Compound Clips, Home Hub & Track Presets:** Added collapsible/split-stacking/floating docks with dock lock, direct real-object grabbing & multi-select, non-destructive **Compound Clips** with inline sub-timeline editor, full-screen **Home** hub (deduplicated sessions, 30-day auto-expiring Trashcan with confirmation modal, custom Cover Art, Duplicate Session, Scratch Pad notes, and Custom Templates), and portable single/multi-track **Presets**.
- **Modular Pro Studio DAW Architecture:** Introduced collapsible, resizable **Left Studio Browser Rail** (`Alt+B`: Instruments, Presets, SFX, Isolated CLAP/VST3 Plugins), resizable **Right Inspector** (Properties & FX, docked AI Producer, Music Vault), bottom **Studio Status Bar** with isolated 30 Hz audio telemetry & quick log access, **`Ctrl+K` Fuzzy Command Palette**, 6 one-click workspace layout presets, and a customizable **Transport Bar** with a decluttered **`+ Add Track`** menu in Arrangement.
- **Guided Groovebox + Mini-DAW Play Mode Redesign:** Redesigned Play Mode with auto-persistence across mode switches, a built-in Master Volume control, **Live Drum Pads (`1–8`)** alongside the Live Piano and 7-Chord Picker, and safe **Append vs. Replace** export into Pro Studio.
- **Persistent Crash & Bug Diagnostics System:** Added rolling disk logs (`logs/virgo-studio.log`, `logs/plugin-host.log`), Rust `std::panic` crash reports with captured stack backtraces (`logs/crash-*.log`), global React `ErrorBoundary` / `window.onerror` / `unhandledrejection` bridge, API-key redaction, and a dedicated **Settings → Diagnostics & Logs** console with live filtering, **Open Logs Folder**, and 1-click **Sanitized Bug Report Bundle** export/copy.
- **Categorized 7-Section Settings Studio:** Reorganized Settings into a clean searchable sidebar (`Audio & MIDI`, `Workspace & UI`, `Workflow & Rec`, `Keybinds`, `Appearance`, `Diagnostics & Logs`, `About & Updates`) with a native Rust WASAPI **Test Sound** chime and zero duplicate browser/desktop device pickers.
- **Premium Motion & Tactile Feedback System:** Added GPU-accelerated modal/drawer/toast/tooltip transitions, tactile hover/press feedback, unified `.studio-fader` sliders, full **Alabaster Light** theme contrast calibration, and a **Reduced Motion** accessibility toggle.

### Fixed
- **Critical Audio, Recording & Backend Stability Fixes:** Fixed WASAPI `configure` so switching to an unavailable device cleanly restores the previous audio stream instead of leaving the engine silent; wired desktop Play/Record cleanly to native WASAPI recording; fixed MIDI recording `stop_recording()` cleanup; fixed TOCTOU lost project updates during recording/plugin edits; moved AI Producer HTTP & Dry/Wet preview renders off the session mutex with rollback on failure; added Windows `CREATE_NO_WINDOW` to plugin host workers; removed hardcoded developer paths from `virgo-vocals`; bounded named-pipe IPC reads; and added UTF-8 BOM-safe vault privacy checks & zip decompression byte caps.
- **Critical Frontend & UX Bug Fixes:** Fixed Track Right-Click → Properties React `#310` hooks crash in `ClipPropertiesInspector`; fixed Blank Canvas Piano Roll React hooks crash; fixed `PlayModeView` React 19 StrictMode Undo/Redo double-pop, invalid exported `SynthParams`, note-resize click-to-delete, and modal shortcut bleed-through; fixed Arrangement `trim-left` audio `offset_beats`, MIDI note shifting, and track volume slider vs. drag-reorder conflict; fixed Step Sequencer 0-length infinite loop and Swing undo flood; fixed Tauri event-listener unmount leaks; eliminated 60 Hz TransportBar & closed Settings re-renders; and added error reporting & retry UI instead of silent fallbacks.

---

## [2.0.0] - 2026-12-04

### Added
- **Process-Isolated 64-bit CLAP & VST3 Plugin Hosting (`virgo-ipc` + `virgo-plugin-host` + `virgo-plugins`):** Clean-room, 100% MIT out-of-process plugin hosting powered by `clack-host` (CLAP) and `vst3` (VST3) over lock-free shared-memory audio rings (`memmap2`) and Postcard control pipes. Includes parallel quarantine plugin scanning (`24h` crash quarantine), configurable isolation grouping (`ByBinary` / `ByVendor` / `PerInstance`), 32-block hang watchdog, Win32 floating native plugin editor windows, SHA-256 preset chunk persistence (`assets/blobs/<sha256>.bin`), **`< 1.5 s` crash auto-recovery** without dropping DAW audio, and the new **Isolated CLAP / VST3 Rack** inside the Instrument Inspector plus `virgo-cli plugin scan|list|test-crash`.
- **Multi-Take Swipe Comping & Dynamic Tempo / Meter Maps (`virgo-model` + `virgo-media`):** Added non-destructive `TakeLane` & `CompRegion` multi-take audio comping with equal-power 10 ms crossfade flattening to 24-bit WAV (`virgo-media::comping`), plus step/ramp **Tempo Maps** (`tempo_map`) and **Time-Signature Maps** (`time_sig_map`) with exact analytical beat-to-seconds integration and a dedicated **Tempo / Meter Map & Take Comping** studio modal.
- **External DAW Project Interoperability (`virgo-interop`):** Clean-room importers for **`.dawproject` v1.0**, Standard MIDI **`.mid`**, **Ableton Live `.als`** (gzip + XML), and **FL Studio `.flp`** (binary TLV) with structured dropped-device warning reports — available via **File → Import External Project** and `virgo-cli import <file> <dest.virgo>`.
- **In-App Virgo AI Producer Workspace (Transactional Dry/Wet Sandbox):** Co-produce directly inside Virgo Studio with **Built-in Offline Producer** (zero API key), **Local Ollama**, or **BYOK OpenAI** (stored in Windows DPAPI Credential Manager). Every proposal runs inside an atomic transaction, renders before/after **Dry & Wet WAV previews** with BS.1770 LUFS / True Peak / Tracks Δ / Notes Δ diff cards, and lets you **Apply (1 `Ctrl+Z` Undo Step)** or **Discard (Instant Rollback)**.
- **Guided "First Full Song in 20 Minutes" Mission:** Interactive 5-stage progress tracker synced live to your session state (Play Mode sketch → Drums/Bass → 16-Bar Arrangement → Neural Vocal Hook → Mix Doctor & Export) with 1-click navigation jumps.
- **Native Windows Bundler, Ed25519 Signed Auto-Updater & Single-Instance Lifecycle:** Configured `tauri.conf.json` (`createUpdaterArtifacts`, Ed25519 `pubkey`, GitHub Releases `latest.json` endpoint, `.virgodaw` file association), `apps/virgo-desktop/tauri.bundle.conf.json` (bundling `virgo-cli.exe` and `virgo-plugin-host.exe` sidecars), `tauri-plugin-updater` + `tauri-plugin-process` (`virgo_install_signed_update` 1-click download/verify/install/restart), `tauri-plugin-single-instance` (focusing the running window instead of crashing with WebView2 `0x800700AA` on double-launch), deterministic `RunEvent::Exit` / `WindowEvent::Destroyed` shutdown flushing autosaves + plugin workers + WASAPI cleanly, `scripts/build-installer.ps1` (auto-signing with local key outside Git), and `.github/workflows/release-windows.yml`.
- **End-to-End Isolated Plugin Audio/MIDI Routing (`PluginSlotProcessor` + `ManagedPluginProcessor`):** Wired `track.plugin_slots` straight into `GraphRenderer` for both live WASAPI playback (`try_lock`, zero RT blocking) and deterministic offline export/analysis in `virgo-desktop` and `virgo-cli`. Includes automatic SHA-256 preset blob hydration (`hydrate_project_plugin_slots`), external `engine == "plugin"` instrument support with sample-accurate + live MIDI forwarding, cumulative plugin latency in lead-based PDC, and NaN/Inf output sanitization.
- **Full Dynamic Tempo & Time-Signature Map Playback (`CompiledTempoMap`):** Added allocation-free pre-sorted `CompiledTempoMap` with exact analytical `seconds_to_beat` inverse across step and linear ramp (accelerando/ritardando) BPM changes plus 1-based `time_sig_map` bar boundaries. Drives live RT transport (`RtCommand::SetTempoMap` with off-RT reclaim, drift-free `sample_pos -> beat_pos`, dynamic loop wrapping), `GraphRenderer` MIDI/step-sequencer/audio-clip/automation compilation, instantaneous tempo-synced FX updates, offline render durations, and multi-tempo/meter `.mid` conductor track exports.
- **Snapshot History & Rollback UI (`SnapshotHistoryPanel`):** Added a standalone SQLite WAL version-history browser inside the Project Session modal with search, source filter (`ui`/`mcp`/`cli`/`watcher`), compressed snapshot size, manual checkpoint save, and two-click undoable `history.restore`.
- **Expanded Unified Session / MCP Commands (49 Typed Commands):** Registered `tempo.set_map`, `plugin.{list,scan,load,remove,get_params,set_param,save_state}`, `comp.flatten`, `project.import_external`, `vocal.{list_voicebanks,generate_harmony}`, and `ai_producer.{propose,apply,discard}` in `virgo-session::COMMAND_SPECS` and unified live desktop & named-pipe MCP execution through a single validated dispatcher (`Session::validate_request` + `AgentPermissionMode` + `ParamType::Path`).

### Fixed
- **Live UI Freezes & Sluggishness Eliminated:** Converted all heavy Tauri IPC commands (`virgo_execute`, `virgo_check_update` with 5 s timeout, `virgo_dsp_bridge`, `virgo_get_catalog`, `virgo_audio_configure`, plugins, vocals, external imports, AI Producer) to `async` `spawn_blocking` off the main Windows GUI thread; launched initial project graph compilation asynchronously so the window opens immediately; buffered WAV decoding/encoding (`256 KB` `BufReader`/`BufWriter`, eliminating millions of per-sample `ReadFile` syscalls — **10.6× faster** project rendering); added `AudioAssetCache` (shared `Arc<StereoSampleBuffer>` for decoded/resampled audio files, rendered clips, and drum kits); replaced the O(N×lookahead) `LimiterDsp` scan with an O(1) monotonic deque; skipped rewriting byte-identical split-folder JSON files (`write_atomic_if_changed`); added 450 ms debounced background autosave + 750 ms self-write `ProjectWatcher` suppression (ending self-reload snap-back loops); skipped legacy Web Audio `syncProject`/buffer decoding and routed drum pad audition through native WASAPI in desktop mode; added `useShallow` selectors across all 20 React components that previously called bare `useDawStore()`; and added 24 ms coalescing IPC throttle + in-flight parameter preservation in `useDawStore`.
- **Zero-Dropout Lock-Free Live Mixer, Synth & FX Updates:** Added `LiveParamUpdate` (`TrackMixer`, `TrackAudible`, `MasterVolume`, zero-alloc/zero-drop `TrackSynth`, `TrackFx`, and `MasterFx` via `FxChain::update_module_rt` with off-RT `ReclaimItem` drop) and ~4 ms gain/pan smoothing so moving faders, pan, mute/solo, sends, master volume, synth knobs, or insert FX knobs updates the active WASAPI graph in place without killing ringing voices or wiping reverb tails (falling back safely to background rebuild on add/remove, sidechain routing changes, or limiter PDC toggles).

### Removed
- **Removed Obsolete v1 Python Files:** Deleted leftover `pytest.ini` and `scripts/download_extras.py` (`setup.ps1` and `update.ps1` remain as pure-Rust v2 source-build helpers).
- **SoundFont 2 (`.sf2`) & Mix Parity with v1.11.2:** Added automatic RIFF word-alignment normalizer (`normalize_sf2_for_rustysynth`) fixing odd-sized `INFO` text sub-chunks (`INAM`/`ISFT`) that caused `rustysynth` to reject Virgo's bundled orchestral `.sf2` libraries and fall back to detuned sawtooth synths; disabled double SF2 internal reverb/chorus; added v1-compatible preset fallback (`(bank, prog)` -> `prog` -> first preset); calibrated SF2 master volume (`1.55`) preserving multi-velocity sample layers; enabled hybrid MIDI+audio clip mixing on any track (e.g. vocal clips on MIDI tracks); fixed double-exponentiated `filter_cutoff` automation; calibrated drum one-shot headroom (`0.56`); ported all 23 exact v1 synth presets, 8 drum kits, and 6 vocal chain presets; and added `VIRGO_WORKSPACE_ROOT`/exe-relative auto-discovery to `virgo-cli`.

---

## [2.0.0-alpha.3] - 2026-12-04

### Added
- **Pure-Rust Real-Time Audio Core (`virgo-engine` + `virgo-dsp`):** Replaced Web Audio + Python DSP with a single allocation-free pure-Rust audio graph supporting **Windows WASAPI Shared & WASAPI Exclusive** (`wasapi` + `cpal`), lock-free `rtrb` swap/reclaim rings, atomic 60 Hz `MeterBank` (master/track peaks, live DSP CPU load %, underrun counter), **PolyBLEP band-limited 23-archetype synthesizer**, pure-Rust **SoundFont 2 (`.sf2`)** engine (`rustysynth`), **WSOLA time-stretching** (`keep_pitch`), full Track/Bus/Master FX chain with external **sidechain compression** and **lead-based PDC**, **native WinMM MIDI input** (`midir`), and **latency-compensated 24-bit WAV disk-streaming recording** with `count_in_bars`.
- **Unified Live = Offline Rendering & Pure-Rust Codecs (`virgo-media`):** Live playback and offline export share the exact same `GraphRenderer` (`< -90 dBFS` live vs. offline null test). Added pure-Rust decoding (`symphonia` + `hound`) and encoding for **WAV (16/24/32f)**, lossless **FLAC** (`flacenc`), **320 kbps MP3** (`rusty_mp3`), calibrated **ITU-R BS.1770-4 LUFS / 4× True Peak / 6-band Mix Analyzer + Auto-Fix Mix Doctor**, **`.mid`** (`midly`), **`.dawproject` v1.0** (`quick-xml`), portable **`.virgodaw`**, and pure-Rust **ElevenLabs Cloud TTS** (`ureq`).
- **Pure-Rust DiffSinger ONNX Neural Singing Engine (`virgo-vocals`) — Zero Python!** Ported the entire OpenUtau/CHiAKi DiffSinger ONNX pipeline (`linguistic`, `dur`, `pitch`, `variance`, `acoustic`, `NSF-HiFiGAN vocoder`) to **`ort` v2** with dynamic `onnxruntime.dll` loading (**CUDA 12 -> DirectML -> CPU**), warm session caching, EN/JA/TR multilingual G2P + vowel tagging, zero-loss SHA-256 `.phrase_cache/`, pure-Rust **Auto-Tune + STFT Wiener Denoiser + Voice Changer + Vocal FX Chain**, **Multi-Voicebank Manager**, and a **1-Click Diatonic Vocal Harmony & 4-Part SATB Choir Stack Generator**!
- **Native WebView2 Permission Handler:** Silently grants DAW-required permissions (`Midi`, `Microphone`, `Autoplay`, `ClipboardRead`) natively in Tauri v2 and denies unrelated browser permissions — eliminating all `http://tauri.localhost` permission popups on startup.

### Removed
- **Retired Python Backend & 3.1 GB `.venv` Runtime:** Eliminated the entire `python/` directory and Python virtual environment dependency. Virgo Studio v2 is now 100% pure Rust + React/TypeScript (MIT).

---

## [2.0.0-alpha.1] - 2026-12-04

### Added
- **Pure-Rust Core Workspace & Native Tauri v2 Shell:** Replaced the `~668 MB` Electron + Node desktop shell with a native Rust + Tauri v2 binary (`virgo-studio.exe`, ~15–20 MB) powered by Windows WebView2 and six layered Cargo crates (`virgo-model`, `virgo-project`, `virgo-session`, `virgo-mcp`, `virgo-cli`, `virgo-desktop`) compiled under `unsafe_code = "forbid"` and zero-panic lints.
- **Split-Folder Live Projects (`MySong.virgo/`) + SQLite WAL History:** Projects now save atomically into human- and agent-readable per-track/clip/automation JSON files with auto-generated `AGENTS.md`, field-accurate `problems.txt` diagnostics (`serde_path_to_error`), live filesystem hot-reload, content-addressed `assets/blobs/<sha256>.bin` storage, automatic v1 `project.json` migration, portable `.virgodaw` zip export, and persistent compressed SQLite WAL history.
- **Unified Typed Command Engine (`virgo-session`):** Every UI, CLI, and MCP mutation flows through one validated command system featuring machine-readable `ErrorCode` responses, optimistic concurrency (`expected_revision`), true atomic multi-step transactions (`tx.begin` / `tx.commit` / `tx.rollback`), scoped agent permission modes (`read_only`, `mix_only`, `selected_track`, `full_arrangement`), CI-enforced `ParamType::Path` confinement, and server-side linked-pattern (`pattern_id`) synchronization.
- **Zero-TCP Named-Pipe MCP Server & Headless CLI (`virgo-cli`):** Replaced the unauthenticated `127.0.0.1:8765` HTTP/WebSocket server with a local Windows named-pipe attach bridge (`virgo-cli mcp --attach`), interactive in-app Allow/Deny agent consent modal, 8 compact MCP meta-tools (including atomic `command_tx_run`), plus read-only `virgo-cli inspect`, `commands`, and `migrate`.
- **Windows Credential Manager Secrets & React ErrorBoundary:** Moved BYOK API keys (ElevenLabs) out of plaintext `.virgo-secrets.json` into Windows DPAPI Credential Manager (`keyring`) and wrapped the UI in a crash-recovery `ErrorBoundary`.

### Changed
- **100% MIT License & Clean-Room Architecture (`LICENSE` + `NOTICE`):** Kept Virgo Studio v2 strictly MIT-licensed with 100% original Rust/TypeScript code written from scratch, targeting modern 64-bit CLAP + VST3 plugins and Windows WASAPI Shared/Exclusive audio.

### Fixed
- **Eliminated 60–100×/s UI Re-Render Storm:** Extracted high-frequency playhead & metering ticks into a dedicated `usePlaybackStore`, stopping playback ticks from re-rendering semantic studio views and modals.
- **Real Atomic Auto-Save & Count-In Recording:** Wired Settings' `Auto-Save Session Changes` toggle to the authoritative Rust Session engine, honored `count_in_bars` during recording, fixed the recording preload desync race, eliminated cache thrashing on unrelated state syncs, and replaced hard synth voice cuts with smooth release ramps on `allNotesOff`.
- **Closed All v1 Localhost Security Leaks:** Removed wildcard CORS, unauthenticated port `8765`, `.virgo-secrets.json` file exposure, unconfined path endpoints, and zip-bomb/symlink archive hazards.

---

## [1.11.2] - 2026-12-04

### Improved
- **Redesigned Update Popup & Update Log:** Replaced raw Markdown text dumps with richly formatted release cards featuring color-coded `Added`, `Improved`, and `Fixed` badges, bold feature lead-ins, inline code chips, version jump pills, and a clean preservation safety banner.
- **Interactive Update Log Sidebar & Search:** Added a left version timeline rail (`All Releases` + clickable release pills with `Latest` / `Installed` indicators), live keyword search across all versions, and a built-in `Check Updates` button right inside the log header.

### Fixed
- **Help Menu & Modal UX:** Added the missing `Help → Update Log` and `Help → Check for Updates` menu actions, enabled `Escape` key and backdrop-click dismissal, and added inline error feedback if automatic updates cannot launch.
- **Alabaster Light Theme Contrast:** Fixed `UPDATE READY` and `Update Now` buttons rendering dark text on dark gradients under the monochrome white theme via a theme-aware `.virgo-cta-btn` style.
- **Accurate Multi-Release & Local Changelog Resolution:** Update popups now summarize all releases newer than your installed version, local changelogs take priority when newer than remote, and `update.ps1` now preserves NVIDIA CUDA GPU runtimes cleanly with pure ASCII encoding.

---

## [1.11.1] - 2026-12-04

### Added
- **NVIDIA CUDA 12 GPU Acceleration for DiffSinger:** Automatically preloads self-contained CUDA 12 / cuDNN 9 pip wheels (`python/requirements-cuda.txt`), runs all 8 DiffSinger ONNX models on `CUDAExecutionProvider` (~5× faster than CPU with identical full `40/20` quality and automatic CPU fallback), auto-detects NVIDIA GPUs in `setup.ps1`, and adds a one-command `scripts/upgrade_gpu_runtime.ps1` upgrader for existing installs.
- **Zero-Loss SHA-256 Phrase Disk Cache:** Automatically caches rendered DiffSinger phrases in `assets/voicebanks/.phrase_cache/` (512 MB LRU cap) keyed on relative note offsets, lyrics, language, BPM, voicebank signature, and expression params so unchanged clips, chorus repeats, and time-shifted vocals return bit-for-bit identical audio in milliseconds.
- **Warm In-Server Batch Vocal Synthesis:** Added `POST /api/vocaloid/batch` and MCP tool `create_vocaloid_batch` with single Undo snapshot, automatic silence/clipping/NaN sanity checks, optional single-turn `render_preview`, and DiffSinger provider/cache telemetry on `GET /api/health`.
- **AI Co-Production Best Practices (`AGENTS.md`):** Documented vendor-agnostic best practices for zero-bloat subagent audio auditioning, tiered fast-path iteration, primary-language-first vocal workflows, and GPU/cache configuration.

### Fixed
- Excluded hidden/dot-prefixed cache folders (such as `.phrase_cache`) from `list_custom_assets()` so internal caches never appear as custom voicebanks or drum kits.

---

## [1.11.0] - 2026-12-04

### Added
- **Update Ready & Startup Update Popup:** Shows an `UPDATE READY` badge right beside `Settings` when a newer version is available, launches a clean startup summary popup with what's new, and adds an in-app **Update Log** viewer (Help → Update Log & Settings → About).
- **Generic Markdown / Obsidian Vault Support:** Replaced personal vault branding with a universal **Vault** panel (`VIRGO_VAULT` or 1-click folder connection in-app / via `connect_vault` MCP tool) so anyone can connect their own Markdown or Obsidian vault.
- **Custom Instruments, Drum Kits & Voicebanks:** Added 1-click manual UI importers (`Import .sf2`, `Import Kit`, `Import Voicebank (.zip)`) plus dedicated MCP agent tools (`list_custom_assets`, `import_custom_instrument`, `import_custom_drum_kit`, `import_custom_voicebank`).
- **3 Monochrome Studio Themes:** Added **Alabaster Light** (white), **Carbon Gray** (gray), and **Pitch Black** (OLED black) alongside the 3 signature Virgo themes, while keeping track and clip colors fully customizable.
- **Global Virgo Native Hover Tooltips:** Added a unified, viewport-clamped native tooltip overlay so hover hints never clip off-screen or collide with browser/Electron tooltips.

### Changed
- **Redesigned Beginner-Friendly Guidebook:** Organized every topic with a quick **Plain-English Summary** right at the top and a collapsible/structured **Deep Dive Guide** underneath, fixing tab/topic selection bugs and reducing visual crowding.
- **Simplified App Icon:** Standardized on the single official Virgo Constellation Medallion icon and removed unused alternate icons and the icon picker.
- **Public Open-Source Docs & Art:** Replaced the README hero with a Cosmic Temple theme-matched banner and an authentic demo-session screenshot, added Inspirations & honest feature scope (including current VST/plugin status), and added a copy-paste AI Agent setup prompt.

### Fixed
- Fixed `?` HelpTip hover cards clipping behind panels and overlapping with Electron's native browser `title` tooltip.
- Fixed Guidebook topic selection getting stuck after jumping from a `?` HelpTip icon.
- Updated Electron's GitHub update checker URL to `Project-Virgo-Studio`.

---

## [1.9.0] - 2026-12-04

### Added
- **Track Grouping:** Group multiple tracks (e.g., vocal stacks) for 1-click **Group Mute**, **Group Solo**, **`Alt+Click` Exclusive Solo A/B**, and group lane collapse.
- **Ruler Edge Auto-Scroll:** Dragging the timeline ruler near the left or right edge automatically scrolls the timeline smoothly while scrubbing.
- **FL-Inspired Speed Toggles:** Added full-screen workspace focus toggles (`Split` / `F5` Arrangement / `F6` floating Channel Rack / `F7` Piano Roll / `F9` Mixer).
- **Piano Roll Upgrades:** Last-used note length memory, drag-to-move notes, right-click & right-click-drag erase, **Ghost Notes** from other MIDI tracks, middle-click pan, and Linked Pattern sync.
- **Arrangement Clip Paint Brush (`B`):** Click-and-drag clip painting across bars with optional **Linked Patterns** and **Make Unique**.

### Changed
- Renamed **Virgo DAW** to **Virgo Studio** across the UI, window title, shortcuts, and installer.

---

## [1.7.6] - 2026-12-04

### Added
- Cursor-anchored `Ctrl+Scroll` horizontal zoom across Arrangement, Piano Roll, and Play Mode MIDI/Drum Roll.

---

## [1.7.2] - 2026-12-04

### Added
- Separated Play Mode from the Pro Studio transport bar and restored the Chill-to-Hype Vibe slider for Surprise Me!
- Made MIDI Roll, Drum Roll, and TransportBar responsive across all screen resolutions.

---

## [1.6.2] - 2026-12-03

### Added
- Full Play Mode studio building blocks (13 scales, Bass/Chord voices & rhythms, 1/2/4/8 bars, collapsible Mix drawer, Snap 1/4–1/16, Copy Bar→All, inline `?` HelpTips).
- Interactive Spotlight Walkthrough tours for both Play Mode and Pro Studio.
