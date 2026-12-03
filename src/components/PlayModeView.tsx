import React, { useEffect, useMemo, useState } from 'react';
import {
  Compass,
  Dices,
  Drum,
  Flame,
  Gamepad2,
  Grid,
  Music,
  Pause,
  Play,
  RotateCcw,
  Save,
  Waves,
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
import { audioEngine } from '../audio/AudioEngine';
import { keyToPitchClass, midiToNoteName, NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { useDawStore } from '../store/useDawStore';
import { Clip, MidiNote, Track } from '../types/daw';

const LAYER_META: Array<{
  id: JamLayerId;
  name: string;
  role: string;
  color: string;
  emoji: string;
}> = [
  { id: 'drums', name: 'Drums', role: 'Rhythm & Groove', color: '#facc15', emoji: '🥁' },
  { id: 'bass', name: 'Bass', role: 'Deep Low-End', color: '#4ade80', emoji: '🎸' },
  { id: 'chords', name: 'Chords', role: 'Mood & Warmth', color: '#c084fc', emoji: '🎹' },
  { id: 'arp', name: 'Sparkle Arp', role: 'Motion & Shimmer', color: '#f472b6', emoji: '✨' },
  { id: 'melody', name: 'Melody', role: 'Your Painted Riff', color: '#38bdf8', emoji: '🎵' },
];

const PAD_SPECS = [
  { key: '1', label: 'Chord I', sub: 'Home', color: '#4ade80', group: 'Chords' },
  { key: '2', label: 'Chord II', sub: 'Lift', color: '#84cc16', group: 'Chords' },
  { key: '3', label: 'Chord III', sub: 'Dream', color: '#facc15', group: 'Chords' },
  { key: '4', label: 'Chord IV', sub: 'Resolve', color: '#eab308', group: 'Chords' },
  { key: 'Q', label: 'Low Note', sub: 'In Key', color: '#c084fc', group: 'Lead' },
  { key: 'W', label: 'Mid Note', sub: 'In Key', color: '#a855f7', group: 'Lead' },
  { key: 'E', label: 'Bright Note', sub: 'In Key', color: '#ec4899', group: 'Lead' },
  { key: 'R', label: 'Star Note', sub: 'High', color: '#f472b6', group: 'Lead' },
  { key: 'A', label: 'Sub Drop', sub: 'Bass', color: '#10b981', group: 'FX' },
  { key: 'S', label: 'Bass Fifth', sub: 'Punch', color: '#22c55e', group: 'FX' },
  { key: 'D', label: 'Star Arp', sub: 'Shimmer', color: '#38bdf8', group: 'FX' },
  { key: 'F', label: 'Bell Ping', sub: 'Sparkle', color: '#fde047', group: 'FX' },
  { key: 'Z', label: 'Kick', sub: 'Boom', color: '#f43f5e', group: 'Drums' },
  { key: 'X', label: 'Snare', sub: 'Snap', color: '#fb7185', group: 'Drums' },
  { key: 'C', label: 'Hi-Hat', sub: 'Tick', color: '#f59e0b', group: 'Drums' },
  { key: 'V', label: 'Clap', sub: 'Pop', color: '#e879f9', group: 'Drums' },
];

const KEY_TO_PAD: Record<string, number> = Object.fromEntries(
  PAD_SPECS.map((p, idx) => [p.key.toLowerCase(), idx])
);

const BLOCK_ROW_COLORS = [
  '#f472b6', '#c084fc', '#38bdf8', '#4ade80', '#84cc16', '#facc15', '#fb923c', '#f43f5e',
];

export const PlayModeView: React.FC = () => {
  const {
    project,
    commitProject,
    setUiMode,
    notify,
    startTour,
    pause: pauseStudio,
  } = useDawStore();

  const [jam, setJam] = useState<JamState>(() => createDefaultJamState());
  const [jamPlaying, setJamPlaying] = useState(false);
  const [activeStep, setActiveStep] = useState(-1);
  const [activeBar, setActiveBar] = useState(0);
  const [subView, setSubView] = useState<'merged' | 'pads' | 'blocks'>('merged');
  const [flashPads, setFlashPads] = useState<Record<number, number>>({});

  useEffect(() => {
    pauseStudio();
    jamEngine.onStep = (s16, bar) => {
      setActiveStep(s16);
      setActiveBar(bar);
    };
    return () => {
      jamEngine.stop();
      jamEngine.onStep = undefined;
    };
  }, [pauseStudio]);

  useEffect(() => {
    jamEngine.updateState(jam);
  }, [jam]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === 'Space') {
        e.preventDefault();
        toggleJamPlay();
        return;
      }
      const padIdx = KEY_TO_PAD[e.key.toLowerCase()];
      if (padIdx !== undefined && !e.repeat) {
        e.preventDefault();
        hitPad(padIdx);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jamPlaying, jam]);

  const toggleJamPlay = async () => {
    if (jamPlaying) {
      jamEngine.stop();
      setJamPlaying(false);
      setActiveStep(-1);
    } else {
      audioEngine.pause();
      await jamEngine.start(jam);
      setJamPlaying(true);
    }
  };

  const hitPad = (idx: number) => {
    jamEngine.triggerPad(idx);
    const stamp = Date.now();
    setFlashPads((prev) => ({ ...prev, [idx]: stamp }));
    window.setTimeout(() => {
      setFlashPads((prev) => (prev[idx] === stamp ? { ...prev, [idx]: 0 } : prev));
    }, 220);
  };

  const toggleLayer = (id: JamLayerId) => {
    setJam((prev) => ({
      ...prev,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], active: !prev.layers[id].active } },
    }));
  };

  const setLayerPattern = (id: JamLayerId, pat: 0 | 1 | 2) => {
    setJam((prev) => ({
      ...prev,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], active: true, pattern: pat } },
    }));
  };

  const toggleLayerSolo = (id: JamLayerId) => {
    setJam((prev) => ({
      ...prev,
      layers: { ...prev.layers, [id]: { ...prev.layers[id], solo: !prev.layers[id].solo } },
    }));
  };

  const toggleMelodyBlock = (row: number, col: number) => {
    const scalePitches = getScaleNotesForBlocks(jam.key, jam.scale);
    const willBeOn = !jam.melodyGrid[row][col];
    if (willBeOn) {
      jamEngine.playMelodyVoice(scalePitches[row], undefined, 0.3, 0.3);
    }
    setJam((prev) => {
      const nextGrid = prev.melodyGrid.map((r, ri) =>
        ri === row ? r.map((v, ci) => (ci === col ? willBeOn : v)) : r
      );
      return {
        ...prev,
        melodyGrid: nextGrid,
        layers: { ...prev.layers, melody: { ...prev.layers.melody, active: true } },
      };
    });
  };

  const toggleMiniBeat = (row: number, col: number) => {
    const keys = ['kick', 'snare', 'chh'];
    const willBeOn = !jam.miniBeatGrid[row][col];
    if (willBeOn) jamEngine.fireDrum(jam.drumKit, keys[row], 110);
    setJam((prev) => {
      const nextGrid = prev.miniBeatGrid.map((r, ri) =>
        ri === row ? r.map((v, ci) => (ci === col ? willBeOn : v)) : r
      );
      return { ...prev, miniBeatGrid: nextGrid, useMiniBeat: true };
    });
  };

  const surpriseMe = () => {
    const nextGrid = Array.from({ length: 8 }, () => Array(16).fill(false));
    let curRow = 3 + Math.floor(Math.random() * 3);
    const rhythmChoices = [0, 2, 3, 4, 6, 8, 10, 11, 12, 14];
    for (const col of rhythmChoices) {
      if (Math.random() > 0.25) {
        nextGrid[curRow][col] = true;
        const delta = Math.floor(Math.random() * 5) - 2;
        curRow = Math.max(0, Math.min(7, curRow + delta));
      }
    }
    const randKit = DRUM_KIT_OPTIONS[Math.floor(Math.random() * DRUM_KIT_OPTIONS.length)].id;
    const randChord = CHORD_SOUND_OPTIONS[Math.floor(Math.random() * CHORD_SOUND_OPTIONS.length)].id;
    const randBass = BASS_SOUND_OPTIONS[Math.floor(Math.random() * BASS_SOUND_OPTIONS.length)].id;
    const randMel = MELODY_SOUND_OPTIONS[Math.floor(Math.random() * MELODY_SOUND_OPTIONS.length)].id;
    const randProg = CHORD_PROGRESSIONS[Math.floor(Math.random() * CHORD_PROGRESSIONS.length)].id;
    const pDrum = Math.floor(Math.random() * 3) as 0 | 1 | 2;
    const pBass = Math.floor(Math.random() * 3) as 0 | 1 | 2;
    const pChord = Math.floor(Math.random() * 3) as 0 | 1 | 2;

    setJam((prev) => ({
      ...prev,
      drumKit: randKit,
      chordSound: randChord,
      bassSound: randBass,
      melodyInstrument: randMel,
      progressionId: randProg,
      melodyGrid: nextGrid,
      useMiniBeat: false,
      layers: {
        ...prev.layers,
        drums: { ...prev.layers.drums, active: true, pattern: pDrum },
        bass: { ...prev.layers.bass, active: true, pattern: pBass },
        chords: { ...prev.layers.chords, active: true, pattern: pChord },
        arp: { ...prev.layers.arp, active: Math.random() > 0.4, pattern: pChord },
        melody: { ...prev.layers.melody, active: true },
      },
    }));
    notify('Remixed a brand-new combo of drums, instruments, chords & melody!', 'ui');
  };

  const clearBlocks = () => {
    setJam((prev) => ({
      ...prev,
      melodyGrid: Array.from({ length: 8 }, () => Array(16).fill(false)),
    }));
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
    next.transport.loop_enabled = true;
    next.transport.loop_start_beat = 0;
    next.transport.loop_end_beat = 16;

    const mkClip = (name: string, notes: MidiNote[]): Clip => ({
      id: `clip_${Math.random().toString(16).slice(2, 10)}`,
      name,
      type: 'midi',
      start_beat: 0,
      duration_beats: 16,
      offset_beats: 0,
      fade_in_beats: 0,
      fade_out_beats: 0,
      gain: 1,
      notes,
      use_processed: true,
      waveform_peaks: [],
      pitch_curve: [],
      autotune: { enabled: false, mode: 'transparent', key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
      vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double', harmony_mix: 0.3, harmony_spread: 0.8 },
      voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
      vocaloid_backend: 'hybrid_vocaloid',
    });

    const defaultSynth = next.tracks.find((t) => t.instrument.synth)?.instrument.synth || {
      mode: 'subtractive' as const, osc1_wave: 'sawtooth' as const, osc2_wave: 'square' as const,
      osc2_mix: 0.35, osc2_semitones: 0, osc2_detune_cents: 8, unison_voices: 2, unison_detune_cents: 12,
      fm_ratio: 2, fm_index: 1.5, wavetable_pos: 0.35, sub_osc_level: 0.2, noise_level: 0,
      attack: 0.015, decay: 0.25, sustain: 0.65, release: 0.35, filter_type: 'lowpass' as const,
      filter_cutoff: 3200, filter_resonance: 1.5, filter_env_amount: 1600, filter_attack: 0.02,
      filter_decay: 0.3, filter_sustain: 0.4, filter_release: 0.3, lfo_rate: 2.5, lfo_depth: 0,
      lfo_shape: 'sine' as const, lfo_target: 'filter' as const, gain: 0.72,
    };

    const newTracks: Track[] = [];

    if (jam.layers.drums.active) {
      const kickSteps = Array(16).fill(false);
      const snareSteps = Array(16).fill(false);
      const hatSteps = Array(16).fill(false);
      const clapSteps = Array(16).fill(false);
      if (jam.useMiniBeat) {
        for (let i = 0; i < 16; i++) {
          kickSteps[i] = !!jam.miniBeatGrid[0]?.[i];
          snareSteps[i] = !!jam.miniBeatGrid[1]?.[i];
          hatSteps[i] = !!jam.miniBeatGrid[2]?.[i];
        }
      } else {
        const pats = [
          { k: [0, 4, 8, 12], s: [4, 12], h: [0, 2, 4, 6, 8, 10, 12, 14], c: [4, 12] },
          { k: [0, 3, 6, 10, 12], s: [4, 12], h: [0, 2, 4, 6, 8, 9, 10, 12, 14, 15], c: [12] },
          { k: [0, 6, 10], s: [8], h: [0, 2, 4, 6, 8, 10, 12, 14], c: [8] },
        ][jam.layers.drums.pattern];
        pats.k.forEach((i) => (kickSteps[i] = true));
        pats.s.forEach((i) => (snareSteps[i] = true));
        pats.h.forEach((i) => (hatSteps[i] = true));
        pats.c.forEach((i) => (clapSteps[i] = true));
      }
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: 'Jam Drums',
        type: 'drums',
        bus: 'drums',
        color: '#facc15',
        volume: 0.85,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.12,
        send_delay: 0,
        instrument: { engine: 'drums', preset_name: jam.drumKit, synth: structuredClone(defaultSynth), drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: null, sf2_bank: 0, sf2_program: 0 },
        fx: [],
        clips: [],
        step_sequencer: {
          length: 16,
          swing: 0.04,
          lanes: [
            { id: 'ln_k', name: 'Kick', sample_key: 'kick', midi_note: 36, steps: kickSteps, velocities: Array(16).fill(116), probabilities: Array(16).fill(1) },
            { id: 'ln_s', name: 'Snare', sample_key: 'snare', midi_note: 38, steps: snareSteps, velocities: Array(16).fill(110), probabilities: Array(16).fill(1) },
            { id: 'ln_h', name: 'Closed Hat', sample_key: 'chh', midi_note: 42, steps: hatSteps, velocities: Array(16).fill(82), probabilities: Array(16).fill(1) },
            { id: 'ln_c', name: 'Clap / Rim', sample_key: 'clap', midi_note: 39, steps: clapSteps, velocities: Array(16).fill(88), probabilities: Array(16).fill(1) },
          ],
        },
        automation: [],
      });
    }

    if (jam.layers.chords.active) {
      const notes: MidiNote[] = [];
      for (let bar = 0; bar < 4; bar++) {
        const cr = rootBase + prog.roots[bar];
        const q = prog.qualities[bar];
        const tones = q === 'min' ? [cr, cr + 3, cr + 7, cr + 12] : [cr, cr + 4, cr + 7, cr + 12];
        for (const p of tones) {
          notes.push({
            id: `note_${Math.random().toString(16).slice(2, 10)}`,
            pitch: p,
            start_beat: bar * 4,
            duration_beat: 3.8,
            velocity: 92,
          });
        }
      }
      const chMeta = CHORD_SOUND_OPTIONS.find((c) => c.id === jam.chordSound);
      const isSf2 = chMeta && chMeta.sf2Prog !== null;
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: `Jam Chords (${chMeta?.label || 'Chords'})`,
        type: isSf2 ? 'sf2' : 'midi',
        bus: 'instruments',
        color: '#c084fc',
        volume: 0.72,
        pan: -0.15,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.3,
        send_delay: 0.12,
        instrument: isSf2
          ? { engine: 'sf2', preset_name: chMeta!.label, synth: structuredClone(defaultSynth), drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: 'assets/soundfonts/AetherStudio_GM_Starter.sf2', sf2_bank: 0, sf2_program: chMeta!.sf2Prog! }
          : { engine: 'synth', preset_name: 'Synthpop Poly Saw', synth: structuredClone(defaultSynth), drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: null, sf2_bank: 0, sf2_program: 0 },
        fx: [],
        clips: [mkClip('Jam Chords', notes)],
        automation: [],
      });
    }

    if (jam.layers.bass.active) {
      const notes: MidiNote[] = [];
      for (let bar = 0; bar < 4; bar++) {
        let bp = rootBase + prog.roots[bar] - 12;
        while (bp < 32) bp += 12;
        for (let k = 0; k < 8; k++) {
          notes.push({
            id: `note_${Math.random().toString(16).slice(2, 10)}`,
            pitch: bp + (jam.layers.bass.pattern === 1 && (k === 3 || k === 7) ? 12 : 0),
            start_beat: bar * 4 + k * 0.5,
            duration_beat: 0.42,
            velocity: k % 2 === 0 ? 108 : 88,
          });
        }
      }
      const isElec = jam.bassSound === 'electric_bass';
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: 'Jam Bass',
        type: isElec ? 'sf2' : 'midi',
        bus: 'bass',
        color: '#4ade80',
        volume: 0.8,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.02,
        send_delay: 0,
        instrument: isElec
          ? { engine: 'sf2', preset_name: 'Electric Bass', synth: structuredClone(defaultSynth), drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: 'assets/soundfonts/AetherStudio_GM_Starter.sf2', sf2_bank: 0, sf2_program: 33 }
          : { engine: 'synth', preset_name: jam.bassSound, synth: { ...structuredClone(defaultSynth), filter_cutoff: 650 + jam.energy * 1000, sub_osc_level: 0.48, osc2_semitones: -12 }, drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: null, sf2_bank: 0, sf2_program: 0 },
        fx: [],
        clips: [mkClip('Jam Bass', notes)],
        automation: [],
      });
    }

    if (jam.layers.melody.active) {
      const notes: MidiNote[] = [];
      for (let bar = 0; bar < 4; bar++) {
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 16; c++) {
            if (jam.melodyGrid[r]?.[c]) {
              notes.push({
                id: `note_${Math.random().toString(16).slice(2, 10)}`,
                pitch: scalePitches[r],
                start_beat: bar * 4 + c * 0.25,
                duration_beat: 0.45,
                velocity: 102,
              });
            }
          }
        }
      }
      const melMeta = MELODY_SOUND_OPTIONS.find((m) => m.id === jam.melodyInstrument);
      const isSf2 = melMeta && melMeta.sf2Prog !== null;
      newTracks.push({
        id: `trk_${Math.random().toString(16).slice(2, 10)}`,
        name: `Jam Melody (${melMeta?.label || 'Lead'})`,
        type: isSf2 ? 'sf2' : 'midi',
        bus: 'instruments',
        color: '#f472b6',
        volume: 0.78,
        pan: 0.12,
        mute: false,
        solo: false,
        armed: false,
        send_reverb: 0.28,
        send_delay: 0.22,
        instrument: isSf2
          ? { engine: 'sf2', preset_name: melMeta!.label, synth: structuredClone(defaultSynth), drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: 'assets/soundfonts/AetherStudio_GM_Starter.sf2', sf2_bank: 0, sf2_program: melMeta!.sf2Prog! }
          : { engine: 'synth', preset_name: '80s FM Electric Lead', synth: { ...structuredClone(defaultSynth), mode: 'fm', fm_ratio: 2, fm_index: 2.8, filter_cutoff: 5200 }, drum_kit: jam.drumKit, sample_path: null, sample_root_note: 60, sf2_path: null, sf2_bank: 0, sf2_program: 0 },
        fx: [],
        clips: [mkClip('Painted Melody Blocks', notes)],
        automation: [],
      });
    }

    const existingVocals = next.tracks.filter((t) => t.type === 'audio');
    next.tracks = [...newTracks, ...existingVocals];

    jamEngine.stop();
    setJamPlaying(false);
    await commitProject(next, 'Saved Play Mode jam to Pro Studio timeline', true);
    notify('Saved your jam to Pro Studio timeline! Press Ctrl+Z anytime to undo.', 'ui');
    setUiMode('pro');
  };

  const scalePitches = useMemo(() => getScaleNotesForBlocks(jam.key, jam.scale), [jam.key, jam.scale]);

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden">
      {/* Row 1: Play Jam + Magic Controls + Walkthrough Tour + Save */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5" data-tour="jam-play">
          <button
            onClick={toggleJamPlay}
            className={`px-4 py-2 rounded-lg font-bold text-xs flex items-center gap-2 transition-all shadow-lg ${
              jamPlaying
                ? 'bg-[var(--v-primary-yellow)] text-black shadow-[0_0_18px_rgba(250,204,21,0.45)]'
                : 'bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110'
            }`}
          >
            {jamPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{jamPlaying ? 'STOP JAM' : 'PLAY JAM'}</span>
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
              Bar {activeBar + 1}/4
            </span>
          </div>
        </div>

        {/* Energy + Surprise Me + Walkthrough Tour + Save */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-2" data-tour="jam-magic">
            <div className="flex items-center gap-2 px-2.5 py-1 rounded virgo-bg border border-[var(--v-border)] text-xs">
              <span className="text-[10px] text-[var(--v-muted)]">Chill</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={jam.energy}
                onChange={(e) => setJam((p) => ({ ...p, energy: Number(e.target.value) }))}
                className="w-20 h-1.5"
              />
              <span className="text-[10px] text-[var(--v-primary-yellow)] flex items-center gap-0.5 font-semibold">
                <Flame className="w-3 h-3" /> Hype
              </span>
            </div>

            <button
              onClick={surpriseMe}
              className="studio-btn border-[var(--v-support-pink)]/60 text-[var(--v-primary-yellow)]"
              title="Randomize instruments, drum kit, chords & melody for instant inspiration"
            >
              <Dices className="w-3.5 h-3.5 text-[var(--v-support-pink)]" /> Surprise Me!
            </button>
          </div>

          <button
            onClick={() => startTour('play')}
            className="studio-btn border-[var(--v-primary-yellow)]/70 text-[var(--v-primary-yellow)] bg-yellow-400/10"
            title="Start hands-on Spotlight Walkthrough that highlights every control and lets you test it live!"
          >
            <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" /> Interactive Walkthrough
          </button>

          <button
            data-tour="jam-save"
            onClick={saveJamToTimeline}
            className="px-3 py-1.5 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-support-purple)] to-[var(--v-support-pink)] text-white hover:brightness-110 flex items-center gap-1.5 shadow"
            title="Sandbox safe: only writes your jam into Pro Studio tracks when you click this."
          >
            <Save className="w-3.5 h-3.5" /> Save Jam to Timeline
          </button>
        </div>
      </div>

      {/* Row 2: Free-Form Mix-and-Match Sound Options (Zero Genre Lock!) */}
      <div
        data-tour="jam-controls"
        className="bg-[var(--v-surface)] border-b border-[var(--v-border)] px-4 py-2 flex flex-wrap items-center gap-3 text-xs shrink-0"
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">BPM</span>
          <input
            type="number"
            min={55}
            max={190}
            value={jam.bpm}
            onChange={(e) => setJam((p) => ({ ...p, bpm: Math.max(50, Math.min(200, Number(e.target.value) || 118)) }))}
            className="studio-input w-14 font-mono text-[var(--v-primary-yellow)] text-center"
          />
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">Key</span>
          <select
            value={jam.key}
            onChange={(e) => setJam((p) => ({ ...p, key: e.target.value }))}
            className="studio-input py-0.5 text-[var(--v-primary-green)] font-semibold"
          >
            {NOTE_NAMES.map((k) => (
              <option key={k} value={k}>{k}</option>
            ))}
          </select>
          <select
            value={jam.scale}
            onChange={(e) => setJam((p) => ({ ...p, scale: e.target.value }))}
            className="studio-input py-0.5 max-w-[140px]"
          >
            {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>{lbl}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">Drums</span>
          <select
            value={jam.drumKit}
            onChange={(e) => setJam((p) => ({ ...p, drumKit: e.target.value }))}
            className="studio-input py-0.5"
          >
            {DRUM_KIT_OPTIONS.map((d) => (
              <option key={d.id} value={d.id}>{d.label}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">Chords</span>
          <select
            value={jam.chordSound}
            onChange={(e) => setJam((p) => ({ ...p, chordSound: e.target.value as ChordSoundId }))}
            className="studio-input py-0.5"
          >
            {CHORD_SOUND_OPTIONS.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">Bass</span>
          <select
            value={jam.bassSound}
            onChange={(e) => setJam((p) => ({ ...p, bassSound: e.target.value as BassSoundId }))}
            className="studio-input py-0.5"
          >
            {BASS_SOUND_OPTIONS.map((b) => (
              <option key={b.id} value={b.id}>{b.label}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[10px] font-mono text-[var(--v-muted)] uppercase">Feel</span>
          <select
            value={jam.progressionId}
            onChange={(e) => setJam((p) => ({ ...p, progressionId: e.target.value }))}
            className="studio-input py-0.5 max-w-[175px]"
          >
            {CHORD_PROGRESSIONS.map((cp) => (
              <option key={cp.id} value={cp.id}>{cp.name}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Sub-mode View Tabs + Melody Sound */}
      <div className="px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--v-border-soft)] shrink-0">
        <div className="flex items-center gap-1.5">
          {[
            ['merged', 'All-in-One Playground', <Gamepad2 className="w-3.5 h-3.5" key="g" />],
            ['pads', 'Jam Pads Focus', <Drum className="w-3.5 h-3.5" key="d" />],
            ['blocks', 'Melody Blocks Focus', <Grid className="w-3.5 h-3.5" key="m" />],
          ].map(([id, label, icon]) => (
            <button
              key={String(id)}
              onClick={() => setSubView(id as any)}
              className={`studio-btn ${subView === id ? 'studio-btn-active' : ''}`}
            >
              {icon}
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-[var(--v-muted)]">
          <span>Melody Sound:</span>
          <select
            value={jam.melodyInstrument}
            onChange={(e) => setJam((p) => ({ ...p, melodyInstrument: e.target.value as MelodyInstrumentId }))}
            className="studio-input py-0.5"
          >
            {MELODY_SOUND_OPTIONS.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>
          <button onClick={clearBlocks} className="studio-btn hover:text-rose-400">
            <RotateCcw className="w-3 h-3" /> Clear Blocks
          </button>
        </div>
      </div>

      {/* Main Playable Surface */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="max-w-[1920px] mx-auto w-full space-y-4">
        {/* 1. INCREDIBOX-STYLE ANIMATED LAYER CARDS */}
        <div data-tour="jam-layers">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-primary-green)] mb-2 flex items-center justify-between">
            <span>Live Loop Layers (Tap a card to turn it ON/OFF · Pick Groove A / B / C)</span>
            <span className="text-[var(--v-muted)]">Beat Step: {activeStep >= 0 ? activeStep + 1 : '—'}/16</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {LAYER_META.map((meta) => {
              const layer = jam.layers[meta.id];
              const pulse = jamPlaying && layer.active && activeStep % 4 === 0;
              return (
                <div
                  key={meta.id}
                  onClick={() => toggleLayer(meta.id)}
                  className={`rounded-xl p-3 border-2 cursor-pointer transition-all select-none flex flex-col justify-between gap-2 ${
                    layer.active
                      ? 'virgo-surface shadow-lg'
                      : 'virgo-bg opacity-55 hover:opacity-80 border-[var(--v-border)]'
                  }`}
                  style={{
                    borderColor: layer.active ? meta.color : undefined,
                    transform: pulse ? 'scale(1.02)' : 'scale(1)',
                    boxShadow: layer.active ? `0 0 20px -8px ${meta.color}` : undefined,
                  }}
                >
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-2xl inline-block transition-transform ${
                          pulse ? '-translate-y-1 scale-110' : ''
                        }`}
                      >
                        {meta.emoji}
                      </span>
                      <div>
                        <div className="text-xs font-bold text-white">{meta.name}</div>
                        <div className="text-[10px] text-[var(--v-muted)]">{meta.role}</div>
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleLayerSolo(meta.id);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                        layer.solo
                          ? 'bg-[var(--v-primary-yellow)] text-black border-yellow-300'
                          : 'border-[var(--v-border)] text-[var(--v-muted)] hover:text-white'
                      }`}
                    >
                      SOLO
                    </button>
                  </div>

                  <div className="h-4 flex items-end gap-1 px-0.5">
                    {[0, 1, 2, 3, 4, 5, 6].map((barIdx) => {
                      const h =
                        jamPlaying && layer.active
                          ? 25 + ((activeStep * 3 + barIdx * 17) % 75)
                          : layer.active
                          ? 22
                          : 8;
                      return (
                        <div
                          key={barIdx}
                          className="flex-1 rounded-t transition-all duration-100"
                          style={{
                            height: `${h}%`,
                            backgroundColor: layer.active ? meta.color : 'var(--v-border)',
                          }}
                        />
                      );
                    })}
                  </div>

                  {meta.id !== 'melody' ? (
                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      {([0, 1, 2] as const).map((pat) => (
                        <button
                          key={pat}
                          onClick={() => setLayerPattern(meta.id, pat)}
                          className={`flex-1 py-0.5 rounded text-[10px] font-mono font-bold transition-colors ${
                            layer.active && layer.pattern === pat
                              ? 'text-black'
                              : 'virgo-bg text-[var(--v-muted)] hover:text-white'
                          }`}
                          style={{
                            backgroundColor: layer.active && layer.pattern === pat ? meta.color : undefined,
                          }}
                        >
                          {['A', 'B', 'C'][pat]}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[9px] font-mono text-center py-0.5 rounded virgo-bg text-[var(--v-accent-blue)]">
                      Painted Blocks Active
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 2. BOTTOM SPLIT: GROOVEPAD 4x4 JAM PADS + MELODY BLOCKS */}
        <div className={`grid gap-4 ${subView === 'merged' ? 'grid-cols-12' : 'grid-cols-1'}`}>
          {(subView === 'merged' || subView === 'pads') && (
            <div
              data-tour="jam-pads"
              className={`${
                subView === 'merged' ? 'col-span-5' : 'max-w-2xl mx-auto w-full'
              } virgo-panel border border-[var(--v-border)] rounded-xl p-3 flex flex-col gap-2`}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[var(--v-primary-yellow)] flex items-center gap-1.5">
                  <Waves className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                  Groovepad Live Pads (Click or Press Keyboard!)
                </span>
                <span className="text-[10px] font-mono text-[var(--v-muted)]">Scale-Locked</span>
              </div>

              <div className="grid grid-cols-4 gap-2 flex-1">
                {PAD_SPECS.map((pad, idx) => {
                  const lit = !!flashPads[idx];
                  return (
                    <button
                      key={pad.key}
                      onMouseDown={() => hitPad(idx)}
                      className="rounded-lg p-2.5 border-2 flex flex-col justify-between text-left transition-all active:scale-95 min-h-[72px] relative overflow-hidden"
                      style={{
                        borderColor: lit ? '#ffffff' : `${pad.color}70`,
                        backgroundColor: lit ? pad.color : `${pad.color}1c`,
                        boxShadow: lit ? `0 0 24px ${pad.color}` : 'none',
                      }}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                            lit ? 'bg-black/30 text-black' : 'bg-black/40 text-white'
                          }`}
                        >
                          {pad.key}
                        </span>
                        <span className={`text-[9px] uppercase font-mono ${lit ? 'text-black/80' : 'text-[var(--v-muted)]'}`}>
                          {pad.group}
                        </span>
                      </div>
                      <div>
                        <div className={`text-xs font-bold ${lit ? 'text-black' : 'text-white'}`}>
                          {pad.label}
                        </div>
                        <div className={`text-[9px] ${lit ? 'text-black/75' : 'text-slate-300'}`}>
                          {pad.sub}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {(subView === 'merged' || subView === 'blocks') && (
            <div
              data-tour="jam-blocks"
              className={`${
                subView === 'merged' ? 'col-span-7' : 'w-full'
              } virgo-panel border border-[var(--v-border)] rounded-xl p-3 flex flex-col gap-2`}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[var(--v-primary-green)] flex items-center gap-1.5">
                  <Music className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
                  Melody Blocks (Every Row Is In Key: {jam.key} {SCALE_LABELS[jam.scale] || jam.scale})
                </span>
                <label className="text-[10px] text-[var(--v-muted)] flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={jam.useMiniBeat}
                    onChange={(e) => setJam((p) => ({ ...p, useMiniBeat: e.target.checked }))}
                  />
                  Use Custom Beat Strip Below
                </label>
              </div>

              <div className="space-y-1 flex-1">
                {scalePitches.map((pitch, rowIdx) => {
                  const rowColor = BLOCK_ROW_COLORS[rowIdx % BLOCK_ROW_COLORS.length];
                  return (
                    <div key={rowIdx} className="flex items-center gap-1">
                      <button
                        onClick={() => jamEngine.playMelodyVoice(pitch, undefined, 0.35, 0.3)}
                        className="w-10 shrink-0 text-[10px] font-mono text-right pr-1.5 text-[var(--v-muted)] hover:text-white"
                        title="Click to preview this scale note"
                      >
                        {midiToNoteName(pitch)}
                      </button>
                      <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                        {Array.from({ length: 16 }).map((_, colIdx) => {
                          const on = !!jam.melodyGrid[rowIdx]?.[colIdx];
                          const isNow = jamPlaying && activeStep === colIdx;
                          const beatGroup = Math.floor(colIdx / 4) % 2 === 0;
                          return (
                            <button
                              key={colIdx}
                              onClick={() => toggleMelodyBlock(rowIdx, colIdx)}
                              className="h-7 rounded-md border transition-all active:scale-90"
                              style={{
                                backgroundColor: on
                                  ? rowColor
                                  : isNow
                                  ? 'rgba(250, 204, 21, 0.16)'
                                  : beatGroup
                                  ? 'var(--v-surface)'
                                  : 'var(--v-bg)',
                                borderColor: isNow
                                  ? 'var(--v-primary-yellow)'
                                  : on
                                  ? '#ffffff90'
                                  : 'var(--v-border-soft)',
                                boxShadow: on && isNow ? `0 0 14px ${rowColor}` : undefined,
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-[var(--v-border)] space-y-1">
                {['Kick', 'Snare', 'Hat'].map((lbl, rIdx) => {
                  const col = ['#f43f5e', '#facc15', '#4ade80'][rIdx];
                  return (
                    <div key={lbl} className="flex items-center gap-1">
                      <span className="w-10 shrink-0 text-[9px] font-mono text-right pr-1.5 text-[var(--v-muted)] uppercase">
                        {lbl}
                      </span>
                      <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                        {Array.from({ length: 16 }).map((_, cIdx) => {
                          const on = !!jam.miniBeatGrid[rIdx]?.[cIdx];
                          const isNow = jamPlaying && activeStep === cIdx;
                          return (
                            <button
                              key={cIdx}
                              onClick={() => toggleMiniBeat(rIdx, cIdx)}
                              className="h-4 rounded-sm border transition-all"
                              style={{
                                backgroundColor: on ? col : 'var(--v-bg)',
                                borderColor: isNow ? '#ffffff' : 'var(--v-border-soft)',
                                opacity: jam.useMiniBeat ? 1 : 0.45,
                              }}
                              title="Click to paint custom beat steps"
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
        </div>
        </div>
      </div>
    </div>
  );
};
