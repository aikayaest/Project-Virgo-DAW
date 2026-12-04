import { create } from 'zustand';
import type { DockZone, StudioPanelId } from './useDragStore';
import { virgoBridge } from '../ipc/virgoBridge';

export type { DockZone, StudioPanelId };

export type LeftRailTab = 'instruments' | 'presets' | 'plugins' | 'sfx' | 'vault';

export type StudioLayoutPresetId =
  | 'default'
  | 'sound_design'
  | 'beatmaker'
  | 'vocal_booth'
  | 'mixing'
  | 'minimal';

export type QuickToolId =
  | 'select'
  | 'paint'
  | 'split'
  | 'duplicate'
  | 'delete'
  | 'copy'
  | 'paste'
  | 'range_ops'
  | 'freeze'
  | 'channel_rack'
  | 'mix_doctor'
  | 'typing_piano'
  | 'comp_tempo';

export type SettingsTabId =
  | 'audio'
  | 'workspace'
  | 'workflow'
  | 'keybinds'
  | 'appearance'
  | 'diagnostics'
  | 'about';

export interface ToolbarModules {
  sessionControls: boolean;
  undoRedo: boolean;
  tempoTap: boolean;
  keyScale: boolean;
  masterMeters: boolean;
  exportBtn: boolean;
  guideBtn: boolean;
  layoutControls: boolean;
}

export interface DockZoneState {
  panels: StudioPanelId[];
  open: boolean;
  activePrimary: StudioPanelId | null;
  activeSecondary: StudioPanelId | null;
  splitRatio: number; // % for primary when split-stacked (25..75)
  size: number; // width px for left/right, height % for bottom
}

export interface FloatingWindowState {
  panelId: StudioPanelId;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  shaded: boolean;
  homeZone: DockZone;
}

export type ArrangementActionKind =
  | 'add_track'
  | 'create_group'
  | 'add_marker'
  | 'import_audio'
  | 'range_ops'
  | 'copy_clips'
  | 'paste_clips';

export const DEFAULT_QUICK_TOOLS: QuickToolId[] = [
  'select',
  'paint',
  'split',
  'duplicate',
  'delete',
  'copy',
  'paste',
  'freeze',
  'channel_rack',
  'mix_doctor',
  'typing_piano',
  'comp_tempo',
];

export const DEFAULT_TOOLBAR_MODULES: ToolbarModules = {
  sessionControls: true,
  undoRedo: true,
  tempoTap: true,
  keyScale: true,
  masterMeters: true,
  exportBtn: true,
  guideBtn: true,
  layoutControls: true,
};

export interface LayoutPresetDef {
  id: StudioLayoutPresetId;
  name: string;
  desc: string;
  docks: Record<DockZone, DockZoneState>;
}

