// Aether DAW Sample-Accurate Microphone Recorder AudioWorkletProcessor

class AetherRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.recording === 'boolean') {
        this.recording = e.data.recording;
      }
    };
  }

  process(inputs) {
    if (!this.recording) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    const ch1 = input[1] || ch0;
    // Copy slices for transfer to main thread
    const left = new Float32Array(ch0);
    const right = new Float32Array(ch1);
    this.port.postMessage({ left, right }, [left.buffer, right.buffer]);
    return true;
  }
}

registerProcessor('aether-recorder-processor', AetherRecorderProcessor);
