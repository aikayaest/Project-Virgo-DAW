import { FXModule } from '../types/daw';

export interface BuiltFXChain {
  input: GainNode;
  output: GainNode;
  compressors: Map<string, DynamicsCompressorNode>;
  dispose: () => void;
}

export function createReverbIR(
  ctx: AudioContext,
  style: string = 'hall',
  decayS: number = 2.2,
  damping: number = 0.45
): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(Math.floor(0.35 * sr), Math.floor(Math.min(5.0, decayS * 1.4) * sr));
  const buf = ctx.createBuffer(2, len, sr);
  const tau = Math.max(0.12, decayS / 6.9);
  const lpAlpha = Math.max(0.06, Math.min(0.95, 1 - damping * 0.78));

  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-t / tau) * Math.min(1, t / (style === 'room' ? 0.006 : 0.018));
      const white = (Math.random() * 2 - 1) * env;
      prev = prev + lpAlpha * (white - prev);
      data[i] = prev * 0.55;
    }
  }
  return buf;
}

function makeDriveCurve(drive: number, mode: string): Float32Array<ArrayBuffer> {
  const n = 512;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  const k = 1 + drive * (mode === 'crunch' ? 6.0 : 3.2);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    if (mode === 'tube_amp') {
      curve[i] = Math.tanh(x * k + 0.16 * x * x * k);
    } else if (mode === 'crunch') {
      curve[i] = (2 / Math.PI) * Math.atan(x * k * 1.4);
    } else {
      curve[i] = Math.tanh(x * k);
    }
  }
  return curve;
}

