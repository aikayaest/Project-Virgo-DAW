import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  Circle,
  Download,
  FolderOpen,
  LayoutGrid,
  Lock,
  Pause,
  Play,
  Redo2,
  Repeat,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Square,
  Timer,
  Undo2,
  Unlock,
  Volume2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import {
  LAYOUT_PRESETS,
  StudioLayoutPresetId,
  ToolbarModules,
  useWorkspaceStore,
} from '../store/useWorkspaceStore';
import { audioEngine } from '../audio/AudioEngine';
import { jamEngine } from '../audio/JamEngine';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { virgoBridge } from '../ipc/virgoBridge';
import { HelpTip } from './HelpTip';
import { PortalPopover } from './PortalPopover';
import { useI18n } from '../data/i18n';

const TYPING_PIANO_KEYS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
};

function formatBeatTime(beat: number, beatsPerBar: number): string {
  const bar = Math.floor(beat / beatsPerBar) + 1;
  const beatInBar = Math.floor(beat % beatsPerBar) + 1;
  const sub = Math.floor((beat % 1) * 4) + 1;
  return `${String(bar).padStart(2, '0')}.${beatInBar}.${sub}`;
}

/** Isolated 60 Hz playhead readout so TransportBar never re-renders on playhead ticks. */
const PlayheadLcdLeaf: React.FC<{ beatsPerBar: number }> = ({ beatsPerBar }) => {
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const countInBeats = usePlaybackStore((s) => s.countInBeats);
  return (
    <span className="text-[var(--v-primary-green)] font-semibold tabular-nums w-14 inline-block">
      {countInBeats > 0 ? `IN ${Math.ceil(countInBeats)}` : formatBeatTime(currentBeat, beatsPerBar)}
    </span>
  );
};

/** Isolated 30 Hz stereo LED meter + LUFS readout (hardware CPU/XRuns live in StudioStatusBar). */
const MasterMeterLeaf: React.FC<{ compact: boolean }> = ({ compact }) => {
  const meters = usePlaybackStore((s) => s.meters);
  const pkL = Math.min(100, Math.round(meters.masterPeakL * 100));
  const pkR = Math.min(100, Math.round(meters.masterPeakR * 100));
  const lufsText = meters.masterLufs <= -65 ? '-inf' : meters.masterLufs.toFixed(1);

  return (
    <>
      <div className="hidden sm:flex flex-col gap-0.5 w-14">
        <div className="h-1.5 bg-[var(--v-surface)] rounded-full overflow-hidden">
          <div
            className="h-full transition-[width] duration-75 rounded-full"
            style={{
              width: `${pkL}%`,
              backgroundColor:
                pkL > 92 ? 'var(--v-accent-red)' : pkL > 72 ? 'var(--v-primary-yellow)' : 'var(--v-primary-green)',
            }}
          />
        </div>
        <div className="h-1.5 bg-[var(--v-surface)] rounded-full overflow-hidden">
          <div
            className="h-full transition-[width] duration-75 rounded-full"
            style={{
              width: `${pkR}%`,
              backgroundColor:
                pkR > 92 ? 'var(--v-accent-red)' : pkR > 72 ? 'var(--v-primary-yellow)' : 'var(--v-primary-green)',
            }}
          />
        </div>
      </div>
      {!compact && (
        <div className="hidden xl:block font-mono text-[9.5px] text-[var(--v-primary-yellow)] w-11 text-right tabular-nums">
          {lufsText}
        </div>
      )}
    </>
  );
};

const MODULE_LABELS: Array<{ key: keyof ToolbarModules; label: string }> = [
  { key: 'sessionControls', label: 'Session & Save' },
  { key: 'undoRedo', label: 'Undo / Redo' },
  { key: 'tempoTap', label: 'BPM, Tap & Time Sig' },
  { key: 'keyScale', label: 'Key & Scale' },
  { key: 'masterMeters', label: 'Master Volume & Meters' },
  { key: 'exportBtn', label: 'Export Button' },
  { key: 'guideBtn', label: 'Guide Button' },
  { key: 'layoutControls', label: 'Layout Presets & Lock' },
];

