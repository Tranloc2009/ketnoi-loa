// SYNCBEAT 3D v3.1 — Cloudflare Worker + SQLite-backed Durable Object Relay (HTTPS + WSS).
// Zero audio PCM, video, voice, or CKEY secrets ever cross this Worker.

import {
  DEFAULT_SESSION_TTL_MS,
  MAX_SESSION_TTL_MS,
  PROTOCOL_VERSION,
  validateRelayMessage,
} from './protocol.mjs';

const ALLOWED_PHONE_FILES = new Map([
  ['phone.html', 'text/html; charset=utf-8'],
  ['phone-signal.js', 'text/javascript; charset=utf-8'],
  ['phone-worker.js', 'text/javascript; charset=utf-8'],
  ['phone-live-worklet.js', 'text/javascript; charset=utf-8'],
  ['phone-page.js', 'text/javascript; charset=utf-8'],
  ['assets/iphone-pair.png', 'image/png'],
  ['assets/iphone-sony.png', 'image/png'],
  ['assets/iphone-bose.png', 'image/png'],
]);

const PHONE_CSP =
  "default-src 'none'; script-src 'self'; worker-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; connect-src 'self' wss:; frame-ancestors 'none'";

const EXPIRED_HTML =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<body style="background:#101216;color:#f5f2eb;font:16px/1.5 -apple-system,system-ui,sans-serif;padding:32px;max-width:440px;margin:0 auto">' +
  '<h2 style="color:#FFB55C;margin-top:0">Phiên đo đã hết hạn hoặc đã đóng</h2>' +
  '<p style="color:#9FA8B7">Hãy quét lại mã QR mới trên màn hình PC SYNCBEAT 3D để bắt đầu phiên đo mới.</p></body>';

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

function buildCorsHeaders(origin) {
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-SyncBeat-Relay, X-SyncBeat-Pc-Secret',
      Vary: 'Origin',
    };
  }
  return {};
}

function applySecurityHeaders(headers, isPhonePage = false) {
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  if (isPhonePage) {
    headers.set('Permissions-Policy', 'microphone=(self), camera=()');
    headers.set('Content-Security-Policy', PHONE_CSP);
  }
}

export class CalibrationSessionDO {
  constructor(state) {
    this.state = state;
    this.meta = null;
    this.loaded = false;
    this.pc = null;
    this.phone = null;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    this.meta = (await this.state.storage.get('meta')) || null;
    this.loaded = true;
  }

  async persistMeta() {
    if (this.meta) {
      await this.state.storage.put('meta', this.meta);
    }
  }

  async destroySession(reason = 'closed') {
    this.meta = null;
    this.loaded = true;
    try { this.pc?.close(1000, reason); } catch {}
    try { this.phone?.close(1000, reason); } catch {}
    this.pc = null;
    this.phone = null;
    try { await this.state.storage.deleteAlarm(); } catch {}
    await this.state.storage.deleteAll();
  }

  checkRate(bucket, limit, windowMs = 10_000) {
    const now = Date.now();
    while (bucket.length && now - bucket[0] > windowMs) bucket.shift();
    if (bucket.length >= limit) return false;
    bucket.push(now);
    return true;
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/init') {
      const body = await request.json();
      const rawTtl = Number(body.ttlMs);
      const ttl = Number.isFinite(rawTtl) && rawTtl > 0
        ? Math.max(3_000, Math.min(MAX_SESSION_TTL_MS, rawTtl))
        : DEFAULT_SESSION_TTL_MS;
      this.meta = {
        sessionId: body.sessionId,
        pcSecret: body.pcSecret,
        phoneSecret: body.phoneSecret,
        speakerA: String(body.speakerA || 'Loa A').slice(0, 48),
        speakerB: String(body.speakerB || 'Loa B').slice(0, 48),
        state: 'PAIRING',
        expiresAtMs: Date.now() + ttl,
        phoneClientId: null,
        lastSeqPc: 0,
        lastSeqPhone: 0,
        lastRoundId: 0,
      };
      await this.persistMeta();
      await this.state.storage.setAlarm(this.meta.expiresAtMs);
      return Response.json({ ok: true, expiresAtMs: this.meta.expiresAtMs });
    }

    if (request.method === 'GET' && url.pathname === '/check') {
      if (this.meta && Date.now() >= this.meta.expiresAtMs) {
        await this.destroySession('expired');
      }
      const alive = Boolean(this.meta && Date.now() < this.meta.expiresAtMs);
      return Response.json({
        alive,
        state: alive ? this.meta.state : null,
        expiresAtMs: alive ? this.meta.expiresAtMs : null,
      });
    }

