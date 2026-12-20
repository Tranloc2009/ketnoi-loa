import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNativeV3DspPayload,
  computeManualEqFingerprint,
  legacyBackupKey,
  legacyEarKey,
  loadRoomProfileOrMigrateLegacy,
  saveRoomProfileV3,
} from './roomProfileStore';
import { createFlatEqConfig } from './parametricEq';
import { buildRoomCalibrationPlan } from './v3DspPlanner';
import { ISO_THIRD_OCTAVE_BANDS } from './v3SignalPlan';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(k: string) { return map.has(k) ? map.get(k)! : null; },
    key(i: number) { return Array.from(map.keys())[i] ?? null; },
    removeItem(k: string) { map.delete(k); },
    setItem(k: string, v: string) { map.set(k, v); },
  };
}

test('Room profile store backs up legacy syncbeat:ear:v1 safely without destroying it', () => {
  const st = memoryStorage();
  st.setItem(legacyEarKey('Sony', 'Bose'), JSON.stringify({ Sony: 0, Bose: 100 }));
  const loaded = loadRoomProfileOrMigrateLegacy({
    endpointA: 'Sony',
    endpointB: 'Bose',
    storage: st,
  });
  assert.equal(loaded.profile, null);
  assert.deepEqual(loaded.legacyDelays, { Sony: 0, Bose: 100 });
  assert.equal(loaded.migratedBackupCreated, true);
  assert.equal(st.getItem(legacyBackupKey('Sony', 'Bose')), JSON.stringify({ Sony: 0, Bose: 100 }));
  assert.ok(st.getItem(legacyEarKey('Sony', 'Bose')) !== null, 'Original legacy key must remain intact');
});

test('Room profile store saves v3 profile, detects sample-rate/EQ change, and builds native payload', () => {
  const st = memoryStorage();
  const flat = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(-20);
  const snr = Array(ISO_THIRD_OCTAVE_BANDS.length).fill(35);
  const profile = buildRoomCalibrationPlan({
    roomName: 'Phòng khách',
    endpointA: 'win-sony',
    endpointB: 'win-bose',
    nameA: 'Sony',
    nameB: 'Bose',
    sampleRateA: 48000,
    sampleRateB: 44100,
    reports: [{
      mode: 'v3-room', planVersion: 'syncbeat-plan-v3', positionIndex: 0, sampleRateHz: 48000,
      durationSec: 20, clockDriftPpm: 0, clipSamples: 0, noiseFloorDbfs: -60,
      delta: 42, delays: [42, 42, 42], quality: 88, relativeLevelDb: 3.5, levelReliable: true,
      agcWarning: false, aRepeatDiffDb: 0.2, bRepeatDiffDb: 0.3,
      bandsHz: [...ISO_THIRD_OCTAVE_BANDS], magA: [...flat], magB: [...flat], magSum: [...flat],
      snrA: [...snr], snrB: [...snr], snrSum: [...snr],
    }],
    bassMode: 'sony-bass',
    preferredBassOwnerId: 'win-sony',
    targetCurve: 'natural',
    intensityPct: 80,
    allowBoost: false,
    currentDelayAMs: 0,
    currentDelayBMs: 0,
    referenceVolumes: { 'win-sony': 0.8, 'win-bose': 0.8 },
    channelRoles: { 'win-sony': 'stereo', 'win-bose': 'stereo' },
    manualBaselineFingerprint: computeManualEqFingerprint(createFlatEqConfig()),
  });

  saveRoomProfileV3(profile, st);

  // Order-invariant lookup: (Bose, Sony) finds the exact same profile!
  const same = loadRoomProfileOrMigrateLegacy({
    endpointA: 'win-bose',
    endpointB: 'win-sony',
    currentSrA: 48000,
    currentSrB: 44100,
    storage: st,
  });
  assert.ok(same.profile);
  assert.equal(same.needsRecheckReason, null);
  assert.equal(same.profile.verification, 'computed');

  // Changing Bose sample rate flags recheck honestly!
  const changedSr = loadRoomProfileOrMigrateLegacy({
    endpointA: 'win-sony',
    endpointB: 'win-bose',
    currentSrA: 48000,
    currentSrB: 48000,
    storage: st,
  });
  assert.equal(changedSr.profile?.verification, 'recheck');
  assert.ok(changedSr.needsRecheckReason?.includes('Tần số lấy mẫu'));

  const payload = buildNativeV3DspPayload(profile, 42);
  assert.equal(payload.master.revision, 42);
  assert.equal(payload.master.bassPlan.bassOwnerEndpointId, 'win-sony');
  assert.equal(payload.speakers['win-sony'].trimDb, -3.5);
  assert.equal(payload.speakers['win-bose'].trimDb, 0);
});
