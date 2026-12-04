import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Radio,
  Save,
  Terminal,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useI18n } from '../data/i18n';

/** Isolated 30 Hz leaf so live audio telemetry never re-renders the rest of the Status Bar. */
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
      <span>
        {bufferFrames} smp ({latencyMs}ms)
      </span>
      <span className="opacity-40">·</span>
      <span className={underruns > 0 ? 'text-amber-400 font-semibold' : ''}>
        DSP {Math.round(cpuLoadPct)}%{underruns > 0 ? ` · ${underruns} xrun` : ''}
      </span>
    </span>
  );
};

/** Strictly single-purpose bottom status strip: live engine telemetry, MCP bridge state & Logs shortcut. */
export const StudioStatusBar: React.FC = () => {
  const showStatusBar = useWorkspaceStore((s) => s.showStatusBar);
  const audioStartupWarning = useWorkspaceStore((s) => s.audioStartupWarning);
  const setSettingsInitialTab = useWorkspaceStore((s) => s.setSettingsInitialTab);

  const wsConnected = useDawStore((s) => s.wsConnected);
  const autosaveEnabled = useDawStore((s) => s.autosaveEnabled);
  const dirtyOnDisk = useDawStore((s) => s.dirtyOnDisk);
  const saveProject = useDawStore((s) => s.saveProject);
  const setShowSettingsModal = useDawStore((s) => s.setShowSettingsModal);
  const problemsCount = useDawStore((s) => s.projectProblems.length);

  const { lang } = useI18n();
  const tr = lang === 'tr';

  if (!showStatusBar) return null;

  const openSettingsTab = (tab: 'audio' | 'workflow' | 'diagnostics') => {
    setSettingsInitialTab(tab);
    setShowSettingsModal(true);
  };

  return (
    <footer className="h-6 shrink-0 virgo-titlebar border-t border-[var(--v-border)] px-3 flex items-center justify-between gap-2 text-[10px] select-none z-30">
      <div className="flex items-center gap-2.5 min-w-0">
        {audioStartupWarning ? (
          <button
            onClick={() => openSettingsTab('audio')}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/50 hover:bg-amber-500/30 transition-colors"
            data-vtip-title="Audio Engine Offline"
            data-vtip-desc={audioStartupWarning}
          >
            <AlertTriangle className="w-3 h-3" />
            <span className="font-mono font-semibold">Audio Offline — Fix Device</span>
          </button>
        ) : (
          <button
            onClick={() => openSettingsTab('audio')}
            className="hover:text-[var(--v-text)] transition-colors"
            data-vtip-title="Native Audio Engine Telemetry"
            data-vtip-desc="Click to configure WASAPI audio device, sample rate, buffer latency & MIDI ports."
          >
            <LiveEngineTelemetryLeaf />
          </button>
        )}

        <div className="h-3 w-px bg-[var(--v-border)]" />

        <span
          className={`inline-flex items-center gap-1 font-mono ${
            wsConnected ? 'text-[var(--v-primary-green)]' : 'text-rose-400'
          }`}
          data-vtip-title={wsConnected ? 'MCP Agent Bridge: Ready' : 'MCP Agent Bridge: Offline'}
          data-vtip-desc="Secure local Named-Pipe bridge connecting AI coding agents directly to Virgo Studio with zero open TCP ports."
        >
          <Radio className={`w-2.5 h-2.5 ${wsConnected ? 'animate-pulse' : ''}`} />
          <span>{wsConnected ? 'MCP Ready' : 'MCP Offline'}</span>
        </span>

        <div className="h-3 w-px bg-[var(--v-border)]" />

        <button
          onClick={() => (dirtyOnDisk ? void saveProject() : openSettingsTab('workflow'))}
          className={`inline-flex items-center gap-1 font-mono transition-colors ${
            dirtyOnDisk
              ? 'text-amber-400 hover:text-amber-300 font-semibold'
              : autosaveEnabled
              ? 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              : 'text-amber-300/80 hover:text-amber-200'
          }`}
          data-vtip-title={
            dirtyOnDisk
              ? tr
                ? 'Kaydedilmemiş Değişiklikler'
                : 'Unsaved Changes'
              : autosaveEnabled
              ? tr
                ? 'Otomatik Kayıt Aktif'
                : 'Auto-Save Active'
              : tr
                ? 'Otomatik Kayıt Kapalı'
                : 'Auto-Save Paused'
          }
          data-vtip-key="Ctrl+S"
          data-vtip-desc={
            dirtyOnDisk
              ? tr
                ? 'Şimdi diske kaydetmek için tıkla.'
                : 'Click to save pending edits to disk immediately.'
              : autosaveEnabled
              ? tr
                ? 'Tüm değişiklikler otomatik olarak diske kaydedildi.'
                : 'All edits are safely synced to disk. Click to configure auto-save settings.'
              : tr
                ? 'Otomatik kaydetme ayarlarını açmak için tıkla.'
                : 'Click to re-enable background Auto-Save in Workflow settings.'
          }
        >
          {dirtyOnDisk ? (
            <>
              <Save className="w-2.5 h-2.5" />
              <span>{tr ? 'Kaydedilmedi' : 'Unsaved'}</span>
            </>
          ) : autosaveEnabled ? (
            <>
              <CheckCircle2 className="w-2.5 h-2.5 text-[var(--v-primary-green)]" />
              <span>{tr ? 'Otomatik Kayıt' : 'Auto-Saved'}</span>
            </>
          ) : (
            <span>{tr ? 'Oto-Kayıt Kapalı' : 'Auto-Save Off'}</span>
          )}
        </button>

        {problemsCount > 0 && (
          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-mono">
            {problemsCount} problem{problemsCount > 1 ? 's' : ''}
          </span>
        )}
      </div>

      <button
        onClick={() => openSettingsTab('diagnostics')}
        className="px-1.5 py-0.5 rounded inline-flex items-center gap-1 text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] transition-colors"
        data-vtip-title={tr ? 'Tanı & Günlükler' : 'Diagnostics & Logs'}
        data-vtip-desc="View live engine logs, crash reports, and export sanitized bug bundles."
      >
        <Terminal className="w-3 h-3" />
        <span>{tr ? 'Tanı & Günlükler' : 'Diagnostics & Logs'}</span>
      </button>
    </footer>
  );
};
