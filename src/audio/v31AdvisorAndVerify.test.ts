import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRoomCalibrationPlan,
  evaluateVerificationAndSelectBest,
} from './v3DspPlanner';
import { ISO_THIRD_OCTAVE_BANDS, type RoomReportV3 } from './v3SignalPlan';
import {
  buildSanitizedAdvisorMetrics,
  computeGhostArrowTarget,
  computeLocalPlacementAdvice,
  DEFAULT_ROOM_LAYOUT,
  validatePlacementAdvice,
} from './placementAdvisor';
import {
  loadPreviousRoomProfileV3,
  saveRoomProfileV3,
} from './roomProfileStore';

function mkReport(overrides: Partial<RoomReportV3> = {}): RoomReportV3 {
  const flat = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  const snr = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(36);
  return {
    mode: 'v3-room', planVersion: 'syncbeat-plan-v3', positionIndex: 0, sampleRateHz: 48000,
    durationSec: 19.8, clockDriftPpm: 5, clipSamples: 0, noiseFloorDbfs: -62,
    delta: 0, delays: [0, 0, 0, 0, 0], quality: 88, relativeLevelDb: 0, levelReliable: true,
    agcWarning: false, aRepeatDiffDb: 0.2, bRepeatDiffDb: 0.2,
    bandsHz: [...ISO_THIRD_OCTAVE_BANDS], magA: [...flat], magB: [...flat], magSum: [...flat],
    snrA: [...snr], snrB: [...snr], snrSum: [...snr],
    ...overrides,
  };
}

test('Verification selector commits improved profile, rejects clipping/degraded, and persists rollback across restart', () => {
  const idx80 = ISO_THIRD_OCTAVE_BANDS.indexOf(80);
  const baseSum = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  baseSum[idx80] = -14; // +6 dB bass peak before calibration
  const baseReport = mkReport({ delta: 65, relativeLevelDb: 4.0, magSum: baseSum });

  const candidate = buildRoomCalibrationPlan({
    roomName: 'Phòng Lộc',
    endpointA: 'win-sony', endpointB: 'win-bose', nameA: 'Sony', nameB: 'Bose',
    sampleRateA: 48000, sampleRateB: 44100, reports: [baseReport],
    bassMode: 'sony-bass', preferredBassOwnerId: 'win-sony',
    targetCurve: 'deep-bass', intensityPct: 85, allowBoost: false,
    currentDelayAMs: 0, currentDelayBMs: 0,
    referenceVolumes: { 'win-sony': 0.8, 'win-bose': 0.8 },
    channelRoles: { 'win-sony': 'stereo', 'win-bose': 'stereo' },
    manualBaselineFingerprint: 'flat',
  });
  assert.equal(candidate.verification, 'computed');

  // 1) Good verified measurement -> accepted & marked 'verified'!
  const verSum = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  verSum[idx80] = -18.5; // peak reduced cleanly
  const goodVer = evaluateVerificationAndSelectBest({
    candidate,
    verifiedReport: mkReport({ delta: 1, relativeLevelDb: 0.4, magSum: verSum }),
    previousProfile: null,
    limiterHitsDelta: 0,
  });
  assert.equal(goodVer.accepted, true);
  assert.equal(goodVer.verified, true);
  assert.equal(goodVer.selectedProfile.verification, 'verified');
  assert.ok(goodVer.afterErrorDb < goodVer.beforeErrorDb);

  // 2) Clipping detected -> rejected & rolls back to previous verified profile!
  const clipVer = evaluateVerificationAndSelectBest({
    candidate,
    verifiedReport: mkReport({ delta: 1, clipSamples: 12, magSum: verSum }),
    previousProfile: goodVer.selectedProfile,
  });
  assert.equal(clipVer.accepted, false);
  assert.equal(clipVer.clippingDetected, true);
  assert.equal(clipVer.selectedProfile.verification, 'verified');

  // 3) Persistence retains previous profile for 1-tap rollback even after app restart
  const store = new Map<string, string>();
  const storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { store.set(k, v); },
  } as Storage;

  saveRoomProfileV3(candidate, storage);
  saveRoomProfileV3(goodVer.selectedProfile, storage);
  const prev = loadPreviousRoomProfileV3('win-sony', 'win-bose', storage);
  assert.ok(prev);
  assert.equal(prev.verification, 'computed');
});

test('Placement advisor strips identifiers, validates schema strictly, and draws ghost arrow only when layout confirmed', () => {
  const idx80 = ISO_THIRD_OCTAVE_BANDS.indexOf(80);
  const magSum = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  magSum[idx80] = -14.5;
  const profile = buildRoomCalibrationPlan({
    roomName: 'Phòng bí mật',
    endpointA: 'win-endpoint-secret-id-A', endpointB: 'win-endpoint-secret-id-B',
    nameA: 'Sony SRS-XP500', nameB: 'Bose Flex SE',
    sampleRateA: 48000, sampleRateB: 44100, reports: [mkReport({ magSum })],
    bassMode: 'sony-bass', preferredBassOwnerId: 'win-endpoint-secret-id-A',
    targetCurve: 'natural', intensityPct: 80, allowBoost: false,
    currentDelayAMs: 0, currentDelayBMs: 0,
    referenceVolumes: {}, channelRoles: {}, manualBaselineFingerprint: 'flat',
  });

  const metrics = buildSanitizedAdvisorMetrics(profile);
  const serialized = JSON.stringify(metrics);
  assert.ok(!serialized.includes('secret-id'), 'Sanitized metrics must never contain endpoint IDs');
  assert.ok(metrics.bassPeakDb >= 5.0);

  // Unknown layout -> ask_layout, no ghost arrow drawn
  const adviceUnknown = computeLocalPlacementAdvice(metrics, DEFAULT_ROOM_LAYOUT);
  assert.equal(adviceUnknown.action, 'ask_layout');
  assert.equal(computeGhostArrowTarget(adviceUnknown, DEFAULT_ROOM_LAYOUT), null);

  // Confirmed corner layout -> try_move + valid ghost arrow
  const cornerLayout = { ...DEFAULT_ROOM_LAYOUT, hasDimensions: true, widthM: 3.8, lengthM: 4.5, sonyNearCorner: true };
  const adviceCorner = computeLocalPlacementAdvice(metrics, cornerLayout);
  assert.equal(adviceCorner.action, 'try_move');
  assert.equal(adviceCorner.speaker, 'sony');
  assert.ok(computeGhostArrowTarget(adviceCorner, cornerLayout) !== null);

  // Strict schema validator rejects bad actions or out-of-range cm
  assert.equal(validatePlacementAdvice({ action: 'delete_files' }), null);
  assert.equal(validatePlacementAdvice({ ...adviceCorner, trialCm: [300, 400] }), null);
  assert.ok(validatePlacementAdvice(adviceCorner) !== null);
});
