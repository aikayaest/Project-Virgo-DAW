# Virgo Studio — Update Log (Changelog)

All notable additions, improvements, and bug fixes for **Virgo Studio** are documented here.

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
