import test from 'node:test';
import assert from 'node:assert/strict';
import { inferConnectionType, matchSpeakerAsset } from './speakerRegistry';
import { migratePersistedSpeakerAsset } from './persistence';
import type { SpeakerConfig } from '../types/syncbeat';

test('matches speaker brands and models to appropriate 3D assets', () => {
  assert.equal(matchSpeakerAsset('JBL Charge 5 Stereo').assetId, 'jbl-cylindrical');
  assert.equal(matchSpeakerAsset('JBL PartyBox Stage 320').assetId, 'jbl-partybox');
  assert.equal(matchSpeakerAsset('Marshall Emberton II').assetId, 'marshall-amp');
  assert.equal(matchSpeakerAsset('Sony SRS-XP500 Stereo').assetId, 'sony-tower');
  assert.equal(matchSpeakerAsset('Speakers (SRS-XP500)').assetId, 'sony-tower');
  assert.equal(matchSpeakerAsset('Bose Flex SE SoundLink').assetId, 'bose-compact');
  assert.equal(matchSpeakerAsset('Speakers (Bose Flex SE SoundLink)').assetId, 'bose-compact');
  assert.equal(matchSpeakerAsset('Sony ULT Field 1').assetId, 'sony-ult');
  assert.equal(matchSpeakerAsset('Harman Kardon Onyx Studio 8').assetId, 'harman-dome');
  assert.equal(matchSpeakerAsset('Unknown Generic DAC Output').assetId, 'studio-monitor');
});

test('auto-migrates legacy persisted Bose (harman-dome) and Sony XP500 (sony-ult/marshall-amp) to Blender 3D models', () => {
  const base: Omit<SpeakerConfig, 'id' | 'endpointId' | 'name' | 'brand' | 'model' | 'assetId'> = {
    connectionType: 'bluetooth',
    status: 'READY',
    volume: 1,
    muted: false,
    channelRole: 'stereo',
    manualDelayMs: 0,
    measuredLatencyMs: null,
    compensationDelayMs: 0,
    driftPpm: 0,
    underrunCount: 0,
    stagePosition: { x: 0, z: 0, rotationY: 0 },
  };
  const legacyBose: SpeakerConfig = {
    ...base,
    id: 'bose-1',
    endpointId: 'win-bose',
    name: 'Speakers (Bose Flex SE SoundLink)',
    brand: 'Harman Kardon',
    model: 'Onyx Studio',
    assetId: 'harman-dome',
  };
  const legacySony: SpeakerConfig = {
    ...base,
    id: 'sony-1',
    endpointId: 'win-sony',
    name: 'Speakers (SRS-XP500)',
    brand: 'Sony',
    model: 'ULT Field 1',
    assetId: 'sony-ult',
  };
  assert.equal(migratePersistedSpeakerAsset(legacyBose).assetId, 'bose-compact');
  assert.equal(migratePersistedSpeakerAsset(legacySony).assetId, 'sony-tower');
  // Respects explicit user override when assetManualOverride is set
  assert.equal(
    migratePersistedSpeakerAsset({ ...legacyBose, assetManualOverride: true }).assetId,
    'harman-dome',
  );
});

test('infers speaker connection type from endpoint name', () => {
  assert.equal(inferConnectionType('JBL Flip 6 Bluetooth Stereo'), 'bluetooth');
  assert.equal(inferConnectionType('Speakers (SRS-XP500)'), 'bluetooth');
  assert.equal(inferConnectionType('Speakers (Bose Flex SE SoundLink)'), 'bluetooth');
  assert.equal(inferConnectionType('Focusrite Scarlett USB Audio'), 'usb');
  assert.equal(inferConnectionType('LG UltraGear HDMI'), 'hdmi');
  assert.equal(inferConnectionType('Realtek Headphones (AUX)'), 'aux');
  assert.equal(inferConnectionType('Laptop Internal Speaker'), 'internal');
});
