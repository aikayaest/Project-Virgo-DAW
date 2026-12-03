// Virgo DAW — Sandboxed Play Mode Live Jam Engine
// Free-form, zero-genre-lock sound building blocks: mix and match ANY BPM, Key,
// 13 Scales, 8 Drum Kits, 10 Chord Sounds, 5 Bass Voices, 10 Progressions, and 10 Melody Sounds!

import { audioEngine } from './AudioEngine';
import { keyToPitchClass, SCALES } from './musicTheory';

export type JamLayerId = 'drums' | 'bass' | 'chords' | 'arp' | 'melody';

export type ChordSoundId =
  | 'piano'
  | 'rhodes'
  | 'nylon_guitar'
  | 'steel_guitar'
  | 'clean_guitar'
  | 'rock_guitar'
  | 'strings'
  | 'choir'
  | 'brass'
  | 'analog_synth';

export type BassSoundId =
  | 'analog_saw'
  | 'sub_808'
  | 'acid_pluck'
  | 'electric_bass'
  | 'rock_grit';

export type MelodyInstrumentId =
  | 'synth_lead'
  | 'piano'
  | 'rhodes'
  | 'steel_guitar'
  | 'nylon_guitar'
  | 'clean_guitar'
  | 'strings'
  | 'choir'
  | 'brass'
  | 'pluck_harp'
  | 'glass_bell';

export interface ChordProgressionSpec {
  id: string;
  name: string;
  roots: [number, number, number, number]; // semitone offsets from key root
  qualities: ['maj' | 'min', 'maj' | 'min', 'maj' | 'min', 'maj' | 'min'];
}

export const CHORD_PROGRESSIONS: ChordProgressionSpec[] = [
  { id: 'emotional_minor', name: 'Emotional (i - VI - III - VII)', roots: [0, 8, 3, 10], qualities: ['min', 'maj', 'maj', 'maj'] },
  { id: 'bright_pop', name: 'Classic Anthem (I - V - vi - IV)', roots: [0, 7, 9, 5], qualities: ['maj', 'maj', 'min', 'maj'] },
  { id: 'jazz_neosoul', name: 'Neo-Soul / Jazz (ii - V - I - vi)', roots: [2, 7, 0, 9], qualities: ['min', 'maj', 'maj', 'min'] },
  { id: 'chill_dorian', name: 'Smooth Dorian (i - IV - VII - v)', roots: [0, 5, 10, 7], qualities: ['min', 'maj', 'maj', 'min'] },
  { id: 'anime_lift', name: 'Uplifting Anime (IV - V - iii - vi)', roots: [5, 7, 4, 9], qualities: ['maj', 'maj', 'min', 'min'] },
  { id: 'dark_phrygian', name: 'Dark Tension (i - bII - VII - i)', roots: [0, 1, 10, 0], qualities: ['min', 'maj', 'maj', 'min'] },
  { id: 'rock_drive', name: 'Driving Power (I - bVII - IV - I)', roots: [0, 10, 5, 0], qualities: ['maj', 'maj', 'maj', 'maj'] },
  { id: 'dreamy_float', name: 'Dreamy Float (I - IV - ii - V)', roots: [0, 5, 2, 7], qualities: ['maj', 'maj', 'min', 'maj'] },
  { id: 'cinematic_epic', name: 'Epic Heroic (i - III - VII - VI)', roots: [0, 3, 10, 8], qualities: ['min', 'maj', 'maj', 'maj'] },
  { id: 'blues_groove', name: 'Groovy Bounce (i - IV - i - V)', roots: [0, 5, 0, 7], qualities: ['min', 'maj', 'min', 'maj'] },
];

export const DRUM_KIT_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'synthpop_80s', label: 'Retro 80s Electronic' },
  { id: 'trap_808', label: '808 Trap / Hip-Hop' },
  { id: 'house_electronic', label: 'Club 909 Electronic' },
  { id: 'chill_lofi', label: 'Dusty Lo-Fi' },
  { id: 'folk_acoustic', label: 'Acoustic / Folk' },
  { id: 'jazz_brush', label: 'Jazz / Neo-Soul Brush' },
  { id: 'rock_studio', label: 'Live Studio Rock' },
  { id: 'cinematic_impacts', label: 'Taiko & Impacts' },
];

