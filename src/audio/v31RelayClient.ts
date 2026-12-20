/**
 * SYNCBEAT 3D v3.1 — PC-side HTTPS/WSS Relay Client.
 * Connects outbound to a configured HTTPS+WSS relay so iPhone Safari gets a real
 * secure context for `getUserMedia` while Windows WASAPI stays strictly on 127.0.0.1.
 *
 * Relay URL priority:
 *  1. Valid user-customized URL saved in localStorage
 *  2. Environment variable SYNCBEAT_RELAY_URL (from Desktop /phone/config or Vite env)
 *  3. Official deployed Cloudflare Workers HTTPS Relay URL
 *  4. LAN HTTP fallback when offline / Relay unreachable
 */

import type { RoomReportV3 } from './v3SignalPlan';

export const RELAY_URL_STORAGE_KEY = 'syncbeat:relay:url:v1';

// Official public Cloudflare Workers HTTPS Relay (contains zero secrets; relays only coordination + compact acoustic metrics).
export const DEFAULT_OFFICIAL_RELAY_URL = 'https://syncbeat-relay.tranhuuloc9a42009.workers.dev';

export type RelayUrlSource = 'custom' | 'env' | 'official-default';

export interface ResolvedRelayConfig {
  url: string;
  source: RelayUrlSource;
  customUrl: string;
  envUrl: string;
  defaultUrl: string;
}

export type CalibrationPhase =
  | 'IDLE'
  | 'PAIRING'
  | 'MIC_READY'
  | 'COUNTDOWN'
  | 'MEASURING'
  | 'COMPUTING'
  | 'PREVIEW'
  | 'VERIFYING'
  | 'COMMITTED'
  | 'CANCELLED'
  | 'RETRY'
  | 'ROLLBACK'
  | 'ERROR';

export interface RelaySessionInfo {
  sessionId: string;
  pcSecret: string;
  phoneUrl: string;
  wsUrl: string;
  expiresAtMs: number;
  relayBaseUrl?: string;
}

export interface RelayHealthResult {
  ok: boolean;
  https: boolean;
  version?: string;
  service?: string;
  runtime?: string;
  latencyMs?: number;
  checkedAt?: number;
  error?: string;
}

/**
 * Validates and normalizes a Relay base URL.
 * Accepts valid https:// origins (and loopback http://127.0.0.1 / http://localhost for local dev & CI tests).
 * Rejects embedded credentials, invalid protocols, or non-loopback plain HTTP.
 */
