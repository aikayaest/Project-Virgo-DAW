import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Columns2,
  FolderOpen,
  Grid3X3,
  LayoutList,
  Layers,
  Mic,
  Music2,
  PanelRightOpen,
  RotateCcw,
  Sliders,
  Volume2,
} from 'lucide-react';
import { BottomTab, useDawStore } from './store/useDawStore';
import { usePlaybackStore } from './store/usePlaybackStore';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import { virgoBridge } from './ipc/virgoBridge';
import { McpConsentToast } from './components/McpConsentToast';
import { TransportBar } from './components/TransportBar';
import { VirgoTitleBar } from './components/VirgoTitleBar';
import { StudioBrowserRail } from './components/StudioBrowserRail';
import { StudioStatusBar } from './components/StudioStatusBar';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { ArrangementView } from './components/ArrangementView';
import { PianoRoll } from './components/PianoRoll';
import { StepSequencer } from './components/StepSequencer';
import { MixerView } from './components/MixerView';
import { VocalStudio } from './components/VocalStudio';
import { SfxLibraryPanel } from './components/SfxLibraryPanel';
import { ClipPropertiesInspector } from './components/ClipPropertiesInspector';
import { MixAnalyzerModal } from './components/MixAnalyzerModal';
import { BrainMemoryDrawer } from './components/BrainMemoryDrawer';
import { ChannelRackOverlay } from './components/ChannelRackOverlay';
import { VirgoTooltipLayer } from './components/VirgoTooltipLayer';
import { ProjectSessionModal } from './components/ProjectSessionModal';
import { ThemeSettingsModal } from './components/ThemeSettingsModal';
import { PlayModeView } from './components/PlayModeView';
import { GuidebookModal } from './components/GuidebookModal';
import { SpotlightTour } from './components/SpotlightTour';
import { AiProducerPanel } from './components/AiProducerPanel';
import { FirstSongMissionModal } from './components/FirstSongMissionModal';
import { TakeCompingAndTempoPanel } from './components/TakeCompingAndTempoPanel';
import {
  KEYBINDS_CHANGED_EVENT,
  KeybindMap,
  loadKeybinds,
  matchesKeybind,
} from './data/keybinds';
import { useI18n } from './data/i18n';