export const CHORD_SOUND_OPTIONS: Array<{ id: ChordSoundId; label: string; sf2Prog: number | null }> = [
  { id: 'piano', label: 'Acoustic Piano', sf2Prog: 0 },
  { id: 'rhodes', label: 'Electric Rhodes', sf2Prog: 4 },
  { id: 'nylon_guitar', label: 'Nylon Guitar', sf2Prog: 24 },
  { id: 'steel_guitar', label: 'Steel Guitar', sf2Prog: 25 },
  { id: 'clean_guitar', label: 'Clean Electric Guitar', sf2Prog: 27 },
  { id: 'rock_guitar', label: 'Overdriven Guitar', sf2Prog: 30 },
  { id: 'strings', label: 'Warm String Ensemble', sf2Prog: 48 },
  { id: 'choir', label: 'Ethereal Choir', sf2Prog: 52 },
  { id: 'brass', label: 'Brass Section', sf2Prog: 61 },
  { id: 'analog_synth', label: 'Warm Analog Synth', sf2Prog: null },
];

export const BASS_SOUND_OPTIONS: Array<{ id: BassSoundId; label: string }> = [
  { id: 'analog_saw', label: 'Analog Synth Bass' },
  { id: 'sub_808', label: 'Deep 808 Sub' },
  { id: 'acid_pluck', label: 'Acid / Funk Pluck' },
  { id: 'electric_bass', label: 'Fingered Electric Bass' },
  { id: 'rock_grit', label: 'Gritty Overdrive Bass' },
];

export const MELODY_SOUND_OPTIONS: Array<{ id: MelodyInstrumentId; label: string; sf2Prog: number | null }> = [
  { id: 'synth_lead', label: 'Bright Synth Lead', sf2Prog: null },
  { id: 'piano', label: 'Acoustic Piano', sf2Prog: 0 },
  { id: 'rhodes', label: 'Electric Rhodes', sf2Prog: 4 },
  { id: 'steel_guitar', label: 'Steel Guitar', sf2Prog: 25 },
  { id: 'nylon_guitar', label: 'Nylon Guitar', sf2Prog: 24 },
  { id: 'clean_guitar', label: 'Clean Electric Guitar', sf2Prog: 27 },
  { id: 'strings', label: 'Warm Strings', sf2Prog: 48 },
  { id: 'choir', label: 'Ethereal Choir', sf2Prog: 52 },
  { id: 'brass', label: 'Brass Lead', sf2Prog: 61 },
  { id: 'pluck_harp', label: 'Pluck Harp', sf2Prog: null },
  { id: 'glass_bell', label: 'Crystal Bell', sf2Prog: null },
];

export interface JamLayerState {
  active: boolean;
  solo: boolean;
  pattern: 0 | 1 | 2; // A, B, C
  volume: number;
}

export interface LiveMidiHit {
  id: string;
  step16: number; // 0..15
  pitch: number;
  velocity: number;
  kind: 'melody' | 'chord';
  pitches?: number[];
}

export interface JamState {
  styleLabel: string;
  bpm: number;
  key: string;
  scale: string;
  drumKit: string;
  chordSound: ChordSoundId;
  bassSound: BassSoundId;
  progressionId: string;
  energy: number; // 0..1 (Chill -> Hype)
  melodyInstrument: MelodyInstrumentId;
  layers: Record<JamLayerId, JamLayerState>;
  melodyGrid: boolean[][];
  miniBeatGrid: boolean[][];
  useMiniBeat: boolean;
  liveMidiHits: LiveMidiHit[];
}

// 3 drum patterns (16 steps)
const DRUM_PATTERNS: Array<{ kick: number[]; snare: number[]; chh: number[]; ohh: number[]; clap: number[] }> = [
  { kick: [0, 4, 8, 12], snare: [4, 12], chh: [0, 2, 4, 6, 8, 10, 12, 14], ohh: [14], clap: [4, 12] },
  { kick: [0, 3, 6, 10, 12], snare: [4, 12], chh: [0, 2, 4, 6, 8, 9, 10, 12, 14, 15], ohh: [6, 14], clap: [12] },
  { kick: [0, 6, 10], snare: [8], chh: [0, 2, 4, 6, 8, 10, 12, 14], ohh: [14], clap: [8, 15] },
];

