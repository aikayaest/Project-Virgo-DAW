import { create } from 'zustand';

export type WorkspacePresetId = 'beginner' | 'standard' | 'producer';
export type LeftRailTab = 'instruments' | 'sfx' | 'plugins' | 'vault';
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
  mcpBadge: boolean;
  helpGuide: boolean;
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
    mcpBadge: false,
    helpGuide: true,
  },
  standard: {
    sessionControls: true,
    undoRedo: true,
    tempoTap: true,
    keyScale: true,
    masterMeters: true,
    studioTools: true,
    proTools: false,
    mcpBadge: false,
    helpGuide: true,
  },
  producer: {
    sessionControls: true,
    undoRedo: true,
    tempoTap: true,
    keyScale: true,
    masterMeters: true,
    studioTools: true,
    proTools: true,
    mcpBadge: true,
    helpGuide: false,
  },
};

const STORAGE_KEY = 'virgo_workspace_layout_v2';

interface PersistedWorkspace {
  preset: WorkspacePresetId;
  modules: ToolbarModules;
  leftRailOpen: boolean;
  leftRailTab: LeftRailTab;
  leftRailWidth: number;
  rightInspectorWidth: number;
  showStatusBar: boolean;
  transportCompact: boolean;
  reducedMotion: boolean;
}

const DEFAULT_PERSISTED: PersistedWorkspace = {
  preset: 'standard',
  modules: { ...PRESET_MODULES.standard },
  leftRailOpen: true,
  leftRailTab: 'instruments',
  leftRailWidth: 264,
  rightInspectorWidth: 356,
  showStatusBar: false,
  transportCompact: false,
  reducedMotion: false,
};

function loadPersistedWorkspace(): PersistedWorkspace {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PERSISTED;
    const parsed = JSON.parse(raw);
    const preset: WorkspacePresetId =
      parsed.preset === 'beginner' || parsed.preset === 'producer' ? parsed.preset : 'standard';
    return {
      preset,
      modules: { ...PRESET_MODULES[preset], ...(parsed.modules || {}) },
      leftRailOpen: typeof parsed.leftRailOpen === 'boolean' ? parsed.leftRailOpen : true,
      leftRailTab:
        parsed.leftRailTab === 'sfx' || parsed.leftRailTab === 'plugins' || parsed.leftRailTab === 'vault'
          ? parsed.leftRailTab
          : 'instruments',
      leftRailWidth:
        Number.isFinite(parsed.leftRailWidth) && parsed.leftRailWidth >= 210 && parsed.leftRailWidth <= 380
          ? parsed.leftRailWidth
          : 264,
      rightInspectorWidth:
        Number.isFinite(parsed.rightInspectorWidth) &&
        parsed.rightInspectorWidth >= 290 &&
        parsed.rightInspectorWidth <= 460
          ? parsed.rightInspectorWidth
          : 356,
      showStatusBar: typeof parsed.showStatusBar === 'boolean' ? parsed.showStatusBar : true,
      transportCompact: Boolean(parsed.transportCompact),
      reducedMotion: Boolean(parsed.reducedMotion),
    };
  } catch {
    return DEFAULT_PERSISTED;
  }
}

function savePersistedWorkspace(s: PersistedWorkspace): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore storage errors
  }
}

interface WorkspaceStore extends PersistedWorkspace {
  // Unified modal/overlay state (replaces window.dispatchEvent CustomEvent hacks)
  showAiProducer: boolean;
  showFirstSongMission: boolean;
  showCompTempoModal: boolean;
  showCommandPalette: boolean;
  showChangelogModal: boolean;
  settingsInitialTab: SettingsTabId;
  audioStartupWarning: string | null;
  presetAppliedTick: number;

  applyPreset: (preset: WorkspacePresetId) => void;
  toggleToolbarModule: (key: keyof ToolbarModules) => void;
  setLeftRailOpen: (open: boolean) => void;
  setLeftRailTab: (tab: LeftRailTab) => void;
  openLeftRailTab: (tab: LeftRailTab) => void;
  setLeftRailWidth: (w: number) => void;
  setRightInspectorWidth: (w: number) => void;
  setShowStatusBar: (v: boolean) => void;
  setTransportCompact: (v: boolean) => void;
  setReducedMotion: (v: boolean) => void;
  resetLayout: () => void;

