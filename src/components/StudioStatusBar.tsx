import React from 'react';
import {
  AlertTriangle,
  Cpu,
  Layers,
  PanelLeft,
  PanelRight,
  Radio,
  Search,
  Terminal,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useI18n } from '../data/i18n';

/** Isolated 30 Hz leaf component so CPU / underrun updates never re-render the rest of the Status Bar. */
const LiveEngineTelemetryLeaf: React.FC = () => {
  const cpuLoadPct = usePlaybackStore((s) => s.meters.cpuLoadPct);
  const underruns = usePlaybackStore((s) => s.underruns);
  const sampleRate = usePlaybackStore((s) => s.sampleRate);
  const bufferFrames = usePlaybackStore((s) => s.bufferFrames);
  const nativeActive = usePlaybackStore((s) => s.nativeEngineActive);

  const latencyMs = sampleRate > 0 ? ((bufferFrames / sampleRate) * 1000).toFixed(1) : '5.3';

  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-[var(--v-muted)]">
      <Cpu className="w-3 h-3 text-[var(--v-primary-green)]" />
      <span>{nativeActive ? 'WASAPI' : 'WebAudio'}</span>
      <span className="opacity-40">·</span>
      <span>{(sampleRate / 1000).toFixed(1)}kHz</span>
      <span className="opacity-40">/</span>
      <span>{bufferFrames} smp ({latencyMs}ms)</span>
      <span className="opacity-40">·</span>
      <span className={underruns > 0 ? 'text-amber-400 font-semibold' : ''}>
        DSP {Math.round(cpuLoadPct)}%{underruns > 0 ? ` · ${underruns} xrun` : ''}
      </span>
    </span>
  );
};