export function getScaleNotesForBlocks(key: string, scale: string): number[] {
  const root = 60 + keyToPitchClass(key);
  const ivs = SCALES[scale] || SCALES.minor;
  const out: number[] = [];
  for (let oct = 0; oct < 3 && out.length < 8; oct++) {
    for (const iv of ivs) {
      if (out.length < 8) out.push(root + oct * 12 + iv);
    }
  }
  return out.reverse(); // row 0 = highest pitch
}

export function createStarterMelodyGrid(): boolean[][] {
  const g = Array.from({ length: 8 }, () => Array(16).fill(false));
  const coords: Array<[number, number]> = [
    [5, 0], [3, 2], [2, 4], [1, 6], [2, 8], [3, 10], [4, 12], [2, 14],
  ];
  for (const [r, c] of coords) g[r][c] = true;
  return g;
}

export function createStarterMiniBeat(): boolean[][] {
  const g = Array.from({ length: 3 }, () => Array(16).fill(false));
  [0, 4, 8, 12].forEach((s) => (g[0][s] = true));
  [4, 12].forEach((s) => (g[1][s] = true));
  [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => (g[2][s] = true));
  return g;
}

export function createDefaultJamState(): JamState {
  return {
    styleLabel: 'Custom Mix',
    bpm: 118,
    key: 'C',
    scale: 'minor',
    drumKit: 'synthpop_80s',
    chordSound: 'rhodes',
    bassSound: 'analog_saw',
    progressionId: 'emotional_minor',
    energy: 0.62,
    melodyInstrument: 'synth_lead',
    layers: {
      drums: { active: true, solo: false, pattern: 0, volume: 0.88 },
      bass: { active: true, solo: false, pattern: 0, volume: 0.82 },
      chords: { active: true, solo: false, pattern: 0, volume: 0.72 },
      arp: { active: false, solo: false, pattern: 0, volume: 0.65 },
      melody: { active: true, solo: false, pattern: 0, volume: 0.78 },
    },
    melodyGrid: createStarterMelodyGrid(),
    miniBeatGrid: createStarterMiniBeat(),
    useMiniBeat: false,
    liveMidiHits: [],
  };
}

class VirgoJamEngine {
  private isRunning = false;
  private timer: number | null = null;
  private step = 0;
  private nextStepTime = 0;
  private state: JamState = createDefaultJamState();
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  public onStep?: (step16: number, barIndex: number) => void;

  public updateState(state: JamState) {
    this.state = state;
    if (this.isRunning) {
      this.preloadKit(state.drumKit);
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
    const keys = ['kick', 'snare', 'chh', 'ohh', 'clap', 'tom', 'perc', 'crash'];
    await Promise.allSettled([
      ...keys.map((k) => audioEngine.loadAudioBuffer(`assets/samples/kits/${kit}/${k}.wav`)),
      audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2'),
    ]);
  }

  public async start(state: JamState) {
    this.state = state;
    const { ctx } = await this.ensureBus();
    await this.preloadKit(state.drumKit);

    this.isRunning = true;
    this.step = 0;
    this.nextStepTime = ctx.currentTime + 0.04;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 22);
    this.tick();
  }

  public stop() {
    this.isRunning = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.step = 0;
    this.onStep?.(-1, 0);
  }

  private tick() {
    if (!this.isRunning || !this.ctx) return;
    const stepDur = 60 / Math.max(40, this.state.bpm) / 4;
    while (this.nextStepTime < this.ctx.currentTime + 0.1) {
      const s64 = this.step % 64;
      const s16 = s64 % 16;
      const bar = Math.floor(s64 / 16);
      this.scheduleStep(s16, bar, this.nextStepTime, stepDur);
      const uiStep = s16;
      const uiBar = bar;
      const delayMs = Math.max(0, (this.nextStepTime - this.ctx.currentTime) * 1000);
      window.setTimeout(() => {
        if (this.isRunning) this.onStep?.(uiStep, uiBar);
      }, delayMs);
      this.nextStepTime += stepDur;
      this.step++;
    }
  }

