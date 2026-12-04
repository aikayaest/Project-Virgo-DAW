export type KeybindActionId =
  | 'play_pause'
  | 'stop_return_zero'
  | 'record'
  | 'toggle_loop'
  | 'toggle_metronome'
  | 'nudge_back'
  | 'nudge_forward'
  | 'undo'
  | 'redo'
  | 'save'
  | 'split_clip'
  | 'duplicate_clip'
  | 'delete_clip'
  | 'mute_track'
  | 'solo_track'
  | 'add_midi_track'
  | 'tab_piano_roll'
  | 'tab_step_seq'
  | 'tab_mixer'
  | 'tab_vocal_studio'
  | 'tab_sfx_library'
  | 'toggle_inspector'
  | 'toggle_left_rail'
  | 'command_palette'
  | 'focus_arrangement'
  | 'toggle_channel_rack'
  | 'focus_piano_roll'
  | 'focus_mixer'
  | 'toggle_paint_mode'
  | 'toggle_play_mode'
  | 'open_settings'
  | 'open_guidebook'
  | 'open_sessions'
  | 'create_group'
  | 'add_marker'
  | 'toggle_tempo_lane'
  | 'freeze_track'
  | 'toggle_ai_producer'
  | 'toggle_layout_lock'
  | 'open_mix_doctor'
  | 'toggle_typing_piano';

export type KeybindCategory = 'Transport' | 'Editing & Clips' | 'Tracks & Mixing' | 'Views & Panels';

export interface KeybindDef {
  id: KeybindActionId;
  label: string;
  description: string;
  category: KeybindCategory;
  defaultCombo: string;
}

export const KEYBIND_CATEGORIES: KeybindCategory[] = [
  'Transport',
  'Editing & Clips',
  'Tracks & Mixing',
  'Views & Panels',
];

