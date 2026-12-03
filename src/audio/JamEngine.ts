// Virgo DAW — Play Mode Sketch & Learning Engine
// Multi-bar (1, 2, 4, or 8 bars) real-time playback engine for custom chord progressions,
// editable multi-bar drum patterns, basslines, and live-recorded or step-edited MIDI melodies.

import { audioEngine } from './AudioEngine';
import { keyToPitchClass, NOTE_NAMES, SCALES } from './musicTheory';

export type SketchTrackId = 'drums' | 'bass' | 'chords' | 'melody';
export type ChordRhythmMode = 'sustain' | 'pulse' | 'arp' | 'syncopated';
export type BassRhythmMode = 'root_whole' | 'octave_groove' | 'eighth_drive' | 'off';

export type ChordSoundId =
  | 'piano'
  | 'rhodes'
  | 'nylon_guitar'
  | 'steel_guitar'
  | 'clean_guitar'
  | 'strings'
  | 'choir'
  | 'analog_synth';

export type BassSoundId =
  | 'analog_saw'
  | 'sub_808'
  | 'electric_bass'
  | 'acid_pluck';

export type MelodyInstrumentId =
  | 'piano'
  | 'rhodes'
  | 'synth_lead'
  | 'nylon_guitar'
  | 'steel_guitar'
  | 'clean_guitar'
  | 'strings'
  | 'pluck_harp'
  | 'glass_bell';

export const DRUM_KIT_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'rock_studio', label: 'Acoustic Studio Kit' },
  { id: 'chill_lofi', label: 'Warm Lo-Fi Kit' },
  { id: 'synthpop_80s', label: '80s Electronic Kit' },
  { id: 'trap_808', label: '808 Hip-Hop Kit' },
  { id: 'house_electronic', label: 'Club 909 Kit' },
  { id: 'folk_acoustic', label: 'Folk / Indie Kit' },
  { id: 'jazz_brush', label: 'Jazz Brush Kit' },
  { id: 'cinematic_impacts', label: 'Cinematic Percussion' },
];

export const CHORD_SOUND_OPTIONS: Array<{ id: ChordSoundId; label: string; sf2Prog: number | null }> = [
  { id: 'piano', label: 'Acoustic Piano', sf2Prog: 0 },
  { id: 'rhodes', label: 'Electric Piano (Rhodes)', sf2Prog: 4 },
  { id: 'nylon_guitar', label: 'Nylon Guitar', sf2Prog: 24 },
  { id: 'steel_guitar', label: 'Acoustic Steel Guitar', sf2Prog: 25 },
  { id: 'clean_guitar', label: 'Clean Electric Guitar', sf2Prog: 27 },
  { id: 'strings', label: 'String Ensemble', sf2Prog: 48 },
  { id: 'choir', label: 'Vocal Pad / Choir', sf2Prog: 52 },
  { id: 'analog_synth', label: 'Warm Analog Synth', sf2Prog: null },
];

export const BASS_SOUND_OPTIONS: Array<{ id: BassSoundId; label: string }> = [
  { id: 'electric_bass', label: 'Fingered Electric Bass' },
  { id: 'analog_saw', label: 'Analog Synth Bass' },
  { id: 'sub_808', label: 'Deep 808 Sub' },
  { id: 'acid_pluck', label: 'Plucked Funk Bass' },
];

export const MELODY_SOUND_OPTIONS: Array<{ id: MelodyInstrumentId; label: string; sf2Prog: number | null }> = [
  { id: 'piano', label: 'Acoustic Piano', sf2Prog: 0 },
  { id: 'rhodes', label: 'Electric Piano', sf2Prog: 4 },
  { id: 'synth_lead', label: 'Analog Synth Lead', sf2Prog: null },
  { id: 'nylon_guitar', label: 'Nylon Guitar', sf2Prog: 24 },
  { id: 'steel_guitar', label: 'Steel Guitar', sf2Prog: 25 },
  { id: 'clean_guitar', label: 'Clean Electric Guitar', sf2Prog: 27 },
  { id: 'strings', label: 'Warm Strings', sf2Prog: 48 },
  { id: 'pluck_harp', label: 'Plucked Harp', sf2Prog: null },
  { id: 'glass_bell', label: 'Bell / Celesta', sf2Prog: null },
];

export interface DiatonicChord {
  degreeIndex: number; // 0..6
  roman: string;
  name: string;
  quality: 'maj' | 'min' | 'dim';
  rootPc: number;
  pitches: number[]; // MIDI notes around C3-C4
  feelEn: string;
  feelTr: string;
}

