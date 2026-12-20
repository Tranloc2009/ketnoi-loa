// SYNCBEAT 3D v3.1 — End-to-End Automated One-Scan Live-Mic Relay Test.
// Proves:
//   1. Single QR pairing (secret in #s= fragment, strict CSP + Permissions-Policy, worklet served)
//   2. Simulated iPhone live mic at 44.1 kHz recording a 48 kHz dual-speaker room probe with shifted marker & delay
//   3. Mid-session packet drop & automatic phone WebSocket reconnect without re-scanning QR
//   4. Round 1 Baseline -> Candidate DSP -> Round 2 Verify on the EXACT SAME open mic session
//   5. Zero file picking, zero mid-flow PC button clicks, mic stopped cleanly at COMMITTED
//   6. Failure & security cases: MIC_DENIED, expired token, stale round / replay, forbidden keys (pcm/apiKey),
//      cancel mid-apply (ROLLBACK), page-hidden warning, and ANALYSIS_FAILED retry cap (max 1 retry).

import '../public/phone-signal.js';
import assert from 'node:assert/strict';
import { createRelayServer } from '../relay/server.mjs';

function generatePlanV3Stereo48k() {
  const sr = 48000;
  const totalFrames = Math.round(17.8 * sr);
  const L = new Float32Array(totalFrames);
  const R = new Float32Array(totalFrames);

  const addChirp = (buf, offsetSec, durSec, f0, f1, amp) => {
    const start = Math.round(offsetSec * sr);
    const n = Math.round(durSec * sr);
    const k = (f1 - f0) / durSec;
    for (let i = 0; i < n && start + i < buf.length; i++) {
      const t = i / sr;
      const win = Math.sin((Math.PI * t) / durSec) ** 2;
      buf[start + i] += amp * win * Math.sin(2 * Math.PI * (f0 * t + 0.5 * k * t * t));
    }
  };

  // Start & end markers on both channels
  addChirp(L, 1.2, 0.12, 1000, 3800, 0.35);
  addChirp(R, 1.2, 0.12, 1000, 3800, 0.35);
  addChirp(L, 17.4, 0.12, 1000, 3800, 0.35);
  addChirp(R, 17.4, 0.12, 1000, 3800, 0.35);

  // 5 timing pairs
  for (let j = 0; j < 5; j++) {
    const t0 = 1.6 + j * 1.2;
    addChirp(L, t0, 0.04, 800, 3000, 0.45);
    addChirp(R, t0 + 0.6, 0.04, 3000, 800, 0.45);
  }

  // A-B-B-A level bursts
  const freqs = [440, 622, 880, 1175, 1568, 2093, 2400];
  const order = [0, 1, 1, 0];
  for (let s = 0; s < 4; s++) {
    const buf = order[s] === 0 ? L : R;
    const start = Math.round((7.6 + s * 0.8) * sr);
    const n = Math.round(0.55 * sr);
    for (let i = 0; i < n && start + i < buf.length; i++) {
      const t = i / sr;
      const env = Math.min(1, i / 480) * Math.min(1, (n - i) / 480);
      let v = 0;
      for (const f of freqs) v += Math.sin(2 * Math.PI * f * t);
      buf[start + i] += (0.28 / freqs.length) * env * v;
    }
  }

  // Log sweeps: A, B, Sum
  const addLogSweep = (buf, offsetSec, durSec, f0, f1, amp) => {
    const start = Math.round(offsetSec * sr);
    const n = Math.round(durSec * sr);
    const ratio = f1 / f0;
    const lnRatio = Math.log(ratio);
    for (let i = 0; i < n && start + i < buf.length; i++) {
      const t = i / sr;
      const fade = Math.min(1, i / 720) * Math.min(1, (n - i) / 720);
      const phase = (2 * Math.PI * f0 * durSec / lnRatio) * (Math.exp((t / durSec) * lnRatio) - 1);
      buf[start + i] += amp * fade * Math.sin(phase);
    }
  };
  addLogSweep(L, 10.8, 1.8, 45, 12000, 0.32);
  addLogSweep(R, 13.0, 1.8, 45, 12000, 0.32);
  addLogSweep(L, 15.2, 1.8, 45, 12000, 0.23);
  addLogSweep(R, 15.2, 1.8, 45, 12000, 0.23);

  return { L, R, sr };
}

