import test from 'node:test';
import assert from 'node:assert/strict';
import '../../public/phone-signal.js';
import {
  buildRoomCalibrationPlan,
  computeAutoEq,
  computeLevelTrim,
  computeRoomCorrection,
  evaluateMonoBassFoldSafety,
  planBassAllocation,
} from './v3DspPlanner';
import { generatePlanV3Stereo, ISO_THIRD_OCTAVE_BANDS, type RoomReportV3 } from './v3SignalPlan';

function makeReport(overrides: Partial<RoomReportV3> = {}): RoomReportV3 {
  const flat = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  const snr = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(35);
  return {
    mode: 'v3-room',
    planVersion: 'syncbeat-plan-v3',
    positionIndex: 0,
    sampleRateHz: 48000,
    durationSec: 20,
    clockDriftPpm: 0,
    clipSamples: 0,
    noiseFloorDbfs: -60,
    delta: 0,
    delays: [0, 0, 0, 0, 0],
    quality: 85,
    relativeLevelDb: 0,
    levelReliable: true,
    agcWarning: false,
    aRepeatDiffDb: 0.2,
    bRepeatDiffDb: 0.2,
    bandsHz: [...ISO_THIRD_OCTAVE_BANDS],
    magA: [...flat],
    magB: [...flat],
    magSum: [...flat],
    snrA: [...snr],
    snrB: [...snr],
    snrSum: [...snr],
    ...overrides,
  };
}

test('Level trim attenuates louder speaker safely, rejects AGC, and caps at -9 dB', () => {
  const t1 = computeLevelTrim([makeReport({ relativeLevelDb: 4.2 })]);
  assert.equal(t1.trimADb, -4.2);
  assert.equal(t1.trimBDb, 0);
  assert.equal(t1.reliable, true);

  const t2 = computeLevelTrim([makeReport({ relativeLevelDb: -12.5 })]);
  assert.equal(t2.trimADb, 0);
  assert.equal(t2.trimBDb, -9.0);
  assert.ok(t2.warning?.includes('9 dB'));

  const tAgc = computeLevelTrim([makeReport({ relativeLevelDb: 5.0, levelReliable: false, agcWarning: true, aRepeatDiffDb: 3.1 })]);
  assert.equal(tAgc.trimADb, 0);
  assert.equal(tAgc.trimBDb, 0);
  assert.equal(tAgc.reliable, false);
});

test('Bass allocation respects endpointId, detects inverse-phase mono fold, and avoids boosting Sony', () => {
  const plan = planBassAllocation({
    mode: 'sony-bass',
    endpointA: 'win-sony',
    endpointB: 'win-bose',
    preferredBassOwnerId: 'win-sony',
    report: makeReport(),
    channelSplit: false,
  });
  assert.equal(plan.bassOwnerEndpointId, 'win-sony');
  assert.equal(plan.partnerEndpointId, 'win-bose');
  assert.ok(plan.shelfCutDb <= 0);
  assert.equal(plan.monoBassFold, false);

  const phaseCheck = evaluateMonoBassFoldSafety(0.5, -0.5);
  assert.equal(phaseCheck.safe, false);
});

test('Auto EQ cuts +5 dB @ 160 Hz peak, ignores -15 dB null @ 100 Hz, and enforces default cut-only', () => {
  const magA = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  const idx160 = ISO_THIRD_OCTAVE_BANDS.indexOf(160);
  const idx100 = ISO_THIRD_OCTAVE_BANDS.indexOf(100);
  magA[idx160] = -15; // +5 dB peak
  magA[idx100] = -35; // -15 dB deep null
  const rep = makeReport({ magA });

  const auto = computeAutoEq({
    reports: [rep],
    bassPlan: planBassAllocation({
      mode: 'full-range', endpointA: 'A', endpointB: 'B',
      preferredBassOwnerId: null, report: rep, channelSplit: false,
    }),
    endpointA: 'A',
    endpointB: 'B',
    sampleRateA: 48000,
    sampleRateB: 44100,
    target: 'natural',
    intensityPct: 100,
    allowBoost: false,
  });

  assert.ok(auto.speakerEqA.bands.length >= 1 && auto.speakerEqA.bands.length <= 6);
  const cut160 = auto.speakerEqA.bands.find((b) => Math.abs(b.frequency - 160) < 35);
  assert.ok(cut160 && cut160.gainDb < -2, 'Expected negative cut near 160 Hz');
  assert.ok(auto.speakerEqA.bands.every((b) => b.gainDb <= 0), 'Default Auto EQ must not boost');
  assert.ok(auto.speakerEqA.bands.every((b) => Math.abs(b.frequency - 100) > 20 || b.gainDb <= 0), 'Deep null must never be boosted');
});

