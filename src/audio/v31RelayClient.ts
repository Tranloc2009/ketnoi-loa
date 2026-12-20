/**
 * SYNCBEAT 3D v3.1 — PC-side HTTPS/WSS Relay Client.
 * Connects outbound to a configured HTTPS+WSS relay so iPhone Safari gets a real
 * secure context for `getUserMedia` while Windows WASAPI stays strictly on 127.0.0.1.
 */

import type { RoomReportV3 } from './v3SignalPlan';

export const RELAY_URL_STORAGE_KEY = 'syncbeat:relay:url:v1';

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
}

export interface RelayHealthResult {
  ok: boolean;
  https: boolean;
  version?: string;
  error?: string;
}

export function getSavedRelayUrl(): string {
  try {
    return (window.localStorage.getItem(RELAY_URL_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveRelayUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (clean) window.localStorage.setItem(RELAY_URL_STORAGE_KEY, clean);
    else window.localStorage.removeItem(RELAY_URL_STORAGE_KEY);
  } catch {}
}

export async function resolveConfiguredRelayUrl(): Promise<string> {
  const saved = getSavedRelayUrl();
  if (saved) return saved;
  try {
    const res = await fetch('/phone/config', { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const data = (await res.json()) as { relayUrl?: string };
      if (data.relayUrl && data.relayUrl.trim()) return data.relayUrl.trim().replace(/\/+$/, '');
    }
  } catch {}
  return '';
}

export async function checkRelayHealth(relayBaseUrl: string): Promise<RelayHealthResult> {
  const clean = relayBaseUrl.trim().replace(/\/+$/, '');
  if (!clean) return { ok: false, https: false, error: 'Chưa cấu hình địa chỉ HTTPS Relay.' };
  try {
    const res = await fetch(`${clean}/health`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ok: false, https: clean.startsWith('https://'), error: `HTTP ${res.status}` };
    const d = (await res.json()) as { ok?: boolean; https?: boolean; version?: string };
    return { ok: Boolean(d.ok), https: Boolean(d.https || clean.startsWith('https://')), version: d.version };
  } catch {
    return { ok: false, https: clean.startsWith('https://'), error: 'Không kết nối được máy chủ Relay.' };
  }
}

export async function createRelaySession(
  relayBaseUrl: string,
  speakerA: string,
  speakerB: string,
  ttlMs = 10 * 60 * 1000,
): Promise<RelaySessionInfo> {
  const clean = relayBaseUrl.trim().replace(/\/+$/, '');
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
  };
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
  }
}