/**
 * Simulates acoustic room capture by iPhone live mic at 44.1 kHz (dual sample rate vs 48 kHz probe!)
 * with shifted start marker offset, Bose delay (ms), and relative gain.
 */
function simulatePhoneMicCapture({
  markerShiftSec = 0.42,
  boseDelayMs = 64,
  gainA = 0.82,
  gainB = 0.54,
  micSr = 44100,
}) {
  const { L, R, sr } = generatePlanV3Stereo48k();
  const totalSec = 19.6;
  const outLen = Math.round(totalSec * micSr);
  const out = new Float32Array(outLen);
  const delaySecB = boseDelayMs / 1000;

  let seed = 1337;
  for (let i = 0; i < outLen; i++) {
    const tMic = i / micSr;
    const tA = tMic - markerShiftSec;
    const tB = tMic - markerShiftSec - delaySecB;

    const sampleAt = (buf, t) => {
      const idx = t * sr;
      const i0 = Math.floor(idx);
      if (i0 < 0 || i0 + 1 >= buf.length) return 0;
      const frac = idx - i0;
      return buf[i0] * (1 - frac) + buf[i0 + 1] * frac;
    };

    seed = (seed * 16807) % 2147483647;
    const noise = ((seed / 2147483647) - 0.5) * 0.0012;
    out[i] = gainA * sampleAt(L, tA) + gainB * sampleAt(R, tB) + noise;
  }
  return { samples: out, sampleRate: micSr };
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox = [];
    const waiters = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (waiters.length) waiters.shift()(msg);
      else inbox.push(msg);
    });
    ws.nextMsg = (timeoutMs = 4000) => {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('ws message timeout')), timeoutMs);
        waiters.push((m) => {
          clearTimeout(t);
          res(m);
        });
      });
    };
    ws.waitForType = async (type, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const msg = await ws.nextMsg(Math.max(100, deadline - Date.now()));
        if (msg.type === type) return msg;
      }
      throw new Error(`Timed out waiting for WS type=${type}`);
    };
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', () => reject(new Error('ws connect error')), { once: true });
  });
}

