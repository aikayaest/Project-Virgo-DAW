import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Compass,
  Dices,
  Drum,
  Flame,
  Gamepad2,
  GraduationCap,
  Grid,
  Pause,
  Piano,
  Play,
  RotateCcw,
  Save,
  Sliders,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  BASS_SOUND_OPTIONS,
  BassSoundId,
  CHORD_PROGRESSIONS,
  CHORD_SOUND_OPTIONS,
  ChordSoundId,
  createDefaultJamState,
  DRUM_KIT_OPTIONS,
  getScaleNotesForBlocks,
  jamEngine,
  JamLayerId,
  JamState,
  MELODY_SOUND_OPTIONS,
  MelodyInstrumentId,
} from '../audio/JamEngine';
import {
  isBlackKey,
  isPitchInScale,
  isRootPitch,
  keyToPitchClass,
  midiToNoteName,
  NOTE_NAMES,
  SCALE_LABELS,
} from '../audio/musicTheory';
import { useDawStore } from '../store/useDawStore';
import { Track } from '../types/daw';
import { useI18n } from '../data/i18n';

type PlaySubMode = 'pads' | 'piano' | 'melody' | 'mixer';

const LAYER_META: Array<{
  id: JamLayerId;
  nameEn: string;
  nameTr: string;
  roleEn: string;
  roleTr: string;
  color: string;
}> = [
  { id: 'drums', nameEn: 'Drums', nameTr: 'Davul', roleEn: 'Kick · Snare · Hats', roleTr: 'Kick · Trampet · Zil', color: '#4ade80' },
  { id: 'bass', nameEn: 'Bass', nameTr: 'Bas', roleEn: 'Deep Groove Line', roleTr: 'Derin Bas Hattı', color: '#facc15' },
  { id: 'chords', nameEn: 'Chords', nameTr: 'Akorlar', roleEn: 'Harmony & Pads', roleTr: 'Armoni & Akorlar', color: '#c084fc' },
  { id: 'arp', nameEn: 'Arp', nameTr: 'Arpej', roleEn: 'Sparkle Rhythm', roleTr: 'Ritmik Arpej', color: '#f472b6' },
  { id: 'melody', nameEn: 'Melody', nameTr: 'Melodi', roleEn: 'Your Painted Lead', roleTr: 'Çizdiğin Melodi', color: '#38bdf8' },
];

const PAD_KEY_MAP = ['1', '2', '3', '4', 'q', 'w', 'e', 'r', 'a', 's', 'd', 'f', 'z', 'x', 'c', 'v'];

// Computer keyboard -> semitone offset from base octave (2 full octaves)
const PIANO_KEY_OFFSETS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
};

const OFFSET_TO_KEY_LABEL: Record<number, string> = Object.fromEntries(
  Object.entries(PIANO_KEY_OFFSETS).map(([k, off]) => [off, k.toUpperCase()])
);

const ROW_COLORS = [
  '#f472b6', '#e879f9', '#c084fc', '#818cf8',
  '#38bdf8', '#2dd4bf', '#4ade80', '#facc15',
];