  private isLayerAudible(id: JamLayerId): boolean {
    const anySolo = Object.values(this.state.layers).some((l) => l.solo);
    const l = this.state.layers[id];
    return l.active && (!anySolo || l.solo);
  }

  private getProgression(): ChordProgressionSpec {
    return (
      CHORD_PROGRESSIONS.find((p) => p.id === this.state.progressionId) ||
      CHORD_PROGRESSIONS[0]
    );
  }

  private scheduleStep(s16: number, bar: number, when: number, stepDur: number) {
    const prog = this.getProgression();
    const rootBase = 48 + keyToPitchClass(this.state.key);
    const chordRoot = rootBase + prog.roots[bar % 4];
    const chordQual = prog.qualities[bar % 4];
    const chordPitches =
      chordQual === 'min'
        ? [chordRoot, chordRoot + 3, chordRoot + 7, chordRoot + 12]
        : [chordRoot, chordRoot + 4, chordRoot + 7, chordRoot + 12];
    const energy = this.state.energy;
    const kit = this.state.drumKit;

    // 1. Drums Layer
    if (this.isLayerAudible('drums')) {
      const vol = this.state.layers.drums.volume;
      if (this.state.useMiniBeat) {
        if (this.state.miniBeatGrid[0]?.[s16]) this.fireDrum(kit, 'kick', 115 * vol, when);
        if (this.state.miniBeatGrid[1]?.[s16]) this.fireDrum(kit, 'snare', 110 * vol, when);
        if (this.state.miniBeatGrid[2]?.[s16]) this.fireDrum(kit, 'chh', 84 * vol, when);
      } else {
        const pat = DRUM_PATTERNS[this.state.layers.drums.pattern];
        if (pat.kick.includes(s16)) this.fireDrum(kit, 'kick', 116 * vol, when);
        if (energy > 0.72 && s16 === 14 && bar === 3) this.fireDrum(kit, 'kick', 98 * vol, when);
        if (pat.snare.includes(s16)) this.fireDrum(kit, 'snare', 112 * vol, when);
        if (pat.clap.includes(s16) && energy > 0.35) this.fireDrum(kit, 'clap', 84 * vol, when);
        if (pat.chh.includes(s16) || (energy > 0.78 && s16 % 2 === 1)) {
          this.fireDrum(kit, 'chh', (s16 % 4 === 0 ? 84 : 62) * vol, when);
        }
        if (pat.ohh.includes(s16) && energy > 0.45) this.fireDrum(kit, 'ohh', 78 * vol, when);
        if (bar === 0 && s16 === 0 && energy > 0.6) this.fireDrum(kit, 'crash', 72 * vol, when);
      }
    }

    // 2. Bass Layer
    if (this.isLayerAudible('bass')) {
      const pat = this.state.layers.bass.pattern;
      const vol = this.state.layers.bass.volume;
      let bassPitch = chordRoot - 12;
      while (bassPitch < 32) bassPitch += 12;
      const hit =
        pat === 0
          ? s16 % 4 === 0 || (energy > 0.6 && s16 % 2 === 0)
          : pat === 1
          ? [0, 3, 6, 8, 10, 14].includes(s16)
          : [0, 2, 4, 6, 8, 10, 12, 14].includes(s16);
      if (hit) {
        const octJump = pat === 1 && (s16 === 6 || s16 === 14) ? 12 : 0;
        this.playBassVoice(bassPitch + octJump, when, stepDur * (pat === 2 ? 1.4 : 2.3), 0.3 * vol, energy);
      }
    }

    // 3. Chords Layer
    if (this.isLayerAudible('chords')) {
      const pat = this.state.layers.chords.pattern;
      const vol = this.state.layers.chords.volume;
      const shouldHit =
        pat === 0 ? s16 === 0 : pat === 1 ? s16 === 0 || s16 === 6 || s16 === 10 : s16 % 4 === 0;
      if (shouldHit) {
        const dur = pat === 0 ? stepDur * 15 : pat === 1 ? stepDur * 4.5 : stepDur * 3.2;
        this.playChordVoices(chordPitches, when, dur, 0.22 * vol, energy);
      }
    }

    // 4. Arp / Pluck Layer
    if (this.isLayerAudible('arp')) {
      const pat = this.state.layers.arp.pattern;
      const vol = this.state.layers.arp.volume;
      const stride = pat === 2 && energy > 0.55 ? 1 : 2;
      if (s16 % stride === 0) {
        const idx = Math.floor(s16 / stride);
        const order = pat === 1 ? [3, 2, 1, 0] : [0, 1, 2, 3, 2, 1];
        const p = chordPitches[order[idx % order.length]] + 12;
        this.playSynthTone(p, when, stepDur * 1.6, 'triangle', 2200 + energy * 3200, 0.2 * vol);
      }
    }

    // 5. Melody Blocks + Live Recorded MIDI Loop Layer
    if (this.isLayerAudible('melody')) {
      const vol = this.state.layers.melody.volume;
      const scalePitches = getScaleNotesForBlocks(this.state.key, this.state.scale);
      for (let r = 0; r < 8; r++) {
        if (this.state.melodyGrid[r]?.[s16]) {
          this.playMelodyVoice(scalePitches[r], when, stepDur * 1.9, 0.26 * vol);
        }
      }
      // Replay live-recorded piano / pad MIDI hits quantized cleanly to the 16-step loop!
      for (const hit of this.state.liveMidiHits || []) {
        if (hit.step16 === s16) {
          if (hit.kind === 'chord' && hit.pitches && hit.pitches.length > 0) {
            this.playChordVoices(hit.pitches, when, stepDur * 3.5, 0.22 * vol, energy);
          } else {
            this.playMelodyVoice(hit.pitch, when, stepDur * 2.2, 0.28 * vol * (hit.velocity / 127));
          }
        }
      }
    }
  }

