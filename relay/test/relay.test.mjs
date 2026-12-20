import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayServer } from '../server.mjs';

const BANDS = [50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000,12500];
const FLAT = BANDS.map(() => -20);
const SNR = BANDS.map(() => 36);

function makeSampleReport(delta = -42) {
  return {
    mode: 'v3-room',
    planVersion: 'syncbeat-plan-v3',
    positionIndex: 0,
    sampleRateHz: 48000,
    durationSec: 19.5,
    clockDriftPpm: 12,
    clipSamples: 0,
    noiseFloorDbfs: -60.5,
    delta,
    delays: [delta, delta + 0.2, delta - 0.1, delta, delta + 0.1],
    quality: 88,
    relativeLevelDb: 4.1,
    levelReliable: true,
    agcWarning: false,
    aRepeatDiffDb: 0.2,
    bRepeatDiffDb: 0.3,
    bandsHz: BANDS,
    magA: FLAT,
    magB: FLAT,
    magSum: FLAT,
    snrA: SNR,
    snrB: SNR,
    snrSum: SNR,
  };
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
    ws.nextMsg = (timeoutMs = 3000) => {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('ws message timeout')), timeoutMs);
        waiters.push((m) => { clearTimeout(t); res(m); });
      });
    };
    ws.waitClose = (timeoutMs = 3000) =>
      new Promise((res, rej) => {
        if (ws.readyState === WebSocket.CLOSED) return res(1000);
        const t = setTimeout(() => rej(new Error('ws close timeout')), timeoutMs);
        ws.addEventListener('close', (ev) => { clearTimeout(t); res(ev.code); }, { once: true });
      });
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (e) => reject(e), { once: true });
  });
}

