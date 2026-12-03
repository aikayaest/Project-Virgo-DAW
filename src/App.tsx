import React, { useEffect, useRef, useState } from 'react';
import { Grid3X3, Mic, Music2, Sliders, Volume2 } from 'lucide-react';
import { BottomTab, useDawStore } from './store/useDawStore';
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
import { ProjectSessionModal } from './components/ProjectSessionModal';
import { ThemeSettingsModal } from './components/ThemeSettingsModal';
import { PlayModeView } from './components/PlayModeView';
import { GuidebookModal } from './components/GuidebookModal';
import { SpotlightTour } from './components/SpotlightTour';

export default function App() {
  const {
    init,
    theme,
    iconId,
    uiMode,
    activeBottomTab,
    setActiveBottomTab,
    toast,
    busyLabel,
    isPlaying,
    play,
    pause,
    toggleRecord,
    undo,
    redo,
    saveProject,
    updateTransport,
    splitSelectedClipAtPlayhead,
    duplicateSelectedClip,
    setShowSettingsModal,
    project,
  } = useDawStore();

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
        (window as any).aetherDesktop?.setZoomFactor?.(savedZoom);
      }
    } catch {
      // ignore
    }
  }, [init]);

  // Global Pro Studio Keyboard Shortcuts (disabled while Play Mode owns 1-4 / Q-R / Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (uiMode === 'play') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        isPlaying ? pause() : play();
      } else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        toggleRecord();
      } else if (e.key.toLowerCase() === 'l' && !e.ctrlKey && project) {
        e.preventDefault();
        updateTransport({ loop_enabled: !project.transport.loop_enabled });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveProject();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        splitSelectedClipAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelectedClip();
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        setShowSettingsModal(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uiMode, isPlaying, play, pause, toggleRecord, undo, redo, saveProject, updateTransport, splitSelectedClipAtPlayhead, duplicateSelectedClip, setShowSettingsModal, project]);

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
    { id: 'piano_roll', label: 'Piano Roll (MIDI)', icon: <Music2 className="w-3.5 h-3.5" /> },
    { id: 'step_seq', label: 'Step Sequencer', icon: <Grid3X3 className="w-3.5 h-3.5" /> },
    { id: 'mixer', label: 'Console Mixer & FX', icon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'vocal_studio', label: 'Vocaloid & AI Voices', icon: <Mic className="w-3.5 h-3.5" /> },
    { id: 'sfx_library', label: 'SFX Library', icon: <Volume2 className="w-3.5 h-3.5" /> },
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
              alt="Virgo DAW"
              className="relative w-20 h-20 rounded-2xl shadow-2xl border border-[var(--v-border)]"
            />
          </div>
          <h1 className="text-lg font-bold tracking-wider bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
            VIRGO DAW
          </h1>
          <p className="text-xs text-[var(--v-muted)] font-mono mt-1.5">
            Warming up Python DSP &amp; Audio Lab engine…
          </p>
          <div className="w-56 h-1.5 rounded-full bg-white/10 overflow-hidden mt-4 border border-white/5">
            <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] animate-pulse" />
          </div>
        </div>
      ) : uiMode === 'play' ? (
        <PlayModeView />
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Center Workspace: Top Arrangement + Draggable Divider + Bottom Editor Dock */}
          <div ref={workspaceRef} className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
            <div data-tour="pro-arrangement" style={{ height: `${splitPct}%` }} className="min-h-0 overflow-hidden">
              <ArrangementView />
            </div>

            {/* Horizontal Resizer + Bottom Tab Bar */}
            <div
              onMouseDown={startResize}
              className="min-h-8 py-0.5 virgo-panel border-y border-[var(--v-border)] px-3 flex items-center justify-between gap-2 cursor-ns-resize shrink-0 select-none"
            >
              <div data-tour="pro-tabs" className="flex items-center gap-1 overflow-x-auto" onMouseDown={(e) => e.stopPropagation()}>
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setActiveBottomTab(t.id)}
                    className={`px-3 py-1 rounded text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors border ${
                      activeBottomTab === t.id
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]/60 shadow-[0_0_10px_-3px_var(--v-glow)]'
                        : 'text-[var(--v-muted)] border-transparent hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
                    }`}
                  >
                    <span className={activeBottomTab === t.id ? 'text-[var(--v-primary-green)]' : ''}>
                      {t.icon}
                    </span>
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
              <div className="hidden xl:block shrink-0 text-[10px] font-mono text-[var(--v-muted)]">
                Space: Play · Ctrl+B: Split · Ctrl+D: Dup · Ctrl+Z/Y: Undo/Redo · Ctrl+S: Save
              </div>
            </div>

            {/* Active Editor Dock */}
            <div data-tour="pro-editor" style={{ height: `${100 - splitPct}%` }} className="min-h-0 overflow-hidden">
              {activeBottomTab === 'piano_roll' && <PianoRoll />}
              {activeBottomTab === 'step_seq' && <StepSequencer />}
              {activeBottomTab === 'mixer' && <MixerView />}
              {activeBottomTab === 'vocal_studio' && <VocalStudio />}
              {activeBottomTab === 'sfx_library' && <SfxLibraryPanel />}
            </div>
          </div>

          {/* Right Panel: CapCut-Style Properties, Voice Changer, Speed & Instrument Inspector */}
          <ClipPropertiesInspector />
        </div>
      )}

      {/* Overlays & Drawers */}
      <BrainMemoryDrawer />
      <MixAnalyzerModal />
      <ProjectSessionModal />
      <ThemeSettingsModal />
      <GuidebookModal />
      <SpotlightTour />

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
