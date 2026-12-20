import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

test('phone-live-worklet computes real RMS/peak and captures PCM only while armed', () => {
  const code = fs.readFileSync(path.resolve('public/phone-live-worklet.js'), 'utf8');
  let registeredName = '';
  type WorkletInstance = MockWorkletProcessor & { process(inputs: Float32Array[][]): boolean };
  const holder: { ctor: (new () => WorkletInstance) | null } = { ctor: null };

  interface PostedMsg {
    type: string;
    rms?: number;
    peak?: number;
    samples?: Float32Array;
  }

  class MockWorkletProcessor {
    posted: PostedMsg[] = [];
    port: {
      onmessage: ((event: { data: { type: string } }) => void) | null;
      postMessage: (data: PostedMsg) => void;
    };

    constructor() {
      this.posted = [];
      this.port = {
        onmessage: null,
        postMessage: (data: PostedMsg) => this.posted.push(data),
      };
    }
  }

  vm.runInNewContext(code, {
    AudioWorkletProcessor: MockWorkletProcessor,
    Float32Array,
    Math,
    registerProcessor: (name: string, ctor: new () => WorkletInstance) => {
      registeredName = name;
      holder.ctor = ctor;
    },
  });

  assert.equal(registeredName, 'syncbeat-mic-capture');
  assert.ok(holder.ctor !== null);
  const Ctor = holder.ctor;
  const proc = new Ctor();

  // While NOT recording: should emit meter only, zero PCM chunks!
  const block = new Float32Array(128);
  for (let i = 0; i < 128; i++) block[i] = 0.25 * Math.sin(i * 0.2);
  for (let n = 0; n < 25; n++) proc.process([[block]]);
  assert.ok(proc.posted.some((m) => m.type === 'meter' && (m.rms ?? 0) > 0.1 && (m.peak ?? 0) > 0.2));
  assert.equal(proc.posted.filter((m) => m.type === 'pcm').length, 0);

  // Start recording -> captures exact chunks + flushes tail on stop_record!
  proc.posted = [];
  proc.port.onmessage?.({ data: { type: 'start_record' } });
  for (let n = 0; n < 20; n++) proc.process([[block]]); // 2560 samples -> 1 full 2048 chunk + 512 tail
  proc.port.onmessage?.({ data: { type: 'stop_record' } });
  const pcmChunks = proc.posted.filter((m) => m.type === 'pcm');
  const totalSamples = pcmChunks.reduce((s, m) => s + (m.samples?.length ?? 0), 0);
  assert.equal(totalSamples, 2560);
});
