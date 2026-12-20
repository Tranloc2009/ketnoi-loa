/* Web Worker wrapper for SYNCBEAT v3 phone acoustic analysis (offloads FFT/correlation from Safari UI thread). */
importScripts('phone-signal.js');

self.onmessage = function (ev) {
  const msg = ev.data || {};
  try {
    const samples = msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples || []);
    const rate = msg.rate;
    const mode = msg.mode === 'v3-room' ? 'v3-room' : 'delay';
    const report =
      mode === 'v3-room'
        ? self.syncbeatAnalyzeRoomV3(samples, rate, { positionIndex: msg.positionIndex || 0 })
        : self.syncbeatMeasure(samples, rate);
    self.postMessage({ ok: true, report });
  } catch (err) {
    self.postMessage({ ok: false, error: err && err.message ? String(err.message) : 'Không phân tích được bản thu.' });
  }
};
