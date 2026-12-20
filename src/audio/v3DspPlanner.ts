/**
 * SYNCBEAT 3D v3.0 — Deterministic Room Calibration DSP Planner.
 *
 * Pure, testable, offline-first DSP optimization covering:
 *   A. Attenuation-only Relative Level Trim (400-2500 Hz, max -9 dB, AGC check)
 *   B. Bass Allocation ("full-range" | "sony-bass" | "custom", keyed by endpointId)
 *   C. Per-Speaker Auto EQ (max 6 biquads, Q 0.5-3.0, cut max -6 dB, boost OFF by default)
 *   D. Shared Room Correction (max 4 biquads, 50-300/500 Hz, multi-point robust median)
 *
 * Never assumes brand latency or frequency response. Labels predictions honestly as
 * "computed" ("Dự kiến"); only re-measurement marks a profile as "verified" ("Đã đo lại").
 */

import {
  clampFreq,
  clampGain,
  clampPreamp,
  clampQ,
  computeBiquadCoefficients,
  evaluateCompositeResponseDb,
  type EqBand,
  type ParametricEqConfig,
} from './parametricEq';
import { ISO_THIRD_OCTAVE_BANDS, type RoomReportV3 } from './v3SignalPlan';

export type TargetCurveId = 'natural' | 'warm' | 'deep-bass' | 'vocal';
export type BassModeId = 'full-range' | 'sony-bass' | 'custom';
export type CalibrationVerification = 'unmeasured' | 'computed' | 'verified' | 'recheck';

export interface VerificationOutcome {
  accepted: boolean;
  verified: boolean;
  residualDelayMs: number;
  residualLevelDiffDb: number;
  beforeErrorDb: number;
  afterErrorDb: number;
  bassChangeDb: number;
  clippingDetected: boolean;
  reasonVi: string;
  selectedProfile: RoomProfileV3;
}

export interface LevelTrimPlan {
  trimADb: number; // -9..0
  trimBDb: number; // -9..0
  measuredDiffDb: number; // A - B
  reliable: boolean;
  warning: string | null;
}

export interface BassAllocationPlan {
  mode: BassModeId;
  bassOwnerEndpointId: string | null;
  partnerEndpointId: string | null;
  cutoffHz: number;
  shelfCutDb: number;
  filterType: 'lowshelf' | 'lowcut';
  monoBassFold: boolean;
  bypass: boolean;
  reason: string;
  warning: string | null;
}

export interface AutoEqResult {
  speakerEqA: ParametricEqConfig;
  speakerEqB: ParametricEqConfig;
  predictedA: number[];
  predictedB: number[];
  notesA: string[];
  notesB: string[];
}

export interface RoomCorrectionResult {
  roomEq: ParametricEqConfig;
  predictedSum: number[];
  beforeErrorDb: number;
  afterErrorDb: number;
  pointVarianceMaxDb: number;
  singlePointLimited: boolean;
  recommendedBypass: boolean;
  notes: string[];
  warning: string | null;
}

export interface RoomProfileV3 {
  schemaVersion: 3;
  roomName: string;
  endpointA: string;
  endpointB: string;
  nameA: string;
  nameB: string;
  sampleRateA: number;
  sampleRateB: number;
  delayAMs: number;
  delayBMs: number;
  relativeDeltaMs: number;
  levelTrim: LevelTrimPlan;
  bassPlan: BassAllocationPlan;
  targetCurve: TargetCurveId;
  intensityPct: number;
  allowBoost: boolean;
  autoEqA: ParametricEqConfig;
  autoEqB: ParametricEqConfig;
  roomEq: ParametricEqConfig;
  manualBaselineFingerprint: string;
  referenceVolumes: Record<string, number>;
  channelRoles: Record<string, 'left' | 'right' | 'stereo'>;
  reports: RoomReportV3[];
  bandsHz: number[];
  measuredA: number[];
  measuredB: number[];
  measuredSum: number[];
  predictedA: number[];
  predictedB: number[];
  predictedSum: number[];
  remeasuredSum: number[] | null;
  verification: CalibrationVerification;
  confidence: number; // 0..100
  layerBypass: {
    trim: boolean;
    bass: boolean;
    autoEq: boolean;
    roomEq: boolean;
  };
  updatedAt: number;
  notes: string[];
}

