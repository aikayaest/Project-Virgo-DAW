// Virgo Studio — Play Mode Mini-DAW Sandbox Engine
// Multi-track, multi-bar (1, 2, 4, or 8 bars) real MIDI Roll & Drum Roll sandbox.
// Every melodic track holds real editable MIDI notes (draw, resize, erase, chord-drop, live-record).

import { audioEngine } from './AudioEngine';
import { keyToPitchClass, NOTE_NAMES, SCALES } from './musicTheory';

export type SandboxInstrumentId =
  | 'piano'
  | 'rhodes'
  | 'nylon_guitar'
  | 'steel_guitar'
  | 'clean_guitar'
  | 'strings'
  | 'choir'
  | 'brass'
  | 'analog_synth'
  | 'synth_lead'
  | 'electric_bass'
  | 'analog_bass'
  | 'sub_808'
  | 'pluck_harp'
  | 'glass_bell';

export const SANDBOX_INSTRUMENTS: Array<{
  id: SandboxInstrumentId;
  label: string;
  sf2Prog: number | null;
  role: 'melodic' | 'bass';
}> = [
  { id: 'piano', label: 'Acoustic Piano', sf2Prog: 0, role: 'melodic' },
  { id: 'rhodes', label: 'Electric Piano (Rhodes)', sf2Prog: 4, role: 'melodic' },
  { id: 'nylon_guitar', label: 'Nylon Guitar', sf2Prog: 24, role: 'melodic' },
  { id: 'steel_guitar', label: 'Steel Guitar', sf2Prog: 25, role: 'melodic' },
  { id: 'clean_guitar', label: 'Clean Electric Guitar', sf2Prog: 27, role: 'melodic' },
  { id: 'strings', label: 'String Ensemble', sf2Prog: 48, role: 'melodic' },
  { id: 'choir', label: 'Vocal Pad / Choir', sf2Prog: 52, role: 'melodic' },
  { id: 'brass', label: 'Brass Section', sf2Prog: 61, role: 'melodic' },
  { id: 'analog_synth', label: 'Warm Analog Synth', sf2Prog: null, role: 'melodic' },
  { id: 'synth_lead', label: 'Bright Synth Lead', sf2Prog: null, role: 'melodic' },
  { id: 'pluck_harp', label: 'Plucked Harp', sf2Prog: null, role: 'melodic' },
  { id: 'glass_bell', label: 'Bell / Celesta', sf2Prog: null, role: 'melodic' },
  { id: 'electric_bass', label: 'Fingered Electric Bass', sf2Prog: 33, role: 'bass' },
  { id: 'analog_bass', label: 'Analog Synth Bass', sf2Prog: null, role: 'bass' },
  { id: 'sub_808', label: 'Deep 808 Sub', sf2Prog: null, role: 'bass' },
];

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

export interface DiatonicChord {
  degreeIndex: number;
  roman: string;
  name: string;
  quality: 'maj' | 'min' | 'dim';
  rootPc: number;
  pitches: number[];
  feelEn: string;
  feelTr: string;
}

export interface SandboxMidiNote {
  id: string;
  step: number; // 0 .. (bars * 16 - 1)
  durationSteps: number; // >= 1
  pitch: number; // MIDI 24..96
  velocity: number; // 1..127
}

export interface SandboxTrack {
  id: string;
  name: string;
  kind: 'midi' | 'drums';
  color: string;
  instrument: SandboxInstrumentId;
  drumKit: string;
  mute: boolean;
  solo: boolean;
  volume: number; // 0..1
  notes: SandboxMidiNote[];
  drumGrid: boolean[][]; // 4 lanes (Kick, Snare, Hi-Hat, Clap) x (bars * 16)
}

export interface SandboxProject {
  bpm: number;
  key: string;
  scale: string;
  bars: 1 | 2 | 4 | 8;
  tracks: SandboxTrack[];
}

export function getDiatonicChords(key: string, scale: string): DiatonicChord[] {
  const rootPc = keyToPitchClass(key);
  const rawScale = SCALES[scale] || SCALES.minor;
  const degs = rawScale.length >= 7 ? rawScale.slice(0, 7) : [...rawScale, ...rawScale.map((x) => x + 12)].slice(0, 7);
  const isMinorLike = scale.includes('minor') || scale === 'dorian' || scale === 'phrygian' || scale === 'aeolian';

  const feelsEn = isMinorLike
    ? ['Home / Root', 'Tense / Passing', 'Bright Lift', 'Deep / Emotional', 'Dramatic Pull', 'Warm / Hopeful', 'Open Resolve']
    : ['Home / Tonic', 'Gentle Move', 'Dreamy / Soft', 'Warm / Uplifting', 'Strong Pull', 'Emotional', 'Leading Tension'];
  const feelsTr = isMinorLike
    ? ['Ana Merkez', 'Gerilimli Geçiş', 'Aydınlık Açılım', 'Derin / Duygusal', 'Dramatik Çekim', 'Sıcak / Umutlu', 'Açık Çözülüm']
    : ['Ana Merkez', 'Yumuşak Geçiş', 'Hafif / Düşsel', 'Sıcak / Yükselen', 'Güçlü Çekim', 'Duygusal', 'Çözülme Gerilimi'];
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
      pitches: [r, r + thirdSemi, r + fifthSemi],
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
      [0, 8, 10].forEach((s) => (g[0][off + s] = true));
      [4, 12].forEach((s) => (g[1][off + s] = true));
      [0, 2, 4, 6, 8, 10, 12, 14].forEach((s) => (g[2][off + s] = true));
    }
  }
  return g;
}