test('Room correction cuts shared 80 Hz peak across 3 points and ignores single-point peak', () => {
  const idx80 = ISO_THIRD_OCTAVE_BANDS.indexOf(80);
  const idx200 = ISO_THIRD_OCTAVE_BANDS.indexOf(200);
  const mk = (extra200: number, pos: number) => {
    const magSum = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
    magSum[idx80] = -14; // shared +6 dB peak at all 3 positions
    magSum[idx200] = -20 + extra200; // isolated peak at 1 position only
    return makeReport({ positionIndex: pos, magSum });
  };
  const emptyEq = { bands: [], preampDb: 0, bypass: true, presetId: 'flat' };
  const room = computeRoomCorrection({
    reports: [mk(0, 0), mk(0, 1), mk(7, 2)],
    autoEqA: emptyEq,
    autoEqB: emptyEq,
    target: 'natural',
    intensityPct: 100,
  });

  assert.equal(room.singlePointLimited, false);
  assert.equal(room.recommendedBypass, false);
  assert.ok(room.roomEq.bands.some((b) => Math.abs(b.frequency - 80) <= 10 && b.gainDb < -2));
  assert.ok(room.roomEq.bands.every((b) => Math.abs(b.frequency - 200) > 25), 'Single-point peak must not be cut globally');
  assert.ok(room.afterErrorDb < room.beforeErrorDb);
  assert.ok(room.pointVarianceMaxDb >= 6.0);
});

test('End-to-end pipeline: generatePlanV3Stereo -> room simulation -> syncbeatAnalyzeRoomV3 -> buildRoomCalibrationPlan', () => {
  const { left, right, sampleRate } = generatePlanV3Stereo(48000);
  const delayFrames = Math.round(0.085 * sampleRate); // B arrives 85 ms later
  const pad = Math.round(0.8 * sampleRate);
  const rec = new Float32Array(left.length + pad * 2 + delayFrames);
  const gainB = Math.pow(10, -4.5 / 20);
  for (let i = 0; i < left.length; i++) {
    rec[pad + i] += left[i];
    rec[pad + delayFrames + i] += right[i] * gainB;
  }
  const analyzed = (globalThis as unknown as {
    syncbeatAnalyzeRoomV3: (s: Float32Array, r: number, o?: { positionIndex?: number }) => RoomReportV3;
  }).syncbeatAnalyzeRoomV3(rec, sampleRate, { positionIndex: 0 });

  const profile = buildRoomCalibrationPlan({
    roomName: 'Phòng khách Lộc',
    endpointA: 'win-sony-48k',
    endpointB: 'win-bose-44k',
    nameA: 'Sony SRS-XP500',
    nameB: 'Bose Flex SE',
    sampleRateA: 48000,
    sampleRateB: 44100,
    reports: [analyzed],
    bassMode: 'sony-bass',
    preferredBassOwnerId: 'win-sony-48k',
    targetCurve: 'natural',
    intensityPct: 80,
    allowBoost: false,
    currentDelayAMs: 0,
    currentDelayBMs: 0,
    referenceVolumes: { 'win-sony-48k': 0.8, 'win-bose-44k': 0.8 },
    channelRoles: { 'win-sony-48k': 'stereo', 'win-bose-44k': 'stereo' },
    manualBaselineFingerprint: 'flat:0',
  });

  assert.equal(profile.verification, 'computed');
  assert.ok(Math.abs(profile.delayAMs - 85) <= 1, `expected delayA ~85ms got ${profile.delayAMs}`);
  assert.equal(profile.delayBMs, 0);
  assert.ok(Math.abs(profile.levelTrim.trimADb - (-4.5)) <= 0.5, `expected trimA ~-4.5 dB got ${profile.levelTrim.trimADb}`);
  assert.equal(profile.bassPlan.bassOwnerEndpointId, 'win-sony-48k');
});
