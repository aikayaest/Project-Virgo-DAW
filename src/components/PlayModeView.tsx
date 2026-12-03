import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Circle,
  Drum,
  Minus,
  Music2,
  Pause,
  Piano,
  Play,
  Plus,
  Send,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  BASS_SOUND_OPTIONS,
  BassRhythmMode,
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
  midiToNoteName,
  NOTE_NAMES,
} from '../audio/musicTheory';
import { useDawStore } from '../store/useDawStore';
import { Track } from '../types/daw';
import { useI18n } from '../data/i18n';

type StepTab = 'drums' | 'chords' | 'melody';

const PIANO_KEY_OFFSETS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
};

const OFFSET_TO_KEY_LABEL: Record<number, string> = Object.fromEntries(
  Object.entries(PIANO_KEY_OFFSETS).map(([k, off]) => [off, k.toUpperCase()])
);

export const PlayModeView: React.FC = () => {
  const { project, commitProject, setUiMode, notify, pause: pauseMainTransport, setShowGuideModal } = useDawStore();
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [sketch, setSketch] = useState<SketchState>(() => createDefaultSketchState());
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [globalStep, setGlobalStep] = useState(-1);
  const [activeTab, setActiveTab] = useState<StepTab>('drums');
  const [selectedBar, setSelectedBar] = useState<number>(0);
  const [pianoOctave, setPianoOctave] = useState<number>(4);
  const [activePitch, setActivePitch] = useState<number | null>(null);

  const globalStepRef = useRef<number>(0);

  // Allow Guidebook "Try It Now" buttons to jump straight to Drums / Chords / Melody
  useEffect(() => {
    const onJumpTab = (e: Event) => {
      const detail = (e as CustomEvent<StepTab>).detail;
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

  const stepBars = (dir: -1 | 1) => {
    const order: Array<1 | 2 | 4 | 8> = [1, 2, 4, 8];
    const idx = order.indexOf(sketch.bars);
    const next = order[Math.max(0, Math.min(order.length - 1, idx + dir))];
    if (next !== sketch.bars) {
      setSketch((prev) => resizeSketchBars(prev, next));
      setSelectedBar((b) => Math.min(b, next - 1));
    }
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
      const snapped = (Math.round(rawStep / 2) * 2) % totalSteps; // clean 1/8 note feel
      setSketch((prev) => {
        if (prev.melodyNotes.some((n) => n.step === snapped && n.pitch === pitch)) return prev;
        return {
          ...prev,
          melodyNotes: [
            ...prev.melodyNotes,
            { id: `mn_${Math.random().toString(16).slice(2, 8)}`, step: snapped, durationSteps: 2, pitch, velocity },
          ],
          mix: { ...prev.mix, melody: { ...prev.mix.melody, active: true } },
        };
      });
    }
  };

  // Keyboard & USB MIDI input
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
  }, [playing, recording, pianoOctave, totalSteps, selectedBar, sketch]);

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

  const toggleTrackActive = (id: SketchTrackId) => {
    setSketch((prev) => ({
      ...prev,
      mix: { ...prev.mix, [id]: { ...prev.mix[id], active: !prev.mix[id].active } },
    }));
  };

  const sendToProStudio = async () => {
    if (!project) return;
    const next = structuredClone(project);
    const totalBeats = sketch.bars * 4;
    next.name = `${sketch.key} ${sketch.scale === 'major' ? 'Major' : 'Minor'} Song`;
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
        clips: [{ ...mkClipBase('Drums'), notes: drumMidiNotes }],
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
        [0, 2].forEach((off) => {
          bassNotes.push({ id: `bn_${Math.random().toString(16).slice(2, 8)}`, pitch: bp, start_beat: bar * 4 + off, duration_beat: 1.9, velocity: 104 });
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
        clips: [{ ...mkClipBase('Chords'), notes: chordNotes }],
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
        clips: [{ ...mkClipBase('Bass'), notes: bassNotes }],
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
    await commitProject(next, 'Sent Play Mode song to Pro Studio', true);
    notify(tr ? 'Şarkın Pro Stüdyoya aktarıldı!' : 'Sent your song to Pro Studio!', 'ui');
    setUiMode('pro');
  };

  const pianoPitches = useMemo(() => Array.from({ length: 24 }, (_, i) => pianoOctave * 12 + i), [pianoOctave]);
  const whitePitches = pianoPitches.filter((p) => !isBlackKey(p));

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden">
      {/* Ultra-Clean Top Bar: Play, Speed, Mood (Happy/Sad), Length, Guide, Export */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 flex-wrap" data-tour="jam-play">
          <button
            onClick={() => void togglePlay()}
            className={`px-4 py-2 rounded-lg font-semibold text-xs flex items-center gap-2 transition-all ${
              playing
                ? 'bg-[var(--v-primary-yellow)] text-black'
                : 'bg-[var(--v-primary-green)] text-black hover:brightness-110'
            }`}
          >
            {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{playing ? (tr ? 'Durdur' : 'Stop') : tr ? 'Oynat' : 'Play'}</span>
          </button>

          {/* Plain-language Speed slider/number */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-black/25 border border-[var(--v-border)] text-xs">
            <span className="text-[var(--v-muted)]">{tr ? 'Hız' : 'Speed'}</span>
            <input
              type="number"
              min={60}
              max={180}
              value={sketch.bpm}
              onChange={(e) => setSketch((p) => ({ ...p, bpm: Math.max(60, Math.min(180, Number(e.target.value) || 112)) }))}
              className="w-12 bg-transparent font-mono font-bold text-[var(--v-primary-yellow)] text-center focus:outline-none"
            />
          </div>

          {/* Simple Mood (Sad/Emotional vs Happy/Bright) + Key */}
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-black/25 border border-[var(--v-border)] text-xs" data-tour="jam-controls">
            <span className="text-[var(--v-muted)]">{tr ? 'Duygu' : 'Mood'}:</span>
            <button
              onClick={() => setSketch((p) => ({ ...p, scale: 'minor' }))}
              className={`px-2 py-0.5 rounded text-xs font-medium ${sketch.scale === 'minor' ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]' : 'text-slate-400 hover:text-white'}`}
            >
              {tr ? 'Duygusal (Minör)' : 'Emotional (Minor)'}
            </button>
            <button
              onClick={() => setSketch((p) => ({ ...p, scale: 'major' }))}
              className={`px-2 py-0.5 rounded text-xs font-medium ${sketch.scale === 'major' ? 'bg-[var(--v-elevated)] text-[var(--v-primary-green)]' : 'text-slate-400 hover:text-white'}`}
            >
              {tr ? 'Neşeli (Majör)' : 'Happy (Major)'}
            </button>
            <select
              value={sketch.key}
              onChange={(e) => setSketch((p) => ({ ...p, key: e.target.value }))}
              className="bg-transparent text-white font-mono font-bold ml-1 focus:outline-none cursor-pointer"
              title={tr ? 'Şarkı Tonu' : 'Song Key'}
            >
              {NOTE_NAMES.map((k) => <option key={k} value={k} style={{ background: '#111622' }}>{k}</option>)}
            </select>
          </div>

          {/* Simple Length Control (+ / - Bars) */}
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-black/25 border border-[var(--v-border)] text-xs">
            <span className="text-[var(--v-muted)]">{tr ? 'Uzunluk' : 'Length'}:</span>
            <button onClick={() => stepBars(-1)} disabled={sketch.bars <= 1} className="p-0.5 rounded hover:bg-white/10 disabled:opacity-30">
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono font-semibold text-white min-w-[52px] text-center">
              {sketch.bars} {tr ? 'Bölüm' : sketch.bars === 1 ? 'Bar' : 'Bars'}
            </span>
            <button onClick={() => stepBars(1)} disabled={sketch.bars >= 8} className="p-0.5 rounded hover:bg-white/10 disabled:opacity-30">
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowGuideModal(true)}
            className="studio-btn py-1.5 px-3"
          >
            <BookOpen className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            <span>{tr ? 'Sıfırdan Öğren' : 'Learn From Zero'}</span>
          </button>
          <button
            data-tour="jam-save"
            onClick={() => void sendToProStudio()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--v-elevated)] border border-[var(--v-primary-green)]/70 text-[var(--v-primary-yellow)] hover:brightness-110 flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{tr ? 'Pro Stüdyoda Aç' : 'Open in Pro Studio'}</span>
          </button>
        </div>
      </div>

      {/* Main Clean Centered Workspace */}
      <div className="flex-1 overflow-y-auto p-5">
        <div className="max-w-5xl mx-auto w-full space-y-5">
          {/* 1. Simple Song Bar Strip + On/Off Sound Switches */}
          <div data-tour="jam-timeline" className="virgo-panel border border-[var(--v-border)] rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-white">
                {tr ? 'Şarkı Bölümleri (Düzenlemek istediğin bölüme tıkla)' : 'Your Song Parts (Click any part to edit it)'}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {(
                  [
                    ['drums', tr ? 'Davul' : 'Drums', '#4ade80'],
                    ['chords', tr ? 'Akor' : 'Chords', '#c084fc'],
                    ['bass', tr ? 'Bas' : 'Bass', '#facc15'],
                    ['melody', tr ? 'Melodi' : 'Melody', '#38bdf8'],
                  ] as Array<[SketchTrackId, string, string]>
                ).map(([id, lbl, col]) => {
                  const on = sketch.mix[id].active;
                  return (
                    <button
                      key={id}
                      onClick={() => toggleTrackActive(id)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1.5 border transition-all ${
                        on ? 'bg-white/5 text-white' : 'bg-black/20 text-slate-500 border-transparent'
                      }`}
                      style={{ borderColor: on ? `${col}70` : undefined }}
                    >
                      {on ? <Volume2 className="w-3 h-3" style={{ color: col }} /> : <VolumeX className="w-3 h-3" />}
                      <span>{lbl}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${sketch.bars}, minmax(0, 1fr))` }}>
              {Array.from({ length: sketch.bars }).map((_, b) => {
                const isSel = selectedBar === b;
                const isPlay = playing && currentBar === b;
                const deg = sketch.barChords[b];
                const ch = deg !== null && deg !== undefined ? diatonicChords[deg % diatonicChords.length] : null;
                const melCount = sketch.melodyNotes.filter((n) => n.step >= b * 16 && n.step < (b + 1) * 16).length;
                return (
                  <button
                    key={b}
                    onClick={() => setSelectedBar(b)}
                    className={`p-3 rounded-lg border text-left transition-all relative overflow-hidden ${
                      isSel
                        ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)]'
                        : isPlay
                        ? 'bg-emerald-500/10 border-emerald-400/60'
                        : 'virgo-bg border-[var(--v-border)] hover:border-slate-500'
                    }`}
                  >
                    {isPlay && (
                      <div
                        className="absolute bottom-0 left-0 h-1 bg-[var(--v-primary-yellow)] transition-all"
                        style={{ width: `${(((globalStep % 16) + 1) / 16) * 100}%` }}
                      />
                    )}
                    <div className="text-[10px] font-mono text-[var(--v-muted)]">
                      {tr ? `Bölüm ${b + 1}` : `Part ${b + 1}`}
                    </div>
                    <div className="text-sm font-bold text-white mt-0.5">{ch ? ch.name : '—'}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {melCount > 0 ? `${melCount} ${tr ? 'nota' : 'notes'}` : tr ? 'Melodi yok' : 'No melody yet'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Clean 3-Step Switcher: 1. Beat (Drums) · 2. Chords (Mood) · 3. Melody (Piano) */}
          <div className="grid grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: 'drums' as StepTab,
                  step: '1',
                  title: tr ? 'Ritim (Davul)' : '1. Beat (Drums)',
                  sub: tr ? 'Kutulara tıklayarak ritim kur' : 'Click boxes to build a beat',
                  icon: <Drum className="w-4 h-4" />,
                },
                {
                  id: 'chords' as StepTab,
                  step: '2',
                  title: tr ? 'Akorlar (Duygu)' : '2. Chords (Mood)',
                  sub: tr ? 'Her bölümün akorunu seç' : 'Pick a chord for each part',
                  icon: <Music2 className="w-4 h-4" />,
                },
                {
                  id: 'melody' as StepTab,
                  step: '3',
                  title: tr ? 'Melodi (Piyano)' : '3. Melody (Piano)',
                  sub: tr ? 'Vurgulu tuşlarla çal ve kaydet' : 'Play highlighted keys & record',
                  icon: <Piano className="w-4 h-4" />,
                },
              ]
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-center gap-3 ${
                    active
                      ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] text-white shadow-lg'
                      : 'virgo-panel border-[var(--v-border)] text-slate-400 hover:text-white'
                  }`}
                >
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${active ? 'bg-[var(--v-primary-green)] text-black' : 'bg-white/5 text-slate-300'}`}>
                    {tab.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{tab.title}</div>
                    <div className="text-[11px] text-[var(--v-muted)] truncate">{tab.sub}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* STEP 1: DRUMS */}
          {activeTab === 'drums' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {tr ? `Bölüm ${selectedBar + 1} — Davul Ritmi` : `Part ${selectedBar + 1} — Drum Beat`}
                  </div>
                  <div className="text-xs text-[var(--v-muted)]">
                    {tr
                      ? '1-2-3-4 sayarken kutulara tıkla: 1 ve 9\'a Kick, 5 ve 13\'e Snare koyarak başlayabilirsin.'
                      : 'Click boxes to turn hits on or off. Classic starter: Kick on 1 & 9, Snare on 5 & 13, Hi-Hat on every odd box.'}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={sketch.drumKit}
                    onChange={(e) => setSketch((p) => ({ ...p, drumKit: e.target.value }))}
                    className="studio-input py-1 text-xs"
                  >
                    {DRUM_KIT_OPTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                  </select>
                  <button
                    onClick={() => setSketch((p) => ({ ...p, drumGrid: createDrumGrid(p.bars, 'pop') }))}
                    className="studio-btn text-xs py-1"
                  >
                    Pop
                  </button>
                  <button
                    onClick={() => setSketch((p) => ({ ...p, drumGrid: createDrumGrid(p.bars, 'hiphop') }))}
                    className="studio-btn text-xs py-1"
                  >
                    Hip-Hop
                  </button>
                  <button
                    onClick={() => setSketch((p) => ({ ...p, drumGrid: createDrumGrid(p.bars, 'empty') }))}
                    className="studio-btn text-xs py-1 hover:text-rose-400"
                  >
                    {tr ? 'Temizle' : 'Clear'}
                  </button>
                </div>
              </div>

              {/* Step numbers 1..16 */}
              <div className="flex items-center gap-3">
                <span className="w-28 shrink-0" />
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
                    { label: tr ? 'Kick (Bas)' : 'Kick (Low)', color: '#4ade80' },
                    { label: tr ? 'Snare (Trampet)' : 'Snare (Snap)', color: '#facc15' },
                    { label: tr ? 'Hi-Hat (Zil)' : 'Hi-Hat (Tick)', color: '#38bdf8' },
                    { label: tr ? 'Clap (Alkış)' : 'Clap', color: '#f472b6' },
                  ]
                ).map((row, laneIdx) => (
                  <div key={row.label} className="flex items-center gap-3">
                    <span className="w-28 text-xs font-medium text-slate-200 text-right shrink-0">{row.label}</span>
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

          {/* STEP 2: CHORDS */}
          {activeTab === 'chords' && (
            <div data-tour="jam-pads" className="virgo-panel border border-[var(--v-border)] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {tr ? `Bölüm ${selectedBar + 1} — Akor Seç` : `Part ${selectedBar + 1} — Pick a Chord`}
                  </div>
                  <div className="text-xs text-[var(--v-muted)]">
                    {tr
                      ? 'Aşağıdaki 7 akorun hepsi birbiriyle uyumludur. Dinlemek ve bu bölüme koymak için tıkla.'
                      : 'All 7 chords below sound great together. Click any card to hear it and use it for this part.'}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={sketch.chordSound}
                    onChange={(e) => setSketch((p) => ({ ...p, chordSound: e.target.value as ChordSoundId }))}
                    className="studio-input py-1 text-xs"
                  >
                    {CHORD_SOUND_OPTIONS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                  <div className="flex items-center gap-1 bg-black/25 p-0.5 rounded border border-[var(--v-border)] text-xs">
                    {(
                      [
                        ['sustain', tr ? 'Uzun' : 'Hold'],
                        ['pulse', tr ? 'Ritmik' : 'Bounce'],
                        ['arp', tr ? 'Arpej' : 'Pluck'],
                      ] as Array<[ChordRhythmMode, string]>
                    ).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        onClick={() => setSketch((p) => ({ ...p, chordRhythm: mode }))}
                        className={`px-2.5 py-1 rounded ${sketch.chordRhythm === mode ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold' : 'text-slate-400 hover:text-white'}`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <select
                    value={sketch.bassRhythm}
                    onChange={(e) => setSketch((p) => ({ ...p, bassRhythm: e.target.value as BassRhythmMode }))}
                    className="studio-input py-1 text-xs"
                  >
                    <option value="root_whole">{tr ? 'Bas: Sade' : 'Bass: Simple'}</option>
                    <option value="octave_groove">{tr ? 'Bas: Hareketli' : 'Bass: Groovy'}</option>
                    <option value="off">{tr ? 'Bas: Kapalı' : 'Bass: Off'}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                {diatonicChords.map((ch) => {
                  const active = sketch.barChords[selectedBar] === ch.degreeIndex;
                  return (
                    <button
                      key={ch.degreeIndex}
                      onClick={() => assignChordToBar(selectedBar, ch.degreeIndex)}
                      className={`p-3.5 rounded-xl border text-left transition-all space-y-1.5 ${
                        active
                          ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)] shadow-lg'
                          : 'virgo-bg border-[var(--v-border)] hover:border-slate-400'
                      }`}
                    >
                      <div className="text-lg font-bold text-white">{ch.name}</div>
                      <div className="text-[11px] text-[var(--v-muted)]">{tr ? ch.feelTr : ch.feelEn}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 3: MELODY (PIANO) */}
          {activeTab === 'melody' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {tr ? 'Melodi Çal ve Kaydet' : 'Play & Record a Melody'}
                  </div>
                  <div className="text-xs text-[var(--v-muted)]">
                    {tr
                      ? 'Yeşil ve beyaz vurgulu tuşlar şarkına tam uyar. "Kaydet" açıp fare, bilgisayar klavyesi (Z–M, Q–U) veya USB piyano ile çal!'
                      : 'Highlighted keys always match your song. Click Record, then play with your mouse, keyboard (Z–M, Q–U), or a USB keyboard!'}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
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
                    <span>{recording ? (tr ? 'Kaydı Durdur' : 'Stop Recording') : tr ? 'Melodi Kaydet' : 'Record Melody'}</span>
                  </button>
                  <select
                    value={sketch.melodyInstrument}
                    onChange={(e) => setSketch((p) => ({ ...p, melodyInstrument: e.target.value as MelodyInstrumentId }))}
                    className="studio-input py-1 text-xs"
                  >
                    {MELODY_SOUND_OPTIONS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                  <button
                    onClick={() => setSketch((p) => ({ ...p, melodyNotes: p.melodyNotes.slice(0, -1) }))}
                    disabled={sketch.melodyNotes.length === 0}
                    className="studio-btn py-1 text-xs disabled:opacity-35"
                  >
                    <Undo2 className="w-3.5 h-3.5" /> {tr ? 'Geri Al' : 'Undo'}
                  </button>
                  <button
                    onClick={() => setSketch((p) => ({ ...p, melodyNotes: [] }))}
                    disabled={sketch.melodyNotes.length === 0}
                    className="studio-btn py-1 text-xs hover:text-rose-400 disabled:opacity-35"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {tr ? 'Temizle' : 'Clear'}
                  </button>
                </div>
              </div>

              <div className="relative h-56 select-none flex rounded-lg overflow-hidden border border-[var(--v-border)] bg-[#090c12]">
                {whitePitches.map((p) => {
                  const inScale = isPitchInScale(p, sketch.key, sketch.scale);
                  const root = isRootPitch(p, sketch.key);
                  const lit = activePitch === p;
                  const keyLbl = OFFSET_TO_KEY_LABEL[p - pianoOctave * 12];
                  const nextIsBlack = isBlackKey(p + 1) && p + 1 < pianoOctave * 12 + 24;
                  const bp = p + 1;
                  const bInScale = isPitchInScale(bp, sketch.key, sketch.scale);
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
                        {inScale && <span className={`w-2 h-2 rounded-full ${root ? 'bg-emerald-600' : 'bg-sky-500'}`} />}
                        <span className="text-[11px] font-mono font-bold">{midiToNoteName(p)}</span>
                        {keyLbl && <span className="text-[9px] font-mono opacity-60">{keyLbl}</span>}
                      </button>

                      {nextIsBlack && (
                        <button
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            playNote(bp, 112);
                          }}
                          className={`absolute top-0 -right-[32%] w-[64%] h-[58%] z-20 rounded-b border border-black flex flex-col justify-end items-center pb-2 gap-1 shadow-lg ${
                            bLit
                              ? 'bg-[var(--v-primary-green)] text-black'
                              : bInScale
                              ? 'bg-slate-900 text-sky-300 border-sky-400/60'
                              : 'bg-[#090b10] text-slate-600'
                          }`}
                        >
                          {bInScale && <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />}
                          {bKeyLbl && <span className="text-[8.5px] font-mono">{bKeyLbl}</span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-xs text-[var(--v-muted)]">
                <span>{tr ? 'Yeşil nokta = Ana nota · Mavi nokta = Uyumlu nota' : 'Green dot = Home note · Blue dot = In-key note'}</span>
                <div className="flex items-center gap-2">
                  <span>{tr ? 'Oktav' : 'Pitch Range'}:</span>
                  <button onClick={() => setPianoOctave((o) => Math.max(2, o - 1))} className="studio-btn py-0.5 px-2">{tr ? 'Kalın' : 'Lower'}</button>
                  <button onClick={() => setPianoOctave((o) => Math.min(6, o + 1))} className="studio-btn py-0.5 px-2">{tr ? 'İnce' : 'Higher'}</button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