export function resizeSandboxBars(proj: SandboxProject, newBars: 1 | 2 | 4 | 8): SandboxProject {
  const oldSteps = proj.bars * 16;
  const newSteps = newBars * 16;
  const tracks = proj.tracks.map((t) => {
    if (t.kind === 'drums') {
      const drumGrid = t.drumGrid.map((row) =>
        Array.from({ length: newSteps }, (_, s) => row[s % Math.max(1, oldSteps)] ?? false)
      );
      return { ...t, drumGrid };
    }
    return { ...t, notes: t.notes.filter((n) => n.step < newSteps) };
  });
  return { ...proj, bars: newBars, tracks };
}

export function createDefaultSandboxProject(): SandboxProject {
  const bars: 4 = 4;
  const chords = getDiatonicChords('C', 'minor');
  const starterProg = [0, 5, 2, 6]; // Cm - Ab - Eb - Bb

  const chordNotes: SandboxMidiNote[] = [];
  const bassNotes: SandboxMidiNote[] = [];
  starterProg.forEach((deg, bar) => {
    const ch = chords[deg];
    if (!ch) return;
    ch.pitches.forEach((p) => {
      chordNotes.push({
        id: `n_${Math.random().toString(16).slice(2, 8)}`,
        step: bar * 16,
        durationSteps: 15,
        pitch: p,
        velocity: 92,
      });
    });
    let bp = ch.pitches[0] - 12;
    while (bp < 33) bp += 12;
    [0, 8].forEach((off) => {
      bassNotes.push({
        id: `n_${Math.random().toString(16).slice(2, 8)}`,
        step: bar * 16 + off,
        durationSteps: 7,
        pitch: bp,
        velocity: 104,
      });
    });
  });

  return {
    bpm: 112,
    key: 'C',
    scale: 'minor',
    bars,
    tracks: [
      {
        id: 'sb_drums',
        name: 'Drums',
        kind: 'drums',
        color: '#4ade80',
        instrument: 'piano',
        drumKit: 'rock_studio',
        mute: false,
        solo: false,
        volume: 0.85,
        notes: [],
        drumGrid: createDrumGrid(bars, 'pop'),
      },
      {
        id: 'sb_chords',
        name: 'Chords',
        kind: 'midi',
        color: '#c084fc',
        instrument: 'piano',
        drumKit: 'rock_studio',
        mute: false,
        solo: false,
        volume: 0.72,
        notes: chordNotes,
        drumGrid: [],
      },
      {
        id: 'sb_bass',
        name: 'Bass',
        kind: 'midi',
        color: '#facc15',
        instrument: 'electric_bass',
        drumKit: 'rock_studio',
        mute: false,
        solo: false,
        volume: 0.82,
        notes: bassNotes,
        drumGrid: [],
      },
      {
        id: 'sb_melody',
        name: 'Melody',
        kind: 'midi',
        color: '#38bdf8',
        instrument: 'rhodes',
        drumKit: 'rock_studio',
        mute: false,
        solo: false,
        volume: 0.85,
        notes: [],
        drumGrid: [],
      },
    ],
  };
}

class VirgoSandboxEngine {
  private isRunning = false;
  private timer: number | null = null;
  private step = 0;
  private nextStepTime = 0;
  private proj: SandboxProject = createDefaultSandboxProject();
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterVolume = 0.85;
  private pendingStepTimers = new Set<number>();

  public onStep?: (globalStep: number) => void;

  public updateProject(proj: SandboxProject) {
    this.proj = proj;
  }