export interface SketchMidiNote {
  id: string;
  step: number; // 0 .. (bars * 16 - 1)
  durationSteps: number; // e.g. 2 = eighth note, 4 = quarter note
  pitch: number;
  velocity: number;
}

export interface SketchTrackMix {
  active: boolean;
  solo: boolean;
  volume: number; // 0..1
}

export interface SketchState {
  bpm: number;
  key: string;
  scale: string;
  bars: 1 | 2 | 4 | 8;
  drumKit: string;
  chordSound: ChordSoundId;
  chordRhythm: ChordRhythmMode;
  bassSound: BassSoundId;
  bassRhythm: BassRhythmMode;
  melodyInstrument: MelodyInstrumentId;
  // One chord degree index (0..6) per bar, or null for rest
  barChords: Array<number | null>;
  // 4 drum lanes (0=Kick, 1=Snare, 2=Hi-Hat, 3=Clap) x (bars * 16) steps
  drumGrid: boolean[][];
  // Real multi-bar MIDI notes (played live or drawn)
  melodyNotes: SketchMidiNote[];
  mix: Record<SketchTrackId, SketchTrackMix>;
}

/** Build the 7 diatonic triads of any Key + Scale so beginners see real chord names & functions. */
export function getDiatonicChords(key: string, scale: string): DiatonicChord[] {
  const rootPc = keyToPitchClass(key);
  const rawScale = SCALES[scale] || SCALES.minor;
  // Use up to 7 scale degrees (pad pentatonic/blues gracefully if fewer than 7)
  const degs = rawScale.length >= 7 ? rawScale.slice(0, 7) : [...rawScale, ...rawScale.map((x) => x + 12)].slice(0, 7);
  const isMinorLike = scale.includes('minor') || scale === 'dorian' || scale === 'phrygian' || scale === 'aeolian';

  const feelsEn = isMinorLike
    ? ['Home / Root', 'Tense / Passing', 'Bright Lift', 'Deep / Emotional', 'Dramatic Pull', 'Warm / Hopeful', 'Open Resolve']
    : ['Home / Tonic', 'Gentle / Pre-Dom', 'Dreamy / Soft', 'Warm / Uplifting', 'Strong Pull', 'Emotional Relative', 'Leading Tension'];
  const feelsTr = isMinorLike
    ? ['Ana Merkez (Kök)', 'Gerilimli Geçiş', 'Aydınlık Açılım', 'Derin / Duygusal', 'Dramatik Çekim', 'Sıcak / Umutlu', 'Açık Çözülüm']
    : ['Ana Merkez (Kök)', 'Yumuşak Geçiş', 'Hafif / Düşsel', 'Sıcak / Yükselen', 'Güçlü Çekim', 'Duygusal İlgi', 'Çözülme Gerilimi'];
  const romanBase = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

  return degs.map((degSemis, idx) => {
    const r = 48 + rootPc + degSemis;
    const thirdSemi = degs[(idx + 2) % degs.length] + (idx + 2 >= degs.length ? 12 : 0) - degSemis;
    const fifthSemi = degs[(idx + 4) % degs.length] + (idx + 4 >= degs.length ? 12 : 0) - degSemis;
    let quality: 'maj' | 'min' | 'dim' = 'maj';
    if (thirdSemi <= 3 && fifthSemi <= 6) quality = 'dim';
    else if (thirdSemi <= 3) quality = 'min';

    const pc = (rootPc + degSemis) % 12;
    const noteName = NOTE_NAMES[pc];
    const suffix = quality === 'min' ? 'm' : quality === 'dim' ? 'dim' : '';
    const roman = quality === 'min' ? romanBase[idx].toLowerCase() : quality === 'dim' ? `${romanBase[idx].toLowerCase()}°` : romanBase[idx];

    return {
      degreeIndex: idx,
      roman,
      name: `${noteName}${suffix}`,
      quality,
      rootPc: pc,
      pitches: [r, r + thirdSemi, r + fifthSemi, r + 12],
      feelEn: feelsEn[idx] || 'Chord',
      feelTr: feelsTr[idx] || 'Akor',
    };
  });
}

