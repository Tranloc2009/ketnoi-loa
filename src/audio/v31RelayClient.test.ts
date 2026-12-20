import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OFFICIAL_RELAY_URL,
  normalizeRelayUrl,
  RELAY_URL_STORAGE_KEY,
  resetRelayUrlToDefault,
  resolveRelayConfig,
  saveRelayUrl,
} from './v31RelayClient';

function withMockEnv(fetchImpl: typeof fetch, fn: () => Promise<void> | void) {
  const storage = new Map<string, string>();
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
    },
  });
  globalThis.fetch = fetchImpl;

  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
      globalThis.fetch = origFetch;
    });
}

test('normalizeRelayUrl validates HTTPS and loopback HTTP URLs while rejecting unsafe URLs', () => {
  assert.equal(
    normalizeRelayUrl('https://syncbeat-relay.tranhuuloc9a42009.workers.dev/'),
    'https://syncbeat-relay.tranhuuloc9a42009.workers.dev',
  );
  assert.equal(normalizeRelayUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.equal(normalizeRelayUrl('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(normalizeRelayUrl('http://192.168.1.9:8787'), '');
  assert.equal(normalizeRelayUrl('https://user:pass@evil.example'), '');
  assert.equal(normalizeRelayUrl('javascript:alert(1)'), '');
});

test('resolveRelayConfig uses official Cloudflare Relay URL by default when no override or env exists', async () => {
  const mockFetch = (async () => ({
    ok: true,
    json: async () => ({ relayUrl: '' }),
  })) as unknown as typeof fetch;

  await withMockEnv(mockFetch, async () => {
    const cfg = await resolveRelayConfig();
    assert.equal(cfg.url, DEFAULT_OFFICIAL_RELAY_URL);
    assert.equal(cfg.source, 'official-default');
  });
});

test('resolveRelayConfig enforces priority: custom valid URL > SYNCBEAT_RELAY_URL env > official Cloudflare default', async () => {
  const mockFetch = (async () => ({
    ok: true,
    json: async () => ({ relayUrl: 'http://127.0.0.1:18787' }),
  })) as unknown as typeof fetch;

  await withMockEnv(mockFetch, async () => {
    const envCfg = await resolveRelayConfig();
    assert.equal(envCfg.url, 'http://127.0.0.1:18787');
    assert.equal(envCfg.source, 'env');

    saveRelayUrl('https://custom-relay.example.com/');
    assert.equal(window.localStorage.getItem(RELAY_URL_STORAGE_KEY), 'https://custom-relay.example.com');

    const customCfg = await resolveRelayConfig();
    assert.equal(customCfg.url, 'https://custom-relay.example.com');
    assert.equal(customCfg.source, 'custom');

    resetRelayUrlToDefault();
    const restoredCfg = await resolveRelayConfig();
    assert.equal(restoredCfg.url, 'http://127.0.0.1:18787');
    assert.equal(restoredCfg.source, 'env');
  });
});
