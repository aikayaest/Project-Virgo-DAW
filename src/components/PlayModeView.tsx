import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Compass,
  Copy,
  Drum,
  GraduationCap,
  Layers,
  Music2,
  Pause,
  Piano,
  Play,
  Send,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  BASS_SOUND_OPTIONS,
  BassRhythmMode,
  BassSoundId,
  CHORD_SOUND_OPTIONS,
  ChordRhythmMode,
  ChordSoundId,
  createDefaultSketchState,
  createDrumGrid,
  DRUM_KIT_OPTIONS,
  getDiatonicChords,
  jamEngine,
  MELODY_SOUND_OPTIONS,
  MelodyInstrumentId,
  resizeSketchBars,
  SketchState,
  SketchTrackId,
} from '../audio/JamEngine';
import {
  isBlackKey,
  isPitchInScale,
  isRootPitch,
  keyToPitchClass,
  midiToNoteName,
  NOTE_NAMES,
  SCALE_LABELS,
  SCALES,
} from '../audio/musicTheory';
import { useDawStore } from '../store/useDawStore';
import { Track } from '../types/daw';
import { useI18n } from '../data/i18n';

type SketchToolTab = 'chords' | 'keyboard' | 'drums';

const PIANO_KEY_OFFSETS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
};

const OFFSET_TO_KEY_LABEL: Record<number, string> = Object.fromEntries(
  Object.entries(PIANO_KEY_OFFSETS).map(([k, off]) => [off, k.toUpperCase()])
);

function getScaleDegree(pitch: number, key: string, scale: string): number | null {
  const rootPc = keyToPitchClass(key);
  const ivs = SCALES[scale] || SCALES.minor;
  const rel = ((pitch % 12) - rootPc + 12) % 12;
  const idx = ivs.indexOf(rel);
  return idx >= 0 ? idx + 1 : null;
}