export function createDrumGrid(bars: number, template: 'pop' | 'four_floor' | 'hiphop' | 'empty' = 'pop'): boolean[][] {
  const totalSteps = bars * 16;
  const g = Array.from({ length: 4 }, () => Array(totalSteps).fill(false));
  if (template === 'empty') return g;
  for (let b = 0; b < bars; b++) {
    const off = b * 16;
    if (template === 'four_floor') {
      [0, 4, 8, 12].forEach((s) => (g[0][off + s] = true));
      [4, 12].forEach((s) => (g[1][off + s] = true));
      [2, 6, 10, 14].forEach((s) => (g[2][off + s] = true));
      [4, 12].forEach((s) => (g[3][off + s] = true));
    } else if (template === 'hiphop') {
      [0, 7, 10].forEach((s) => (g[0][off + s] = true));
      [4, 12].forEach((s) => (g[1][off + s] = true));
      [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => (g[2][off + s] = true));
    } else {
      // Classic Pop / Rock groove
      [0, 8, 10].forEach((s) => (g[0][off + s] = true));
      [4, 12].forEach((s) => (g[1][off + s] = true));
      [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => (g[2][off + s] = true));
    }
  }
  return g;
}

export function resizeSketchBars(state: SketchState, newBars: 1 | 2 | 4 | 8): SketchState {
  const oldBars = state.bars;
  const newSteps = newBars * 16;

  // Tile or slice barChords cleanly
  const barChords: Array<number | null> = Array.from({ length: newBars }, (_, i) => {
    if (i < state.barChords.length) return state.barChords[i];
    return state.barChords[i % Math.max(1, state.barChords.length)] ?? 0;
  });

  // Tile or slice drumGrid cleanly
  const oldSteps = oldBars * 16;
  const drumGrid = state.drumGrid.map((row) =>
    Array.from({ length: newSteps }, (_, s) => row[s % Math.max(1, oldSteps)] ?? false)
  );

  // Keep melody notes within range
  const melodyNotes = state.melodyNotes.filter((n) => n.step < newSteps);

  return { ...state, bars: newBars, barChords, drumGrid, melodyNotes };
}

export function createDefaultSketchState(): SketchState {
  return {
    bpm: 112,
    key: 'C',
    scale: 'minor',
    bars: 4,
    drumKit: 'rock_studio',
    chordSound: 'piano',
    chordRhythm: 'sustain',
    bassSound: 'electric_bass',
    bassRhythm: 'root_whole',
    melodyInstrument: 'piano',
    barChords: [0, 5, 2, 6], // i - VI - III - VII across 4 bars
    drumGrid: createDrumGrid(4, 'pop'),
    melodyNotes: [],
    mix: {
      drums: { active: true, solo: false, volume: 0.85 },
      bass: { active: true, solo: false, volume: 0.8 },
      chords: { active: true, solo: false, volume: 0.72 },
      melody: { active: true, solo: false, volume: 0.82 },
    },
  };
}

class VirgoSketchEngine {
  private isRunning = false;
  private timer: number | null = null;
  private step = 0;
  private nextStepTime = 0;
  private state: SketchState = createDefaultSketchState();
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  public onStep?: (globalStep: number) => void;

  public updateState(state: SketchState) {
    this.state = state;
    if (this.isRunning) {
      void this.preloadKit(state.drumKit);
    }
  }

  public getRunning(): boolean {
    return this.isRunning;
  }