const BASS_CANDIDATES_HZ = [80, 100, 120, 140, 160] as const;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function weightedMedian(values: number[], weights: number[]): number {
  if (values.length === 0) return 0;
  const pairs = values.map((v, i) => ({ v, w: weights[i] ?? 1 })).sort((a, b) => a.v - b.v);
  const total = pairs.reduce((s, p) => s + p.w, 0);
  let acc = 0;
  for (const p of pairs) {
    acc += p.w;
    if (acc >= total * 0.5) return p.v;
  }
  return pairs[pairs.length - 1].v;
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function makeEqConfig(bands: EqBand[], preampDb: number, presetId: string, bypass = false): ParametricEqConfig {
  return {
    bands,
    preampDb: clampPreamp(preampDb),
    bypass,
    presetId,
  };
}

export function computeTargetCurveDb(target: TargetCurveId, freqs: readonly number[]): number[] {
  return freqs.map((f) => {
    const lf = Math.log10(Math.max(20, Math.min(20000, f)));
    if (target === 'warm') {
      // Gentle warm slope: +1.5 dB below 120 Hz fading to -1.0 dB above 4 kHz
      if (f <= 120) return 1.5;
      if (f >= 4000) return -1.0;
      const t = (lf - Math.log10(120)) / (Math.log10(4000) - Math.log10(120));
      return round1(1.5 - 2.5 * t);
    }
    if (target === 'deep-bass') {
      // Controlled deep-bass shelf (+2.2 dB @ 50-110 Hz, smoothly flat by 300 Hz; headroom-checked via preamp!)
      if (f <= 110) return 2.2;
      if (f >= 300) return 0;
      const t = (lf - Math.log10(110)) / (Math.log10(300) - Math.log10(110));
      return round1(2.2 * (1 - t));
    }
    if (target === 'vocal') {
      // Gentle mid-clarity emphasis around 1-3 kHz (+1.2 dB)
      const dist = Math.abs(lf - Math.log10(1800));
      return round1(1.2 * Math.exp(-(dist * dist) / 0.14));
    }
    return 0; // natural: flat relative target
  });
}

function midBandAnchorDb(mags: readonly number[], bands: readonly number[]): number {
  const vals: number[] = [];
  for (let i = 0; i < bands.length; i++) {
    if (bands[i] >= 400 && bands[i] <= 2500 && mags[i] > -85) vals.push(mags[i]);
  }
  return vals.length ? median(vals) : median([...mags]);
}

function evaluateBandsOnFreqs(bands: readonly EqBand[], freqs: readonly number[], sampleRate: number, preampDb = 0): number[] {
  const fArr = Float32Array.from(freqs);
  const out = evaluateCompositeResponseDb([...bands], fArr, sampleRate, preampDb, false);
  return Array.from(out, (v) => round1(v));
}

function verifyHeadroomPreamp(bands: readonly EqBand[], sampleRate: number): number {
  if (bands.length === 0) return 0;
  const dense: number[] = [];
  for (let i = 0; i < 64; i++) dense.push(20 * Math.pow(1000, i / 63));
  const fArr = Float32Array.from(dense);
  const resp = evaluateCompositeResponseDb([...bands], fArr, sampleRate, 0, false);
  let maxBoost = 0;
  for (let i = 0; i < resp.length; i++) {
    if (!Number.isFinite(resp[i])) continue;
    if (resp[i] > maxBoost) maxBoost = resp[i];
  }
  return maxBoost > 0.1 ? clampPreamp(-Math.ceil((maxBoost + 0.5) * 10) / 10) : 0;
}

/**
 * A. Attenuation-only Relative Level Trim (400-2500 Hz).
 * Never increases user volume slider; trims the louder speaker down up to -9 dB.
 */
export function computeLevelTrim(reports: RoomReportV3[]): LevelTrimPlan {
  if (reports.length === 0) {
    return { trimADb: 0, trimBDb: 0, measuredDiffDb: 0, reliable: false, warning: 'Chưa có phép đo mức.' };
  }
  const agcFlagged = reports.some((r) => r.agcWarning || r.aRepeatDiffDb > 2.0 || r.bRepeatDiffDb > 2.0);
  const reliableReports = reports.filter((r) => r.levelReliable && !r.agcWarning);
  if (agcFlagged && reliableReports.length === 0) {
    return {
      trimADb: 0,
      trimBDb: 0,
      measuredDiffDb: round1(median(reports.map((r) => r.relativeLevelDb))),
      reliable: false,
      warning: 'Nghi ngờ AGC hoặc tiếng ồn đổi mức giữa các lần lặp (> 2 dB). Không tự cân mức.',
    };
  }
  const src = reliableReports.length > 0 ? reliableReports : reports;
  const diffDb = round1(median(src.map((r) => r.relativeLevelDb)));
  let trimADb = 0;
  let trimBDb = 0;
  let warning: string | null = null;

  if (Math.abs(diffDb) > 0.2) {
    if (diffDb > 0) {
      trimADb = -Math.min(9.0, diffDb);
    } else {
      trimBDb = -Math.min(9.0, Math.abs(diffDb));
    }
  }
  if (Math.abs(diffDb) > 9.0) {
    warning = `Hai loa chênh ${Math.abs(diffDb).toFixed(1)} dB (vượt trần tự động 9 dB). Hãy chỉnh nút âm lượng vật lý cho gần bằng rồi đo lại.`;
  } else if (agcFlagged) {
    warning = 'Một số điểm đo có biến động mức nhỏ; đã bỏ qua các điểm nghi AGC.';
  }
  return {
    trimADb: round1(trimADb),
    trimBDb: round1(trimBDb),
    measuredDiffDb: diffDb,
    reliable: reliableReports.length > 0,
    warning,
  };
}

/**
 * Check phase-cancellation safety if mono bass fold combines L and R.
 */
export function evaluateMonoBassFoldSafety(leftSample: number, rightSample: number): {
  safe: boolean;
  warning: string | null;
} {
  // Exact inverse-phase check for synthetic or correlated stereo checks
  if (leftSample * rightSample < 0 && Math.abs(leftSample + rightSample) < 0.2 * Math.max(Math.abs(leftSample), Math.abs(rightSample))) {
    return {
      safe: false,
      warning: 'Tín hiệu L/R ngược pha sẽ triệt tiêu bass khi gộp mono. Đã khuyên tắt mono bass fold.',
    };
  }
  return { safe: true, warning: null };
}

/**
 * B. Bass Allocation Planner (stored strictly by endpointId).
 * Never artificially boosts bass on Sony; evaluates low-shelf candidates on partner speaker.
 */
export function planBassAllocation(params: {
  mode: BassModeId;
  endpointA: string;
  endpointB: string;
  preferredBassOwnerId: string | null;
  report: RoomReportV3 | null;
  channelSplit: boolean;
  customCutoffHz?: number;
  customShelfCutDb?: number;
  monoBassFold?: boolean;
}): BassAllocationPlan {
  const { mode, endpointA, endpointB, preferredBassOwnerId, report, channelSplit } = params;
  if (mode === 'full-range' || !preferredBassOwnerId) {
    return {
      mode: 'full-range',
      bassOwnerEndpointId: null,
      partnerEndpointId: null,
      cutoffHz: 110,
      shelfCutDb: 0,
      filterType: 'lowshelf',
      monoBassFold: false,
      bypass: true,
      reason: 'Cả hai loa phát toàn dải (không cắt trầm).',
      warning: null,
    };
  }

  const owner = preferredBassOwnerId === endpointB ? endpointB : endpointA;
  const partner = owner === endpointA ? endpointB : endpointA;

  if (mode === 'custom') {
    const fc = Math.max(60, Math.min(220, Math.round(params.customCutoffHz ?? 110)));
    const cut = Math.max(-12, Math.min(0, round1(params.customShelfCutDb ?? -4.0)));
    return {
      mode: 'custom',
      bassOwnerEndpointId: owner,
      partnerEndpointId: partner,
      cutoffHz: fc,
      shelfCutDb: cut,
      filterType: 'lowshelf',
      monoBassFold: Boolean(params.monoBassFold && channelSplit),
      bypass: cut >= -0.2,
      reason: `Tùy chỉnh: giảm trầm ${cut} dB dưới ${fc} Hz trên loa phụ; loa chính giữ bass toàn dải.`,
      warning: params.monoBassFold && channelSplit
        ? 'Mono bass fold có thể mất trầm với bản thu ngược pha (L = −R). Tắt nếu nghe hụt bass.'
        : null,
    };
  }

  // "sony-bass": evaluate candidates [80, 100, 120, 140, 160] Hz starting with -4 dB low-shelf
  // Compare predicted overlap energy vs single-owner smoothness if measurement exists.
  let bestFc = 110;
  let bestCut = -4.0;
  let warning: string | null = null;
  let bypass = false;
  let reason = 'Mặc định giữ mid/treble hai loa; giảm nhẹ trầm −4 dB dưới 110 Hz trên loa phụ để loa chính đảm nhiệm bass sạch hơn.';

  if (report) {
    const bands = report.bandsHz;
    const ownerMag = owner === endpointA ? report.magA : report.magB;
    const partnerMag = owner === endpointA ? report.magB : report.magA;
    const ownerAnchor = midBandAnchorDb(ownerMag, bands);
    const partnerAnchor = midBandAnchorDb(partnerMag, bands);
    const bassIdxs = bands.map((f, i) => (f <= 160 ? i : -1)).filter((i) => i >= 0);

    // Relative bass capability: does the partner already roll off heavily or overlap with boom?
    const ownerBassAvg = median(bassIdxs.map((i) => ownerMag[i] - ownerAnchor));
    const partnerBassAvg = median(bassIdxs.map((i) => partnerMag[i] - partnerAnchor));
    const sumBassAvg = median(bassIdxs.map((i) => report.magSum[i] - midBandAnchorDb(report.magSum, bands)));

    if (ownerBassAvg < partnerBassAvg - 4.0) {
      // Measured bass owner actually has less bass than partner — fall back safely!
      bypass = true;
      bestCut = 0;
      warning = 'Phép đo cho thấy loa được chọn giữ bass hiện có ít trầm hơn loa kia. Đã tạm bỏ qua cắt trầm để tránh hụt bass.';
      reason = 'Tự động giữ hai loa toàn dải vì chưa đủ bằng chứng loa giữ bass mạnh hơn ở dải trầm.';
    } else {
      let bestScore = Infinity;
      for (const fc of BASS_CANDIDATES_HZ) {
        const shelfBand: EqBand = {
          id: 'cand',
          type: 'lowshelf',
          frequency: fc,
          gainDb: -4.0,
          q: 0.707,
          enabled: true,
          color: '#E89A3C',
        };
        const shelfDb = evaluateBandsOnFreqs([shelfBand], bands, 44100, 0);
        // Score flatness in 63-200 Hz of simple energy sum (avoid over-cutting when sum already dips)
        let score = 0;
        for (let i = 0; i < bands.length; i++) {
          if (bands[i] < 63 || bands[i] > 200) continue;
          const pLin = Math.pow(10, (partnerMag[i] - partnerAnchor + shelfDb[i]) / 10);
          const oLin = Math.pow(10, (ownerMag[i] - ownerAnchor) / 10);
          const approxSumDb = 10 * Math.log10(Math.max(1e-9, (oLin + pLin) * 0.5));
          // Slight preference near 100-120 Hz if bass sum is bloated
          const targetBass = sumBassAvg > 2.5 ? 0 : Math.min(0, sumBassAvg);
          score += Math.abs(approxSumDb - targetBass);
        }
        if (score < bestScore) {
          bestScore = score;
          bestFc = fc;
        }
      }
      if (sumBassAvg < -3.0) {
        bestCut = -2.0;
        reason = `Vùng trầm tổng hơi hụt (${sumBassAvg.toFixed(1)} dB), giảm nhẹ can thiệp xuống −2 dB @ ${bestFc} Hz.`;
      } else {
        reason = `Đề xuất giảm −4 dB low-shelf dưới ${bestFc} Hz trên loa phụ; loa chính giữ bass tự nhiên (không cộng bass).`;
      }
    }
  }

  return {
    mode: 'sony-bass',
    bassOwnerEndpointId: owner,
    partnerEndpointId: partner,
    cutoffHz: bestFc,
    shelfCutDb: bestCut,
    filterType: 'lowshelf',
    monoBassFold: false, // Disabled by default unless user explicitly opts in and phase checks pass
    bypass,
    reason,
    warning,
  };
}

function fitSpeakerAutoEq(params: {
  mags: number[];
  snrs: number[];
  bandsHz: number[];
  sampleRate: number;
  targetDb: number[];
  intensityPct: number;
  allowBoost: boolean;
  skipBelowHz: number;
  label: string;
}): { config: ParametricEqConfig; predicted: number[]; notes: string[] } {
  const { mags, snrs, bandsHz, sampleRate, targetDb, intensityPct, allowBoost, skipBelowHz, label } = params;
  const notes: string[] = [];
  const scale = Math.max(0, Math.min(1, intensityPct / 100));
  if (scale <= 0.01) {
    return {
      config: makeEqConfig([], 0, 'auto-v3-off', true),
      predicted: mags.map(round1),
      notes: [`${label}: Cường độ 0% — giữ nguyên.`],
    };
  }

  const anchor = midBandAnchorDb(mags, bandsHz);
  const residual = mags.map((m, i) => m - anchor - targetDb[i]);
  const selected: EqBand[] = [];
  const work = [...residual];

  for (let slot = 0; slot < 6; slot++) {
    let bestIdx = -1;
    let bestScore = 0;
    let bestGain = 0;

    for (let i = 0; i < bandsHz.length; i++) {
      const f = bandsHz[i];
      if (snrs[i] < 15) continue;                // Require >= 15 dB SNR above noise floor
      if (f < skipBelowHz) continue;             // Never touch deliberately reduced bass band
      if (f > 8000 && allowBoost) continue;      // Uncalibrated mic: never boost > 8 kHz
      if (selected.some((b) => Math.abs(Math.log2(b.frequency / f)) < 0.35)) continue;

      const err = work[i];
      // Deep null (> 8 dB dip): acoustic cancellation — never try to boost out of it!
      if (err < -8.0) continue;

      if (err > 1.8) {
        // Cut excess peak gently (max -6 dB)
        const cut = -Math.min(6.0, err * 0.8 * scale);
        const score = Math.abs(cut);
        if (score > bestScore && Math.abs(cut) >= 1.2) {
          bestScore = score;
          bestIdx = i;
          bestGain = cut;
        }
      } else if (allowBoost && f <= 8000 && f >= 80 && err < -2.2) {
        // Optional conservative boost capped at +2.0 dB
        const boost = Math.min(2.0, Math.abs(err) * 0.45 * scale);
        const score = boost * 0.5; // Penalize boost vs cut
        if (score > bestScore && boost >= 1.0) {
          bestScore = score;
          bestIdx = i;
          bestGain = boost;
        }
      }
    }

    if (bestIdx === -1) break;
    const freq = clampFreq(bandsHz[bestIdx]);
    const gainDb = clampGain(round1(bestGain));
    // Narrower Q only for localized peaks, kept strictly within 0.5..3.0
    const leftErr = bestIdx > 0 ? Math.abs(work[bestIdx - 1]) : 0;
    const rightErr = bestIdx < work.length - 1 ? Math.abs(work[bestIdx + 1]) : 0;
    const sharpness = Math.abs(work[bestIdx]) / Math.max(0.5, (leftErr + rightErr) * 0.5);
    const q = clampQ(Math.max(0.5, Math.min(3.0, sharpness > 1.6 ? 2.2 : sharpness > 1.2 ? 1.5 : 1.0)));

    const band: EqBand = {
      id: `auto_${slot}_${Math.round(freq)}`,
      type: 'bell',
      frequency: freq,
      gainDb,
      q,
      enabled: true,
      color: '#38BDF8',
    };
    selected.push(band);
    const resp = evaluateBandsOnFreqs([band], bandsHz, sampleRate, 0);
    for (let i = 0; i < work.length; i++) work[i] += resp[i];
  }

  // Stability sanity check: ensure all coefficients are finite and well inside Nyquist
  const safeBands = selected.filter((b) => {
    const c = computeBiquadCoefficients(b, sampleRate);
    return Number.isFinite(c.b0) && Number.isFinite(c.a1) && Number.isFinite(c.a2) && b.frequency < sampleRate * 0.45;
  });

  const preampDb = verifyHeadroomPreamp(safeBands, sampleRate);
  const delta = evaluateBandsOnFreqs(safeBands, bandsHz, sampleRate, 0);
  const predicted = mags.map((m, i) => round1(m + delta[i]));

  if (safeBands.length === 0) {
    notes.push(`${label}: Đáp tuyến trong vùng tin cậy ổn định, chưa cần cắt/nâng tự động.`);
  } else {
    notes.push(`${label}: Đã tạo ${safeBands.length} filter tự động (${allowBoost ? 'cho phép boost <= +2 dB' : 'chỉ cắt đỉnh, tắt boost'}).`);
  }

  return {
    config: makeEqConfig(safeBands, preampDb, 'auto-v3'),
    predicted,
    notes,
  };
}

/**
 * C. Per-Speaker Auto EQ Optimizer.
 */
export function computeAutoEq(params: {
  reports: RoomReportV3[];
  bassPlan: BassAllocationPlan;
  endpointA: string;
  endpointB: string;
  sampleRateA: number;
  sampleRateB: number;
  target: TargetCurveId;
  intensityPct: number;
  allowBoost: boolean;
}): AutoEqResult {
  const { reports, bassPlan, endpointA, endpointB, sampleRateA, sampleRateB, target, intensityPct, allowBoost } = params;
  const bandsHz = reports[0]?.bandsHz ?? [...ISO_THIRD_OCTAVE_BANDS];
  const weights = reports.map((_, i) => (reports.length >= 3 ? (i === 0 ? 0.5 : 0.5 / (reports.length - 1)) : 1));
  const aggA = bandsHz.map((_, i) => weightedMedian(reports.map((r) => r.magA[i]), weights));
  const aggB = bandsHz.map((_, i) => weightedMedian(reports.map((r) => r.magB[i]), weights));
  const snrA = bandsHz.map((_, i) => median(reports.map((r) => r.snrA[i])));
  const snrB = bandsHz.map((_, i) => median(reports.map((r) => r.snrB[i])));
  const targetDb = computeTargetCurveDb(target, bandsHz);

  const skipA = !bassPlan.bypass && bassPlan.partnerEndpointId === endpointA ? bassPlan.cutoffHz * 1.15 : 45;
  const skipB = !bassPlan.bypass && bassPlan.partnerEndpointId === endpointB ? bassPlan.cutoffHz * 1.15 : 45;

  const fitA = fitSpeakerAutoEq({
    mags: aggA, snrs: snrA, bandsHz, sampleRate: sampleRateA, targetDb,
    intensityPct, allowBoost, skipBelowHz: skipA, label: 'Loa A',
  });
  const fitB = fitSpeakerAutoEq({
    mags: aggB, snrs: snrB, bandsHz, sampleRate: sampleRateB, targetDb,
    intensityPct, allowBoost, skipBelowHz: skipB, label: 'Loa B',
  });

  return {
    speakerEqA: fitA.config,
    speakerEqB: fitB.config,
    predictedA: fitA.predicted,
    predictedB: fitB.predicted,
    notesA: fitA.notes,
    notesB: fitB.notes,
  };
}

/**
 * D. Shared Multi-Point Room Correction Optimizer (50-300 Hz, extendable to 500 Hz).
 * Cuts only peaks consistently present across the majority of positions. Never boosts nulls.
 */
export function computeRoomCorrection(params: {
  reports: RoomReportV3[];
  autoEqA: ParametricEqConfig;
  autoEqB: ParametricEqConfig;
  sampleRateMaster?: number;
  target: TargetCurveId;
  intensityPct: number;
}): RoomCorrectionResult {
  const { reports, autoEqA, autoEqB, sampleRateMaster = 48000, target, intensityPct } = params;
  const bandsHz = reports[0]?.bandsHz ?? [...ISO_THIRD_OCTAVE_BANDS];
  const singlePointLimited = reports.length < 2;
  const weights = reports.map((_, i) => (reports.length >= 3 ? (i === 0 ? 0.5 : 0.5 / (reports.length - 1)) : 1));
  const targetDb = computeTargetCurveDb(target, bandsHz);

  // Normalize each measurement position by its mid-band anchor so we aggregate magnitude robustly
  // (never averaging raw waveforms with differing acoustic phase!).
  const normByPos = reports.map((r) => {
    const anchor = midBandAnchorDb(r.magSum, bandsHz);
    return r.magSum.map((m, i) => m - anchor - targetDb[i]);
  });

  // Approximate average correction already applied by Auto EQ A & B
  const eqDeltaA = evaluateBandsOnFreqs(autoEqA.bands, bandsHz, sampleRateMaster, 0);
  const eqDeltaB = evaluateBandsOnFreqs(autoEqB.bands, bandsHz, sampleRateMaster, 0);
  const autoAvgDelta = eqDeltaA.map((v, i) => 0.5 * (v + eqDeltaB[i]));

  const aggResidual = bandsHz.map((_, i) => weightedMedian(normByPos.map((p) => p[i]), weights) + autoAvgDelta[i]);
  const aggSnr = bandsHz.map((_, i) => median(reports.map((r) => r.snrSum[i])));
  const maxBandHz = median(aggSnr.slice(0, 10)) >= 20 ? 500 : 300;
  const maxCutDb = singlePointLimited ? 3.0 : 5.0;
  const scale = Math.max(0, Math.min(1, intensityPct / 100));

  let pointVarianceMaxDb = 0;
  const notes: string[] = [];
  let warning: string | null = null;
  if (reports.length >= 2) {
    for (let i = 0; i < bandsHz.length; i++) {
      if (bandsHz[i] < 50 || bandsHz[i] > 300) continue;
      const vals = normByPos.map((p) => p[i]);
      const spread = Math.max(...vals) - Math.min(...vals);
      if (spread > pointVarianceMaxDb) pointVarianceMaxDb = spread;
    }
    pointVarianceMaxDb = round1(pointVarianceMaxDb);
    if (pointVarianceMaxDb > 6.0) {
      warning = `Sai khác giữa các vị trí ngồi tới ${pointVarianceMaxDb} dB ở dải trầm. Cân nhắc xê dịch loa/ghế khỏi góc phòng để cải thiện bền vững hơn EQ.`;
    }
  } else {
    notes.push('Đang dùng 1 điểm đo: giới hạn cắt nhẹ tối đa −3 dB cho vùng nghe tại chỗ ngồi.');
  }

  // Track RMS error across target low-mid range before Room Correction
  const targetIdxs = bandsHz.map((f, i) => (f >= 50 && f <= maxBandHz && aggSnr[i] >= 15 ? i : -1)).filter((i) => i >= 0);
  const rmsError = (arr: number[]) =>
    targetIdxs.length
      ? Math.sqrt(targetIdxs.reduce((s, i) => s + Math.max(0, arr[i]) * Math.max(0, arr[i]), 0) / targetIdxs.length)
      : 0;
  const beforeErrorDb = round1(rmsError(aggResidual));

  const work = [...aggResidual];
  const selected: EqBand[] = [];

  for (let slot = 0; slot < 4; slot++) {
    let bestIdx = -1;
    let bestGain = 0;
    let bestPeak = 0;
    for (let i = 0; i < bandsHz.length; i++) {
      const f = bandsHz[i];
      if (f < 50 || f > maxBandHz || aggSnr[i] < 15) continue;
      if (selected.some((b) => Math.abs(Math.log2(b.frequency / f)) < 0.32)) continue;
      if (work[i] < 1.8) continue; // Only cut peaks! Never boost dips/nulls.

      // Multi-point rule: peak must appear consistently (> +1.5 dB) at the majority of positions!
      if (reports.length >= 2) {
        const countAtPeak = normByPos.filter((p) => p[i] + autoAvgDelta[i] > 1.5).length;
        if (countAtPeak < Math.ceil(reports.length * 0.6)) continue;
      }

      if (work[i] > bestPeak) {
        bestPeak = work[i];
        bestIdx = i;
        bestGain = -Math.min(maxCutDb, work[i] * 0.85 * scale);
      }
    }
    if (bestIdx === -1 || Math.abs(bestGain) < 1.0) break;

    const band: EqBand = {
      id: `room_${slot}_${Math.round(bandsHz[bestIdx])}`,
      type: 'bell',
      frequency: clampFreq(bandsHz[bestIdx]),
      gainDb: clampGain(round1(bestGain)),
      q: clampQ(reports.length >= 2 ? 2.6 : 1.6),
      enabled: true,
      color: '#34D399',
    };
    selected.push(band);
    const resp = evaluateBandsOnFreqs([band], bandsHz, sampleRateMaster, 0);
    for (let i = 0; i < work.length; i++) work[i] += resp[i];
  }

  const afterErrorDb = round1(rmsError(work));
  const improvementDb = beforeErrorDb - afterErrorDb;
  const recommendedBypass = selected.length === 0 || improvementDb < 0.5;
  const roomDelta = evaluateBandsOnFreqs(recommendedBypass ? [] : selected, bandsHz, sampleRateMaster, 0);
  const rawSumAgg = bandsHz.map((_, i) => weightedMedian(reports.map((r) => r.magSum[i]), weights));
  const predictedSum = rawSumAgg.map((m, i) => round1(m + autoAvgDelta[i] + roomDelta[i]));

  if (recommendedBypass) {
    notes.push(
      selected.length === 0
        ? 'Không phát hiện đỉnh trầm chung đáng kể cần cắt.'
        : `Mức cải thiện nhỏ (${round1(improvementDb)} dB < 0.5 dB) — ưu tiên bypass để giữ tín hiệu đơn giản.`
    );
  } else {
    notes.push(`Đã tạo ${selected.length} filter cắt đỉnh trầm chung (${beforeErrorDb} → ${afterErrorDb} dB RMS peak).`);
  }

  return {
    roomEq: makeEqConfig(selected, 0, 'room-v3', recommendedBypass),
    predictedSum,
    beforeErrorDb,
    afterErrorDb,
    pointVarianceMaxDb,
    singlePointLimited,
    recommendedBypass,
    notes,
    warning,
  };
}

/**
 * Orchestrates the complete v3 room calibration decision pipeline from real analyzed reports.
 */
export function buildRoomCalibrationPlan(params: {
  roomName: string;
  endpointA: string;
  endpointB: string;
  nameA: string;
  nameB: string;
  sampleRateA: number;
  sampleRateB: number;
  reports: RoomReportV3[];
  bassMode: BassModeId;
  preferredBassOwnerId: string | null;
  customCutoffHz?: number;
  customShelfCutDb?: number;
  monoBassFold?: boolean;
  targetCurve: TargetCurveId;
  intensityPct: number;
  allowBoost: boolean;
  currentDelayAMs: number;
  currentDelayBMs: number;
  referenceVolumes: Record<string, number>;
  channelRoles: Record<string, 'left' | 'right' | 'stereo'>;
  manualBaselineFingerprint: string;
}): RoomProfileV3 {
  const { reports } = params;
  const primary = reports[0];
  const relDeltaMs = Math.round(median(reports.map((r) => r.delta)));
  // Non-stacking relative delay update:
  // If Speaker B arrives later (+delta ms), add delay to Speaker A; if A arrives later (-delta ms), add to B.
  const currentOffset = params.currentDelayAMs - params.currentDelayBMs;
  const targetOffset = Math.max(-300, Math.min(300, Math.abs(relDeltaMs) <= 3 ? currentOffset : currentOffset + relDeltaMs));
  const delayAMs = Math.max(0, Math.round(targetOffset));
  const delayBMs = Math.max(0, Math.round(-targetOffset));

  const levelTrim = computeLevelTrim(reports);
  const channelSplit = Object.values(params.channelRoles).some((r) => r === 'left' || r === 'right');
  const bassPlan = planBassAllocation({
    mode: params.bassMode,
    endpointA: params.endpointA,
    endpointB: params.endpointB,
    preferredBassOwnerId: params.preferredBassOwnerId,
    report: primary,
    channelSplit,
    customCutoffHz: params.customCutoffHz,
    customShelfCutDb: params.customShelfCutDb,
    monoBassFold: params.monoBassFold,
  });

  const autoEq = computeAutoEq({
    reports,
    bassPlan,
    endpointA: params.endpointA,
    endpointB: params.endpointB,
    sampleRateA: params.sampleRateA,
    sampleRateB: params.sampleRateB,
    target: params.targetCurve,
    intensityPct: params.intensityPct,
    allowBoost: params.allowBoost,
  });

  const room = computeRoomCorrection({
    reports,
    autoEqA: autoEq.speakerEqA,
    autoEqB: autoEq.speakerEqB,
    target: params.targetCurve,
    intensityPct: params.intensityPct,
  });

  const bandsHz = primary.bandsHz;
  const weights = reports.map((_, i) => (reports.length >= 3 ? (i === 0 ? 0.5 : 0.5 / (reports.length - 1)) : 1));
  const measuredA = bandsHz.map((_, i) => round1(weightedMedian(reports.map((r) => r.magA[i]), weights)));
  const measuredB = bandsHz.map((_, i) => round1(weightedMedian(reports.map((r) => r.magB[i]), weights)));
  const measuredSum = bandsHz.map((_, i) => round1(weightedMedian(reports.map((r) => r.magSum[i]), weights)));

  const confidence = Math.round(
    Math.min(100, Math.max(0, median(reports.map((r) => r.quality)) * (levelTrim.reliable ? 1.0 : 0.78)))
  );

  const notes = [
    ...autoEq.notesA,
    ...autoEq.notesB,
    ...room.notes,
    ...(levelTrim.warning ? [levelTrim.warning] : []),
    ...(bassPlan.warning ? [bassPlan.warning] : []),
    ...(room.warning ? [room.warning] : []),
  ];

  return {
    schemaVersion: 3,
    roomName: params.roomName.trim() || 'Phòng nghe chính',
    endpointA: params.endpointA,
    endpointB: params.endpointB,
    nameA: params.nameA,
    nameB: params.nameB,
    sampleRateA: params.sampleRateA,
    sampleRateB: params.sampleRateB,
    delayAMs,
    delayBMs,
    relativeDeltaMs: relDeltaMs,
    levelTrim,
    bassPlan,
    targetCurve: params.targetCurve,
    intensityPct: params.intensityPct,
    allowBoost: params.allowBoost,
    autoEqA: autoEq.speakerEqA,
    autoEqB: autoEq.speakerEqB,
    roomEq: room.roomEq,
    manualBaselineFingerprint: params.manualBaselineFingerprint,
    referenceVolumes: { ...params.referenceVolumes },
    channelRoles: { ...params.channelRoles },
    reports,
    bandsHz,
    measuredA,
    measuredB,
    measuredSum,
    predictedA: autoEq.predictedA,
    predictedB: autoEq.predictedB,
    predictedSum: room.predictedSum,
    remeasuredSum: null,
    verification: 'computed', // Honestly labeled "Đã tính" until user actually re-measures!
    confidence,
    layerBypass: {
      trim: !levelTrim.reliable,
      bass: bassPlan.bypass,
      autoEq: false,
      roomEq: room.recommendedBypass,
    },
    updatedAt: Date.now(),
    notes,
  };
}

/**
 * Evaluates a real Round-2 Verification measurement (captured through active new DSP layers)
 * against the Baseline measurement and decides whether to commit as "verified" ("Đã cân tại chỗ ngồi")
 * or automatically roll back to the safer previous configuration.
 */
export function evaluateVerificationAndSelectBest(params: {
  candidate: RoomProfileV3;
  verifiedReport: RoomReportV3;
  previousProfile: RoomProfileV3 | null;
  limiterHitsDelta?: number;
}): VerificationOutcome {
  const { candidate, verifiedReport, previousProfile, limiterHitsDelta = 0 } = params;
  const bands = candidate.bandsHz;
  const targetDb = computeTargetCurveDb(candidate.targetCurve, bands);

  const anchorBefore = midBandAnchorDb(candidate.measuredSum, bands);
  const anchorAfter = midBandAnchorDb(verifiedReport.magSum, bands);

  const trustedIdxs = bands
    .map((f, i) => (f >= 50 && f <= 4000 && (verifiedReport.snrSum[i] ?? 0) >= 15 ? i : -1))
    .filter((i) => i >= 0);

  const rmsErr = (mags: number[], anchor: number) => {
    if (!trustedIdxs.length) return 0;
    const sumSq = trustedIdxs.reduce((acc, i) => {
      const e = (mags[i] - anchor) - targetDb[i];
      return acc + e * e;
    }, 0);
    return round1(Math.sqrt(sumSq / trustedIdxs.length));
  };

  const beforeErrorDb = rmsErr(candidate.measuredSum, anchorBefore);
  const afterErrorDb = rmsErr(verifiedReport.magSum, anchorAfter);

  const bassIdxs = bands.map((f, i) => (f >= 50 && f <= 160 ? i : -1)).filter((i) => i >= 0);
  const bassBefore = bassIdxs.length ? median(bassIdxs.map((i) => candidate.measuredSum[i] - anchorBefore)) : 0;
  const bassAfter = bassIdxs.length ? median(bassIdxs.map((i) => verifiedReport.magSum[i] - anchorAfter)) : 0;
  const bassChangeDb = round1(bassAfter - bassBefore);

  // Check for true crossover dip around 80-200 Hz:
  // Cutting an existing +6 dB room peak down toward target is desirable, NOT a crossover dip.
  // A crossover dip is when the post-calibration response drops far BELOW target (-4.5 dB)
  // AND actually got worse by at least 2 dB compared to baseline.
  const xoverIdxs = bands.map((f, i) => (f >= 80 && f <= 200 ? i : -1)).filter((i) => i >= 0);
  const worstXoverDip = xoverIdxs.reduce((worst, i) => {
    const beforeRel = candidate.measuredSum[i] - anchorBefore;
    const afterRel = verifiedReport.magSum[i] - anchorAfter;
    const dropFromBefore = afterRel - beforeRel;
    const deficitBelowTarget = afterRel - targetDb[i];
    if (dropFromBefore < -2.0 && deficitBelowTarget < worst) {
      return deficitBelowTarget;
    }
    return worst;
  }, 0);

  const residualDelayMs = Math.round(verifiedReport.delta);
  const residualLevelDiffDb = round1(Math.abs(verifiedReport.relativeLevelDb));
  const clippingDetected = verifiedReport.clipSamples > 0 || limiterHitsDelta > 24;

  const delayOk = Math.abs(residualDelayMs) <= 5;
  const levelOk = !verifiedReport.levelReliable || residualLevelDiffDb <= 2.2;
  const xoverOk = worstXoverDip >= -4.5;
  const spectrumNotWorse = afterErrorDb <= beforeErrorDb + 0.6;

  if (clippingDetected) {
    return {
      accepted: false,
      verified: false,
      residualDelayMs,
      residualLevelDiffDb,
      beforeErrorDb,
      afterErrorDb,
      bassChangeDb,
      clippingDetected: true,
      reasonVi: 'Phát hiện nén limiter hoặc cắt đỉnh khi đo kiểm chứng — đã tự hoàn tác cấu hình an toàn.',
      selectedProfile: previousProfile ?? { ...candidate, verification: 'recheck', remeasuredSum: verifiedReport.magSum },
    };
  }

  if (!delayOk || !xoverOk || !spectrumNotWorse) {
    const detail = !delayOk
      ? `Độ trễ sau cân còn lệch ${residualDelayMs} ms (vượt ±5 ms)`
      : !xoverOk
        ? `Phát hiện hụt dải giao nhau (${round1(worstXoverDip)} dB so với đường mục tiêu)`
        : `Đáp tuyến đo lại chưa cải thiện (${beforeErrorDb} → ${afterErrorDb} dB)`;
    return {
      accepted: false,
      verified: false,
      residualDelayMs,
      residualLevelDiffDb,
      beforeErrorDb,
      afterErrorDb,
      bassChangeDb,
      clippingDetected: false,
      reasonVi: `${detail} — giữ lại cấu hình trước đó để đảm bảo an toàn.`,
      selectedProfile: previousProfile ?? { ...candidate, verification: 'recheck', remeasuredSum: verifiedReport.magSum },
    };
  }

  // Accepted & acoustically verified through active DSP!
  const verifiedProfile: RoomProfileV3 = {
    ...candidate,
    relativeDeltaMs: residualDelayMs,
    remeasuredSum: verifiedReport.magSum,
    verification: 'verified',
    confidence: Math.round(Math.min(100, Math.max(candidate.confidence, verifiedReport.quality))),
    updatedAt: Date.now(),
    notes: [
      ...candidate.notes,
      `Đã kiểm chứng thực tế: lệch còn ${Math.abs(residualDelayMs)} ms · chênh mức ${residualLevelDiffDb} dB · sai số phổ ${beforeErrorDb} → ${afterErrorDb} dB.${levelOk ? '' : ' (Chênh mức hơi lớn, có thể chỉnh nhẹ volume vật lý.)'}`,
    ],
  };

  return {
    accepted: true,
    verified: true,
    residualDelayMs,
    residualLevelDiffDb,
    beforeErrorDb,
    afterErrorDb,
    bassChangeDb,
    clippingDetected: false,
    reasonVi: `Đã xác minh tại chỗ ngồi: lệch ${Math.abs(residualDelayMs)} ms, chênh mức ${residualLevelDiffDb} dB.`,
    selectedProfile: verifiedProfile,
  };
}
