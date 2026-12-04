import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Circle,
  Clock,
  Download,
  FolderOpen,
  HelpCircle,
  Pause,
  Piano,
  Play,
  Radio,
  Redo2,
  Repeat,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Timer,
  Undo2,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { ToolbarModules, useWorkspaceStore } from '../store/useWorkspaceStore';
import { audioEngine } from '../audio/AudioEngine';
import { jamEngine } from '../audio/JamEngine';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { virgoBridge } from '../ipc/virgoBridge';
import { HelpTip } from './HelpTip';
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

/** Isolated 30 Hz stereo LED meter + LUFS/CPU readout. */
const MasterMeterLeaf: React.FC<{ compact: boolean }> = ({ compact }) => {
  const meters = usePlaybackStore((s) => s.meters);
  const underruns = usePlaybackStore((s) => s.underruns);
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
        <div className="hidden xl:block font-mono text-[9.5px] text-[var(--v-text)] w-14 text-right leading-tight tabular-nums">
          <div className="text-[var(--v-primary-yellow)]">{lufsText}</div>
          <div className={underruns > 0 ? 'text-amber-400' : 'text-[var(--v-muted)]'}>
            {Math.round(meters.cpuLoadPct)}%{underruns > 0 ? `!` : ' CPU'}
          </div>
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
  { key: 'studioTools', label: 'Mix Doctor & Typing Piano' },
  { key: 'proTools', label: 'AI Producer & Comp / Tempo Map' },
  { key: 'mcpBadge', label: 'MCP Live Badge' },
  { key: 'helpGuide', label: 'Guidebook & ? Tips' },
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
  const setShowAiProducer = useWorkspaceStore((s) => s.setShowAiProducer);
  const setShowCompTempoModal = useWorkspaceStore((s) => s.setShowCompTempoModal);

  const { lang, t } = useI18n();
  const isTr = lang === 'tr';

  const [typingPianoOn, setTypingPianoOn] = useState(false);
  const [typingOctave, setTypingOctave] = useState(4);
  const [showCustomize, setShowCustomize] = useState(false);
  const tapTimesRef = useRef<number[]>([]);
  const customRef = useRef<HTMLDivElement | null>(null);

  // Sync master volume to Play Mode engine as well
  useEffect(() => {
    if (project?.transport.master_volume !== undefined) {
      jamEngine.setMasterVolume(project.transport.master_volume);
    }
  }, [project?.transport.master_volume]);

  useEffect(() => {
    if (!showCustomize) return;
    const onDown = (e: MouseEvent) => {
      if (customRef.current && !customRef.current.contains(e.target as Node)) {
        setShowCustomize(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [showCustomize]);

  // Typing Piano (only in Pro Studio when toggled ON and no modal is open)
  useEffect(() => {
    if (!typingPianoOn || uiMode === 'play') return;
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

  // Play Mode owns its own dedicated Groovebox header — hide Pro Studio TransportBar in Play Mode!
  if (uiMode === 'play') return null;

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
          transportCompact ? 'h-10' : 'h-12'
        } px-2.5 lg:px-3 flex flex-nowrap items-center justify-between gap-2 w-full transition-[height] duration-150`}
      >
        {/* Left Module: Session Pill + Save + Undo/Redo */}
        <div className="flex items-center gap-1.5 shrink-0 min-w-0">
          {modules.sessionControls && (
            <>
              <button
                onClick={() => setShowProjectModal(true)}
                className="studio-btn max-w-[180px] lg:max-w-[220px] py-1"
                title={isTr ? 'Oturum Yöneticisi & Yeni Proje (Ctrl+O)' : 'Open Sessions & Edit Project Details (Ctrl+O)'}
              >
                <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-yellow)] shrink-0" />
                <span className="truncate font-semibold">{project.name}</span>
              </button>
              <button
                onClick={() => void saveProject()}
                className="studio-btn px-2 py-1"
                title={isTr ? 'Projeyi Kaydet (Ctrl+S)' : 'Save Project (Ctrl+S)'}
              >
                <Save className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
              </button>
            </>
          )}

          {modules.undoRedo && (
            <div className="flex items-center gap-0.5">
              <button
                onClick={() => void undo()}
                disabled={!canUndo}
                className="studio-btn disabled:opacity-35 px-1.5 py-1"
                title={isTr ? 'Geri Al (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => void redo()}
                disabled={!canRedo}
                className="studio-btn disabled:opacity-35 px-1.5 py-1"
                title={isTr ? 'İleri Al (Ctrl+Y)' : 'Redo (Ctrl+Y)'}
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Center Module: Tactile Hardware Transport + Recessed Studio LCD */}
        <div className="flex items-center gap-2 shrink-0">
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

                {modules.studioTools && (
                  <button
                    onClick={() => {
                      const next = !typingPianoOn;
                      setTypingPianoOn(next);
                      if (next) {
                        notify(`Typing Piano ON (Z–M / Q–U, Oct C${typingOctave}, -/+ octave)`, 'ui');
                      }
                    }}
                    className={`p-1.5 rounded-md transition-all virgo-press border ${
                      typingPianoOn
                        ? 'bg-emerald-500/20 text-[var(--v-primary-green)] border-[var(--v-primary-green)]/60'
                        : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
                    }`}
                    title={t('typing_piano_title')}
                  >
                    <Piano className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right Module: Master Volume & Meters + Studio Tools + Customize Popover */}
        <div className="flex items-center gap-1.5 shrink-0">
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
                title={`Master Volume (${Math.round(tr.master_volume * 100)}%)`}
              />
              <MasterMeterLeaf compact={transportCompact} />
            </div>
          )}

          {/* Export is ALWAYS visible in every preset (Essential, Studio & Producer) */}
          <button
            data-tour="pro-export"
            onClick={() => setShowAnalyzerModal(true, 'export')}
            className="studio-btn py-1 border-[var(--v-primary-green)]/55 text-[var(--v-text)]"
            title="Export Master WAV / FLAC / MP3, Stems, or DAWproject"
          >
            <Download className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span className="hidden lg:inline">{isTr ? 'Dışa Aktar' : 'Export'}</span>
          </button>

          {modules.studioTools && (
            <button
              onClick={() => setShowAnalyzerModal(true, 'doctor')}
              className="studio-btn py-1 border-amber-400/45"
              title="Mix Doctor: Analyze BS.1770 LUFS & apply surgical 1-click fixes"
            >
              <Wand2 className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden xl:inline">{isTr ? 'Mix Doktoru' : 'Mix Doctor'}</span>
            </button>
          )}

          {modules.proTools && (
            <div className="flex items-center gap-1">
              <button
                onClick={() => setShowAiProducer(true)}
                className="studio-btn py-1 border-emerald-400/45"
                title="Virgo AI Producer (Dry/Wet Transactional Sandbox)"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                <span className="hidden xl:inline">AI</span>
              </button>
              <button
                onClick={() => setShowCompTempoModal(true)}
                className="studio-btn py-1 px-2 border-amber-300/40"
                title="Dynamic Tempo / Meter Map & Multi-Take Comping"
              >
                <Clock className="w-3.5 h-3.5 text-amber-300" />
              </button>
            </div>
          )}

          {modules.mcpBadge && (
            <div
              className={`px-2 py-1 rounded-md border text-[10px] font-mono flex items-center gap-1 ${
                wsConnected
                  ? 'bg-emerald-500/15 border-emerald-400/45 text-[var(--v-primary-green)]'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-400'
              }`}
              title="Local Named-Pipe MCP Agent Sync (Pure Rust, zero open TCP ports)"
            >
              <Radio className={`w-3 h-3 ${wsConnected ? 'animate-pulse' : ''}`} />
              <span className="hidden 2xl:inline">{wsConnected ? 'MCP' : 'OFF'}</span>
            </div>
          )}

          {modules.helpGuide && (
            <div data-tour="pro-ai" className="flex items-center gap-1">
              <button
                onClick={() => setShowGuideModal(true)}
                className="studio-btn py-1 px-2"
                title="Searchable Studio Guidebook & Walkthroughs (F1)"
              >
                <BookOpen className="w-3.5 h-3.5 text-[var(--v-accent-blue)]" />
              </button>
              <button
                onClick={() => setHelpTipsEnabled(!helpTipsEnabled)}
                className={`studio-btn py-1 px-1.5 ${helpTipsEnabled ? 'studio-btn-active' : 'opacity-65'}`}
                title={helpTipsEnabled ? 'Hide ? hover tips' : 'Show ? hover tips'}
              >
                <HelpCircle className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Customize Toolbar Popover */}
          <div className="relative" ref={customRef}>
            <button
              onClick={() => setShowCustomize((v) => !v)}
              className={`p-1.5 rounded-md studio-icon-btn ${showCustomize ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]' : ''}`}
              title={isTr ? 'Araç Çubuğunu Özelleştir' : 'Customize Toolbar Modules'}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            {showCustomize && (
              <div className="absolute right-0 top-full mt-1.5 w-60 rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-2.5 z-50 space-y-2 virgo-tip-enter">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--v-primary-yellow)]">
                    {isTr ? 'Araç Çubuğu Modülleri' : 'Toolbar Modules'}
                  </span>
                  <button
                    onClick={() => setTransportCompact(!transportCompact)}
                    className="text-[10px] font-mono text-[var(--v-primary-green)] hover:underline"
                  >
                    {transportCompact ? 'Standard' : 'Compact'}
                  </button>
                </div>
                <div className="space-y-1">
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
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