export function buildFXChain(
  ctx: AudioContext,
  fxList: FXModule[],
  bpm: number
): BuiltFXChain {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const nodes: AudioNode[] = [input, output];
  const oscillators: OscillatorNode[] = [];
  const compressors = new Map<string, DynamicsCompressorNode>();

  let cur: AudioNode = input;

  for (const mod of fxList) {
    if (!mod.enabled) continue;
    const p = mod.params || {};

    if (mod.type === 'eq') {
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = Math.max(20, p.hpf_freq ?? 28);

      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 110;
      low.gain.value = p.low_gain_db ?? 0;

      const lm = ctx.createBiquadFilter();
      lm.type = 'peaking';
      lm.frequency.value = p.low_mid_freq ?? 320;
      lm.Q.value = 1.1;
      lm.gain.value = p.low_mid_gain_db ?? 0;

      const hm = ctx.createBiquadFilter();
      hm.type = 'peaking';
      hm.frequency.value = p.high_mid_freq ?? 2600;
      hm.Q.value = 1.1;
      hm.gain.value = p.high_mid_gain_db ?? 0;

      const hi = ctx.createBiquadFilter();
      hi.type = 'highshelf';
      hi.frequency.value = 8200;
      hi.gain.value = p.high_gain_db ?? 0;

      cur.connect(hpf);
      hpf.connect(low);
      low.connect(lm);
      lm.connect(hm);
      hm.connect(hi);
      cur = hi;
      nodes.push(hpf, low, lm, hm, hi);
    } else if (mod.type === 'compressor') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = p.threshold_db ?? -16;
      comp.ratio.value = Math.max(1, Math.min(20, p.ratio ?? 3.5));
      comp.attack.value = Math.max(0.001, (p.attack_ms ?? 12) / 1000);
      comp.release.value = Math.max(0.01, (p.release_ms ?? 140) / 1000);
      comp.knee.value = 6;
      const makeup = ctx.createGain();
      makeup.gain.value = Math.pow(10, (p.makeup_db ?? 0) / 20);
      cur.connect(comp);
      comp.connect(makeup);
      cur = makeup;
      compressors.set(mod.id, comp);
      nodes.push(comp, makeup);
    } else if (mod.type === 'saturation') {
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const merge = ctx.createGain();
      const mix = Math.max(0, Math.min(1, p.mix ?? 0.75));
      dry.gain.value = 1 - mix;
      wet.gain.value = mix;

      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDriveCurve(p.drive ?? 0.25, p.mode ?? 'warm_tape');
      shaper.oversample = '2x';
      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 1600 + (p.tone ?? 0.65) * 14000;

      cur.connect(dry);
      dry.connect(merge);
      cur.connect(shaper);
      shaper.connect(tone);
      tone.connect(wet);
      wet.connect(merge);
      cur = merge;
      nodes.push(dry, wet, merge, shaper, tone);
    } else if (mod.type === 'chorus') {
      const mix = Math.max(0, Math.min(1, p.mix ?? 0.35));
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const merge = ctx.createGain();
      dry.gain.value = 1 - mix;
      wet.gain.value = mix;

      const delay = ctx.createDelay(0.05);
      delay.delayTime.value = 0.014;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = p.rate_hz ?? 1.1;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = ((p.depth_ms ?? 4.5) / 1000) * 0.5;
      lfo.connect(lfoGain);
      lfoGain.connect(delay.delayTime);
      lfo.start();
      oscillators.push(lfo);

      cur.connect(dry);
      dry.connect(merge);
      cur.connect(delay);
      delay.connect(wet);
      wet.connect(merge);
      cur = merge;
      nodes.push(dry, wet, merge, delay, lfoGain);
    } else if (mod.type === 'delay') {
      const divMap: Record<string, number> = {
        '1/4': 1,
        '1/8': 0.5,
        '1/8D': 0.75,
        '1/16': 0.25,
        '1/4T': 2 / 3,
      };
      const beats = divMap[String(p.division ?? '1/8D')] ?? 0.75;
      const delaySec = Math.min(2.0, Math.max(0.04, beats * (60 / Math.max(20, bpm))));
      const mix = Math.max(0, Math.min(1, p.mix ?? 0.25));
      const fbVal = Math.max(0, Math.min(0.86, p.feedback ?? 0.35));

      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const merge = ctx.createGain();
      dry.gain.value = 1 - mix;
      wet.gain.value = mix;

      const dNode = ctx.createDelay(2.5);
      dNode.delayTime.value = delaySec;
      const fb = ctx.createGain();
      fb.gain.value = fbVal;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = p.filter_hz ?? 4200;

      cur.connect(dry);
      dry.connect(merge);
      cur.connect(dNode);
      dNode.connect(lp);
      lp.connect(fb);
      fb.connect(dNode);
      lp.connect(wet);
      wet.connect(merge);
      cur = merge;
      nodes.push(dry, wet, merge, dNode, fb, lp);
    } else if (mod.type === 'reverb') {
      const mix = Math.max(0, Math.min(1, p.mix ?? 0.24));
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      const merge = ctx.createGain();
      dry.gain.value = 1 - mix;
      wet.gain.value = mix;

      const conv = ctx.createConvolver();
      conv.buffer = createReverbIR(ctx, p.style ?? 'hall', p.decay_s ?? 2.2, p.damping ?? 0.45);
      const pre = ctx.createDelay(0.2);
      pre.delayTime.value = Math.min(0.15, (p.predelay_ms ?? 18) / 1000);

      cur.connect(dry);
      dry.connect(merge);
      cur.connect(pre);
      pre.connect(conv);
      conv.connect(wet);
      wet.connect(merge);
      cur = merge;
      nodes.push(dry, wet, merge, conv, pre);
    } else if (mod.type === 'limiter') {
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = p.threshold_db ?? -2.5;
      lim.knee.value = 0;
      lim.ratio.value = 20;
      lim.attack.value = 0.002;
      lim.release.value = Math.max(0.02, (p.release_ms ?? 80) / 1000);
      cur.connect(lim);
      cur = lim;
      compressors.set(mod.id, lim);
      nodes.push(lim);
    }
  }

  cur.connect(output);

  return {
    input,
    output,
    compressors,
    dispose: () => {
      for (const osc of oscillators) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // ignore
        }
      }
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          // ignore
        }
      }
    },
  };
}
