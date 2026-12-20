// SYNCBEAT 3D v3.1 — Minimal, zero-dependency RFC 6455 WebSocket + HTTPS/HTTP Relay Server.
// Serves phone UI on HTTPS origin and relays ONLY state, plans, and compact acoustic reports.
// Zero PCM/video/voice/CKEY secrets ever cross this server.

import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SESSION_TTL_MS,
  MAX_RELAY_MESSAGE_BYTES,
  MAX_SESSION_TTL_MS,
  PROTOCOL_VERSION,
  validateRelayMessage,
} from './protocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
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

function fixedEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Minimal RFC 6455 WebSocket frame wrapper over raw net.Socket
class MiniWs {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.closed = false;
    this.buf = Buffer.alloc(0);

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._cleanup(1006));
    socket.on('error', () => this._cleanup(1006));
  }

  _onData(chunk) {
    if (this.closed) return;
    if (this.buf.length + chunk.length > MAX_RELAY_MESSAGE_BYTES + 2048) {
      this.close(1009, 'Message too big');
      return;
    }
    this.buf = Buffer.concat([this.buf, chunk]);
    while (!this.closed && this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (!masked) {
        this.close(1002, 'Client frames must be masked');
        return;
      }
      if (!fin) {
        this.close(1003, 'Fragmented frames unsupported');
        return;
      }
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        this.close(1009, 'Frame too large');
        return;
      }
      if (len > MAX_RELAY_MESSAGE_BYTES + 512) {
        this.close(1009, 'Payload too large');
        return;
      }
      if (this.buf.length < offset + 4 + len) return;

      const mask = this.buf.subarray(offset, offset + 4);
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) {
        payload[i] = this.buf[offset + 4 + i] ^ mask[i & 3];
      }
      this.buf = this.buf.subarray(offset + 4 + len);

      if (opcode === 0x8) {
        this.close(1000, 'Normal closure');
        return;
      }
      if (opcode === 0x9) {
        this._sendRaw(0xA, payload); // Pong
        continue;
      }
      if (opcode === 0xA) continue;
      if (opcode === 0x2) {
        // Strictly reject binary audio/PCM frames on relay!
        this.close(1003, 'Binary frames forbidden on relay');
        return;
      }
      if (opcode === 0x1) {
        this.onMessage(payload.toString('utf8'));
      } else {
        this.close(1003, 'Unsupported opcode');
        return;
      }
    }
  }

  _sendRaw(opcode, payloadBuf) {
    if (this.closed || this.socket.destroyed) return;
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payloadBuf]));
    } catch {
      this._cleanup(1006);
    }
  }

  sendJson(obj) {
    this._sendRaw(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    try {
      const rBuf = Buffer.from(reason.slice(0, 64), 'utf8');
      const body = Buffer.alloc(2 + rBuf.length);
      body.writeUInt16BE(code, 0);
      rBuf.copy(body, 2);
      const header = Buffer.from([0x88, body.length]);
      this.socket.end(Buffer.concat([header, body]));
    } catch {
      try { this.socket.destroy(); } catch {}
    }
    this.onClose(code);
  }

  _cleanup(code) {
    if (this.closed) return;
    this.closed = true;
    this.onClose(code);
  }
}

