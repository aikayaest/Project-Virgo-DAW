import { create } from 'zustand';

export type WorkspacePresetId = 'beginner' | 'producer';
export type LeftRailTab = 'instruments' | 'plugins' | 'sfx' | 'vault';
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
  studioTools: boolean;
  proTools: boolean;
}

export interface ModeLayoutPrefs {
  modules: ToolbarModules;
  leftRailOpen: boolean;
  leftRailTab: LeftRailTab;
  leftRailWidth: number;
  rightInspectorOpen: boolean;
  rightInspectorWidth: number;
  showStatusBar: boolean;
  transportCompact: boolean;
  splitPct: number;
}

export const PRESET_MODULES: Record<WorkspacePresetId, ToolbarModules> = {
  beginner: {
    sessionControls: true,
    undoRedo: true,
    tempoTap: true,
    keyScale: true,
    masterMeters: true,
    studioTools: false,
    proTools: false,
  },
  producer: {
    sessionControls: true,
    undoRedo: true,
    tempoTap: true,
    keyScale: true,
    masterMeters: true,
    studioTools: true,
    proTools: true,
  },
};

export const DEFAULT_MODE_LAYOUTS: Record<WorkspacePresetId, ModeLayoutPrefs> = {
  beginner: {
    modules: { ...PRESET_MODULES.beginner },
    leftRailOpen: false,
    leftRailTab: 'instruments',
    leftRailWidth: 264,
    rightInspectorOpen: false,
    rightInspectorWidth: 356,
    showStatusBar: false,
    transportCompact: false,
    splitPct: 48,
  },
  producer: {
    modules: { ...PRESET_MODULES.producer },
    leftRailOpen: true,
    leftRailTab: 'instruments',
    leftRailWidth: 264,
    rightInspectorOpen: true,
    rightInspectorWidth: 356,
    showStatusBar: true,
    transportCompact: false,
    splitPct: 46,
  },
};

const STORAGE_KEY = 'virgo_workspace_layout_v3';

interface PersistedWorkspaceV3 {
  preset: WorkspacePresetId;
  showToolbarLabels: boolean;
  reducedMotion: boolean;
  layouts: Record<WorkspacePresetId, ModeLayoutPrefs>;
}

function sanitizeModeLayout(
  raw: Partial<ModeLayoutPrefs> | undefined,
  fallback: ModeLayoutPrefs
): ModeLayoutPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback, modules: { ...fallback.modules } };
  }
  return {
    modules: { ...fallback.modules, ...(raw.modules || {}) },
    leftRailOpen: typeof raw.leftRailOpen === 'boolean' ? raw.leftRailOpen : fallback.leftRailOpen,
    leftRailTab:
      raw.leftRailTab === 'sfx' ||
      raw.leftRailTab === 'vault' ||
      raw.leftRailTab === 'plugins' ||
      raw.leftRailTab === 'instruments'
        ? raw.leftRailTab
        : fallback.leftRailTab,
    leftRailWidth:
      Number.isFinite(raw.leftRailWidth) && (raw.leftRailWidth as number) >= 210 && (raw.leftRailWidth as number) <= 380
        ? Math.round(raw.leftRailWidth as number)
        : fallback.leftRailWidth,
    rightInspectorOpen:
      typeof raw.rightInspectorOpen === 'boolean' ? raw.rightInspectorOpen : fallback.rightInspectorOpen,
    rightInspectorWidth:
      Number.isFinite(raw.rightInspectorWidth) &&
      (raw.rightInspectorWidth as number) >= 290 &&
      (raw.rightInspectorWidth as number) <= 460
        ? Math.round(raw.rightInspectorWidth as number)
        : fallback.rightInspectorWidth,
    showStatusBar: typeof raw.showStatusBar === 'boolean' ? raw.showStatusBar : fallback.showStatusBar,
    transportCompact:
      typeof raw.transportCompact === 'boolean' ? raw.transportCompact : fallback.transportCompact,
    splitPct:
      Number.isFinite(raw.splitPct) && (raw.splitPct as number) >= 24 && (raw.splitPct as number) <= 72
        ? Math.round(raw.splitPct as number)
        : fallback.splitPct,
  };
}

