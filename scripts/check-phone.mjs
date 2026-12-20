import '../public/phone-signal.js';
import assert from 'node:assert/strict';

// 1. Legacy v2.3 timing checks (preserved)
for (const rate of [44100, 48000]) {
  for (const delta of [-285, -85, 0, 42, 156, 298, 340, null]) {
    let seed = 42;
    const x = Float32Array.from({ length: rate * 9 }, () => (((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5) * 0.025);
    for (let j = 0; j < 7; j++) {
      for (let b = 0; b < 2; b++) {
        if (b && delta === null) continue;
        const start = Math.round((0.125 + j * 1.2 + b * (0.6 + delta / 1000)) * rate);
        for (let k = 0; k < rate * 0.04; k++) {
          const t = k / rate;
          const y = (b ? 0.09 : 0.18) * Math.sin((Math.PI * t) / 0.04) ** 2 * Math.sin(2 * Math.PI * ((b ? 3000 : 800) * t + (b ? -27500 : 27500) * t * t));
          x[start + k] += y;
          x[start + k + 300] += y * 0.3;
        }
      }
    }
    if (delta === null || delta === 340) assert.throws(() => syncbeatMeasure(x, rate));
    else assert.ok(Math.abs(syncbeatMeasure(x, rate).delta - delta) <= 1, `rate=${rate} delta=${delta}`);
  }
}
assert.throws(() => syncbeatMeasure(new Float32Array(48000 * 8), 48000));

// 2. Anti-aliasing test: strong 6 kHz ultrasonic-ish interference must not break 8 kHz chirp detection
{
  const rate = 48000;
  const x = new Float32Array(rate * 9);
  for (let i = 0; i < x.length; i++) x[i] = 0.08 * Math.sin((2 * Math.PI * 6200 * i) / rate);
  for (let j = 0; j < 7; j++) {
    for (let b = 0; b < 2; b++) {
      const start = Math.round((0.15 + j * 1.2 + b * (0.6 + 0.085)) * rate);
      for (let k = 0; k < rate * 0.04; k++) {
        const t = k / rate;
        x[start + k] += 0.16 * Math.sin((Math.PI * t) / 0.04) ** 2 * Math.sin(2 * Math.PI * ((b ? 3000 : 800) * t + (b ? -27500 : 27500) * t * t));
      }
    }
  }
  const r = syncbeatMeasure(x, rate);
  assert.ok(Math.abs(r.delta - 85) <= 1, `expected ~85ms under 6.2kHz interference, got ${r.delta}`);
}

// 3. Stereo anti-phase mono extractor test
{
  const ch0 = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i * 0.1) * 0.5);
  const ch1 = Float32Array.from({ length: 1000 }, (_, i) => -Math.sin(i * 0.1) * 0.5);
  const extracted = syncbeatExtractMono([ch0, ch1]);
  assert.ok(Math.abs(extracted[10] - ch0[10]) < 1e-6);
}