export default function App() {
  // Granular Zustand selectors — prevents root re-renders on unrelated store updates!
  const init = useDawStore((s) => s.init);
  const initError = useDawStore((s) => s.initError);
  const hasProject = useDawStore((s) => Boolean(s.project));
  const projectName = useDawStore((s) => s.project?.name || '');
  const projectBpm = useDawStore((s) => s.project?.transport.bpm || 120);
  const projectKey = useDawStore((s) => s.project?.transport.key || 'C');
  const projectScale = useDawStore((s) => s.project?.transport.scale || 'minor');
  const theme = useDawStore((s) => s.theme);
  const iconId = useDawStore((s) => s.iconId);
  const uiMode = useDawStore((s) => s.uiMode);
  const activeBottomTab = useDawStore((s) => s.activeBottomTab);
  const setActiveBottomTab = useDawStore((s) => s.setActiveBottomTab);
  const workspaceLayout = useDawStore((s) => s.workspaceLayout);
  const setWorkspaceLayout = useDawStore((s) => s.setWorkspaceLayout);
  const toggleWorkspaceFocus = useDawStore((s) => s.toggleWorkspaceFocus);
  const showChannelRack = useDawStore((s) => s.showChannelRack);
  const setShowChannelRack = useDawStore((s) => s.setShowChannelRack);
  const showInspector = useDawStore((s) => s.showInspector);
  const setShowInspector = useDawStore((s) => s.setShowInspector);
  const toast = useDawStore((s) => s.toast);
  const busyLabel = useDawStore((s) => s.busyLabel);
  const isPlaying = useDawStore((s) => s.isPlaying);

  const showAiProducer = useWorkspaceStore((s) => s.showAiProducer);
  const setShowAiProducer = useWorkspaceStore((s) => s.setShowAiProducer);
  const aiSidebarDocked = useWorkspaceStore((s) => s.aiSidebarDocked);
  const showFirstSongMission = useWorkspaceStore((s) => s.showFirstSongMission);
  const setShowFirstSongMission = useWorkspaceStore((s) => s.setShowFirstSongMission);
  const showCompTempoModal = useWorkspaceStore((s) => s.showCompTempoModal);
  const setShowCompTempoModal = useWorkspaceStore((s) => s.setShowCompTempoModal);
  const rightInspectorOpen = useWorkspaceStore((s) => s.rightInspectorOpen);
  const setRightInspectorOpen = useWorkspaceStore((s) => s.setRightInspectorOpen);
  const rightInspectorWidth = useWorkspaceStore((s) => s.rightInspectorWidth);
  const setRightInspectorWidth = useWorkspaceStore((s) => s.setRightInspectorWidth);
  const splitPct = useWorkspaceStore((s) => s.splitPct);
  const setSplitPct = useWorkspaceStore((s) => s.setSplitPct);

  const [keybinds, setKeybinds] = useState<KeybindMap>(() => loadKeybinds());
  const { t } = useI18n();

  useEffect(() => {
    const reload = () => setKeybinds(loadKeybinds());
    window.addEventListener(KEYBINDS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(KEYBINDS_CHANGED_EVENT, reload);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    void init();
    try {
      const savedZoom = Number(localStorage.getItem('virgo_ui_zoom') || '1');
      if (Number.isFinite(savedZoom) && savedZoom >= 0.8 && savedZoom <= 1.35 && savedZoom !== 1) {
        void virgoBridge.setZoomFactor(savedZoom);
      }
    } catch {
      // ignore
    }
  }, [init]);

  // Global Customizable DAW Keyboard Shortcuts (cleanly guarded when ANY modal or text input is focused)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      const daw = useDawStore.getState();
      const ws = useWorkspaceStore.getState();

      // Command Palette (Ctrl+K) works unless Settings is actively rebinding
      if (!daw.showSettingsModal && matchesKeybind(e, keybinds.command_palette)) {
        e.preventDefault();
        ws.setShowCommandPalette(!ws.showCommandPalette);
        return;
      }

      // Pause all workspace shortcuts while ANY blocking modal is open! (Docked AI sidebar stays non-blocking!)
      const anyModal =
        daw.showSettingsModal ||
        daw.showProjectModal ||
        daw.showAnalyzerModal ||
        daw.showGuideModal ||
        (ws.showAiProducer && !ws.aiSidebarDocked) ||
        ws.showFirstSongMission ||
        ws.showCompTempoModal ||
        ws.showCommandPalette ||
        ws.showChangelogModal;
      if (anyModal) return;

      // Global shortcuts available in both Pro Studio and Play Mode
      if (matchesKeybind(e, keybinds.open_settings)) {
        e.preventDefault();
        daw.setShowSettingsModal(true);
        return;
      }
      if (matchesKeybind(e, keybinds.open_guidebook)) {
        e.preventDefault();
        daw.setShowGuideModal(true);
        return;
      }
      if (matchesKeybind(e, keybinds.open_sessions)) {
        e.preventDefault();
        daw.setShowProjectModal(true);
        return;
      }
      if (matchesKeybind(e, keybinds.save)) {
        e.preventDefault();
        void daw.saveProject();
        return;
      }
      if (matchesKeybind(e, keybinds.toggle_play_mode)) {
        e.preventDefault();
        daw.setUiMode(daw.uiMode === 'pro' ? 'play' : 'pro');
        return;
      }

      // Play Mode handles its own Space / Undo / Piano keys
      if (daw.uiMode === 'play') return;

      const proj = daw.project;
      if (matchesKeybind(e, keybinds.play_pause)) {
        e.preventDefault();
        daw.isPlaying ? daw.pause() : void daw.play();
      } else if (matchesKeybind(e, keybinds.stop_return_zero)) {
        e.preventDefault();
        daw.stop();
      } else if (matchesKeybind(e, keybinds.record)) {
        e.preventDefault();
        void daw.toggleRecord();
      } else if (matchesKeybind(e, keybinds.toggle_loop) && proj) {
        e.preventDefault();
        void daw.updateTransport({ loop_enabled: !proj.transport.loop_enabled });
      } else if (matchesKeybind(e, keybinds.toggle_metronome) && proj) {
        e.preventDefault();
        void daw.updateTransport({ metronome_enabled: !proj.transport.metronome_enabled });
      } else if (matchesKeybind(e, keybinds.nudge_back) && proj) {
        e.preventDefault();
        const barBeats = proj.transport.time_signature_num || 4;
        daw.seek(Math.max(0, usePlaybackStore.getState().currentBeat - barBeats));
      } else if (matchesKeybind(e, keybinds.nudge_forward) && proj) {
        e.preventDefault();
        const barBeats = proj.transport.time_signature_num || 4;
        daw.seek(usePlaybackStore.getState().currentBeat + barBeats);
      } else if (matchesKeybind(e, keybinds.undo)) {
        e.preventDefault();
        void daw.undo();
      } else if (
        matchesKeybind(e, keybinds.redo) ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        void daw.redo();
      } else if (matchesKeybind(e, keybinds.split_clip)) {
        e.preventDefault();
        void daw.splitSelectedClipAtPlayhead();
      } else if (matchesKeybind(e, keybinds.duplicate_clip)) {
        e.preventDefault();
        void daw.duplicateSelectedClip();
      } else if (matchesKeybind(e, keybinds.delete_clip)) {
        e.preventDefault();
        void daw.deleteSelectedClip();
      } else if (matchesKeybind(e, keybinds.mute_track) && proj && daw.selectedTrackId) {
        e.preventDefault();
        const trk = proj.tracks.find((tr) => tr.id === daw.selectedTrackId);
        if (trk) void daw.updateTrackMixer(trk.id, { mute: !trk.mute });
      } else if (matchesKeybind(e, keybinds.solo_track) && proj && daw.selectedTrackId) {
        e.preventDefault();
        const trk = proj.tracks.find((tr) => tr.id === daw.selectedTrackId);
        if (trk) void daw.updateTrackMixer(trk.id, { solo: !trk.solo });
      } else if (matchesKeybind(e, keybinds.add_midi_track)) {
        e.preventDefault();
        const idx = (proj?.tracks.length || 0) + 1;
        void daw.addTrack(`Synth Track ${idx}`, 'midi');
      } else if (matchesKeybind(e, keybinds.tab_piano_roll)) {
        e.preventDefault();
        daw.setActiveBottomTab('piano_roll');
      } else if (matchesKeybind(e, keybinds.tab_step_seq)) {
        e.preventDefault();
        daw.setActiveBottomTab('step_seq');
      } else if (matchesKeybind(e, keybinds.tab_mixer)) {
        e.preventDefault();
        daw.setActiveBottomTab('mixer');
      } else if (matchesKeybind(e, keybinds.tab_vocal_studio)) {
        e.preventDefault();
        daw.setActiveBottomTab('vocal_studio');
      } else if (matchesKeybind(e, keybinds.tab_sfx_library)) {
        e.preventDefault();
        ws.openLeftRailTab('sfx');
      } else if (matchesKeybind(e, keybinds.toggle_inspector)) {
        e.preventDefault();
        daw.setShowInspector(!daw.showInspector);
      } else if (matchesKeybind(e, keybinds.toggle_left_rail)) {
        e.preventDefault();
        ws.setLeftRailOpen(!ws.leftRailOpen);
      } else if (matchesKeybind(e, keybinds.focus_arrangement)) {
        e.preventDefault();
        daw.toggleWorkspaceFocus('arrangement');
      } else if (matchesKeybind(e, keybinds.toggle_channel_rack)) {
        e.preventDefault();
        daw.setShowChannelRack(!daw.showChannelRack);
      } else if (matchesKeybind(e, keybinds.focus_piano_roll)) {
        e.preventDefault();
        daw.toggleWorkspaceFocus('piano_roll');
      } else if (matchesKeybind(e, keybinds.focus_mixer)) {
        e.preventDefault();
        daw.toggleWorkspaceFocus('mixer');
      } else if (matchesKeybind(e, keybinds.toggle_paint_mode)) {
        e.preventDefault();
        daw.setArrangementTool(daw.arrangementTool === 'paint' ? 'select' : 'paint');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [keybinds]);

  // Restore remembered Right Inspector state on startup AND whenever Essential <-> Producer switches
  const presetAppliedTick = useWorkspaceStore((s) => s.presetAppliedTick);
  const inspectorSyncTargetRef = useRef<boolean | null>(null);
  useEffect(() => {
    const target = useWorkspaceStore.getState().rightInspectorOpen;
    if (useDawStore.getState().showInspector !== target) {
      inspectorSyncTargetRef.current = target;
      setShowInspector(target);
    } else {
      inspectorSyncTargetRef.current = null;
    }
  }, [presetAppliedTick, setShowInspector]);

  // Persist manual Right Inspector toggles into the active mode's saved layout
  useEffect(() => {
    if (inspectorSyncTargetRef.current !== null) {
      if (showInspector === inspectorSyncTargetRef.current) {
        inspectorSyncTargetRef.current = null;
      }
      return;
    }
    if (showInspector !== rightInspectorOpen) {
      setRightInspectorOpen(showInspector);
    }
  }, [showInspector, rightInspectorOpen, setRightInspectorOpen]);

  // Windows System Media Transport Controls (SMTC)
  useEffect(() => {
    const mediaKeysEnabled = () => {
      try {
        return localStorage.getItem('virgo_media_keys_enabled') !== 'off';
      } catch {
        return true;
      }
    };
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        if (hasProject) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: projectName || 'Untitled Session',
            artist: 'Virgo Studio',
            album: `${projectBpm} BPM · ${projectKey} ${projectScale}`,
          });
        }
        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
        navigator.mediaSession.setActionHandler('play', () => {
          if (mediaKeysEnabled()) void useDawStore.getState().play();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          if (mediaKeysEnabled()) useDawStore.getState().pause();
        });
        navigator.mediaSession.setActionHandler('stop', () => {
          if (mediaKeysEnabled()) useDawStore.getState().stop();
        });
      } catch {
        // ignore unsupported browser mediaSession handlers
      }
    }
  }, [isPlaying, hasProject, projectName, projectBpm, projectKey, projectScale]);

  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const startVerticalResize = (e: React.MouseEvent) => {
    const startY = e.clientY;
    const startPct = splitPct;
    const totalH = Math.max(240, workspaceRef.current?.clientHeight || window.innerHeight - 90);
    const onMove = (me: MouseEvent) => {
      const dy = me.clientY - startY;
      setSplitPct(Math.max(24, Math.min(72, startPct + (dy / totalH) * 100)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startInspectorResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const origW = rightInspectorWidth;
    const onMove = (me: MouseEvent) => {
      setRightInspectorWidth(origW - (me.clientX - startX));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const tabs: Array<{ id: BottomTab; label: string; icon: React.ReactNode }> = [
    { id: 'piano_roll', label: t('tab_piano_roll'), icon: <Music2 className="w-3.5 h-3.5" /> },
    { id: 'step_seq', label: t('tab_step_seq'), icon: <Grid3X3 className="w-3.5 h-3.5" /> },
    { id: 'mixer', label: t('tab_mixer'), icon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'vocal_studio', label: t('tab_vocal_studio'), icon: <Mic className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="h-screen w-screen flex flex-col virgo-bg text-[var(--v-text)] overflow-hidden">
      <VirgoTitleBar />
      <TransportBar />

      {!hasProject ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none">
          <div className="relative mb-5">
            <div className="absolute -inset-4 rounded-full bg-[var(--v-primary-green)]/15 blur-xl animate-pulse" />
            <img
              src={`./icons/${iconId}.svg`}
              alt="Virgo Studio"
              className="relative w-20 h-20 rounded-2xl shadow-2xl border border-[var(--v-border)]"
            />
          </div>
          <h1 className="text-lg font-bold tracking-wider bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
            VIRGO STUDIO
          </h1>

          {initError ? (
            <div className="mt-4 max-w-md virgo-card p-4 space-y-3 border-rose-500/45 virgo-modal-enter">
              <div className="flex items-center justify-center gap-2 text-rose-400 text-xs font-semibold">
                <AlertTriangle className="w-4 h-4" />
                <span>Could not start studio session</span>
              </div>
              <p className="text-[11px] font-mono text-[var(--v-muted)] break-words">
                {initError}
              </p>
              <div className="flex items-center justify-center gap-2">
                <button onClick={() => void init()} className="virgo-cta-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5">
                  <RotateCcw className="w-3.5 h-3.5" /> Retry Connection
                </button>
                {virgoBridge.isDesktop() && (
                  <button
                    onClick={() =>
                      void virgoBridge.logsTail(1).then((r) => {
                        if (r.logs_dir) void virgoBridge.openExportsFolder(r.logs_dir);
                      })
                    }
                    className="studio-btn py-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Open Logs
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <p className="text-xs text-[var(--v-muted)] font-mono mt-1.5">
                {t('loading_dsp')}
              </p>
              <div className="w-56 h-1.5 rounded-full bg-white/10 overflow-hidden mt-4 border border-[var(--v-border-soft)]">
                <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] animate-pulse" />
              </div>
            </>
          )}
        </div>
      ) : uiMode === 'play' ? (
        <PlayModeView />
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Collapsible & Resizable Left Studio Browser Rail */}
          <StudioBrowserRail />

          {/* Center Workspace: Arrangement + Resizable Bottom Editor Dock */}
          <div ref={workspaceRef} className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative">
            {workspaceLayout !== 'piano_roll' && workspaceLayout !== 'mixer' && (
              <div
                data-tour="pro-arrangement"
                style={workspaceLayout === 'arrangement' ? undefined : { height: `${splitPct}%` }}
                className={workspaceLayout === 'arrangement' ? 'flex-1 min-h-0 overflow-hidden' : 'min-h-0 overflow-hidden'}
              >
                <ArrangementView />
              </div>
            )}

            {/* Horizontal Resizer + Bottom Dock Tab Bar + Focus Toggles */}
            <div
              onMouseDown={workspaceLayout === 'split' ? startVerticalResize : undefined}
              className={`min-h-8 py-0.5 virgo-panel border-y border-[var(--v-border)] px-3 flex items-center justify-between gap-2 shrink-0 select-none group ${
                workspaceLayout === 'split' ? 'cursor-ns-resize hover:border-t-[var(--v-primary-green)]/60 transition-colors' : ''
              }`}
            >
              <div data-tour="pro-tabs" className="flex items-center gap-1 overflow-x-auto" onMouseDown={(e) => e.stopPropagation()}>
                {tabs.map((tab) => {
                  const isActive =
                    workspaceLayout !== 'arrangement' && activeBottomTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => {
                        setActiveBottomTab(tab.id);
                        if (workspaceLayout === 'arrangement') {
                          setWorkspaceLayout('split');
                        } else if (workspaceLayout === 'piano_roll' && tab.id !== 'piano_roll') {
                          setWorkspaceLayout(tab.id === 'mixer' ? 'mixer' : 'split');
                        } else if (workspaceLayout === 'mixer' && tab.id !== 'mixer') {
                          setWorkspaceLayout(tab.id === 'piano_roll' ? 'piano_roll' : 'split');
                        }
                      }}
                      className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all virgo-press border ${
                        isActive
                          ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]/55 shadow-[0_0_10px_-3px_var(--v-glow)]'
                          : 'text-[var(--v-muted)] border-transparent hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
                      }`}
                    >
                      <span className={isActive ? 'text-[var(--v-primary-green)]' : ''}>
                        {tab.icon}
                      </span>
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Workspace Focus Toggles */}
              <div
                className="flex items-center gap-1 shrink-0"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="flex items-center rounded-md border border-[var(--v-border)] virgo-surface p-0.5 gap-0.5">
                  <button
                    onClick={() => setWorkspaceLayout('split')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                      workspaceLayout === 'split'
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                    title="Split View (Arrangement + Editor Dock)"
                  >
                    <Columns2 className="w-3 h-3" /> Split
                  </button>
                  <button
                    onClick={() => toggleWorkspaceFocus('arrangement')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                      workspaceLayout === 'arrangement'
                        ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)]'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                    title="Full-Screen Arrangement (F5)"
                  >
                    <LayoutList className="w-3 h-3" /> F5
                  </button>
                  <button
                    onClick={() => setShowChannelRack(!showChannelRack)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                      showChannelRack
                        ? 'bg-amber-400/20 text-amber-400'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                    title="Floating Channel Rack Overlay (F6)"
                  >
                    <Layers className="w-3 h-3" /> F6
                  </button>
                  <button
                    onClick={() => toggleWorkspaceFocus('piano_roll')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                      workspaceLayout === 'piano_roll'
                        ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)]'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                    title="Full-Screen Piano Roll (F7)"
                  >
                    <Music2 className="w-3 h-3" /> F7
                  </button>
                  <button
                    onClick={() => toggleWorkspaceFocus('mixer')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                      workspaceLayout === 'mixer'
                        ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)]'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                    title="Full-Screen Console Mixer (F9)"
                  >
                    <Sliders className="w-3 h-3" /> F9
                  </button>
                </div>
              </div>
            </div>

            {/* Active Editor Dock */}
            {workspaceLayout !== 'arrangement' && (
              <div
                data-tour="pro-editor"
                style={workspaceLayout === 'split' ? { height: `${100 - splitPct}%` } : undefined}
                className={workspaceLayout === 'split' ? 'min-h-0 overflow-hidden' : 'flex-1 min-h-0 overflow-hidden'}
              >
                {activeBottomTab === 'piano_roll' && <PianoRoll />}
                {activeBottomTab === 'step_seq' && <StepSequencer />}
                {activeBottomTab === 'mixer' && <MixerView />}
                {activeBottomTab === 'vocal_studio' && <VocalStudio />}
                {activeBottomTab === 'sfx_library' && <SfxLibraryPanel />}
              </div>
            )}
          </div>

          {/* Resizable Right Properties Inspector (with always-accessible collapsed reopen tab!) */}
          {showInspector ? (
            <>
              <div
                onMouseDown={startInspectorResize}
                className="virgo-resizer-x"
                title="Drag to resize Properties Inspector"
              />
              <ClipPropertiesInspector />
            </>
          ) : (
            <div className="w-8 shrink-0 virgo-titlebar border-l border-[var(--v-border)] flex flex-col items-center py-2.5 select-none">
              <button
                onClick={() => setShowInspector(true)}
                className="p-1.5 rounded-md text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] hover:bg-[var(--v-surface)] transition-all virgo-press flex flex-col items-center gap-2"
                title="Open Properties, Instrument & FX Inspector (I)"
              >
                <PanelRightOpen className="w-4 h-4" />
                <span
                  className="text-[9.5px] font-mono uppercase tracking-widest opacity-85"
                  style={{ writingMode: 'vertical-rl' }}
                >
                  Inspector
                </span>
              </button>
            </div>
          )}

          {/* Docked Non-Blocking AI Producer Sidebar (timeline stays 100% live & scrollable!) */}
          {showAiProducer && aiSidebarDocked && (
            <AiProducerPanel open docked onClose={() => setShowAiProducer(false)} />
          )}
        </div>
      )}

      {/* Slim Bottom Status Bar */}
      {hasProject && <StudioStatusBar />}

      {/* Overlays & Modals */}
      <VirgoTooltipLayer />
      <CommandPaletteModal />
      <ChannelRackOverlay />
      <BrainMemoryDrawer />
      <MixAnalyzerModal />
      <ProjectSessionModal />
      <ThemeSettingsModal />
      <GuidebookModal />
      <SpotlightTour />
      <McpConsentToast />
      {!aiSidebarDocked && (
        <AiProducerPanel open={showAiProducer} docked={false} onClose={() => setShowAiProducer(false)} />
      )}
      <FirstSongMissionModal open={showFirstSongMission} onClose={() => setShowFirstSongMission(false)} />
      <TakeCompingAndTempoPanel open={showCompTempoModal} onClose={() => setShowCompTempoModal(false)} />

      {/* Busy Indicator */}
      {busyLabel && (
        <div className="fixed bottom-9 left-4 z-50 virgo-panel border border-[var(--v-primary-yellow)]/60 text-[var(--v-primary-yellow)] px-3.5 py-2 rounded-lg shadow-xl text-xs font-mono flex items-center gap-2 virgo-toast-enter">
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--v-primary-green)] animate-ping" />
          <span>{busyLabel}</span>
        </div>
      )}

      {/* Action / Agent Toast */}
      {toast && (
        <div
          className={`fixed bottom-9 right-4 z-50 px-3.5 py-2 rounded-lg shadow-xl text-xs font-mono border virgo-toast-enter ${
            toast.source === 'mcp'
              ? 'bg-emerald-950/95 border-[var(--v-primary-green)] text-[var(--v-primary-yellow)]'
              : toast.source === 'error'
              ? 'bg-rose-950/95 border-rose-400/70 text-rose-200'
              : 'virgo-panel border-[var(--v-support-purple)] text-[var(--v-text)]'
          }`}
        >
          {toast.summary}
        </div>
      )}
    </div>
  );
}