export const LAYOUT_PRESETS: Record<StudioLayoutPresetId, LayoutPresetDef> = {
  default: {
    id: 'default',
    name: 'Default Studio',
    desc: 'Balanced layout: Instruments/SFX/Plugins on Left, Inspector/AI/Vault on Right, Editors on Bottom',
    docks: {
      left: {
        panels: ['instruments', 'presets', 'sfx', 'plugins'],
        open: true,
        activePrimary: 'instruments',
        activeSecondary: null,
        splitRatio: 52,
        size: 272,
      },
      right: {
        panels: ['inspector', 'ai_producer', 'vault'],
        open: true,
        activePrimary: 'inspector',
        activeSecondary: null,
        splitRatio: 54,
        size: 344,
      },
      bottom: {
        panels: ['piano_roll', 'step_seq', 'mixer', 'vocal_studio'],
        open: true,
        activePrimary: 'piano_roll',
        activeSecondary: null,
        splitRatio: 50,
        size: 46,
      },
    },
  },
  sound_design: {
    id: 'sound_design',
    name: 'Sound Design (Stacked)',
    desc: 'Instruments + SFX Samples split-stacked together on Left, Inspector/Vault on Right',
    docks: {
      left: {
        panels: ['instruments', 'presets', 'sfx', 'plugins'],
        open: true,
        activePrimary: 'instruments',
        activeSecondary: 'sfx',
        splitRatio: 52,
        size: 292,
      },
      right: {
        panels: ['inspector', 'ai_producer', 'vault'],
        open: true,
        activePrimary: 'inspector',
        activeSecondary: null,
        splitRatio: 54,
        size: 344,
      },
      bottom: {
        panels: ['piano_roll', 'step_seq', 'mixer', 'vocal_studio'],
        open: true,
        activePrimary: 'piano_roll',
        activeSecondary: null,
        splitRatio: 50,
        size: 40,
      },
    },
  },
  beatmaker: {
    id: 'beatmaker',
    name: 'Beatmaker',
    desc: 'Wide canvas with Instruments on Left and Step Sequencer open on Bottom',
    docks: {
      left: {
        panels: ['instruments', 'presets', 'sfx', 'plugins'],
        open: true,
        activePrimary: 'instruments',
        activeSecondary: null,
        splitRatio: 52,
        size: 264,
      },
      right: {
        panels: ['inspector', 'ai_producer', 'vault'],
        open: false,
        activePrimary: 'inspector',
        activeSecondary: null,
        splitRatio: 54,
        size: 336,
      },
      bottom: {
        panels: ['step_seq', 'piano_roll', 'mixer', 'vocal_studio'],
        open: true,
        activePrimary: 'step_seq',
        activeSecondary: null,
        splitRatio: 50,
        size: 44,
      },
    },
  },
  vocal_booth: {
    id: 'vocal_booth',
    name: 'Vocal Booth',
    desc: 'Vocal Studio below, Inspector + AI Producer stacked on Right',
    docks: {
      left: {
        panels: ['sfx', 'presets', 'instruments', 'plugins'],
        open: false,
        activePrimary: 'sfx',
        activeSecondary: null,
        splitRatio: 50,
        size: 260,
      },
      right: {
        panels: ['inspector', 'ai_producer', 'vault'],
        open: true,
        activePrimary: 'inspector',
        activeSecondary: 'ai_producer',
        splitRatio: 55,
        size: 356,
      },
      bottom: {
        panels: ['vocal_studio', 'mixer', 'piano_roll', 'step_seq'],
        open: true,
        activePrimary: 'vocal_studio',
        activeSecondary: null,
        splitRatio: 50,
        size: 48,
      },
    },
  },
  mixing: {
    id: 'mixing',
    name: 'Mixing Console',
    desc: 'Tall Console Mixer on Bottom + CLAP/VST3 Plugins & Inspector on Right',
    docks: {
      left: {
        panels: ['instruments', 'presets', 'sfx'],
        open: false,
        activePrimary: 'instruments',
        activeSecondary: null,
        splitRatio: 50,
        size: 260,
      },
      right: {
        panels: ['plugins', 'inspector', 'ai_producer', 'vault'],
        open: true,
        activePrimary: 'plugins',
        activeSecondary: null,
        splitRatio: 52,
        size: 330,
      },
      bottom: {
        panels: ['mixer', 'piano_roll', 'vocal_studio', 'step_seq'],
        open: true,
        activePrimary: 'mixer',
        activeSecondary: null,
        splitRatio: 50,
        size: 56,
      },
    },
  },
  minimal: {
    id: 'minimal',
    name: 'Clean Canvas',
    desc: 'All side & bottom docks collapsed into slim collapsible icon rails for maximum timeline view',
    docks: {
      left: {
        panels: ['instruments', 'presets', 'sfx', 'plugins'],
        open: false,
        activePrimary: 'instruments',
        activeSecondary: null,
        splitRatio: 52,
        size: 272,
      },
      right: {
        panels: ['inspector', 'ai_producer', 'vault'],
        open: false,
        activePrimary: 'inspector',
        activeSecondary: null,
        splitRatio: 54,
        size: 344,
      },
      bottom: {
        panels: ['piano_roll', 'step_seq', 'mixer', 'vocal_studio'],
        open: false,
        activePrimary: 'piano_roll',
        activeSecondary: null,
        splitRatio: 50,
        size: 44,
      },
    },
  },
};

const ALL_PANEL_IDS: StudioPanelId[] = [
  'instruments',
  'presets',
  'sfx',
  'plugins',
  'vault',
  'inspector',
  'ai_producer',
  'piano_roll',
  'step_seq',
  'mixer',
  'vocal_studio',
];

const STORAGE_KEY = 'virgo_studio_docks_v6';

interface PersistedWorkspaceV4 {
  activeLayoutPreset: StudioLayoutPresetId;
  layoutLocked: boolean;
  docks: Record<DockZone, DockZoneState>;
  floatingWindows: FloatingWindowState[];
  quickToolsPosition: DockZone;
  quickToolsIds: QuickToolId[];
  modules: ToolbarModules;
  showToolbarLabels: boolean;
  showStatusBar: boolean;
  transportCompact: boolean;
  reducedMotion: boolean;
  showIconDescriptions: boolean;
  showFeatureInfoCards: boolean;
  openHubOnLaunch: boolean;
}