export function normalizeRelayUrl(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return '';
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (!isHttps && !isLoopbackHttp) return '';
    const pathClean = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${pathClean === '/' ? '' : pathClean}`;
  } catch {
    return '';
  }
}

export function getSavedRelayUrl(): string {
  try {
    const raw = window.localStorage.getItem(RELAY_URL_STORAGE_KEY) || '';
    return normalizeRelayUrl(raw);
  } catch {
    return '';
  }
}

export function saveRelayUrl(url: string): string {
  const clean = normalizeRelayUrl(url);
  try {
    if (clean && clean !== DEFAULT_OFFICIAL_RELAY_URL) {
      window.localStorage.setItem(RELAY_URL_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(RELAY_URL_STORAGE_KEY);
    }
  } catch {}
  return clean;
}

export function resetRelayUrlToDefault(): void {
  try {
    window.localStorage.removeItem(RELAY_URL_STORAGE_KEY);
  } catch {}
}

function getViteEnvRelayUrl(): string {
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return normalizeRelayUrl(metaEnv?.VITE_SYNCBEAT_RELAY_URL);
  } catch {
    return '';
  }
}

export async function resolveRelayConfig(): Promise<ResolvedRelayConfig> {
  const customUrl = getSavedRelayUrl();
  let envUrl = getViteEnvRelayUrl();

  try {
    const res = await fetch('/phone/config', { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const data = (await res.json()) as { relayUrl?: string };
      const fromDesktop = normalizeRelayUrl(data.relayUrl);
      if (fromDesktop) envUrl = fromDesktop;
    }
  } catch {}

  if (customUrl) {
    return {
      url: customUrl,
      source: 'custom',
      customUrl,
      envUrl,
      defaultUrl: DEFAULT_OFFICIAL_RELAY_URL,
    };
  }
  if (envUrl) {
    return {
      url: envUrl,
      source: 'env',
      customUrl: '',
      envUrl,
      defaultUrl: DEFAULT_OFFICIAL_RELAY_URL,
    };
  }
  return {
    url: DEFAULT_OFFICIAL_RELAY_URL,
    source: 'official-default',
    customUrl: '',
    envUrl: '',
    defaultUrl: DEFAULT_OFFICIAL_RELAY_URL,
  };
}

export async function resolveConfiguredRelayUrl(): Promise<string> {
  const cfg = await resolveRelayConfig();
  return cfg.url;
}

export async function checkRelayHealth(relayBaseUrl: string): Promise<RelayHealthResult> {
  const clean = normalizeRelayUrl(relayBaseUrl);
  if (!clean) {
    return { ok: false, https: false, error: 'Địa chỉ HTTPS Relay không hợp lệ (cần https://…).' };
  }
  const started = performance.now();
  try {
    const res = await fetch(`${clean}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4500),
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    if (!res.ok) {
      return {
        ok: false,
        https: clean.startsWith('https://'),
        latencyMs,
        checkedAt: Date.now(),
        error: `Máy chủ Relay phản hồi HTTP ${res.status}.`,
      };
    }
    const d = (await res.json()) as {
      ok?: boolean;
      https?: boolean;
      version?: string;
      service?: string;
      runtime?: string;
    };
    const serviceOk = !d.service || d.service.startsWith('syncbeat-relay');
    const ok = Boolean(d.ok) && serviceOk;
    return {
      ok,
      https: Boolean(d.https || clean.startsWith('https://')),
      version: d.version,
      service: d.service,
      runtime: d.runtime,
      latencyMs,
      checkedAt: Date.now(),
      error: ok ? undefined : 'Máy chủ không phải SYNCBEAT Relay hợp lệ.',
    };
  } catch {
    return {
      ok: false,
      https: clean.startsWith('https://'),
      checkedAt: Date.now(),
      error: 'Không kết nối được máy chủ HTTPS Relay (kiểm tra mạng Internet hoặc dùng fallback LAN).',
    };
  }
}