// 4. Helper to synthesize a full syncbeat-plan-v3 room recording
function synthRoomRecording({
  rate = 48000,
  deltaMs = 85,
  gainADb = 0,
  gainBDb = -4.2,
  agcJumpOnA2Db = 0,
  noiseAmp = 0.002,
  leadSec = 0.8,
  tailSec = 0.8,
  truncateEnd = false,
  clip = false,
  filterA = null,
  filterB = null,
  seed = 12345,
} = {}) {
  const p = syncbeatPlanV3;
  const totalSec = leadSec + p.totalDurationSec - p.silencePreSec + tailSec;
  const totalLen = Math.round(totalSec * rate);
  let rng = seed;
  const rec = new Float32Array(totalLen);
  for (let i = 0; i < totalLen; i++) {
    rng = (rng * 16807) % 2147483647;
    rec[i] = ((rng / 2147483647) - 0.5) * noiseAmp * 2;
  }

  const spkA = new Float32Array(totalLen);
  const spkB = new Float32Array(totalLen);
  const linA = Math.pow(10, gainADb / 20);
  const linB = Math.pow(10, gainBDb / 20);
  const baseA = leadSec - p.markerOffsetSec; // Start marker lands at leadSec
  const baseB = baseA + deltaMs / 1000;

  const addChirp = (dst, tStart, dur, f0, f1, amp) => {
    const s0 = Math.round(tStart * rate);
    const len = Math.round(dur * rate);
    const k = (f1 - f0) / (2 * dur);
    for (let i = 0; i < len; i++) {
      const idx = s0 + i;
      if (idx < 0 || idx >= dst.length) continue;
      const t = i / rate;
      const w = Math.sin((Math.PI * i) / len) ** 2;
      dst[idx] += amp * w * Math.sin(2 * Math.PI * (f0 * t + k * t * t));
    }
  };

  addChirp(spkA, baseA + p.markerOffsetSec, p.markerDurSec, p.markerF0, p.markerF1, 0.2);
  if (!truncateEnd) {
    addChirp(spkA, baseA + p.endMarkerOffsetSec, p.markerDurSec, p.markerF0, p.markerF1, 0.2);
  }
  for (let j = 0; j < p.timingCount; j++) {
    const t = p.timingOffsetSec + j * p.timingPeriodSec;
    addChirp(spkA, baseA + t, p.chirpDurSec, p.chirpUpF0, p.chirpUpF1, 0.18);
    addChirp(spkB, baseB + t + p.timingPairGapSec, p.chirpDurSec, p.chirpDownF0, p.chirpDownF1, 0.18);
  }

  const norm = 0.18 / Math.sqrt(p.levelFreqsHz.length);
  for (let b = 0; b < p.levelOrder.length; b++) {
    const isA = p.levelOrder[b] === 0;
    const dst = isA ? spkA : spkB;
    const mult = isA && b === 3 ? Math.pow(10, agcJumpOnA2Db / 20) : 1.0;
    const s0 = Math.round(((isA ? baseA : baseB) + p.levelOffsetSec + b * p.levelSlotSec) * rate);
    const len = Math.round(p.levelBurstSec * rate);
    for (let i = 0; i < len; i++) {
      const idx = s0 + i;
      if (idx < 0 || idx >= dst.length) continue;
      const t = i / rate;
      const fade = Math.min(1, i / (rate * 0.03), (len - 1 - i) / (rate * 0.03));
      let s = 0;
      for (let f = 0; f < p.levelFreqsHz.length; f++) {
        s += Math.sin(2 * Math.PI * p.levelFreqsHz[f] * t + f * 0.73);
      }
      dst[idx] += s * norm * fade * mult;
    }
  }

  const addSweep = (dst, tStart, amp) => {
    const s0 = Math.round(tStart * rate);
    const len = Math.round(p.sweepDurSec * rate);
    const k = Math.log(p.sweepF1 / p.sweepF0);
    const fadeLen = Math.round(rate * 0.02);
    for (let i = 0; i < len; i++) {
      const idx = s0 + i;
      if (idx < 0 || idx >= dst.length) continue;
      const t = i / rate;
      const phase = (2 * Math.PI * p.sweepF0 * p.sweepDurSec * (Math.exp((k * t) / p.sweepDurSec) - 1)) / k;
      const fade = Math.min(1, i / fadeLen, (len - 1 - i) / fadeLen);
      dst[idx] += amp * fade * Math.sin(phase);
    }
  };

  addSweep(spkA, baseA + p.sweepAOffsetSec, 0.16);
  addSweep(spkB, baseB + p.sweepBOffsetSec, 0.16);
  addSweep(spkA, baseA + p.sweepSumOffsetSec, 0.16 * Math.SQRT1_2);
  addSweep(spkB, baseB + p.sweepSumOffsetSec, 0.16 * Math.SQRT1_2);

  if (filterA) filterA(spkA, rate);
  if (filterB) filterB(spkB, rate);

  for (let i = 0; i < totalLen; i++) {
    rec[i] += spkA[i] * linA + spkB[i] * linB;
  }
  if (clip) {
    for (let i = Math.round(rate * 2); i < Math.round(rate * 2.02); i++) rec[i] = 1.0;
  }
  return rec;
}

// Peaking biquad helper for room fixture
function applyBell(buf, rate, f0, gainDb, q) {
  const w0 = (2 * Math.PI * f0) / rate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const A = Math.pow(10, gainDb / 40);
  const a0 = 1 + alpha / A;
  const b0 = (1 + alpha * A) / a0;
  const b1 = (-2 * cosW0) / a0;
  const b2 = (1 - alpha * A) / a0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha / A) / a0;
  let z1 = 0, z2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    buf[i] = y;
  }
}

