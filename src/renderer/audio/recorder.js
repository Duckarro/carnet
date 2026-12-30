// Audio worklet of the dictation (app/dictation.js), a file of its own in dist/: hands over the microphone's sound in
// pieces of 1024 samples (64 ms at 16 kHz).
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1024);
    this.n = 0;
  }

  process([input]) {
    const channel = input[0];
    if (!channel) return true;
    for (const v of channel) {
      this.buffer[this.n] = v;
      this.n += 1;
      if (this.n === this.buffer.length) {
        this.port.postMessage(this.buffer.slice());
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('carnet-recorder', Recorder);
