// Master PCM tap: interleave 1024 stereo frames, silence-only output keeps graph alive.
class SyncBeatPcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pending = new Float32Array(2048);
    this.used = 0;
  }
  process(inputs) {
    const left = inputs[0]?.[0];
    const right = inputs[0]?.[1] || left;
    const frames = left?.length || 128;
    for (let i = 0; i < frames; i++) {
      this.pending[this.used++] = left?.[i] || 0;
      this.pending[this.used++] = right?.[i] || 0;
      if (this.used === this.pending.length) {
        this.port.postMessage(this.pending.buffer, [this.pending.buffer]);
        this.pending = new Float32Array(2048);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('syncbeat-pcm-tap', SyncBeatPcmTap);
