import type {
  DiscoveredEndpoint,
  EndpointNamespace,
  NativeAudioSessionInfo,
  NativeDiagnosticsSnapshot,
  NativeEngineStatus,
  RuntimeBackendLabel,
  SpeakerConfig,
  SpeakerConnectionStatus,
} from '../types/syncbeat';
import { inferConnectionType } from './speakerRegistry';

export const DEFAULT_NATIVE_LOOPBACK_URL = 'http://127.0.0.1:48731';

// Held strictly in JS memory (never persisted to localStorage / sessionStorage)
let inMemoryNativeToken: string | null = null;

export function getNativeSessionToken(): string | null {
  return inMemoryNativeToken;
}

export function clearNativeSessionToken(): void {
  inMemoryNativeToken = null;
}

/**
 * Stable EQ persistence key scoped by endpoint namespace (win / web / demo)
 * so per-speaker EQ survives reboots without colliding browser deviceIds and Windows IMMDevice IDs.
 */
export function makeStableSpeakerEqKey(
  speaker: Pick<SpeakerConfig, 'id' | 'endpointId' | 'sourceNamespace' | 'isDemo'>,
): string {
  const ns: EndpointNamespace =
    speaker.sourceNamespace ?? (speaker.isDemo ? 'demo' : 'web');
  const rawId = speaker.endpointId || speaker.id;
  return `${ns}:${rawId}`;
}

export function resolveRuntimeBackendLabel(
  nativeConnected: boolean,
  speakers: Array<Pick<SpeakerConfig, 'isDemo'>>,
): RuntimeBackendLabel {
  if (nativeConnected) return 'WINDOWS NATIVE';
  if (speakers.length > 0 && speakers.every((s) => s.isDemo)) return 'DEMO';
  return 'WEB FALLBACK';
}

/**
 * Truthful speaker status derivation separating:
 * - sourceActive (playback or capture running)
 * - rendererReady (output stream actually opened without error)
 * - signalDetected (actual RMS/frames flowing)
 * Never marks STREAMING merely because global play was clicked.
 */
export function deriveTruthfulSpeakerStatus(params: {
  muted: boolean;
  disconnected: boolean;
  rendererReady: boolean;
  hasError: boolean;
  sourceActive: boolean;
  signalDetected: boolean;
}): SpeakerConnectionStatus {
  if (params.disconnected) return 'DISCONNECTED';
  if (params.hasError) return 'ERROR';
  if (params.muted) return 'MUTED';
  if (!params.rendererReady) return 'AVAILABLE';
  if (params.sourceActive && params.signalDetected) return 'STREAMING';
  return 'READY';
}

/**
 * Probes loopback Windows Native Audio Engine and bootstraps an in-memory
 * 256-bit session token when connected. Fails quietly when running in web-only mode.
 */
