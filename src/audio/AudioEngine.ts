import { ProjectState, Track } from '../types/daw';
import { buildFXChain, BuiltFXChain, createReverbIR } from './FXChain';
import { WebSF2Font } from './SF2Parser';
import { virgoBridge } from '../ipc/virgoBridge';

export interface CapturedMidiNote {
  pitch: number;
  velocity: number;
  timeMs: number;
  durationSec: number;
  trackId: string;
}

export interface MeterSnapshot {
  masterPeakL: number;
  masterPeakR: number;
  masterRmsL: number;
  masterRmsR: number;
  masterLufs: number;
  correlation: number;
  trackPeaks: Record<string, number>;
  cpuLoadPct: number;
}

interface TrackAudioGraph {
  id: string;
  inputGain: GainNode;
  synthWorklet: AudioWorkletNode | null;
  fxChain: BuiltFXChain;
  fxSignature: string;
  fader: GainNode;
  panner: StereoPannerNode;
  revSend: GainNode;
  delSend: GainNode;
  analyser: AnalyserNode;
  analyserBuf: Float32Array<ArrayBuffer>;
}

const MIDI_NOTE_TO_DRUM: Record<number, string> = {
  35: 'kick', 36: 'kick', 37: 'clap', 38: 'snare', 39: 'clap', 40: 'snare',
  41: 'tom', 42: 'chh', 43: 'tom', 44: 'chh', 45: 'tom', 46: 'ohh',
  47: 'tom', 48: 'perc', 49: 'crash', 50: 'perc', 51: 'crash',
};

