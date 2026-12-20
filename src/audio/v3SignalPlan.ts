/**
 * SYNCBEAT 3D v3.0 — Shared Signal Plan & Acoustic Analysis Types.
 * Mirrors native/AudioSources.cs (syncbeat-plan-v3) and public/phone-signal.js.
 */

export const SIGNAL_PLAN_V3_VERSION = 'syncbeat-plan-v3';
export const SIGNAL_PLAN_V3_SR = 48000;

export const ISO_THIRD_OCTAVE_BANDS = [
  50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500,
] as const;

export const SIGNAL_PLAN_V3 = {
  version: SIGNAL_PLAN_V3_VERSION,
  sampleRate: SIGNAL_PLAN_V3_SR,
  silencePreSec: 1.2,
  markerOffsetSec: 1.2,
  markerDurSec: 0.12,
  markerF0: 1000,
  markerF1: 3800,
  markerSlotSec: 0.4,
  timingOffsetSec: 1.6,
  timingCount: 5,
  timingPeriodSec: 1.2,
  timingPairGapSec: 0.6,
  chirpDurSec: 0.04,
  chirpUpF0: 800,
  chirpUpF1: 3000,
  chirpDownF0: 3000,
  chirpDownF1: 800,
  levelOffsetSec: 7.6,
  levelSlotSec: 0.8,
  levelBurstSec: 0.55,
  levelOrder: [0, 1, 1, 0] as const,
  levelFreqsHz: [440, 622, 880, 1175, 1568, 2093, 2400] as const,
  sweepAOffsetSec: 10.8,
  sweepBOffsetSec: 13.0,
  sweepSumOffsetSec: 15.2,
  sweepSlotSec: 2.2,
  sweepDurSec: 1.8,
  sweepF0: 45,
  sweepF1: 12000,
  endMarkerOffsetSec: 17.4,
  markerSpacingSec: 16.2,
  totalDurationSec: 17.8,
  recommendedRecordSec: 20,
  bandsHz: ISO_THIRD_OCTAVE_BANDS,
} as const;

export type ProbeSignalKind = 'sine' | 'ear-click' | 'phone-delay' | 'phone-room-v3';

export interface DelayReportV2 {
  delta: number;
  delays: number[];
  quality: number;
}

export interface RoomReportV3 extends DelayReportV2 {
  mode: 'v3-room';
  planVersion: string;
  positionIndex: number;
  sampleRateHz: number;
  durationSec: number;
  clockDriftPpm: number;
  clipSamples: number;
  noiseFloorDbfs: number;
  relativeLevelDb: number;
  levelReliable: boolean;
  agcWarning: boolean;
  aRepeatDiffDb: number;
  bRepeatDiffDb: number;
  bandsHz: number[];
  magA: number[];
  magB: number[];
  magSum: number[];
  snrA: number[];
  snrB: number[];
  snrSum: number[];
}

/**
 * Deterministic generator for the exact syncbeat-plan-v3 stereo timeline (Ch0 = Speaker A, Ch1 = Speaker B).
 * Used by unit tests, fixtures, and end-to-end simulation pipelines.
 */
export function generatePlanV3Stereo(sampleRate = SIGNAL_PLAN_V3_SR): {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
} {
  const totalFrames = Math.round(SIGNAL_PLAN_V3.totalDurationSec * sampleRate);
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  const p = SIGNAL_PLAN_V3;

  const writeLinearChirp = (dst: Float32Array, startSec: number, durSec: number, f0: number, f1: number, amp: number) => {
    const start = Math.round(startSec * sampleRate);
    const len = Math.round(durSec * sampleRate);
    const k = (f1 - f0) / (2 * durSec);
    for (let i = 0; i < len && start + i < dst.length; i++) {
      const t = i / sampleRate;
      const w = Math.sin((Math.PI * i) / len) ** 2;
      dst[start + i] += amp * w * Math.sin(2 * Math.PI * (f0 * t + k * t * t));
    }
  };

  // Start & End markers strictly on Speaker A
  writeLinearChirp(left, p.markerOffsetSec, p.markerDurSec, p.markerF0, p.markerF1, 0.2);
  writeLinearChirp(left, p.endMarkerOffsetSec, p.markerDurSec, p.markerF0, p.markerF1, 0.2);

  // 5x timing chirp pairs (A up, B down +600 ms)
  for (let j = 0; j < p.timingCount; j++) {
    const base = p.timingOffsetSec + j * p.timingPeriodSec;
    writeLinearChirp(left, base, p.chirpDurSec, p.chirpUpF0, p.chirpUpF1, 0.18);
    writeLinearChirp(right, base + p.timingPairGapSec, p.chirpDurSec, p.chirpDownF0, p.chirpDownF1, 0.18);
  }

  // A-B-B-A level reference bursts (identical multi-sine energy inside 400-2500 Hz)
  const norm = 0.18 / Math.sqrt(p.levelFreqsHz.length);
  for (let b = 0; b < p.levelOrder.length; b++) {
    const dst = p.levelOrder[b] === 0 ? left : right;
    const start = Math.round((p.levelOffsetSec + b * p.levelSlotSec) * sampleRate);
    const len = Math.round(p.levelBurstSec * sampleRate);
    for (let i = 0; i < len && start + i < dst.length; i++) {
      const t = i / sampleRate;
      const fade = Math.min(1, i / (sampleRate * 0.03), (len - 1 - i) / (sampleRate * 0.03));
      let s = 0;
      for (let f = 0; f < p.levelFreqsHz.length; f++) {
        s += Math.sin(2 * Math.PI * p.levelFreqsHz[f] * t + f * 0.73);
      }
      dst[start + i] += s * norm * fade;
    }
  }

  // Exponential log sweeps (45 Hz -> 12 kHz, 1.8 s)
  const writeLogSweep = (dst: Float32Array, startSec: number, amp: number) => {
    const start = Math.round(startSec * sampleRate);
    const len = Math.round(p.sweepDurSec * sampleRate);
    const k = Math.log(p.sweepF1 / p.sweepF0);
    const fadeLen = Math.round(sampleRate * 0.02);
    for (let i = 0; i < len && start + i < dst.length; i++) {
      const t = i / sampleRate;
      const phase = (2 * Math.PI * p.sweepF0 * p.sweepDurSec * (Math.exp((k * t) / p.sweepDurSec) - 1)) / k;
      const fade = Math.min(1, i / fadeLen, (len - 1 - i) / fadeLen);
      dst[start + i] += amp * fade * Math.sin(phase);
    }
  };

  writeLogSweep(left, p.sweepAOffsetSec, 0.16);
  writeLogSweep(right, p.sweepBOffsetSec, 0.16);
  writeLogSweep(left, p.sweepSumOffsetSec, 0.16 * Math.SQRT1_2);
  writeLogSweep(right, p.sweepSumOffsetSec, 0.16 * Math.SQRT1_2);

  return { left, right, sampleRate };
}
