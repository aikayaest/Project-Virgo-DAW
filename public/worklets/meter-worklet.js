// Aether DAW Real-Time Stereo Peak / RMS / Short-Term LUFS / Correlation Meter Worklet
// Passes audio transparently through outputs AND posts metering frames to the UI.

class AetherMeterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._accL = 0;
    this._accR = 0;
    this._peakL = 0;
    this._peakR = 0;
    this._cross = 0;
    this._count = 0;
    this._lufsSmooth = -70;
    this._postEvery = Math.round(sampleRate / 28);
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;
    const chL = input[0];
    const chR = input[1] || chL;
    const outL = output && output[0];
    const outR = output && (output[1] || output[0]);
    const len = chL.length;

    for (let i = 0; i < len; i++) {
      const l = chL[i];
      const r = chR[i];
      if (outL) outL[i] = l;
      if (outR && outR !== outL) outR[i] = r;

      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > this._peakL) this._peakL = al;
      if (ar > this._peakR) this._peakR = ar;
      this._accL += l * l;
      this._accR += r * r;
      this._cross += l * r;
    }
    this._count += len;

    if (this._count >= this._postEvery) {
      const rmsL = Math.sqrt(this._accL / this._count);
      const rmsR = Math.sqrt(this._accR / this._count);
      const energy = 0.5 * (rmsL * rmsL + rmsR * rmsR);
      const instLufs = energy > 1e-10 ? 10 * Math.log10(energy) - 0.691 : -70;
      this._lufsSmooth = this._lufsSmooth * 0.78 + instLufs * 0.22;
      const denom = Math.sqrt(this._accL * this._accR) + 1e-10;
      const corr = Math.max(-1, Math.min(1, this._cross / denom));

      this.port.postMessage({
        peakL: this._peakL,
        peakR: this._peakR,
        rmsL,
        rmsR,
        lufs: Math.max(-70, this._lufsSmooth),
        correlation: corr,
      });

      this._accL = 0;
      this._accR = 0;
      this._peakL = 0;
      this._peakR = 0;
      this._cross = 0;
      this._count = 0;
    }
    return true;
  }
}

registerProcessor('aether-meter-processor', AetherMeterProcessor);