  private async ensureBus(): Promise<{ ctx: AudioContext; out: GainNode }> {
    const ctx = await audioEngine.ensureContext();
    this.ctx = ctx;
    if (!this.masterGain || this.masterGain.context !== ctx) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.85;
      this.masterGain.connect(ctx.destination);
    }
    return { ctx, out: this.masterGain };
  }

  private async preloadKit(kit: string) {
    const keys = ['kick', 'snare', 'chh', 'clap'];
    await Promise.allSettled([
      ...keys.map((k) => audioEngine.loadAudioBuffer(`assets/samples/kits/${kit}/${k}.wav`)),
      audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2'),
    ]);
  }

  public async start(state: SketchState, startAtStep = 0) {
    this.state = state;
    const { ctx } = await this.ensureBus();
    await this.preloadKit(state.drumKit);

    this.isRunning = true;
    this.step = startAtStep % (state.bars * 16);
    this.nextStepTime = ctx.currentTime + 0.03;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 20);
    this.tick();
  }

  public stop() {
    this.isRunning = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.step = 0;
    this.onStep?.(-1);
  }

  private tick() {
    if (!this.isRunning || !this.ctx) return;
    const totalSteps = Math.max(16, this.state.bars * 16);
    const stepDur = 60 / Math.max(40, this.state.bpm) / 4;
    while (this.nextStepTime < this.ctx.currentTime + 0.1) {
      const globalStep = this.step % totalSteps;
      this.scheduleStep(globalStep, this.nextStepTime, stepDur);
      const uiStep = globalStep;
      const delayMs = Math.max(0, (this.nextStepTime - this.ctx.currentTime) * 1000);
      window.setTimeout(() => {
        if (this.isRunning) this.onStep?.(uiStep);
      }, delayMs);
      this.nextStepTime += stepDur;
      this.step++;
    }
  }

  private isAudible(id: SketchTrackId): boolean {
    const anySolo = Object.values(this.state.mix).some((m) => m.solo);
    const m = this.state.mix[id];
    return m.active && (!anySolo || m.solo);
  }

  private scheduleStep(globalStep: number, when: number, stepDur: number) {
    const barIdx = Math.floor(globalStep / 16);
    const stepInBar = globalStep % 16;
    const diatonic = getDiatonicChords(this.state.key, this.state.scale);
    const deg = this.state.barChords[barIdx];
    const activeChord = deg !== null && deg !== undefined ? diatonic[deg % diatonic.length] : null;

    // 1. Drums (exact user-edited grid across all bars!)
    if (this.isAudible('drums')) {
      const vol = this.state.mix.drums.volume;
      const keys = ['kick', 'snare', 'chh', 'clap'];
      const vels = [118, 110, 80, 96];
      for (let lane = 0; lane < 4; lane++) {
        if (this.state.drumGrid[lane]?.[globalStep]) {
          void this.fireDrum(this.state.drumKit, keys[lane], vels[lane] * vol, when);
        }
      }
    }

    // 2. Chords (exact user-chosen chord per bar + voicing rhythm)
    if (this.isAudible('chords') && activeChord) {
      const vol = this.state.mix.chords.volume;
      const mode = this.state.chordRhythm;
      if (mode === 'sustain' && stepInBar === 0) {
        void this.playChordVoices(activeChord.pitches, when, stepDur * 15.2, 0.24 * vol);
      } else if (mode === 'pulse' && stepInBar % 4 === 0) {
        void this.playChordVoices(activeChord.pitches, when, stepDur * 3.4, 0.22 * vol);
      } else if (mode === 'syncopated' && (stepInBar === 0 || stepInBar === 6 || stepInBar === 10)) {
        void this.playChordVoices(activeChord.pitches, when, stepDur * 3.8, 0.23 * vol);
      } else if (mode === 'arp' && stepInBar % 2 === 0) {
        const arpIdx = Math.floor(stepInBar / 2) % activeChord.pitches.length;
        void this.playChordVoices([activeChord.pitches[arpIdx]], when, stepDur * 2.1, 0.25 * vol);
      }
    }

    // 3. Bass (follows user's custom bar chord roots!)
    if (this.isAudible('bass') && activeChord && this.state.bassRhythm !== 'off') {
      const vol = this.state.mix.bass.volume;
      let root = activeChord.pitches[0] - 12;
      while (root < 33) root += 12;
      const mode = this.state.bassRhythm;
      if (mode === 'root_whole' && (stepInBar === 0 || stepInBar === 8)) {
        void this.playBassVoice(root, when, stepDur * 7.2, 0.32 * vol);
      } else if (mode === 'octave_groove' && [0, 3, 6, 8, 10, 14].includes(stepInBar)) {
        const oct = stepInBar === 6 || stepInBar === 14 ? 12 : 0;
        void this.playBassVoice(root + oct, when, stepDur * 2.1, 0.3 * vol);
      } else if (mode === 'eighth_drive' && stepInBar % 2 === 0) {
        void this.playBassVoice(root, when, stepDur * 1.6, 0.28 * vol);
      }
    }

    // 4. Melody (exact user-played or drawn MIDI notes across all bars!)
    if (this.isAudible('melody')) {
      const vol = this.state.mix.melody.volume;
      for (const n of this.state.melodyNotes) {
        if (n.step === globalStep) {
          void this.playMelodyVoice(n.pitch, when, stepDur * Math.max(1.2, n.durationSteps), 0.3 * vol * (n.velocity / 127));
        }
      }
    }
  }

  public async fireDrum(kit: string, sampleKey: string, velocity = 110, when?: number) {
    const { ctx, out } = await this.ensureBus();
    const t = Math.max(ctx.currentTime + 0.002, when ?? ctx.currentTime + 0.004);
    const buf =
      (await audioEngine.loadAudioBuffer(`assets/samples/kits/${kit}/${sampleKey}.wav`)) ||
      (await audioEngine.loadAudioBuffer(`assets/samples/kits/rock_studio/${sampleKey}.wav`));
    const safeT = Math.max(ctx.currentTime + 0.002, t);
    if (!buf) {
      this.playFallbackDrum(ctx, out, sampleKey, velocity, safeT);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.min(1.0, (velocity / 127) * 0.72), safeT);
    src.connect(g);
    g.connect(out);
    src.start(safeT);
  }

  private playFallbackDrum(ctx: AudioContext, out: GainNode, sampleKey: string, velocity: number, t: number) {
    const gainLvl = Math.min(0.85, (velocity / 127) * 0.65);
    if (sampleKey === 'kick') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      g.gain.setValueAtTime(gainLvl, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.25);
      return;
    }
    const dur = sampleKey === 'chh' ? 0.06 : 0.16;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const filt = ctx.createBiquadFilter();
    filt.type = sampleKey === 'chh' ? 'highpass' : 'bandpass';
    filt.frequency.setValueAtTime(sampleKey === 'chh' ? 6500 : 1800, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainLvl * (sampleKey === 'chh' ? 0.45 : 0.75), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(out);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  public async playChordVoices(pitches: number[], when?: number, durSec = 0.85, gainVal = 0.24) {
    const { ctx, out } = await this.ensureBus();
    const t = Math.max(ctx.currentTime + 0.002, when ?? ctx.currentTime + 0.004);
    const meta = CHORD_SOUND_OPTIONS.find((c) => c.id === this.state.chordSound);
    if (meta && meta.sf2Prog !== null) {
      const sf2 = await audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2');
      if (sf2) {
        const vel = Math.min(115, Math.round(gainVal * 320));
        pitches.forEach((p, idx) => {
          sf2.triggerNote(ctx, out, 0, meta.sf2Prog!, p, vel, Math.max(ctx.currentTime + 0.002, t + idx * 0.012), durSec);
        });
        return;
      }
    }
    pitches.forEach((p, idx) => {
      this.playSynthTone(p, t + idx * 0.01, durSec, 'sawtooth', 2100, gainVal * 0.34);
    });
  }

  public async playBassVoice(pitch: number, when?: number, durSec = 0.5, gainVal = 0.3) {
    const { ctx, out } = await this.ensureBus();
    const t = Math.max(ctx.currentTime + 0.002, when ?? ctx.currentTime + 0.004);
    if (this.state.bassSound === 'electric_bass') {
      const sf2 = await audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2');
      if (sf2) {
        sf2.triggerNote(ctx, out, 0, 33, pitch, Math.min(125, Math.round(gainVal * 360)), t, durSec);
        return;
      }
    }
    if (this.state.bassSound === 'sub_808') {
      this.playSynthTone(pitch, t, durSec * 1.25, 'sine', 420, gainVal * 1.1);
    } else if (this.state.bassSound === 'acid_pluck') {
      this.playSynthTone(pitch, t, durSec * 0.7, 'sawtooth', 1800, gainVal, 4.5);
    } else {
      this.playSynthTone(pitch, t, durSec, 'sawtooth', 850, gainVal);
    }
  }

  public async playMelodyVoice(pitch: number, when?: number, durSec = 0.45, gainVal = 0.3) {
    const { ctx, out } = await this.ensureBus();
    const t = Math.max(ctx.currentTime + 0.002, when ?? ctx.currentTime + 0.004);
    const meta = MELODY_SOUND_OPTIONS.find((m) => m.id === this.state.melodyInstrument);
    if (meta && meta.sf2Prog !== null) {
      const sf2 = await audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2');
      if (sf2) {
        sf2.triggerNote(ctx, out, 0, meta.sf2Prog, pitch, Math.min(125, Math.round(gainVal * 340)), t, durSec);
        return;
      }
    }
    if (this.state.melodyInstrument === 'glass_bell') {
      this.playSynthTone(pitch, t, durSec * 1.4, 'sine', 7500, gainVal * 0.85);
      return;
    }
    const wave: OscillatorType = this.state.melodyInstrument === 'pluck_harp' ? 'triangle' : 'sawtooth';
    this.playSynthTone(pitch, t, durSec, wave, 3400, gainVal);
  }

  private playSynthTone(
    pitch: number,
    when: number,
    durSec: number,
    wave: OscillatorType,
    cutoffHz: number,
    gainVal: number,
    q = 1.2
  ) {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const t = Math.max(ctx.currentTime + 0.002, when);
    const freq = 440 * Math.pow(2, (pitch - 69) / 12);
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, t);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffHz, t);
    filter.Q.setValueAtTime(q, t);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(Math.max(0.01, gainVal), t + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.06, durSec));

    osc.connect(filter);
    filter.connect(env);
    env.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + Math.max(0.08, durSec) + 0.02);
  }
}

export const jamEngine = new VirgoSketchEngine();
