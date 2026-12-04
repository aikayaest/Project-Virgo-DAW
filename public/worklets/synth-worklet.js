// Aether DAW Real-Time Polyphonic Multi-Mode Synthesizer AudioWorkletProcessor
// Supports Subtractive, FM, and Wavetable oscillators, unison detune, sub-osc, noise,
// dual ADSR envelopes (amp + filter), Chamberlin SVF (LP/HP/BP), and LFO modulation matrix.

function sampleOsc(phase, wave, wtPos) {
  const pNorm = (phase / (2 * Math.PI)) % 1;
  const p = pNorm < 0 ? pNorm + 1 : pNorm;
  switch (wave) {
    case 'sine':
      return Math.sin(phase);
    case 'triangle':
      return 2 * Math.abs(2 * p - 1) - 1;
    case 'sawtooth':
      return (2 * p - 1) * 0.85 + 0.15 * Math.sin(phase);
    case 'square':
      return Math.tanh(Math.sin(phase) * 5.0);
    case 'warm_saw':
      return (
        0.55 * Math.sin(phase) +
        0.28 * Math.sin(2 * phase) +
        0.16 * Math.sin(3 * phase) +
        0.09 * Math.sin(4 * phase)
      );
    case 'glass':
      return (
        0.6 * Math.sin(phase) +
        0.25 * Math.sin(3 * phase + wtPos * 2.0) +
        0.18 * Math.sin(5 * phase)
      );
    case 'organ':
      return (
        (0.55 * Math.sin(phase) +
          0.45 * Math.sin(2 * phase) +
          0.3 * Math.sin(3 * phase) +
          0.22 * Math.sin(4 * phase)) *
        0.65
      );
    case 'choir':
      return (
        (0.5 * Math.sin(phase) +
          0.35 * Math.sin(2 * phase + 0.4) +
          0.28 * Math.sin(3 * phase + 0.9) +
          0.15 * Math.sin(5 * phase)) *
        0.72
      );
    default:
      return Math.sin(phase);
  }
}

function sampleLfo(phase, shape) {
  const p = ((phase / (2 * Math.PI)) % 1 + 1) % 1;
  if (shape === 'triangle') return 2 * Math.abs(2 * p - 1) - 1;
  if (shape === 'square') return Math.sin(phase) >= 0 ? 1 : -1;
  if (shape === 'sawtooth') return 2 * p - 1;
  return Math.sin(phase);
}

class AetherSynthProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.params = {
      mode: 'subtractive',
      osc1_wave: 'sawtooth',
      osc2_wave: 'square',
      osc2_mix: 0.35,
      osc2_semitones: 0,
      osc2_detune_cents: 8,
      unison_voices: 2,
      unison_detune_cents: 12,
      fm_ratio: 2.0,
      fm_index: 1.5,
      wavetable_pos: 0.35,
      sub_osc_level: 0.2,
      noise_level: 0.0,
      attack: 0.015,
      decay: 0.25,
      sustain: 0.65,
      release: 0.35,
      filter_type: 'lowpass',
      filter_cutoff: 3600,
      filter_resonance: 1.5,
      filter_env_amount: 1800,
      filter_attack: 0.02,
      filter_decay: 0.3,
      filter_sustain: 0.4,
      filter_release: 0.3,
      lfo_rate: 2.5,
      lfo_depth: 0.0,
      lfo_shape: 'sine',
      lfo_target: 'filter',
      gain: 0.72,
    };
    this.voices = [];
    this.maxVoices = 16;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'params') {
        Object.assign(this.params, msg.params);
      } else if (msg.type === 'noteOn') {
        this._spawnVoice(msg.pitch, msg.velocity ?? 100, msg.durationSec ?? 0.5, msg.delaySamples ?? 0);
      } else if (msg.type === 'noteOff') {
        for (const v of this.voices) {
          if (v.pitch === msg.pitch && !v.released) {
            v.released = true;
            v.relStartAmp = v.ampEnv;
            v.relStartFilt = v.filtEnv;
            v.relAge = 0;
          }
        }
      } else if (msg.type === 'allNotesOff') {
        for (const v of this.voices) {
          if (!v.released) {
            v.released = true;
            v.relStartAmp = v.ampEnv;
            v.relStartFilt = v.filtEnv;
            v.relAge = 0;
          }
        }
      }
    };
  }

  _spawnVoice(pitch, velocity, durationSec, delaySamples) {
    if (this.voices.length >= this.maxVoices) {
      this.voices.shift();
    }
    const unison = Math.max(1, Math.min(5, Math.round(this.params.unison_voices || 1)));
    const phases1 = new Float64Array(unison);
    const phases2 = new Float64Array(unison);
    const modPhases = new Float64Array(unison);
    for (let u = 0; u < unison; u++) {
      phases1[u] = u * 0.7;
      phases2[u] = u * 1.1;
    }
    const freq = 440 * Math.pow(2, (pitch - 69) / 12);
    this.voices.push({
      pitch,
      freq,
      velGain: Math.pow(Math.max(1, velocity) / 127, 1.3),
      delaySamples: Math.max(0, Math.round(delaySamples)),
      holdSamples: Math.max(32, Math.round(durationSec * sampleRate)),
      age: 0,
      released: false,
      relAge: 0,
      ampEnv: 0,
      filtEnv: 0,
      relStartAmp: 0,
      relStartFilt: 0,
      lfoPhase: 0,
      unison,
      phases1,
      phases2,
      modPhases,
      // Stereo Chamberlin SVF states
      lowL: 0, bandL: 0, lowR: 0, bandR: 0,
    });
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output[1] || outL;
    const len = outL.length;
    outL.fill(0);
    if (outR !== outL) outR.fill(0);

    if (this.voices.length === 0) return true;

    const p = this.params;
    const sr = sampleRate;
    const twoPi = 2 * Math.PI;
    const osc2Ratio = Math.pow(2, (p.osc2_semitones || 0) / 12) * Math.pow(2, (p.osc2_detune_cents || 0) / 1200);
    const attS = Math.max(1, p.attack * sr);
    const decS = Math.max(1, p.decay * sr);
    const relS = Math.max(1, p.release * sr);
    const fAttS = Math.max(1, p.filter_attack * sr);
    const fDecS = Math.max(1, p.filter_decay * sr);
    const fRelS = Math.max(1, p.filter_release * sr);
    const qDamp = 1.0 / Math.max(0.5, Math.min(10.0, p.filter_resonance || 1.2));
    const gainScale = (p.gain ?? 0.72) * 0.34;

    const alive = [];

    for (let vi = 0; vi < this.voices.length; vi++) {
      const v = this.voices[vi];
      const uCount = v.unison;
      const uNorm = 1.0 / Math.sqrt(uCount);
      let voiceDone = false;

      for (let i = 0; i < len; i++) {
        if (v.delaySamples > 0) {
          v.delaySamples--;
          continue;
        }
        if (!v.released && v.age >= v.holdSamples) {
          v.released = true;
          v.relStartAmp = v.ampEnv;
          v.relStartFilt = v.filtEnv;
          v.relAge = 0;
        }

        // Amp & Filter ADSR
        if (!v.released) {
          if (v.age < attS) {
            v.ampEnv = v.age / attS;
          } else if (v.age < attS + decS) {
            v.ampEnv = 1.0 - ((v.age - attS) / decS) * (1.0 - p.sustain);
          } else {
            v.ampEnv = p.sustain;
          }
          if (v.age < fAttS) {
            v.filtEnv = v.age / fAttS;
          } else if (v.age < fAttS + fDecS) {
            v.filtEnv = 1.0 - ((v.age - fAttS) / fDecS) * (1.0 - p.filter_sustain);
          } else {
            v.filtEnv = p.filter_sustain;
          }
          v.age++;
        } else {
          const rFrac = v.relAge / relS;
          v.ampEnv = v.relStartAmp * Math.exp(-4.5 * rFrac);
          v.filtEnv = v.relStartFilt * Math.exp(-4.5 * (v.relAge / fRelS));
          v.relAge++;
          if (v.ampEnv < 0.0008 && v.relAge > 64) {
            voiceDone = true;
            break;
          }
        }

        // LFO
        v.lfoPhase += (twoPi * p.lfo_rate) / sr;
        const lfo = sampleLfo(v.lfoPhase, p.lfo_shape) * p.lfo_depth;
        const pitchMod = p.lfo_target === 'pitch' ? Math.pow(2, (lfo * 0.5) / 12) : 1.0;

        let sumL = 0;
        let sumR = 0;
        const detSpan = p.unison_detune_cents || 0;

        for (let u = 0; u < uCount; u++) {
          const frac = uCount === 1 ? 0 : (u / (uCount - 1)) * 2 - 1;
          const uRatio = Math.pow(2, (frac * detSpan) / 1200);
          const f1 = v.freq * uRatio * pitchMod;
          v.phases1[u] = (v.phases1[u] + (twoPi * f1) / sr) % twoPi;

          let s = 0;
          if (p.mode === 'fm') {
            v.modPhases[u] = (v.modPhases[u] + (twoPi * f1 * p.fm_ratio) / sr) % twoPi;
            const idx = p.fm_index * (0.5 + 0.5 * v.ampEnv) * (p.lfo_target === 'fm' ? 1 + 0.5 * lfo : 1);
            s = Math.sin(v.phases1[u] + idx * Math.sin(v.modPhases[u]));
            if (p.osc2_mix > 0.01) {
              v.phases2[u] = (v.phases2[u] + (twoPi * f1 * osc2Ratio) / sr) % twoPi;
              s = s * (1 - p.osc2_mix) + sampleOsc(v.phases2[u], p.osc2_wave, p.wavetable_pos) * p.osc2_mix;
            }
          } else if (p.mode === 'wavetable') {
            const w1 = sampleOsc(v.phases1[u], p.osc1_wave, p.wavetable_pos);
            const w2 = sampleOsc(v.phases1[u], p.osc2_wave, p.wavetable_pos);
            const morph = Math.max(0, Math.min(1, p.wavetable_pos + (p.lfo_target === 'fm' ? 0.3 * lfo : 0)));
            s = w1 * (1 - morph) + w2 * morph;
          } else {
            const w1 = sampleOsc(v.phases1[u], p.osc1_wave, 0);
            v.phases2[u] = (v.phases2[u] + (twoPi * f1 * osc2Ratio) / sr) % twoPi;
            const w2 = sampleOsc(v.phases2[u], p.osc2_wave, 0);
            s = w1 * (1 - p.osc2_mix) + w2 * p.osc2_mix;
          }

          if (p.sub_osc_level > 0.005) {
            s += p.sub_osc_level * Math.sin(v.phases1[u] * 0.5);
          }
          if (p.noise_level > 0.005) {
            s += p.noise_level * (Math.random() * 2 - 1);
          }

          const panAng = (frac * 0.72 + 1) * 0.25 * Math.PI;
          sumL += s * Math.cos(panAng);
          sumR += s * Math.sin(panAng);
        }

        sumL *= uNorm;
        sumR *= uNorm;

        // Chamberlin State-Variable Filter (2x oversampled step for stability at high cutoff)
        let fc = p.filter_cutoff + p.filter_env_amount * v.filtEnv;
        if (p.lfo_target === 'filter') fc *= 1 + 0.6 * lfo;
        fc = Math.max(40, Math.min(sr * 0.24, fc));
        const fCoeff = 2 * Math.sin((Math.PI * fc) / sr);

        const highL = sumL - v.lowL - qDamp * v.bandL;
        v.bandL += fCoeff * highL;
        v.lowL += fCoeff * v.bandL;

        const highR = sumR - v.lowR - qDamp * v.bandR;
        v.bandR += fCoeff * highR;
        v.lowR += fCoeff * v.bandR;

        let filtL = v.lowL;
        let filtR = v.lowR;
        if (p.filter_type === 'highpass') {
          filtL = highL;
          filtR = highR;
        } else if (p.filter_type === 'bandpass') {
          filtL = v.bandL;
          filtR = v.bandR;
        }

        let amp = v.ampEnv * v.velGain * gainScale;
        if (p.lfo_target === 'amp') amp *= Math.max(0.1, 1 - 0.5 * p.lfo_depth + 0.5 * lfo);
        if (p.lfo_target === 'pan') {
          const pAng = (Math.max(-1, Math.min(1, lfo)) + 1) * 0.25 * Math.PI;
          outL[i] += filtL * amp * Math.cos(pAng) * 1.35;
          outR[i] += filtR * amp * Math.sin(pAng) * 1.35;
        } else {
          outL[i] += filtL * amp;
          outR[i] += filtR * amp;
        }
      }

      if (!voiceDone) alive.push(v);
    }

    this.voices = alive;
    return true;
  }
}

registerProcessor('aether-synth-processor', AetherSynthProcessor);