export const PlayModeView: React.FC = () => {
  const { project, commitProject, setUiMode, notify, pause: pauseMainTransport, startTour } = useDawStore();
  const { lang, t } = useI18n();

  const [jam, setJam] = useState<JamState>(() => createDefaultJamState());
  const [jamPlaying, setJamPlaying] = useState(false);
  const [liveRec, setLiveRec] = useState(false);
  const [activeStep, setActiveStep] = useState(-1);
  const [activeBar, setActiveBar] = useState(0);
  const [activePad, setActivePad] = useState<number | null>(null);
  const [activePianoPitch, setActivePianoPitch] = useState<number | null>(null);
  const [subMode, setSubMode] = useState<PlaySubMode>('pads');
  const [pianoOctave, setPianoOctave] = useState<number>(4); // C4..B5
  const [highlightScale, setHighlightScale] = useState<boolean>(true);
  const activeStepRef = useRef<number>(0);

  // Interactive "Build Your First Track" guided tutorial state
  const [tutorialActive, setTutorialActive] = useState(false);
  const [tutDrumsRecorded, setTutDrumsRecorded] = useState(0);
  const [tutNotesRecorded, setTutNotesRecorded] = useState(0);
  const [tutLayerTouched, setTutLayerTouched] = useState(false);

  useEffect(() => {
    const startTutorialHandler = () => {
      setTutorialActive(true);
      setTutDrumsRecorded(0);
      setTutNotesRecorded(0);
      setTutLayerTouched(false);
      setSubMode('pads');
    };
    window.addEventListener('virgo-start-first-track-tutorial', startTutorialHandler);
    return () => window.removeEventListener('virgo-start-first-track-tutorial', startTutorialHandler);
  }, []);

  useEffect(() => {
    pauseMainTransport();
    jamEngine.onStep = (s, b) => {
      activeStepRef.current = s >= 0 ? s : 0;
      setActiveStep(s);
      setActiveBar(b);
    };
    return () => {
      jamEngine.stop();
      jamEngine.onStep = undefined;
    };
  }, [pauseMainTransport]);

  useEffect(() => {
    jamEngine.updateState(jam);
  }, [jam]);

  const toggleJamPlay = async () => {
    if (jamPlaying) {
      jamEngine.stop();
      setJamPlaying(false);
      setLiveRec(false);
    } else {
      await jamEngine.start(jam);
      setJamPlaying(true);
    }
  };

  const toggleLiveRec = async () => {
    if (liveRec) {
      setLiveRec(false);
      return;
    }
    if (!jamPlaying) {
      await jamEngine.start(jam);
      setJamPlaying(true);
    }
    setLiveRec(true);
    notify(
      lang === 'tr'
        ? 'Canlı Kayıt AÇIK! Padlere veya Piyano tuşlarına basarak döngüne canlı ekle!'
        : 'Live Loop Record ON! Tap any Pad or Piano key to record straight into your loop!',
      'ui'
    );
  };

  const recordLiveHit = (pitch: number, velocity = 112, kind: 'melody' | 'chord' = 'melody', pitches?: number[]) => {
    const step16 = activeStepRef.current >= 0 ? activeStepRef.current % 16 : 0;
    setJam((prev) => {
      // Avoid exact duplicate pitch on same step
      const exists = prev.liveMidiHits.some((h) => h.step16 === step16 && h.pitch === pitch && h.kind === kind);
      if (exists) return prev;
      return {
        ...prev,
        liveMidiHits: [
          ...prev.liveMidiHits,
          { id: `lm_${Math.random().toString(16).slice(2, 8)}`, step16, pitch, velocity, kind, pitches },
        ],
        layers: { ...prev.layers, melody: { ...prev.layers.melody, active: true } },
      };
    });
    setTutNotesRecorded((c) => c + 1);
  };

  const triggerPad = (idx: number) => {
    setActivePad(idx);
    void jamEngine.triggerPad(idx);
    window.setTimeout(() => setActivePad((p) => (p === idx ? null : p)), 150);

    if (liveRec) {
      const step16 = activeStepRef.current >= 0 ? activeStepRef.current % 16 : 0;
      if (idx >= 12) {
        // Drum pads (Kick, Snare, Hi-Hat, Clap -> rows 0, 1, 2, 1)
        const drumRow = idx === 12 ? 0 : idx === 13 || idx === 15 ? 1 : 2;
        setJam((prev) => ({
          ...prev,
          useMiniBeat: true,
          miniBeatGrid: prev.miniBeatGrid.map((r, ri) =>
            ri === drumRow ? r.map((v, ci) => (ci === step16 ? true : v)) : r
          ),
          layers: { ...prev.layers, drums: { ...prev.layers.drums, active: true } },
        }));
        setTutDrumsRecorded((c) => c + 1);
      } else if (idx >= 0 && idx <= 3) {
        const pr = CHORD_PROGRESSIONS.find((p) => p.id === jam.progressionId) || CHORD_PROGRESSIONS[0];
        const rb = 48 + keyToPitchClass(jam.key);
        const cr = rb + pr.roots[idx];
        const q = pr.qualities[idx];
        const chordNotes = q === 'min' ? [cr, cr + 3, cr + 7, cr + 12] : [cr, cr + 4, cr + 7, cr + 12];
        recordLiveHit(cr, 108, 'chord', chordNotes);
      } else if (idx >= 4 && idx <= 7) {
        const sp = getScaleNotesForBlocks(jam.key, jam.scale);
        const pick = [7, 5, 3, 0][idx - 4];
        recordLiveHit(sp[pick], 112, 'melody');
      }
    }
  };

  const triggerPianoNote = (pitch: number, velocity = 112) => {
    setActivePianoPitch(pitch);
    void jamEngine.playMelodyVoice(pitch, undefined, 0.55, 0.34 * (velocity / 127));
    window.setTimeout(() => setActivePianoPitch((p) => (p === pitch ? null : p)), 180);
    if (liveRec) {
      recordLiveHit(pitch, velocity, 'melody');
    }
  };

  // USB MIDI Hardware Keyboard directly inside Play Mode!
  useEffect(() => {
    let midiAccess: any = null;
    const onMidi = (ev: any) => {
      const [status, note, velocity] = ev.data || [];
      if ((status & 0xf0) === 0x90 && velocity > 0) {
        triggerPianoNote(note, velocity);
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
    return () => {
      if (midiAccess) {
        for (const input of midiAccess.inputs.values()) input.onmidimessage = null;
      }
    };
  }, [liveRec, jam]);

  // Keyboard bindings tailored to the active Play Mode!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === 'Space') {
        e.preventDefault();
        void toggleJamPlay();
        return;
      }

      const k = e.key.toLowerCase();
      if (subMode === 'piano') {
        if (k === '-' || k === '_') {
          setPianoOctave((o) => Math.max(2, o - 1));
          return;
        }
        if (k === '=' || k === '+') {
          setPianoOctave((o) => Math.min(6, o + 1));
          return;
        }
        const offset = PIANO_KEY_OFFSETS[k];
        if (offset !== undefined) {
          e.preventDefault();
          triggerPianoNote(pianoOctave * 12 + offset);
        }
        return;
      }

      // Pads / Melody / Mixer: 1-4, Q-R, A-F, Z-V trigger the 16 Jam Pads!
      const idx = PAD_KEY_MAP.indexOf(k);
      if (idx >= 0) {
        e.preventDefault();
        triggerPad(idx);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [jamPlaying, jam, subMode, pianoOctave]);

  const toggleLayer = (id: JamLayerId) => {
    setTutLayerTouched(true);
    setJam((prev) => ({
      ...prev,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], active: !prev.layers[id].active } },
    }));
  };

  const toggleLayerSolo = (id: JamLayerId) => {
    setTutLayerTouched(true);
    setJam((prev) => ({
      ...prev,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], solo: !prev.layers[id].solo } },
    }));
  };

  const setLayerPattern = (id: JamLayerId, pattern: 0 | 1 | 2) => {
    setTutLayerTouched(true);
    setJam((prev) => ({
      ...prev,
      useMiniBeat: id === 'drums' ? false : prev.useMiniBeat,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], pattern, active: true } },
    }));
  };

  const setLayerVolume = (id: JamLayerId, volume: number) => {
    setJam((prev) => ({
      ...prev,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], volume } },
    }));
  };

  const toggleMelodyBlock = (row: number, col: number) => {
    const scalePitches = getScaleNotesForBlocks(jam.key, jam.scale);
    const willBeOn = !jam.melodyGrid[row][col];
    if (willBeOn) {
      void jamEngine.playMelodyVoice(scalePitches[row], undefined, 0.32, 0.32);
    }
    setJam((prev) => ({
      ...prev,
      melodyGrid: prev.melodyGrid.map((r, ri) => (ri === row ? r.map((v, ci) => (ci === col ? willBeOn : v)) : r)),
      layers: { ...prev.layers, melody: { ...prev.layers.melody, active: true } },
    }));
  };

  const toggleMiniBeat = (row: number, col: number) => {
    const keys = ['kick', 'snare', 'chh'];
    const willBeOn = !jam.miniBeatGrid[row][col];
    if (willBeOn) void jamEngine.fireDrum(jam.drumKit, keys[row], 112);
    setJam((prev) => ({
      ...prev,
      miniBeatGrid: prev.miniBeatGrid.map((r, ri) => (ri === row ? r.map((v, ci) => (ci === col ? willBeOn : v)) : r)),
      useMiniBeat: true,
      layers: { ...prev.layers, drums: { ...prev.layers.drums, active: true } },
    }));
  };

  const surpriseMe = () => {
    const nextGrid = Array.from({ length: 8 }, () => Array(16).fill(false));
    let curRow = 3 + Math.floor(Math.random() * 3);
    for (const col of [0, 2, 3, 4, 6, 8, 10, 11, 12, 14]) {
      if (Math.random() > 0.25) {
        nextGrid[curRow][col] = true;
        curRow = Math.max(0, Math.min(7, curRow + Math.floor(Math.random() * 5) - 2));
      }
    }
    setJam((prev) => ({
      ...prev,
      drumKit: DRUM_KIT_OPTIONS[Math.floor(Math.random() * DRUM_KIT_OPTIONS.length)].id,
      chordSound: CHORD_SOUND_OPTIONS[Math.floor(Math.random() * CHORD_SOUND_OPTIONS.length)].id,
      bassSound: BASS_SOUND_OPTIONS[Math.floor(Math.random() * BASS_SOUND_OPTIONS.length)].id,
      melodyInstrument: MELODY_SOUND_OPTIONS[Math.floor(Math.random() * MELODY_SOUND_OPTIONS.length)].id,
      progressionId: CHORD_PROGRESSIONS[Math.floor(Math.random() * CHORD_PROGRESSIONS.length)].id,
      melodyGrid: nextGrid,
      useMiniBeat: false,
      layers: {
        ...prev.layers,
        drums: { ...prev.layers.drums, active: true, pattern: (Math.floor(Math.random() * 3) as 0 | 1 | 2) },
        bass: { ...prev.layers.bass, active: true, pattern: (Math.floor(Math.random() * 3) as 0 | 1 | 2) },
        chords: { ...prev.layers.chords, active: true, pattern: (Math.floor(Math.random() * 3) as 0 | 1 | 2) },
        arp: { ...prev.layers.arp, active: Math.random() > 0.45 },
        melody: { ...prev.layers.melody, active: true },
      },
    }));
    notify(lang === 'tr' ? 'Yeni ritim, enstrüman ve melodi kombinasyonu oluşturuldu!' : 'Remixed a fresh combo of drums, chords & melody!', 'ui');
  };

  const saveJamToTimeline = async () => {
    if (!project) return;
    const prog = CHORD_PROGRESSIONS.find((p) => p.id === jam.progressionId) || CHORD_PROGRESSIONS[0];
    const rootBase = 48 + keyToPitchClass(jam.key);
    const scalePitches = getScaleNotesForBlocks(jam.key, jam.scale);
    const next = structuredClone(project);

    next.name = `Virgo Jam (${jam.key} ${jam.scale})`;
    next.genre = jam.styleLabel || 'Custom';
    next.transport.bpm = jam.bpm;
    next.transport.key = jam.key;
    next.transport.scale = jam.scale;
    next.transport.song_length_bars = 8;
    next.transport.loop_start_beat = 0;
    next.transport.loop_end_beat = 16;
    next.transport.loop_enabled = true;

    const mkClipBase = (name: string) => ({
      id: `clip_${Math.random().toString(16).slice(2, 10)}`,
      name,
      type: 'midi' as const,
      start_beat: 0,
      duration_beats: 16,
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
    const bassNotes: any[] = [];
    const chordNotes: any[] = [];
    const melNotes: any[] = [];

    for (let bar = 0; bar < 4; bar++) {
      const cr = rootBase + prog.roots[bar];
      const q = prog.qualities[bar];
      const triad = q === 'min' ? [cr, cr + 3, cr + 7, cr + 12] : [cr, cr + 4, cr + 7, cr + 12];
      triad.forEach((p) => {
        chordNotes.push({ id: `n_${Math.random().toString(16).slice(2, 8)}`, pitch: p, start_beat: bar * 4, duration_beat: 3.75, velocity: 92 });
      });
      let bp = cr - 12;
      while (bp < 32) bp += 12;
      for (const off of [0, 1.5, 2, 3]) {
        bassNotes.push({ id: `n_${Math.random().toString(16).slice(2, 8)}`, pitch: bp, start_beat: bar * 4 + off, duration_beat: 0.45, velocity: 108 });
      }
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 16; c++) {
          if (jam.melodyGrid[r]?.[c]) {
            melNotes.push({ id: `n_${Math.random().toString(16).slice(2, 8)}`, pitch: scalePitches[r], start_beat: bar * 4 + c * 0.25, duration_beat: 0.4, velocity: 102 });
          }
        }
      }
      // Also export live-recorded Piano & Pad MIDI notes!
      for (const hit of jam.liveMidiHits || []) {
        const hitPitches = hit.kind === 'chord' && hit.pitches ? hit.pitches : [hit.pitch];
        for (const p of hitPitches) {
          melNotes.push({
            id: `n_${Math.random().toString(16).slice(2, 8)}`,
            pitch: p,
            start_beat: bar * 4 + hit.step16 * 0.25,
            duration_beat: hit.kind === 'chord' ? 1.0 : 0.45,
            velocity: hit.velocity,
          });
        }
      }
    }

    if (jam.layers.chords.active) {
      const chordMeta = CHORD_SOUND_OPTIONS.find((c) => c.id === jam.chordSound);
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: chordMeta?.label || 'Chords',
        type: chordMeta?.sf2Prog !== null ? 'sf2' : 'midi',
        color: '#c084fc',
        bus: 'instruments',
        volume: jam.layers.chords.volume * 0.85,
        pan: -0.08,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.28,
        send_delay: 0.14,
        instrument: {
          engine: chordMeta?.sf2Prog !== null ? 'sf2' : 'synth',
          preset_name: 'Warm Juno Pad',
          drum_kit: jam.drumKit,
          sf2_path: chordMeta?.sf2Prog !== null ? 'assets/soundfonts/AetherStudio_GM_Starter.sf2' : null,
          sf2_bank: 0,
          sf2_program: chordMeta?.sf2Prog ?? 4,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: 2400, resonance: 1.5, detune_cents: 12, attack: 0.05, decay: 0.4, sustain: 0.72, release: 0.55 } as any,
        },
        fx: [],
        automation: [],
        clips: [{ ...mkClipBase('Jam Chords'), notes: chordNotes }],
      });
    }

    if (jam.layers.bass.active) {
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: 'Jam Bass',
        type: 'midi',
        color: '#facc15',
        bus: 'bass',
        volume: jam.layers.bass.volume * 0.9,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.04,
        send_delay: 0,
        instrument: {
          engine: 'synth',
          preset_name: 'Deep Analog Bass',
          drum_kit: jam.drumKit,
          sf2_path: null,
          sf2_bank: 0,
          sf2_program: 0,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: 720, resonance: 2.2, attack: 0.01, decay: 0.22, sustain: 0.5, release: 0.16 } as any,
        },
        fx: [],
        automation: [],
        clips: [{ ...mkClipBase('Jam Bassline'), notes: bassNotes }],
      });
    }

    if (jam.layers.melody.active && melNotes.length > 0) {
      const melMeta = MELODY_SOUND_OPTIONS.find((m) => m.id === jam.melodyInstrument);
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: melMeta?.label || 'Jam Melody',
        type: melMeta?.sf2Prog !== null ? 'sf2' : 'midi',
        color: '#38bdf8',
        bus: 'instruments',
        volume: jam.layers.melody.volume * 0.88,
        pan: 0.08,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.24,
        send_delay: 0.18,
        instrument: {
          engine: melMeta?.sf2Prog !== null ? 'sf2' : 'synth',
          preset_name: 'Bright Synth Lead',
          drum_kit: jam.drumKit,
          sf2_path: melMeta?.sf2Prog !== null ? 'assets/soundfonts/AetherStudio_GM_Starter.sf2' : null,
          sf2_bank: 0,
          sf2_program: melMeta?.sf2Prog ?? 0,
          sample_path: null,
          sample_root_note: 60,
          synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: 3600, resonance: 1.8, attack: 0.012, decay: 0.24, sustain: 0.6, release: 0.24 } as any,
        },
        fx: [],
        automation: [],
        clips: [{ ...mkClipBase('Jam Melody'), notes: melNotes }],
      });
    }

    next.tracks = [...newTracks, ...next.tracks.filter((tr) => tr.type === 'audio')];
    jamEngine.stop();
    setJamPlaying(false);
    await commitProject(next, 'Saved Play Mode jam to Pro Studio timeline', true);
    notify(lang === 'tr' ? 'Play Mode çalışman Pro Stüdyo zaman çizelgesine aktarıldı!' : 'Saved your jam to Pro Studio timeline!', 'ui');
    setUiMode('pro');
  };

  const scalePitches = useMemo(() => getScaleNotesForBlocks(jam.key, jam.scale), [jam.key, jam.scale]);
  const prog = CHORD_PROGRESSIONS.find((p) => p.id === jam.progressionId) || CHORD_PROGRESSIONS[0];
  const rootPc = keyToPitchClass(jam.key);
  const chordLabels = prog.roots.map((r, i) => `${NOTE_NAMES[(rootPc + r) % 12]}${prog.qualities[i] === 'min' ? 'm' : ''}`);

  const padDefs = [
    { label: chordLabels[0], sub: lang === 'tr' ? 'Akor 1' : 'Chord 1', color: '#c084fc' },
    { label: chordLabels[1], sub: lang === 'tr' ? 'Akor 2' : 'Chord 2', color: '#c084fc' },
    { label: chordLabels[2], sub: lang === 'tr' ? 'Akor 3' : 'Chord 3', color: '#c084fc' },
    { label: chordLabels[3], sub: lang === 'tr' ? 'Akor 4' : 'Chord 4', color: '#c084fc' },
    { label: midiToNoteName(scalePitches[7]), sub: lang === 'tr' ? 'Nota 1' : 'Lead 1', color: '#38bdf8' },
    { label: midiToNoteName(scalePitches[5]), sub: lang === 'tr' ? 'Nota 2' : 'Lead 2', color: '#38bdf8' },
    { label: midiToNoteName(scalePitches[3]), sub: lang === 'tr' ? 'Nota 3' : 'Lead 3', color: '#38bdf8' },
    { label: midiToNoteName(scalePitches[0]), sub: lang === 'tr' ? 'Nota 4' : 'Lead 4', color: '#38bdf8' },
    { label: lang === 'tr' ? 'Bas Kök' : 'Bass Root', sub: 'Sub', color: '#facc15' },
    { label: lang === 'tr' ? 'Bas 5.' : 'Bass 5th', sub: 'Drop', color: '#facc15' },
    { label: lang === 'tr' ? 'Arpej' : 'Sparkle Arp', sub: 'FX', color: '#f472b6' },
    { label: lang === 'tr' ? 'Parıltı' : 'High Bell', sub: 'FX', color: '#f472b6' },
    { label: 'KICK', sub: lang === 'tr' ? 'Bas Davul' : 'Boom', color: '#4ade80' },
    { label: 'SNARE', sub: lang === 'tr' ? 'Trampet' : 'Crack', color: '#4ade80' },
    { label: 'HI-HAT', sub: lang === 'tr' ? 'Zil' : 'Tick', color: '#4ade80' },
    { label: 'CLAP', sub: lang === 'tr' ? 'Alkış' : 'Snap', color: '#4ade80' },
  ];

  // 2-octave keyboard pitches for Live Scale Piano mode
  const pianoPitches = useMemo(() => {
    const start = pianoOctave * 12;
    return Array.from({ length: 24 }, (_, i) => start + i);
  }, [pianoOctave]);

  const whitePitches = pianoPitches.filter((p) => !isBlackKey(p));

  const modes: Array<{ id: PlaySubMode; label: string; desc: string; icon: React.ReactNode }> = [
    { id: 'pads', label: t('pm_mode_pads'), desc: t('pm_mode_pads_desc'), icon: <Gamepad2 className="w-4 h-4" /> },
    { id: 'piano', label: t('pm_mode_piano'), desc: t('pm_mode_piano_desc'), icon: <Piano className="w-4 h-4" /> },
    { id: 'melody', label: t('pm_mode_melody'), desc: t('pm_mode_melody_desc'), icon: <Grid className="w-4 h-4" /> },
    { id: 'mixer', label: t('pm_mode_mixer'), desc: t('pm_mode_mixer_desc'), icon: <Sliders className="w-4 h-4" /> },
  ];

  const activeModeMeta = modes.find((m) => m.id === subMode) || modes[0];

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden">
      {/* Row 1: Play Loop + Global Controls + Save to Pro Studio */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap" data-tour="jam-play">
          <button
            onClick={() => void toggleJamPlay()}
            className={`px-4 py-2 rounded-lg font-bold text-xs flex items-center gap-2 transition-all shadow-lg ${
              jamPlaying
                ? 'bg-[var(--v-primary-yellow)] text-black shadow-[0_0_18px_rgba(250,204,21,0.45)]'
                : 'bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110'
            }`}
          >
            {jamPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{jamPlaying ? t('pm_stop_jam') : t('pm_play_jam')}</span>
          </button>

          <button
            data-tour="jam-rec"
            onClick={() => void toggleLiveRec()}
            className={`px-3 py-2 rounded-lg font-bold text-xs flex items-center gap-1.5 border transition-all ${
              liveRec
                ? 'bg-rose-600 text-white border-rose-400 shadow-[0_0_16px_rgba(244,63,94,0.65)] animate-pulse'
                : 'virgo-bg text-rose-300 border-rose-500/40 hover:bg-rose-500/15'
            }`}
            title={
              lang === 'tr'
                ? 'Canlı Kayıt: Açıkken bastığın her Pad veya Piyano notası otomatik olarak döngüye kaydedilir!'
                : 'Live Loop Record: While ON, every Pad or Piano key you press records straight into your loop timeline!'
            }
          >
            <Circle className={`w-3.5 h-3.5 ${liveRec ? 'fill-white' : 'fill-rose-400'}`} />
            <span>{liveRec ? (lang === 'tr' ? 'KAYITTA' : 'REC LIVE') : 'REC'}</span>
          </button>

          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md virgo-bg border border-[var(--v-border)]">
            {[0, 1, 2, 3].map((b) => (
              <span
                key={b}
                className={`w-2.5 h-2.5 rounded-full transition-all ${
                  jamPlaying && activeBar === b
                    ? 'bg-[var(--v-primary-yellow)] scale-125 shadow-[0_0_8px_var(--v-primary-yellow)]'
                    : 'bg-[var(--v-border)]'
                }`}
              />
            ))}
            <span className="text-[10px] font-mono text-[var(--v-muted)] ml-1">
              {chordLabels[activeBar % 4]} · {activeBar + 1}/4
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[10px] font-mono text-[var(--v-muted)]">BPM</span>
            <input
              type="number"
              min={55}
              max={190}
              value={jam.bpm}
              onChange={(e) => setJam((p) => ({ ...p, bpm: Math.max(50, Math.min(200, Number(e.target.value) || 118)) }))}
              className="studio-input w-14 font-mono text-[var(--v-primary-yellow)] text-center py-1"
            />
            <select
              value={jam.key}
              onChange={(e) => setJam((p) => ({ ...p, key: e.target.value }))}
              className="studio-input py-1 text-[var(--v-primary-green)] font-semibold"
            >
              {NOTE_NAMES.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
            <select
              value={jam.scale}
              onChange={(e) => setJam((p) => ({ ...p, scale: e.target.value }))}
              className="studio-input py-1 max-w-[130px]"
            >
              {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>{lbl}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap" data-tour="jam-magic">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded virgo-bg border border-[var(--v-border)] text-xs">
            <span className="text-[10px] text-[var(--v-muted)]">Chill</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={jam.energy}
              onChange={(e) => setJam((p) => ({ ...p, energy: Number(e.target.value) }))}
              className="w-16 h-1.5"
            />
            <span className="text-[10px] text-[var(--v-primary-yellow)] flex items-center gap-0.5 font-semibold">
              <Flame className="w-3 h-3" /> Hype
            </span>
          </div>

          <button onClick={surpriseMe} className="studio-btn border-[var(--v-support-pink)]/60 text-[var(--v-primary-yellow)]">
            <Dices className="w-3.5 h-3.5 text-[var(--v-support-pink)]" /> {t('pm_surprise')}
          </button>

          <button onClick={() => startTour('play')} className="studio-btn border-[var(--v-primary-yellow)]/60 text-[var(--v-primary-yellow)]">
            <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" /> {t('pm_walkthrough')}
          </button>

          <button
            onClick={() => {
              setTutorialActive(true);
              setSubMode('pads');
            }}
            className={`studio-btn border-emerald-400/60 ${tutorialActive ? 'bg-emerald-500/25 text-emerald-200' : 'text-emerald-300'}`}
            title={lang === 'tr' ? 'İlk şarkını adım adım birlikte yap!' : 'Interactive step-by-step tutorial to build your first track!'}
          >
            <GraduationCap className="w-3.5 h-3.5" /> {lang === 'tr' ? 'İlk Şarkım Dersi' : 'First Track Tutorial'}
          </button>

          <button
            data-tour="jam-save"
            onClick={() => void saveJamToTimeline()}
            className="px-3 py-1.5 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-support-purple)] to-[var(--v-support-pink)] text-white hover:brightness-110 flex items-center gap-1.5 shadow"
          >
            <Save className="w-3.5 h-3.5" /> {t('pm_save_timeline')}
          </button>
        </div>
      </div>

      {/* Row 2: 4 Dedicated Play Modes Switcher */}
      <div className="bg-[var(--v-surface)] border-b border-[var(--v-border)] px-4 py-2 shrink-0">
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {modes.map((m) => {
              const active = subMode === m.id;
              return (
                <button
                  key={m.id}
                  onClick={() => setSubMode(m.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 border transition-all ${
                    active
                      ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)] shadow-[0_0_12px_-3px_var(--v-glow)]'
                      : 'virgo-bg text-[var(--v-muted)] border-[var(--v-border)] hover:text-white'
                  }`}
                >
                  <span className={active ? 'text-[var(--v-primary-green)]' : ''}>{m.icon}</span>
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>
          <div className="text-[11px] text-slate-300">{activeModeMeta.desc}</div>
        </div>
      </div>

      {/* Main Mode Workspace */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="max-w-[1600px] mx-auto w-full space-y-4">
          {/* Interactive "Build Your First Track" Hands-On Tutorial Banner */}
          {tutorialActive && (
            <div className="p-3.5 rounded-xl bg-gradient-to-r from-emerald-950/70 via-[#121024] to-violet-950/70 border border-[var(--v-primary-green)]/70 shadow-xl space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-[var(--v-primary-yellow)]">
                  <GraduationCap className="w-4 h-4 text-[var(--v-primary-green)]" />
                  <span>
                    {lang === 'tr'
                      ? 'Etkileşimli Ders: Play Mode ile İlk Şarkını Yap (5 Adım)'
                      : 'Interactive Tutorial: Build Your First Track in Play Mode (5 Steps)'}
                  </span>
                </div>
                <button
                  onClick={() => setTutorialActive(false)}
                  className="text-slate-400 hover:text-white"
                  title="Close tutorial"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-[11px]">
                {[
                  {
                    done: jamPlaying,
                    title: lang === 'tr' ? '1. Döngüyü Başlat' : '1. Start the Loop',
                    desc: lang === 'tr' ? 'DÖNGÜYÜ BAŞLAT (Space) tuşuna bas' : 'Click PLAY LOOP (or press Space)',
                    onClick: () => void toggleJamPlay(),
                  },
                  {
                    done: tutDrumsRecorded >= 2,
                    title: lang === 'tr' ? '2. Davul Kaydet' : '2. Record Drums',
                    desc: lang === 'tr' ? 'REC aç ve KICK/SNARE (Z, X, C) vur' : 'Turn REC ON & tap KICK/SNARE (Z, X, C)',
                    onClick: () => {
                      setSubMode('pads');
                      if (!liveRec) void toggleLiveRec();
                    },
                  },
                  {
                    done: tutNotesRecorded >= 2,
                    title: lang === 'tr' ? '3. Melodi Çal' : '3. Record Melody',
                    desc: lang === 'tr' ? 'Canlı Piyanoda vurgulu tuşlara bas' : 'Play highlighted keys in Live Piano',
                    onClick: () => {
                      setSubMode('piano');
                      if (!liveRec) void toggleLiveRec();
                    },
                  },
                  {
                    done: tutLayerTouched,
                    title: lang === 'tr' ? '4. Grubu Miksle' : '4. Mix Your Band',
                    desc: lang === 'tr' ? 'Mikserde A/B/C veya ON/OFF dene' : 'Try A/B/C or ON/OFF in Loop Mixer',
                    onClick: () => setSubMode('mixer'),
                  },
                  {
                    done: false,
                    title: lang === 'tr' ? '5. Stüdyoya Aktar' : '5. Save to Studio',
                    desc: lang === 'tr' ? 'Pro Stüdyoya Aktar butonuna tıkla!' : 'Click Save to Pro Studio!',
                    onClick: () => void saveJamToTimeline(),
                  },
                ].map((st, idx) => (
                  <button
                    key={idx}
                    onClick={st.onClick}
                    className={`p-2 rounded-lg border text-left transition-all ${
                      st.done
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-100'
                        : 'bg-black/30 border-white/10 text-slate-200 hover:border-[var(--v-primary-yellow)]/60'
                    }`}
                  >
                    <div className="font-bold flex items-center gap-1.5">
                      <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${st.done ? 'text-emerald-400' : 'text-slate-600'}`} />
                      <span>{st.title}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">{st.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Beginner-Friendly Live 16-Step Loop Timeline (Shows everything you press live!) */}
          <div data-tour="jam-timeline" className="p-3 rounded-xl virgo-panel border border-[var(--v-border)] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${liveRec ? 'bg-rose-500 animate-ping' : jamPlaying ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                <span className="font-semibold text-white">
                  {lang === 'tr' ? 'Canlı Döngü Zaman Çizelgesi (16 Adım)' : 'Live Loop Timeline (16 Steps)'}
                </span>
                <span className="text-[10.5px] text-[var(--v-muted)]">
                  {liveRec
                    ? lang === 'tr'
                      ? '● Kayıtta — bastığın her tuş buraya eklenir!'
                      : '● Recording — every Pad or Piano key you press lands right here!'
                    : lang === 'tr'
                    ? 'Pad veya Piyano ile canlı kaydetmek için yukarıdan REC butonuna bas'
                    : 'Click REC above to record your Pad & Piano playing straight into this loop'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() =>
                    setJam((p) => ({ ...p, liveMidiHits: p.liveMidiHits.slice(0, -1) }))
                  }
                  disabled={jam.liveMidiHits.length === 0}
                  className="studio-btn py-0.5 text-[10.5px] disabled:opacity-40"
                >
                  <Undo2 className="w-3 h-3" /> {lang === 'tr' ? 'Son Notayı Sil' : 'Undo Note'}
                </button>
                <button
                  onClick={() => setJam((p) => ({ ...p, liveMidiHits: [] }))}
                  disabled={jam.liveMidiHits.length === 0}
                  className="studio-btn py-0.5 text-[10.5px] hover:text-rose-400 disabled:opacity-40"
                >
                  <Trash2 className="w-3 h-3" /> {lang === 'tr' ? 'Kaydı Temizle' : 'Clear Rec'} ({jam.liveMidiHits.length})
                </button>
              </div>
            </div>

            {/* 3 Simple Visual Lanes: Drums, Chords/Live Pads, Live Piano/Melody */}
            <div className="space-y-1">
              {[
                {
                  label: lang === 'tr' ? 'Davul' : 'Drums',
                  color: '#4ade80',
                  hasAt: (s: number) =>
                    jam.layers.drums.active &&
                    (jam.useMiniBeat
                      ? jam.miniBeatGrid[0]?.[s] || jam.miniBeatGrid[1]?.[s] || jam.miniBeatGrid[2]?.[s]
                      : s % 4 === 0 || s % 4 === 2),
                },
                {
                  label: lang === 'tr' ? 'Akor' : 'Chords',
                  color: '#c084fc',
                  hasAt: (s: number) =>
                    (jam.layers.chords.active && s === 0) ||
                    jam.liveMidiHits.some((h) => h.kind === 'chord' && h.step16 === s),
                },
                {
                  label: lang === 'tr' ? 'Canlı MIDI' : 'Live MIDI',
                  color: '#38bdf8',
                  hasAt: (s: number) =>
                    jam.liveMidiHits.some((h) => h.kind === 'melody' && h.step16 === s) ||
                    jam.melodyGrid.some((row) => row[s]),
                  noteLabel: (s: number) => {
                    const hit = jam.liveMidiHits.find((h) => h.kind === 'melody' && h.step16 === s);
                    return hit ? midiToNoteName(hit.pitch) : '';
                  },
                },
              ].map((lane) => (
                <div key={lane.label} className="flex items-center gap-2">
                  <span className="w-16 text-[10px] font-mono text-slate-400 text-right shrink-0">{lane.label}</span>
                  <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                    {Array.from({ length: 16 }).map((_, s) => {
                      const active = lane.hasAt(s);
                      const isNow = jamPlaying && activeStep === s;
                      const lbl = lane.noteLabel ? lane.noteLabel(s) : '';
                      return (
                        <div
                          key={s}
                          className="h-5 rounded-sm border flex items-center justify-center text-[8.5px] font-mono font-bold transition-all overflow-hidden"
                          style={{
                            backgroundColor: active ? lane.color : isNow ? 'rgba(250,204,21,0.16)' : 'rgba(10,12,20,0.85)',
                            borderColor: isNow ? '#facc15' : active ? '#ffffff77' : s % 4 === 0 ? '#334155' : '#1e293b',
                            color: active ? '#000000' : '#64748b',
                          }}
                        >
                          {lbl}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Sound Palette Bar */}
          <div data-tour="jam-controls" className="p-3 rounded-lg virgo-panel border border-[var(--v-border)] flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">{t('pm_drum_kit')}</span>
              <select value={jam.drumKit} onChange={(e) => setJam((p) => ({ ...p, drumKit: e.target.value }))} className="studio-input py-1">
                {DRUM_KIT_OPTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">{t('pm_chord_prog')}</span>
              <select value={jam.progressionId} onChange={(e) => setJam((p) => ({ ...p, progressionId: e.target.value }))} className="studio-input py-1">
                {CHORD_PROGRESSIONS.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">{t('pm_chord_sound')}</span>
              <select value={jam.chordSound} onChange={(e) => setJam((p) => ({ ...p, chordSound: e.target.value as ChordSoundId }))} className="studio-input py-1">
                {CHORD_SOUND_OPTIONS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">{t('pm_bass_sound')}</span>
              <select value={jam.bassSound} onChange={(e) => setJam((p) => ({ ...p, bassSound: e.target.value as BassSoundId }))} className="studio-input py-1">
                {BASS_SOUND_OPTIONS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">{t('pm_melody_sound')}</span>
              <select value={jam.melodyInstrument} onChange={(e) => setJam((p) => ({ ...p, melodyInstrument: e.target.value as MelodyInstrumentId }))} className="studio-input py-1">
                {MELODY_SOUND_OPTIONS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
          </div>

          {/* MODE 1: BEAT & CHORD PADS */}
          {subMode === 'pads' && (
            <div data-tour="jam-pads" className="grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-4xl mx-auto">
              {padDefs.map((pad, idx) => {
                const lit = activePad === idx;
                return (
                  <button
                    key={idx}
                    onMouseDown={() => triggerPad(idx)}
                    className="h-24 rounded-xl border-2 p-3 flex flex-col justify-between text-left transition-all select-none active:scale-95"
                    style={{
                      borderColor: lit ? '#ffffff' : `${pad.color}70`,
                      background: lit ? pad.color : `linear-gradient(145deg, rgba(16,18,30,0.95), ${pad.color}18)`,
                      boxShadow: lit ? `0 0 24px ${pad.color}` : undefined,
                      color: lit ? '#000000' : '#ffffff',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded font-bold ${lit ? 'bg-black/20 text-black' : 'bg-white/10 text-slate-300'}`}>
                        {PAD_KEY_MAP[idx].toUpperCase()}
                      </span>
                      <span className={`text-[10px] font-mono ${lit ? 'text-black/80' : 'text-slate-400'}`}>{pad.sub}</span>
                    </div>
                    <div className="text-sm font-bold tracking-wide">{pad.label}</div>
                  </button>
                );
              })}
            </div>
          )}

          {/* MODE 2: LIVE SCALE PIANO */}
          {subMode === 'piano' && (
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[var(--v-muted)]">{t('pm_octave')}:</span>
                    <button onClick={() => setPianoOctave((o) => Math.max(2, o - 1))} className="studio-btn px-2">-</button>
                    <span className="font-mono text-[var(--v-primary-yellow)] font-bold">C{pianoOctave} – B{pianoOctave + 1}</span>
                    <button onClick={() => setPianoOctave((o) => Math.min(6, o + 1))} className="studio-btn px-2">+</button>
                  </div>
                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
                    <input
                      type="checkbox"
                      checked={highlightScale}
                      onChange={(e) => setHighlightScale(e.target.checked)}
                      className="accent-emerald-400"
                    />
                    <span>{t('pm_scale_only')} ({jam.key} {jam.scale})</span>
                  </label>
                </div>
                <div className="text-[11px] font-mono text-[var(--v-muted)]">
                  {lang === 'tr' ? 'Klavye: Z–M (Alt Oktav) · Q–U (Üst Oktav) · -/+ Oktav' : 'Keyboard: Z–M (Low Oct) · Q–U (High Oct) · -/+ Octave'}
                </div>
              </div>

              {/* Interactive 2-Octave Piano Keyboard */}
              <div className="relative h-56 select-none flex rounded-lg overflow-hidden border border-[var(--v-border)] bg-[#090c12]">
                {whitePitches.map((p) => {
                  const inScale = isPitchInScale(p, jam.key, jam.scale);
                  const root = isRootPitch(p, jam.key);
                  const active = activePianoPitch === p;
                  const offset = p - pianoOctave * 12;
                  const keyLbl = OFFSET_TO_KEY_LABEL[offset];
                  const nextIsBlack = isBlackKey(p + 1) && p + 1 < pianoOctave * 12 + 24;
                  const blackPitch = p + 1;
                  const blackInScale = isPitchInScale(blackPitch, jam.key, jam.scale);
                  const blackRoot = isRootPitch(blackPitch, jam.key);
                  const blackActive = activePianoPitch === blackPitch;
                  const blackKeyLbl = OFFSET_TO_KEY_LABEL[blackPitch - pianoOctave * 12];

                  return (
                    <div key={p} className="relative flex-1 h-full">
                      <button
                        onMouseDown={() => triggerPianoNote(p)}
                        className={`w-full h-full border-r border-slate-700/60 flex flex-col justify-end items-center pb-3 gap-1 transition-colors ${
                          active
                            ? 'bg-[var(--v-primary-yellow)] text-black'
                            : highlightScale && root
                            ? 'bg-emerald-200 text-black hover:bg-emerald-100'
                            : highlightScale && inScale
                            ? 'bg-slate-100 text-slate-900 hover:bg-white'
                            : 'bg-slate-300/75 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {highlightScale && inScale && (
                          <span className={`w-2 h-2 rounded-full ${root ? 'bg-emerald-600' : 'bg-sky-500'}`} />
                        )}
                        <span className="text-[10px] font-mono font-bold">{midiToNoteName(p)}</span>
                        {keyLbl && <span className="text-[9px] font-mono px-1 rounded bg-black/15">{keyLbl}</span>}
                      </button>

                      {nextIsBlack && (
                        <button
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            triggerPianoNote(blackPitch);
                          }}
                          className={`absolute top-0 -right-[32%] w-[64%] h-[60%] z-20 rounded-b-md border border-black flex flex-col justify-end items-center pb-2 gap-1 transition-colors shadow-lg ${
                            blackActive
                              ? 'bg-[var(--v-primary-green)] text-black'
                              : highlightScale && blackRoot
                              ? 'bg-emerald-900 text-emerald-200 border-emerald-400'
                              : highlightScale && blackInScale
                              ? 'bg-slate-900 text-sky-300 border-sky-500/60'
                              : 'bg-[#090b10] text-slate-500'
                          }`}
                        >
                          {highlightScale && blackInScale && (
                            <span className={`w-1.5 h-1.5 rounded-full ${blackRoot ? 'bg-emerald-400' : 'bg-sky-400'}`} />
                          )}
                          {blackKeyLbl && <span className="text-[8.5px] font-mono">{blackKeyLbl}</span>}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* MODE 3: MELODY & BEAT PAINTER */}
          {subMode === 'melody' && (
            <div data-tour="jam-melody" className="space-y-4">
              <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--v-primary-green)]">
                    Melody Blocks ({jam.key} {jam.scale})
                  </span>
                  <button
                    onClick={() => setJam((p) => ({ ...p, melodyGrid: Array.from({ length: 8 }, () => Array(16).fill(false)) }))}
                    className="studio-btn hover:text-rose-400"
                  >
                    <RotateCcw className="w-3 h-3" /> {t('pm_clear_melody')}
                  </button>
                </div>

                <div className="space-y-1">
                  {jam.melodyGrid.map((rowArr, rIdx) => (
                    <div key={rIdx} className="flex items-center gap-1.5">
                      <span className="w-10 text-[10px] font-mono text-slate-400 text-right shrink-0">
                        {midiToNoteName(scalePitches[rIdx])}
                      </span>
                      <div className="flex-1 grid grid-cols-16 gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                        {rowArr.map((on, cIdx) => {
                          const isNow = jamPlaying && activeStep === cIdx;
                          return (
                            <button
                              key={cIdx}
                              onClick={() => toggleMelodyBlock(rIdx, cIdx)}
                              className="h-7 rounded border transition-all"
                              style={{
                                backgroundColor: on ? ROW_COLORS[rIdx] : isNow ? 'rgba(250,204,21,0.12)' : 'rgba(12,15,24,0.85)',
                                borderColor: isNow ? '#facc15' : on ? '#ffffff88' : cIdx % 4 === 0 ? '#334155' : '#1e293b',
                                boxShadow: on && isNow ? `0 0 12px ${ROW_COLORS[rIdx]}` : undefined,
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Mini 3-Row Drum Beat Painter */}
              <div className="virgo-panel border border-[var(--v-border)] rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--v-primary-yellow)] flex items-center gap-1.5">
                    <Drum className="w-3.5 h-3.5" /> {lang === 'tr' ? 'Mini Davul Ritim Boyama' : 'Mini Drum Beat Painter'}
                  </span>
                  <button
                    onClick={() => setJam((p) => ({ ...p, miniBeatGrid: Array.from({ length: 3 }, () => Array(16).fill(false)) }))}
                    className="studio-btn hover:text-rose-400"
                  >
                    <RotateCcw className="w-3 h-3" /> {t('pm_clear_beat')}
                  </button>
                </div>
                {(['Kick', 'Snare', 'Hi-Hat'] as const).map((lbl, rIdx) => {
                  const col = ['#4ade80', '#facc15', '#38bdf8'][rIdx];
                  return (
                    <div key={lbl} className="flex items-center gap-1.5">
                      <span className="w-10 text-[10px] font-mono text-slate-400 text-right shrink-0">{lbl}</span>
                      <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                        {jam.miniBeatGrid[rIdx].map((on, cIdx) => {
                          const isNow = jamPlaying && activeStep === cIdx;
                          return (
                            <button
                              key={cIdx}
                              onClick={() => toggleMiniBeat(rIdx, cIdx)}
                              className="h-6 rounded border transition-all"
                              style={{
                                backgroundColor: on ? col : 'rgba(12,15,24,0.85)',
                                borderColor: isNow ? '#ffffff' : cIdx % 4 === 0 ? '#334155' : '#1e293b',
                                opacity: jam.useMiniBeat || on ? 1 : 0.6,
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* MODE 4: BAND LOOP MIXER */}
          {subMode === 'mixer' && (
            <div data-tour="jam-layers" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {LAYER_META.map((meta) => {
                const layer = jam.layers[meta.id];
                const pulse = jamPlaying && layer.active && activeStep % 4 === 0;
                return (
                  <div
                    key={meta.id}
                    className={`rounded-xl p-4 border-2 transition-all flex flex-col justify-between gap-3 ${
                      layer.active ? 'virgo-surface shadow-lg' : 'virgo-bg opacity-65 border-[var(--v-border)]'
                    }`}
                    style={{
                      borderColor: layer.active ? meta.color : undefined,
                      boxShadow: layer.active && pulse ? `0 0 22px -6px ${meta.color}` : undefined,
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-white">{lang === 'tr' ? meta.nameTr : meta.nameEn}</div>
                        <div className="text-[11px] text-[var(--v-muted)]">{lang === 'tr' ? meta.roleTr : meta.roleEn}</div>
                      </div>
                      <button
                        onClick={() => toggleLayerSolo(meta.id)}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                          layer.solo
                            ? 'bg-[var(--v-primary-yellow)] text-black border-yellow-300'
                            : 'border-[var(--v-border)] text-[var(--v-muted)] hover:text-white'
                        }`}
                      >
                        SOLO
                      </button>
                    </div>

                    <button
                      onClick={() => toggleLayer(meta.id)}
                      className="w-full py-2 rounded-lg font-bold text-xs transition-all"
                      style={{
                        backgroundColor: layer.active ? meta.color : 'rgba(255,255,255,0.06)',
                        color: layer.active ? '#000000' : '#94a3b8',
                      }}
                    >
                      {layer.active ? 'ON' : 'OFF'}
                    </button>

                    <div className="space-y-1">
                      <div className="text-[10px] font-mono text-[var(--v-muted)] flex justify-between">
                        <span>{lang === 'tr' ? 'Ritim Kalıbı' : 'Groove'}</span>
                        <span>{['A', 'B', 'C'][layer.pattern]}</span>
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        {([0, 1, 2] as const).map((pIdx) => (
                          <button
                            key={pIdx}
                            onClick={() => setLayerPattern(meta.id, pIdx)}
                            className={`py-1 rounded text-xs font-mono font-bold border ${
                              layer.pattern === pIdx
                                ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-yellow)]/70'
                                : 'virgo-bg text-slate-400 border-[var(--v-border)] hover:text-white'
                            }`}
                          >
                            {['A', 'B', 'C'][pIdx]}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-[10px] font-mono text-[var(--v-muted)] flex justify-between">
                        <span>{lang === 'tr' ? 'Ses' : 'Volume'}</span>
                        <span>{Math.round(layer.volume * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={layer.volume}
                        onChange={(e) => setLayerVolume(meta.id, Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