export const KEYBIND_DEFS: KeybindDef[] = [
  // Transport
  { id: 'play_pause', label: 'Play / Pause', description: 'Start or pause transport playback', category: 'Transport', defaultCombo: 'Space' },
  { id: 'stop_return_zero', label: 'Stop & Return to Bar 1', description: 'Pause playback and jump playhead back to beat 0', category: 'Transport', defaultCombo: 'Home' },
  { id: 'record', label: 'Record Mic', description: 'Start or stop microphone recording on the active audio track', category: 'Transport', defaultCombo: 'R' },
  { id: 'toggle_loop', label: 'Toggle Loop', description: 'Enable or disable loop region playback', category: 'Transport', defaultCombo: 'L' },
  { id: 'toggle_metronome', label: 'Toggle Metronome', description: 'Turn the metronome click track on or off', category: 'Transport', defaultCombo: 'C' },
  { id: 'nudge_back', label: 'Jump Back 1 Bar', description: 'Move playhead backward by one bar', category: 'Transport', defaultCombo: 'ArrowLeft' },
  { id: 'nudge_forward', label: 'Jump Forward 1 Bar', description: 'Move playhead forward by one bar', category: 'Transport', defaultCombo: 'ArrowRight' },

  // Editing & Clips
  { id: 'undo', label: 'Undo', description: 'Undo the last project change', category: 'Editing & Clips', defaultCombo: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', description: 'Redo the last undone change', category: 'Editing & Clips', defaultCombo: 'Ctrl+Y' },
  { id: 'save', label: 'Save Project', description: 'Save the current session to disk', category: 'Editing & Clips', defaultCombo: 'Ctrl+S' },
  { id: 'split_clip', label: 'Split Clip at Playhead', description: 'Slice the selected clip at the current playhead beat', category: 'Editing & Clips', defaultCombo: 'Ctrl+B' },
  { id: 'duplicate_clip', label: 'Duplicate Clip', description: 'Duplicate the selected clip immediately after itself', category: 'Editing & Clips', defaultCombo: 'Ctrl+D' },
  { id: 'delete_clip', label: 'Delete Selected Clip', description: 'Remove the currently selected clip from the timeline', category: 'Editing & Clips', defaultCombo: 'Delete' },

  // Tracks & Mixing
  { id: 'mute_track', label: 'Mute Selected Track', description: 'Toggle mute on the currently selected track', category: 'Tracks & Mixing', defaultCombo: 'M' },
  { id: 'solo_track', label: 'Solo Selected Track', description: 'Toggle solo on the currently selected track', category: 'Tracks & Mixing', defaultCombo: 'S' },
  { id: 'add_midi_track', label: 'Add New MIDI Track', description: 'Insert a new synth / MIDI instrument track', category: 'Tracks & Mixing', defaultCombo: 'Ctrl+Shift+T' },

  // Views & Panels
  { id: 'tab_piano_roll', label: 'Open Piano Roll', description: 'Switch bottom dock to Piano Roll (MIDI)', category: 'Views & Panels', defaultCombo: '1' },
  { id: 'tab_step_seq', label: 'Open Step Sequencer', description: 'Switch bottom dock to Step Sequencer', category: 'Views & Panels', defaultCombo: '2' },
  { id: 'tab_mixer', label: 'Open Console Mixer', description: 'Switch bottom dock to Console Mixer & FX', category: 'Views & Panels', defaultCombo: '3' },
  { id: 'tab_vocal_studio', label: 'Open Vocaloid & AI Voices', description: 'Switch bottom dock to Vocal Studio', category: 'Views & Panels', defaultCombo: '4' },
  { id: 'tab_sfx_library', label: 'Open SFX Library', description: 'Switch bottom dock to SFX Library', category: 'Views & Panels', defaultCombo: '5' },
  { id: 'toggle_inspector', label: 'Toggle Right Inspector', description: 'Show or hide the clip & instrument inspector', category: 'Views & Panels', defaultCombo: 'I' },
  { id: 'toggle_left_rail', label: 'Toggle Left Browser Rail', description: 'Show or hide the collapsible Studio Browser (Instruments, SFX, Plugins, Vault)', category: 'Views & Panels', defaultCombo: 'Alt+B' },
  { id: 'command_palette', label: 'Quick Command Palette', description: 'Search and run any studio action, track preset, or view instantly', category: 'Views & Panels', defaultCombo: 'Ctrl+K' },
  { id: 'focus_arrangement', label: 'Full-Screen Arrangement', description: 'Toggle full-screen Arrangement Playlist view (press again for Split View)', category: 'Views & Panels', defaultCombo: 'F5' },
  { id: 'toggle_channel_rack', label: 'Toggle Channel Rack', description: 'Show or hide the compact floating Channel Rack overlay', category: 'Views & Panels', defaultCombo: 'F6' },
  { id: 'focus_piano_roll', label: 'Full-Screen Piano Roll', description: 'Toggle full-screen Piano Roll MIDI view (press again for Split View)', category: 'Views & Panels', defaultCombo: 'F7' },
  { id: 'focus_mixer', label: 'Full-Screen Mixer', description: 'Toggle full-screen Console Mixer view (press again for Split View)', category: 'Views & Panels', defaultCombo: 'F9' },
  { id: 'toggle_paint_mode', label: 'Toggle Clip Paint Brush', description: 'Switch between Select/Pointer and FL-style Clip Paint Brush in Arrangement', category: 'Editing & Clips', defaultCombo: 'B' },
  { id: 'toggle_play_mode', label: 'Toggle Play Mode / Pro Studio', description: 'Switch between Pro Studio and Play Mode', category: 'Views & Panels', defaultCombo: 'Tab' },
  { id: 'open_settings', label: 'Open Studio Settings', description: 'Open Audio I/O, Keybinds, Preferences & Themes', category: 'Views & Panels', defaultCombo: 'Ctrl+,' },
  { id: 'open_guidebook', label: 'Open Guidebook', description: 'Open the searchable Virgo Studio Guidebook', category: 'Views & Panels', defaultCombo: 'F1' },
  { id: 'open_sessions', label: 'Sessions & New Project', description: 'Open Session Manager & Saved Projects modal', category: 'Views & Panels', defaultCombo: 'Ctrl+O' },
  { id: 'create_group', label: 'Group Selected Track', description: 'Create a track group around the active track for group Mute/Solo', category: 'Tracks & Mixing', defaultCombo: 'Ctrl+G' },
  { id: 'add_marker', label: 'Add Section Marker', description: 'Drop a section marker at the current playhead bar', category: 'Editing & Clips', defaultCombo: 'Shift+M' },
  { id: 'toggle_tempo_lane', label: 'Toggle Tempo Map Lane', description: 'Show or hide the graphical BPM curve lane on the Arrangement', category: 'Editing & Clips', defaultCombo: 'T' },
  { id: 'freeze_track', label: 'Freeze / Unfreeze Track', description: 'Bounce selected track to 24-bit WAV stem for ~0% synth/FX CPU', category: 'Tracks & Mixing', defaultCombo: 'Shift+F' },
  { id: 'toggle_ai_producer', label: 'Toggle AI Producer Panel', description: 'Open or collapse the non-blocking AI Producer studio panel', category: 'Views & Panels', defaultCombo: 'Alt+A' },
  { id: 'toggle_layout_lock', label: 'Lock / Unlock Dock Layout', description: 'Prevent accidentally moving or undocking panels in the docks', category: 'Views & Panels', defaultCombo: 'Alt+L' },
  { id: 'open_mix_doctor', label: 'Open Mix Doctor & Analyzer', description: 'Analyze LUFS loudness, spectrum balance & 1-click mix fixes', category: 'Tracks & Mixing', defaultCombo: 'Alt+M' },
  { id: 'toggle_typing_piano', label: 'Toggle Typing Keyboard Piano', description: 'Play live synth notes directly from your QWERTY keyboard (Z–M / Q–U)', category: 'Transport', defaultCombo: 'Alt+K' },
];

export type KeybindMap = Record<KeybindActionId, string>;

const STORAGE_KEY = 'virgo_custom_keybinds_v1';
export const KEYBINDS_CHANGED_EVENT = 'virgo-keybinds-changed';

export function getDefaultKeybinds(): KeybindMap {
  const out = {} as KeybindMap;
  for (const def of KEYBIND_DEFS) {
    out[def.id] = def.defaultCombo;
  }
  return out;
}

export function loadKeybinds(): KeybindMap {
  const defaults = getDefaultKeybinds();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    for (const def of KEYBIND_DEFS) {
      const val = parsed[def.id];
      if (typeof val === 'string' && val.trim().length > 0) {
        defaults[def.id] = val.trim();
      }
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

export function saveKeybinds(map: KeybindMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new Event(KEYBINDS_CHANGED_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function resetKeybinds(): KeybindMap {
  const defaults = getDefaultKeybinds();
  try {
    localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(KEYBINDS_CHANGED_EVENT));
  } catch {
    // ignore
  }
  return defaults;
}

function normalizeKeyName(e: KeyboardEvent): string | null {
  if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta') {
    return null;
  }
  if (e.code === 'Space' || e.key === ' ') return 'Space';
  if (e.key === 'Escape') return 'Escape';
  if (e.key === 'Enter') return 'Enter';
  if (e.key === 'Tab') return 'Tab';
  if (e.key === 'Backspace') return 'Backspace';
  if (e.key === 'Delete') return 'Delete';
  if (e.key === 'Home') return 'Home';
  if (e.key === 'End') return 'End';
  if (e.key.startsWith('Arrow')) return e.key;
  if (/^F\d{1,2}$/i.test(e.key)) return e.key.toUpperCase();
  if (e.key.length === 1) return e.key.toUpperCase();
  return e.key;
}

export function eventToCombo(e: KeyboardEvent): string | null {
  const key = normalizeKeyName(e);
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && key !== 'Shift') parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function matchesKeybind(e: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const pressed = eventToCombo(e);
  if (!pressed) return false;
  return pressed.toLowerCase() === combo.trim().toLowerCase();
}

export function formatCombo(combo: string): string {
  return combo
    .replace('ArrowLeft', '←')
    .replace('ArrowRight', '→')
    .replace('ArrowUp', '↑')
    .replace('ArrowDown', '↓');
}
