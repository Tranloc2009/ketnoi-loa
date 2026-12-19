import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampDelayMs,
  computeAdaptiveResampleRatio,
  computeCorrelationPeak,
  computeLatencyCompensation,
  computeSpeakerStagePositions,
  estimateClockDriftPpm,
  formatDuration,
  generateLogChirp,
  rejectMeasurementOutliers,
} from './syncEngine';

test('computeLatencyCompensation matches TargetLatency - MeasuredLatency formula', () => {
  const res = computeLatencyCompensation([
    { id: 'jbl', measuredLatencyMs: 120, manualDelayMs: 0 },
    { id: 'marshall', measuredLatencyMs: 180, manualDelayMs: 0 },
    { id: 'sony', measuredLatencyMs: 230, manualDelayMs: 10 },
  ]);

  assert.equal(res.targetLatencyMs, 230);
  assert.equal(res.compensations.jbl.autoMs, 110);
  assert.equal(res.compensations.marshall.autoMs, 50);
  assert.equal(res.compensations.sony.autoMs, 0);
  assert.equal(res.compensations.sony.totalMs, 10);
});

test('computeLatencyCompensation does not invent latency when unmeasured', () => {
  const res = computeLatencyCompensation([
    { id: 'a', measuredLatencyMs: null, manualDelayMs: 25 },
  ]);
  assert.equal(res.targetLatencyMs, null);
  assert.equal(res.compensations.a.autoMs, 0);
  assert.equal(res.compensations.a.totalMs, 25);
});

test('delay clamping, clock drift estimation, and adaptive resample ratio stay bounded', () => {
  assert.equal(clampDelayMs(-50), 0);
  assert.equal(clampDelayMs(1250), 1000);
  assert.equal(clampDelayMs(42.6), 43);

  // Simulated +50 ppm drift: +0.05 ms/s
  const ppm = estimateClockDriftPpm([
    { elapsedSec: 0, errorMs: 0 },
    { elapsedSec: 10, errorMs: 0.5 },
    { elapsedSec: 20, errorMs: 1.0 },
    { elapsedSec: 30, errorMs: 1.5 },
  ]);
  assert.ok(Math.abs(ppm - 50) < 0.5);
  assert.ok(computeAdaptiveResampleRatio(ppm) < 1);
  assert.equal(computeAdaptiveResampleRatio(99999), 1 - 400 / 1_000_000);
});

test('computeSpeakerStagePositions layouts are symmetric and match count', () => {
  assert.equal(computeSpeakerStagePositions(0).length, 0);
  assert.equal(computeSpeakerStagePositions(1)[0].x, 0);

  const two = computeSpeakerStagePositions(2);
  assert.equal(two.length, 2);
  assert.equal(two[0].x, -two[1].x);

  const three = computeSpeakerStagePositions(3);
  assert.equal(three.length, 3);
  assert.equal(three[1].x, 0);
  assert.equal(three[0].x, -three[2].x);

  assert.equal(computeSpeakerStagePositions(4).length, 4);
  assert.equal(computeSpeakerStagePositions(6).length, 6);
});

test('chirp cross-correlation accurately recovers injected acoustic arrival delay', () => {
  const sr = 24000;
  const chirp = generateLogChirp(sr, 0.12, 400, 3800);
  const injectedMs = 175;
  const delaySamples = Math.round((injectedMs / 1000) * sr);
  const recording = new Float32Array(sr);
  recording.set(chirp, delaySamples);

  const peak = computeCorrelationPeak(recording, chirp, sr, 0, 800);
  assert.ok(Math.abs(peak.arrivalMs - injectedMs) <= 2, `expected ~${injectedMs}ms, got ${peak.arrivalMs}ms`);
  assert.ok(peak.snrDb > 10);
  assert.ok(peak.confidence > 0.5);
});

test('outlier rejection flags low SNR and extreme arrival time outliers', () => {
  const filtered = rejectMeasurementOutliers([
    { speakerId: '1', speakerName: 'JBL', arrivalMs: 120, snrDb: 18, confidence: 0.9, rejected: false },
    { speakerId: '2', speakerName: 'Marshall', arrivalMs: 165, snrDb: 16, confidence: 0.85, rejected: false },
    { speakerId: '3', speakerName: 'Noisy', arrivalMs: 210, snrDb: 2.1, confidence: 0.1, rejected: false },
    { speakerId: '4', speakerName: 'Outlier', arrivalMs: 920, snrDb: 14, confidence: 0.7, rejected: false },
  ]);

  assert.equal(filtered[0].rejected, false);
  assert.equal(filtered[1].rejected, false);
  assert.equal(filtered[2].rejected, true);
  assert.equal(filtered[3].rejected, true);
});

test('formatDuration outputs tabular m:ss strings', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(243.8), '4:03');
});