export const TransportBar: React.FC = () => {
  const project = useDawStore((s) => s.project);
  const uiMode = useDawStore((s) => s.uiMode);
  const isPlaying = useDawStore((s) => s.isPlaying);
  const isRecording = useDawStore((s) => s.isRecording);
  const wsConnected = useDawStore((s) => s.wsConnected);
  const canUndo = useDawStore((s) => s.canUndo);
  const canRedo = useDawStore((s) => s.canRedo);
  const play = useDawStore((s) => s.play);
  const pause = useDawStore((s) => s.pause);
  const stop = useDawStore((s) => s.stop);
  const toggleRecord = useDawStore((s) => s.toggleRecord);
  const updateTransport = useDawStore((s) => s.updateTransport);
  const undo = useDawStore((s) => s.undo);
  const redo = useDawStore((s) => s.redo);
  const saveProject = useDawStore((s) => s.saveProject);
  const setShowAnalyzerModal = useDawStore((s) => s.setShowAnalyzerModal);
  const setShowProjectModal = useDawStore((s) => s.setShowProjectModal);
  const setShowGuideModal = useDawStore((s) => s.setShowGuideModal);
  const helpTipsEnabled = useDawStore((s) => s.helpTipsEnabled);
  const setHelpTipsEnabled = useDawStore((s) => s.setHelpTipsEnabled);
  const selectedTrackId = useDawStore((s) => s.selectedTrackId);
  const notify = useDawStore((s) => s.notify);

  const modules = useWorkspaceStore((s) => s.modules);
  const toggleToolbarModule = useWorkspaceStore((s) => s.toggleToolbarModule);
  const transportCompact = useWorkspaceStore((s) => s.transportCompact);
  const setTransportCompact = useWorkspaceStore((s) => s.setTransportCompact);
  const showToolbarLabels = useWorkspaceStore((s) => s.showToolbarLabels);
  const setShowToolbarLabels = useWorkspaceStore((s) => s.setShowToolbarLabels);
  const showIconDescriptions = useWorkspaceStore((s) => s.showIconDescriptions);
  const setShowIconDescriptions = useWorkspaceStore((s) => s.setShowIconDescriptions);
  const activeLayoutPreset = useWorkspaceStore((s) => s.activeLayoutPreset);
  const applyLayoutPreset = useWorkspaceStore((s) => s.applyLayoutPreset);
  const resetLayout = useWorkspaceStore((s) => s.resetLayout);
  const layoutLocked = useWorkspaceStore((s) => s.layoutLocked);
  const toggleLayoutLocked = useWorkspaceStore((s) => s.toggleLayoutLocked);
  const typingPianoOn = useWorkspaceStore((s) => s.typingPianoOn);
  const setTypingPianoOn = useWorkspaceStore((s) => s.setTypingPianoOn);
  const [showLayoutsMenu, setShowLayoutsMenu] = useState(false);
  const layoutsBtnRef = useRef<HTMLButtonElement>(null);

  const { lang, t } = useI18n();
  const isTr = lang === 'tr';

  const [typingOctave, setTypingOctave] = useState(4);
  const [showCustomize, setShowCustomize] = useState(false);
  const tapTimesRef = useRef<number[]>([]);
  const customBtnRef = useRef<HTMLButtonElement | null>(null);

  // Sync master volume to Play Mode engine as well
  useEffect(() => {
    if (project?.transport.master_volume !== undefined) {
      jamEngine.setMasterVolume(project.transport.master_volume);
    }
  }, [project?.transport.master_volume]);

  // Typing Piano (only in Pro Studio when toggled ON and no modal is open)
  useEffect(() => {
    if (!typingPianoOn || uiMode !== 'pro') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const ws = useWorkspaceStore.getState();
      const daw = useDawStore.getState();
      if (
        daw.showSettingsModal ||
        daw.showProjectModal ||
        daw.showAnalyzerModal ||
        daw.showGuideModal ||
        ws.showAiProducer ||
        ws.showFirstSongMission ||
        ws.showCompTempoModal ||
        ws.showCommandPalette ||
        ws.showChangelogModal
      ) {
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === '-' || k === '_') {
        e.preventDefault();
        setTypingOctave((o) => Math.max(2, o - 1));
        return;
      }
      if (k === '=' || k === '+') {
        e.preventDefault();
        setTypingOctave((o) => Math.min(6, o + 1));
        return;
      }
      const off = TYPING_PIANO_KEYS[k];
      if (off !== undefined) {
        const curProj = daw.project;
        const trk =
          curProj?.tracks.find((tr) => tr.id === selectedTrackId && (tr.type === 'midi' || tr.type === 'sf2')) ||
          curProj?.tracks.find((tr) => tr.type === 'midi' || tr.type === 'sf2') ||
          null;
        if (trk) {
          e.preventDefault();
          e.stopPropagation();
          void audioEngine.previewNote(trk, typingOctave * 12 + off, 108, 0.5);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [typingPianoOn, typingOctave, uiMode, selectedTrackId]);

  // Play Mode and Vocal Studio own their dedicated headers — hide Pro Studio TransportBar outside Pro Studio
  if (uiMode !== 'pro') return null;

  if (!project) {
    return (
      <div className="h-11 virgo-header-bar flex items-center px-4 text-xs text-[var(--v-muted)]">
        {isTr ? 'Saf Rust WASAPI Ses Motoru hazırlanıyor…' : 'Starting Pure-Rust WASAPI Audio Engine…'}
      </div>
    );
  }

  const tr = project.transport;

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((ts) => now - ts < 2200);
    recent.push(now);
    tapTimesRef.current = recent.slice(-6);
    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) sum += recent[i] - recent[i - 1];
      const avgMs = sum / (recent.length - 1);
      const bpm = Math.max(40, Math.min(240, Math.round(60000 / avgMs)));
      void updateTransport({ bpm });
    }
  };

  return (
    <header className="shrink-0 select-none virgo-header-bar relative z-30">
      <div className="virgo-accent-bar" />
      <div
        className={`${
          transportCompact ? 'min-h-10 py-1' : 'min-h-12 py-1'
        } px-2.5 lg:px-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 w-full transition-[min-height] duration-150`}
      >
        {/* Left Module: Session Pill + Save + Undo/Redo */}
        <div className="flex items-center gap-1.5 shrink-0 min-w-0 justify-self-start">
          {modules.sessionControls && (
            <>
              <button
                onClick={() => setShowProjectModal(true)}
                className="studio-btn max-w-[172px] xl:max-w-[210px] py-1"
                data-vtip-title="Session Manager"
                data-vtip-key="Ctrl+O"
                data-vtip-desc="Switch projects, view snapshot history, or edit project metadata."
              >
                <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-yellow)] shrink-0" />
                <span className="truncate font-semibold">{project.name}</span>
              </button>
              <button
                onClick={() => void saveProject()}
                className="studio-btn px-2 py-1"
                data-vtip-title="Save Project"
                data-vtip-key="Ctrl+S"
                data-vtip-desc="Write all changes and record a named checkpoint to SQLite history."
              >
                <Save className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                {showToolbarLabels && <span>{isTr ? 'Kaydet' : 'Save'}</span>}
              </button>
            </>
          )}

          {modules.undoRedo && (
            <div className="flex items-center gap-0.5">
              <button
                onClick={() => { if (canUndo) void undo(); }}
                aria-disabled={!canUndo}
                className={`studio-btn px-1.5 py-1 ${!canUndo ? 'opacity-35 cursor-not-allowed' : ''}`}
                data-vtip-title="Undo"
                data-vtip-key="Ctrl+Z"
                data-vtip-desc="Revert the last timeline, mixer, note, or AI edit."
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => { if (canRedo) void redo(); }}
                aria-disabled={!canRedo}
                className={`studio-btn px-1.5 py-1 ${!canRedo ? 'opacity-35 cursor-not-allowed' : ''}`}
                data-vtip-title="Redo"
                data-vtip-key="Ctrl+Y"
                data-vtip-desc="Re-apply the most recently undone edit."
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Center Module: Dead-Centered Tactile Hardware Transport + Recessed Studio LCD */}
        <div className="flex items-center justify-center gap-2 shrink-0 justify-self-center">
          <div
            data-tour="pro-transport"
            className="flex items-center virgo-bg border border-[var(--v-border)] rounded-lg p-0.5 gap-0.5 shadow-inner"
          >
            <button
              onClick={() => (isPlaying ? pause() : void play())}
              className={`px-2.5 py-1.5 rounded-md transition-all virgo-press ${
                isPlaying
                  ? 'bg-emerald-500/20 text-[var(--v-primary-green)] shadow-[0_0_12px_-2px_var(--v-glow)]'
                  : 'text-[var(--v-text)] hover:bg-[var(--v-elevated)]'
              }`}
              title={isTr ? 'Oynat / Duraklat (Space)' : 'Play / Pause (Space)'}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>
            <button
              onClick={() => stop()}
              className="px-2 py-1.5 rounded-md text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-elevated)] transition-colors virgo-press"
              title={isTr ? 'Durdur ve Başa Dön (Home)' : 'Stop & Return to Start (Home)'}
            >
              <Square className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void toggleRecord()}
              className={`px-2.5 py-1.5 rounded-md transition-all virgo-press ${
                isRecording
                  ? 'bg-rose-600 text-white animate-pulse shadow-[0_0_12px_rgba(244,63,94,0.6)]'
                  : 'text-rose-400 hover:bg-rose-500/15'
              }`}
              title={isTr ? 'Mikrofondan Vokal Kaydet (R)' : 'Record Mic Synced to Native WASAPI Playback (R)'}
            >
              <Circle className="w-3.5 h-3.5 fill-current" />
            </button>
            <div className="h-4 w-px bg-[var(--v-border)] mx-0.5" />
            <button
              onClick={() => void updateTransport({ loop_enabled: !tr.loop_enabled })}
              className={`px-2 py-1.5 rounded-md transition-colors virgo-press ${
                tr.loop_enabled
                  ? 'bg-amber-400/20 text-[var(--v-primary-yellow)]'
                  : 'text-[var(--v-muted)] hover:bg-[var(--v-elevated)]'
              }`}
              title={t('loop_title')}
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void updateTransport({ metronome_enabled: !tr.metronome_enabled })}
              className={`px-2 py-1.5 rounded-md transition-colors virgo-press ${
                tr.metronome_enabled
                  ? 'bg-pink-500/20 text-[var(--v-support-pink)]'
                  : 'text-[var(--v-muted)] hover:bg-[var(--v-elevated)]'
              }`}
              title={t('metronome_title')}
            >
              <Timer className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Recessed Studio LCD Display */}
          <div
            data-tour="pro-lcd"
            className="virgo-bg border border-[var(--v-border)] rounded-lg px-2.5 py-1 flex items-center gap-2.5 font-mono text-xs shadow-inner"
          >
            <div className="flex flex-col leading-tight">
              {!transportCompact && (
                <span className="text-[8.5px] text-[var(--v-muted)] uppercase">
                  {isTr ? 'Ölçü' : 'Position'}
                </span>
              )}
              <PlayheadLcdLeaf beatsPerBar={tr.time_signature_num || 4} />
            </div>

            {modules.tempoTap && (
              <>
                <div className="h-5 w-px bg-[var(--v-border)]" />
                <div className="flex flex-col leading-tight">
                  {!transportCompact && (
                    <span className="text-[8.5px] text-[var(--v-muted)] uppercase inline-flex items-center">
                      BPM <HelpTip topicId="bpm-tempo" />
                    </span>
                  )}
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={40}
                      max={260}
                      step={1}
                      value={Math.round(tr.bpm)}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (v >= 30 && v <= 280) void updateTransport({ bpm: v });
                      }}
                      className="w-10 bg-transparent text-[var(--v-primary-yellow)] font-semibold focus:outline-none tabular-nums"
                    />
                    <button
                      onClick={handleTapTempo}
                      className="hidden xl:inline-block px-1.5 py-0.5 rounded text-[9px] font-mono virgo-surface hover:bg-[var(--v-elevated)] text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] border border-[var(--v-border-soft)] transition-colors virgo-press"
                      title={t('tap_tempo_title')}
                    >
                      {t('tap_tempo')}
                    </button>
                  </div>
                </div>

                <div className="h-5 w-px bg-[var(--v-border)] hidden md:block" />
                <div className="hidden md:flex flex-col leading-tight">
                  {!transportCompact && (
                    <span className="text-[8.5px] text-[var(--v-muted)] uppercase">
                      {isTr ? 'Ölçü' : 'Meter'}
                    </span>
                  )}
                  <select
                    value={`${tr.time_signature_num}/${tr.time_signature_den}`}
                    onChange={(e) => {
                      const [n, d] = e.target.value.split('/').map(Number);
                      void updateTransport({ time_signature_num: n, time_signature_den: d });
                    }}
                    className="bg-transparent text-[var(--v-text)] focus:outline-none cursor-pointer"
                  >
                    {['4/4', '3/4', '6/8', '5/4', '7/8'].map((ts) => (
                      <option key={ts} value={ts} style={{ background: 'var(--v-panel)' }}>
                        {ts}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {modules.keyScale && (
              <>
                <div className="h-5 w-px bg-[var(--v-border)]" />
                <div className="flex flex-col leading-tight">
                  {!transportCompact && (
                    <span className="text-[8.5px] text-[var(--v-muted)] uppercase inline-flex items-center">
                      {isTr ? 'Ton / Gam' : 'Key / Scale'} <HelpTip topicId="key-and-scale" />
                    </span>
                  )}
                  <div className="flex items-center gap-1">
                    <select
                      value={tr.key}
                      onChange={(e) => void updateTransport({ key: e.target.value })}
                      className="bg-transparent text-[var(--v-primary-green)] font-semibold focus:outline-none cursor-pointer"
                    >
                      {NOTE_NAMES.map((k) => (
                        <option key={k} value={k} style={{ background: 'var(--v-panel)' }}>
                          {k}
                        </option>
                      ))}
                    </select>
                    <select
                      value={tr.scale}
                      onChange={(e) => void updateTransport({ scale: e.target.value })}
                      className="bg-transparent text-[var(--v-primary-yellow)] focus:outline-none cursor-pointer max-w-[82px]"
                    >
                      {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k} style={{ background: 'var(--v-panel)' }}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Right Module: Pure Essentials — Master Meter, Export, Guide, Layout Presets & Lock */}
        <div className="flex items-center gap-1.5 shrink-0 justify-self-end">
          {modules.masterMeters && (
            <div className="virgo-bg border border-[var(--v-border)] rounded-lg px-2 py-1 flex items-center gap-2">
              <Volume2 className="w-3.5 h-3.5 text-[var(--v-primary-yellow)] shrink-0" />
              <input
                type="range"
                min={0}
                max={1.25}
                step={0.01}
                value={tr.master_volume}
                onChange={(e) => void updateTransport({ master_volume: Number(e.target.value) })}
                className="w-14 studio-fader"
                data-vtip-title="Master Volume"
                data-vtip-desc={`Adjust overall output gain (${Math.round(tr.master_volume * 100)}%).`}
              />
              <MasterMeterLeaf compact={transportCompact} />
            </div>
          )}

          {modules.exportBtn && (
            <button
              data-tour="pro-export"
              onClick={() => setShowAnalyzerModal(true, 'export')}
              className="studio-btn py-1 border-[var(--v-primary-green)]/55 text-[var(--v-text)]"
              data-vtip-title="Export Song & Stems"
              data-vtip-desc="Render mastered WAV, FLAC, MP3, track stems, MIDI, or DAWproject."
            >
              <Download className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
              {showToolbarLabels && <span>{isTr ? 'Dışa Aktar' : 'Export'}</span>}
            </button>
          )}

          {modules.guideBtn && (
            <button
              onClick={() => setShowGuideModal(true)}
              className="studio-btn py-1 border-sky-400/45 text-sky-200"
              data-vtip-title="Studio Guidebook"
              data-vtip-key="F1"
              data-vtip-desc="Search beginner lessons, DAW concepts, shortcuts, and feature tutorials."
            >
              <BookOpen className="w-3.5 h-3.5 text-sky-400" />
              {showToolbarLabels && <span>{isTr ? 'Rehber' : 'Guide'}</span>}
            </button>
          )}

          {modules.layoutControls && (
            <div className="flex items-center gap-1">
              <button
                ref={layoutsBtnRef}
                onClick={() => setShowLayoutsMenu((v) => !v)}
                className={`studio-btn py-1 text-[11px] ${showLayoutsMenu ? 'studio-btn-active' : ''}`}
                data-vtip-title="Workspace Layout Presets"
                data-vtip-desc="Switch between customizable studio dock layouts (including split-stacked Instruments + SFX)."
              >
                <LayoutGrid className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                {showToolbarLabels && (
                  <span className="max-w-[92px] truncate">
                    {LAYOUT_PRESETS[activeLayoutPreset]?.name.split(' ')[0] || 'Layout'}
                  </span>
                )}
                <ChevronDown className="w-3 h-3 opacity-70" />
              </button>

              <button
                onClick={() => {
                  toggleLayoutLocked();
                  notify(layoutLocked ? 'Dock layout unlocked — drag panels freely' : 'Dock layout locked — panels stay pinned', 'ui');
                }}
                className={`p-1.5 rounded-md border transition-all virgo-press ${
                  layoutLocked
                    ? 'bg-amber-500/20 border-amber-400/60 text-amber-300'
                    : 'studio-icon-btn border-transparent'
                }`}
                data-vtip-title={layoutLocked ? 'Dock Layout Locked' : 'Lock Dock Layout'}
                data-vtip-key="Alt+L"
                data-vtip-desc={
                  layoutLocked
                    ? 'Docked panels cannot be accidentally dragged or undocked. Floating windows remain free. Click to unlock.'
                    : 'Prevent accidentally dragging or moving docked panels in your custom layout.'
                }
              >
                {layoutLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              </button>

              <PortalPopover
                open={showLayoutsMenu}
                anchorRef={layoutsBtnRef}
                onClose={() => setShowLayoutsMenu(false)}
                align="right"
                width={284}
                zIndexClass="z-[9950]"
                className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-2 space-y-1.5 virgo-modal-enter"
              >
                <div className="flex items-center justify-between px-1.5 py-0.5">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)]">
                    Studio Layouts
                  </span>
                  <button
                    onClick={() => {
                      resetLayout();
                      setShowLayoutsMenu(false);
                      notify('Workspace layout reset to Default Studio', 'ui');
                    }}
                    className="text-[10px] font-mono text-[var(--v-muted)] hover:text-[var(--v-primary-green)] inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset
                  </button>
                </div>
                {(Object.keys(LAYOUT_PRESETS) as StudioLayoutPresetId[]).map((pid) => {
                  const p = LAYOUT_PRESETS[pid];
                  const active = activeLayoutPreset === pid;
                  return (
                    <button
                      key={pid}
                      onClick={() => {
                        applyLayoutPreset(pid);
                        setShowLayoutsMenu(false);
                        notify(`Layout: ${p.name}`, 'ui');
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg border transition-colors ${
                        active
                          ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/60'
                          : 'border-transparent hover:bg-[var(--v-surface)]'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--v-text)]">
                        <span>{p.name}</span>
                        {active && <Check className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />}
                      </div>
                      <div className="text-[9.5px] text-[var(--v-muted)] leading-snug mt-0.5">{p.desc}</div>
                    </button>
                  );
                })}
                <div className="pt-1 border-t border-[var(--v-border-soft)] px-1.5 text-[9.5px] text-[var(--v-muted)]">
                  Tip: Drag any panel tab to Left / Right / Bottom rails, Shift+Click a side icon to split-stack, or drag to center to undock!
                </div>
              </PortalPopover>
            </div>
          )}

          {/* Customize Toolbar Popover (Portaled above all tracks & headers) */}
          <div className="relative">
            <button
              ref={customBtnRef}
              onClick={() => setShowCustomize((v) => !v)}
              className={`p-1.5 rounded-md studio-icon-btn ${showCustomize ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]' : ''}`}
              title={isTr ? 'Araç Çubuğunu Özelleştir' : 'Customize Toolbar Modules'}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            <PortalPopover
              open={showCustomize}
              anchorRef={customBtnRef}
              onClose={() => setShowCustomize(false)}
              align="right"
              width={260}
              zIndexClass="z-[9950]"
              className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-2.5 space-y-2 virgo-tip-enter"
            >
                <div className="flex items-center justify-between px-1">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--v-primary-yellow)]">
                    {isTr ? 'Araç Çubuğu' : 'Toolbar'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setShowToolbarLabels(!showToolbarLabels)}
                      className="text-[10px] font-mono text-[var(--v-primary-yellow)] hover:underline"
                    >
                      {showToolbarLabels ? 'Labels: ON' : 'Labels: OFF'}
                    </button>
                    <button
                      onClick={() => setTransportCompact(!transportCompact)}
                      className="text-[10px] font-mono text-[var(--v-primary-green)] hover:underline"
                    >
                      {transportCompact ? 'Standard' : 'Compact'}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <button
                    onClick={() => setShowIconDescriptions(!showIconDescriptions)}
                    className="w-full px-2 py-1.5 rounded-md bg-[var(--v-surface)] hover:bg-[var(--v-elevated)] border border-[var(--v-border-soft)] flex items-center justify-between text-[11px] text-[var(--v-text)] transition-colors mb-1"
                  >
                    <span>Hover Descriptions</span>
                    <span className="text-[9.5px] font-mono text-[var(--v-primary-green)]">
                      {showIconDescriptions ? 'ON (Full)' : 'OFF (Name+Key)'}
                    </span>
                  </button>
                  {MODULE_LABELS.map((item) => {
                    const enabled = modules[item.key];
                    return (
                      <button
                        key={item.key}
                        onClick={() => toggleToolbarModule(item.key)}
                        className="w-full px-2 py-1.5 rounded-md hover:bg-[var(--v-surface)] flex items-center justify-between text-[11px] text-[var(--v-text)] transition-colors"
                      >
                        <span>{item.label}</span>
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border ${
                            enabled
                              ? 'bg-[var(--v-primary-green)]/20 border-[var(--v-primary-green)] text-[var(--v-primary-green)]'
                              : 'border-[var(--v-border)]'
                          }`}
                        >
                          {enabled && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
            </PortalPopover>
          </div>
        </div>
      </div>
    </header>
  );
};
