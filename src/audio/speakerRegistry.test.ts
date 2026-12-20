import test from 'node:test';
import assert from 'node:assert/strict';
import { inferConnectionType, matchSpeakerAsset } from './speakerRegistry';

test('matches speaker brands and models to appropriate 3D assets', () => {
  assert.equal(matchSpeakerAsset('JBL Charge 5 Stereo').assetId, 'jbl-cylindrical');
  assert.equal(matchSpeakerAsset('JBL PartyBox Stage 320').assetId, 'jbl-partybox');
  assert.equal(matchSpeakerAsset('Marshall Emberton II').assetId, 'marshall-amp');
  assert.equal(matchSpeakerAsset('Sony SRS-XP500 Stereo').assetId, 'sony-tower');
  assert.equal(matchSpeakerAsset('Bose Flex SE SoundLink').assetId, 'bose-compact');
  assert.equal(matchSpeakerAsset('Sony ULT Field 1').assetId, 'sony-ult');
  assert.equal(matchSpeakerAsset('Harman Kardon Onyx Studio 8').assetId, 'harman-dome');
  assert.equal(matchSpeakerAsset('Unknown Generic DAC Output').assetId, 'studio-monitor');
});

test('infers speaker connection type from endpoint name', () => {
  assert.equal(inferConnectionType('JBL Flip 6 Bluetooth Stereo'), 'bluetooth');
  assert.equal(inferConnectionType('Focusrite Scarlett USB Audio'), 'usb');
  assert.equal(inferConnectionType('LG UltraGear HDMI'), 'hdmi');
  assert.equal(inferConnectionType('Realtek Headphones (AUX)'), 'aux');
  assert.equal(inferConnectionType('Laptop Internal Speaker'), 'internal');
});