export const PlayModeView: React.FC = () => {
  const { project, commitProject, setUiMode, notify, pause: pauseMainTransport, startTour } = useDawStore();
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [sketch, setSketch] = useState<SketchState>(() => createDefaultSketchState());
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [globalStep, setGlobalStep] = useState(-1);
  const [activeTool, setActiveTool] = useState<SketchToolTab>('chords');
  const [selectedBar, setSelectedBar] = useState<number>(0);
  const [pianoOctave, setPianoOctave] = useState<number>(4);
  const [quantizeSteps, setQuantizeSteps] = useState<1 | 2 | 4>(2); // 1=1/16, 2=1/8, 4=1/4
  const [activePitch, setActivePitch] = useState<number | null>(null);

  const globalStepRef = useRef<number>(0);

  // Interactive "Build Your First Track" Tutorial state
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [tutChordEdited, setTutChordEdited] = useState(false);
  const [tutDrumEdited, setTutDrumEdited] = useState(false);
  const [tutMelodyCount, setTutMelodyCount] = useState(0);

  useEffect(() => {
    const onStartTut = () => {
      setTutorialOpen(true);
      setActiveTool('chords');
    };
    window.addEventListener('virgo-start-first-track-tutorial', onStartTut);
    return () => window.removeEventListener('virgo-start-first-track-tutorial', onStartTut);
  }, []);

  useEffect(() => {
    pauseMainTransport();
    jamEngine.onStep = (s) => {
      globalStepRef.current = s >= 0 ? s : 0;
      setGlobalStep(s);
    };
    return () => {
      jamEngine.stop();
      jamEngine.onStep = undefined;
    };
  }, [pauseMainTransport]);

  useEffect(() => {
    jamEngine.updateState(sketch);
  }, [sketch]);

  const diatonicChords = useMemo(() => getDiatonicChords(sketch.key, sketch.scale), [sketch.key, sketch.scale]);
  const totalSteps = sketch.bars * 16;
  const currentBar = globalStep >= 0 ? Math.floor(globalStep / 16) : selectedBar;
  const currentBeatInBar = globalStep >= 0 ? Math.floor((globalStep % 16) / 4) + 1 : 1;

  const togglePlay = async () => {
    if (playing) {
      jamEngine.stop();
      setPlaying(false);
      setRecording(false);
    } else {
      await jamEngine.start(sketch, 0);
      setPlaying(true);
    }
  };

  const toggleRecord = async () => {
    if (recording) {
      setRecording(false);
      return;
    }
    if (!playing) {
      await jamEngine.start(sketch, selectedBar * 16);
      setPlaying(true);
    }
    setRecording(true);
    setActiveTool('keyboard');
  };

  const changeBars = (newBars: 1 | 2 | 4 | 8) => {
    setSketch((prev) => resizeSketchBars(prev, newBars));
    setSelectedBar((b) => Math.min(b, newBars - 1));
  };

  const assignChordToBar = (barIdx: number, degIdx: number | null) => {
    if (degIdx !== null) {
      const ch = diatonicChords[degIdx];
      if (ch) void jamEngine.playChordVoices(ch.pitches, undefined, 0.9, 0.25);
    }
    setSketch((prev) => ({
      ...prev,
      barChords: prev.barChords.map((v, i) => (i === barIdx ? degIdx : v)),
      mix: { ...prev.mix, chords: { ...prev.mix.chords, active: true } },
    }));
    setTutChordEdited(true);
  };

  const playAndMaybeRecordNote = (pitch: number, velocity = 110) => {
    setActivePitch(pitch);
    void jamEngine.playMelodyVoice(pitch, undefined, 0.5, 0.32 * (velocity / 127));
    window.setTimeout(() => setActivePitch((p) => (p === pitch ? null : p)), 170);

    if (recording) {
      const rawStep = globalStepRef.current >= 0 ? globalStepRef.current : selectedBar * 16;
      const snapped = (Math.round(rawStep / quantizeSteps) * quantizeSteps) % totalSteps;
      setSketch((prev) => {
        const dup = prev.melodyNotes.some((n) => n.step === snapped && n.pitch === pitch);
        if (dup) return prev;
        return {
          ...prev,
          melodyNotes: [
            ...prev.melodyNotes,
            {
              id: `mn_${Math.random().toString(16).slice(2, 8)}`,
              step: snapped,
              durationSteps: Math.max(2, quantizeSteps),
              pitch,
              velocity,
            },
          ],
          mix: { ...prev.mix, melody: { ...prev.mix.melody, active: true } },
        };
      });
      setTutMelodyCount((c) => c + 1);
    }
  };

  // Computer keyboard + USB MIDI live input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === 'Space') {
        e.preventDefault();
        void togglePlay();
        return;
      }

      const k = e.key.toLowerCase();
      if (k === '-' || k === '_') {
        setPianoOctave((o) => Math.max(2, o - 1));
        return;
      }
      if (k === '=' || k === '+') {
        setPianoOctave((o) => Math.min(6, o + 1));
        return;
      }
      const off = PIANO_KEY_OFFSETS[k];
      if (off !== undefined) {
        e.preventDefault();
        playAndMaybeRecordNote(pianoOctave * 12 + off, 112);
      }
    };

    let midiAccess: any = null;
    const onMidi = (ev: any) => {
      const [status, note, velocity] = ev.data || [];
      if ((status & 0xf0) === 0x90 && velocity > 0) {
        playAndMaybeRecordNote(note, velocity);
      }
    };
    if (typeof navigator !== 'undefined' && typeof (navigator as any).requestMIDIAccess === 'function') {
      (navigator as any)
        .requestMIDIAccess()
        .then((access: any) => {
          midiAccess = access;
          for (const input of access.inputs.values()) input.onmidimessage = onMidi;
        })
        .catch(() => {});
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (midiAccess) {
        for (const input of midiAccess.inputs.values()) input.onmidimessage = null;
      }
    };
  }, [playing, recording, pianoOctave, quantizeSteps, totalSteps, selectedBar, sketch]);

  const toggleDrumStep = (lane: number, stepInBar: number) => {
    const absStep = selectedBar * 16 + stepInBar;
    const willBeOn = !sketch.drumGrid[lane]?.[absStep];
    const keys = ['kick', 'snare', 'chh', 'clap'];
    if (willBeOn) void jamEngine.fireDrum(sketch.drumKit, keys[lane], 112);
    setSketch((prev) => ({
      ...prev,
      drumGrid: prev.drumGrid.map((row, ri) =>
        ri === lane ? row.map((v, si) => (si === absStep ? willBeOn : v)) : row
      ),
      mix: { ...prev.mix, drums: { ...prev.mix.drums, active: true } },
    }));
    setTutDrumEdited(true);
  };

  const copySelectedBarDrumsToAll = () => {
    const srcStart = selectedBar * 16;
    setSketch((prev) => ({
      ...prev,
      drumGrid: prev.drumGrid.map((row) => {
        const slice = row.slice(srcStart, srcStart + 16);
        return Array.from({ length: prev.bars * 16 }, (_, s) => slice[s % 16] ?? false);
      }),
    }));
    notify(tr ? `Ölçü ${selectedBar + 1} davul kalıbı tüm ölçülere kopyalandı` : `Copied Bar ${selectedBar + 1} drum pattern to all ${sketch.bars} bars`, 'ui');
  };

  const toggleTrackMute = (id: SketchTrackId) => {
    setSketch((prev) => ({
      ...prev,
      mix: { ...prev.mix, [id]: { ...prev.mix[id], active: !prev.mix[id].active } },
    }));
  };

  const toggleTrackSolo = (id: SketchTrackId) => {
    setSketch((prev) => ({
      ...prev,
      mix: { ...prev.mix, [id]: { ...prev.mix[id], solo: !prev.mix[id].solo } },
    }));
  };

  const sendToProStudio = async () => {
    if (!project) return;
    const next = structuredClone(project);
    const totalBeats = sketch.bars * 4;
    next.name = `${sketch.key} ${sketch.scale} Sketch (${sketch.bars} Bars)`;
    next.transport.bpm = sketch.bpm;
    next.transport.key = sketch.key;
    next.transport.scale = sketch.scale;
    next.transport.song_length_bars = Math.max(sketch.bars, 8);
    next.transport.loop_start_beat = 0;
    next.transport.loop_end_beat = totalBeats;
    next.transport.loop_enabled = true;

    const mkClipBase = (name: string) => ({
      id: `clip_${Math.random().toString(16).slice(2, 10)}`,
      name,
      type: 'midi' as const,
      start_beat: 0,
      duration_beats: totalBeats,
      offset_beats: 0,
      fade_in_beats: 0,
      fade_out_beats: 0,
      gain: 1,
      use_processed: true,
      waveform_peaks: [],
      pitch_curve: [],
      autotune: { enabled: false, mode: 'transparent' as const, key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
      vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double' as const, harmony_mix: 0.3, harmony_spread: 0.8 },
      voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
      vocaloid_backend: 'hybrid_vocaloid' as const,
    });

    const newTracks: Track[] = [];

    // 1. Drums Track (exact multi-bar MIDI drum notes)
    const drumMidiNotes: any[] = [];
    const laneMidi = [36, 38, 42, 39]; // Kick, Snare, CHH, Clap
    for (let lane = 0; lane < 4; lane++) {
      for (let s = 0; s < totalSteps; s++) {
        if (sketch.drumGrid[lane]?.[s]) {
          drumMidiNotes.push({
            id: `dn_${Math.random().toString(16).slice(2, 8)}`,
            pitch: laneMidi[lane],
            start_beat: s * 0.25,
            duration_beat: 0.25,
            velocity: lane === 2 ? 84 : 112,
          });
        }
      }
    }
    if (sketch.mix.drums.active && drumMidiNotes.length > 0) {
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: 'Drums',
        type: 'drums',
        bus: 'drums',
        color: '#4ade80',
        volume: sketch.mix.drums.volume,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.1,
        send_delay: 0,
        instrument: {
          engine: 'drums',
          preset_name: sketch.drumKit,
          drum_kit: sketch.drumKit,
          sf2_path: null,
          sf2_bank: 0,
          sf2_program: 0,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sine', cutoff_hz: 4000, resonance: 1, attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.2 } as any,
        },
        fx: [],
        automation: [],
        clips: [{ ...mkClipBase('Drum Pattern'), notes: drumMidiNotes }],
      });
    }

    // 2. Chords Track (exact bar-by-bar user chord progression)
    const chordNotes: any[] = [];
    const bassNotes: any[] = [];
    for (let bar = 0; bar < sketch.bars; bar++) {
      const deg = sketch.barChords[bar];
      if (deg === null || deg === undefined) continue;
      const ch = diatonicChords[deg % diatonicChords.length];
      if (!ch) continue;
      ch.pitches.forEach((p) => {
        chordNotes.push({
          id: `cn_${Math.random().toString(16).slice(2, 8)}`,
          pitch: p,
          start_beat: bar * 4,
          duration_beat: 3.85,
          velocity: 92,
        });
      });
      let bp = ch.pitches[0] - 12;
      while (bp < 33) bp += 12;
      if (sketch.bassRhythm !== 'off') {
        const offs = sketch.bassRhythm === 'eighth_drive' ? [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5] : [0, 2];
        offs.forEach((off) => {
          bassNotes.push({
            id: `bn_${Math.random().toString(16).slice(2, 8)}`,
            pitch: bp,
            start_beat: bar * 4 + off,
            duration_beat: sketch.bassRhythm === 'eighth_drive' ? 0.45 : 1.9,
            velocity: 104,
          });
        });
      }
    }

    if (sketch.mix.chords.active && chordNotes.length > 0) {
      const cm = CHORD_SOUND_OPTIONS.find((c) => c.id === sketch.chordSound);
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: cm?.label || 'Chords',
        type: cm?.sf2Prog !== null ? 'sf2' : 'midi',
        bus: 'instruments',
        color: '#c084fc',
        volume: sketch.mix.chords.volume,
        pan: -0.06,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.25,
        send_delay: 0.1,
        instrument: {
          engine: cm?.sf2Prog !== null ? 'sf2' : 'synth',
          preset_name: cm?.label || 'Chords',
          drum_kit: sketch.drumKit,
          sf2_path: cm?.sf2Prog !== null ? 'assets/soundfonts/AetherStudio_GM_Starter.sf2' : null,
          sf2_bank: 0,
          sf2_program: cm?.sf2Prog ?? 0,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: 2400, resonance: 1.4, attack: 0.03, decay: 0.3, sustain: 0.7, release: 0.45 } as any,
        },
        fx: [],
        automation: [],
        clips: [{ ...mkClipBase('Chord Progression'), notes: chordNotes }],
      });
    }

    if (sketch.mix.bass.active && bassNotes.length > 0) {
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: 'Bass',
        type: 'midi',
        bus: 'bass',
        color: '#facc15',
        volume: sketch.mix.bass.volume,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.04,
        send_delay: 0,
        instrument: {
          engine: 'synth',
          preset_name: 'Deep Analog Bass',
          drum_kit: sketch.drumKit,
          sf2_path: null,
          sf2_bank: 0,
          sf2_program: 0,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: 720, resonance: 2.0, attack: 0.01, decay: 0.2, sustain: 0.55, release: 0.15 } as any,
        },
        fx: [],
        automation: [],
        clips: [{ ...mkClipBase('Bassline'), notes: bassNotes }],
      });
    }

    if (sketch.mix.melody.active && sketch.melodyNotes.length > 0) {
      const mm = MELODY_SOUND_OPTIONS.find((m) => m.id === sketch.melodyInstrument);
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: mm?.label || 'Melody',
        type: mm?.sf2Prog !== null ? 'sf2' : 'midi',
        bus: 'instruments',
        color: '#38bdf8',
        volume: sketch.mix.melody.volume,
        pan: 0.06,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.22,
        send_delay: 0.15,
        instrument: {
          engine: mm?.sf2Prog !== null ? 'sf2' : 'synth',
          preset_name: mm?.label || 'Melody',
          drum_kit: sketch.drumKit,
          sf2_path: mm?.sf2Prog !== null ? 'assets/soundfonts/AetherStudio_GM_Starter.sf2' : null,
          sf2_bank: 0,
          sf2_program: mm?.sf2Prog ?? 0,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: 3600, resonance: 1.5, attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.25 } as any,
        },
        fx: [],
        automation: [],
        clips: [
          {
            ...mkClipBase('Melody'),
            notes: sketch.melodyNotes.map((n) => ({
              id: n.id,
              pitch: n.pitch,
              start_beat: n.step * 0.25,
              duration_beat: Math.max(0.25, n.durationSteps * 0.25),
              velocity: n.velocity,
            })),
          },
        ],
      });
    }

    next.tracks = [...newTracks, ...next.tracks.filter((t) => t.type === 'audio')];
    jamEngine.stop();
    setPlaying(false);
    setRecording(false);
    await commitProject(next, `Sent ${sketch.bars}-bar Play Mode sketch to Pro Studio`, true);
    notify(tr ? `${sketch.bars} ölçülük taslak Pro Stüdyo kanallarına aktarıldı!` : `Sent ${sketch.bars}-bar sketch to Pro Studio tracks!`, 'ui');
    setUiMode('pro');
  };

  // Keyboard pitches (2 octaves from pianoOctave)
  const pianoPitches = useMemo(() => Array.from({ length: 24 }, (_, i) => pianoOctave * 12 + i), [pianoOctave]);
  const whitePitches = pianoPitches.filter((p) => !isBlackKey(p));
  const selectedBarMelodyNotes = sketch.melodyNotes.filter(
    (n) => n.step >= selectedBar * 16 && n.step < (selectedBar + 1) * 16
  );

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden">
      {/* Top Sketch Transport & Song Settings Bar */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-4 py-2 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap" data-tour="jam-play">
          <button
            onClick={() => void togglePlay()}
            className={`px-3.5 py-1.5 rounded-md font-semibold text-xs flex items-center gap-1.5 transition-all ${
              playing
                ? 'bg-[var(--v-primary-yellow)] text-black'
                : 'bg-[var(--v-primary-green)] text-black hover:brightness-110'
            }`}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playing ? (tr ? 'Durdur' : 'Stop') : tr ? 'Oynat' : 'Play'}</span>
          </button>

          <button
            data-tour="jam-rec"
            onClick={() => void toggleRecord()}
            className={`px-3 py-1.5 rounded-md font-semibold text-xs flex items-center gap-1.5 border transition-all ${
              recording
                ? 'bg-rose-600 text-white border-rose-400 animate-pulse'
                : 'virgo-bg text-rose-300 border-rose-500/40 hover:bg-rose-500/15'
            }`}
            title={tr ? 'Canlı MIDI Kaydı (Klavye veya USB MIDI)' : 'Live MIDI Record (Keyboard or USB MIDI)'}
          >
            <Circle className={`w-3 h-3 ${recording ? 'fill-white' : 'fill-rose-400'}`} />
            <span>{recording ? (tr ? 'Kayıtta' : 'Recording') : tr ? 'MIDI Kaydet' : 'Record MIDI'}</span>
          </button>

          <div className="px-2.5 py-1 rounded bg-black/30 border border-[var(--v-border)] font-mono text-[11px] text-slate-200">
            {tr ? 'Ölçü' : 'Bar'} <span className="text-[var(--v-primary-yellow)] font-bold">{currentBar + 1}/{sketch.bars}</span> · {currentBeatInBar}
          </div>

          {/* Flexible Bar Length Selector (1, 2, 4, 8 Bars — NOT locked to 16 steps!) */}
          <div className="flex items-center gap-1 bg-black/25 p-0.5 rounded border border-[var(--v-border)]" data-tour="jam-length">
            {([1, 2, 4, 8] as const).map((b) => (
              <button
                key={b}
                onClick={() => changeBars(b)}
                className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                  sketch.bars === b
                    ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold'
                    : 'text-[var(--v-muted)] hover:text-white'
                }`}
              >
                {b} {tr ? 'Ölçü' : b === 1 ? 'Bar' : 'Bars'}
              </button>
            ))}
          </div>

          {/* BPM / Key / Scale */}
          <div className="flex items-center gap-1.5 text-xs" data-tour="jam-controls">
            <span className="text-[10px] font-mono text-[var(--v-muted)]">BPM</span>
            <input
              type="number"
              min={50}
              max={200}
              value={sketch.bpm}
              onChange={(e) => setSketch((p) => ({ ...p, bpm: Math.max(50, Math.min(200, Number(e.target.value) || 112)) }))}
              className="studio-input w-14 py-1 font-mono text-center text-[var(--v-primary-yellow)]"
            />
            <select
              value={sketch.key}
              onChange={(e) => setSketch((p) => ({ ...p, key: e.target.value }))}
              className="studio-input py-1 font-semibold text-[var(--v-primary-green)]"
            >
              {NOTE_NAMES.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <select
              value={sketch.scale}
              onChange={(e) => setSketch((p) => ({ ...p, scale: e.target.value }))}
              className="studio-input py-1 max-w-[130px]"
            >
              {Object.entries(SCALE_LABELS).map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button onClick={() => startTour('play')} className="studio-btn">
            <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span>{tr ? 'Tanıtım' : 'Walkthrough'}</span>
          </button>
          <button
            onClick={() => setTutorialOpen((v) => !v)}
            className={`studio-btn ${tutorialOpen ? 'studio-btn-active' : ''}`}
          >
            <GraduationCap className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            <span>{tr ? 'İlk Şarkı Dersi' : 'First Track Guide'}</span>
          </button>
          <button
            data-tour="jam-save"
            onClick={() => void sendToProStudio()}
            className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--v-elevated)] border border-[var(--v-primary-green)]/70 text-[var(--v-primary-yellow)] hover:brightness-110 flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{tr ? 'Pro Stüdyoya Gönder' : 'Send to Pro Studio'}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Studio Body */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="max-w-[1600px] mx-auto w-full space-y-4">
          {/* Optional 5-Step Adult-Beginner Interactive Tutorial */}
          {tutorialOpen && (
            <div className="p-3.5 rounded-lg virgo-panel border border-[var(--v-primary-green)]/60 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <GraduationCap className="w-4 h-4 text-[var(--v-primary-yellow)]" />
                  <span>{tr ? 'Etkileşimli Ders: Sıfırdan İlk Parçanı Kur' : 'Interactive Guide: Build Your First Track From Scratch'}</span>
                </div>
                <button onClick={() => setTutorialOpen(false)} className="text-[var(--v-muted)] hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-[11px]">
                {[
                  {
                    done: sketch.bars >= 2 && playing,
                    title: tr ? '1. Süre & Oynat' : '1. Set Length & Play',
                    desc: tr ? '4 Ölçü seç ve Oynat (Space) bas.' : 'Choose 4 Bars and press Play (Space).',
                    action: () => { changeBars(4); if (!playing) void togglePlay(); },
                  },
                  {
                    done: tutChordEdited,
                    title: tr ? '2. Akor Yürüyüşü Kur' : '2. Build Chords',
                    desc: tr ? 'Her ölçüye kendi akorunu seç.' : 'Select a bar and assign a scale chord.',
                    action: () => setActiveTool('chords'),
                  },
                  {
                    done: tutDrumEdited,
                    title: tr ? '3. Davul Ritmi Yaz' : '3. Program Drums',
                    desc: tr ? 'Davul sekmesinde Kick/Snare düzenle.' : 'Edit Kick, Snare & Hi-Hat hits.',
                    action: () => setActiveTool('drums'),
                  },
                  {
                    done: tutMelodyCount >= 2,
                    title: tr ? '4. Melodi Kaydet' : '4. Record Melody',
                    desc: tr ? 'MIDI Kaydet aç, Klavyede 1–7 dereceleri çal.' : 'Arm Record MIDI & play highlighted keys.',
                    action: () => { setActiveTool('keyboard'); if (!recording) void toggleRecord(); },
                  },
                  {
                    done: false,
                    title: tr ? '5. Pro Stüdyoya Aktar' : '5. Send to Pro Studio',
                    desc: tr ? 'Miks ve dışa aktarım için gönder.' : 'Export into full editable Pro tracks.',
                    action: () => void sendToProStudio(),
                  },
                ].map((s, i) => (
                  <button
                    key={i}
                    onClick={s.action}
                    className={`p-2.5 rounded-md border text-left transition-colors ${
                      s.done
                        ? 'bg-emerald-500/15 border-emerald-400/70 text-emerald-100'
                        : 'virgo-bg border-[var(--v-border)] text-slate-200 hover:border-[var(--v-primary-yellow)]/60'
                    }`}
                  >
                    <div className="font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${s.done ? 'text-emerald-400' : 'text-slate-600'}`} />
                      <span>{s.title}</span>
                    </div>
                    <div className="text-[10px] text-[var(--v-muted)] mt-0.5">{s.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Multi-Bar Arrangement Overview Timeline (1, 2, 4, or 8 Bars — Click any Bar to Edit!) */}
          <div data-tour="jam-timeline" className="rounded-lg virgo-panel border border-[var(--v-border)] overflow-hidden">
            {/* Bar Selector Ruler */}
            <div className="flex border-b border-[var(--v-border)] bg-black/25">
              <div className="w-36 shrink-0 px-3 py-1.5 text-[10px] font-mono uppercase text-[var(--v-muted)] border-r border-[var(--v-border)] flex items-center gap-1.5">
                <Layers className="w-3 h-3" /> {tr ? 'Kanallar' : 'Tracks'}
              </div>
              <div className="flex-1 grid" style={{ gridTemplateColumns: `repeat(${sketch.bars}, minmax(0, 1fr))` }}>
                {Array.from({ length: sketch.bars }).map((_, b) => {
                  const isSel = selectedBar === b;
                  const isPlay = playing && currentBar === b;
                  return (
                    <button
                      key={b}
                      onClick={() => setSelectedBar(b)}
                      className={`py-1.5 px-2 text-left text-[10.5px] font-mono border-r border-[var(--v-border)]/60 last:border-r-0 flex items-center justify-between transition-colors ${
                        isSel
                          ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold'
                          : isPlay
                          ? 'bg-emerald-500/10 text-emerald-300'
                          : 'text-[var(--v-muted)] hover:text-white'
                      }`}
                    >
                      <span>{tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}</span>
                      {isSel && <span className="text-[9px] uppercase opacity-75">{tr ? 'Seçili' : 'Editing'}</span>}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4 Real Multi-Bar Lanes: Chords, Bass, Melody, Drums */}
            {(
              [
                { id: 'chords' as SketchTrackId, label: tr ? 'Akorlar' : 'Chords', color: '#c084fc', tab: 'chords' as SketchToolTab },
                { id: 'bass' as SketchTrackId, label: tr ? 'Bas' : 'Bass', color: '#facc15', tab: 'chords' as SketchToolTab },
                { id: 'melody' as SketchTrackId, label: tr ? 'Melodi (MIDI)' : 'Melody (MIDI)', color: '#38bdf8', tab: 'keyboard' as SketchToolTab },
                { id: 'drums' as SketchTrackId, label: tr ? 'Davul' : 'Drums', color: '#4ade80', tab: 'drums' as SketchToolTab },
              ]
            ).map((lane) => {
              const m = sketch.mix[lane.id];
              return (
                <div key={lane.id} className="flex border-b border-[var(--v-border)]/60 last:border-b-0 items-stretch">
                  {/* Track Header */}
                  <div className="w-36 shrink-0 px-2.5 py-1.5 border-r border-[var(--v-border)] flex items-center justify-between gap-1 bg-black/15">
                    <button
                      onClick={() => setActiveTool(lane.tab)}
                      className="text-[11px] font-medium text-slate-200 hover:text-white truncate flex items-center gap-1.5"
                    >
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: m.active ? lane.color : '#475569' }} />
                      <span>{lane.label}</span>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => toggleTrackMute(lane.id)}
                        className={`w-5 h-5 rounded text-[9px] font-bold border ${
                          !m.active ? 'bg-amber-400 text-black border-amber-300' : 'border-[var(--v-border)] text-slate-400 hover:text-white'
                        }`}
                        title="Mute"
                      >
                        M
                      </button>
                      <button
                        onClick={() => toggleTrackSolo(lane.id)}
                        className={`w-5 h-5 rounded text-[9px] font-bold border ${
                          m.solo ? 'bg-sky-400 text-black border-sky-300' : 'border-[var(--v-border)] text-slate-400 hover:text-white'
                        }`}
                        title="Solo"
                      >
                        S
                      </button>
                    </div>
                  </div>

                  {/* Multi-Bar Content Cells */}
                  <div
                    className={`flex-1 grid ${!m.active ? 'opacity-35' : ''}`}
                    style={{ gridTemplateColumns: `repeat(${sketch.bars}, minmax(0, 1fr))` }}
                  >
                    {Array.from({ length: sketch.bars }).map((_, b) => {
                      const isSel = selectedBar === b;
                      const isPlayBar = playing && currentBar === b;
                      const deg = sketch.barChords[b];
                      const ch = deg !== null && deg !== undefined ? diatonicChords[deg % diatonicChords.length] : null;
                      const barMel = sketch.melodyNotes.filter((n) => n.step >= b * 16 && n.step < (b + 1) * 16);
                      const barDrumCount = [0, 1, 2, 3].reduce(
                        (acc, r) => acc + sketch.drumGrid[r].slice(b * 16, (b + 1) * 16).filter(Boolean).length,
                        0
                      );

                      return (
                        <button
                          key={b}
                          onClick={() => {
                            setSelectedBar(b);
                            setActiveTool(lane.tab);
                          }}
                          className={`h-9 px-2 border-r border-[var(--v-border)]/50 last:border-r-0 text-left flex items-center gap-1.5 relative overflow-hidden transition-colors ${
                            isSel ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]'
                          }`}
                        >
                          {isPlayBar && (
                            <div
                              className="absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-yellow)] pointer-events-none"
                              style={{ left: `${((globalStep % 16) / 16) * 100}%` }}
                            />
                          )}

                          {lane.id === 'chords' && (
                            <span
                              className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold truncate"
                              style={{
                                backgroundColor: ch ? `${lane.color}22` : 'transparent',
                                color: ch ? '#e9d5ff' : '#64748b',
                                border: ch ? `1px solid ${lane.color}55` : '1px dashed #334155',
                              }}
                            >
                              {ch ? `${ch.name} (${ch.roman})` : '—'}
                            </span>
                          )}

                          {lane.id === 'bass' && (
                            <span className="text-[10.5px] font-mono text-amber-200/80 truncate">
                              {ch && sketch.bassRhythm !== 'off' ? `${NOTE_NAMES[ch.rootPc]} · ${sketch.bassRhythm.replace('_', ' ')}` : '—'}
                            </span>
                          )}

                          {lane.id === 'melody' && (
                            <div className="flex items-center gap-1 overflow-hidden">
                              {barMel.length === 0 ? (
                                <span className="text-[10px] font-mono text-slate-600">—</span>
                              ) : (
                                barMel.slice(0, 6).map((n) => (
                                  <span
                                    key={n.id}
                                    className="px-1 py-0.5 rounded text-[9px] font-mono bg-sky-500/25 text-sky-200 border border-sky-400/40"
                                  >
                                    {midiToNoteName(n.pitch)}
                                  </span>
                                ))
                              )}
                              {barMel.length > 6 && (
                                <span className="text-[9px] font-mono text-sky-300">+{barMel.length - 6}</span>
                              )}
                            </div>
                          )}

                          {lane.id === 'drums' && (
                            <div className="flex-1 flex items-center gap-0.5 h-4">
                              {Array.from({ length: 16 }).map((__, s) => {
                                const hit =
                                  sketch.drumGrid[0]?.[b * 16 + s] ||
                                  sketch.drumGrid[1]?.[b * 16 + s] ||
                                  sketch.drumGrid[2]?.[b * 16 + s] ||
                                  sketch.drumGrid[3]?.[b * 16 + s];
                                return (
                                  <span
                                    key={s}
                                    className="flex-1 h-2.5 rounded-[1px]"
                                    style={{ backgroundColor: hit ? '#4ade80' : 'rgba(255,255,255,0.05)' }}
                                  />
                                );
                              })}
                              <span className="text-[9px] font-mono text-slate-500 ml-1 shrink-0">{barDrumCount}</span>
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 3 Focused Adult-Beginner Studio Tools */}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'chords' as SketchToolTab, label: tr ? 'Akor & Armoni Kurucu' : 'Chords & Harmony', icon: <Music2 className="w-3.5 h-3.5" /> },
                  { id: 'keyboard' as SketchToolTab, label: tr ? 'Klavye & Melodi Kaydı' : 'Scale Keyboard & Melody', icon: <Piano className="w-3.5 h-3.5" /> },
                  { id: 'drums' as SketchToolTab, label: tr ? 'Davul Ritim Sıralayıcı' : 'Drum Pattern Sequencer', icon: <Drum className="w-3.5 h-3.5" /> },
                ]
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTool(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                    activeTool === tab.id
                      ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]'
                      : 'virgo-panel text-[var(--v-muted)] border-[var(--v-border)] hover:text-white'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
            <div className="text-[11px] font-mono text-[var(--v-muted)]">
              {tr ? `Düzenlenen: Ölçü ${selectedBar + 1} / ${sketch.bars}` : `Editing: Bar ${selectedBar + 1} of ${sketch.bars}`}
            </div>
          </div>

          {/* TOOL 1: CHORDS & HARMONY BUILDER */}
          {activeTool === 'chords' && (
            <div data-tour="jam-pads" className="virgo-panel border border-[var(--v-border)] rounded-lg p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold text-white">
                    {tr
                      ? `Ölçü ${selectedBar + 1} için ${sketch.key} ${sketch.scale} Gam Akorları`
                      : `${sketch.key} ${sketch.scale} Scale Chords — Click to Assign to Bar ${selectedBar + 1}`}
                  </div>
                  <div className="text-[11px] text-[var(--v-muted)]">
                    {tr
                      ? 'Her akor seçili tona tam uyumludur. Dinlemek ve seçili ölçüye yerleştirmek için bir karta tıkla.'
                      : 'Every chord below belongs naturally to your key. Click any chord to audition and place it on the selected bar.'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={sketch.chordSound}
                    onChange={(e) => setSketch((p) => ({ ...p, chordSound: e.target.value as ChordSoundId }))}
                    className="studio-input py-1 text-xs"
                  >
                    {CHORD_SOUND_OPTIONS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                  <select
                    value={sketch.chordRhythm}
                    onChange={(e) => setSketch((p) => ({ ...p, chordRhythm: e.target.value as ChordRhythmMode }))}
                    className="studio-input py-1 text-xs"
                  >
                    <option value="sustain">{tr ? 'Uzun Akor (Sustain)' : 'Sustained Chords'}</option>
                    <option value="pulse">{tr ? 'Dörtlük Vuruş (Pulse)' : 'Quarter Pulse'}</option>
                    <option value="syncopated">{tr ? 'Ritmik Senkop' : 'Syncopated'}</option>
                    <option value="arp">{tr ? 'Arpej (Tek Tek)' : 'Arpeggio'}</option>
                  </select>
                  <select
                    value={sketch.bassSound}
                    onChange={(e) => setSketch((p) => ({ ...p, bassSound: e.target.value as BassSoundId }))}
                    className="studio-input py-1 text-xs"
                  >
                    {BASS_SOUND_OPTIONS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                  </select>
                  <select
                    value={sketch.bassRhythm}
                    onChange={(e) => setSketch((p) => ({ ...p, bassRhythm: e.target.value as BassRhythmMode }))}
                    className="studio-input py-1 text-xs"
                  >
                    <option value="root_whole">{tr ? 'Bas: Kök Nota' : 'Bass: Root Notes'}</option>
                    <option value="octave_groove">{tr ? 'Bas: Oktav Yürüyüş' : 'Bass: Octave Groove'}</option>
                    <option value="eighth_drive">{tr ? 'Bas: 8\'lik Sürüş' : 'Bass: 8th Drive'}</option>
                    <option value="off">{tr ? 'Bas: Kapalı' : 'Bass: Off'}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                {diatonicChords.map((ch) => {
                  const isAssigned = sketch.barChords[selectedBar] === ch.degreeIndex;
                  return (
                    <button
                      key={ch.degreeIndex}
                      onClick={() => assignChordToBar(selectedBar, ch.degreeIndex)}
                      className={`p-3 rounded-lg border text-left transition-all flex flex-col justify-between gap-2 ${
                        isAssigned
                          ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)] shadow-[0_0_16px_-6px_var(--v-primary-yellow)]'
                          : 'virgo-bg border-[var(--v-border)] hover:border-[var(--v-support-purple)]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-mono text-[var(--v-primary-green)] font-bold">{ch.roman}</span>
                        <span className="text-[10px] font-mono text-[var(--v-muted)]">
                          {ch.pitches.slice(0, 3).map((p) => midiToNoteName(p).replace(/\d/, '')).join('-')}
                        </span>
                      </div>
                      <div>
                        <div className="text-base font-bold text-white">{ch.name}</div>
                        <div className="text-[10.5px] text-[var(--v-muted)]">{tr ? ch.feelTr : ch.feelEn}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between pt-1 text-[11px] text-[var(--v-muted)]">
                <span>
                  {tr
                    ? 'İpucu: Üstteki zaman çizelgesinden Ölçü 1, 2, 3, 4… seçerek her ölçüye farklı bir akor ata.'
                    : 'Tip: Click Bar 1, Bar 2, Bar 3, Bar 4 in the timeline above to assign a custom chord to each bar.'}
                </span>
                <button
                  onClick={() => assignChordToBar(selectedBar, null)}
                  className="studio-btn py-0.5 text-[10.5px] hover:text-rose-400"
                >
                  {tr ? 'Bu Ölçüyü Sustur' : 'Rest This Bar'}
                </button>
              </div>
            </div>
          )}

          {/* TOOL 2: SCALE KEYBOARD & LIVE MIDI MELODY */}
          {activeTool === 'keyboard' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-lg p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={sketch.melodyInstrument}
                    onChange={(e) => setSketch((p) => ({ ...p, melodyInstrument: e.target.value as MelodyInstrumentId }))}
                    className="studio-input py-1"
                  >
                    {MELODY_SOUND_OPTIONS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>

                  <div className="flex items-center gap-1">
                    <span className="text-[var(--v-muted)]">{tr ? 'Oktav' : 'Octave'}:</span>
                    <button onClick={() => setPianoOctave((o) => Math.max(2, o - 1))} className="studio-btn px-2 py-0.5">-</button>
                    <span className="font-mono text-[var(--v-primary-yellow)] font-semibold">C{pianoOctave}–B{pianoOctave + 1}</span>
                    <button onClick={() => setPianoOctave((o) => Math.min(6, o + 1))} className="studio-btn px-2 py-0.5">+</button>
                  </div>

                  <div className="flex items-center gap-1">
                    <span className="text-[var(--v-muted)]">Snap:</span>
                    {([4, 2, 1] as const).map((q) => (
                      <button
                        key={q}
                        onClick={() => setQuantizeSteps(q)}
                        className={`studio-btn py-0.5 px-2 font-mono text-[10.5px] ${quantizeSteps === q ? 'studio-btn-active' : ''}`}
                      >
                        {q === 4 ? '1/4' : q === 2 ? '1/8' : '1/16'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setSketch((p) => ({ ...p, melodyNotes: p.melodyNotes.slice(0, -1) }))}
                    disabled={sketch.melodyNotes.length === 0}
                    className="studio-btn py-1 disabled:opacity-40"
                  >
                    <Undo2 className="w-3.5 h-3.5" /> {tr ? 'Son Notayı Sil' : 'Undo Note'}
                  </button>
                  <button
                    onClick={() =>
                      setSketch((p) => ({
                        ...p,
                        melodyNotes: p.melodyNotes.filter(
                          (n) => n.step < selectedBar * 16 || n.step >= (selectedBar + 1) * 16
                        ),
                      }))
                    }
                    disabled={selectedBarMelodyNotes.length === 0}
                    className="studio-btn py-1 hover:text-rose-400 disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {tr ? `Ölçü ${selectedBar + 1} Temizle` : `Clear Bar ${selectedBar + 1}`}
                  </button>
                </div>
              </div>

              {/* Clean 2-Octave Scale Piano with Scale Degree Numbers (1-7) */}
              <div className="relative h-52 select-none flex rounded-md overflow-hidden border border-[var(--v-border)] bg-[#090c12]">
                {whitePitches.map((p) => {
                  const inScale = isPitchInScale(p, sketch.key, sketch.scale);
                  const root = isRootPitch(p, sketch.key);
                  const deg = getScaleDegree(p, sketch.key, sketch.scale);
                  const lit = activePitch === p;
                  const keyLbl = OFFSET_TO_KEY_LABEL[p - pianoOctave * 12];
                  const nextIsBlack = isBlackKey(p + 1) && p + 1 < pianoOctave * 12 + 24;
                  const bp = p + 1;
                  const bInScale = isPitchInScale(bp, sketch.key, sketch.scale);
                  const bRoot = isRootPitch(bp, sketch.key);
                  const bDeg = getScaleDegree(bp, sketch.key, sketch.scale);
                  const bLit = activePitch === bp;
                  const bKeyLbl = OFFSET_TO_KEY_LABEL[bp - pianoOctave * 12];

                  return (
                    <div key={p} className="relative flex-1 h-full">
                      <button
                        onMouseDown={() => playAndMaybeRecordNote(p, 112)}
                        className={`w-full h-full border-r border-slate-700/60 flex flex-col justify-end items-center pb-2.5 gap-1 transition-colors ${
                          lit
                            ? 'bg-[var(--v-primary-yellow)] text-black'
                            : root
                            ? 'bg-emerald-200 text-black hover:bg-emerald-100'
                            : inScale
                            ? 'bg-slate-100 text-slate-900 hover:bg-white'
                            : 'bg-slate-300/65 text-slate-500 hover:bg-slate-200'
                        }`}
                      >
                        {deg !== null && (
                          <span className={`text-[9px] font-mono font-bold px-1 rounded ${root ? 'bg-emerald-700 text-white' : 'bg-sky-600/20 text-sky-900'}`}>
                            {deg}
                          </span>
                        )}
                        <span className="text-[10px] font-mono font-bold">{midiToNoteName(p)}</span>
                        {keyLbl && <span className="text-[8.5px] font-mono opacity-60">{keyLbl}</span>}
                      </button>

                      {nextIsBlack && (
                        <button
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            playAndMaybeRecordNote(bp, 112);
                          }}
                          className={`absolute top-0 -right-[32%] w-[64%] h-[58%] z-20 rounded-b border border-black flex flex-col justify-end items-center pb-2 gap-0.5 transition-colors shadow-lg ${
                            bLit
                              ? 'bg-[var(--v-primary-green)] text-black'
                              : bRoot
                              ? 'bg-emerald-900 text-emerald-200 border-emerald-400'
                              : bInScale
                              ? 'bg-slate-900 text-sky-300 border-sky-500/60'
                              : 'bg-[#090b10] text-slate-600'
                          }`}
                        >
                          {bDeg !== null && <span className="text-[8.5px] font-mono font-bold">{bDeg}</span>}
                          {bKeyLbl && <span className="text-[8px] font-mono opacity-75">{bKeyLbl}</span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="text-[11px] text-[var(--v-muted)] flex flex-wrap items-center justify-between gap-2">
                <span>
                  {tr
                    ? 'Numaralı tuşlar (1–7) aktif gam notalarıdır. Bilgisayar klavyesi (Z–M, Q–U) veya USB MIDI klavye ile canlı çal ve kaydet.'
                    : 'Numbered keys (1–7) are your active scale degrees (1 = root). Play with mouse, keyboard (Z–M, Q–U), or any USB MIDI keyboard.'}
                </span>
                <span className="font-mono text-slate-300">
                  {sketch.melodyNotes.length} {tr ? 'kayıtlı nota' : 'recorded notes'}
                </span>
              </div>
            </div>
          )}

          {/* TOOL 3: MULTI-BAR DRUM PATTERN SEQUENCER */}
          {activeTool === 'drums' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={sketch.drumKit}
                    onChange={(e) => setSketch((p) => ({ ...p, drumKit: e.target.value }))}
                    className="studio-input py-1"
                  >
                    {DRUM_KIT_OPTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                  </select>
                  <button
                    onClick={copySelectedBarDrumsToAll}
                    className="studio-btn py-1"
                    title={tr ? 'Bu ölçünün davulunu tüm ölçülere kopyala' : 'Copy this bar pattern to all bars'}
                  >
                    <Copy className="w-3.5 h-3.5" /> {tr ? `Ölçü ${selectedBar + 1} → Tümü` : `Copy Bar ${selectedBar + 1} → All`}
                  </button>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10.5px] text-[var(--v-muted)]">{tr ? 'Şablonlar:' : 'Starter Patterns:'}</span>
                  {(
                    [
                      ['pop', 'Pop / Rock'],
                      ['four_floor', '4-on-Floor'],
                      ['hiphop', 'Hip-Hop'],
                      ['empty', tr ? 'Temizle' : 'Clear'],
                    ] as const
                  ).map(([tpl, lbl]) => (
                    <button
                      key={tpl}
                      onClick={() => {
                        setSketch((p) => ({ ...p, drumGrid: createDrumGrid(p.bars, tpl) }));
                        setTutDrumEdited(true);
                      }}
                      className="studio-btn py-0.5 text-[10.5px]"
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                {(
                  [
                    { label: 'Kick', color: '#4ade80' },
                    { label: 'Snare', color: '#facc15' },
                    { label: 'Hi-Hat', color: '#38bdf8' },
                    { label: 'Clap', color: '#f472b6' },
                  ]
                ).map((row, laneIdx) => (
                  <div key={row.label} className="flex items-center gap-2">
                    <span className="w-14 text-[11px] font-mono text-slate-300 text-right shrink-0">{row.label}</span>
                    <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                      {Array.from({ length: 16 }).map((_, s) => {
                        const absStep = selectedBar * 16 + s;
                        const on = Boolean(sketch.drumGrid[laneIdx]?.[absStep]);
                        const isNow = playing && globalStep === absStep;
                        const isBeatStart = s % 4 === 0;
                        return (
                          <button
                            key={s}
                            onClick={() => toggleDrumStep(laneIdx, s)}
                            className="h-8 rounded border transition-all"
                            style={{
                              backgroundColor: on ? row.color : isBeatStart ? 'rgba(255,255,255,0.04)' : 'rgba(10,12,20,0.85)',
                              borderColor: isNow ? '#ffffff' : on ? '#ffffff88' : isBeatStart ? '#475569' : '#1e293b',
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
