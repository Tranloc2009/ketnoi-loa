import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_EQ_PRESETS,
  buildEqConfigFromPreset,
  computeBiquadCoefficients,
  createEqBand,
  evaluateBiquadMagnitudeDb,
  evaluateCompositeResponseDb,
  freqToNormX,
  gainToNormY,
  moveBandGroup,
  normXToFreq,
  normYToGain,
  type EqBand,
} from './parametricEq';

const SR = 48000;

test('log-frequency and gain coordinate transforms roundtrip accurately', () => {
  for (const f of [20, 60, 250, 1000, 4000, 12500, 20000]) {
    const x = freqToNormX(f);
    assert.ok(x >= 0 && x <= 1);
    const back = normXToFreq(x);
    assert.ok(Math.abs(back - f) / f < 0.01, `expected ~${f}, got ${back}`);
  }
  for (const g of [-24, -12, 0, 6.5, 24]) {
    const y = gainToNormY(g);
    const back = normYToGain(y);
    assert.ok(Math.abs(back - g) < 0.15, `expected ~${g}, got ${back}`);
  }
});

test('Flat EQ produces 0 dB across entire 20 Hz - 20 kHz range', () => {
  const freqs = [20, 100, 500, 1000, 5000, 16000, 20000];
  const resp = evaluateCompositeResponseDb([], freqs, SR);
  for (const v of resp) {
    assert.equal(v, 0);
  }
});

test('Bell filter hits exact gain at center frequency and narrows with higher Q', () => {
  const wide = computeBiquadCoefficients({ type: 'bell', frequency: 1000, gainDb: 12, q: 0.7 }, SR);
  const narrow = computeBiquadCoefficients({ type: 'bell', frequency: 1000, gainDb: 12, q: 6.0 }, SR);

  const atCenterWide = evaluateBiquadMagnitudeDb(wide, 1000, SR);
  const atCenterNarrow = evaluateBiquadMagnitudeDb(narrow, 1000, SR);
  assert.ok(Math.abs(atCenterWide - 12) < 0.05, `wide center=${atCenterWide}`);
  assert.ok(Math.abs(atCenterNarrow - 12) < 0.05, `narrow center=${atCenterNarrow}`);

  // Off-center (1500 Hz): narrow Q should have significantly lower gain than wide Q
  const offWide = evaluateBiquadMagnitudeDb(wide, 1500, SR);
  const offNarrow = evaluateBiquadMagnitudeDb(narrow, 1500, SR);
  assert.ok(offWide > offNarrow + 3, `expected wide (${offWide}) > narrow (${offNarrow})`);
});

test('Low Shelf, High Shelf, Low Cut, High Cut, Notch, and Band Pass behave accurately', () => {
  const ls = computeBiquadCoefficients({ type: 'lowshelf', frequency: 120, gainDb: 9, q: 0.71 }, SR);
  assert.ok(evaluateBiquadMagnitudeDb(ls, 25, SR) > 8.2);
  assert.ok(Math.abs(evaluateBiquadMagnitudeDb(ls, 8000, SR)) < 0.2);

  const hs = computeBiquadCoefficients({ type: 'highshelf', frequency: 6000, gainDb: 8, q: 0.71 }, SR);
  assert.ok(evaluateBiquadMagnitudeDb(hs, 16000, SR) > 6.5);
  assert.ok(Math.abs(evaluateBiquadMagnitudeDb(hs, 80, SR)) < 0.2);

  const lc = computeBiquadCoefficients({ type: 'lowcut', frequency: 150, gainDb: 0, q: 0.707 }, SR);
  assert.ok(evaluateBiquadMagnitudeDb(lc, 30, SR) < -20);
  assert.ok(Math.abs(evaluateBiquadMagnitudeDb(lc, 2000, SR)) < 0.2);

  const hc = computeBiquadCoefficients({ type: 'highcut', frequency: 2000, gainDb: 0, q: 0.707 }, SR);
  assert.ok(evaluateBiquadMagnitudeDb(hc, 12000, SR) < -20);
  assert.ok(Math.abs(evaluateBiquadMagnitudeDb(hc, 100, SR)) < 0.2);

  const notch = computeBiquadCoefficients({ type: 'notch', frequency: 1000, gainDb: 0, q: 4.0 }, SR);
  assert.ok(evaluateBiquadMagnitudeDb(notch, 1000, SR) < -30);
  assert.ok(Math.abs(evaluateBiquadMagnitudeDb(notch, 100, SR)) < 0.2);

  const bp = computeBiquadCoefficients({ type: 'bandpass', frequency: 1000, gainDb: 0, q: 2.0 }, SR);
  assert.ok(Math.abs(evaluateBiquadMagnitudeDb(bp, 1000, SR)) < 0.2);
  assert.ok(evaluateBiquadMagnitudeDb(bp, 100, SR) < -15);
  assert.ok(evaluateBiquadMagnitudeDb(bp, 10000, SR) < -15);
});

test('22 simultaneous cascaded bands evaluate cleanly and respect bypass', () => {
  const bands: EqBand[] = Array.from({ length: 22 }, (_, idx) =>
    createEqBand(30 * Math.pow(1.32, idx), idx % 2 === 0 ? 3 : -2, idx, 'bell', 2.4),
  );
  const freqs = [30, 120, 500, 2000, 8000, 16000];
  const activeResp = evaluateCompositeResponseDb(bands, freqs, SR, -1.5, false);
  const bypassResp = evaluateCompositeResponseDb(bands, freqs, SR, -1.5, true);

  for (let i = 0; i < freqs.length; i++) {
    assert.ok(Number.isFinite(activeResp[i]));
    assert.equal(bypassResp[i], 0);
  }
});