// 5. Verify v3 Room analysis across both sample rates, signs, level diffs, and room resonances
for (const rate of [44100, 48000]) {
  const rec = synthRoomRecording({
    rate,
    deltaMs: -72,
    gainADb: 0,
    gainBDb: -4.2,
    filterA: (b, sr) => {
      applyBell(b, sr, 160, +5.0, 2.0);
      applyBell(b, sr, 95, -15.0, 3.0);
    },
  });
  const res = syncbeatAnalyzeRoomV3(rec, rate, { positionIndex: 0 });
  assert.equal(res.mode, 'v3-room');
  assert.ok(Math.abs(res.delta - (-72)) <= 1, `v3 timing rate=${rate} expected -72 got ${res.delta}`);
  assert.equal(res.levelReliable, true, `level should be reliable: aDiff=${res.aRepeatDiffDb} bDiff=${res.bRepeatDiffDb}`);
  assert.equal(res.agcWarning, false);
  assert.ok(Math.abs(res.relativeLevelDb - 4.2) <= 0.5, `expected +4.2 dB got ${res.relativeLevelDb}`);
  assert.ok(Math.abs(res.clockDriftPpm) < 250, `unexpected drift ${res.clockDriftPpm}`);

  const idx160 = res.bandsHz.indexOf(160);
  const idx95ish = res.bandsHz.indexOf(100);
  const idx1k = res.bandsHz.indexOf(1000);
  // Note: the cascaded -15 dB Q=3 null at 95 Hz slightly pulls down 160 Hz (~+3.1 dB net peak) and pulls 100 Hz down sharply.
  assert.ok(res.magA[idx160] - res.magA[idx1k] >= 2.8, `expected net peak near 160 Hz, got ${res.magA[idx160] - res.magA[idx1k]} dB`);
  assert.ok(res.magA[idx95ish] - res.magA[idx1k] < -7.0, `expected deep null near 100 Hz, got ${res.magA[idx95ish] - res.magA[idx1k]} dB`);
  // Speaker B had flat response so 160 Hz vs 1 kHz must be within ±0.8 dB!
  assert.ok(Math.abs(res.magB[idx160] - res.magB[idx1k]) <= 0.8, `expected flat B at 160 Hz, got ${res.magB[idx160] - res.magB[idx1k]} dB`);
  // Verify absolute relative level gap in sweep matches -4.2 dB too!
  assert.ok(Math.abs((res.magA[idx1k] - res.magB[idx1k]) - 4.2) <= 0.5, `expected sweep 1kHz diff +4.2 dB, got ${res.magA[idx1k] - res.magB[idx1k]}`);
}

// 5b. Verify isolated +5 dB @ 160 Hz peak accuracy (no adjacent notch)
{
  const rec = synthRoomRecording({
    rate: 48000,
    deltaMs: 298,
    gainADb: -6.0,
    gainBDb: 0,
    filterA: (b, sr) => applyBell(b, sr, 160, +5.0, 1.8),
  });
  const res = syncbeatAnalyzeRoomV3(rec, 48000);
  assert.ok(Math.abs(res.delta - 298) <= 1, `expected +298ms got ${res.delta}`);
  assert.ok(Math.abs(res.relativeLevelDb - (-6.0)) <= 0.5, `expected -6.0 dB got ${res.relativeLevelDb}`);
  const idx160 = res.bandsHz.indexOf(160);
  const idx1k = res.bandsHz.indexOf(1000);
  assert.ok(Math.abs((res.magA[idx160] - res.magA[idx1k]) - 5.0) <= 0.8, `expected +5.0 dB peak at 160 Hz, got ${res.magA[idx160] - res.magA[idx1k]} dB`);
}

// 6. Verify rejection of AGC shift, clipping, truncation, and silence
{
  const agcRec = synthRoomRecording({ deltaMs: 42, gainADb: 0, gainBDb: 0, agcJumpOnA2Db: 4.5 });
  const agcRes = syncbeatAnalyzeRoomV3(agcRec, 48000);
  assert.equal(agcRes.agcWarning, true, 'AGC warning should trigger when A2 shifts by +4.5 dB');
  assert.equal(agcRes.levelReliable, false);

  assert.throws(() => syncbeatAnalyzeRoomV3(synthRoomRecording({ clip: true }), 48000), /cắt đỉnh/);
  assert.throws(() => syncbeatAnalyzeRoomV3(synthRoomRecording({ truncateEnd: true }), 48000), /mốc/);
  assert.throws(() => syncbeatAnalyzeRoomV3(new Float32Array(48000 * 20), 48000), /tín hiệu/);
}

console.log('PASS phone v2.3 timing + v3 anti-alias, stereo extract, markers, A-B-B-A level, sweep peak/null, AGC/clip/truncate/silence checks');
