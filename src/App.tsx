import React, { useEffect, useRef, useState } from 'react';
import { Columns2, Grid3X3, LayoutList, Layers, Mic, Music2, Sliders, Volume2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { BottomTab, useDawStore } from './store/useDawStore';
import { usePlaybackStore } from './store/usePlaybackStore';
import { virgoBridge } from './ipc/virgoBridge';
import { McpConsentToast } from './components/McpConsentToast';
import { TransportBar } from './components/TransportBar';
import { VirgoTitleBar } from './components/VirgoTitleBar';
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
  const {
    init,
    theme,
    iconId,
    uiMode,
    setUiMode,
    activeBottomTab,
    setActiveBottomTab,
    workspaceLayout,
    setWorkspaceLayout,
    toggleWorkspaceFocus,
    showChannelRack,
    setShowChannelRack,
    arrangementTool,
    setArrangementTool,
    showInspector,
    setShowInspector,
    showSettingsModal,
    setShowSettingsModal,
    setShowGuideModal,
    setShowProjectModal,
    toast,
    busyLabel,
    isPlaying,
    play,
    pause,
    seek,
    toggleRecord,
    undo,
    redo,
    saveProject,
    updateTransport,
    selectedTrackId,
    updateTrackMixer,
    addTrack,
    splitSelectedClipAtPlayhead,
    duplicateSelectedClip,
    deleteSelectedClip,
    project,
  } = useDawStore(
    useShallow((s) => ({
      init: s.init,
      theme: s.theme,
      iconId: s.iconId,
      uiMode: s.uiMode,
      setUiMode: s.setUiMode,
      activeBottomTab: s.activeBottomTab,
      setActiveBottomTab: s.setActiveBottomTab,
      workspaceLayout: s.workspaceLayout,
      setWorkspaceLayout: s.setWorkspaceLayout,
      toggleWorkspaceFocus: s.toggleWorkspaceFocus,
      showChannelRack: s.showChannelRack,
      setShowChannelRack: s.setShowChannelRack,
      arrangementTool: s.arrangementTool,
      setArrangementTool: s.setArrangementTool,
      showInspector: s.showInspector,
      setShowInspector: s.setShowInspector,
      showSettingsModal: s.showSettingsModal,
      setShowSettingsModal: s.setShowSettingsModal,
      setShowGuideModal: s.setShowGuideModal,
      setShowProjectModal: s.setShowProjectModal,
      toast: s.toast,
      busyLabel: s.busyLabel,
      isPlaying: s.isPlaying,
      play: s.play,
      pause: s.pause,
      seek: s.seek,
      toggleRecord: s.toggleRecord,
      undo: s.undo,
      redo: s.redo,
      saveProject: s.saveProject,
      updateTransport: s.updateTransport,
      selectedTrackId: s.selectedTrackId,
      updateTrackMixer: s.updateTrackMixer,
      addTrack: s.addTrack,
      splitSelectedClipAtPlayhead: s.splitSelectedClipAtPlayhead,
      duplicateSelectedClip: s.duplicateSelectedClip,
      deleteSelectedClip: s.deleteSelectedClip,
      project: s.project,
    }))
  );

  const [keybinds, setKeybinds] = useState<KeybindMap>(() => loadKeybinds());
  const [showAiProducer, setShowAiProducer] = useState(false);
  const [showFirstSongMission, setShowFirstSongMission] = useState(false);
  const [showCompTempoModal, setShowCompTempoModal] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    const onOpenAi = () => setShowAiProducer(true);
    const onOpenMission = () => setShowFirstSongMission(true);
    const onOpenCompTempo = () => setShowCompTempoModal(true);
    window.addEventListener('virgo-open-ai-producer', onOpenAi);
    window.addEventListener('virgo-open-mission', onOpenMission);
    window.addEventListener('virgo-open-comp-tempo', onOpenCompTempo);
    return () => {
      window.removeEventListener('virgo-open-ai-producer', onOpenAi);
      window.removeEventListener('virgo-open-mission', onOpenMission);
      window.removeEventListener('virgo-open-comp-tempo', onOpenCompTempo);
    };
  }, []);

  useEffect(() => {
    const reload = () => setKeybinds(loadKeybinds());
    window.addEventListener(KEYBINDS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(KEYBINDS_CHANGED_EVENT, reload);
  }, []);

  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('virgo_daw_split_pct'));
      return Number.isFinite(saved) && saved >= 24 && saved <= 72 ? saved : 46;
    } catch {
      return 46;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('virgo_daw_split_pct', String(Math.round(splitPct)));
    } catch {
      // ignore storage errors
    }
  }, [splitPct]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    init();
    try {
      const savedZoom = Number(localStorage.getItem('virgo_ui_zoom') || '1');
      if (Number.isFinite(savedZoom) && savedZoom >= 0.8 && savedZoom <= 1.35 && savedZoom !== 1) {
        void virgoBridge.setZoomFactor(savedZoom);
      }
    } catch {
      // ignore
    }
  }, [init]);

  // Global Customizable DAW Keyboard Shortcuts (persisted in localStorage)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Do not intercept while rebinding/configuring inside Settings or typing in form fields
      if (showSettingsModal) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      // Always-available global shortcuts (even in Play Mode)
      if (matchesKeybind(e, keybinds.open_settings)) {
        e.preventDefault();
        setShowSettingsModal(true);
        return;
      }
      if (matchesKeybind(e, keybinds.open_guidebook)) {
        e.preventDefault();
        setShowGuideModal(true);
        return;
      }
      if (matchesKeybind(e, keybinds.open_sessions)) {
        e.preventDefault();
        setShowProjectModal(true);
        return;
      }
      if (matchesKeybind(e, keybinds.save)) {
        e.preventDefault();
        void saveProject();
        return;
      }
      if (matchesKeybind(e, keybinds.toggle_play_mode)) {
        e.preventDefault();
        setUiMode(uiMode === 'pro' ? 'play' : 'pro');
        return;
      }

      // Play Mode owns 1-4 / Q-R / A-F / Z-V / Space
      if (uiMode === 'play') return;

      if (matchesKeybind(e, keybinds.play_pause)) {
        e.preventDefault();
        isPlaying ? pause() : void play();
      } else if (matchesKeybind(e, keybinds.stop_return_zero)) {
        e.preventDefault();
        pause();
        seek(0);
      } else if (matchesKeybind(e, keybinds.record)) {
        e.preventDefault();
        void toggleRecord();
      } else if (matchesKeybind(e, keybinds.toggle_loop) && project) {
        e.preventDefault();
        void updateTransport({ loop_enabled: !project.transport.loop_enabled });
      } else if (matchesKeybind(e, keybinds.toggle_metronome) && project) {
        e.preventDefault();
        void updateTransport({ metronome_enabled: !project.transport.metronome_enabled });
      } else if (matchesKeybind(e, keybinds.nudge_back) && project) {
        e.preventDefault();
        const barBeats = project.transport.time_signature_num || 4;
        seek(Math.max(0, usePlaybackStore.getState().currentBeat - barBeats));
      } else if (matchesKeybind(e, keybinds.nudge_forward) && project) {
        e.preventDefault();
        const barBeats = project.transport.time_signature_num || 4;
        seek(usePlaybackStore.getState().currentBeat + barBeats);
      } else if (matchesKeybind(e, keybinds.undo)) {
        e.preventDefault();
        void undo();
      } else if (matchesKeybind(e, keybinds.redo) || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')) {
        e.preventDefault();
        void redo();
      } else if (matchesKeybind(e, keybinds.split_clip)) {
        e.preventDefault();
        void splitSelectedClipAtPlayhead();
      } else if (matchesKeybind(e, keybinds.duplicate_clip)) {
        e.preventDefault();
        void duplicateSelectedClip();
      } else if (matchesKeybind(e, keybinds.delete_clip)) {
        e.preventDefault();
        void deleteSelectedClip();
      } else if (matchesKeybind(e, keybinds.mute_track) && project && selectedTrackId) {
        e.preventDefault();
        const trk = project.tracks.find((t) => t.id === selectedTrackId);
        if (trk) void updateTrackMixer(trk.id, { mute: !trk.mute });
      } else if (matchesKeybind(e, keybinds.solo_track) && project && selectedTrackId) {
        e.preventDefault();
        const trk = project.tracks.find((t) => t.id === selectedTrackId);
        if (trk) void updateTrackMixer(trk.id, { solo: !trk.solo });
      } else if (matchesKeybind(e, keybinds.add_midi_track)) {
        e.preventDefault();
        const idx = (project?.tracks.length || 0) + 1;
        void addTrack(`Synth Track ${idx}`, 'midi');
      } else if (matchesKeybind(e, keybinds.tab_piano_roll)) {
        e.preventDefault();
        setActiveBottomTab('piano_roll');
      } else if (matchesKeybind(e, keybinds.tab_step_seq)) {
        e.preventDefault();
        setActiveBottomTab('step_seq');
      } else if (matchesKeybind(e, keybinds.tab_mixer)) {
        e.preventDefault();
        setActiveBottomTab('mixer');
      } else if (matchesKeybind(e, keybinds.tab_vocal_studio)) {
        e.preventDefault();
        setActiveBottomTab('vocal_studio');
      } else if (matchesKeybind(e, keybinds.tab_sfx_library)) {
        e.preventDefault();
        setActiveBottomTab('sfx_library');
      } else if (matchesKeybind(e, keybinds.toggle_inspector)) {
        e.preventDefault();
        setShowInspector(!showInspector);
      } else if (matchesKeybind(e, keybinds.focus_arrangement)) {
        e.preventDefault();
        toggleWorkspaceFocus('arrangement');
      } else if (matchesKeybind(e, keybinds.toggle_channel_rack)) {
        e.preventDefault();
        setShowChannelRack(!showChannelRack);
      } else if (matchesKeybind(e, keybinds.focus_piano_roll)) {
        e.preventDefault();
        toggleWorkspaceFocus('piano_roll');
      } else if (matchesKeybind(e, keybinds.focus_mixer)) {
        e.preventDefault();
        toggleWorkspaceFocus('mixer');
      } else if (matchesKeybind(e, keybinds.toggle_paint_mode)) {
        e.preventDefault();
        setArrangementTool(arrangementTool === 'paint' ? 'select' : 'paint');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    keybinds,
    showSettingsModal,
    uiMode,
    setUiMode,
    isPlaying,
    play,
    pause,
    seek,
    toggleRecord,
    undo,
    redo,
    saveProject,
    updateTransport,
    selectedTrackId,
    updateTrackMixer,
    addTrack,
    splitSelectedClipAtPlayhead,
    duplicateSelectedClip,
    deleteSelectedClip,
    setActiveBottomTab,
    toggleWorkspaceFocus,
    showChannelRack,
    setShowChannelRack,
    arrangementTool,
    setArrangementTool,
    showInspector,
    setShowInspector,
    setShowSettingsModal,
    setShowGuideModal,
    setShowProjectModal,
    project,
  ]);

  // Windows System Media Transport Controls (SMTC) + Hardware Keyboard Media Keys
  useEffect(() => {
    const mediaKeysEnabled = () => {
      try {
        return localStorage.getItem('virgo_media_keys_enabled') !== 'off';
      } catch {
        return true;
      }
    };

    const handleMediaAction = (action: 'play_pause' | 'stop' | 'prev' | 'next') => {
      if (!mediaKeysEnabled()) return;
      const barBeats = project?.transport.time_signature_num || 4;
      if (action === 'play_pause') {
        isPlaying ? pause() : void play();
      } else if (action === 'stop') {
        pause();
        seek(0);
      } else if (action === 'prev') {
        seek(Math.max(0, usePlaybackStore.getState().currentBeat - barBeats));
      } else if (action === 'next') {
        seek(usePlaybackStore.getState().currentBeat + barBeats);
      }
    };

    // Navigator MediaSession metadata & OS transport controls
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        if (project) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: project.name || 'Untitled Session',
            artist: 'Virgo Studio',
            album: `${project.transport.bpm} BPM · ${project.transport.key} ${project.transport.scale}`,
          });
        }
        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
        navigator.mediaSession.setActionHandler('play', () => {
          if (mediaKeysEnabled()) void play();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          if (mediaKeysEnabled()) pause();
        });
        navigator.mediaSession.setActionHandler('stop', () => {
          if (mediaKeysEnabled()) {
            pause();
            seek(0);
          }
        });
        navigator.mediaSession.setActionHandler('previoustrack', () => handleMediaAction('prev'));
        navigator.mediaSession.setActionHandler('nexttrack', () => handleMediaAction('next'));
      } catch {
        // ignore unsupported browser mediaSession handlers
      }
    }
  }, [isPlaying, play, pause, seek, project]);

  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const startResize = (e: React.MouseEvent) => {
    const startY = e.clientY;
    const startPct = splitPct;
    const totalH = Math.max(240, workspaceRef.current?.clientHeight || window.innerHeight - 58);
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

  const tabs: Array<{ id: BottomTab; label: string; icon: React.ReactNode }> = [
    { id: 'piano_roll', label: t('tab_piano_roll'), icon: <Music2 className="w-3.5 h-3.5" /> },
    { id: 'step_seq', label: t('tab_step_seq'), icon: <Grid3X3 className="w-3.5 h-3.5" /> },
    { id: 'mixer', label: t('tab_mixer'), icon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'vocal_studio', label: t('tab_vocal_studio'), icon: <Mic className="w-3.5 h-3.5" /> },
    { id: 'sfx_library', label: t('tab_sfx_library'), icon: <Volume2 className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="h-screen w-screen flex flex-col virgo-bg text-[var(--v-text)] overflow-hidden">
      <VirgoTitleBar />
      <TransportBar />

      {!project ? (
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
          <p className="text-xs text-[var(--v-muted)] font-mono mt-1.5">
            {t('loading_dsp')}
          </p>
          <div className="w-56 h-1.5 rounded-full bg-white/10 overflow-hidden mt-4 border border-white/5">
            <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] animate-pulse" />
          </div>
        </div>
      ) : uiMode === 'play' ? (
        <PlayModeView />
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Center Workspace: Split OR Full-Screen Focus (Arrangement F5 / Piano Roll F7 / Mixer F9) */}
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

            {/* Horizontal Resizer + Bottom Tab Bar + Full-Screen Focus Toggles */}
            <div
              onMouseDown={workspaceLayout === 'split' ? startResize : undefined}
              className={`min-h-8 py-0.5 virgo-panel border-y border-[var(--v-border)] px-3 flex items-center justify-between gap-2 shrink-0 select-none ${
                workspaceLayout === 'split' ? 'cursor-ns-resize' : ''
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
                      className={`px-3 py-1 rounded text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors border ${
                        isActive
                          ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]/60 shadow-[0_0_10px_-3px_var(--v-glow)]'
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

              {/* Native Workspace Focus Toggles (Split / F5 Arrangement / F6 Channel Rack / F7 Piano / F9 Mixer) */}
              <div
                className="flex items-center gap-1 shrink-0"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="flex items-center rounded-md border border-[var(--v-border)] bg-[var(--v-surface)] p-0.5 gap-0.5">
                  <button
                    onClick={() => setWorkspaceLayout('split')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                      workspaceLayout === 'split'
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/60'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)] border border-transparent'
                    }`}
                    title="Split View (Arrangement + Bottom Dock)"
                  >
                    <Columns2 className="w-3 h-3" /> Split
                  </button>
                  <button
                    onClick={() => toggleWorkspaceFocus('arrangement')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                      workspaceLayout === 'arrangement'
                        ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/60'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)] border border-transparent'
                    }`}
                    title="Full-Screen Arrangement (F5)"
                  >
                    <LayoutList className="w-3 h-3" /> F5
                  </button>
                  <button
                    onClick={() => setShowChannelRack(!showChannelRack)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                      showChannelRack
                        ? 'bg-amber-400/20 text-amber-300 border border-amber-400/60'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)] border border-transparent'
                    }`}
                    title="Floating Channel Rack Overlay (F6)"
                  >
                    <Layers className="w-3 h-3" /> Rack F6
                  </button>
                  <button
                    onClick={() => toggleWorkspaceFocus('piano_roll')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                      workspaceLayout === 'piano_roll'
                        ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/60'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)] border border-transparent'
                    }`}
                    title="Full-Screen Piano Roll (F7)"
                  >
                    <Music2 className="w-3 h-3" /> F7
                  </button>
                  <button
                    onClick={() => toggleWorkspaceFocus('mixer')}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                      workspaceLayout === 'mixer'
                        ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/60'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)] border border-transparent'
                    }`}
                    title="Full-Screen Console Mixer (F9)"
                  >
                    <Sliders className="w-3 h-3" /> F9
                  </button>
                </div>
                <div className="hidden 2xl:block shrink-0 text-[10px] font-mono text-[var(--v-muted)] ml-1">
                  {t('shortcut_hint')}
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

          {/* Right Panel: CapCut-Style Properties, Voice Changer, Speed & Instrument Inspector */}
          <ClipPropertiesInspector />
        </div>
      )}

      {/* Overlays & Drawers */}
      <VirgoTooltipLayer />
      <ChannelRackOverlay />
      <BrainMemoryDrawer />
      <MixAnalyzerModal />
      <ProjectSessionModal />
      <ThemeSettingsModal />
      <GuidebookModal />
      <SpotlightTour />
      <McpConsentToast />
      <AiProducerPanel open={showAiProducer} onClose={() => setShowAiProducer(false)} />
      <FirstSongMissionModal open={showFirstSongMission} onClose={() => setShowFirstSongMission(false)} />
      <TakeCompingAndTempoPanel open={showCompTempoModal} onClose={() => setShowCompTempoModal(false)} />

      {/* Busy Indicator */}
      {busyLabel && (
        <div className="fixed bottom-4 left-4 z-50 virgo-panel border border-[var(--v-primary-yellow)]/60 text-[var(--v-primary-yellow)] px-3.5 py-2 rounded-md shadow-xl text-xs font-mono flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--v-primary-green)] animate-ping" />
          <span>{busyLabel}</span>
        </div>
      )}

      {/* Agent Live-Sync / Action Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-md shadow-xl text-xs font-mono border ${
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