function loadPersistedWorkspace(): PersistedWorkspaceV3 {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const preset: WorkspacePresetId = parsed.preset === 'beginner' ? 'beginner' : 'producer';
      return {
        preset,
        showToolbarLabels:
          typeof parsed.showToolbarLabels === 'boolean' ? parsed.showToolbarLabels : true,
        reducedMotion: Boolean(parsed.reducedMotion),
        layouts: {
          beginner: sanitizeModeLayout(parsed.layouts?.beginner, DEFAULT_MODE_LAYOUTS.beginner),
          producer: sanitizeModeLayout(parsed.layouts?.producer, DEFAULT_MODE_LAYOUTS.producer),
        },
      };
    }
  } catch {
    // fall back cleanly to defaults
  }
  return {
    preset: 'producer',
    showToolbarLabels: true,
    reducedMotion: false,
    layouts: {
      beginner: { ...DEFAULT_MODE_LAYOUTS.beginner, modules: { ...DEFAULT_MODE_LAYOUTS.beginner.modules } },
      producer: { ...DEFAULT_MODE_LAYOUTS.producer, modules: { ...DEFAULT_MODE_LAYOUTS.producer.modules } },
    },
  };
}

function savePersistedWorkspace(data: PersistedWorkspaceV3): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage errors
  }
}

interface WorkspaceStore extends ModeLayoutPrefs {
  preset: WorkspacePresetId;
  showToolbarLabels: boolean;
  reducedMotion: boolean;
  layouts: Record<WorkspacePresetId, ModeLayoutPrefs>;

  // Unified modal/overlay & docked AI sidebar state
  showAiProducer: boolean;
  aiSidebarDocked: boolean;
  showFirstSongMission: boolean;
  showCompTempoModal: boolean;
  showCommandPalette: boolean;
  showChangelogModal: boolean;
  settingsInitialTab: SettingsTabId;
  audioStartupWarning: string | null;
  presetAppliedTick: number;
  automationFocus: { trackId: string; target: string; seedValue?: number; tick: number } | null;

  applyPreset: (preset: WorkspacePresetId) => void;
  toggleToolbarModule: (key: keyof ToolbarModules) => void;
  setLeftRailOpen: (open: boolean) => void;
  setLeftRailTab: (tab: LeftRailTab) => void;
  openLeftRailTab: (tab: LeftRailTab) => void;
  setLeftRailWidth: (w: number) => void;
  setRightInspectorOpen: (open: boolean) => void;
  setRightInspectorWidth: (w: number) => void;
  setShowStatusBar: (v: boolean) => void;
  setTransportCompact: (v: boolean) => void;
  setShowToolbarLabels: (v: boolean) => void;
  setSplitPct: (pct: number) => void;
  setReducedMotion: (v: boolean) => void;
  resetLayout: () => void;

  setShowAiProducer: (v: boolean) => void;
  setAiSidebarDocked: (v: boolean) => void;
  setShowFirstSongMission: (v: boolean) => void;
  setShowCompTempoModal: (v: boolean) => void;
  setShowCommandPalette: (v: boolean) => void;
  setShowChangelogModal: (v: boolean) => void;
  setSettingsInitialTab: (tab: SettingsTabId) => void;
  setAudioStartupWarning: (msg: string | null) => void;
  requestAutomateParam: (trackId: string, target: string, seedValue?: number) => void;
}

const initialPersisted = loadPersistedWorkspace();
const initialActive = initialPersisted.layouts[initialPersisted.preset];

if (typeof document !== 'undefined') {
  document.documentElement.setAttribute(
    'data-reduced-motion',
    initialPersisted.reducedMotion ? '1' : '0'
  );
}

function extractCurrentModeLayout(s: WorkspaceStore): ModeLayoutPrefs {
  return {
    modules: { ...s.modules },
    leftRailOpen: s.leftRailOpen,
    leftRailTab: s.leftRailTab,
    leftRailWidth: s.leftRailWidth,
    rightInspectorOpen: s.rightInspectorOpen,
    rightInspectorWidth: s.rightInspectorWidth,
    showStatusBar: s.showStatusBar,
    transportCompact: s.transportCompact,
    splitPct: s.splitPct,
  };
}