export const StudioStatusBar: React.FC = () => {
  const showStatusBar = useWorkspaceStore((s) => s.showStatusBar);
  const leftRailOpen = useWorkspaceStore((s) => s.leftRailOpen);
  const setLeftRailOpen = useWorkspaceStore((s) => s.setLeftRailOpen);
  const audioStartupWarning = useWorkspaceStore((s) => s.audioStartupWarning);
  const setShowCommandPalette = useWorkspaceStore((s) => s.setShowCommandPalette);
  const setSettingsInitialTab = useWorkspaceStore((s) => s.setSettingsInitialTab);

  const wsConnected = useDawStore((s) => s.wsConnected);
  const showInspector = useDawStore((s) => s.showInspector);
  const setShowInspector = useDawStore((s) => s.setShowInspector);
  const showChannelRack = useDawStore((s) => s.showChannelRack);
  const setShowChannelRack = useDawStore((s) => s.setShowChannelRack);
  const setShowSettingsModal = useDawStore((s) => s.setShowSettingsModal);
  const problemsCount = useDawStore((s) => s.projectProblems.length);
  const arrangementTool = useDawStore((s) => s.arrangementTool);
  const uiMode = useDawStore((s) => s.uiMode);

  const { lang } = useI18n();
  const tr = lang === 'tr';

  if (!showStatusBar) return null;

  const openSettingsTab = (tab: 'audio' | 'diagnostics') => {
    setSettingsInitialTab(tab);
    setShowSettingsModal(true);
  };

  return (
    <footer className="h-6 shrink-0 virgo-titlebar border-t border-[var(--v-border)] px-2.5 flex items-center justify-between gap-2 text-[10px] select-none z-30">
      {/* Left: Engine health + MCP + Problems */}
      <div className="flex items-center gap-2.5 min-w-0">
        {audioStartupWarning ? (
          <button
            onClick={() => openSettingsTab('audio')}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/50 hover:bg-amber-500/30 transition-colors"
            title={audioStartupWarning}
          >
            <AlertTriangle className="w-3 h-3" />
            <span className="font-mono font-semibold">Audio Offline — Fix Device</span>
          </button>
        ) : (
          <button
            onClick={() => openSettingsTab('audio')}
            className="hover:text-[var(--v-text)] transition-colors"
            title="Click to configure Native WASAPI audio device, sample rate & buffer size"
          >
            <LiveEngineTelemetryLeaf />
          </button>
        )}

        <div className="h-3 w-px bg-[var(--v-border)] hidden md:block" />

        <span
          className={`hidden md:inline-flex items-center gap-1 font-mono ${
            wsConnected ? 'text-[var(--v-primary-green)]' : 'text-rose-400'
          }`}
          title="Native Named-Pipe MCP Bridge (zero open TCP ports)"
        >
          <Radio className={`w-2.5 h-2.5 ${wsConnected ? 'animate-pulse' : ''}`} />
          <span>{wsConnected ? 'MCP Ready' : 'Offline'}</span>
        </span>

        {problemsCount > 0 && (
          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-mono">
            {problemsCount} problem{problemsCount > 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Center: Contextual Quick Tip / Command Palette hint */}
      <button
        onClick={() => setShowCommandPalette(true)}
        className="hidden lg:inline-flex items-center gap-1.5 text-[var(--v-muted)] hover:text-[var(--v-text)] transition-colors font-mono"
        title="Open Quick Command Palette (Ctrl+K)"
      >
        <Search className="w-3 h-3" />
        <span>
          {uiMode === 'play'
            ? tr
              ? 'Play Mode · Ctrl+K Komut Paleti · Space Oynat'
              : 'Play Mode · Ctrl+K Commands · Space Play'
            : tr
            ? `Araç: ${arrangementTool === 'paint' ? 'Fırça (B)' : 'Seç (B)'} · Ctrl+K Komut Paleti`
            : `Tool: ${arrangementTool === 'paint' ? 'Paint (B)' : 'Select (B)'} · Ctrl+K Commands`}
        </span>
      </button>

      {/* Right: Quick Panel & Diagnostics Toggles */}
      <div className="flex items-center gap-1 shrink-0">
        {uiMode === 'pro' && (
          <>
            <button
              onClick={() => setLeftRailOpen(!leftRailOpen)}
              className={`px-1.5 py-0.5 rounded inline-flex items-center gap-1 transition-colors ${
                leftRailOpen
                  ? 'text-[var(--v-primary-green)] bg-[var(--v-surface)]'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
              title="Toggle Left Studio Browser (Alt+B)"
            >
              <PanelLeft className="w-3 h-3" />
              <span className="hidden sm:inline">{tr ? 'Tarayıcı' : 'Browser'}</span>
            </button>
            <button
              onClick={() => setShowChannelRack(!showChannelRack)}
              className={`px-1.5 py-0.5 rounded inline-flex items-center gap-1 transition-colors ${
                showChannelRack
                  ? 'text-[var(--v-primary-yellow)] bg-[var(--v-surface)]'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
              title="Toggle Floating Channel Rack (F6)"
            >
              <Layers className="w-3 h-3" />
              <span className="hidden sm:inline">Rack</span>
            </button>
            <button
              onClick={() => setShowInspector(!showInspector)}
              className={`px-1.5 py-0.5 rounded inline-flex items-center gap-1 transition-colors ${
                showInspector
                  ? 'text-[var(--v-accent-blue)] bg-[var(--v-surface)]'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
              title="Toggle Right Inspector (I)"
            >
              <PanelRight className="w-3 h-3" />
              <span className="hidden sm:inline">{tr ? 'Denetleyici' : 'Inspector'}</span>
            </button>
            <div className="h-3 w-px bg-[var(--v-border)] mx-0.5" />
          </>
        )}
        <button
          onClick={() => openSettingsTab('diagnostics')}
          className="px-1.5 py-0.5 rounded inline-flex items-center gap-1 text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] transition-colors"
          title="Open Diagnostics, Crash Logs & Bug Report Exporter"
        >
          <Terminal className="w-3 h-3" />
          <span className="hidden sm:inline">{tr ? 'Günlükler' : 'Logs'}</span>
        </button>
      </div>
    </footer>
  );
};