  public async fireDrum(kit: string, sampleKey: string, velocity = 110, when?: number) {
    const { ctx, out } = await this.ensureBus();
    const t = when ?? ctx.currentTime + 0.005;
    const buf =
      (await audioEngine.loadAudioBuffer(`assets/samples/kits/${kit}/${sampleKey}.wav`)) ||
      (await audioEngine.loadAudioBuffer(`assets/samples/kits/synthpop_80s/${sampleKey}.wav`));
    const safeT = Math.max(ctx.currentTime + 0.002, t);
    if (!buf) {
      // Built-in Web Audio synth drum fallback so Play Mode drums ALWAYS produce sound immediately!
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
    if (sampleKey === 'kick' || sampleKey === 'tom') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(sampleKey === 'kick' ? 145 : 190, t);
      osc.frequency.exponentialRampToValueAtTime(sampleKey === 'kick' ? 42 : 75, t + 0.14);
      g.gain.setValueAtTime(gainLvl, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.25);
      return;
    }
    // Noise burst for snare / clap / hi-hat / crash
    const dur = sampleKey === 'ohh' || sampleKey === 'crash' ? 0.28 : sampleKey === 'chh' ? 0.06 : 0.16;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const filt = ctx.createBiquadFilter();
    filt.type = sampleKey === 'chh' || sampleKey === 'ohh' || sampleKey === 'crash' ? 'highpass' : 'bandpass';
    filt.frequency.setValueAtTime(sampleKey === 'chh' || sampleKey === 'ohh' ? 6500 : 1800, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainLvl * (sampleKey === 'chh' ? 0.45 : 0.75), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(out);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  public async triggerPad(padIndex: number) {
    const { ctx } = await this.ensureBus();
    const now = ctx.currentTime + 0.004;
    const prog = this.getProgression();
    const rootBase = 48 + keyToPitchClass(this.state.key);
    const scalePitches = getScaleNotesForBlocks(this.state.key, this.state.scale);

    if (padIndex >= 0 && padIndex <= 3) {
      const cr = rootBase + prog.roots[padIndex];
      const q = prog.qualities[padIndex];
      const notes = q === 'min' ? [cr, cr + 3, cr + 7, cr + 12] : [cr, cr + 4, cr + 7, cr + 12];
      this.playChordVoices(notes, now, 0.9, 0.24, this.state.energy);
      return;
    }
    if (padIndex >= 4 && padIndex <= 7) {
      const pick = [7, 5, 3, 0][padIndex - 4];
      this.playMelodyVoice(scalePitches[pick], now, 0.52, 0.34);
      return;
    }
    if (padIndex === 8) {
      this.playBassVoice(rootBase - 12, now, 0.45, 0.34, this.state.energy);
    } else if (padIndex === 9) {
      this.playBassVoice(rootBase - 5, now, 0.45, 0.34, this.state.energy);
    } else if (padIndex === 10) {
      [scalePitches[6], scalePitches[4], scalePitches[2], scalePitches[0]].forEach((p, idx) => {
        this.playSynthTone(p, now + idx * 0.07, 0.25, 'triangle', 4800, 0.24);
      });
    } else if (padIndex === 11) {
      this.playSynthTone(scalePitches[0] + 12, now, 0.65, 'sine', 6000, 0.28);
    } else {
      const keys = ['kick', 'snare', 'chh', 'clap'];
      await this.fireDrum(this.state.drumKit, keys[padIndex - 12] || 'kick', 118, now);
    }
  }

  private async playBassVoice(pitch: number, when: number, durSec: number, gainVal: number, energy: number) {
    const { ctx, out } = await this.ensureBus();
    if (this.state.bassSound === 'electric_bass') {
      const sf2 = await audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2');
      if (sf2) {
        sf2.triggerNote(ctx, out, 0, 33, pitch, Math.min(125, Math.round(gainVal * 360)), when, durSec);
        return;
      }
    }
    if (this.state.bassSound === 'sub_808') {
      this.playSynthTone(pitch, when, durSec * 1.4, 'sine', 380 + energy * 450, gainVal * 1.15);
    } else if (this.state.bassSound === 'acid_pluck') {
      this.playSynthTone(pitch, when, durSec * 0.7, 'sawtooth', 900 + energy * 2600, gainVal, 5.5);
    } else if (this.state.bassSound === 'rock_grit') {
      this.playSynthTone(pitch, when, durSec, 'square', 1100 + energy * 1800, gainVal * 0.85, 2.5);
    } else {
      this.playSynthTone(pitch, when, durSec, 'sawtooth', 320 + energy * 1400, gainVal);
    }
  }

  public async playMelodyVoice(pitch: number, when?: number, durSec = 0.38, gainVal = 0.26) {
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
      this.playSynthTone(pitch, t, durSec * 1.5, 'sine', 7500, gainVal * 0.9);
      this.playSynthTone(pitch + 19, t, durSec * 0.6, 'sine', 9000, gainVal * 0.3);
      return;
    }
    const wave: OscillatorType = this.state.melodyInstrument === 'pluck_harp' ? 'triangle' : 'sawtooth';
    this.playSynthTone(pitch, t, durSec, wave, this.state.melodyInstrument === 'pluck_harp' ? 2800 : 3800, gainVal);
  }

  private async playChordVoices(
    pitches: number[],
    when: number,
    durSec: number,
    gainVal: number,
    energy: number
  ) {
    const { ctx, out } = await this.ensureBus();
    const meta = CHORD_SOUND_OPTIONS.find((c) => c.id === this.state.chordSound);
    if (meta && meta.sf2Prog !== null) {
      const sf2 = await audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2');
      if (sf2) {
        for (const p of pitches) {
          sf2.triggerNote(ctx, out, 0, meta.sf2Prog, p, Math.round(75 + energy * 35), when, durSec);
        }
        return;
      }
    }
    for (const p of pitches) {
      this.playSynthTone(p, when, durSec, 'sawtooth', 1400 + energy * 2600, gainVal / pitches.length);
    }
  }

  private playSynthTone(
    pitch: number,
    when: number,
    durSec: number,
    type: OscillatorType,
    cutoffHz: number,
    gainVal: number,
    qVal = 1.6
  ) {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const freq = 440 * Math.pow(2, (pitch - 69) / 12);

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, when);

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(Math.min(14000, cutoffHz * 1.4), when);
    filt.frequency.exponentialRampToValueAtTime(Math.max(180, cutoffHz * 0.55), when + durSec);
    filt.Q.value = qVal;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0005, when);
    env.gain.linearRampToValueAtTime(gainVal, when + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0005, when + Math.max(0.05, durSec));

    osc.connect(filt);
    filt.connect(env);
    env.connect(this.masterGain);

    osc.start(when);
    osc.stop(when + durSec + 0.04);
  }
}

export const jamEngine = new VirgoJamEngine();