function encodeWav16(left: Float32Array, right: Float32Array, sampleRate: number): Blob {
  const numFrames = left.length;
  const buffer = new ArrayBuffer(44 + numFrames * 4);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numFrames * 4, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numFrames * 4, true);
  let pos = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(pos, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(pos + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    pos += 4;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

class VirgoAudioEngine {
  private ctx: AudioContext | null = null;
  private workletsLoaded = false;
  private project: ProjectState | null = null;

  private masterBus: GainNode | null = null;
  private masterVolumeNode: GainNode | null = null;
  private masterFX: BuiltFXChain | null = null;
  private masterFXSig = '';
  private meterNode: AudioWorkletNode | null = null;

  private revSendBus: GainNode | null = null;
  private revConvolver: ConvolverNode | null = null;
  private delSendBus: GainNode | null = null;
  private delNode: DelayNode | null = null;
  private delFeedback: GainNode | null = null;
  private delFilter: BiquadFilterNode | null = null;

  private trackGraphs = new Map<string, TrackAudioGraph>();
  private audioBufferCache = new Map<string, AudioBuffer>();
  private reversedBufferCache = new Map<string, AudioBuffer>();
  private previewSource: AudioBufferSourceNode | null = null;
  private sf2Cache = new Map<string, WebSF2Font>();
  private activeVoices = new Set<{ src: AudioBufferSourceNode; env?: GainNode }>();
  // Retrospective MIDI capture ring buffer (last ~30 seconds of live auditioned / QWERTY / piano-key notes)
  private recentLiveNotes: CapturedMidiNote[] = [];

  // Transport state
  private isPlaying = false;
  private isRecording = false;
  private playheadBeat = 0;
  private lastTickTime = 0;
  private scheduledUntilBeat = 0;
  private schedulerTimer: number | null = null;
  private scheduledClipKeys = new Set<string>();
  private countInRemainingBeats = 0;

  // Mic Recording & Audio I/O Preferences
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private recWorklet: AudioWorkletNode | null = null;
  private recChunksL: Float32Array[] = [];
  private recChunksR: Float32Array[] = [];
  private recStartBeat = 0;
  private recTrackId: string | null = null;
  private outputDeviceId: string = (() => {
    try {
      return localStorage.getItem('virgo_audio_output_id') || 'default';
    } catch {
      return 'default';
    }
  })();
  private inputDeviceId: string = (() => {
    try {
      return localStorage.getItem('virgo_audio_input_id') || 'default';
    } catch {
      return 'default';
    }
  })();
  private latencyHint: AudioContextLatencyCategory = (() => {
    try {
      const v = localStorage.getItem('virgo_audio_latency_hint');
      return v === 'balanced' || v === 'playback' ? v : 'interactive';
    } catch {
      return 'interactive';
    }
  })();
  private micRawMode: boolean = (() => {
    try {
      return localStorage.getItem('virgo_mic_raw_mode') !== 'off';
    } catch {
      return true;
    }
  })();

  // Callbacks
  public onPlayhead?: (beat: number, countInBeats: number) => void;
  public onMeter?: (snapshot: MeterSnapshot) => void;

  private latestMeter: MeterSnapshot = {
    masterPeakL: 0,
    masterPeakR: 0,
    masterRmsL: 0,
    masterRmsR: 0,
    masterLufs: -70,
    correlation: 1,
    trackPeaks: {},
    cpuLoadPct: 4,
  };

  public async ensureContext(): Promise<AudioContext> {
    if (this.ctx && this.ctx.state === 'closed') {
      this.ctx = null;
      this.workletsLoaded = false;
      this.masterBus = null;
      this.masterVolumeNode = null;
      this.masterFX = null;
      this.masterFXSig = '';
      this.trackGraphs.clear();
    }
    if (!this.ctx) {
      // Use OS native hardware sample rate so Windows USB / Realtek / WASAPI outputs never glitch
      this.ctx = new AudioContext({ latencyHint: this.latencyHint });
      if (this.outputDeviceId && this.outputDeviceId !== 'default') {
        try {
          const sinkFn = (this.ctx as any).setSinkId;
          if (typeof sinkFn === 'function') {
            await sinkFn.call(this.ctx, this.outputDeviceId);
          }
        } catch (err) {
          console.warn('Could not apply saved output device, using system default:', err);
        }
      }
    }
    if (this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {
        // ignore resume race; will retry on next user gesture
      }
    }
    if (!this.workletsLoaded) {
      try {
        await Promise.all([
          this.ctx.audioWorklet.addModule('./worklets/synth-worklet.js'),
          this.ctx.audioWorklet.addModule('./worklets/meter-worklet.js'),
          this.ctx.audioWorklet.addModule('./worklets/recorder-worklet.js'),
        ]);
        this.workletsLoaded = true;
      } catch (err) {
        console.warn('AudioWorklet load warning:', err);
      }
      this.initMasterGraph();
    }
    return this.ctx;
  }

  private initMasterGraph() {
    if (!this.ctx || this.masterBus) return;
    const ctx = this.ctx;

    this.masterBus = ctx.createGain();
    this.masterVolumeNode = ctx.createGain();
    this.masterVolumeNode.gain.value = 0.85;

    // Reverb Send/Return
    this.revSendBus = ctx.createGain();
    this.revConvolver = ctx.createConvolver();
    this.revConvolver.buffer = createReverbIR(ctx, 'hall', 2.4, 0.45);
    const revReturn = ctx.createGain();
    revReturn.gain.value = 0.55;
    this.revSendBus.connect(this.revConvolver);
    this.revConvolver.connect(revReturn);
    revReturn.connect(this.masterBus);

    // Delay Send/Return
    this.delSendBus = ctx.createGain();
    this.delNode = ctx.createDelay(2.5);
    this.delNode.delayTime.value = 0.375;
    this.delFeedback = ctx.createGain();
    this.delFeedback.gain.value = 0.36;
    this.delFilter = ctx.createBiquadFilter();
    this.delFilter.type = 'lowpass';
    this.delFilter.frequency.value = 3800;
    const delReturn = ctx.createGain();
    delReturn.gain.value = 0.5;
    this.delSendBus.connect(this.delNode);
    this.delNode.connect(this.delFilter);
    this.delFilter.connect(this.delFeedback);
    this.delFeedback.connect(this.delNode);
    this.delFilter.connect(delReturn);
    delReturn.connect(this.masterBus);

    if (this.workletsLoaded) {
      try {
        this.meterNode = new AudioWorkletNode(ctx, 'aether-meter-processor');
        this.meterNode.port.onmessage = (e) => {
          const d = e.data;
          const trackPeaks: Record<string, number> = {};
          for (const [tid, g] of this.trackGraphs.entries()) {
            g.analyser.getFloatTimeDomainData(g.analyserBuf);
            let pk = 0;
            for (let i = 0; i < g.analyserBuf.length; i += 4) {
              const a = Math.abs(g.analyserBuf[i]);
              if (a > pk) pk = a;
            }
            trackPeaks[tid] = pk;
          }
          this.latestMeter = {
            masterPeakL: d.peakL,
            masterPeakR: d.peakR,
            masterRmsL: d.rmsL,
            masterRmsR: d.rmsR,
            masterLufs: d.lufs,
            correlation: d.correlation,
            trackPeaks,
            cpuLoadPct: Math.min(95, Math.round(6 + this.trackGraphs.size * 2.2 + (this.isPlaying ? 5 : 0))),
          };
          this.onMeter?.(this.latestMeter);
        };
      } catch {
        this.meterNode = null;
      }
    }

    this.masterBus.connect(this.masterVolumeNode);
    // ALWAYS connect masterVolumeNode directly to hardware speakers!
    this.masterVolumeNode.connect(ctx.destination);
    // Tap meterNode in parallel into a silent sink so metering can NEVER mute speaker output
    if (this.meterNode) {
      const meterSink = ctx.createGain();
      meterSink.gain.value = 0;
      this.masterVolumeNode.connect(this.meterNode);
      this.meterNode.connect(meterSink);
      meterSink.connect(ctx.destination);
    }
  }

  public syncProject(project: ProjectState) {
    this.project = project;
    // When running in Tauri desktop mode, native pure-Rust WASAPI (`virgo-engine` + `GraphRenderer`)
    // drives all playback & metering. Skipping Web Audio graph construction avoids redundant
    // AudioWorklet allocation and prevents Chromium from re-fetching/decoding WAV & SF2 files.
    if (virgoBridge.isDesktop()) return;
    if (!this.ctx || !this.masterBus || !this.masterVolumeNode) return;

    const now = this.ctx.currentTime;
    this.masterVolumeNode.gain.setTargetAtTime(project.transport.master_volume, now, 0.015);

    // Sync Master FX chain if changed
    const mSig = JSON.stringify(project.master_fx) + '@' + project.transport.bpm;
    if (mSig !== this.masterFXSig) {
      this.masterFXSig = mSig;
      try {
        this.masterBus.disconnect();
      } catch {
        // ignore
      }
      this.masterFX?.dispose();
      this.masterFX = buildFXChain(this.ctx, project.master_fx, project.transport.bpm);
      this.masterBus.connect(this.masterFX.input);
      this.masterFX.output.connect(this.masterVolumeNode);
    }

    // Update delay send tempo
    if (this.delNode) {
      const secPerBeat = 60 / Math.max(20, project.transport.bpm);
      this.delNode.delayTime.setTargetAtTime(Math.min(2.0, secPerBeat * 0.75), now, 0.02);
    }

    const anySolo = project.tracks.some((t) => t.solo);
    const keepIds = new Set(project.tracks.map((t) => t.id));

    for (const [tid, g] of this.trackGraphs.entries()) {
      if (!keepIds.has(tid)) {
        g.fxChain.dispose();
        try {
          g.synthWorklet?.disconnect();
          g.fader.disconnect();
          g.panner.disconnect();
          g.revSend.disconnect();
          g.delSend.disconnect();
        } catch {
          // ignore
        }
        this.trackGraphs.delete(tid);
      }
    }

    for (const trk of project.tracks) {
      const g = this.ensureTrackGraph(trk);
      const audible = !trk.mute && (!anySolo || trk.solo);
      g.fader.gain.setTargetAtTime(audible ? trk.volume : 0.0, now, 0.012);
      g.panner.pan.setTargetAtTime(trk.pan, now, 0.012);
      g.revSend.gain.setTargetAtTime(audible ? trk.send_reverb : 0.0, now, 0.015);
      g.delSend.gain.setTargetAtTime(audible ? trk.send_delay : 0.0, now, 0.015);

      if (g.synthWorklet && trk.instrument.engine === 'synth') {
        g.synthWorklet.port.postMessage({ type: 'params', params: trk.instrument.synth });
      }

      const fxSig = JSON.stringify(trk.fx) + '@' + project.transport.bpm;
      if (fxSig !== g.fxSignature) {
        g.fxSignature = fxSig;
        try {
          g.inputGain.disconnect();
        } catch {
          // ignore
        }
        g.fxChain.dispose();
        g.fxChain = buildFXChain(this.ctx, trk.fx, project.transport.bpm);
        g.inputGain.connect(g.fxChain.input);
        g.fxChain.output.connect(g.fader);
      }

      // Preload assets lazily in background
      if (trk.instrument.engine === 'drums') {
        this.preloadDrumKit(trk.instrument.drum_kit);
      } else if (trk.instrument.engine === 'sf2' && trk.instrument.sf2_path) {
        this.loadSF2(trk.instrument.sf2_path);
      } else if (trk.instrument.engine === 'sampler' && trk.instrument.sample_path) {
        this.loadAudioBuffer(trk.instrument.sample_path);
      }
      for (const c of trk.clips) {
        if (c.type === 'audio') {
          const p = c.use_processed && c.processed_audio_path ? c.processed_audio_path : c.raw_audio_path;
          if (p) this.loadAudioBuffer(p);
        }
      }
    }
  }

  private ensureTrackGraph(trk: Track): TrackAudioGraph {
    const existing = this.trackGraphs.get(trk.id);
    if (existing) return existing;
    const ctx = this.ctx!;

    const inputGain = ctx.createGain();
    let synthWorklet: AudioWorkletNode | null = null;
    if (this.workletsLoaded) {
      try {
        synthWorklet = new AudioWorkletNode(ctx, 'aether-synth-processor', {
          outputChannelCount: [2],
        });
        synthWorklet.connect(inputGain);
        synthWorklet.port.postMessage({ type: 'params', params: trk.instrument.synth });
      } catch {
        synthWorklet = null;
      }
    }

    const bpm = this.project?.transport.bpm ?? 120;
    const fxChain = buildFXChain(ctx, trk.fx, bpm);
    const fader = ctx.createGain();
    const panner = ctx.createStereoPanner();
    const revSend = ctx.createGain();
    const delSend = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;

    inputGain.connect(fxChain.input);
    fxChain.output.connect(fader);
    fader.connect(panner);
    panner.connect(analyser);
    panner.connect(this.masterBus!);
    panner.connect(revSend);
    revSend.connect(this.revSendBus!);
    panner.connect(delSend);
    delSend.connect(this.delSendBus!);

    const graph: TrackAudioGraph = {
      id: trk.id,
      inputGain,
      synthWorklet,
      fxChain,
      fxSignature: JSON.stringify(trk.fx) + '@' + bpm,
      fader,
      panner,
      revSend,
      delSend,
      analyser,
      analyserBuf: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
    };
    this.trackGraphs.set(trk.id, graph);
    return graph;
  }

  public async loadAudioBuffer(relOrAbsPath: string, forceReload = false): Promise<AudioBuffer | null> {
    if (!forceReload && this.audioBufferCache.has(relOrAbsPath)) {
      return this.audioBufferCache.get(relOrAbsPath)!;
    }
    const ctx = await this.ensureContext();
    try {
      const arr = await virgoBridge.readAudioAsset(relOrAbsPath);
      const decoded = await ctx.decodeAudioData(arr.slice(0));
      this.audioBufferCache.set(relOrAbsPath, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  public clearProjectAudioCache() {
    this.audioBufferCache.clear();
    this.reversedBufferCache.clear();
  }

  public invalidateAudioCache(path?: string | null) {
    if (path) {
      this.audioBufferCache.delete(path);
      this.reversedBufferCache.delete(path);
    }
  }

  private getReversedBuffer(path: string, src: AudioBuffer): AudioBuffer {
    const cached = this.reversedBufferCache.get(path);
    if (cached) return cached;
    if (!this.ctx) return src;
    const rev = this.ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const inp = src.getChannelData(ch);
      const out = rev.getChannelData(ch);
      for (let i = 0, j = inp.length - 1; i < inp.length; i++, j--) {
        out[i] = inp[j];
      }
    }
    this.reversedBufferCache.set(path, rev);
    return rev;
  }

  public async previewAudioPath(relOrAbsPath: string) {
    const ctx = await this.ensureContext();
    if (ctx.state === 'suspended') await ctx.resume();
    if (this.previewSource) {
      try {
        this.previewSource.stop();
      } catch {
        // ignore
      }
      this.previewSource = null;
    }
    const buf = await this.loadAudioBuffer(relOrAbsPath);
    if (!buf || !this.masterVolumeNode) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = 0.85;
    src.connect(g);
    g.connect(this.masterVolumeNode);
    this.previewSource = src;
    src.onended = () => {
      if (this.previewSource === src) this.previewSource = null;
    };
    src.start();
  }

  private preloadDrumKit(kit: string) {
    const keys = ['kick', 'snare', 'chh', 'ohh', 'clap', 'tom', 'perc', 'crash'];
    for (const k of keys) {
      const p = `assets/samples/kits/${kit}/${k}.wav`;
      if (!this.audioBufferCache.has(p)) {
        this.loadAudioBuffer(p);
      }
    }
  }

  public async loadSF2(sf2Path: string): Promise<WebSF2Font | null> {
    if (this.sf2Cache.has(sf2Path)) return this.sf2Cache.get(sf2Path)!;
    try {
      const ab = await virgoBridge.readAudioAsset(sf2Path);
      const font = new WebSF2Font(ab);
      this.sf2Cache.set(sf2Path, font);
      return font;
    } catch {
      return null;
    }
  }

  // --- Retrospective MIDI Capture Buffer ---

  public recordLiveNote(trackId: string, pitch: number, velocity = 105, durationSec = 0.45) {
    const now = performance.now();
    this.recentLiveNotes.push({
      trackId,
      pitch: Math.max(0, Math.min(127, Math.round(pitch))),
      velocity: Math.max(1, Math.min(127, Math.round(velocity))),
      timeMs: now,
      durationSec: Math.max(0.08, Math.min(8, durationSec)),
    });
    const cutoff = now - 30_000;
    while (this.recentLiveNotes.length > 256 || (this.recentLiveNotes.length > 0 && this.recentLiveNotes[0].timeMs < cutoff)) {
      this.recentLiveNotes.shift();
    }
  }

  public getCapturedMidiNotes(maxAgeMs = 25_000): CapturedMidiNote[] {
    const cutoff = performance.now() - maxAgeMs;
    this.recentLiveNotes = this.recentLiveNotes.filter((n) => n.timeMs >= cutoff);
    return [...this.recentLiveNotes];
  }

  public clearCapturedMidiNotes() {
    this.recentLiveNotes = [];
  }

  // --- Live Audition for Piano Roll & Drum Pads ---

  public async previewNote(track: Track, pitch: number, velocity = 105, durationSec = 0.45, capture = true) {
    if (capture) {
      this.recordLiveNote(track.id, pitch, velocity, durationSec);
    }
    if (virgoBridge.isDesktop()) {
      try {
        await virgoBridge.audioLiveMidi({
          kind: 'note_on',
          track_id: track.id,
          pitch,
          velocity,
        });
        window.setTimeout(() => {
          void virgoBridge.audioLiveMidi({
            kind: 'note_off',
            track_id: track.id,
            pitch,
          }).catch(() => {});
        }, Math.max(80, Math.round(durationSec * 1000)));
        return;
      } catch {
        // Fallback to Web Audio if native audio engine is unavailable
      }
    }
    const ctx = await this.ensureContext();
    if (this.project) this.syncProject(this.project);
    const g = this.ensureTrackGraph(track);
    const now = ctx.currentTime + 0.005;

    if (track.instrument.engine === 'drums') {
      const key = MIDI_NOTE_TO_DRUM[pitch] || 'kick';
      await this.triggerDrumSample(track.instrument.drum_kit, key, velocity, now, g.inputGain);
    } else if (track.instrument.engine === 'sf2') {
      const sf2 = await this.loadSF2(
        track.instrument.sf2_path || 'assets/soundfonts/AetherStudio_GM_Starter.sf2'
      );
      sf2?.triggerNote(
        ctx,
        g.inputGain,
        track.instrument.sf2_bank,
        track.instrument.sf2_program,
        pitch,
        velocity,
        now,
        durationSec
      );
    } else if (track.instrument.engine === 'sampler' && track.instrument.sample_path) {
      const buf = await this.loadAudioBuffer(track.instrument.sample_path);
      if (buf) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = Math.pow(2, (pitch - track.instrument.sample_root_note) / 12);
        const gain = ctx.createGain();
        gain.gain.value = (velocity / 127) * 0.85;
        src.connect(gain);
        gain.connect(g.inputGain);
        src.start(now);
      }
    } else if (g.synthWorklet) {
      g.synthWorklet.port.postMessage({
        type: 'noteOn',
        pitch,
        velocity,
        durationSec,
        delaySamples: 0,
      });
    }
  }

  public async previewDrumPad(track: Track, sampleKey: string, velocity = 110) {
    if (virgoBridge.isDesktop()) {
      const keyToMidi: Record<string, number> = {
        kick: 36,
        snare: 38,
        clap: 39,
        chh: 42,
        tom: 45,
        ohh: 46,
        perc: 48,
        crash: 49,
      };
      const pitch = keyToMidi[sampleKey.trim().toLowerCase()] ?? 36;
      try {
        await virgoBridge.audioLiveMidi({
          kind: 'note_on',
          track_id: track.id,
          pitch,
          velocity,
        });
        return;
      } catch {
        // Fallback to Web Audio if native audio engine is unavailable
      }
    }
    const ctx = await this.ensureContext();
    if (this.project) this.syncProject(this.project);
    const g = this.ensureTrackGraph(track);
    await this.triggerDrumSample(track.instrument.drum_kit, sampleKey, velocity, ctx.currentTime + 0.004, g.inputGain);
  }

  private async triggerDrumSample(
    kit: string,
    sampleKey: string,
    velocity: number,
    when: number,
    dest: AudioNode
  ) {
    if (!this.ctx) return;
    let buf = this.audioBufferCache.get(`assets/samples/kits/${kit}/${sampleKey}.wav`);
    if (!buf) {
      buf =
        (await this.loadAudioBuffer(`assets/samples/kits/${kit}/${sampleKey}.wav`)) ||
        (await this.loadAudioBuffer(`assets/samples/kits/synthpop_80s/${sampleKey}.wav`)) ||
        undefined;
    }
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.pow(velocity / 127, 1.15) * 0.85, when);
    src.connect(gain);
    gain.connect(dest);
    this.registerVoice(src, gain);
    src.start(when);
  }

  private registerVoice(src: AudioBufferSourceNode, env?: GainNode) {
    const entry = { src, env };
    this.activeVoices.add(entry);
    src.onended = () => {
      this.activeVoices.delete(entry);
    };
  }

  private triggerMetronome(when: number, accented: boolean) {
    if (!this.ctx || !this.masterVolumeNode) return;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accented ? 1480 : 980, when);
    env.gain.setValueAtTime(0.001, when);
    env.gain.linearRampToValueAtTime(accented ? 0.24 : 0.14, when + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0005, when + 0.045);
    osc.connect(env);
    env.connect(this.masterVolumeNode);
    osc.start(when);
    osc.stop(when + 0.055);
  }

  // --- Transport Controls ---

  public setPlayhead(beat: number) {
    const nextBeat = Math.max(0, beat);
    // Immediately silence any sustaining SF2/audio/synth notes from the earlier section
    this.stopActiveNotes();
    this.playheadBeat = nextBeat;
    this.scheduledUntilBeat = nextBeat;
    this.scheduledClipKeys.clear();
    if (this.ctx) {
      this.lastTickTime = this.ctx.currentTime;
    }
    this.onPlayhead?.(this.playheadBeat, 0);

    // If playing, immediately schedule the new section with zero timer wait
    if (this.isPlaying && this.ctx && this.project && this.countInRemainingBeats <= 0) {
      const tr = this.project.transport;
      const beatsPerSec = tr.bpm / 60;
      const lookaheadBeats = 0.11 * beatsPerSec;
      const loopEnd = Math.max(tr.loop_start_beat + 1, tr.loop_end_beat);
      let winEnd = this.playheadBeat + lookaheadBeats;
      if (tr.loop_enabled && winEnd > loopEnd) {
        winEnd = loopEnd;
      }
      if (winEnd > this.playheadBeat) {
        this.scheduleWindow(this.playheadBeat, winEnd, this.ctx.currentTime + 0.008, beatsPerSec);
        this.scheduledUntilBeat = winEnd;
      }
    }
  }

  private async preloadProjectAssets(project: ProjectState): Promise<{ total: number; failed: number }> {
    const tasks: Promise<unknown>[] = [];
    for (const trk of project.tracks) {
      if (trk.instrument.engine === 'drums') {
        const keys = ['kick', 'snare', 'chh', 'ohh', 'clap', 'tom', 'perc', 'crash'];
        for (const k of keys) {
          const p = `assets/samples/kits/${trk.instrument.drum_kit}/${k}.wav`;
          if (!this.audioBufferCache.has(p)) tasks.push(this.loadAudioBuffer(p));
        }
      } else if (trk.instrument.engine === 'sf2') {
        const sp = trk.instrument.sf2_path || 'assets/soundfonts/AetherStudio_GM_Starter.sf2';
        if (!this.sf2Cache.has(sp)) tasks.push(this.loadSF2(sp));
      } else if (trk.instrument.engine === 'sampler' && trk.instrument.sample_path) {
        if (!this.audioBufferCache.has(trk.instrument.sample_path)) {
          tasks.push(this.loadAudioBuffer(trk.instrument.sample_path));
        }
      }
      for (const c of trk.clips) {
        if (c.type === 'audio') {
          const p = c.use_processed && c.processed_audio_path ? c.processed_audio_path : c.raw_audio_path;
          if (p && !this.audioBufferCache.has(p)) tasks.push(this.loadAudioBuffer(p));
        }
      }
    }
    if (tasks.length === 0) return { total: 0, failed: 0 };
    const results = await Promise.allSettled(tasks);
    let failed = 0;
    for (const r of results) {
      if (r.status === 'rejected' || r.value === null) failed++;
    }
    return { total: tasks.length, failed };
  }

  public async play(fromBeat?: number): Promise<{ missingAssets: number; audioState: AudioContextState }> {
    const ctx = await this.ensureContext();
    if (!this.project) return { missingAssets: 0, audioState: ctx.state };
    this.stopActiveNotes();
    this.syncProject(this.project);
    let loadRes = await this.preloadProjectAssets(this.project);
    if (loadRes.failed > 0) {
      await new Promise((r) => setTimeout(r, 300));
      loadRes = await this.preloadProjectAssets(this.project);
    }

    if (fromBeat !== undefined) {
      this.playheadBeat = Math.max(0, fromBeat);
    }
    this.isPlaying = true;
    this.lastTickTime = ctx.currentTime;
    this.scheduledUntilBeat = this.playheadBeat;
    this.scheduledClipKeys.clear();

    if (this.schedulerTimer !== null) window.clearInterval(this.schedulerTimer);
    this.schedulerTimer = window.setInterval(() => this.schedulerTick(), 22);
    this.schedulerTick();
    return { missingAssets: loadRes.failed, audioState: ctx.state };
  }

  public pause() {
    this.isPlaying = false;
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.stopActiveNotes();
  }

  public stop() {
    this.pause();
    this.setPlayhead(this.project?.transport.loop_enabled ? this.project.transport.loop_start_beat : 0);
  }

  private stopActiveNotes() {
    for (const g of this.trackGraphs.values()) {
      g.synthWorklet?.port.postMessage({ type: 'allNotesOff' });
    }
    const now = this.ctx?.currentTime ?? 0;
    for (const voice of this.activeVoices) {
      try {
        if (voice.env && this.ctx) {
          const cur = Math.max(0.0001, voice.env.gain.value);
          voice.env.gain.cancelScheduledValues(now);
          voice.env.gain.setValueAtTime(cur, now);
          voice.env.gain.linearRampToValueAtTime(0.0001, now + 0.012);
          voice.src.stop(now + 0.016);
        } else {
          voice.src.stop();
        }
      } catch {
        // ignore already stopped sources
      }
    }
    this.activeVoices.clear();
  }

  private schedulerTick() {
    if (!this.isPlaying || !this.ctx || !this.project) return;
    const now = this.ctx.currentTime;
    const dt = Math.max(0, now - this.lastTickTime);
    this.lastTickTime = now;

    const tr = this.project.transport;
    const beatsPerSec = tr.bpm / 60;
    const deltaBeats = dt * beatsPerSec;

    // Handle recording count-in before rolling playhead
    if (this.countInRemainingBeats > 0) {
      const prevFloor = Math.ceil(this.countInRemainingBeats);
      this.countInRemainingBeats -= deltaBeats;
      const curFloor = Math.ceil(Math.max(0, this.countInRemainingBeats));
      if (curFloor < prevFloor) {
        const beatInBar = (tr.time_signature_num - (prevFloor % tr.time_signature_num)) % tr.time_signature_num;
        this.triggerMetronome(now + 0.005, beatInBar === 0);
      }
      this.onPlayhead?.(this.playheadBeat, Math.max(0, this.countInRemainingBeats));
      if (this.countInRemainingBeats <= 0) {
        this.countInRemainingBeats = 0;
        if (this.recWorklet) {
          this.recWorklet.port.postMessage({ recording: true });
        }
        this.scheduledUntilBeat = this.playheadBeat;
      }
      return;
    }

    this.playheadBeat += deltaBeats;

    // Handle loop wrap
    const loopEnd = Math.max(tr.loop_start_beat + 1, tr.loop_end_beat);
    if (tr.loop_enabled && this.playheadBeat >= loopEnd) {
      this.playheadBeat = tr.loop_start_beat + ((this.playheadBeat - loopEnd) % (loopEnd - tr.loop_start_beat));
      this.scheduledUntilBeat = this.playheadBeat;
      this.scheduledClipKeys.clear();
    } else {
      const songEnd = tr.song_length_bars * tr.time_signature_num;
      if (!tr.loop_enabled && this.playheadBeat >= songEnd) {
        this.stop();
        return;
      }
    }

    this.onPlayhead?.(this.playheadBeat, 0);

    // Lookahead window: 110ms ahead
    const lookaheadBeats = 0.11 * beatsPerSec;
    const winStart = this.scheduledUntilBeat;
    let winEnd = this.playheadBeat + lookaheadBeats;
    if (tr.loop_enabled && winEnd > loopEnd) {
      winEnd = loopEnd;
    }
    if (winEnd <= winStart) return;

    this.scheduleWindow(winStart, winEnd, now, beatsPerSec);
    this.scheduledUntilBeat = winEnd;
  }

  private scheduleWindow(winStart: number, winEnd: number, now: number, beatsPerSec: number) {
    if (!this.ctx || !this.project) return;
    const tr = this.project.transport;
    const secPerBeat = 1 / beatsPerSec;
    const beatToTime = (b: number) => now + Math.max(0, (b - this.playheadBeat) * secPerBeat);

    // 1. Metronome clicks
    if (tr.metronome_enabled) {
      const firstBeat = Math.ceil(winStart - 1e-6);
      for (let b = firstBeat; b < winEnd; b += 1) {
        if (b >= winStart && b < winEnd) {
          this.triggerMetronome(beatToTime(b), b % tr.time_signature_num === 0);
        }
      }
    }

    const anySolo = this.project.tracks.some((t) => t.solo);

    // 2. Per-track events
    for (const track of this.project.tracks) {
      const audible = !track.mute && (!anySolo || track.solo);
      if (!audible) continue;
      const g = this.trackGraphs.get(track.id);
      if (!g) continue;

      // Step sequencer for drum tracks
      if (track.instrument.engine === 'drums' && track.step_sequencer) {
        const seq = track.step_sequencer;
        const stepBeats = 0.25;
        const patLen = Math.max(1, seq.length);
        const startIdx = Math.floor(winStart / stepBeats);
        const endIdx = Math.ceil(winEnd / stepBeats);
        for (let gi = startIdx; gi <= endIdx; gi++) {
          const stepIdx = ((gi % patLen) + patLen) % patLen;
          const swingOff = stepIdx % 2 === 1 ? seq.swing * 0.5 * stepBeats : 0;
          const b = gi * stepBeats + swingOff;
          if (b < winStart || b >= winEnd) continue;
          for (const lane of seq.lanes) {
            if (!lane.steps[stepIdx]) continue;
            const prob = lane.probabilities[stepIdx] ?? 1.0;
            if (prob < 0.999 && Math.random() > prob) continue;
            const vel = lane.velocities[stepIdx] ?? 105;
            this.triggerDrumSample(track.instrument.drum_kit, lane.sample_key, vel, beatToTime(b), g.inputGain);
          }
        }
      }

      // MIDI & Audio Clips
      for (const clip of track.clips) {
        if (clip.muted) continue;
        if (clip.type === 'midi') {
          const clipGain = Math.max(0, Math.min(2.0, clip.gain ?? 1.0));
          const fadeIn = Math.max(0, clip.fade_in_beats ?? 0);
          const fadeOut = Math.max(0, clip.fade_out_beats ?? 0);
          for (const note of clip.notes) {
            const absB = clip.start_beat + note.start_beat;
            if (absB >= winStart && absB < winEnd && note.start_beat < clip.duration_beats) {
              const durSec = Math.max(0.03, Math.min(note.duration_beat, clip.duration_beats - note.start_beat) * secPerBeat);
              const when = beatToTime(absB);
              let envScale = clipGain;
              if (fadeIn > 0.01 && note.start_beat < fadeIn) {
                envScale *= Math.max(0.12, note.start_beat / fadeIn);
              }
              if (fadeOut > 0.01 && note.start_beat > clip.duration_beats - fadeOut) {
                envScale *= Math.max(0.12, (clip.duration_beats - note.start_beat) / fadeOut);
              }
              const scaledVel = Math.max(1, Math.min(127, Math.round(note.velocity * envScale)));

              if (track.instrument.engine === 'drums') {
                const dk = MIDI_NOTE_TO_DRUM[note.pitch] || 'perc';
                this.triggerDrumSample(track.instrument.drum_kit, dk, scaledVel, when, g.inputGain);
              } else if (track.instrument.engine === 'sf2') {
                const sf2 = this.sf2Cache.get(
                  track.instrument.sf2_path || 'assets/soundfonts/AetherStudio_GM_Starter.sf2'
                );
                sf2?.triggerNote(
                  this.ctx,
                  g.inputGain,
                  track.instrument.sf2_bank,
                  track.instrument.sf2_program,
                  note.pitch,
                  scaledVel,
                  when,
                  durSec,
                  (src, env) => this.registerVoice(src, env)
                );
              } else if (track.instrument.engine === 'sampler' && track.instrument.sample_path) {
                const buf = this.audioBufferCache.get(track.instrument.sample_path);
                if (buf) {
                  const src = this.ctx.createBufferSource();
                  src.buffer = buf;
                  src.playbackRate.value = Math.pow(2, (note.pitch - track.instrument.sample_root_note) / 12);
                  const gain = this.ctx.createGain();
                  gain.gain.setValueAtTime((scaledVel / 127) * 0.85, when);
                  src.connect(gain);
                  gain.connect(g.inputGain);
                  this.registerVoice(src, gain);
                  src.start(when);
                  src.stop(when + durSec + 0.15);
                }
              } else if (g.synthWorklet) {
                const delaySamples = Math.max(0, Math.round((when - this.ctx.currentTime) * this.ctx.sampleRate));
                g.synthWorklet.port.postMessage({
                  type: 'noteOn',
                  pitch: note.pitch,
                  velocity: scaledVel,
                  durationSec: durSec,
                  delaySamples,
                });
              }
            }
          }
        } else if (clip.type === 'audio') {
          const clipEnd = clip.start_beat + clip.duration_beats;
          const key = `${track.id}:${clip.id}`;
          // Trigger if clip starts inside window OR playhead started inside clip
          if (
            !this.scheduledClipKeys.has(key) &&
            clip.start_beat < winEnd &&
            clipEnd > winStart
          ) {
            const path = clip.use_processed && clip.processed_audio_path ? clip.processed_audio_path : clip.raw_audio_path;
            const rawBuf = path ? this.audioBufferCache.get(path) : undefined;
            const buf = rawBuf && path && clip.reversed ? this.getReversedBuffer(path, rawBuf) : rawBuf;
            if (buf) {
              this.scheduledClipKeys.add(key);
              const src = this.ctx.createBufferSource();
              src.buffer = buf;
              const rate = Math.max(0.25, Math.min(4.0, clip.playback_rate ?? 1.0));
              src.playbackRate.value = rate;
              const cg = this.ctx.createGain();
              const startOffsetBeats = Math.max(0, winStart - clip.start_beat) + clip.offset_beats;
              const startOffsetSec = startOffsetBeats * secPerBeat * rate;
              const remainSec = Math.max(0.02, (clipEnd - Math.max(winStart, clip.start_beat)) * secPerBeat);
              const when = beatToTime(Math.max(winStart, clip.start_beat));

              cg.gain.setValueAtTime(clip.gain, when);
              if (clip.fade_in_beats > 0.01 && winStart <= clip.start_beat + 0.05) {
                cg.gain.setValueAtTime(0.001, when);
                cg.gain.linearRampToValueAtTime(clip.gain, when + clip.fade_in_beats * secPerBeat);
              }
              if (clip.fade_out_beats > 0.01) {
                const foStart = Math.max(when, when + remainSec - clip.fade_out_beats * secPerBeat);
                cg.gain.setValueAtTime(clip.gain, foStart);
                cg.gain.linearRampToValueAtTime(0.0005, when + remainSec);
              }

              src.connect(cg);
              cg.connect(g.inputGain);
              if (startOffsetSec < buf.duration) {
                this.registerVoice(src, cg);
                const maxPlaySec = (buf.duration - startOffsetSec) / rate;
                src.start(when, startOffsetSec, Math.min(remainSec, maxPlaySec));
              }
            }
          }
        }
      }
    }
  }

  // --- Synced Microphone Recording ---

  public async startRecording(trackId: string): Promise<void> {
    const ctx = await this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (!this.project) return;
    if (this.isRecording) return;

    // Always open mic with selected input device & studio-safe constraints (fallback to { audio: true })
    // Studio Noise Cancellation is applied non-destructively via our STFT Wiener denoiser right after capture.
    const audioConstraints: MediaTrackConstraints = {
      ...(this.inputDeviceId && this.inputDeviceId !== 'default'
        ? { deviceId: { exact: this.inputDeviceId } }
        : {}),
      echoCancellation: !this.micRawMode,
      noiseSuppression: !this.micRawMode,
      autoGainControl: !this.micRawMode,
    };
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
      });
    } catch {
      this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    this.micSource = ctx.createMediaStreamSource(this.micStream);
    this.recChunksL = [];
    this.recChunksR = [];
    this.recTrackId = trackId;
    this.recStartBeat = this.playheadBeat;

    this.recWorklet = new AudioWorkletNode(ctx, 'aether-recorder-processor');
    this.recWorklet.port.onmessage = (e) => {
      if (e.data?.left && e.data?.right) {
        this.recChunksL.push(e.data.left);
        this.recChunksR.push(e.data.right);
      }
    };
    // Connect to silent sink so AudioWorklet keeps running without live feedback howl
    const silent = ctx.createGain();
    silent.gain.value = 0;
    this.micSource.connect(this.recWorklet);
    this.recWorklet.connect(silent);
    silent.connect(ctx.destination);

    this.isRecording = true;
    const countInBars = Math.max(0, Math.min(4, this.project.transport.count_in_bars || 0));
    const countInBeats = countInBars * (this.project.transport.time_signature_num || 4);
    this.countInRemainingBeats = countInBeats;
    await this.play(this.playheadBeat);
    // Start capturing ONLY after asset preloading completes (or once count-in finishes in schedulerTick).
    if (countInBeats <= 0 && this.recWorklet) {
      this.recWorklet.port.postMessage({ recording: true });
    }
  }

  public async stopRecording(): Promise<{ blob: Blob; trackId: string; startBeat: number } | null> {
    if (!this.isRecording) return null;
    this.isRecording = false;
    this.countInRemainingBeats = 0;
    this.pause();

    if (this.recWorklet) {
      this.recWorklet.port.postMessage({ recording: false });
      try {
        this.recWorklet.disconnect();
      } catch {
        // ignore
      }
      this.recWorklet = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    const totalLen = this.recChunksL.reduce((acc, a) => acc + a.length, 0);
    if (totalLen < 256 || !this.recTrackId || !this.ctx) return null;

    const fullL = new Float32Array(totalLen);
    const fullR = new Float32Array(totalLen);
    let offset = 0;
    for (let i = 0; i < this.recChunksL.length; i++) {
      fullL.set(this.recChunksL[i], offset);
      fullR.set(this.recChunksR[i], offset);
      offset += this.recChunksL[i].length;
    }
    const blob = encodeWav16(fullL, fullR, this.ctx.sampleRate);
    return { blob, trackId: this.recTrackId, startBeat: this.recStartBeat };
  }

  public getAudioPreferences() {
    return {
      outputDeviceId: this.outputDeviceId,
      inputDeviceId: this.inputDeviceId,
      latencyHint: this.latencyHint,
      micRawMode: this.micRawMode,
    };
  }

  public async setOutputDevice(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    const id = deviceId || 'default';
    this.outputDeviceId = id;
    try {
      localStorage.setItem('virgo_audio_output_id', id);
    } catch {
      // ignore storage errors
    }
    try {
      const ctx = await this.ensureContext();
      const sinkFn = (ctx as any).setSinkId;
      if (typeof sinkFn === 'function') {
        await sinkFn.call(ctx, id === 'default' ? '' : id);
        return { ok: true };
      }
      return { ok: false, error: 'Output device routing (setSinkId) is not supported in this browser runtime.' };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Failed to switch output device.' };
    }
  }

  public setInputDevice(deviceId: string): void {
    const id = deviceId || 'default';
    this.inputDeviceId = id;
    try {
      localStorage.setItem('virgo_audio_input_id', id);
    } catch {
      // ignore
    }
  }

  public setLatencyHint(hint: AudioContextLatencyCategory): void {
    this.latencyHint = hint;
    try {
      localStorage.setItem('virgo_audio_latency_hint', hint);
    } catch {
      // ignore
    }
  }

  public setMicRawMode(raw: boolean): void {
    this.micRawMode = raw;
    try {
      localStorage.setItem('virgo_mic_raw_mode', raw ? 'on' : 'off');
    } catch {
      // ignore
    }
  }

  public async playTestTone(): Promise<void> {
    const ctx = await this.ensureContext();
    const now = ctx.currentTime + 0.02;
    const notes = [440, 659.25]; // A4 -> E5 Virgo chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.36);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.38);
    });
  }

  public getAudioDiagnostics() {
    const ctx = this.ctx;
    const supportsSinkId =
      typeof AudioContext !== 'undefined' && typeof (AudioContext.prototype as any).setSinkId === 'function';
    return {
      state: ctx?.state || 'uninitialized',
      sampleRate: ctx?.sampleRate || 48000,
      baseLatencyMs: ctx && typeof ctx.baseLatency === 'number' ? Math.round(ctx.baseLatency * 1000 * 10) / 10 : null,
      outputLatencyMs:
        ctx && typeof (ctx as any).outputLatency === 'number'
          ? Math.round((ctx as any).outputLatency * 1000 * 10) / 10
          : null,
      supportsSinkId,
    };
  }
}

export const audioEngine = new VirgoAudioEngine();
