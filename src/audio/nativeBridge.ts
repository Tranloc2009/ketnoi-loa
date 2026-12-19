import type { NativeEngineStatus } from '../types/syncbeat';

export const DEFAULT_NATIVE_LOOPBACK_URL = 'http://127.0.0.1:48731';

/**
 * Checks whether the optional Windows C# .NET Native Audio Engine is running
 * on loopback (127.0.0.1). Fails fast and silently when running in browser-only
 * or Linux preview environments so there are zero intrusive console errors.
 */
export async function probeWindowsNativeEngine(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
  timeoutMs = 900,
): Promise<NativeEngineStatus> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return {
        connected: false,
        url: baseUrl,
        version: null,
        osHint: null,
        lastCheckedAt: Date.now(),
        error: `Phản hồi không hợp lệ (${res.status})`,
      };
    }
    const data = (await res.json()) as {
      engine?: string;
      version?: string;
      os?: string;
    };
    return {
      connected: data.engine === 'syncbeat-native',
      url: baseUrl,
      version: data.version ?? null,
      osHint: data.os ?? 'Windows WASAPI',
      lastCheckedAt: Date.now(),
      error: null,
    };
  } catch {
    return {
      connected: false,
      url: baseUrl,
      version: null,
      osHint: null,
      lastCheckedAt: Date.now(),
      error: null,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function pushEqToNativeEngine(
  targetId: 'master' | string,
  config: unknown,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  try {
    const endpoint =
      targetId === 'master'
        ? `${baseUrl}/api/eq/master`
        : `${baseUrl}/api/eq/speaker/${encodeURIComponent(targetId)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    return res.ok;
  } catch {
    return false;
  }
}
