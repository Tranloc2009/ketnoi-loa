// SYNCBEAT 3D v3.1 — Cloudflare Worker + Durable Object Relay (HTTPS + WSS).
// Ready for low-cost/free-tier deployment via `cd relay && npm run deploy` once authenticated with Wrangler.
// Zero audio PCM, video, voice, or CKEY secrets ever cross this Worker.

import {
  DEFAULT_SESSION_TTL_MS,
  MAX_SESSION_TTL_MS,
  PROTOCOL_VERSION,
  validateRelayMessage,
} from './protocol.mjs';

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class CalibrationSessionDO {
  constructor(state) {
    this.state = state;
    this.meta = null;
    this.pc = null;
    this.phone = null;
    this.phoneClientId = null;
    this.lastSeqPc = 0;
    this.lastSeqPhone = 0;
    this.lastRoundId = 0;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/init') {
      const body = await request.json();
      const ttl = Math.max(60_000, Math.min(MAX_SESSION_TTL_MS, Number(body.ttlMs) || DEFAULT_SESSION_TTL_MS));
      this.meta = {
        sessionId: body.sessionId,
        pcSecret: body.pcSecret,
        phoneSecret: body.phoneSecret,
        speakerA: String(body.speakerA || 'Loa A').slice(0, 48),
        speakerB: String(body.speakerB || 'Loa B').slice(0, 48),
        state: 'PAIRING',
        expiresAtMs: Date.now() + ttl,
      };
      await this.state.storage.setAlarm(this.meta.expiresAtMs);
      return Response.json({ ok: true, expiresAtMs: this.meta.expiresAtMs });
    }

    if (request.method === 'GET' && url.pathname === '/check') {
      const alive = Boolean(this.meta && Date.now() < this.meta.expiresAtMs);
      return Response.json({ alive });
    }

    if (url.pathname === '/ws' && request.headers.get('Upgrade') === 'websocket') {
      if (!this.meta || Date.now() >= this.meta.expiresAtMs) {
        return new Response('Session expired', { status: 410 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      this.attachSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  async alarm() {
    this.meta = null;
    try { this.pc?.close(1000, 'expired'); } catch {}
    try { this.phone?.close(1000, 'expired'); } catch {}
    this.pc = null;
    this.phone = null;
  }

  attachSocket(ws) {
    let authed = false;
    let role = null;

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') {
        ws.close(1003, 'Binary frames forbidden');
        return;
      }
      if (!this.meta || Date.now() >= this.meta.expiresAtMs) {
        ws.close(4004, 'Session expired');
        return;
      }
      if (!authed) {
        let auth;
        try { auth = JSON.parse(ev.data); } catch { ws.close(4002, 'Bad auth'); return; }
        if (!auth || auth.type !== 'auth' || (auth.role !== 'pc' && auth.role !== 'phone')) {
          ws.close(4002, 'Invalid auth');
          return;
        }
        const expected = auth.role === 'pc' ? this.meta.pcSecret : this.meta.phoneSecret;
        if (auth.sessionId !== this.meta.sessionId || !timingSafeEqualStr(auth.secret, expected)) {
          ws.close(4003, 'Forbidden');
          return;
        }
        if (auth.role === 'phone') {
          const cid = typeof auth.clientId === 'string' && auth.clientId.length >= 6 ? auth.clientId.slice(0, 64) : null;
          if (this.phone && (!cid || this.phoneClientId !== cid)) {
            ws.close(4009, 'Single phone limit');
            return;
          }
          if (this.phoneClientId && cid && this.phoneClientId !== cid) {
            ws.close(4009, 'Paired to another phone');
            return;
          }
          if (cid) this.phoneClientId = cid;
          this.phone = ws;
        } else {
          this.pc = ws;
        }
        authed = true;
        role = auth.role;
        ws.send(JSON.stringify({
          type: 'auth_ok',
          protocol: PROTOCOL_VERSION,
          sessionId: this.meta.sessionId,
          role,
          state: this.meta.state,
          speakerA: this.meta.speakerA,
          speakerB: this.meta.speakerB,
          expiresAtMs: this.meta.expiresAtMs,
          peerConnected: Boolean(role === 'pc' ? this.phone : this.pc),
        }));
        const peer = role === 'pc' ? this.phone : this.pc;
        peer?.send(JSON.stringify({ type: 'peer_status', sessionId: this.meta.sessionId, peer: role, connected: true }));
        return;
      }

      const lastSeq = role === 'pc' ? this.lastSeqPc : this.lastSeqPhone;
      const check = validateRelayMessage(ev.data, role, this.meta.sessionId, lastSeq);
      if (!check.ok) {
        ws.send(JSON.stringify({ type: 'protocol_error', sessionId: this.meta.sessionId, error: check.error }));
        return;
      }
      const msg = check.msg;
      if (check.isHeartbeat) {
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', sessionId: this.meta.sessionId }));
        return;
      }
      if (role === 'pc' && msg.type === 'probe_start') this.lastRoundId = Math.max(this.lastRoundId, msg.roundId);
      if (role === 'phone' && msg.type === 'report_v3' && this.lastRoundId > 0 && msg.roundId < this.lastRoundId) {
        ws.send(JSON.stringify({ type: 'protocol_error', sessionId: this.meta.sessionId, error: 'Stale round' }));
        return;
      }
      if (role === 'pc') this.lastSeqPc = msg.sequence;
      else this.lastSeqPhone = msg.sequence;
      if (msg.type === 'session_state' && msg.state) this.meta.state = msg.state;

      ws.send(JSON.stringify({ type: 'ack', sessionId: this.meta.sessionId, sequence: msg.sequence, roundId: msg.roundId }));
      const peer = role === 'pc' ? this.phone : this.pc;
      peer?.send(JSON.stringify(msg));
    });

    ws.addEventListener('close', () => {
      if (role === 'pc' && this.pc === ws) this.pc = null;
      if (role === 'phone' && this.phone === ws) this.phone = null;
      const peer = role === 'pc' ? this.phone : this.pc;
      if (peer && this.meta) {
        try { peer.send(JSON.stringify({ type: 'peer_status', sessionId: this.meta.sessionId, peer: role, connected: false })); } catch {}
      }
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-SyncBeat-Relay',
          Vary: 'Origin',
        }
      : {};

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    if (request.method === 'GET' && url.pathname === '/health') {
      return Response.json(
        { ok: true, service: 'syncbeat-relay-cf', version: '3.1.0', protocol: PROTOCOL_VERSION, https: true },
        { headers: cors }
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/sessions') {
      const body = await request.json().catch(() => ({}));
      const sessionId = randomHex(16);
      const pcSecret = randomHex(24);
      const phoneSecret = randomHex(24);
      const id = env.SESSIONS.idFromName(sessionId);
      const stub = env.SESSIONS.get(id);
      const initRes = await stub.fetch('https://do.internal/init', {
        method: 'POST',
        body: JSON.stringify({ sessionId, pcSecret, phoneSecret, speakerA: body.speakerA, speakerB: body.speakerB, ttlMs: body.ttlMs }),
      });
      const { expiresAtMs } = await initRes.json();
      const base = `${url.protocol}//${url.host}`;
      const wsBase = base.replace(/^http/, 'ws');
      return Response.json(
        {
          ok: true,
          protocol: PROTOCOL_VERSION,
          sessionId,
          pcSecret,
          expiresAtMs,
          phoneUrl: `${base}/p/${sessionId}/#s=${phoneSecret}`,
          wsUrl: `${wsBase}/ws?session=${sessionId}`,
        },
        { headers: cors }
      );
    }

    if (url.pathname === '/ws') {
      const sessionId = url.searchParams.get('session');
      if (!sessionId || !/^[a-f0-9]{16,64}$/i.test(sessionId)) return new Response('Missing session', { status: 400 });
      const stub = env.SESSIONS.get(env.SESSIONS.idFromName(sessionId));
      return stub.fetch('https://do.internal/ws', request);
    }

    // Serve static phone assets via Cloudflare Assets binding (`env.ASSETS`)
    const m = /^\/p\/([a-f0-9]{16,64})\/(.*)$/i.exec(url.pathname);
    if (m && env.ASSETS) {
      const rel = m[2] || 'phone.html';
      const assetUrl = new URL('/' + rel, url.origin);
      const resp = await env.ASSETS.fetch(assetUrl);
      const headers = new Headers(resp.headers);
      headers.set('Cache-Control', 'no-store');
      headers.set('Referrer-Policy', 'no-referrer');
      headers.set('Permissions-Policy', 'microphone=(self), camera=()');
      headers.set(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; connect-src 'self' wss:; frame-ancestors 'none'"
      );
      return new Response(resp.body, { status: resp.status, headers });
    }

    return new Response('Not found', { status: 404 });
  },
};
