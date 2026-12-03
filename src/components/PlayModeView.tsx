import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  Drum,
  Music2,
  Pause,
  Piano,
  Play,
  Send,
  Sliders,
  Trash2,
  Undo2,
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
import { HelpTip } from './HelpTip';

type ToolTab = 'drums' | 'chords' | 'melody';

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
  const { project, commitProject, setUiMode, notify, pause: pauseMainTransport, setShowGuideModal } = useDawStore();
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [sketch, setSketch] = useState<SketchState>(() => createDefaultSketchState());
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [globalStep, setGlobalStep] = useState(-1);
  const [activeTab, setActiveTab] = useState<ToolTab>('chords');
  const [selectedBar, setSelectedBar] = useState<number>(0);
  const [pianoOctave, setPianoOctave] = useState<number>(4);
  const [quantizeSteps, setQuantizeSteps] = useState<1 | 2 | 4>(2);
  const [activePitch, setActivePitch] = useState<number | null>(null);
  const [showMixerDrawer, setShowMixerDrawer] = useState(false);
  const [showTheoryLabels, setShowTheoryLabels] = useState(true);

  const globalStepRef = useRef<number>(0);

  useEffect(() => {
    const onJumpTab = (e: Event) => {
      const detail = (e as CustomEvent<ToolTab>).detail;
      if (detail === 'drums' || detail === 'chords' || detail === 'melody') {
        setActiveTab(detail);
      }
    };
    window.addEventListener('virgo-playmode-tab', onJumpTab);
    return () => window.removeEventListener('virgo-playmode-tab', onJumpTab);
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
    setActiveTab('melody');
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
  };

  const playNote = (pitch: number, velocity = 112) => {
    setActivePitch(pitch);
    void jamEngine.playMelodyVoice(pitch, undefined, 0.5, 0.32 * (velocity / 127));
    window.setTimeout(() => setActivePitch((p) => (p === pitch ? null : p)), 170);

    if (recording) {
      const rawStep = globalStepRef.current >= 0 ? globalStepRef.current : selectedBar * 16;
      const snapped = (Math.round(rawStep / quantizeSteps) * quantizeSteps) % totalSteps;
      setSketch((prev) => {
        if (prev.melodyNotes.some((n) => n.step === snapped && n.pitch === pitch)) return prev;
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
    }
  };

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
      if (k === '-') { setPianoOctave((o) => Math.max(2, o - 1)); return; }
      if (k === '=' || k === '+') { setPianoOctave((o) => Math.min(6, o + 1)); return; }
      const off = PIANO_KEY_OFFSETS[k];
      if (off !== undefined) {
        e.preventDefault();
        playNote(pianoOctave * 12 + off, 112);
      }
    };

    let midiAccess: any = null;
    const onMidi = (ev: any) => {
      const [status, note, velocity] = ev.data || [];
      if ((status & 0xf0) === 0x90 && velocity > 0) playNote(note, velocity);
    };
    if (typeof navigator !== 'undefined' && typeof (navigator as any).requestMIDIAccess === 'function') {
      (navigator as any).requestMIDIAccess().then((access: any) => {
        midiAccess = access;
        for (const input of access.inputs.values()) input.onmidimessage = onMidi;
      }).catch(() => {});
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (midiAccess) for (const input of midiAccess.inputs.values()) input.onmidimessage = null;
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
  };

  const copyBarDrumsToAll = () => {
    const srcStart = selectedBar * 16;
    setSketch((prev) => ({
      ...prev,
      drumGrid: prev.drumGrid.map((row) => {
        const slice = row.slice(srcStart, srcStart + 16);
        return Array.from({ length: prev.bars * 16 }, (_, s) => slice[s % 16] ?? false);
      }),
    }));
    notify(tr ? `Ölçü ${selectedBar + 1} davulu tüm ölçülere kopyalandı` : `Copied Bar ${selectedBar + 1} drums to all ${sketch.bars} bars`, 'ui');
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
    const drumMidiNotes: any[] = [];
    const laneMidi = [36, 38, 42, 39];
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

    const chordNotes: any[] = [];
    const bassNotes: any[] = [];
    for (let bar = 0; bar < sketch.bars; bar++) {
      const deg = sketch.barChords[bar];
      if (deg === null || deg === undefined) continue;
      const ch = diatonicChords[deg % diatonicChords.length];
      if (!ch) continue;
      ch.pitches.forEach((p) => {
        chordNotes.push({ id: `cn_${Math.random().toString(16).slice(2, 8)}`, pitch: p, start_beat: bar * 4, duration_beat: 3.85, velocity: 92 });
      });
      let bp = ch.pitches[0] - 12;
      while (bp < 33) bp += 12;
      if (sketch.bassRhythm !== 'off') {
        const offs = sketch.bassRhythm === 'eighth_drive' ? [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5] : [0, 2];
        offs.forEach((off) => {
          bassNotes.push({ id: `bn_${Math.random().toString(16).slice(2, 8)}`, pitch: bp, start_beat: bar * 4 + off, duration_beat: sketch.bassRhythm === 'eighth_drive' ? 0.45 : 1.9, velocity: 104 });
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
    notify(tr ? `${sketch.bars} ölçülük çalışma Pro Stüdyoya aktarıldı!` : `Sent ${sketch.bars}-bar sketch to Pro Studio!`, 'ui');
    setUiMode('pro');
  };

  const pianoPitches = useMemo(() => Array.from({ length: 24 }, (_, i) => pianoOctave * 12 + i), [pianoOctave]);
  const whitePitches = pianoPitches.filter((p) => !isBlackKey(p));

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden">
      {/* Clean Top Bar: Play, BPM, Key/Scale (full 13 scales + HelpTips), Bar Length (1/2/4/8), Guide, Send to Pro */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 flex-wrap" data-tour="jam-play">
          <button
            onClick={() => void togglePlay()}
            className={`px-4 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-all ${
              playing
                ? 'bg-[var(--v-primary-yellow)] text-black'
                : 'bg-[var(--v-primary-green)] text-black hover:brightness-110'
            }`}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playing ? (tr ? 'Durdur' : 'Stop') : tr ? 'Oynat' : 'Play'}</span>
          </button>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/25 border border-[var(--v-border)] text-xs">
            <span className="text-[var(--v-muted)] inline-flex items-center">BPM <HelpTip topicId="bpm-tempo" /></span>
            <input
              type="number"
              min={50}
              max={200}
              value={sketch.bpm}
              onChange={(e) => setSketch((p) => ({ ...p, bpm: Math.max(50, Math.min(200, Number(e.target.value) || 112)) }))}
              className="w-12 bg-transparent font-mono font-bold text-[var(--v-primary-yellow)] text-center focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/25 border border-[var(--v-border)] text-xs" data-tour="jam-controls">
            <span className="text-[var(--v-muted)] inline-flex items-center">{tr ? 'Ton / Gam' : 'Key / Scale'} <HelpTip topicId="key-and-scale" /></span>
            <select
              value={sketch.key}
              onChange={(e) => setSketch((p) => ({ ...p, key: e.target.value }))}
              className="bg-transparent text-[var(--v-primary-green)] font-mono font-bold focus:outline-none cursor-pointer"
            >
              {NOTE_NAMES.map((k) => <option key={k} value={k} style={{ background: '#111622' }}>{k}</option>)}
            </select>
            <select
              value={sketch.scale}
              onChange={(e) => setSketch((p) => ({ ...p, scale: e.target.value }))}
              className="bg-transparent text-slate-200 focus:outline-none cursor-pointer max-w-[135px]"
            >
              {Object.entries(SCALE_LABELS).map(([k, lbl]) => <option key={k} value={k} style={{ background: '#111622' }}>{lbl}</option>)}
            </select>
          </div>

          <div className="flex items-center gap-1 bg-black/25 p-0.5 rounded-lg border border-[var(--v-border)] text-xs">
            {([1, 2, 4, 8] as const).map((b) => (
              <button
                key={b}
                onClick={() => changeBars(b)}
                className={`px-2 py-1 rounded font-mono text-[11px] transition-colors ${
                  sketch.bars === b
                    ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold'
                    : 'text-[var(--v-muted)] hover:text-white'
                }`}
              >
                {b} {tr ? 'Ölçü' : b === 1 ? 'Bar' : 'Bars'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowMixerDrawer((v) => !v)}
            className={`studio-btn py-1.5 px-2.5 ${showMixerDrawer ? 'studio-btn-active' : ''}`}
            title={tr ? 'Kanal Sesleri, Mute & Solo' : 'Track Volumes, Mute & Solo'}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>{tr ? 'Mikser' : 'Mix'}</span>
            {showMixerDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
          <button
            onClick={() => {
              window.dispatchEvent(new CustomEvent('virgo-open-guide-section', { detail: 'play' }));
              setShowGuideModal(true);
            }}
            className="studio-btn py-1.5 px-2.5"
          >
            <BookOpen className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            <span>{tr ? 'Play Mode Rehberi' : 'Play Mode Guide'}</span>
          </button>
          <button
            data-tour="jam-save"
            onClick={() => void sendToProStudio()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--v-elevated)] border border-[var(--v-primary-green)]/70 text-[var(--v-primary-yellow)] hover:brightness-110 flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{tr ? 'Pro Stüdyoya Gönder' : 'Send to Pro Studio'}</span>
          </button>
        </div>
      </div>

      {/* Main Clean Centered Workspace */}
      <div className="flex-1 overflow-y-auto p-5">
        <div className="max-w-5xl mx-auto w-full space-y-4">
          {/* Collapsible Track Mixer Drawer (Progressive Disclosure — full Mute/Solo/Volume without clutter!) */}
          {showMixerDrawer && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  ['drums', tr ? 'Davul' : 'Drums', '#4ade80'],
                  ['chords', tr ? 'Akorlar' : 'Chords', '#c084fc'],
                  ['bass', tr ? 'Bas' : 'Bass', '#facc15'],
                  ['melody', tr ? 'Melodi' : 'Melody', '#38bdf8'],
                ] as Array<[SketchTrackId, string, string]>
              ).map(([id, lbl, col]) => {
                const m = sketch.mix[id];
                return (
                  <div key={id} className="p-2.5 rounded-lg virgo-bg border border-[var(--v-border)] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: m.active ? col : '#475569' }} />
                        {lbl}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setSketch((p) => ({ ...p, mix: { ...p.mix, [id]: { ...p.mix[id], active: !p.mix[id].active } } }))}
                          className={`w-5 h-5 rounded text-[9px] font-bold border ${!m.active ? 'bg-amber-400 text-black border-amber-300' : 'border-[var(--v-border)] text-slate-400 hover:text-white'}`}
                          title="Mute"
                        >
                          M
                        </button>
                        <button
                          onClick={() => setSketch((p) => ({ ...p, mix: { ...p.mix, [id]: { ...p.mix[id], solo: !p.mix[id].solo } } }))}
                          className={`w-5 h-5 rounded text-[9px] font-bold border ${m.solo ? 'bg-sky-400 text-black border-sky-300' : 'border-[var(--v-border)] text-slate-400 hover:text-white'}`}
                          title="Solo"
                        >
                          S
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={m.volume}
                      onChange={(e) => setSketch((p) => ({ ...p, mix: { ...p.mix, [id]: { ...p.mix[id], volume: Number(e.target.value) } } }))}
                      className="w-full"
                    />
                  </div>
                );
              })}
            </div>
          )}

          {/* Clean Multi-Bar Bar Strip (Click any Bar 1..8 to focus it) */}
          <div data-tour="jam-timeline" className="virgo-panel border border-[var(--v-border)] rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">
                {tr ? 'Ölçü Çizelgesi (Düzenlemek istediğin ölçüye tıkla)' : 'Bar Timeline (Click any bar to edit its chord, drums & melody)'}
              </span>
              <span className="text-[11px] font-mono text-[var(--v-muted)]">
                {tr ? `Seçili: Ölçü ${selectedBar + 1} / ${sketch.bars}` : `Selected: Bar ${selectedBar + 1} / ${sketch.bars}`}
              </span>
            </div>

            <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${sketch.bars}, minmax(0, 1fr))` }}>
              {Array.from({ length: sketch.bars }).map((_, b) => {
                const isSel = selectedBar === b;
                const isPlay = playing && currentBar === b;
                const deg = sketch.barChords[b];
                const ch = deg !== null && deg !== undefined ? diatonicChords[deg % diatonicChords.length] : null;
                const melCount = sketch.melodyNotes.filter((n) => n.step >= b * 16 && n.step < (b + 1) * 16).length;
                const drumCount = [0, 1, 2, 3].reduce(
                  (acc, r) => acc + sketch.drumGrid[r].slice(b * 16, (b + 1) * 16).filter(Boolean).length,
                  0
                );
                return (
                  <button
                    key={b}
                    onClick={() => setSelectedBar(b)}
                    className={`p-2.5 rounded-lg border text-left transition-all relative overflow-hidden ${
                      isSel
                        ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)]'
                        : isPlay
                        ? 'bg-emerald-500/10 border-emerald-400/60'
                        : 'virgo-bg border-[var(--v-border)] hover:border-slate-500'
                    }`}
                  >
                    {isPlay && (
                      <div
                        className="absolute bottom-0 left-0 h-1 bg-[var(--v-primary-yellow)]"
                        style={{ width: `${(((globalStep % 16) + 1) / 16) * 100}%` }}
                      />
                    )}
                    <div className="flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
                      <span>{tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}</span>
                      {ch && showTheoryLabels && <span className="text-[var(--v-primary-green)]">{ch.roman}</span>}
                    </div>
                    <div className="text-sm font-bold text-white mt-0.5">{ch ? ch.name : '—'}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                      {drumCount}D · {melCount}M
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3 Clean Focused Workspace Tabs */}
          <div className="flex items-center gap-2 border-b border-[var(--v-border)] pb-2">
            {(
              [
                { id: 'chords' as ToolTab, label: tr ? 'Akorlar & Bas' : 'Chords & Bass', icon: <Music2 className="w-3.5 h-3.5" /> },
                { id: 'melody' as ToolTab, label: tr ? 'Klavye & Melodi (MIDI)' : 'Keyboard & Melody (MIDI)', icon: <Piano className="w-3.5 h-3.5" /> },
                { id: 'drums' as ToolTab, label: tr ? 'Davul Ritmi' : 'Drum Sequencer', icon: <Drum className="w-3.5 h-3.5" /> },
              ]
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 border transition-all ${
                  activeTab === tab.id
                    ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]'
                    : 'virgo-panel text-[var(--v-muted)] border-[var(--v-border)] hover:text-white'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {/* WORKSPACE 1: CHORDS & BASS (Full power, clean layout!) */}
          {activeTab === 'chords' && (
            <div data-tour="jam-pads" className="virgo-panel border border-[var(--v-border)] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white inline-flex items-center gap-1.5">
                    <span>{tr ? `Ölçü ${selectedBar + 1} Akoru` : `Bar ${selectedBar + 1} Chord`}</span>
                    <HelpTip topicId="lesson-2-chords-simple" />
                  </div>
                  <div className="text-xs text-[var(--v-muted)]">
                    {tr
                      ? 'Seçili tona uyan 7 akor. Dinlemek ve bu ölçüye atamak için tıkla.'
                      : 'All 7 chords naturally in your key. Click any chord to hear it and place it on this bar.'}
                  </div>
                </div>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showTheoryLabels}
                    onChange={(e) => setShowTheoryLabels(e.target.checked)}
                    className="accent-emerald-400"
                  />
                  <span>{tr ? 'Teori Etiketleri (Roma / Notalar)' : 'Show Theory Labels (Roman & Notes)'}</span>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                {diatonicChords.map((ch) => {
                  const active = sketch.barChords[selectedBar] === ch.degreeIndex;
                  return (
                    <button
                      key={ch.degreeIndex}
                      onClick={() => assignChordToBar(selectedBar, ch.degreeIndex)}
                      className={`p-3 rounded-xl border text-left transition-all flex flex-col justify-between gap-2 ${
                        active
                          ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)] shadow-lg'
                          : 'virgo-bg border-[var(--v-border)] hover:border-slate-400'
                      }`}
                    >
                      {showTheoryLabels && (
                        <div className="flex items-center justify-between text-[10px] font-mono">
                          <span className="text-[var(--v-primary-green)] font-bold">{ch.roman}</span>
                          <span className="text-[var(--v-muted)]">
                            {ch.pitches.slice(0, 3).map((p) => midiToNoteName(p).replace(/\d/, '')).join('-')}
                          </span>
                        </div>
                      )}
                      <div>
                        <div className="text-base font-bold text-white">{ch.name}</div>
                        <div className="text-[10.5px] text-[var(--v-muted)]">{tr ? ch.feelTr : ch.feelEn}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Clean Sound & Rhythm Bar */}
              <div className="pt-3 border-t border-[var(--v-border)]/70 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={sketch.chordSound}
                    onChange={(e) => setSketch((p) => ({ ...p, chordSound: e.target.value as ChordSoundId }))}
                    className="studio-input py-1"
                  >
                    {CHORD_SOUND_OPTIONS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                  <select
                    value={sketch.chordRhythm}
                    onChange={(e) => setSketch((p) => ({ ...p, chordRhythm: e.target.value as ChordRhythmMode }))}
                    className="studio-input py-1"
                  >
                    <option value="sustain">{tr ? 'Akor: Uzun (Hold)' : 'Chord: Hold'}</option>
                    <option value="pulse">{tr ? 'Akor: Dörtlük Vuruş' : 'Chord: Quarter Pulse'}</option>
                    <option value="syncopated">{tr ? 'Akor: Ritmik (Syncopated)' : 'Chord: Syncopated'}</option>
                    <option value="arp">{tr ? 'Akor: Arpej (Pluck)' : 'Chord: Arpeggio'}</option>
                  </select>
                  <select
                    value={sketch.bassSound}
                    onChange={(e) => setSketch((p) => ({ ...p, bassSound: e.target.value as BassSoundId }))}
                    className="studio-input py-1"
                  >
                    {BASS_SOUND_OPTIONS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                  </select>
                  <select
                    value={sketch.bassRhythm}
                    onChange={(e) => setSketch((p) => ({ ...p, bassRhythm: e.target.value as BassRhythmMode }))}
                    className="studio-input py-1"
                  >
                    <option value="root_whole">{tr ? 'Bas: Kök Nota' : 'Bass: Root Notes'}</option>
                    <option value="octave_groove">{tr ? 'Bas: Oktav Yürüyüş' : 'Bass: Octave Groove'}</option>
                    <option value="eighth_drive">{tr ? 'Bas: 8\'lik Sürüş' : 'Bass: 8th Drive'}</option>
                    <option value="off">{tr ? 'Bas: Kapalı' : 'Bass: Off'}</option>
                  </select>
                </div>
                <button
                  onClick={() => assignChordToBar(selectedBar, null)}
                  className="studio-btn py-1 hover:text-rose-400"
                >
                  {tr ? 'Bu Ölçüyü Sustur' : 'Rest Bar'}
                </button>
              </div>
            </div>
          )}

          {/* WORKSPACE 2: KEYBOARD & LIVE MIDI MELODY */}
          {activeTab === 'melody' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    data-tour="jam-rec"
                    onClick={() => void toggleRecord()}
                    className={`px-3.5 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 border transition-all ${
                      recording
                        ? 'bg-rose-600 text-white border-rose-400 animate-pulse'
                        : 'virgo-bg text-rose-300 border-rose-500/50 hover:bg-rose-500/15'
                    }`}
                  >
                    <Circle className={`w-3 h-3 ${recording ? 'fill-white' : 'fill-rose-400'}`} />
                    <span>{recording ? (tr ? 'Kaydı Durdur' : 'Stop Rec') : tr ? 'MIDI Kaydet' : 'Record MIDI'}</span>
                  </button>

                  <select
                    value={sketch.melodyInstrument}
                    onChange={(e) => setSketch((p) => ({ ...p, melodyInstrument: e.target.value as MelodyInstrumentId }))}
                    className="studio-input py-1 text-xs"
                  >
                    {MELODY_SOUND_OPTIONS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>

                  <div className="flex items-center gap-1 text-xs">
                    <span className="text-[var(--v-muted)] inline-flex items-center">Snap <HelpTip topicId="piano-roll-snap" /></span>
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
                    className="studio-btn py-1 text-xs disabled:opacity-35"
                  >
                    <Undo2 className="w-3.5 h-3.5" /> {tr ? 'Geri Al' : 'Undo'}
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
                    className="studio-btn py-1 text-xs hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {tr ? `Ölçü ${selectedBar + 1}` : `Clear Bar ${selectedBar + 1}`}
                  </button>
                </div>
              </div>

              <div className="relative h-56 select-none flex rounded-lg overflow-hidden border border-[var(--v-border)] bg-[#090c12]">
                {whitePitches.map((p) => {
                  const inScale = isPitchInScale(p, sketch.key, sketch.scale);
                  const root = isRootPitch(p, sketch.key);
                  const deg = getScaleDegree(p, sketch.key, sketch.scale);
                  const lit = activePitch === p;
                  const keyLbl = OFFSET_TO_KEY_LABEL[p - pianoOctave * 12];
                  const nextIsBlack = isBlackKey(p + 1) && p + 1 < pianoOctave * 12 + 24;
                  const bp = p + 1;
                  const bInScale = isPitchInScale(bp, sketch.key, sketch.scale);
                  const bDeg = getScaleDegree(bp, sketch.key, sketch.scale);
                  const bLit = activePitch === bp;
                  const bKeyLbl = OFFSET_TO_KEY_LABEL[bp - pianoOctave * 12];

                  return (
                    <div key={p} className="relative flex-1 h-full">
                      <button
                        onMouseDown={() => playNote(p, 112)}
                        className={`w-full h-full border-r border-slate-700/60 flex flex-col justify-end items-center pb-3 gap-1 transition-colors ${
                          lit
                            ? 'bg-[var(--v-primary-yellow)] text-black'
                            : root
                            ? 'bg-emerald-200 text-black hover:bg-emerald-100'
                            : inScale
                            ? 'bg-white text-slate-900 hover:bg-slate-50'
                            : 'bg-slate-400/50 text-slate-600'
                        }`}
                      >
                        {deg !== null && (
                          <span className={`text-[9px] font-mono font-bold px-1 rounded ${root ? 'bg-emerald-700 text-white' : 'bg-sky-600/20 text-sky-900'}`}>
                            {deg}
                          </span>
                        )}
                        <span className="text-[11px] font-mono font-bold">{midiToNoteName(p)}</span>
                        {keyLbl && <span className="text-[9px] font-mono opacity-60">{keyLbl}</span>}
                      </button>

                      {nextIsBlack && (
                        <button
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            playNote(bp, 112);
                          }}
                          className={`absolute top-0 -right-[32%] w-[64%] h-[58%] z-20 rounded-b border border-black flex flex-col justify-end items-center pb-2 gap-0.5 shadow-lg ${
                            bLit
                              ? 'bg-[var(--v-primary-green)] text-black'
                              : bInScale
                              ? 'bg-slate-900 text-sky-300 border-sky-400/60'
                              : 'bg-[#090b10] text-slate-600'
                          }`}
                        >
                          {bDeg !== null && <span className="text-[8.5px] font-mono font-bold">{bDeg}</span>}
                          {bKeyLbl && <span className="text-[8.5px] font-mono opacity-75">{bKeyLbl}</span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--v-muted)]">
                <span>
                  {tr
                    ? 'Klavye: Z–M (Alt Oktav) · Q–U (Üst Oktav) · USB MIDI klavye otomatik çalışır'
                    : 'Keyboard: Z–M (Low Oct) · Q–U (High Oct) · USB MIDI keyboards work automatically'}
                </span>
                <div className="flex items-center gap-1.5">
                  <span>{tr ? 'Oktav' : 'Octave'}:</span>
                  <button onClick={() => setPianoOctave((o) => Math.max(2, o - 1))} className="studio-btn py-0.5 px-2">-</button>
                  <span className="font-mono text-[var(--v-primary-yellow)] font-semibold">C{pianoOctave}–B{pianoOctave + 1}</span>
                  <button onClick={() => setPianoOctave((o) => Math.min(6, o + 1))} className="studio-btn py-0.5 px-2">+</button>
                </div>
              </div>
            </div>
          )}

          {/* WORKSPACE 3: MULTI-BAR DRUM SEQUENCER */}
          {activeTab === 'drums' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={sketch.drumKit}
                    onChange={(e) => setSketch((p) => ({ ...p, drumKit: e.target.value }))}
                    className="studio-input py-1 text-xs"
                  >
                    {DRUM_KIT_OPTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                  </select>
                  <button onClick={copyBarDrumsToAll} className="studio-btn py-1 text-xs">
                    <Copy className="w-3.5 h-3.5" /> {tr ? `Ölçü ${selectedBar + 1} → Tümü` : `Copy Bar ${selectedBar + 1} → All`}
                  </button>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap text-xs">
                  <span className="text-[var(--v-muted)]">{tr ? 'Kalıplar:' : 'Patterns:'}</span>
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
                      onClick={() => setSketch((p) => ({ ...p, drumGrid: createDrumGrid(p.bars, tpl) }))}
                      className="studio-btn py-0.5 text-[11px]"
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="w-24 shrink-0" />
                <div className="flex-1 grid gap-1.5" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                  {Array.from({ length: 16 }).map((_, i) => (
                    <div key={i} className={`text-center text-[10px] font-mono ${i % 4 === 0 ? 'text-[var(--v-primary-yellow)] font-bold' : 'text-slate-600'}`}>
                      {i + 1}
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                {(
                  [
                    { label: 'Kick', color: '#4ade80' },
                    { label: 'Snare', color: '#facc15' },
                    { label: 'Hi-Hat', color: '#38bdf8' },
                    { label: 'Clap', color: '#f472b6' },
                  ]
                ).map((row, laneIdx) => (
                  <div key={row.label} className="flex items-center gap-3">
                    <span className="w-24 text-xs font-medium text-slate-200 text-right shrink-0">{row.label}</span>
                    <div className="flex-1 grid gap-1.5" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                      {Array.from({ length: 16 }).map((_, s) => {
                        const absStep = selectedBar * 16 + s;
                        const on = Boolean(sketch.drumGrid[laneIdx]?.[absStep]);
                        const isNow = playing && globalStep === absStep;
                        return (
                          <button
                            key={s}
                            onClick={() => toggleDrumStep(laneIdx, s)}
                            className="h-9 rounded-md border transition-all"
                            style={{
                              backgroundColor: on ? row.color : s % 4 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(10,12,20,0.9)',
                              borderColor: isNow ? '#ffffff' : on ? '#ffffff88' : s % 4 === 0 ? '#475569' : '#1e293b',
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
