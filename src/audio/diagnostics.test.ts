import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveTruthfulSpeakerStatus,
  makeStableSpeakerEqKey,
  resolveRuntimeBackendLabel,
} from './nativeBridge';

test('deriveTruthfulSpeakerStatus never reports STREAMING when renderer is not ready or no signal flows', () => {
  assert.equal(
    deriveTruthfulSpeakerStatus({
      muted: false,
      disconnected: false,
      rendererReady: false,
      hasError: false,
      sourceActive: true,
      signalDetected: true,
    }),
    'AVAILABLE',
  );

  assert.equal(
    deriveTruthfulSpeakerStatus({
      muted: false,
      disconnected: false,
      rendererReady: true,
      hasError: false,
      sourceActive: true,
      signalDetected: false,
    }),
    'READY',
  );

  assert.equal(
    deriveTruthfulSpeakerStatus({
      muted: false,
      disconnected: false,
      rendererReady: true,
      hasError: false,
      sourceActive: true,
      signalDetected: true,
    }),
    'STREAMING',
  );

  assert.equal(
    deriveTruthfulSpeakerStatus({
      muted: true,
      disconnected: false,
      rendererReady: true,
      hasError: false,
      sourceActive: true,
      signalDetected: true,
    }),
    'MUTED',
  );

  assert.equal(
    deriveTruthfulSpeakerStatus({
      muted: false,
      disconnected: true,
      rendererReady: true,
      hasError: false,
      sourceActive: true,
      signalDetected: true,
    }),
    'DISCONNECTED',
  );

  assert.equal(
    deriveTruthfulSpeakerStatus({
      muted: false,
      disconnected: false,
      rendererReady: true,
      hasError: true,
      sourceActive: true,
      signalDetected: true,
    }),
    'ERROR',
  );
});

test('makeStableSpeakerEqKey isolates win, web, and demo endpoint namespaces', () => {
  const winKey = makeStableSpeakerEqKey({
    id: 'sp_1',
    endpointId: '{0.0.0.00000000}.{abc-123}',
    sourceNamespace: 'win',
    isDemo: false,
  });
  const webKey = makeStableSpeakerEqKey({
    id: 'sp_2',
    endpointId: '{0.0.0.00000000}.{abc-123}',
    sourceNamespace: 'web',
    isDemo: false,
  });
  const demoKey = makeStableSpeakerEqKey({
    id: 'demo_jbl',
    endpointId: 'demo_jbl-cylindrical',
    isDemo: true,
  });

  assert.equal(winKey, 'win:{0.0.0.00000000}.{abc-123}');
  assert.equal(webKey, 'web:{0.0.0.00000000}.{abc-123}');
  assert.notEqual(winKey, webKey);
  assert.equal(demoKey, 'demo:demo_jbl-cylindrical');
});

test('resolveRuntimeBackendLabel accurately distinguishes WINDOWS NATIVE, WEB FALLBACK, and DEMO', () => {
  assert.equal(resolveRuntimeBackendLabel(true, []), 'WINDOWS NATIVE');
  assert.equal(resolveRuntimeBackendLabel(true, [{ isDemo: true }]), 'WINDOWS NATIVE');
  assert.equal(resolveRuntimeBackendLabel(false, []), 'WEB FALLBACK');
  assert.equal(resolveRuntimeBackendLabel(false, [{ isDemo: false }]), 'WEB FALLBACK');
  assert.equal(resolveRuntimeBackendLabel(false, [{ isDemo: true }, { isDemo: false }]), 'WEB FALLBACK');
  assert.equal(resolveRuntimeBackendLabel(false, [{ isDemo: true }]), 'DEMO');
});