    if (request.method === 'POST' && url.pathname === '/close') {
      const body = await request.json().catch(() => ({}));
      if (!this.meta) {
        return Response.json({ ok: true, closed: true });
      }
      if (!timingSafeEqualStr(String(body.pcSecret || ''), this.meta.pcSecret)) {
        return Response.json({ ok: false, error: 'Forbidden' }, { status: 403 });
      }
      await this.destroySession('closed');
      return Response.json({ ok: true, closed: true });
    }

    if (url.pathname === '/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      if (!this.meta || Date.now() >= this.meta.expiresAtMs) {
        if (this.meta) await this.destroySession('expired');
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
    await this.destroySession('expired');
  }

  attachSocket(ws) {
    let authed = false;
    let role = null;
    const ctrlBucket = [];
    const levelBucket = [];

    const authTimer = setTimeout(() => {
      if (!authed) {
        try { ws.close(4001, 'Auth timeout'); } catch {}
      }
    }, 5000);

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') {
        try { ws.close(1003, 'Binary frames forbidden'); } catch {}
        return;
      }
      if (!this.meta || Date.now() >= this.meta.expiresAtMs) {
        try { ws.close(4004, 'Session expired'); } catch {}
        return;
      }

      if (!authed) {
        clearTimeout(authTimer);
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
          const cid = typeof auth.clientId === 'string' && auth.clientId.length >= 6 && auth.clientId.length <= 64
            ? auth.clientId
            : null;
          if (this.phone) {
            if (!cid || this.meta.phoneClientId !== cid) {
              ws.close(4009, 'Single phone limit');
              return;
            }
            try { this.phone.close(1000, 'Replaced by reconnect'); } catch {}
          } else if (this.meta.phoneClientId && cid && this.meta.phoneClientId !== cid) {
            ws.close(4009, 'Paired to another phone');
            return;
          }
          if (cid) this.meta.phoneClientId = cid;
          this.phone = ws;
        } else {
          if (this.pc) {
            try { this.pc.close(1000, 'Replaced'); } catch {}
          }
          this.pc = ws;
        }

