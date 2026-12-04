import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Download,
  FolderOpen,
  Gamepad2,
  Grid3X3,
  Layers,
  LayoutTemplate,
  Mic,
  Music2,
  PanelLeft,
  PanelRight,
  Plus,
  Save,
  Search,
  Settings,
  Sliders,
  Sparkles,
  Terminal,
  Trophy,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface PaletteAction {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPaletteModal: React.FC = () => {
  const open = useWorkspaceStore((s) => s.showCommandPalette);
  const setOpen = useWorkspaceStore((s) => s.setShowCommandPalette);
  const applyLayoutPreset = useWorkspaceStore((s) => s.applyLayoutPreset);
  const toggleLayoutLocked = useWorkspaceStore((s) => s.toggleLayoutLocked);
  const layoutLocked = useWorkspaceStore((s) => s.layoutLocked);
  const leftRailOpen = useWorkspaceStore((s) => s.leftRailOpen);
  const setLeftRailOpen = useWorkspaceStore((s) => s.setLeftRailOpen);
  const setShowAiProducer = useWorkspaceStore((s) => s.setShowAiProducer);
  const setShowFirstSongMission = useWorkspaceStore((s) => s.setShowFirstSongMission);
  const setShowCompTempoModal = useWorkspaceStore((s) => s.setShowCompTempoModal);
  const setSettingsInitialTab = useWorkspaceStore((s) => s.setSettingsInitialTab);
  const setShowProjectHub = useWorkspaceStore((s) => s.setShowProjectHub);

  const uiMode = useDawStore((s) => s.uiMode);
  const setUiMode = useDawStore((s) => s.setUiMode);
  const setActiveBottomTab = useDawStore((s) => s.setActiveBottomTab);
  const setWorkspaceLayout = useDawStore((s) => s.setWorkspaceLayout);
  const showInspector = useDawStore((s) => s.showInspector);
  const setShowInspector = useDawStore((s) => s.setShowInspector);
  const showChannelRack = useDawStore((s) => s.showChannelRack);
  const setShowChannelRack = useDawStore((s) => s.setShowChannelRack);
  const setShowProjectModal = useDawStore((s) => s.setShowProjectModal);
  const setShowSettingsModal = useDawStore((s) => s.setShowSettingsModal);
  const setShowAnalyzerModal = useDawStore((s) => s.setShowAnalyzerModal);
  const setShowGuideModal = useDawStore((s) => s.setShowGuideModal);
  const saveProject = useDawStore((s) => s.saveProject);
  const addTrack = useDawStore((s) => s.addTrack);
  const notify = useDawStore((s) => s.notify);

  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setCursor(0);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  const actions = useMemo<PaletteAction[]>(
    () => [
      {
        id: 'mode-toggle',
        label: uiMode === 'pro' ? 'Switch to Play Mode (Groovebox)' : 'Switch to Pro Studio DAW',
        category: 'Workspace',
        shortcut: 'Tab',
        icon: <Gamepad2 className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />,
        run: () => {
          setShowProjectHub(false, true);
          setUiMode(uiMode === 'pro' ? 'play' : 'pro');
        },
      },
      {
        id: 'mode-vocal-studio',
        label: 'Switch to Vocal Studio Mode (Singing Synth)',
        category: 'Workspace',
        icon: <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />,
        run: () => {
          setShowProjectHub(false, false);
          setUiMode('vocal');
        },
      },
      {
        id: 'mode-visualizer-studio',
        label: 'Switch to Visualizer Studio (Music Video & Custom Scenes)',
        category: 'Workspace',
        icon: <Sparkles className="w-3.5 h-3.5 text-sky-400" />,
        run: () => {
          setShowProjectHub(false, true);
          setUiMode('visualizer');
        },
      },
      {
        id: 'layout-sound-design',
        label: 'Layout: Sound Design (Instruments + SFX Split-Stacked)',
        category: 'Workspace',
        icon: <LayoutTemplate className="w-3.5 h-3.5 text-emerald-400" />,
        run: () => {
          applyLayoutPreset('sound_design');
          notify('Applied Sound Design stacked layout', 'ui');
        },
      },
      {
        id: 'layout-minimal',
        label: 'Layout: Clean Canvas (All Side & Bottom Docks Collapsed)',
        category: 'Workspace',
        icon: <LayoutTemplate className="w-3.5 h-3.5 text-sky-400" />,
        run: () => {
          applyLayoutPreset('minimal');
          notify('Applied Clean Canvas layout', 'ui');
        },
      },
      {
        id: 'layout-lock',
        label: layoutLocked ? 'Unlock Dock Layout (Allow Panel Dragging)' : 'Lock Dock Layout (Prevent Accidental Panel Moves)',
        category: 'Workspace',
        shortcut: 'Alt+L',
        icon: <LayoutTemplate className="w-3.5 h-3.5 text-amber-400" />,
        run: () => {
          toggleLayoutLocked();
          notify(layoutLocked ? 'Dock Layout Unlocked' : 'Dock Layout Locked', 'ui');
        },
      },
      {
        id: 'add-synth',
        label: 'Add Synth Track (MIDI)',
        category: 'Tracks',
        shortcut: 'Ctrl+Shift+T',
        icon: <Plus className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />,
        run: () => void addTrack('Synth Track', 'midi'),
      },
      {
        id: 'add-sf2',
        label: 'Add Acoustic / Orchestral Track (.sf2)',
        category: 'Tracks',
        icon: <Music2 className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />,
        run: () => void addTrack('Acoustic SF2', 'sf2'),
      },
      {
        id: 'add-drums',
        label: 'Add Drum Machine Track',
        category: 'Tracks',
        icon: <Grid3X3 className="w-3.5 h-3.5 text-[var(--v-support-purple)]" />,
        run: () => void addTrack('Drums', 'drums'),
      },
      {
        id: 'add-vocal',
        label: 'Add Audio / Vocal Track',
        category: 'Tracks',
        icon: <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />,
        run: () => void addTrack('Vocal Track', 'audio'),
      },
      {
        id: 'view-piano',
        label: 'Open Piano Roll Editor',
        category: 'Views',
        shortcut: '1',
        icon: <Music2 className="w-3.5 h-3.5 text-sky-400" />,
        run: () => {
          setUiMode('pro');
          setActiveBottomTab('piano_roll');
          setWorkspaceLayout('split');
        },
      },
      {
        id: 'view-mixer',
        label: 'Open Console Mixer & FX',
        category: 'Views',
        shortcut: '3 / F9',
        icon: <Sliders className="w-3.5 h-3.5 text-amber-400" />,
        run: () => {
          setUiMode('pro');
          setActiveBottomTab('mixer');
          setWorkspaceLayout('split');
        },
      },
      {
        id: 'view-vocals',
        label: 'Open Vocal Studio (DiffSinger ONNX / Auto-Tune)',
        category: 'Views',
        shortcut: '4',
        icon: <Mic className="w-3.5 h-3.5 text-pink-400" />,
        run: () => {
          setUiMode('pro');
          setActiveBottomTab('vocal_studio');
          setWorkspaceLayout('split');
        },
      },
      {
        id: 'view-sfx',
        label: 'Open SFX Library',
        category: 'Views',
        shortcut: '5',
        icon: <Volume2 className="w-3.5 h-3.5 text-amber-300" />,
        run: () => {
          setUiMode('pro');
          setActiveBottomTab('sfx_library');
          setWorkspaceLayout('split');
        },
      },
      {
        id: 'toggle-browser',
        label: leftRailOpen ? 'Hide Left Studio Browser Rail' : 'Show Left Studio Browser Rail',
        category: 'Panels',
        shortcut: 'Alt+B',
        icon: <PanelLeft className="w-3.5 h-3.5" />,
        run: () => setLeftRailOpen(!leftRailOpen),
      },
      {
        id: 'toggle-inspector',
        label: showInspector ? 'Hide Right Properties Inspector' : 'Show Right Properties Inspector',
        category: 'Panels',
        shortcut: 'I',
        icon: <PanelRight className="w-3.5 h-3.5" />,
        run: () => setShowInspector(!showInspector),
      },
      {
        id: 'toggle-rack',
        label: showChannelRack ? 'Hide Channel Rack Overlay' : 'Show Channel Rack Overlay',
        category: 'Panels',
        shortcut: 'F6',
        icon: <Layers className="w-3.5 h-3.5" />,
        run: () => setShowChannelRack(!showChannelRack),
      },
      {
        id: 'tool-mix-doctor',
        label: 'Open Mix Doctor (LUFS & Auto-Fix)',
        category: 'Studio Tools',
        icon: <Wand2 className="w-3.5 h-3.5 text-amber-300" />,
        run: () => setShowAnalyzerModal(true, 'doctor'),
      },
      {
        id: 'tool-export',
        label: 'Export Master WAV / FLAC / MP3 / Stems',
        category: 'Studio Tools',
        icon: <Download className="w-3.5 h-3.5 text-emerald-400" />,
        run: () => setShowAnalyzerModal(true, 'export'),
      },
      {
        id: 'tool-ai-producer',
        label: 'Open Virgo AI Producer (Dry/Wet Sandbox)',
        category: 'Studio Tools',
        icon: <Sparkles className="w-3.5 h-3.5 text-emerald-300" />,
        run: () => setShowAiProducer(true),
      },
      {
        id: 'tool-comp-tempo',
        label: 'Open Tempo / Meter Map & Take Comping',
        category: 'Studio Tools',
        icon: <Clock className="w-3.5 h-3.5 text-amber-300" />,
        run: () => setShowCompTempoModal(true),
      },
      {
        id: 'tool-mission',
        label: 'Open 20-Minute First Song Mission',
        category: 'Help',
        icon: <Trophy className="w-3.5 h-3.5 text-amber-400" />,
        run: () => setShowFirstSongMission(true),
      },
      {
        id: 'file-save',
        label: 'Save Project to Disk',
        category: 'File',
        shortcut: 'Ctrl+S',
        icon: <Save className="w-3.5 h-3.5 text-emerald-400" />,
        run: () => void saveProject(),
      },
      {
        id: 'file-sessions',
        label: 'Sessions & New Project Manager',
        category: 'File',
        shortcut: 'Ctrl+O',
        icon: <FolderOpen className="w-3.5 h-3.5 text-amber-300" />,
        run: () => setShowProjectModal(true),
      },
      {
        id: 'open-settings',
        label: 'Open Studio Settings',
        category: 'Settings',
        shortcut: 'Ctrl+,',
        icon: <Settings className="w-3.5 h-3.5" />,
        run: () => {
          setSettingsInitialTab('audio');
          setShowSettingsModal(true);
        },
      },
      {
        id: 'open-diagnostics',
        label: 'Open Crash Logs & Diagnostics Bundle',
        category: 'Diagnostics',
        icon: <Terminal className="w-3.5 h-3.5 text-rose-400" />,
        run: () => {
          setSettingsInitialTab('diagnostics');
          setShowSettingsModal(true);
        },
      },
      {
        id: 'open-guide',
        label: 'Open Beginner Studio Guidebook',
        category: 'Help',
        shortcut: 'F1',
        icon: <Search className="w-3.5 h-3.5 text-sky-400" />,
        run: () => setShowGuideModal(true),
      },
    ],
    [
      uiMode,
      leftRailOpen,
      showInspector,
      showChannelRack,
      setUiMode,
      applyLayoutPreset,
      toggleLayoutLocked,
      layoutLocked,
      setShowInspector,
      notify,
      addTrack,
      setActiveBottomTab,
      setWorkspaceLayout,
      setLeftRailOpen,
      setShowChannelRack,
      setShowAnalyzerModal,
      setShowAiProducer,
      setShowCompTempoModal,
      setShowFirstSongMission,
      saveProject,
      setShowProjectModal,
      setSettingsInitialTab,
      setShowSettingsModal,
      setShowGuideModal,
    ]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        (a.shortcut || '').toLowerCase().includes(q)
    );
  }, [actions, query]);

  if (!open) return null;

  const runAction = (action: PaletteAction) => {
    setOpen(false);
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-xs flex items-start justify-center pt-[12vh] p-4 virgo-modal-backdrop"
      onClick={() => setOpen(false)}
    >
      <div
        className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-lg shadow-2xl overflow-hidden virgo-modal-enter"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="virgo-accent-bar" />
        <div className="px-3.5 py-2.5 border-b border-[var(--v-border)] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[var(--v-primary-green)] shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => Math.min(filtered.length - 1, c + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              } else if (e.key === 'Enter' && filtered[cursor]) {
                e.preventDefault();
                runAction(filtered[cursor]);
              }
            }}
            placeholder="Type a command, view, track, or setting…"
            className="flex-1 bg-transparent text-xs text-[var(--v-text)] placeholder:text-[var(--v-muted)] focus:outline-none"
          />
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded virgo-surface border border-[var(--v-border)] text-[var(--v-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--v-muted)]">
              No matching commands found.
            </div>
          ) : (
            filtered.map((action, idx) => {
              const active = idx === cursor;
              return (
                <button
                  key={action.id}
                  onMouseEnter={() => setCursor(idx)}
                  onClick={() => runAction(action)}
                  className={`w-full px-3 py-2 rounded-lg text-left flex items-center justify-between gap-3 transition-colors ${
                    active
                      ? 'bg-[var(--v-elevated)] text-[var(--v-text)]'
                      : 'text-[var(--v-muted)] hover:bg-[var(--v-surface)] hover:text-[var(--v-text)]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="shrink-0">{action.icon}</span>
                    <span className="text-xs font-medium truncate">{action.label}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[9.5px] font-mono uppercase text-[var(--v-muted)] opacity-75">
                      {action.category}
                    </span>
                    {action.shortcut && (
                      <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded virgo-bg border border-[var(--v-border)] text-[var(--v-primary-yellow)]">
                        {action.shortcut}
                      </kbd>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
