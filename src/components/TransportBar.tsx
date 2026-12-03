import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Brain,
  Circle,
  Download,
  FolderOpen,
  Gamepad2,
  HelpCircle,
  Palette,
  Pause,
  Piano,
  Play,
  Radio,
  Redo2,
  Repeat,
  Save,
  Sliders,
  Square,
  Timer,
  Undo2,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { audioEngine } from '../audio/AudioEngine';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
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

export const TransportBar: React.FC = () => {
  const {
    project,
    iconId,
    uiMode,
    setUiMode,
    isPlaying,
    isRecording,
    currentBeat,
    countInBeats,
    meters,
    wsConnected,
    canUndo,
    canRedo,
    play,
    pause,
    stop,
    toggleRecord,
    updateTransport,
    undo,
    redo,
    saveProject,
    setShowBrainDrawer,
    setShowAnalyzerModal,
    setShowProjectModal,
    setShowSettingsModal,
    setShowGuideModal,
    helpTipsEnabled,
    setHelpTipsEnabled,
    showBrainDrawer,
    selectedTrackId,
    notify,
  } = useDawStore();
  const { t } = useI18n();

  const [typingPianoOn, setTypingPianoOn] = useState(false);
  const [typingOctave, setTypingOctave] = useState(4);
  const tapTimesRef = useRef<number[]>([]);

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

  // Computer Typing Piano + Web MIDI Hardware Keyboard live play in Pro Studio
  useEffect(() => {
    const getPlayableTrack = () =>
      project?.tracks.find((tr) => tr.id === selectedTrackId && (tr.type === 'midi' || tr.type === 'sf2')) ||
      project?.tracks.find((tr) => tr.type === 'midi' || tr.type === 'sf2') ||
      null;

    // 1. Web MIDI (USB MIDI keyboards work automatically!)
    let midiAccess: any = null;
    const onMidiMessage = (ev: any) => {
      const [status, note, velocity] = ev.data || [];
      if ((status & 0xf0) === 0x90 && velocity > 0) {
        const trk = getPlayableTrack();
        if (trk) void audioEngine.previewNote(trk, note, velocity, 0.55);
      }
    };
    if (typeof navigator !== 'undefined' && typeof (navigator as any).requestMIDIAccess === 'function') {
      (navigator as any)
        .requestMIDIAccess()
        .then((access: any) => {
          midiAccess = access;
          for (const input of access.inputs.values()) {
            input.onmidimessage = onMidiMessage;
          }
        })
        .catch(() => {});
    }

    // 2. Computer Typing Piano when toggled ON
    const onKeyDown = (e: KeyboardEvent) => {
      if (!typingPianoOn || uiMode === 'play') return;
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
        const trk = getPlayableTrack();
        if (trk) {
          e.preventDefault();
          e.stopPropagation();
          void audioEngine.previewNote(trk, typingOctave * 12 + off, 108, 0.5);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (midiAccess) {
        for (const input of midiAccess.inputs.values()) input.onmidimessage = null;
      }
    };
  }, [typingPianoOn, typingOctave, uiMode, project, selectedTrackId]);

  if (!project) {
    return (
      <div className="h-14 virgo-header-bar flex items-center px-4 text-xs text-[var(--v-muted)]">
        Connecting to Virgo DAW Audio Lab...
      </div>
    );
  }

  const tr = project.transport;
  const pkL = Math.min(100, Math.round(meters.masterPeakL * 100));
  const pkR = Math.min(100, Math.round(meters.masterPeakR * 100));
  const lufsText = meters.masterLufs <= -65 ? '-inf' : meters.masterLufs.toFixed(1);

  return (
    <header className="shrink-0 select-none virgo-header-bar">
      <div className="virgo-accent-bar" />
      <div className="min-h-14 py-1.5 px-3 flex flex-wrap items-center justify-between gap-2 max-w-[2400px] mx-auto w-full">
        {/* Left: Virgo DAW Emblem & Session Controls */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-2 pr-2.5 border-r border-[var(--v-border)]">
            <img
              src={`./icons/${iconId}.svg`}
              alt="Virgo DAW"
              onClick={() => setShowSettingsModal(true)}
              className="w-8 h-8 rounded-lg shadow cursor-pointer hover:scale-105 transition-transform"
              title="Virgo DAW — Click to customize theme & constellation emblem"
            />
            <div className="leading-tight">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-bold tracking-wide bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
                  VIRGO DAW
                </span>
              </div>
              <button
                onClick={() => setShowProjectModal(true)}
                className="text-[10px] text-[var(--v-muted)] hover:text-white truncate max-w-[158px] text-left block transition-colors"
                title="Click to rename session or edit session details"
              >
                {project.name} · <span className="text-[var(--v-primary-yellow)]">{project.genre}</span>
              </button>
            </div>
          </div>

          <button
            onClick={() => setUiMode(uiMode === 'pro' ? 'play' : 'pro')}
            className={`px-2.5 py-1 rounded text-xs font-bold flex items-center gap-1.5 border transition-all ${
              uiMode === 'play'
                ? 'bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black border-yellow-300 shadow-[0_0_12px_rgba(74,222,128,0.4)]'
                : 'bg-[var(--v-surface)] border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)] hover:bg-[var(--v-elevated)]'
            }`}
            title="Switch between Pro Studio and Play Mode (fun mobile beat-game jam playground!)"
          >
            {uiMode === 'play' ? (
              <>
                <Sliders className="w-3.5 h-3.5" />
                <span>Pro Studio</span>
              </>
            ) : (
              <>
                <Gamepad2 className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                <span>Play Mode</span>
              </>
            )}
          </button>

          <button
            onClick={() => setShowProjectModal(true)}
            className="studio-btn"
            title="New or Open Project"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            <span>Session</span>
          </button>
          <button
            onClick={() => saveProject()}
            className="studio-btn"
            title="Save Project (Ctrl+S)"
          >
            <Save className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
          </button>

          <div className="flex items-center gap-0.5 ml-0.5">
            <button
              onClick={() => undo()}
              disabled={!canUndo}
              className="studio-btn disabled:opacity-35 px-1.5"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => redo()}
              disabled={!canRedo}
              className="studio-btn disabled:opacity-35 px-1.5"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Center: Transport Controls + Studio LCD + Tempo/Key/Loop */}
        <div className="flex items-center gap-2">
          <div data-tour="pro-transport" className="flex items-center virgo-bg border border-[var(--v-border)] rounded-md p-0.5 gap-0.5">
            <button
              onClick={() => (isPlaying ? pause() : play())}
              className={`px-2.5 py-1.5 rounded transition-colors ${
                isPlaying
                  ? 'bg-emerald-500/25 text-[var(--v-primary-green)] shadow-[0_0_10px_rgba(74,222,128,0.25)]'
                  : 'text-slate-200 hover:bg-[var(--v-elevated)]'
              }`}
              title="Play / Pause (Space)"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>
            <button
              onClick={() => stop()}
              className="px-2 py-1.5 rounded text-slate-300 hover:bg-[var(--v-elevated)]"
              title="Stop"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => toggleRecord()}
              className={`px-2.5 py-1.5 rounded transition-colors ${
                isRecording
                  ? 'bg-rose-600 text-white animate-pulse'
                  : 'text-rose-400 hover:bg-rose-500/15'
              }`}
              title="Record Vocal Mic Synced to Timeline (R)"
            >
              <Circle className="w-3.5 h-3.5 fill-current" />
            </button>
            <button
              onClick={() => updateTransport({ loop_enabled: !tr.loop_enabled })}
              className={`px-2 py-1.5 rounded transition-colors ${
                tr.loop_enabled
                  ? 'bg-yellow-400/20 text-[var(--v-primary-yellow)]'
                  : 'text-[var(--v-muted)] hover:bg-[var(--v-elevated)]'
              }`}
              title="Toggle Loop Region (L)"
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => updateTransport({ metronome_enabled: !tr.metronome_enabled })}
              className={`px-2 py-1.5 rounded transition-colors ${
                tr.metronome_enabled
                  ? 'bg-pink-500/20 text-[var(--v-support-pink)]'
                  : 'text-[var(--v-muted)] hover:bg-[var(--v-elevated)]'
              }`}
              title="Toggle Metronome Click"
            >
              <Timer className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Studio LCD Display */}
          <div data-tour="pro-lcd" className="virgo-bg border border-[var(--v-border)] rounded-md px-3 py-1 flex items-center gap-3 font-mono text-xs">
            <div className="flex flex-col">
              <span className="text-[9px] text-[var(--v-muted)] uppercase">Bar.Beat</span>
              <span className="text-[var(--v-primary-green)] font-semibold w-14">
                {countInBeats > 0 ? `IN ${Math.ceil(countInBeats)}` : formatBeatTime(currentBeat, tr.time_signature_num)}
              </span>
            </div>

            <div className="h-6 w-px bg-[var(--v-border)]" />

            <div className="flex flex-col">
              <span className="text-[9px] text-[var(--v-muted)] uppercase inline-flex items-center">
                BPM <HelpTip topicId="bpm-tempo" />
              </span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={40}
                  max={260}
                  step={1}
                  value={Math.round(tr.bpm)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 30 && v <= 280) updateTransport({ bpm: v });
                  }}
                  className="w-11 bg-transparent text-[var(--v-primary-yellow)] font-semibold focus:outline-none"
                />
                <button
                  onClick={handleTapTempo}
                  className="px-1.5 py-0.5 rounded text-[9px] font-mono bg-white/5 hover:bg-[var(--v-elevated)] text-slate-300 hover:text-[var(--v-primary-yellow)] border border-white/10 transition-colors"
                  title={t('tap_tempo_title')}
                >
                  {t('tap_tempo')}
                </button>
              </div>
            </div>

            <div className="h-6 w-px bg-[var(--v-border)]" />

            <button
              onClick={() => {
                const next = !typingPianoOn;
                setTypingPianoOn(next);
                if (next) {
                  notify(`Typing Piano ON (Z–M / Q–U, Oct C${typingOctave}, -/+ octave)`, 'ui');
                }
              }}
              className={`px-2 py-1 rounded text-[10px] font-semibold flex items-center gap-1 border transition-all ${
                typingPianoOn
                  ? 'bg-emerald-500/20 text-[var(--v-primary-green)] border-[var(--v-primary-green)]/70'
                  : 'border-transparent text-[var(--v-muted)] hover:text-white hover:bg-white/5'
              }`}
              title={t('typing_piano_title')}
            >
              <Piano className="w-3.5 h-3.5" />
              <span>{t('typing_piano')}</span>
            </button>

            <div className="h-6 w-px bg-[var(--v-border)]" />

            <div className="flex flex-col">
              <span className="text-[9px] text-[var(--v-muted)] uppercase inline-flex items-center">
                Time <HelpTip topicId="time-signature" />
              </span>
              <select
                value={`${tr.time_signature_num}/${tr.time_signature_den}`}
                onChange={(e) => {
                  const [n, d] = e.target.value.split('/').map(Number);
                  updateTransport({ time_signature_num: n, time_signature_den: d });
                }}
                className="bg-transparent text-slate-200 focus:outline-none cursor-pointer"
              >
                {['4/4', '3/4', '6/8', '5/4', '7/8'].map((ts) => (
                  <option key={ts} value={ts} style={{ background: 'var(--v-panel)' }}>
                    {ts}
                  </option>
                ))}
              </select>
            </div>

            <div className="h-6 w-px bg-[var(--v-border)]" />

            <div className="flex flex-col">
              <span className="text-[9px] text-[var(--v-muted)] uppercase inline-flex items-center">
                Key / Scale <HelpTip topicId="key-and-scale" />
              </span>
              <div className="flex items-center gap-1">
                <select
                  value={tr.key}
                  onChange={(e) => updateTransport({ key: e.target.value })}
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
                  onChange={(e) => updateTransport({ scale: e.target.value })}
                  className="bg-transparent text-[var(--v-primary-yellow)] focus:outline-none cursor-pointer max-w-[90px]"
                >
                  {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k} style={{ background: 'var(--v-panel)' }}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="h-6 w-px bg-[var(--v-border)]" />

            <div className="flex flex-col">
              <span className="text-[9px] text-[var(--v-muted)] uppercase">Count-In</span>
              <select
                value={tr.count_in_bars}
                onChange={(e) => updateTransport({ count_in_bars: Number(e.target.value) })}
                className="bg-transparent text-slate-300 focus:outline-none cursor-pointer"
              >
                <option value={0} style={{ background: 'var(--v-panel)' }}>Off</option>
                <option value={1} style={{ background: 'var(--v-panel)' }}>1 Bar</option>
                <option value={2} style={{ background: 'var(--v-panel)' }}>2 Bars</option>
              </select>
            </div>
          </div>
        </div>

        {/* Right: Master Spica Meter + MCP Live + Mix/Export + Parthenos Brain + Theme Settings */}
        <div className="flex items-center gap-1.5">
          <div className="virgo-bg border border-[var(--v-border)] rounded px-2 py-1 flex items-center gap-2">
            <Volume2 className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            <input
              type="range"
              min={0}
              max={1.25}
              step={0.01}
              value={tr.master_volume}
              onChange={(e) => updateTransport({ master_volume: Number(e.target.value) })}
              className="w-14 h-1.5"
              title={`Master Volume (${Math.round(tr.master_volume * 100)}%)`}
            />
            <div className="flex flex-col gap-0.5 w-16">
              <div className="h-1.5 bg-[var(--v-surface)] rounded-sm overflow-hidden">
                <div
                  className="h-full transition-all duration-75"
                  style={{
                    width: `${pkL}%`,
                    backgroundColor: pkL > 92 ? 'var(--v-accent-red)' : pkL > 72 ? 'var(--v-primary-yellow)' : 'var(--v-primary-green)',
                  }}
                />
              </div>
              <div className="h-1.5 bg-[var(--v-surface)] rounded-sm overflow-hidden">
                <div
                  className="h-full transition-all duration-75"
                  style={{
                    width: `${pkR}%`,
                    backgroundColor: pkR > 92 ? 'var(--v-accent-red)' : pkR > 72 ? 'var(--v-primary-yellow)' : 'var(--v-primary-green)',
                  }}
                />
              </div>
            </div>
            <div className="font-mono text-[10px] text-slate-200 w-14 text-right leading-tight">
              <div className="text-[var(--v-primary-yellow)]">{lufsText} LUFS</div>
              <div className="text-[9px] text-[var(--v-muted)]">CPU {meters.cpuLoadPct}%</div>
            </div>
          </div>

          <div
            className={`px-2 py-1 rounded border text-[10px] font-mono flex items-center gap-1 ${
              wsConnected
                ? 'bg-emerald-500/15 border-emerald-400/50 text-[var(--v-primary-green)]'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-400'
            }`}
            title="Real-time WebSocket sync with Python Audio Lab & External MCP Agents"
          >
            <Radio className={`w-3 h-3 ${wsConnected ? 'animate-pulse' : ''}`} />
            <span>{wsConnected ? 'MCP LIVE' : 'OFFLINE'}</span>
          </div>

          <button
            onClick={() => setShowAnalyzerModal(true, 'doctor')}
            className="studio-btn border-amber-400/50 text-amber-200"
            title="Mix Doctor: Diagnose mix issues, apply one-click fixes, audition live, and undo with Ctrl+Z"
          >
            <Wand2 className="w-3.5 h-3.5 text-amber-300" />
            <span>Mix Doctor</span>
          </button>

          <button
            data-tour="pro-export"
            onClick={() => setShowAnalyzerModal(true, 'export')}
            className="studio-btn border-[var(--v-primary-green)]/50 text-[var(--v-primary-yellow)]"
            title="Export Master, Stems & Raw DAW Project (.virgodaw / .dawproject / .mid)"
          >
            <Download className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span>Export</span>
          </button>

          <div data-tour="pro-ai" className="flex items-center gap-1.5">
            <button
              onClick={() => setShowBrainDrawer(!showBrainDrawer)}
              className={`studio-btn ${showBrainDrawer ? 'studio-btn-active' : 'border-[var(--v-support-purple)]/50'}`}
              title="Parthenos Brain Musical Memory & Recipes"
            >
              <Brain className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
              <span>Parthenos</span>
            </button>

            <button
              onClick={() => setShowGuideModal(true)}
              className="studio-btn border-[var(--v-accent-blue)]/50 text-slate-100"
              title="Open Searchable Studio Guidebook & Interactive Walkthrough Tours"
            >
              <BookOpen className="w-3.5 h-3.5 text-[var(--v-accent-blue)]" />
              <span>Guide</span>
            </button>

            <button
              onClick={() => setHelpTipsEnabled(!helpTipsEnabled)}
              className={`studio-btn px-1.5 ${helpTipsEnabled ? 'studio-btn-active' : 'opacity-65'}`}
              title={helpTipsEnabled ? 'Hide ? hover explanations in studio' : 'Show ? hover explanations on studio controls'}
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => setShowSettingsModal(true)}
              className="studio-btn px-2 border-[var(--v-support-pink)]/40"
              title="Studio Themes & Virgo Icon Settings"
            >
              <Palette className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
