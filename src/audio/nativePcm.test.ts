import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('PCM worklet keeps stereo frames in order and duplicates mono', () => {
  const packets: ArrayBuffer[] = [];
  let processor: any;
  class MockWorklet {
    port = { postMessage: (data: ArrayBuffer) => packets.push(data) };
  }
  vm.runInNewContext(readFileSync(new URL('../../public/syncbeat-pcm-worklet.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: MockWorklet,
    Float32Array,
    registerProcessor: (_name: string, ctor: unknown) => { processor = ctor; },
  });
  const tap = new processor();
  for (let k = 0; k < 8; k++) {
    const l = new Float32Array(128).fill(k / 8);
    const r = new Float32Array(128).fill(-k / 8);
    assert.equal(tap.process([[l, r]]), true);
  }
  assert.equal(packets.length, 1);
  const pcm = new Float32Array(packets[0]);
  assert.equal(pcm.length, 2048);
  assert.equal(pcm[256], 0.125);
  assert.equal(pcm[257], -0.125);
  assert.equal(pcm[2046], 0.875);
  assert.equal(pcm[2047], -0.875);
  for (let k = 0; k < 8; k++) tap.process([[new Float32Array(128).fill(0.25)]]);
  assert.equal(packets.length, 2);
  assert.ok(new Float32Array(packets[1]).every((sample) => sample === 0.25));
});