  setShowAiProducer: (v: boolean) => void;
  setShowFirstSongMission: (v: boolean) => void;
  setShowCompTempoModal: (v: boolean) => void;
  setShowCommandPalette: (v: boolean) => void;
  setShowChangelogModal: (v: boolean) => void;
  setSettingsInitialTab: (tab: SettingsTabId) => void;
  setAudioStartupWarning: (msg: string | null) => void;
}

const initial = loadPersistedWorkspace();
if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('data-reduced-motion', initial.reducedMotion ? '1' : '0');
}

function persistSlice(s: WorkspaceStore): void {
  savePersistedWorkspace({
    preset: s.preset,
    modules: s.modules,
    leftRailOpen: s.leftRailOpen,
    leftRailTab: s.leftRailTab,
    leftRailWidth: s.leftRailWidth,
    rightInspectorWidth: s.rightInspectorWidth,
    showStatusBar: s.showStatusBar,
    transportCompact: s.transportCompact,
    reducedMotion: s.reducedMotion,
  });
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => ({
  ...initial,
  showAiProducer: false,
  showFirstSongMission: false,
  showCompTempoModal: false,
  showCommandPalette: false,
  showChangelogModal: false,
  settingsInitialTab: 'audio',
  audioStartupWarning: null,
  presetAppliedTick: 0,

  applyPreset: (preset) => {
    const nextModules = { ...PRESET_MODULES[preset] };
    const leftRailOpen = preset !== 'beginner';
    const showStatusBar = preset === 'producer';
    const transportCompact = preset === 'producer';
    set((s) => ({
      preset,
      modules: nextModules,
      leftRailOpen,
      showStatusBar,
      transportCompact,
      presetAppliedTick: s.presetAppliedTick + 1,
    }));
    persistSlice(get());
  },

  toggleToolbarModule: (key) => {
    const cur = get().modules;
    set({ modules: { ...cur, [key]: !cur[key] } });
    persistSlice(get());
  },

  setLeftRailOpen: (leftRailOpen) => {
    set({ leftRailOpen });
    persistSlice(get());
  },

  setLeftRailTab: (leftRailTab) => {
    set({ leftRailTab });
    persistSlice(get());
  },

  openLeftRailTab: (tab) => {
    const st = get();
    if (st.leftRailOpen && st.leftRailTab === tab) {
      set({ leftRailOpen: false });
    } else {
      set({ leftRailOpen: true, leftRailTab: tab });
    }
    persistSlice(get());
  },

  setLeftRailWidth: (w) => {
    set({ leftRailWidth: Math.max(210, Math.min(380, Math.round(w))) });
    persistSlice(get());
  },

  setRightInspectorWidth: (w) => {
    set({ rightInspectorWidth: Math.max(290, Math.min(460, Math.round(w))) });
    persistSlice(get());
  },

  setShowStatusBar: (showStatusBar) => {
    set({ showStatusBar });
    persistSlice(get());
  },

  setTransportCompact: (transportCompact) => {
    set({ transportCompact });
    persistSlice(get());
  },

  setReducedMotion: (reducedMotion) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-reduced-motion', reducedMotion ? '1' : '0');
    }
    set({ reducedMotion });
    persistSlice(get());
  },

  resetLayout: () => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-reduced-motion', '0');
    }
    set((s) => ({
      ...DEFAULT_PERSISTED,
      modules: { ...PRESET_MODULES.standard },
      presetAppliedTick: s.presetAppliedTick + 1,
    }));
    persistSlice(get());
  },

  setShowAiProducer: (showAiProducer) => set({ showAiProducer }),
  setShowFirstSongMission: (showFirstSongMission) => set({ showFirstSongMission }),
  setShowCompTempoModal: (showCompTempoModal) => set({ showCompTempoModal }),
  setShowCommandPalette: (showCommandPalette) => set({ showCommandPalette }),
  setShowChangelogModal: (showChangelogModal) => set({ showChangelogModal }),
  setSettingsInitialTab: (settingsInitialTab) => set({ settingsInitialTab }),
  setAudioStartupWarning: (audioStartupWarning) => set({ audioStartupWarning }),
}));