        authed = true;
        role = auth.role;
        this.state.waitUntil(this.persistMeta());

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
        if (peer) {
          try {
            peer.send(JSON.stringify({ type: 'peer_status', sessionId: this.meta.sessionId, peer: role, connected: true }));
          } catch {}
        }
        return;
      }

      const lastSeq = role === 'pc' ? this.meta.lastSeqPc : this.meta.lastSeqPhone;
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

      if (msg.type === 'mic_level') {
        if (!this.checkRate(levelBucket, 80, 10_000)) return;
      } else if (!this.checkRate(ctrlBucket, 35, 10_000)) {
        ws.send(JSON.stringify({ type: 'protocol_error', sessionId: this.meta.sessionId, error: 'Vượt tốc độ gửi thông điệp.' }));
        return;
      }

      if (role === 'pc' && msg.type === 'probe_start') {
        this.meta.lastRoundId = Math.max(this.meta.lastRoundId, msg.roundId);
      }
      if (role === 'phone' && msg.type === 'report_v3' && this.meta.lastRoundId > 0 && msg.roundId < this.meta.lastRoundId) {
        ws.send(JSON.stringify({ type: 'protocol_error', sessionId: this.meta.sessionId, error: 'Kết quả thuộc lượt đo cũ.' }));
        return;
      }

      if (role === 'pc') this.meta.lastSeqPc = msg.sequence;
      else this.meta.lastSeqPhone = msg.sequence;
      if (msg.type === 'session_state' && msg.state) this.meta.state = msg.state;

      ws.send(JSON.stringify({ type: 'ack', sessionId: this.meta.sessionId, sequence: msg.sequence, roundId: msg.roundId }));
      const peer = role === 'pc' ? this.phone : this.pc;
      if (peer) {
        try { peer.send(JSON.stringify(msg)); } catch {}
      }

      if (msg.type === 'cancel') {
        this.meta.state = 'CANCELLED';
        this.meta.expiresAtMs = Math.min(this.meta.expiresAtMs, Date.now() + 1500);
        this.state.waitUntil(Promise.all([this.persistMeta(), this.state.storage.setAlarm(this.meta.expiresAtMs)]));
      } else if ((msg.type === 'session_state' && msg.state === 'COMMITTED') || msg.type === 'result_summary') {
        this.meta.state = 'COMMITTED';
        this.meta.expiresAtMs = Math.min(this.meta.expiresAtMs, Date.now() + 20_000);
        this.state.waitUntil(Promise.all([this.persistMeta(), this.state.storage.setAlarm(this.meta.expiresAtMs)]));
      } else if (msg.type !== 'mic_level') {
        this.state.waitUntil(this.persistMeta());
      }
    });

    ws.addEventListener('close', () => {
      clearTimeout(authTimer);
      if (!authed || !role) return;
      let cleared = false;
      if (role === 'pc' && this.pc === ws) { this.pc = null; cleared = true; }
      if (role === 'phone' && this.phone === ws) { this.phone = null; cleared = true; }
      if (!cleared) return;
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
    const cors = buildCorsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method === 'GET' && url.pathname === '/favicon.ico') {
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'public, max-age=86400' } });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      const headers = new Headers(cors);
      applySecurityHeaders(headers, false);
      return Response.json(
        {
          ok: true,
          service: 'syncbeat-relay',
          runtime: 'cloudflare-workers',
          version: '3.1.1',
          protocol: PROTOCOL_VERSION,
          https: true,
        },
        { headers }
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/sessions') {
      const contentLen = Number(request.headers.get('content-length') || 0);
      if (contentLen > 2048) {
        const headers = new Headers(cors);
        applySecurityHeaders(headers, false);
        return Response.json({ ok: false, error: 'Payload quá lớn.' }, { status: 413, headers });
      }
      const body = await request.json().catch(() => ({}));
      const sessionId = randomHex(16);
      const pcSecret = randomHex(24);
      const phoneSecret = randomHex(24);
      const stub = env.SESSIONS.get(env.SESSIONS.idFromName(sessionId));
      const initRes = await stub.fetch('https://do.internal/init', {
        method: 'POST',
        body: JSON.stringify({
          sessionId,
          pcSecret,
          phoneSecret,
          speakerA: body.speakerA,
          speakerB: body.speakerB,
          ttlMs: body.ttlMs,
        }),
      });
      const { expiresAtMs } = await initRes.json();
      const base = `${url.protocol}//${url.host}`;
      const wsBase = base.replace(/^http/, 'ws');
      const headers = new Headers(cors);
      applySecurityHeaders(headers, false);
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
        { headers }
      );
    }

    const closeMatch = /^\/api\/sessions\/([a-f0-9]{16,64})(?:\/close)?$/i.exec(url.pathname);
    if (closeMatch && (request.method === 'DELETE' || (request.method === 'POST' && url.pathname.endsWith('/close')))) {
      const sessionId = closeMatch[1];
      const body = await request.json().catch(() => ({}));
      const pcSecret = request.headers.get('X-SyncBeat-Pc-Secret') || body.pcSecret || '';
      const stub = env.SESSIONS.get(env.SESSIONS.idFromName(sessionId));
      const closeRes = await stub.fetch('https://do.internal/close', {
        method: 'POST',
        body: JSON.stringify({ pcSecret }),
      });
      const headers = new Headers(cors);
      applySecurityHeaders(headers, false);
      return new Response(closeRes.body, { status: closeRes.status, headers });
    }

    if (url.pathname === '/ws') {
      const sessionId = url.searchParams.get('session');
      if (!sessionId || !/^[a-f0-9]{16,64}$/i.test(sessionId)) {
        return new Response('Missing session', { status: 400 });
      }
      const stub = env.SESSIONS.get(env.SESSIONS.idFromName(sessionId));
      return stub.fetch('https://do.internal/ws', request);
    }

    // Normalize `/p/<sessionId>` without trailing slash -> `/p/<sessionId>/` (preserves #s= fragment in browsers)
    const bareSessionMatch = /^\/p\/([a-f0-9]{16,64})$/i.exec(url.pathname);
    if (request.method === 'GET' && bareSessionMatch) {
      return Response.redirect(`${url.origin}/p/${bareSessionMatch[1]}/`, 308);
    }

    // Serve ONLY strict allowlisted static phone assets via Cloudflare Assets binding (`env.ASSETS`)
    const m = /^\/p\/([a-f0-9]{16,64})\/(.*)$/i.exec(url.pathname);
    if (request.method === 'GET' && m && env.ASSETS) {
      const sessionId = m[1];
      const rel = m[2] || 'phone.html';
      const mime = ALLOWED_PHONE_FILES.get(rel);
      if (!mime) {
        return new Response('Not found', { status: 404 });
      }

      const stub = env.SESSIONS.get(env.SESSIONS.idFromName(sessionId));
      const checkRes = await stub.fetch('https://do.internal/check');
      const { alive } = await checkRes.json();
      if (!alive) {
        const headers = new Headers({ 'Content-Type': rel === 'phone.html' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' });
        applySecurityHeaders(headers, rel === 'phone.html');
        return new Response(rel === 'phone.html' ? EXPIRED_HTML : 'Session expired', { status: 410, headers });
      }

      const assetUrl = new URL('/' + rel, url.origin);
      const resp = await env.ASSETS.fetch(assetUrl);
      if (!resp.ok) {
        return new Response('Missing asset', { status: 404 });
      }
      const headers = new Headers(resp.headers);
      headers.set('Content-Type', mime);
      applySecurityHeaders(headers, rel === 'phone.html');
      return new Response(resp.body, { status: 200, headers });
    }

    return new Response('Not found', { status: 404 });
  },
};