function cloneDocks(src: Record<DockZone, DockZoneState>): Record<DockZone, DockZoneState> {
  return {
    left: { ...src.left, panels: [...src.left.panels] },
    right: { ...src.right, panels: [...src.right.panels] },
    bottom: { ...src.bottom, panels: [...src.bottom.panels] },
  };
}

function ensureAllPanelsAccountedFor(
  docks: Record<DockZone, DockZoneState>,
  floating: FloatingWindowState[]
): Record<DockZone, DockZoneState> {
  const seen = new Set<StudioPanelId>();
  for (const fw of floating) seen.add(fw.panelId);
  for (const zone of ['left', 'right', 'bottom'] as DockZone[]) {
    docks[zone].panels = docks[zone].panels.filter((id) => {
      if (!ALL_PANEL_IDS.includes(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  // Restore any missing panel to its default preset zone
  const def = LAYOUT_PRESETS.default.docks;
  for (const pid of ALL_PANEL_IDS) {
    if (!seen.has(pid)) {
      const home: DockZone = def.left.panels.includes(pid)
        ? 'left'
        : def.right.panels.includes(pid)
        ? 'right'
        : 'bottom';
      docks[home].panels.push(pid);
    }
  }
  for (const zone of ['left', 'right', 'bottom'] as DockZone[]) {
    const z = docks[zone];
    if (z.activePrimary && !z.panels.includes(z.activePrimary)) {
      z.activePrimary = z.panels[0] || null;
    }
    if (z.activeSecondary && (!z.panels.includes(z.activeSecondary) || z.activeSecondary === z.activePrimary)) {
      z.activeSecondary = null;
    }
    if (!z.activePrimary && z.panels.length > 0) {
      z.activePrimary = z.panels[0];
    }
    if (z.panels.length === 0) {
      z.open = false;
    }
  }
  return docks;
}

function loadPersisted(): PersistedWorkspaceV4 {
  const fallback: PersistedWorkspaceV4 = {
    activeLayoutPreset: 'default',
    layoutLocked: false,
    docks: cloneDocks(LAYOUT_PRESETS.default.docks),
    floatingWindows: [],
    quickToolsPosition: 'left',
    quickToolsIds: [...DEFAULT_QUICK_TOOLS],
    modules: { ...DEFAULT_TOOLBAR_MODULES },
    showToolbarLabels: true,
    showStatusBar: true,
    transportCompact: false,
    reducedMotion: false,
    showIconDescriptions: true,
    showFeatureInfoCards: true,
    openHubOnLaunch: true,
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    const floating: FloatingWindowState[] = Array.isArray(p.floatingWindows)
      ? p.floatingWindows
          .filter((fw: any) => fw && ALL_PANEL_IDS.includes(fw.panelId))
          .map((fw: any, i: number) => ({
            panelId: fw.panelId as StudioPanelId,
            x: Number.isFinite(fw.x) ? fw.x : 140 + i * 28,
            y: Number.isFinite(fw.y) ? fw.y : 100 + i * 28,
            width: Number.isFinite(fw.width) ? Math.max(260, Math.min(920, fw.width)) : 360,
            height: Number.isFinite(fw.height) ? Math.max(220, Math.min(780, fw.height)) : 460,
            zIndex: Number.isFinite(fw.zIndex) ? fw.zIndex : 900 + i,
            shaded: Boolean(fw.shaded),
            homeZone: fw.homeZone === 'left' || fw.homeZone === 'right' || fw.homeZone === 'bottom' ? fw.homeZone : 'left',
          }))
      : [];
    const rawDocks = p.docks || {};
    const def = LAYOUT_PRESETS.default.docks;
    const sanitizeZone = (z: DockZone): DockZoneState => {
      const r = rawDocks[z] || {};
      const f = def[z];
      return {
        panels: Array.isArray(r.panels) ? r.panels.filter((id: any) => ALL_PANEL_IDS.includes(id)) : [...f.panels],
        open: typeof r.open === 'boolean' ? r.open : f.open,
        activePrimary: ALL_PANEL_IDS.includes(r.activePrimary) ? r.activePrimary : f.activePrimary,
        activeSecondary: ALL_PANEL_IDS.includes(r.activeSecondary) ? r.activeSecondary : null,
        splitRatio: Number.isFinite(r.splitRatio) ? Math.max(25, Math.min(75, r.splitRatio)) : f.splitRatio,
        size: Number.isFinite(r.size)
          ? z === 'bottom'
            ? Math.max(20, Math.min(72, r.size))
            : Math.max(220, Math.min(520, r.size))
          : f.size,
      };
    };
    const docks = ensureAllPanelsAccountedFor(
      { left: sanitizeZone('left'), right: sanitizeZone('right'), bottom: sanitizeZone('bottom') },
      floating
    );
    const presetKey: StudioLayoutPresetId = p.activeLayoutPreset && p.activeLayoutPreset in LAYOUT_PRESETS ? p.activeLayoutPreset : 'default';
    return {
      activeLayoutPreset: presetKey,
      layoutLocked: Boolean(p.layoutLocked),
      docks,
      floatingWindows: floating,
      quickToolsPosition:
        p.quickToolsPosition === 'right' || p.quickToolsPosition === 'bottom' ? p.quickToolsPosition : 'left',
      quickToolsIds:
        Array.isArray(p.quickToolsIds) && p.quickToolsIds.length > 0
          ? p.quickToolsIds
          : [...DEFAULT_QUICK_TOOLS],
      modules: { ...DEFAULT_TOOLBAR_MODULES, ...(p.modules || {}) },
      showToolbarLabels: typeof p.showToolbarLabels === 'boolean' ? p.showToolbarLabels : true,
      showStatusBar: typeof p.showStatusBar === 'boolean' ? p.showStatusBar : true,
      transportCompact: Boolean(p.transportCompact),
      reducedMotion: Boolean(p.reducedMotion),
      showIconDescriptions: typeof p.showIconDescriptions === 'boolean' ? p.showIconDescriptions : true,
      showFeatureInfoCards: typeof p.showFeatureInfoCards === 'boolean' ? p.showFeatureInfoCards : true,
      openHubOnLaunch: typeof p.openHubOnLaunch === 'boolean' ? p.openHubOnLaunch : true,
    };
  } catch {
    return fallback;
  }
}

function savePersisted(s: PersistedWorkspaceV4) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore storage errors
  }
}

function extractPersisted(s: WorkspaceStore): PersistedWorkspaceV4 {
  return {
    activeLayoutPreset: s.activeLayoutPreset,
    layoutLocked: s.layoutLocked,
    docks: s.docks,
    floatingWindows: s.floatingWindows,
    quickToolsPosition: s.quickToolsPosition,
    quickToolsIds: s.quickToolsIds,
    modules: s.modules,
    showToolbarLabels: s.showToolbarLabels,
    showStatusBar: s.showStatusBar,
    transportCompact: s.transportCompact,
    reducedMotion: s.reducedMotion,
    showIconDescriptions: s.showIconDescriptions,
    showFeatureInfoCards: s.showFeatureInfoCards,
    openHubOnLaunch: s.openHubOnLaunch,
  };
}

let topFloatZ = 910;

interface WorkspaceStore extends PersistedWorkspaceV4 {
  // Legacy compatibility aliases (synced with docks!)
  leftRailOpen: boolean;
  leftRailTab: LeftRailTab;
  leftRailWidth: number;
  rightInspectorOpen: boolean;
  rightInspectorWidth: number;
  splitPct: number;

  // Ephemeral UI & Modal states
  showAiProducer: boolean;
  aiSidebarDocked: boolean;
  showFirstSongMission: boolean;
  showCompTempoModal: boolean;
  showCommandPalette: boolean;
  showChangelogModal: boolean;
  showProjectHub: boolean;
  hasEnteredSession: boolean;
  showTempoLane: boolean;
  typingPianoOn: boolean;
  settingsInitialTab: SettingsTabId;
  audioStartupWarning: string | null;
  automationFocus: { trackId: string; target: string; seedValue?: number; tick: number } | null;
  arrangementAction: { kind: ArrangementActionKind; tick: number } | null;

  // Dock & Layout actions
  applyLayoutPreset: (preset: StudioLayoutPresetId) => void;
  setLayoutLocked: (locked: boolean) => void;
  toggleLayoutLocked: () => void;
  togglePanel: (panelId: StudioPanelId, forceOpen?: boolean) => void;
  openPanel: (panelId: StudioPanelId) => void;
  setDockOpen: (zone: DockZone, open: boolean) => void;
  setDockSize: (zone: DockZone, size: number) => void;
  setDockSplitRatio: (zone: DockZone, ratio: number) => void;
  setSecondaryPanel: (zone: DockZone, panelId: StudioPanelId | null) => void;
  movePanelToDock: (panelId: StudioPanelId, targetZone: DockZone, asSecondary?: boolean) => void;
  undockPanel: (panelId: StudioPanelId, x?: number, y?: number) => void;
  redockPanel: (panelId: StudioPanelId, targetZone?: DockZone, asSecondary?: boolean) => void;
  focusFloatingWindow: (panelId: StudioPanelId) => void;
  updateFloatingWindow: (panelId: StudioPanelId, patch: Partial<FloatingWindowState>) => void;
  closeFloatingWindow: (panelId: StudioPanelId) => void;
  resetLayout: () => void;

  // Quick Tools actions
  setQuickToolsPosition: (pos: DockZone) => void;
  toggleQuickTool: (id: QuickToolId) => void;
  moveQuickTool: (id: QuickToolId, dir: -1 | 1) => void;
  resetQuickTools: () => void;

  // Toolbar, Tooltips & Preferences
  toggleToolbarModule: (key: keyof ToolbarModules) => void;
  setShowToolbarLabels: (v: boolean) => void;
  setShowStatusBar: (v: boolean) => void;
  setTransportCompact: (v: boolean) => void;
  setReducedMotion: (v: boolean) => void;
  setShowIconDescriptions: (v: boolean) => void;
  setShowFeatureInfoCards: (v: boolean) => void;
  setOpenHubOnLaunch: (v: boolean) => void;
  setShowProjectHub: (v: boolean, markSessionEntered?: boolean) => void;
  setHasEnteredSession: (v: boolean) => void;

  // Compatibility helpers
  setLeftRailOpen: (open: boolean) => void;
  setLeftRailTab: (tab: LeftRailTab) => void;
  openLeftRailTab: (tab: LeftRailTab) => void;
  setLeftRailWidth: (w: number) => void;
  setRightInspectorOpen: (open: boolean) => void;
  setRightInspectorWidth: (w: number) => void;
  setSplitPct: (pct: number) => void;

  // Modals & cross-component signals
  setShowAiProducer: (v: boolean) => void;
  setAiSidebarDocked: (v: boolean) => void;
  setShowFirstSongMission: (v: boolean) => void;
  setShowCompTempoModal: (v: boolean) => void;
  setShowCommandPalette: (v: boolean) => void;
  setShowChangelogModal: (v: boolean) => void;
  setShowTempoLane: (v: boolean) => void;
  setTypingPianoOn: (v: boolean) => void;
  setSettingsInitialTab: (tab: SettingsTabId) => void;
  setAudioStartupWarning: (msg: string | null) => void;
  requestAutomateParam: (trackId: string, target: string, seedValue?: number) => void;
  triggerArrangementAction: (kind: ArrangementActionKind) => void;
}

const initial = loadPersisted();
if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('data-reduced-motion', initial.reducedMotion ? '1' : '0');
}

function deriveLegacyFields(docks: Record<DockZone, DockZoneState>) {
  const leftPrimary = docks.left.activePrimary;
  const leftRailTab: LeftRailTab =
    leftPrimary === 'sfx' ||
    leftPrimary === 'presets' ||
    leftPrimary === 'plugins' ||
    leftPrimary === 'vault' ||
    leftPrimary === 'instruments'
      ? leftPrimary
      : 'instruments';
  return {
    leftRailOpen: docks.left.open,
    leftRailTab,
    leftRailWidth: docks.left.size,
    rightInspectorOpen: docks.right.open && (docks.right.activePrimary === 'inspector' || docks.right.activeSecondary === 'inspector'),
    rightInspectorWidth: docks.right.size,
    splitPct: Math.max(24, Math.min(76, 100 - docks.bottom.size)),
  };
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => {
  const update = (fn: (s: WorkspaceStore) => Partial<WorkspaceStore>) => {
    set((s) => {
      const patch = fn(s);
      const merged = { ...s, ...patch } as WorkspaceStore;
      const legacy = deriveLegacyFields(merged.docks);
      const full = { ...merged, ...legacy };
      savePersisted(extractPersisted(full));
      return { ...patch, ...legacy };
    });
  };

  return {
    ...initial,
    ...deriveLegacyFields(initial.docks),

    showAiProducer: false,
    aiSidebarDocked: true,
    showFirstSongMission: false,
    showCompTempoModal: false,
    showCommandPalette: false,
    showChangelogModal: false,
    showProjectHub: initial.openHubOnLaunch,
    hasEnteredSession: !initial.openHubOnLaunch,
    showTempoLane: false,
    typingPianoOn: false,
    settingsInitialTab: 'audio',
    audioStartupWarning: null,
    automationFocus: null,
    arrangementAction: null,

    applyLayoutPreset: (preset) =>
      update(() => ({
        activeLayoutPreset: preset,
        docks: cloneDocks(LAYOUT_PRESETS[preset].docks),
        floatingWindows: [],
      })),

    setLayoutLocked: (layoutLocked) => update(() => ({ layoutLocked })),
    toggleLayoutLocked: () => update((s) => ({ layoutLocked: !s.layoutLocked })),

    togglePanel: (panelId, forceOpen) =>
      update((s) => {
        // If floating, focus or close
        const fw = s.floatingWindows.find((w) => w.panelId === panelId);
        if (fw) {
          if (forceOpen === false) {
            return { floatingWindows: s.floatingWindows.filter((w) => w.panelId !== panelId) };
          }
          topFloatZ += 1;
          return {
            floatingWindows: s.floatingWindows.map((w) =>
              w.panelId === panelId ? { ...w, zIndex: topFloatZ, shaded: false } : w
            ),
          };
        }
        const docks = cloneDocks(s.docks);
        for (const zone of ['left', 'right', 'bottom'] as DockZone[]) {
          const z = docks[zone];
          if (!z.panels.includes(panelId)) continue;
          const isCurrentlyVisible =
            z.open && (z.activePrimary === panelId || z.activeSecondary === panelId);
          if (forceOpen === true) {
            z.open = true;
            if (z.activeSecondary !== panelId) z.activePrimary = panelId;
          } else if (forceOpen === false) {
            if (z.activeSecondary === panelId) z.activeSecondary = null;
            else if (z.activePrimary === panelId) {
              if (z.activeSecondary) {
                z.activePrimary = z.activeSecondary;
                z.activeSecondary = null;
              } else {
                z.open = false;
              }
            }
          } else if (isCurrentlyVisible) {
            if (z.activeSecondary === panelId) {
              z.activeSecondary = null;
            } else if (z.activePrimary === panelId && z.activeSecondary) {
              z.activePrimary = z.activeSecondary;
              z.activeSecondary = null;
            } else {
              z.open = false;
            }
          } else {
            z.open = true;
            z.activePrimary = panelId;
            if (z.activeSecondary === panelId) z.activeSecondary = null;
          }
          break;
        }
        return { docks };
      }),

    openPanel: (panelId) => get().togglePanel(panelId, true),

    setDockOpen: (zone, open) =>
      update((s) => {
        const docks = cloneDocks(s.docks);
        if (open && docks[zone].panels.length === 0) return {};
        docks[zone].open = open;
        if (open && !docks[zone].activePrimary && docks[zone].panels.length > 0) {
          docks[zone].activePrimary = docks[zone].panels[0];
        }
        return { docks };
      }),

    setDockSize: (zone, size) =>
      update((s) => {
        const docks = cloneDocks(s.docks);
        docks[zone].size =
          zone === 'bottom'
            ? Math.max(20, Math.min(72, Math.round(size)))
            : Math.max(220, Math.min(520, Math.round(size)));
        return { docks };
      }),

    setDockSplitRatio: (zone, ratio) =>
      update((s) => {
        const docks = cloneDocks(s.docks);
        docks[zone].splitRatio = Math.max(25, Math.min(75, Math.round(ratio)));
        return { docks };
      }),

    setSecondaryPanel: (zone, panelId) =>
      update((s) => {
        if (zone === 'bottom') return {};
        const docks = cloneDocks(s.docks);
        const z = docks[zone];
        if (!panelId) {
          z.activeSecondary = null;
        } else {
          if (!z.panels.includes(panelId)) return {};
          if (z.activePrimary === panelId) {
            z.activeSecondary = null;
          } else {
            z.open = true;
            z.activeSecondary = panelId;
          }
        }
        return { docks };
      }),

    movePanelToDock: (panelId, targetZone, asSecondary = false) =>
      update((s) => {
        if (s.layoutLocked) return {};
        const docks = cloneDocks(s.docks);
        const floatingWindows = s.floatingWindows.filter((w) => w.panelId !== panelId);

        // Remove from any previous dock zone
        for (const zKey of ['left', 'right', 'bottom'] as DockZone[]) {
          const z = docks[zKey];
          if (z.panels.includes(panelId)) {
            z.panels = z.panels.filter((id) => id !== panelId);
            if (z.activeSecondary === panelId) z.activeSecondary = null;
            if (z.activePrimary === panelId) {
              z.activePrimary = z.activeSecondary || z.panels[0] || null;
              if (z.activeSecondary === z.activePrimary) z.activeSecondary = null;
            }
            if (z.panels.length === 0) z.open = false;
          }
        }

        // Insert into target zone
        const tz = docks[targetZone];
        tz.panels.push(panelId);
        tz.open = true;
        if (asSecondary && targetZone !== 'bottom' && tz.activePrimary && tz.activePrimary !== panelId) {
          tz.activeSecondary = panelId;
        } else {
          tz.activePrimary = panelId;
          if (tz.activeSecondary === panelId) tz.activeSecondary = null;
        }

        return { docks, floatingWindows };
      }),

    undockPanel: (panelId, x, y) =>
      update((s) => {
        if (s.layoutLocked) return {};
        if (s.floatingWindows.some((w) => w.panelId === panelId)) return {};
        const docks = cloneDocks(s.docks);
        let homeZone: DockZone = 'left';
        for (const zKey of ['left', 'right', 'bottom'] as DockZone[]) {
          const z = docks[zKey];
          if (z.panels.includes(panelId)) {
            homeZone = zKey;
            z.panels = z.panels.filter((id) => id !== panelId);
            if (z.activeSecondary === panelId) z.activeSecondary = null;
            if (z.activePrimary === panelId) {
              z.activePrimary = z.activeSecondary || z.panels[0] || null;
              if (z.activeSecondary === z.activePrimary) z.activeSecondary = null;
            }
            if (z.panels.length === 0) z.open = false;
          }
        }
        topFloatZ += 1;
        const isWide =
          panelId === 'piano_roll' ||
          panelId === 'mixer' ||
          panelId === 'step_seq' ||
          panelId === 'vocal_studio';
        const width = isWide ? 680 : 356;
        const height = isWide ? 410 : 480;
        const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
        const fx = Math.max(24, Math.min(winW - width - 24, x ?? Math.round((winW - width) / 2)));
        const fy = Math.max(76, Math.min(winH - height - 32, y ?? Math.round((winH - height) / 2)));

        return {
          docks,
          floatingWindows: [
            ...s.floatingWindows,
            { panelId, x: fx, y: fy, width, height, zIndex: topFloatZ, shaded: false, homeZone },
          ],
        };
      }),

    redockPanel: (panelId, targetZone, asSecondary = false) => {
      const fw = get().floatingWindows.find((w) => w.panelId === panelId);
      const dest = targetZone || fw?.homeZone || 'left';
      // Re-docking an already floating window should always work even if docks are locked
      set((s) => {
        const docks = cloneDocks(s.docks);
        const floatingWindows = s.floatingWindows.filter((w) => w.panelId !== panelId);
        for (const zKey of ['left', 'right', 'bottom'] as DockZone[]) {
          docks[zKey].panels = docks[zKey].panels.filter((id) => id !== panelId);
        }
        const tz = docks[dest];
        tz.panels.push(panelId);
        tz.open = true;
        if (asSecondary && dest !== 'bottom' && tz.activePrimary && tz.activePrimary !== panelId) {
          tz.activeSecondary = panelId;
        } else {
          tz.activePrimary = panelId;
        }
        const legacy = deriveLegacyFields(docks);
        const merged = { ...s, docks, floatingWindows, ...legacy };
        savePersisted(extractPersisted(merged));
        return { docks, floatingWindows, ...legacy };
      });
    },

    focusFloatingWindow: (panelId) =>
      set((s) => {
        topFloatZ += 1;
        return {
          floatingWindows: s.floatingWindows.map((w) =>
            w.panelId === panelId ? { ...w, zIndex: topFloatZ } : w
          ),
        };
      }),

    updateFloatingWindow: (panelId, patch) =>
      update((s) => ({
        floatingWindows: s.floatingWindows.map((w) =>
          w.panelId === panelId ? { ...w, ...patch } : w
        ),
      })),

    closeFloatingWindow: (panelId) => {
      const fw = get().floatingWindows.find((w) => w.panelId === panelId);
      const home = fw?.homeZone || 'left';
      set((s) => {
        const docks = cloneDocks(s.docks);
        const floatingWindows = s.floatingWindows.filter((w) => w.panelId !== panelId);
        if (!docks[home].panels.includes(panelId)) {
          docks[home].panels.push(panelId);
        }
        const legacy = deriveLegacyFields(docks);
        const merged = { ...s, docks, floatingWindows, ...legacy };
        savePersisted(extractPersisted(merged));
        return { docks, floatingWindows, ...legacy };
      });
    },

    resetLayout: () =>
      update(() => ({
        activeLayoutPreset: 'default',
        layoutLocked: false,
        docks: cloneDocks(LAYOUT_PRESETS.default.docks),
        floatingWindows: [],
        quickToolsPosition: 'left',
        quickToolsIds: [...DEFAULT_QUICK_TOOLS],
        modules: { ...DEFAULT_TOOLBAR_MODULES },
        showToolbarLabels: true,
        showStatusBar: true,
        transportCompact: false,
      })),

    // Quick Tools
    setQuickToolsPosition: (quickToolsPosition) => update(() => ({ quickToolsPosition })),

    toggleQuickTool: (id) =>
      update((s) => {
        const exists = s.quickToolsIds.includes(id);
        const next = exists
          ? s.quickToolsIds.filter((t) => t !== id)
          : [...s.quickToolsIds, id];
        return { quickToolsIds: next };
      }),

    moveQuickTool: (id, dir) =>
      update((s) => {
        const idx = s.quickToolsIds.indexOf(id);
        if (idx < 0) return {};
        const tgt = idx + dir;
        if (tgt < 0 || tgt >= s.quickToolsIds.length) return {};
        const copy = [...s.quickToolsIds];
        const [item] = copy.splice(idx, 1);
        copy.splice(tgt, 0, item);
        return { quickToolsIds: copy };
      }),

    resetQuickTools: () =>
      update(() => ({
        quickToolsPosition: 'left',
        quickToolsIds: [...DEFAULT_QUICK_TOOLS],
      })),

    // Toolbar & Preferences
    toggleToolbarModule: (key) =>
      update((s) => ({ modules: { ...s.modules, [key]: !s.modules[key] } })),
    setShowToolbarLabels: (showToolbarLabels) => update(() => ({ showToolbarLabels })),
    setShowStatusBar: (showStatusBar) => update(() => ({ showStatusBar })),
    setTransportCompact: (transportCompact) => update(() => ({ transportCompact })),
    setReducedMotion: (reducedMotion) => {
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-reduced-motion', reducedMotion ? '1' : '0');
      }
      update(() => ({ reducedMotion }));
    },
    setShowIconDescriptions: (showIconDescriptions) => update(() => ({ showIconDescriptions })),
    setShowFeatureInfoCards: (showFeatureInfoCards) => update(() => ({ showFeatureInfoCards })),
    setOpenHubOnLaunch: (openHubOnLaunch) => update(() => ({ openHubOnLaunch })),
    setShowProjectHub: (showProjectHub, markSessionEntered = true) => {
      if (!showProjectHub) {
        if (markSessionEntered) {
          if (virgoBridge.isDesktop()) void virgoBridge.setSessionEntered(true).catch(() => {});
          set({ showProjectHub: false, hasEnteredSession: true });
        } else {
          set({ showProjectHub: false });
        }
      } else {
        set({ showProjectHub: true });
      }
    },
    setHasEnteredSession: (hasEnteredSession) => {
      if (virgoBridge.isDesktop()) void virgoBridge.setSessionEntered(hasEnteredSession).catch(() => {});
      set({ hasEnteredSession });
    },

    // Legacy compatibility helpers
    setLeftRailOpen: (open) => get().setDockOpen('left', open),
    setLeftRailTab: (tab) => get().openPanel(tab),
    openLeftRailTab: (tab) => get().openPanel(tab),
    setLeftRailWidth: (w) => get().setDockSize('left', w),
    setRightInspectorOpen: (open) => get().togglePanel('inspector', open),
    setRightInspectorWidth: (w) => get().setDockSize('right', w),
    setSplitPct: (pct) => get().setDockSize('bottom', Math.max(20, Math.min(72, 100 - pct))),

    // Modals & Cross-Component Signals
    setShowAiProducer: (showAiProducer) => {
      if (showAiProducer) get().openPanel('ai_producer');
      else get().togglePanel('ai_producer', false);
      set({ showAiProducer });
    },
    setAiSidebarDocked: (aiSidebarDocked) => set({ aiSidebarDocked }),
    setShowFirstSongMission: (showFirstSongMission) => set({ showFirstSongMission }),
    setShowCompTempoModal: (showCompTempoModal) => set({ showCompTempoModal }),
    setShowCommandPalette: (showCommandPalette) => set({ showCommandPalette }),
    setShowChangelogModal: (showChangelogModal) => set({ showChangelogModal }),
    setShowTempoLane: (showTempoLane) => set({ showTempoLane }),
    setTypingPianoOn: (typingPianoOn) => set({ typingPianoOn }),
    setSettingsInitialTab: (settingsInitialTab) => set({ settingsInitialTab }),
    setAudioStartupWarning: (audioStartupWarning) => set({ audioStartupWarning }),
    requestAutomateParam: (trackId, target, seedValue) =>
      set({ automationFocus: { trackId, target, seedValue, tick: Date.now() } }),
    triggerArrangementAction: (kind) =>
      set({ arrangementAction: { kind, tick: Date.now() } }),
  };
});