function persistState(s: WorkspaceStore): void {
  const updatedLayouts: Record<WorkspacePresetId, ModeLayoutPrefs> = {
    ...s.layouts,
    [s.preset]: extractCurrentModeLayout(s),
  };
  savePersistedWorkspace({
    preset: s.preset,
    showToolbarLabels: s.showToolbarLabels,
    reducedMotion: s.reducedMotion,
    layouts: updatedLayouts,
  });
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => {
  const updateActiveMode = (patch: Partial<ModeLayoutPrefs>) => {
    set((s) => {
      const nextMode: ModeLayoutPrefs = {
        ...extractCurrentModeLayout(s),
        ...patch,
      };
      return {
        ...nextMode,
        layouts: {
          ...s.layouts,
          [s.preset]: nextMode,
        },
      };
    });
    persistState(get());
  };

  return {
    preset: initialPersisted.preset,
    showToolbarLabels: initialPersisted.showToolbarLabels,
    reducedMotion: initialPersisted.reducedMotion,
    layouts: initialPersisted.layouts,
    ...initialActive,

    showAiProducer: false,
    aiSidebarDocked: true,
    showFirstSongMission: false,
    showCompTempoModal: false,
    showCommandPalette: false,
    showChangelogModal: false,
    settingsInitialTab: 'audio',
    audioStartupWarning: null,
    presetAppliedTick: 0,
    automationFocus: null,

    // Switch between Essential & Producer while preserving each mode's customized preferences!
    applyPreset: (nextPreset) => {
      set((s) => {
        const savedCurrent = extractCurrentModeLayout(s);
        const updatedLayouts: Record<WorkspacePresetId, ModeLayoutPrefs> = {
          ...s.layouts,
          [s.preset]: savedCurrent,
        };
        const target = updatedLayouts[nextPreset] || DEFAULT_MODE_LAYOUTS[nextPreset];
        return {
          preset: nextPreset,
          layouts: updatedLayouts,
          ...target,
          modules: { ...target.modules },
          presetAppliedTick: s.presetAppliedTick + 1,
        };
      });
      persistState(get());
    },

    toggleToolbarModule: (key) => {
      const cur = get().modules;
      updateActiveMode({ modules: { ...cur, [key]: !cur[key] } });
    },

    setLeftRailOpen: (leftRailOpen) => updateActiveMode({ leftRailOpen }),

    setLeftRailTab: (leftRailTab) => updateActiveMode({ leftRailTab }),

    openLeftRailTab: (tab) => {
      const st = get();
      if (st.leftRailOpen && st.leftRailTab === tab) {
        updateActiveMode({ leftRailOpen: false });
      } else {
        updateActiveMode({ leftRailOpen: true, leftRailTab: tab });
      }
    },

    setLeftRailWidth: (w) =>
      updateActiveMode({ leftRailWidth: Math.max(210, Math.min(380, Math.round(w))) }),

    setRightInspectorOpen: (rightInspectorOpen) => updateActiveMode({ rightInspectorOpen }),

    setRightInspectorWidth: (w) =>
      updateActiveMode({ rightInspectorWidth: Math.max(290, Math.min(460, Math.round(w))) }),

    setShowStatusBar: (showStatusBar) => updateActiveMode({ showStatusBar }),

    setTransportCompact: (transportCompact) => updateActiveMode({ transportCompact }),

    setSplitPct: (pct) =>
      updateActiveMode({ splitPct: Math.max(24, Math.min(72, Math.round(pct))) }),

    setShowToolbarLabels: (showToolbarLabels) => {
      set({ showToolbarLabels });
      persistState(get());
    },

    setReducedMotion: (reducedMotion) => {
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-reduced-motion', reducedMotion ? '1' : '0');
      }
      set({ reducedMotion });
      persistState(get());
    },

    // Reset current mode back to clean factory defaults
    resetLayout: () => {
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-reduced-motion', '0');
      }
      set((s) => {
        const defaults = {
          ...DEFAULT_MODE_LAYOUTS[s.preset],
          modules: { ...DEFAULT_MODE_LAYOUTS[s.preset].modules },
        };
        return {
          ...defaults,
          showToolbarLabels: true,
          reducedMotion: false,
          layouts: {
            ...s.layouts,
            [s.preset]: defaults,
          },
          presetAppliedTick: s.presetAppliedTick + 1,
        };
      });
      persistState(get());
    },

    setShowAiProducer: (showAiProducer) => set({ showAiProducer }),
    setAiSidebarDocked: (aiSidebarDocked) => set({ aiSidebarDocked }),
    setShowFirstSongMission: (showFirstSongMission) => set({ showFirstSongMission }),
    setShowCompTempoModal: (showCompTempoModal) => set({ showCompTempoModal }),
    setShowCommandPalette: (showCommandPalette) => set({ showCommandPalette }),
    setShowChangelogModal: (showChangelogModal) => set({ showChangelogModal }),
    setSettingsInitialTab: (settingsInitialTab) => set({ settingsInitialTab }),
    setAudioStartupWarning: (audioStartupWarning) => set({ audioStartupWarning }),
    requestAutomateParam: (trackId, target, seedValue) =>
      set((s) => ({
        automationFocus: {
          trackId,
          target,
          seedValue,
          tick: (s.automationFocus?.tick || 0) + 1,
        },
      })),
  };
});