export async function createRelaySession(
  relayBaseUrl: string,
  speakerA: string,
  speakerB: string,
  ttlMs = 10 * 60 * 1000,
): Promise<RelaySessionInfo> {
  const clean = normalizeRelayUrl(relayBaseUrl);
  if (!clean) throw new Error('Địa chỉ HTTPS Relay không hợp lệ.');
  const res = await fetch(`${clean}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speakerA, speakerB, ttlMs }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error('Không tạo được phiên đo HTTPS.');
  const d = (await res.json()) as Partial<RelaySessionInfo> & { ok?: boolean; error?: string };
  if (!d.ok || !d.sessionId || !d.pcSecret || !d.phoneUrl || !d.wsUrl || !d.expiresAtMs) {
    throw new Error(d.error || 'Phản hồi phiên đo không hợp lệ.');
  }
  return {
    sessionId: d.sessionId,
    pcSecret: d.pcSecret,
    phoneUrl: d.phoneUrl,
    wsUrl: d.wsUrl,
    expiresAtMs: d.expiresAtMs,
    relayBaseUrl: clean,
  };
}

export async function closeRelaySession(
  relayBaseUrl: string | undefined,
  sessionId: string,
  pcSecret: string,
): Promise<void> {
  const clean = normalizeRelayUrl(relayBaseUrl);
  if (!clean || !sessionId || !pcSecret) return;
  try {
    await fetch(`${clean}/api/sessions/${encodeURIComponent(sessionId)}/close`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SyncBeat-Pc-Secret': pcSecret,
      },
      body: JSON.stringify({ pcSecret }),
      signal: AbortSignal.timeout(2500),
    });
  } catch {
    // Best-effort cleanup; Durable Object alarm will also auto-expire the session.
  }
}

export interface RelayPcCallbacks {
  onPeerStatus?: (connected: boolean) => void;
  onMicReady?: (info: { sampleRate: number; agc?: string; bluetoothHint?: boolean }) => void;
  onMicLevel?: (rms: number, peak: number) => void;
  onRecordingStarted?: (roundId: number, phase: string) => void;
  onReportV3?: (roundId: number, report: RoomReportV3) => void;
  onPhoneWarning?: (code: string, message: string) => void;
  onPhoneCancel?: () => void;
  onPhoneError?: (code: string, message: string) => void;
  onDisconnect?: (permanent: boolean) => void;
}

export class RelayPcClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private closed = false;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;

  constructor(
    public readonly session: RelaySessionInfo,
    private readonly cb: RelayPcCallbacks,
  ) {}

  public connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const openSocket = () => {
        if (this.closed) return;
        const ws = new WebSocket(this.session.wsUrl);
        this.ws = ws;
        ws.onopen = () => {
          ws.send(JSON.stringify({
            type: 'auth',
            sessionId: this.session.sessionId,
            role: 'pc',
            secret: this.session.pcSecret,
          }));
          if (this.pingTimer) window.clearInterval(this.pingTimer);
          this.pingTimer = window.setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
              this.ws.send(JSON.stringify({ type: 'ping', sessionId: this.session.sessionId }));
            }
          }, 12000);
        };
        ws.onmessage = (ev) => {
          let msg: Record<string, unknown>;
          try { msg = JSON.parse(String(ev.data)) as Record<string, unknown>; } catch { return; }
          const t = msg.type;
          if (t === 'auth_ok') {
            if (!settled) { settled = true; resolve(); }
            if (msg.peerConnected) this.cb.onPeerStatus?.(true);
          } else if (t === 'peer_status' && msg.peer === 'phone') {
            this.cb.onPeerStatus?.(Boolean(msg.connected));
          } else if (t === 'mic_ready') {
            this.cb.onMicReady?.({
              sampleRate: Number(msg.sampleRate) || 48000,
              agc: typeof msg.agc === 'string' ? msg.agc : 'unknown',
              bluetoothHint: Boolean(msg.bluetoothHint),
            });
          } else if (t === 'mic_level') {
            this.cb.onMicLevel?.(Number(msg.rms) || 0, Number(msg.peak) || 0);
          } else if (t === 'recording_started') {
            this.cb.onRecordingStarted?.(Number(msg.roundId) || 0, String(msg.phase || 'baseline'));
          } else if (t === 'report_v3' && msg.report) {
            this.cb.onReportV3?.(Number(msg.roundId) || 0, msg.report as RoomReportV3);
          } else if (t === 'phone_warning') {
            this.cb.onPhoneWarning?.(String(msg.code || 'WARN'), String(msg.message || ''));
          } else if (t === 'cancel') {
            this.cb.onPhoneCancel?.();
          } else if (t === 'error' || t === 'protocol_error') {
            this.cb.onPhoneError?.(String(msg.code || 'ERR'), String(msg.message || msg.error || 'Lỗi phiên đo.'));
          }
        };
        ws.onerror = () => {
          if (!settled) { settled = true; reject(new Error('Không nối được WebSocket Relay.')); }
        };
        ws.onclose = (ev) => {
          if (this.pingTimer) { window.clearInterval(this.pingTimer); this.pingTimer = null; }
          if (this.closed || ev.code === 4003 || ev.code === 4004) {
            this.cb.onDisconnect?.(true);
            return;
          }
          this.cb.onDisconnect?.(false);
          this.reconnectTimer = window.setTimeout(openSocket, 1500);
        };
      };
      openSocket();
    });
  }

  public send(type: string, roundId: number, revision: number, extra: Record<string, unknown> = {}): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.seq += 1;
    this.ws.send(JSON.stringify({
      type,
      sessionId: this.session.sessionId,
      roundId,
      revision,
      planVersion: 'syncbeat-plan-v3',
      sequence: this.seq,
      ...extra,
    }));
    return true;
  }

  public close(sendCancel = false): void {
    if (this.closed) return;
    if (sendCancel) this.send('cancel', 0, 0, { reason: 'pc_closed' });
    this.closed = true;
    if (this.pingTimer) window.clearInterval(this.pingTimer);
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    try { this.ws?.close(1000, 'done'); } catch {}
    this.ws = null;
    if (sendCancel && this.session.relayBaseUrl) {
      void closeRelaySession(this.session.relayBaseUrl, this.session.sessionId, this.session.pcSecret);
    }
  }
}
