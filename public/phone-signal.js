// SYNCBEAT 3D v3.0 acoustic analyzer (shared between iPhone Safari, Web Worker, PC import, and Node tests).
// Supports:
//   1) Legacy v2.3 dual-chirp timing: syncbeatMeasure(samples, rate)
//   2) v3 room measurement plan (syncbeat-plan-v3): markers + 5x chirp timing + A-B-B-A level + 45Hz-12kHz log sweeps
//   3) Safe stereo-to-mono helper + anti-aliased resampling + clipping/AGC/drift/SNR validation
(function (root) {
  'use strict';

  const ISO_THIRD_OCTAVE_BANDS = [
    50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
    1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500,
  ];

  // Exact v3 Signal Plan timing offsets (seconds, integer-exact at 48 kHz master timeline).
  // Start Marker & End Marker are emitted ONLY on Speaker A (first endpoint in fixed endpointOrder).
  const PLAN_V3 = {
    version: 'syncbeat-plan-v3',
    sampleRate: 48000,
    silencePreSec: 1.2,      // 0.0 -> 1.2 s: ambient noise floor
    markerOffsetSec: 1.2,    // 1.2 -> 1.6 s: Start Marker (0.12 s chirp 1000->3800 Hz + 0.28 s guard)
    markerDurSec: 0.12,
    markerF0: 1000,
    markerF1: 3800,
    markerSlotSec: 0.4,
    timingOffsetSec: 1.6,    // 1.6 -> 7.6 s: 5 x 1.2 s dual chirp pairs (A up @ +0, B down @ +0.6 s)
    timingCount: 5,
    timingPeriodSec: 1.2,
    timingPairGapSec: 0.6,
    chirpDurSec: 0.04,
    chirpUpF0: 800,
    chirpUpF1: 3000,
    chirpDownF0: 3000,
    chirpDownF1: 800,
    levelOffsetSec: 7.6,     // 7.6 -> 10.8 s: A, B, B, A reference bursts (4 x 0.8 s slot: 0.55 s tone + 0.25 s gap)
    levelSlotSec: 0.8,
    levelBurstSec: 0.55,
    levelOrder: [0, 1, 1, 0], // A, B, B, A
    levelFreqsHz: [440, 622, 880, 1175, 1568, 2093, 2400], // deterministic multi-sine inside 400-2500 Hz
    sweepAOffsetSec: 10.8,   // 10.8 -> 13.0 s: Sweep on A only
    sweepBOffsetSec: 13.0,   // 13.0 -> 15.2 s: Sweep on B only
    sweepSumOffsetSec: 15.2, // 15.2 -> 17.4 s: Sweep on A + B (-3 dB each)
    sweepSlotSec: 2.2,
    sweepDurSec: 1.8,
    sweepF0: 45,
    sweepF1: 12000,
    endMarkerOffsetSec: 17.4, // 17.4 -> 17.8 s: End Marker (exact +16.200 s from Start Marker)
    markerSpacingSec: 16.2,
    totalDurationSec: 17.8,
    recommendedRecordSec: 20,
    bandsHz: ISO_THIRD_OCTAVE_BANDS,
  };

  function median(arr) {
    if (!arr.length) return NaN;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function round1(x) {
    return Math.round(x * 10) / 10;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // Deterministic anti-aliasing Butterworth 2-stage low-pass filter (24 dB/oct) before downsampling.
  function lowPassCopy(samples, srcRate, cutoffHz) {
    if (srcRate <= cutoffHz * 2.15) return Float32Array.from(samples);
    const out = new Float32Array(samples.length);
    let src = samples;
    for (let stage = 0; stage < 2; stage++) {
      const w0 = (2 * Math.PI * cutoffHz) / srcRate;
      const cosW0 = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
      const a0 = 1 + alpha;
      const b0 = (1 - cosW0) / (2 * a0);
      const b1 = (1 - cosW0) / a0;
      const b2 = b0;
      const a1 = (-2 * cosW0) / a0;
      const a2 = (1 - alpha) / a0;
      let z1 = 0, z2 = 0;
      for (let i = 0; i < src.length; i++) {
        const x = Number.isFinite(src[i]) ? src[i] : 0;
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        out[i] = y;
      }
      src = out;
    }
    return out;
  }

  // 2nd-order Butterworth band-pass filter used for 400-2500 Hz level comparison.
  function bandPassCopy(samples, srcRate, lowHz, highHz) {
    const out = new Float32Array(samples.length);
    // Cascade HPF @ lowHz + LPF @ highHz
    const applyBiquad = (input, target, f0, highPass) => {
      const fc = clamp(f0, 20, srcRate * 0.45);
      const w0 = (2 * Math.PI * fc) / srcRate;
      const cosW0 = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
      const a0 = 1 + alpha;
      const b0 = (highPass ? (1 + cosW0) / 2 : (1 - cosW0) / 2) / a0;
      const b1 = (highPass ? -(1 + cosW0) : 1 - cosW0) / a0;
      const b2 = b0;
      const a1 = (-2 * cosW0) / a0;
      const a2 = (1 - alpha) / a0;
      let z1 = 0, z2 = 0;
      for (let i = 0; i < input.length; i++) {
        const x = Number.isFinite(input[i]) ? input[i] : 0;
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        target[i] = y;
      }
    };
    applyBiquad(samples, out, lowHz, true);
    applyBiquad(out, out, highHz, false);
    return out;
  }

  function downsampleWithAntiAlias(samples, srcRate, dstRate) {
    if (srcRate === dstRate) return Float32Array.from(samples);
    const filtered = srcRate > dstRate ? lowPassCopy(samples, srcRate, dstRate * 0.425) : samples;
    const nOut = Math.floor((filtered.length * dstRate) / srcRate);
    const out = new Float32Array(nOut);
    const maxIdx = filtered.length - 1;
    const ratio = srcRate / dstRate;
    for (let i = 0; i < nOut; i++) {
      const pos = i * ratio;
      const n = Math.floor(pos);
      const frac = pos - n;
      const s0 = filtered[n <= maxIdx ? n : maxIdx];
      const s1 = filtered[n + 1 <= maxIdx ? n + 1 : maxIdx];
      out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
  }

  function extractMonoSamples(channels) {
    if (!channels || !channels.length) return new Float32Array(0);
    if (channels.length === 1) return Float32Array.from(channels[0]);
    const ch0 = channels[0];
    const ch1 = channels[1];
    const len = Math.min(ch0.length, ch1.length);
    const mono = new Float32Array(len);
    let e0 = 0, e1 = 0, eSum = 0;
    for (let i = 0; i < len; i++) {
      const a = Number.isFinite(ch0[i]) ? ch0[i] : 0;
      const b = Number.isFinite(ch1[i]) ? ch1[i] : 0;
      const m = 0.5 * (a + b);
      mono[i] = m;
      e0 += a * a;
      e1 += b * b;
      eSum += m * m;
    }
    // If stereo channels are nearly out of phase (sum drops heavily), pick the stronger channel.
    if (eSum < 0.25 * Math.max(e0, e1)) {
      return Float32Array.from(e0 >= e1 ? ch0.subarray(0, len) : ch1.subarray(0, len));
    }
    return mono;
  }

  // Matched filter search for a Hann-windowed linear chirp on 8 kHz signal.
  function findChirpPeaks8k(x, f0, f1, durSec, minQ, minGapMs, stepSamples, startIdx, endIdx) {
    const sr = 8000;
    const len = Math.round(durSec * sr);
    const k = (f1 - f0) / (2 * durSec);
    const re = new Float32Array(len);
    const im = new Float32Array(len);
    let norm = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const phase = 2 * Math.PI * (f0 * t + k * t * t);
      const w = Math.sin((Math.PI * i) / len) ** 2;
      norm += w * w;
      re[i] = w * Math.sin(phase);
      im[i] = w * Math.cos(phase);
    }

    const from = Math.max(0, startIdx || 0);
    const to = Math.min(x.length - len - 1, endIdx !== undefined ? endIdx : x.length - len - 1);
    const peaks = [];
    for (let i = from; i <= to; i += stepSamples) {
      let a = 0, b = 0, p = 0;
      for (let j = 0; j < len; j++) {
        const v = x[i + j];
        a += v * re[j];
        b += v * im[j];
        p += v * v;
      }
      const q = (2 * (a * a + b * b)) / (norm * p + 1e-10);
      if (q < minQ || p < 1e-6) continue;
      const tMs = i / 8;
      const last = peaks.length ? peaks[peaks.length - 1] : null;
      if (last && tMs - last.t < minGapMs) {
        if (last.q < q) {
          last.t = tMs;
          last.q = q;
          last.p = p / len;
        }
      } else {
        peaks.push({ t: tMs, q, p: p / len });
      }
    }
    return peaks;
  }

  // Legacy v2.3 API (preserved identically in contract, upgraded with anti-aliasing & bounds safety).
  function measure(samples, rate) {
    const sr = 8000, period = 1200;
    if (!Number.isFinite(rate) || rate < 8000 || samples.length < rate * 4 || samples.length > rate * 45) {
      throw Error('Cần bản thu từ 4 đến 45 giây.');
    }
    const x = downsampleWithAntiAlias(samples, rate, sr);
    const a = findChirpPeaks8k(x, 800, 3000, 0.04, 0.14, 140, 2);
    const b = findChirpPeaks8k(x, 3000, 800, 0.04, 0.14, 140, 2);
    const pairs = [];
    for (const p of a) {
      const group = b.filter((v) => Math.abs(v.t - p.t - 600) <= 380);
      if (group.length === 1) pairs.push({ at: p.t, d: group[0].t - p.t - 600, q: Math.min(p.q, group[0].q) });
    }
    if (pairs.length < 3) {
      throw Error('Chưa đủ 3 cặp tiếng rõ. Giữ yên điện thoại, thu lại 9 giây và tránh nói chuyện.');
    }
    const center = median(pairs.map((p) => p.d));
    const good = pairs.filter((p) => Math.abs(p.d - center) <= 4);
    if (
      good.length < 3 ||
      good.length < 0.75 * pairs.length ||
      good.some((p) => Math.abs(p.at - good[0].at - Math.round((p.at - good[0].at) / period) * period) > 12)
    ) {
      throw Error('Chưa đủ 3 cặp tiếng rõ. Giữ yên điện thoại, thu lại 9 giây và tránh nói chuyện.');
    }
    const delays = good.map((p) => p.d);
    const delta = Math.round(median(delays));
    if (Math.abs(delta) > 300) {
      throw Error('Độ lệch ngoài khoảng ±300 ms. Hãy kết nối lại loa rồi đo lại.');
    }
    return { delta, delays, quality: Math.round(100 * median(good.map((p) => p.q))) };
  }

  // Iterative in-place Cooley-Tukey radix-2 FFT (power-of-2 length).
  function fftInPlace(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wlenR = Math.cos(ang);
      const wlenI = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wr = 1, wi = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j++) {
          const uR = re[i + j], uI = im[i + j];
          const vR = re[i + j + half] * wr - im[i + j + half] * wi;
          const vI = re[i + j + half] * wi + im[i + j + half] * wr;
          re[i + j] = uR + vR;
          im[i + j] = uI + vI;
          re[i + j + half] = uR - vR;
          im[i + j + half] = uI - vI;
          const nextWr = wr * wlenR - wi * wlenI;
          wi = wr * wlenI + wi * wlenR;
          wr = nextWr;
        }
      }
    }
  }

  function nextPow2(n) {
    let p = 1;
    while (p < n) p <<= 1;
    return p;
  }

  // Average power spectral density inside [fLo, fHi] using a Hann-windowed segment.
  function measureBandPower(samples, rate, startSample, endSample, fLo, fHi) {
    const from = Math.max(0, Math.floor(startSample));
    const to = Math.min(samples.length, Math.floor(endSample));
    const segLen = to - from;
    if (segLen < 32) return 0;
    const fftLen = clamp(nextPow2(segLen), 256, 16384);
    const re = new Float32Array(fftLen);
    const im = new Float32Array(fftLen);
    const copyLen = Math.min(segLen, fftLen);
    let winSq = 0;
    for (let i = 0; i < copyLen; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (copyLen - 1 || 1)));
      const s = Number.isFinite(samples[from + i]) ? samples[from + i] : 0;
      re[i] = s * w;
      winSq += w * w;
    }
    fftInPlace(re, im);
    const binHz = rate / fftLen;
    const kLo = Math.max(1, Math.floor(fLo / binHz));
    const kHi = Math.min((fftLen >> 1) - 1, Math.ceil(fHi / binHz));
    if (kHi < kLo) return 0;
    let sum = 0;
    for (let k = kLo; k <= kHi; k++) {
      sum += re[k] * re[k] + im[k] * im[k];
    }
    // Scale to mean-square time-domain power in the band (accounting for positive+negative spectrum & Hann energy).
    return (2 * sum) / (fftLen * winSq + 1e-12);
  }

  function rmsPower(samples, startSample, endSample) {
    const from = Math.max(0, Math.floor(startSample));
    const to = Math.min(samples.length, Math.floor(endSample));
    if (to <= from) return 0;
    let sum = 0;
    for (let i = from; i < to; i++) {
      const s = Number.isFinite(samples[i]) ? samples[i] : 0;
      sum += s * s;
    }
    return sum / (to - from);
  }

  function powerToDbfs(power) {
    return power > 1e-12 ? 10 * Math.log10(power) : -120;
  }

  // Analyze a full syncbeat-plan-v3 recording.
  function analyzeRoomV3(samples, rate, options) {
    const opts = options || {};
    if (!Number.isFinite(rate) || rate < 16000) {
      throw Error('Tần số lấy mẫu bản thu quá thấp (cần >= 16 kHz).');
    }
    const durationSec = samples.length / rate;
    if (durationSec < PLAN_V3.totalDurationSec - 1.5) {
      throw Error('Bản thu quá ngắn. Hãy thu trọn 20 giây cho tới khi hết tiếng thử.');
    }
    if (durationSec > 45) {
      throw Error('Bản thu quá dài (tối đa 45 giây).');
    }

    // 1. Clipping detection
    let clipSamples = 0;
    let maxAbs = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = Math.abs(samples[i]);
      if (v > maxAbs) maxAbs = v;
      if (v >= 0.99) clipSamples++;
    }
    if (maxAbs < 0.002) {
      throw Error('Không nghe thấy tín hiệu thử. Kiểm tra micro và tăng nhẹ âm lượng loa.');
    }
    const clipLimit = Math.max(5, Math.floor(rate * 0.0005));
    if (clipSamples > clipLimit) {
      throw Error(`Bản thu bị cắt đỉnh (${clipSamples} mẫu). Giảm âm lượng loa xuống rồi thu lại.`);
    }

    // 2. Locate Start Marker and End Marker on anti-aliased 8 kHz stream
    const x8 = downsampleWithAntiAlias(samples, rate, 8000);
    const markerPeaks = findChirpPeaks8k(
      x8,
      PLAN_V3.markerF0,
      PLAN_V3.markerF1,
      PLAN_V3.markerDurSec,
      0.14,
      500,
      4
    );
    if (markerPeaks.length < 2) {
      throw Error('Thiếu dấu mốc đầu/cuối. Hãy bấm quay trước khi phát và dừng sau khi hết tiếng.');
    }

    // Find the best pair separated by ~16.200 s (± 0.25 s allows up to ±15000 ppm before fine check).
    let bestStart = null, bestEnd = null, bestScore = -1;
    const expectedMs = PLAN_V3.markerSpacingSec * 1000;
    for (let i = 0; i < markerPeaks.length; i++) {
      for (let j = i + 1; j < markerPeaks.length; j++) {
        const diffMs = markerPeaks[j].t - markerPeaks[i].t;
        if (Math.abs(diffMs - expectedMs) <= 250) {
          const score = markerPeaks[i].q + markerPeaks[j].q;
          if (score > bestScore) {
            bestScore = score;
            bestStart = markerPeaks[i];
            bestEnd = markerPeaks[j];
          }
        }
      }
    }
    if (!bestStart || !bestEnd) {
      throw Error('Không nhận diện đúng cặp dấu mốc đầu/cuối (có thể bản thu bị ngắt giữa chừng).');
    }

    const measuredSpacingSec = (bestEnd.t - bestStart.t) / 1000;
    const clockDriftPpm = Math.round(((measuredSpacingSec - PLAN_V3.markerSpacingSec) / PLAN_V3.markerSpacingSec) * 1e6);
    if (Math.abs(clockDriftPpm) > 2500) {
      throw Error('Tốc độ thu âm lệch quá lớn. Hãy thử chọn tệp Ghi âm M4A/WAV khác.');
    }
    const timeScale = measuredSpacingSec / PLAN_V3.markerSpacingSec;
    const t0Sec = bestStart.t / 1000;

    // Helper: convert plan offset (seconds relative to Start Marker) to sample index in recording
    const relToSample = (relSec) => Math.round((t0Sec + relSec * timeScale) * rate);

    // Verify timing window fits comfortably inside the recording
    if (t0Sec < 0.05) {
      throw Error('Bản thu bị mất đoạn đầu trước dấu mốc. Hãy bấm ghi âm sớm hơn.');
    }
    if (relToSample(PLAN_V3.markerSpacingSec + PLAN_V3.markerDurSec) > samples.length) {
      throw Error('Bản thu bị cắt mất đoạn cuối. Hãy thu trọn 20 giây.');
    }

    // 3. Ambient noise floor (use quiet window 0.9 s -> 0.2 s before Start Marker, clamped inside file)
    const noiseStart = Math.max(0, relToSample(-Math.min(1.0, Math.max(0.25, t0Sec - 0.05))));
    const noiseEnd = Math.max(noiseStart + Math.floor(rate * 0.15), relToSample(-0.12));
    const noisePower = rmsPower(samples, noiseStart, Math.min(samples.length, noiseEnd));
    const noiseFloorDbfs = round1(powerToDbfs(noisePower));

    // 4. Timing dual-chirp analysis strictly inside [timingOffset - markerOffset, levelOffset - markerOffset]
    const relTimingStartMs = (PLAN_V3.timingOffsetSec - PLAN_V3.markerOffsetSec) * 1000 - 250;
    const relTimingEndMs = (PLAN_V3.levelOffsetSec - PLAN_V3.markerOffsetSec) * 1000 + 200;
    const idxTimingStart = Math.max(0, Math.round((t0Sec * 1000 + relTimingStartMs * timeScale) * 8));
    const idxTimingEnd = Math.min(x8.length - 1, Math.round((t0Sec * 1000 + relTimingEndMs * timeScale) * 8));
    const upPeaks = findChirpPeaks8k(x8, PLAN_V3.chirpUpF0, PLAN_V3.chirpUpF1, PLAN_V3.chirpDurSec, 0.14, 140, 2, idxTimingStart, idxTimingEnd);
    const downPeaks = findChirpPeaks8k(x8, PLAN_V3.chirpDownF0, PLAN_V3.chirpDownF1, PLAN_V3.chirpDurSec, 0.14, 140, 2, idxTimingStart, idxTimingEnd);
    const pairs = [];
    for (const p of upPeaks) {
      const expectedPairMs = PLAN_V3.timingPairGapSec * 1000 * timeScale;
      const group = downPeaks.filter((v) => Math.abs(v.t - p.t - expectedPairMs) <= 380);
      if (group.length === 1) {
        const dMs = (group[0].t - p.t - expectedPairMs) / timeScale;
        pairs.push({ at: p.t, d: dMs, q: Math.min(p.q, group[0].q) });
      }
    }
    if (pairs.length < 3) {
      throw Error('Chưa đủ 3 cặp chirp đo trễ rõ ràng. Giữ yên iPhone và giảm ồn phòng.');
    }
    const center = median(pairs.map((p) => p.d));
    const goodPairs = pairs.filter((p) => Math.abs(p.d - center) <= 4);
    const scaledPeriodMs = PLAN_V3.timingPeriodSec * 1000 * timeScale;
    if (
      goodPairs.length < 3 ||
      goodPairs.length < 0.75 * pairs.length ||
      goodPairs.some((p) => Math.abs(p.at - goodPairs[0].at - Math.round((p.at - goodPairs[0].at) / scaledPeriodMs) * scaledPeriodMs) > 12)
    ) {
      throw Error('Các lần đo độ trễ không nhất quán (vọng hoặc nhiễu). Hãy giữ yên điện thoại và đo lại.');
    }
    const delays = goodPairs.map((p) => round1(p.d));
    const delta = Math.round(median(delays));
    if (Math.abs(delta) > 300) {
      throw Error('Độ lệch ngoài khoảng ±300 ms. Hãy kết nối lại loa rồi đo lại.');
    }
    const quality = Math.round(100 * median(goodPairs.map((p) => p.q)));

    // 5. Relative Level Reference A-B-B-A (400-2500 Hz bandpass RMS, linear noise subtraction)
    const bp = bandPassCopy(samples, rate, 400, 2500);
    const bpNoisePower = rmsPower(bp, noiseStart, Math.min(bp.length, noiseEnd));
    const relLevelStart = PLAN_V3.levelOffsetSec - PLAN_V3.markerOffsetSec;
    const burstPowers = [];
    for (let i = 0; i < 4; i++) {
      const spk = PLAN_V3.levelOrder[i]; // 0 = A, 1 = B
      const delaySec = spk === 1 ? delta / 1000 : 0;
      const slotStart = relLevelStart + i * PLAN_V3.levelSlotSec + delaySec;
      // Use middle stable window (skip 0.08 s attack & 0.08 s decay/room tail)
      const pRaw = rmsPower(bp, relToSample(slotStart + 0.08), relToSample(slotStart + PLAN_V3.levelBurstSec - 0.08));
      const pNet = Math.max(0, pRaw - bpNoisePower);
      burstPowers.push(pNet);
    }
    const a1Db = powerToDbfs(burstPowers[0]);
    const b1Db = powerToDbfs(burstPowers[1]);
    const b2Db = powerToDbfs(burstPowers[2]);
    const a2Db = powerToDbfs(burstPowers[3]);
    const aRepeatDiffDb = round1(Math.abs(a1Db - a2Db));
    const bRepeatDiffDb = round1(Math.abs(b1Db - b2Db));
    const aDb = median([a1Db, a2Db]);
    const bDb = median([b1Db, b2Db]);
    const aSnr = round1(powerToDbfs(Math.max(1e-12, Math.max(burstPowers[0], burstPowers[3]))) - powerToDbfs(bpNoisePower));
    const bSnr = round1(powerToDbfs(Math.max(1e-12, Math.max(burstPowers[1], burstPowers[2]))) - powerToDbfs(bpNoisePower));
    const agcWarning = aRepeatDiffDb > 2.0 || bRepeatDiffDb > 2.0;
    const levelReliable = !agcWarning && aSnr >= 10 && bSnr >= 10 && Number.isFinite(aDb - bDb);
    const relativeLevelDb = round1(clamp(aDb - bDb, -30, 30));

    // 6. Log Sweep 1/3-octave magnitude & SNR extraction (45 Hz -> 12 kHz)
    const sweepK = Math.log(PLAN_V3.sweepF1 / PLAN_V3.sweepF0);
    const sweepTimeForFreq = (f) => (PLAN_V3.sweepDurSec * Math.log(f / PLAN_V3.sweepF0)) / sweepK;
    const bandRatio = Math.pow(2, 1 / 6); // half 1/3-octave step
    const bandsHz = ISO_THIRD_OCTAVE_BANDS;

    // Reference noise PSD per band (same measurement window length per band for fair SNR!)
    const noiseBandPowers = bandsHz.map((fc) => {
      const fLo = Math.max(30, fc / bandRatio);
      const fHi = Math.min(rate * 0.48, fc * bandRatio);
      return measureBandPower(samples, rate, noiseStart, Math.min(samples.length, noiseEnd), fLo, fHi);
    });

    const extractSweep = (sweepOffsetSec, extraDelaySec) => {
      const mags = new Array(bandsHz.length);
      const snrs = new Array(bandsHz.length);
      const relBase = sweepOffsetSec - PLAN_V3.markerOffsetSec + extraDelaySec;
      for (let i = 0; i < bandsHz.length; i++) {
        const fc = bandsHz[i];
        const fLo = Math.max(PLAN_V3.sweepF0, fc / bandRatio);
        const fHi = Math.min(PLAN_V3.sweepF1, fc * bandRatio);
        const tStart = Math.max(0.01, sweepTimeForFreq(fLo));
        const tEnd = Math.min(PLAN_V3.sweepDurSec - 0.01, sweepTimeForFreq(fHi));
        // Ensure a minimum analysis window of 75 ms around the center frequency for low-frequency stability.
        const tMid = (tStart + tEnd) / 2;
        const winStart = Math.max(0, tMid - Math.max(0.0375, (tEnd - tStart) * 0.5));
        const winEnd = Math.min(PLAN_V3.sweepDurSec + 0.06, tMid + Math.max(0.0375, (tEnd - tStart) * 0.5));
        const pRaw = measureBandPower(
          samples,
          rate,
          relToSample(relBase + winStart),
          relToSample(relBase + winEnd),
          fLo * 0.92,
          Math.min(rate * 0.48, fHi * 1.08)
        );
        const pNoise = noiseBandPowers[i];
        const pNet = Math.max(0, pRaw - pNoise);
        const snrDb = pNoise > 1e-12 ? 10 * Math.log10(Math.max(1e-12, pNet) / pNoise) : (pNet > 1e-10 ? 60 : 0);
        mags[i] = round1(clamp(powerToDbfs(pNet), -96, 6));
        snrs[i] = round1(clamp(snrDb, 0, 80));
      }
      return { mags, snrs };
    };

    const delayBSec = delta / 1000;
    const sweepA = extractSweep(PLAN_V3.sweepAOffsetSec, 0);
    const sweepB = extractSweep(PLAN_V3.sweepBOffsetSec, delayBSec);
    // For combined sum, anchor at A (or midpoint when slightly offset); physical arrival difference is real room behavior.
    const sweepSum = extractSweep(PLAN_V3.sweepSumOffsetSec, Math.min(0, delayBSec));

    // Compensate -3 dB digital scaling used on Sweep A+B Sum so magnitude compares fairly with single-speaker sweeps.
    const magSum = sweepSum.mags.map((db) => round1(clamp(db + 3.0, -96, 12)));

    // Sanity check: require enough SNR in the mid-band on at least A & B
    const midSnrA = median(sweepA.snrs.slice(9, 18)); // 400 - 2500 Hz
    const midSnrB = median(sweepB.snrs.slice(9, 18));
    if (midSnrA < 8 || midSnrB < 8) {
      throw Error('Mức tín hiệu dải trung quá yếu so với tiếng ồn nền. Tăng nhẹ âm lượng loa hoặc giảm ồn.');
    }

    return {
      mode: 'v3-room',
      planVersion: PLAN_V3.version,
      positionIndex: typeof opts.positionIndex === 'number' ? opts.positionIndex : 0,
      sampleRateHz: Math.round(rate),
      durationSec: round1(durationSec),
      clockDriftPpm,
      clipSamples,
      noiseFloorDbfs,
      delta,
      delays,
      quality,
      relativeLevelDb,
      levelReliable,
      agcWarning,
      aRepeatDiffDb,
      bRepeatDiffDb,
      bandsHz,
      magA: sweepA.mags,
      magB: sweepB.mags,
      magSum,
      snrA: sweepA.snrs,
      snrB: sweepB.snrs,
      snrSum: sweepSum.snrs,
    };
  }

  root.syncbeatPlanV3 = PLAN_V3;
  root.syncbeatExtractMono = extractMonoSamples;
  root.syncbeatMeasure = measure;
  root.syncbeatAnalyzeRoomV3 = analyzeRoomV3;
})(globalThis);