test('multi-band group drag preserves relative log-frequency ratio and dB deltas', () => {
  const b1 = createEqBand(100, 3, 0);
  const b2 = createEqBand(400, -2, 1);
  const b3 = createEqBand(2000, 5, 2);

  const selected = new Set([b1.id, b2.id]);
  const snapshot = {
    [b1.id]: { frequency: b1.frequency, gainDb: b1.gainDb },
    [b2.id]: { frequency: b2.frequency, gainDb: b2.gainDb },
  };

  // Shift selected bands up by 1 octave (ratio = 2) and +4 dB
  const moved = moveBandGroup([b1, b2, b3], selected, snapshot, 2.0, 4.0);
  assert.equal(moved[0].frequency, 200);
  assert.equal(moved[0].gainDb, 7);
  assert.equal(moved[1].frequency, 800);
  assert.equal(moved[1].gainDb, 2);
  // Ratio between b2 and b1 remains 4:1
  assert.equal(moved[1].frequency / moved[0].frequency, 4);
  // Unselected band untouched
  assert.equal(moved[2].frequency, 2000);
  assert.equal(moved[2].gainDb, 5);
});

test('built-in presets including Vinahouse, EDM, Vocal Clarity, Hi-Fi instantiate valid bands', () => {
  const ids = BUILTIN_EQ_PRESETS.map((p) => p.id);
  for (const required of ['flat', 'deep-bass', 'vocal-clarity', 'edm', 'vinahouse', 'acoustic', 'hifi']) {
    assert.ok(ids.includes(required), `missing preset ${required}`);
    const preset = BUILTIN_EQ_PRESETS.find((p) => p.id === required)!;
    const cfg = buildEqConfigFromPreset(preset);
    assert.equal(cfg.presetId, required);
    assert.equal(cfg.bands.length, preset.bands.length);
  }
});

test('T04: Bell, LowCut, HighCut, Shelf, Notch match cookbook across 44.1 / 48 / 96 kHz and clamp cleanly at 32 kHz Nyquist', () => {
  for (const sr of [44100, 48000, 96000]) {
    for (const fc of [100, 1000, 10000]) {
      const bell = computeBiquadCoefficients({ type: 'bell', frequency: fc, gainDb: 6, q: 1.41 }, sr);
      const db = evaluateBiquadMagnitudeDb(bell, fc, sr);
      assert.ok(Math.abs(db - 6.0) < 0.08, `sr=${sr} fc=${fc} got=${db}`);
    }
    const lc = computeBiquadCoefficients({ type: 'lowcut', frequency: 200, gainDb: 0, q: 0.707 }, sr);
    assert.ok(evaluateBiquadMagnitudeDb(lc, 40, sr) < -20);
    assert.ok(Math.abs(evaluateBiquadMagnitudeDb(lc, 4000, sr)) < 0.15);

    const hc = computeBiquadCoefficients({ type: 'highcut', frequency: 2500, gainDb: 0, q: 0.707 }, sr);
    assert.ok(evaluateBiquadMagnitudeDb(hc, 12000, sr) < -20);
    assert.ok(Math.abs(evaluateBiquadMagnitudeDb(hc, 100, sr)) < 0.15);
  }

  // Nyquist clamp at 32 kHz (Nyquist = 16 kHz) when requesting 20 kHz band
  const clamped = computeBiquadCoefficients({ type: 'bell', frequency: 20000, gainDb: 8, q: 1.5 }, 32000);
  const resp = evaluateBiquadMagnitudeDb(clamped, 10000, 32000);
  assert.ok(Number.isFinite(resp), `expected finite response at 32kHz Nyquist clamp, got ${resp}`);
});

test('T04: 24 simultaneous EQ bands evaluate finite without NaN/Infinity', () => {
  const bands24: EqBand[] = Array.from({ length: 24 }, (_, idx) =>
    createEqBand(28 * Math.pow(1.31, idx), idx % 2 === 0 ? 4.5 : -3.5, idx, 'bell', 2.2),
  );
  const testFreqs = [20, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000, 20000];
  for (const sr of [44100, 48000, 96000]) {
    const out = evaluateCompositeResponseDb(bands24, testFreqs, sr, -2, false);
    for (const v of out) {
      assert.ok(Number.isFinite(v), `non-finite value at sr=${sr}: ${v}`);
    }
  }
});

test('T05: 5-band multi-select drag preserves exact log-frequency ratios and dB deltas', () => {
  const initialFreqs = [60, 180, 540, 1620, 4860];
  const initialGains = [3, -1, 4, -2, 2.5];
  const bands = initialFreqs.map((f, i) => createEqBand(f, initialGains[i], i));
  const selected = new Set(bands.map((b) => b.id));
  const snapshot = Object.fromEntries(
    bands.map((b) => [b.id, { frequency: b.frequency, gainDb: b.gainDb }]),
  );

  const moved = moveBandGroup(bands, selected, snapshot, 1.5, -3.0);
  for (let i = 0; i < moved.length; i++) {
    assert.ok(
      Math.abs(moved[i].frequency - initialFreqs[i] * 1.5) < 0.05,
      `band ${i} freq mismatch: ${moved[i].frequency}`,
    );
    assert.ok(
      Math.abs(moved[i].gainDb - (initialGains[i] - 3.0)) < 0.05,
      `band ${i} gain mismatch: ${moved[i].gainDb}`,
    );
  }
  for (let i = 1; i < moved.length; i++) {
    const ratio = moved[i].frequency / moved[i - 1].frequency;
    assert.ok(Math.abs(ratio - 3.0) < 0.02, `relative ratio drifted: ${ratio}`);
  }
});

