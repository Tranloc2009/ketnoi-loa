// SYNCBEAT 3D v3.1 — Bounded Live Microphone Capture AudioWorkletProcessor.
// Runs on Safari / Chromium audio thread: measures true RMS/peak continuously and
// forwards mono Float32Array chunks ONLY while recording is armed (zero memory growth while idle).

class SyncBeatMicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.meterFrames = 0;
    this.meterSumSq = 0;
    this.meterPeak = 0;
    this.chunk = new Float32Array(2048);
    this.chunkPos = 0;

    this.port.onmessage = (ev) => {
      const cmd = ev.data || {};
      if (cmd.type === 'start_record') {
        this.recording = true;
        this.chunkPos = 0;
      } else if (cmd.type === 'stop_record') {
        if (this.recording && this.chunkPos > 0) {
          const tail = this.chunk.slice(0, this.chunkPos);
          this.port.postMessage({ type: 'pcm', samples: tail }, [tail.buffer]);
        }
        this.recording = false;
        this.chunkPos = 0;
      }
    };
  }

  process(inputs) {
    const ch0 = inputs[0]?.[0];
    if (!ch0 || ch0.length === 0) return true;

    for (let i = 0; i < ch0.length; i++) {
      const s = ch0[i];
      const a = Math.abs(s);
      this.meterSumSq += s * s;
      if (a > this.meterPeak) this.meterPeak = a;
      this.meterFrames++;

      if (this.recording) {
        this.chunk[this.chunkPos++] = s;
        if (this.chunkPos === this.chunk.length) {
          const out = this.chunk;
          this.port.postMessage({ type: 'pcm', samples: out }, [out.buffer]);
          this.chunk = new Float32Array(2048);
          this.chunkPos = 0;
        }
      }
    }

    // Emit live input meter ~16 times per second (every ~3000 frames @ 48 kHz)
    if (this.meterFrames >= 3072) {
      const rms = Math.sqrt(this.meterSumSq / this.meterFrames);
      this.port.postMessage({ type: 'meter', rms, peak: this.meterPeak });
      this.meterFrames = 0;
      this.meterSumSq = 0;
      this.meterPeak = 0;
    }

    return true;
  }
}

registerProcessor('syncbeat-mic-capture', SyncBeatMicCapture);