export async function probeWindowsNativeEngine(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
  timeoutMs = 1000,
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
      inMemoryNativeToken = null;
      return {
        connected: false,
        url: baseUrl,
        version: null,
        osHint: null,
        processLoopbackSupported: false,
        sessionTokenReady: false,
        lastCheckedAt: Date.now(),
        error: `Phản hồi không hợp lệ (${res.status})`,
      };
    }
    const data = (await res.json()) as {
      engine?: string;
      version?: string;
      os?: string;
      processLoopbackSupported?: boolean;
      tokenRequired?: boolean;
    };
    const connected = data.engine === 'syncbeat-native';
    let tokenReady = false;
    if (connected && data.tokenRequired) {
      tokenReady = await bootstrapNativeSession(baseUrl);
    }

    return {
      connected,
      url: baseUrl,
      version: data.version ?? null,
      osHint: data.os ?? 'Windows WASAPI',
      processLoopbackSupported: Boolean(data.processLoopbackSupported),
      sessionTokenReady: tokenReady,
      lastCheckedAt: Date.now(),
      error: null,
    };
  } catch {
    inMemoryNativeToken = null;
    return {
      connected: false,
      url: baseUrl,
      version: null,
      osHint: null,
      processLoopbackSupported: false,
      sessionTokenReady: false,
      lastCheckedAt: Date.now(),
      error: null,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function bootstrapNativeSession(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/session/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean; token?: string };
    if (data.ok && typeof data.token === 'string' && data.token.length >= 16) {
      inMemoryNativeToken = data.token;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function nativePost<T = { ok: boolean; error?: string }>(
  path: string,
  payload: unknown,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<T | null> {
  if (!inMemoryNativeToken) {
    await bootstrapNativeSession(baseUrl);
  }
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (inMemoryNativeToken) {
      headers['X-SyncBeat-Token'] = inMemoryNativeToken;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      // Token expired/restarted; re-bootstrap once
      const ok = await bootstrapNativeSession(baseUrl);
      if (!ok || !inMemoryNativeToken) return null;
      const retry = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-SyncBeat-Token': inMemoryNativeToken,
        },
        body: JSON.stringify(payload),
      });
      return (await retry.json()) as T;
    }
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchNativeDevices(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<DiscoveredEndpoint[]> {
  try {
    const res = await fetch(`${baseUrl}/api/devices`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      devices?: Array<{
        endpointId: string;
        label: string;
        connectionHint?: string;
        isDefault: boolean;
        sampleRateHz: number;
        channels: number;
        deviceState: string;
      }>;
    };
    return (data.devices ?? [])
      .filter((d) => d.deviceState === 'Active')
      .map((d) => ({
        endpointId: d.endpointId,
        sourceNamespace: 'win' as const,
        label: d.label,
        connectionType:
          (d.connectionHint as DiscoveredEndpoint['connectionType']) ??
          inferConnectionType(d.label),
        isDefault: d.isDefault,
        kind: 'audiooutput' as const,
        supportsSinkRouting: true,
        sampleRateHz: d.sampleRateHz,
        channels: d.channels,
      }));
  } catch {
    return [];
  }
}

export async function fetchNativeSessions(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<NativeAudioSessionInfo[]> {
  try {
    const res = await fetch(`${baseUrl}/api/sessions`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { sessions?: NativeAudioSessionInfo[] };
    return data.sessions ?? [];
  } catch {
    return [];
  }
}

export async function fetchNativeDiagnostics(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<NativeDiagnosticsSnapshot | null> {
  try {
    const res = await fetch(`${baseUrl}/api/diagnostics`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as NativeDiagnosticsSnapshot;
  } catch {
    return null;
  }
}

export async function attachNativeOutput(
  speaker: Pick<
    SpeakerConfig,
    'endpointId' | 'name' | 'volume' | 'muted' | 'channelRole' | 'manualDelayMs' | 'compensationDelayMs'
  >,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<{ ok: boolean; error?: string }> {
  const res = await nativePost<{ ok: boolean; error?: string }>(
    '/api/outputs/attach',
    {
      endpointId: speaker.endpointId,
      friendlyName: speaker.name,
      volume: speaker.volume,
      muted: speaker.muted,
      channelRole: speaker.channelRole,
      manualDelayMs: speaker.manualDelayMs,
      compensationDelayMs: speaker.compensationDelayMs,
    },
    baseUrl,
  );
  return res ?? { ok: false, error: 'Không kết nối được Native Engine.' };
}

export async function detachNativeOutput(
  endpointId: string,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>('/api/outputs/detach', { endpointId }, baseUrl);
  return Boolean(res?.ok);
}

export async function updateNativeOutput(
  speaker: Pick<
    SpeakerConfig,
    'endpointId' | 'volume' | 'muted' | 'channelRole' | 'manualDelayMs' | 'compensationDelayMs'
  >,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>(
    '/api/outputs/update',
    {
      endpointId: speaker.endpointId,
      volume: speaker.volume,
      muted: speaker.muted,
      channelRole: speaker.channelRole,
      manualDelayMs: speaker.manualDelayMs,
      compensationDelayMs: speaker.compensationDelayMs,
    },
    baseUrl,
  );
  return Boolean(res?.ok);
}

export async function setNativeMasterVolume(
  volume: number,
  muted: boolean,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>('/api/master/volume', { volume, muted }, baseUrl);
  return Boolean(res?.ok);
}

export async function selectNativeSource(
  payload:
    | { kind: 'youtube-process'; processId?: number }
    | { kind: 'flac-file'; filePath: string }
    | {
        kind: 'test-tone';
        frequencyHz?: number;
        durationSec?: number;
        endpointId?: string;
        signalKind?: 'sine' | 'ear-click' | 'phone-delay' | 'phone-room-v3';
        endpointA?: string;
        endpointB?: string;
      },
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<{ ok: boolean; error?: string }> {
  const res = await nativePost<{ ok: boolean; error?: string }>(
    '/api/sources/select',
    payload,
    baseUrl,
  );
  return res ?? { ok: false, error: 'Không kết nối được Native Engine.' };
}

export async function captureNativeCalibrationSnapshot(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>('/api/calibration/snapshot', {}, baseUrl);
  return Boolean(res?.ok);
}

export async function restoreNativeCalibrationSnapshot(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>('/api/calibration/restore', {}, baseUrl);
  return Boolean(res?.ok);
}

export interface NativeV3DspPayload {
  master: {
    roomEq: unknown;
    roomEqBypass: boolean;
    bassPlan: {
      mode: string;
      bassOwnerEndpointId: string | null;
      cutoffHz: number;
      shelfCutDb: number;
      filterType: string;
      monoBassFold: boolean;
      bypass: boolean;
    };
    revision: number;
  };
  speakers: Record<
    string,
    {
      trimDb: number;
      trimBypass: boolean;
      autoEq: unknown;
      autoEqBypass: boolean;
    }
  >;
}

export async function applyNativeV3Dsp(
  payload: NativeV3DspPayload,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>('/api/dsp/v3', payload, baseUrl);
  return Boolean(res?.ok);
}

export async function resetNativeV3Dsp(
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>('/api/dsp/v3/reset', {}, baseUrl);
  return Boolean(res?.ok);
}

export async function controlNativePlayback(
  action: 'play' | 'pause' | 'stop' | 'seek',
  positionSec?: number,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const res = await nativePost<{ ok: boolean }>(
    `/api/playback/${action}`,
    action === 'seek' ? { positionSec: positionSec ?? 0 } : {},
    baseUrl,
  );
  return Boolean(res?.ok);
}

export async function pushEqToNativeEngine(
  targetId: 'master' | string,
  config: unknown,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): Promise<boolean> {
  const path =
    targetId === 'master'
      ? '/api/eq/master'
      : `/api/eq/speaker/${encodeURIComponent(targetId)}`;
  const res = await nativePost<{ ok: boolean }>(path, config, baseUrl);
  return Boolean(res?.ok);
}

export function subscribeNativeDiagnostics(
  onSnapshot: (snap: NativeDiagnosticsSnapshot) => void,
  onError?: () => void,
  baseUrl = DEFAULT_NATIVE_LOOPBACK_URL,
): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  const es = new EventSource(`${baseUrl}/api/events`);
  es.addEventListener('diagnostics', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as NativeDiagnosticsSnapshot;
      onSnapshot(parsed);
    } catch {
      // ignore malformed chunk
    }
  });
  es.onerror = () => {
    onError?.();
  };
  return () => {
    es.close();
  };
}


// The token is sent in the first WebSocket message, never in the URL or logs.
export async function openNativePcmSocket(baseUrl = DEFAULT_NATIVE_LOOPBACK_URL): Promise<WebSocket> {
  if (!inMemoryNativeToken && !(await bootstrapNativeSession(baseUrl))) {
    throw new Error('Không xác thực được Native Engine.');
  }
  const socket = new WebSocket(baseUrl.replace(/^http/, 'ws') + '/api/pcm');
  return new Promise((resolve, reject) => {
    const fail = () => {
      window.clearTimeout(timer);
      socket.close();
      reject(new Error('Không mở được kênh PCM native. Hãy thoát và mở lại SYNCBEAT.'));
    };
    const timer = window.setTimeout(fail, 6000);
    socket.onopen = () => socket.send(inMemoryNativeToken!);
    socket.onerror = fail;
    socket.onclose = fail;
    socket.onmessage = (event) => {
      if (event.data !== 'ready') return;
      window.clearTimeout(timer);
      socket.onerror = null;
      socket.onclose = null;
      socket.onmessage = null;
      resolve(socket);
    };
  });
}