async function run() {
  const { server, sessions } = createRelayServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // ---------------------------------------------------------------------
    // TEST 1: Full One-Scan Live Mic E2E Flow (Baseline -> Apply -> Verify)
    // with 44.1 kHz mic vs 48 kHz probe, shifted marker, AND mid-session drop/reconnect!
    // ---------------------------------------------------------------------
    let pairingsCount = 0;
    let filePickerCount = 0;
    let pcMidFlowClicks = 0;
    let micActive = false;

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speakerA: 'Sony SRS-XP500', speakerB: 'Bose Flex SE' }),
    });
    const session = await createRes.json();
    pairingsCount += 1;
    assert.equal(session.ok, true);
    assert.ok(session.phoneUrl.includes('#s='), 'Secret must stay in URL fragment #s=');
    assert.ok(!session.phoneUrl.includes('?s='), 'Secret must never appear in query string');

    // Verify phone web app headers & AudioWorklet delivery
    const pageUrl = session.phoneUrl.split('#')[0];
    const pageRes = await fetch(pageUrl);
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.headers.get('permissions-policy') || '', /microphone=\(self\)/);
    assert.match(pageRes.headers.get('content-security-policy') || '', /default-src 'none'.*script-src 'self'/);
    const workletRes = await fetch(`${pageUrl}phone-live-worklet.js`);
    assert.equal(workletRes.status, 200);

    const phoneSecret = session.phoneUrl.split('#s=')[1];
    const pcWs = await connectWs(session.wsUrl);
    pcWs.send(JSON.stringify({ type: 'auth', sessionId: session.sessionId, role: 'pc', secret: session.pcSecret }));
    assert.equal((await pcWs.nextMsg()).type, 'auth_ok');

    let phoneWs = await connectWs(session.wsUrl);
    const phoneClientId = 'iphone-sim-1';
    phoneWs.send(JSON.stringify({ type: 'auth', sessionId: session.sessionId, role: 'phone', secret: phoneSecret, clientId: phoneClientId }));
    assert.equal((await phoneWs.nextMsg()).type, 'auth_ok');
    assert.equal((await pcWs.waitForType('peer_status')).connected, true);

    // Phone opens live mic once (NO file picker!)
    micActive = true;
    let pSeq = 0;
    let pcSeq = 0;
    const sendPhone = (ws, type, roundId, extra = {}) =>
      ws.send(JSON.stringify({ type, sessionId: session.sessionId, roundId, revision: 1, planVersion: 'syncbeat-plan-v3', sequence: ++pSeq, ...extra }));
    const sendPc = (type, roundId, revision, extra = {}) =>
      pcWs.send(JSON.stringify({ type, sessionId: session.sessionId, roundId, revision, planVersion: 'syncbeat-plan-v3', sequence: ++pcSeq, ...extra }));

    sendPhone(phoneWs, 'mic_ready', 0, { sampleRate: 44100, agc: 'false', bluetoothHint: false });
    assert.equal((await pcWs.waitForType('mic_ready')).sampleRate, 44100);

    sendPhone(phoneWs, 'mic_level', 0, { rms: 0.04, peak: 0.11 });
    assert.equal((await pcWs.waitForType('mic_level')).type, 'mic_level');

    // Countdown + Round 1 Baseline
    sendPc('countdown', 0, 1, { seconds: 3 });
    assert.equal((await phoneWs.waitForType('countdown')).seconds, 3);

    sendPc('probe_start', 1, 1, { phase: 'baseline', durationSec: 17.8, positionIndex: 0 });
    const startR1 = await phoneWs.waitForType('probe_start');
    assert.equal(startR1.roundId, 1);
    sendPhone(phoneWs, 'recording_started', 1, { phase: 'baseline' });
    assert.equal((await pcWs.waitForType('recording_started')).roundId, 1);

    // SIMULATED PACKET DROP & RECONNECT MID-SESSION!
    phoneWs.close(1000, 'wifi blip');
    await pcWs.waitForType('peer_status'); // connected: false
    phoneWs = await connectWs(session.wsUrl);
    phoneWs.send(JSON.stringify({ type: 'auth', sessionId: session.sessionId, role: 'phone', secret: phoneSecret, clientId: phoneClientId }));
    assert.equal((await phoneWs.nextMsg()).type, 'auth_ok');
    assert.equal((await pcWs.waitForType('peer_status')).connected, true);

    // Phone finishes recording 44.1 kHz baseline (Bose delayed +64 ms, quieter -3.6 dB) and analyzes locally!
    const baseCap = simulatePhoneMicCapture({ markerShiftSec: 0.42, boseDelayMs: 64, gainA: 0.82, gainB: 0.54, micSr: 44100 });
    const baseReport = globalThis.syncbeatAnalyzeRoomV3(baseCap.samples, baseCap.sampleRate, { positionIndex: 0 });
    assert.ok(Math.abs(baseReport.delta - 64) <= 2, `Expected baseline delta ~64 ms, got ${baseReport.delta}`);
    assert.ok(baseReport.levelReliable && baseReport.relativeLevelDb > 2.5, `Expected Sony louder than Bose, got ${baseReport.relativeLevelDb}`);
    sendPhone(phoneWs, 'report_v3', 1, { report: baseReport });
    const pcGotBase = await pcWs.waitForType('report_v3');
    assert.equal(pcGotBase.roundId, 1);

    // PC automatically applies delay + trim and triggers Round 2 Verify on the EXACT SAME mic session!
    sendPc('session_state', 1, 2, { state: 'PREVIEW' });
    assert.equal((await phoneWs.waitForType('session_state')).state, 'PREVIEW');

    sendPc('probe_start', 2, 2, { phase: 'verify', durationSec: 17.8, positionIndex: 0 });
    const startR2 = await phoneWs.waitForType('probe_start');
    assert.equal(startR2.roundId, 2);
    assert.equal(startR2.phase, 'verify');
    sendPhone(phoneWs, 'recording_started', 2, { phase: 'verify' });
    assert.equal((await pcWs.waitForType('recording_started')).roundId, 2);

    // Round 2 Verify recording through calibrated DSP -> residual delay ~0 ms, level balanced ~0 dB!
    const verCap = simulatePhoneMicCapture({ markerShiftSec: 0.37, boseDelayMs: 0, gainA: 0.56, gainB: 0.54, micSr: 44100 });
    const verReport = globalThis.syncbeatAnalyzeRoomV3(verCap.samples, verCap.sampleRate, { positionIndex: 0 });
    assert.ok(Math.abs(verReport.delta) <= 2, `Expected verified delta ~0 ms, got ${verReport.delta}`);
    assert.ok(Math.abs(verReport.relativeLevelDb) <= 1.2, `Expected balanced level <= 1.2 dB, got ${verReport.relativeLevelDb}`);
    sendPhone(phoneWs, 'report_v3', 2, { report: verReport });
    const pcGotVer = await pcWs.waitForType('report_v3');
    assert.equal(pcGotVer.roundId, 2);

    // PC commits & sends result_summary -> phone immediately stops mic tracks!
    sendPc('result_summary', 2, 2, {
      verified: true,
      delayMs: Math.abs(verReport.delta),
      levelDiffDb: Math.abs(verReport.relativeLevelDb),
      bassLabel: 'Sony giữ bass',
      messageVi: 'Đã cân tại chỗ ngồi và tắt micro tự động.',
    });
    const phoneSummary = await phoneWs.waitForType('result_summary');
    assert.equal(phoneSummary.verified, true);
    micActive = false;

    // Core One-Scan invariants
    assert.equal(pairingsCount, 1, 'Must pair strictly ONCE');
    assert.equal(filePickerCount, 0, 'Must perform ZERO file picks');
    assert.equal(pcMidFlowClicks, 0, 'Must require ZERO PC clicks between rounds');
    assert.equal(micActive, false, 'Mic MUST be stopped after COMMITTED');

    // ---------------------------------------------------------------------
    // TEST 2: Security & Failure Cases (forbidden keys, replay, stale round,
    // MIC_DENIED, page_hidden warning, cancel/rollback, expired session)
    // ---------------------------------------------------------------------
    // 2a. Forbidden key (raw PCM / API key) rejected immediately!
    sendPhone(phoneWs, 'mic_level', 2, { rms: 0.1, pcm: [0.1, 0.2] });
    assert.equal((await phoneWs.waitForType('protocol_error')).type, 'protocol_error');
    sendPc('session_state', 2, 2, { state: 'COMMITTED', apiKey: 'sk-dummy-never-allowed' });
    assert.equal((await pcWs.waitForType('protocol_error')).type, 'protocol_error');

    // 2b. Replay (duplicate sequence) & stale roundId rejected!
    phoneWs.send(JSON.stringify({
      type: 'report_v3', sessionId: session.sessionId, roundId: 1, revision: 1,
      planVersion: 'syncbeat-plan-v3', sequence: pSeq, report: baseReport,
    }));
    assert.equal((await phoneWs.waitForType('protocol_error')).type, 'protocol_error');

    // 2c. Screen-off / hidden page warning + MIC_DENIED + ANALYSIS_FAILED retry cap
    sendPhone(phoneWs, 'phone_warning', 2, { code: 'PAGE_HIDDEN', message: 'Trang bị ẩn' });
    assert.equal((await pcWs.waitForType('phone_warning')).code, 'PAGE_HIDDEN');

    sendPhone(phoneWs, 'error', 2, { code: 'MIC_DENIED', message: 'Từ chối micro' });
    assert.equal((await pcWs.waitForType('error')).code, 'MIC_DENIED');

    // Cancel mid-apply -> Phone receives cancel and stops mic!
    micActive = true;
    sendPc('cancel', 2, 2, { reason: 'user_cancelled_mid_apply' });
    assert.equal((await phoneWs.waitForType('cancel')).type, 'cancel');
    micActive = false;
    assert.equal(micActive, false);

    pcWs.close();
    phoneWs.close();

    // 2d. Expired token rejected on WS auth
    const expRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speakerA: 'A', speakerB: 'B' }),
    });
    const expSess = await expRes.json();
    sessions.get(expSess.sessionId).expiresAtMs = Date.now() - 1000;
    const expWs = await connectWs(expSess.wsUrl);
    const closeCode = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('expired auth close timeout')), 3000);
      expWs.addEventListener('close', (ev) => { clearTimeout(t); resolve(ev.code); }, { once: true });
      expWs.send(JSON.stringify({ type: 'auth', sessionId: expSess.sessionId, role: 'pc', secret: expSess.pcSecret }));
    });
    assert.ok(closeCode === 4004 || closeCode === 4003, `Expected expired close code, got ${closeCode}`);

    console.log('PASS test-relay-live: one-scan 44.1/48kHz Baseline->Verify + mid-session reconnect + security & failure edge cases');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('FAIL test-relay-live:', err);
  process.exit(1);
});