  public setMasterVolume(vol: number) {
    const clamped = Math.max(0, Math.min(1.5, Number.isFinite(vol) ? vol : 0.85));
    this.masterVolume = clamped;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.015);
    }
  }

  private async ensureBus(): Promise<{ ctx: AudioContext; out: GainNode }> {
    const ctx = await audioEngine.ensureContext();
    this.ctx = ctx;
    if (!this.masterGain || this.masterGain.context !== ctx) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.masterGain.connect(ctx.destination);
    }
    return { ctx, out: this.masterGain };
  }

  private async preloadAssets(proj: SandboxProject) {
    const kits = Array.from(new Set(proj.tracks.filter((t) => t.kind === 'drums').map((t) => t.drumKit)));
    const jobs: Promise<any>[] = [audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2')];
    for (const kit of kits) {
      for (const k of ['kick', 'snare', 'chh', 'clap']) {
        jobs.push(audioEngine.loadAudioBuffer(`assets/samples/kits/${kit}/${k}.wav`));
      }
    }
    await Promise.allSettled(jobs);
  }

  public async start(proj: SandboxProject, startStep = 0) {
    this.proj = proj;
    const { ctx } = await this.ensureBus();
    await this.preloadAssets(proj);
    this.isRunning = true;
    this.step = startStep % (proj.bars * 16);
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
    for (const id of this.pendingStepTimers) {
      window.clearTimeout(id);
    }
    this.pendingStepTimers.clear();
    if (this.masterGain && this.ctx) {
      // Smoothly ramp to silence and reconnect gain on next start
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
      window.setTimeout(() => {
        if (!this.isRunning && this.masterGain && this.ctx) {
          this.masterGain.gain.setValueAtTime(this.masterVolume, this.ctx.currentTime);
        }
      }, 60);
    }
    this.step = 0;
    this.onStep?.(-1);
  }

  private tick() {
    if (!this.isRunning || !this.ctx) return;
    const totalSteps = Math.max(16, this.proj.bars * 16);
    const stepDur = 60 / Math.max(40, this.proj.bpm) / 4;
    while (this.nextStepTime < this.ctx.currentTime + 0.1) {
      const globalStep = this.step % totalSteps;
      this.scheduleStep(globalStep, this.nextStepTime, stepDur);
      const uiStep = globalStep;
      const delayMs = Math.max(0, (this.nextStepTime - this.ctx.currentTime) * 1000);
      const tid = window.setTimeout(() => {
        this.pendingStepTimers.delete(tid);
        if (this.isRunning) this.onStep?.(uiStep);
      }, delayMs);
      this.pendingStepTimers.add(tid);
      this.nextStepTime += stepDur;
      this.step++;
    }
  }

  private scheduleStep(globalStep: number, when: number, stepDur: number) {
    const anySolo = this.proj.tracks.some((t) => t.solo);
    for (const trk of this.proj.tracks) {
      if (trk.mute || (anySolo && !trk.solo)) continue;
      if (trk.kind === 'drums') {
        const keys = ['kick', 'snare', 'chh', 'clap'];
        const vels = [118, 110, 82, 96];
        for (let lane = 0; lane < 4; lane++) {
          if (trk.drumGrid[lane]?.[globalStep]) {
            void this.fireDrum(trk.drumKit, keys[lane], vels[lane] * trk.volume, when);
          }
        }
      } else {
        for (const n of trk.notes) {
          if (n.step === globalStep) {
            void this.playInstrumentNote(
              trk.instrument,
              n.pitch,
              when,
              stepDur * Math.max(0.85, n.durationSteps * 0.96),
              0.28 * trk.volume * (n.velocity / 127)
            );
          }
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

  public async playInstrumentNote(
    instrument: SandboxInstrumentId,
    pitch: number,
    when?: number,
    durSec = 0.48,
    gainVal = 0.3
  ) {
    const { ctx, out } = await this.ensureBus();
    const t = Math.max(ctx.currentTime + 0.002, when ?? ctx.currentTime + 0.004);
    const meta = SANDBOX_INSTRUMENTS.find((i) => i.id === instrument);

    if (meta && meta.sf2Prog !== null) {
      const sf2 = await audioEngine.loadSF2('assets/soundfonts/AetherStudio_GM_Starter.sf2');
      if (sf2) {
        sf2.triggerNote(ctx, out, 0, meta.sf2Prog, pitch, Math.min(125, Math.round(gainVal * 340)), t, durSec);
        return;
      }
    }

    if (instrument === 'sub_808') {
      this.playSynthTone(pitch, t, durSec * 1.2, 'sine', 420, gainVal * 1.1);
    } else if (instrument === 'analog_bass') {
      this.playSynthTone(pitch, t, durSec, 'sawtooth', 780, gainVal);
    } else if (instrument === 'glass_bell') {
      this.playSynthTone(pitch, t, durSec * 1.35, 'sine', 7200, gainVal * 0.85);
    } else if (instrument === 'pluck_harp') {
      this.playSynthTone(pitch, t, durSec, 'triangle', 2600, gainVal);
    } else {
      this.playSynthTone(pitch, t, durSec, 'sawtooth', instrument === 'synth_lead' ? 3600 : 2100, gainVal * 0.85);
    }
  }

  private playSynthTone(
    pitch: number,
    when: number,
    durSec: number,
    wave: OscillatorType,
    cutoffHz: number,
    gainVal: number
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

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(Math.max(0.01, gainVal), t + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.06, durSec));

    osc.connect(filter);
    filter.connect(env);
    env.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + Math.max(0.08, durSec) + 0.02);
  }
}

export const jamEngine = new VirgoSandboxEngine();