export function createRelayServer(options = {}) {
  const publicDir = options.publicDir || DEFAULT_PUBLIC_DIR;
  const maxSessions = options.maxSessions || 256;
  const allowedOrigins = options.allowedOrigins || null; // optional Set<string>
  const tls = options.tls || null; // { key, cert } for direct HTTPS+WSS
  const publicBaseUrl = options.publicBaseUrl || null;

  /** @type {Map<string, any>} */
  const sessions = new Map();

  function setSecurityHeaders(res, isPhonePage = false) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (isPhonePage) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; worker-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; connect-src 'self' wss: ws:; frame-ancestors 'none'"
      );
      res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
    }
  }

  function purgeSession(sessionId, reason = 'closed') {
    const s = sessions.get(sessionId);
    if (!s) return;
    sessions.delete(sessionId);
    if (s.graceTimer) clearTimeout(s.graceTimer);
    try { s.pc?.close(1000, reason); } catch {}
    try { s.phone?.close(1000, reason); } catch {}
  }

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions.entries()) {
      if (now >= s.expiresAtMs) purgeSession(id, 'expired');
    }
  }, 15000);
  cleanupInterval.unref?.();

  function checkRate(bucket, limit, windowMs = 10000) {
    const now = Date.now();
    while (bucket.length && now - bucket[0] > windowMs) bucket.shift();
    if (bucket.length >= limit) return false;
    bucket.push(now);
    return true;
  }

  const requestHandler = async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const pathname = urlObj.pathname;
    const origin = req.headers.origin || '';

    // Allow CORS for loopback desktop UI & configured origins on /health and /api/sessions
    if (origin) {
      const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
      const isAllowed = isLoopback || (allowedOrigins ? allowedOrigins.has(origin) : false);
      if (isAllowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-SyncBeat-Relay');
      }
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      setSecurityHeaders(res, false);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        service: 'syncbeat-relay',
        version: '3.1.0',
        protocol: PROTOCOL_VERSION,
        https: Boolean(tls || (publicBaseUrl && publicBaseUrl.startsWith('https://'))),
        activeSessions: sessions.size,
      }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sessions') {
      setSecurityHeaders(res, false);
      if (sessions.size >= maxSessions) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Máy chủ ghép phiên đang bận.' }));
        return;
      }
      let raw = '';
      for await (const c of req) {
        raw += c;
        if (raw.length > 2048) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Payload quá lớn.' }));
          return;
        }
      }
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {}

      const sessionId = crypto.randomBytes(16).toString('hex');
      const pcSecret = crypto.randomBytes(24).toString('hex');
      const phoneSecret = crypto.randomBytes(24).toString('hex');
      const ttlMs = Math.max(60_000, Math.min(MAX_SESSION_TTL_MS, Number(body.ttlMs) || DEFAULT_SESSION_TTL_MS));
      const now = Date.now();
      const expiresAtMs = now + ttlMs;

      sessions.set(sessionId, {
        sessionId,
        pcSecret,
        phoneSecret,
        createdAtMs: now,
        expiresAtMs,
        pc: null,
        phone: null,
        phoneBoundId: null,
        lastSeqPc: 0,
        lastSeqPhone: 0,
        lastRoundId: 0,
        state: 'PAIRING',
        speakerA: typeof body.speakerA === 'string' ? body.speakerA.slice(0, 48) : 'Loa A',
        speakerB: typeof body.speakerB === 'string' ? body.speakerB.slice(0, 48) : 'Loa B',
        graceTimer: null,
      });

      const proto = tls ? 'https' : (req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http');
      const host = req.headers.host || '127.0.0.1';
      const base = (publicBaseUrl || `${proto}://${host}`).replace(/\/$/, '');
      const wsBase = base.replace(/^http/, 'ws');

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        protocol: PROTOCOL_VERSION,
        sessionId,
        pcSecret,
        expiresAtMs,
        // Secret placed in URL fragment (#s=...) so it NEVER hits HTTP logs or Referer headers!
        phoneUrl: `${base}/p/${sessionId}/#s=${phoneSecret}`,
        wsUrl: `${wsBase}/ws`,
      }));
      return;
    }

    // Serve phone web UI at /p/<sessionId>/ and /p/<sessionId>/<asset>
    const m = /^\/p\/([a-f0-9]{16,64})\/(.*)$/i.exec(pathname);
    if (req.method === 'GET' && m) {
      const sid = m[1];
      const rel = m[2] || 'phone.html';
      const s = sessions.get(sid);
      if (!s || Date.now() >= s.expiresAtMs) {
        setSecurityHeaders(res, true);
        res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><body style="background:#101216;color:#f5f2eb;font:16px system-ui;padding:32px"><h2>Phiên đo đã hết hạn</h2><p>Hãy quét lại mã QR mới trên màn hình PC SYNCBEAT.</p></body>');
        return;
      }
      const mime = ALLOWED_PHONE_FILES.get(rel);
      if (!mime) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const fullPath = path.join(publicDir, rel);
      if (!fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Missing asset');
        return;
      }
      setSecurityHeaders(res, rel === 'phone.html');
      res.writeHead(200, { 'Content-Type': mime });
      res.end(fs.readFileSync(fullPath));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  };

  const server = tls
    ? https.createServer(tls, requestHandler)
    : http.createServer(requestHandler);

  server.on('upgrade', (req, socket) => {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    if (urlObj.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let authed = false;
    let role = null;
    let session = null;
    const ctrlBucket = [];
    const levelBucket = [];

    const authTimer = setTimeout(() => {
      if (!authed) ws.close(4001, 'Auth timeout');
    }, 5000);

    const ws = new MiniWs(
      socket,
      (rawText) => {
        if (!authed) {
          clearTimeout(authTimer);
          let auth;
          try { auth = JSON.parse(rawText); } catch { ws.close(4002, 'Bad auth JSON'); return; }
          if (!auth || auth.type !== 'auth' || (auth.role !== 'pc' && auth.role !== 'phone')) {
            ws.close(4002, 'Invalid auth frame');
            return;
          }
          const s = sessions.get(auth.sessionId);
          if (!s || Date.now() >= s.expiresAtMs) {
            ws.close(4004, 'Session expired');
            return;
          }
          const expectedSecret = auth.role === 'pc' ? s.pcSecret : s.phoneSecret;
          if (!fixedEquals(auth.secret, expectedSecret)) {
            ws.close(4003, 'Forbidden');
            return;
          }

          // Enforce single phone (allow same phone clientId reconnect after drop, reject a second concurrent phone)
          if (auth.role === 'phone') {
            const clientId = typeof auth.clientId === 'string' && auth.clientId.length >= 6 && auth.clientId.length <= 64
              ? auth.clientId
              : null;
            if (s.phone && !s.phone.closed) {
              if (!clientId || s.phoneBoundId !== clientId) {
                ws.close(4009, 'Only one phone allowed per session');
                return;
              }
              try { s.phone.close(1000, 'Replaced by reconnect'); } catch {}
            } else if (s.phoneBoundId && clientId && s.phoneBoundId !== clientId) {
              ws.close(4009, 'Session already paired to another phone');
              return;
            }
            if (clientId) s.phoneBoundId = clientId;
            s.phone = ws;
          } else {
            if (s.pc && !s.pc.closed) {
              try { s.pc.close(1000, 'Replaced'); } catch {}
            }
            s.pc = ws;
          }

          authed = true;
          role = auth.role;
          session = s;

          ws.sendJson({
            type: 'auth_ok',
            protocol: PROTOCOL_VERSION,
            sessionId: s.sessionId,
            role,
            state: s.state,
            speakerA: s.speakerA,
            speakerB: s.speakerB,
            expiresAtMs: s.expiresAtMs,
            peerConnected: Boolean(role === 'pc' ? (s.phone && !s.phone.closed) : (s.pc && !s.pc.closed)),
          });

          const peer = role === 'pc' ? s.phone : s.pc;
          if (peer && !peer.closed) {
            peer.sendJson({ type: 'peer_status', sessionId: s.sessionId, peer: role, connected: true });
          }
          return;
        }

        if (!session || Date.now() >= session.expiresAtMs) {
          ws.close(4004, 'Session expired');
          return;
        }

        const lastSeq = role === 'pc' ? session.lastSeqPc : session.lastSeqPhone;
        const check = validateRelayMessage(rawText, role, session.sessionId, lastSeq);
        if (!check.ok) {
          ws.sendJson({ type: 'protocol_error', sessionId: session.sessionId, error: check.error });
          return;
        }

        const msg = check.msg;
        if (check.isHeartbeat) {
          if (msg.type === 'ping') ws.sendJson({ type: 'pong', sessionId: session.sessionId });
          return;
        }

        // Sliding window rate limits
        if (msg.type === 'mic_level') {
          if (!checkRate(levelBucket, 80, 10000)) return; // drop excessive meter ticks silently
        } else if (!checkRate(ctrlBucket, 35, 10000)) {
          ws.sendJson({ type: 'protocol_error', sessionId: session.sessionId, error: 'Vượt tốc độ gửi thông điệp.' });
          return;
        }

        // Enforce monotonic roundId on PC probe_start and reject stale phone report_v3
        if (role === 'pc' && msg.type === 'probe_start') {
          session.lastRoundId = Math.max(session.lastRoundId, msg.roundId);
        }
        if (role === 'phone' && msg.type === 'report_v3' && session.lastRoundId > 0 && msg.roundId < session.lastRoundId) {
          ws.sendJson({ type: 'protocol_error', sessionId: session.sessionId, error: 'Kết quả thuộc lượt đo cũ.' });
          return;
        }

        if (role === 'pc') session.lastSeqPc = msg.sequence;
        else session.lastSeqPhone = msg.sequence;

        if (msg.type === 'session_state' && msg.state) {
          session.state = msg.state;
        }

        // Send idempotent ACK back to sender
        ws.sendJson({
          type: 'ack',
          sessionId: session.sessionId,
          sequence: msg.sequence,
          roundId: msg.roundId,
        });

        // Forward to peer
        const peer = role === 'pc' ? session.phone : session.pc;
        if (peer && !peer.closed) {
          peer.sendJson(msg);
        }

        if (msg.type === 'cancel') {
          session.state = 'CANCELLED';
          session.graceTimer = setTimeout(() => purgeSession(session.sessionId, 'cancelled'), 1500);
        } else if (msg.type === 'session_state' && msg.state === 'COMMITTED') {
          session.graceTimer = setTimeout(() => purgeSession(session.sessionId, 'committed'), 20000);
        }
      },
      () => {
        clearTimeout(authTimer);
        if (!session || !authed || !role) return;
        let cleared = false;
        if (role === 'pc' && session.pc === ws) { session.pc = null; cleared = true; }
        if (role === 'phone' && session.phone === ws) { session.phone = null; cleared = true; }
        if (!cleared) return;
        const peer = role === 'pc' ? session.phone : session.pc;
        if (peer && !peer.closed) {
          peer.sendJson({ type: 'peer_status', sessionId: session.sessionId, peer: role, connected: false });
        }
      }
    );
  });

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(cleanupInterval);
    for (const id of [...sessions.keys()]) purgeSession(id, 'shutdown');
    return origClose(cb);
  };

  return { server, sessions, purgeSession };
}

// Run directly when invoked as CLI (`node relay/server.mjs`)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const certPath = process.env.TLS_CERT;
  const keyPath = process.env.TLS_KEY;
  const tls = certPath && keyPath
    ? { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }
    : null;
  const { server } = createRelayServer({
    tls,
    publicBaseUrl: process.env.PUBLIC_BASE_URL || null,
  });
  server.listen(port, host, () => {
    const scheme = tls ? 'https' : 'http';
    console.log(`SYNCBEAT Relay v3.1 listening on ${scheme}://${host}:${port}`);
  });
}