test('Relay enforces auth, single phone, binary/secret rejection, anti-replay, reconnect, and full Baseline->Verify flow', async () => {
  const { server } = createRelayServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health & Session creation (phone secret only in URL fragment #s=...)
    const h = await (await fetch(`${base}/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.version, '3.1.1');

    const created = await (await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speakerA: 'Sony SRS-XP500', speakerB: 'Bose Flex SE' }),
    })).json();
    assert.equal(created.ok, true);
    assert.ok(created.phoneUrl.includes('#s='), 'Phone secret must stay in URL fragment');
    const [phoneBaseUrl, phoneHash] = created.phoneUrl.split('#s=');
    assert.ok(phoneHash.length >= 32);

    // Phone HTML served cleanly with strict CSP & Permissions-Policy
    const pageRes = await fetch(phoneBaseUrl);
    assert.equal(pageRes.status, 200);
    assert.ok(pageRes.headers.get('permissions-policy')?.includes('microphone=(self)'));
    assert.ok((await pageRes.text()).includes('phone-signal.js'));

    // 2. Reject bad secret
    const badWs = await connectWs(created.wsUrl);
    badWs.send(JSON.stringify({ type: 'auth', sessionId: created.sessionId, role: 'phone', secret: 'wrong-secret' }));
    assert.equal(await badWs.waitClose(), 4003);

    // 3. Connect PC & Phone
    const pc = await connectWs(created.wsUrl);
    pc.send(JSON.stringify({ type: 'auth', sessionId: created.sessionId, role: 'pc', secret: created.pcSecret }));
    const pcAuth = await pc.nextMsg();
    assert.equal(pcAuth.type, 'auth_ok');
    assert.equal(pcAuth.peerConnected, false);

    const phone = await connectWs(created.wsUrl);
    phone.send(JSON.stringify({ type: 'auth', sessionId: created.sessionId, role: 'phone', secret: phoneHash, clientId: 'iphone-main-01' }));
    const phoneAuth = await phone.nextMsg();
    assert.equal(phoneAuth.type, 'auth_ok');
    assert.equal(phoneAuth.peerConnected, true);
    const peerNotice = await pc.nextMsg();
    assert.equal(peerNotice.type, 'peer_status');
    assert.equal(peerNotice.connected, true);

    // 4. Reject second concurrent phone
    const secondPhone = await connectWs(created.wsUrl);
    secondPhone.send(JSON.stringify({ type: 'auth', sessionId: created.sessionId, role: 'phone', secret: phoneHash, clientId: 'iphone-intruder-02' }));
    assert.equal(await secondPhone.waitClose(), 4009);

    // 5. Reject unauthorized role command (phone cannot issue probe_start)
    phone.send(JSON.stringify({
      type: 'probe_start', sessionId: created.sessionId, roundId: 1, revision: 1, sequence: 1, planVersion: 'syncbeat-plan-v3',
    }));
    const roleErr = await phone.nextMsg();
    assert.equal(roleErr.type, 'protocol_error');

    // 6. Reject forbidden keys (apiKey / pcm)
    phone.send(JSON.stringify({
      type: 'mic_ready', sessionId: created.sessionId, roundId: 0, revision: 0, sequence: 1, planVersion: 'syncbeat-plan-v3',
      apiKey: 'sk-should-be-blocked',
    }));
    const keyErr = await phone.nextMsg();
    assert.equal(keyErr.type, 'protocol_error');

    // 7. Valid Round 1 (Baseline): mic_ready -> probe_start -> report_v3
    phone.send(JSON.stringify({
      type: 'mic_ready', sessionId: created.sessionId, roundId: 0, revision: 0, sequence: 1, planVersion: 'syncbeat-plan-v3',
      sampleRate: 48000,
    }));
    assert.equal((await phone.nextMsg()).type, 'ack');
    assert.equal((await pc.nextMsg()).type, 'mic_ready');

    // Anti-replay: reusing sequence=1 must be rejected!
    phone.send(JSON.stringify({
      type: 'mic_ready', sessionId: created.sessionId, roundId: 0, revision: 0, sequence: 1, planVersion: 'syncbeat-plan-v3',
    }));
    assert.equal((await phone.nextMsg()).type, 'protocol_error');

    pc.send(JSON.stringify({
      type: 'probe_start', sessionId: created.sessionId, roundId: 1, revision: 0, sequence: 1, planVersion: 'syncbeat-plan-v3',
      phase: 'baseline', durationSec: 17.8,
    }));
    assert.equal((await pc.nextMsg()).type, 'ack');
    assert.equal((await phone.nextMsg()).type, 'probe_start');

    phone.send(JSON.stringify({
      type: 'report_v3', sessionId: created.sessionId, roundId: 1, revision: 0, sequence: 2, planVersion: 'syncbeat-plan-v3',
      report: makeSampleReport(-72),
    }));
    assert.equal((await phone.nextMsg()).type, 'ack');
    const baselineMsg = await pc.nextMsg();
    assert.equal(baselineMsg.type, 'report_v3');
    assert.equal(baselineMsg.report.delta, -72);

    // 8. Simulate network drop & reconnect with SAME phone clientId, then run Round 2 (Verify)
    phone.close();
    const dropNotice = await pc.nextMsg();
    assert.equal(dropNotice.type, 'peer_status');
    assert.equal(dropNotice.connected, false);

    const phoneRe = await connectWs(created.wsUrl);
    phoneRe.send(JSON.stringify({ type: 'auth', sessionId: created.sessionId, role: 'phone', secret: phoneHash, clientId: 'iphone-main-01' }));
    assert.equal((await phoneRe.nextMsg()).type, 'auth_ok');
    assert.equal((await pc.nextMsg()).connected, true);

    pc.send(JSON.stringify({
      type: 'probe_start', sessionId: created.sessionId, roundId: 2, revision: 1, sequence: 2, planVersion: 'syncbeat-plan-v3',
      phase: 'verify', durationSec: 17.8,
    }));
    assert.equal((await pc.nextMsg()).type, 'ack');
    assert.equal((await phoneRe.nextMsg()).roundId, 2);

    // Stale round 1 report rejected when round 2 is active
    phoneRe.send(JSON.stringify({
      type: 'report_v3', sessionId: created.sessionId, roundId: 1, revision: 1, sequence: 3, planVersion: 'syncbeat-plan-v3',
      report: makeSampleReport(-72),
    }));
    assert.equal((await phoneRe.nextMsg()).type, 'protocol_error');

    // Valid round 2 verified report
    phoneRe.send(JSON.stringify({
      type: 'report_v3', sessionId: created.sessionId, roundId: 2, revision: 1, sequence: 3, planVersion: 'syncbeat-plan-v3',
      report: makeSampleReport(1),
    }));
    assert.equal((await phoneRe.nextMsg()).type, 'ack');
    const verifyMsg = await pc.nextMsg();
    assert.equal(verifyMsg.type, 'report_v3');
    assert.equal(verifyMsg.report.delta, 1);

    // 9. Reject binary PCM frame immediately (1003)
    phoneRe.send(new Uint8Array([1, 2, 3, 4]));
    assert.equal(await phoneRe.waitClose(), 1003);

    pc.close();
  } finally {
    server.close();
  }
});
