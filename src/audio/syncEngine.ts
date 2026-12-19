import type {
  CalibrationMeasurement,
  SpeakerConfig,
  StagePosition,
} from '../types/syncbeat';

export const MIN_DELAY_MS = 0;
export const MAX_DELAY_MS = 1000;
export const MAX_DRIFT_PPM = 400; // safe audible pitch-preserving limit

export function clampDelayMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(MIN_DELAY_MS, Math.min(MAX_DELAY_MS, value)));
}

/**
 * Core Smart Sync formula:
 * TargetLatency = Max(MeasuredLatency)
 * Compensation[i] = TargetLatency - MeasuredLatency[i]
 *
 * Returns null compensation for any speaker without a real measured latency.
 */
export function computeLatencyCompensation(
  entries: Array<{ id: string; measuredLatencyMs: number | null; manualDelayMs: number }>,
): {
  targetLatencyMs: number | null;
  compensations: Record<string, { autoMs: number; totalMs: number }>;
} {
  const measured = entries
    .map((e) => e.measuredLatencyMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);

  const targetLatencyMs = measured.length > 0 ? Math.max(...measured) : null;
  const compensations: Record<string, { autoMs: number; totalMs: number }> = {};

  for (const entry of entries) {
    const autoMs =
      targetLatencyMs !== null && entry.measuredLatencyMs !== null
        ? Math.max(0, Math.round(targetLatencyMs - entry.measuredLatencyMs))
        : 0;
    compensations[entry.id] = {
      autoMs,
      totalMs: clampDelayMs(autoMs + entry.manualDelayMs),
    };
  }

  return { targetLatencyMs, compensations };
}

/**
 * Estimates hardware clock drift (in parts per million) using ordinary least squares
 * over timestamped buffer error samples: (elapsedSec, errorMs).
 */
export function estimateClockDriftPpm(
  samples: Array<{ elapsedSec: number; errorMs: number }>,
): number {
  if (samples.length < 3) return 0;
  const n = samples.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (const s of samples) {
    sumX += s.elapsedSec;
    sumY += s.errorMs;
    sumXY += s.elapsedSec * s.errorMs;
    sumXX += s.elapsedSec * s.elapsedSec;
  }
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-6) return 0;
  const slopeMsPerSec = (n * sumXY - sumX * sumY) / denom;
  // 1 ms per second = 1000 ppm
  const ppm = slopeMsPerSec * 1000;
  return Math.max(-MAX_DRIFT_PPM, Math.min(MAX_DRIFT_PPM, Math.round(ppm * 10) / 10));
}

/**
 * Adaptive resampling ratio derived from clock drift estimate, gently clamped
 * so pitch shifts remain imperceptible (< 0.04%).
 */
export function computeAdaptiveResampleRatio(driftPpm: number): number {
  const clampedPpm = Math.max(-MAX_DRIFT_PPM, Math.min(MAX_DRIFT_PPM, driftPpm));
  return 1 - clampedPpm / 1_000_000;
}

/**
 * Computes symmetric, grounded stage coordinates for any speaker count (0..8+).
 * 0: empty stage
 * 1: center stage
 * 2: symmetric stereo pair
 * 3: hero center + angled left/right flanking pair
 * 4: balanced 4-speaker acoustic arc
 * 5+: adaptive semi-circle arc
 */
export function computeSpeakerStagePositions(count: number): StagePosition[] {
  if (count <= 0) return [];
  if (count === 1) {
    return [{ x: 0, z: 0.25, rotationY: 0 }];
  }
  if (count === 2) {
    return [
      { x: -1.75, z: 0.35, rotationY: 0.22 },
      { x: 1.75, z: 0.35, rotationY: -0.22 },
    ];
  }
  if (count === 3) {
    return [
      { x: -2.45, z: 0.55, rotationY: 0.28 },
      { x: 0, z: -0.25, rotationY: 0 },
      { x: 2.45, z: 0.55, rotationY: -0.28 },
    ];
  }
  if (count === 4) {
    return [
      { x: -3.0, z: 0.72, rotationY: 0.32 },
      { x: -1.05, z: -0.2, rotationY: 0.12 },
      { x: 1.05, z: -0.2, rotationY: -0.12 },
      { x: 3.0, z: 0.72, rotationY: -0.32 },
    ];
  }

  // 5+ speakers arranged along a graceful concave arc
  const positions: StagePosition[] = [];
  const radiusX = Math.min(4.6, 2.2 + count * 0.42);
  const radiusZ = 1.15;
  const maxAngle = Math.min(Math.PI * 0.42, 0.78 + count * 0.06);
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : (i / (count - 1)) * 2 - 1;
    const angle = t * maxAngle;
    positions.push({
      x: Number((Math.sin(angle) * radiusX).toFixed(3)),
      z: Number((Math.cos(angle) * radiusZ - 0.55).toFixed(3)),
      rotationY: Number((-angle * 0.55).toFixed(3)),
    });
  }
  return positions;
}

/**
 * Generates a Hann-windowed logarithmic chirp reference signal for acoustic
 * time-of-flight calibration.
 */
export function generateLogChirp(
  sampleRate: number,
  durationSec = 0.18,
  f0 = 350,
  f1 = 4200,
): Float32Array {
  const length = Math.max(64, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(length);
  const k = Math.log(f1 / f0);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const phase = (2 * Math.PI * f0 * durationSec * (Math.exp((k * t) / durationSec) - 1)) / k;
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (length - 1)));
    out[i] = Math.sin(phase) * win * 0.45; // safe listening level
  }
  return out;
}

/**
 * Normalized cross-correlation peak detector (matched filter) to find
 * relative acoustic arrival time in ms and SNR in dB.
 */
export function computeCorrelationPeak(
  recording: Float32Array,
  reference: Float32Array,
  sampleRate: number,
  minDelayMs = 0,
  maxDelayMs = 950,
): { arrivalMs: number; snrDb: number; confidence: number } {
  const refLen = reference.length;
  if (recording.length <= refLen || refLen === 0 || sampleRate <= 0) {
    return { arrivalMs: 0, snrDb: 0, confidence: 0 };
  }

  let refEnergy = 0;
  for (let j = 0; j < refLen; j++) {
    refEnergy += reference[j] * reference[j];
  }
  if (refEnergy <= 1e-12) {
    return { arrivalMs: 0, snrDb: 0, confidence: 0 };
  }

  const startLag = Math.max(0, Math.floor((minDelayMs / 1000) * sampleRate));
  const endLag = Math.min(
    recording.length - refLen,
    Math.floor((maxDelayMs / 1000) * sampleRate),
  );
  if (endLag <= startLag) {
    return { arrivalMs: 0, snrDb: 0, confidence: 0 };
  }

  // Coarse stride 4 for real-time speed, then refine around peak
  const stride = recording.length > 48000 ? 4 : 2;
  let bestLag = startLag;
  let bestCorr = -1;
  let sumSqCorr = 0;
  let count = 0;

  for (let lag = startLag; lag <= endLag; lag += stride) {
    let dot = 0;
    let segEnergy = 0;
    for (let j = 0; j < refLen; j += 2) {
      const s = recording[lag + j];
      dot += s * reference[j];
      segEnergy += s * s;
    }
    const norm = Math.sqrt(segEnergy * (refEnergy * 0.5)) + 1e-9;
    const score = Math.abs(dot) / norm;
    sumSqCorr += score * score;
    count++;
    if (score > bestCorr) {
      bestCorr = score;
      bestLag = lag;
    }
  }

  // Fine pass around best lag
  const refineStart = Math.max(startLag, bestLag - stride * 2);
  const refineEnd = Math.min(endLag, bestLag + stride * 2);
  for (let lag = refineStart; lag <= refineEnd; lag++) {
    let dot = 0;
    let segEnergy = 0;
    for (let j = 0; j < refLen; j++) {
      const s = recording[lag + j];
      dot += s * reference[j];
      segEnergy += s * s;
    }
    const norm = Math.sqrt(segEnergy * refEnergy) + 1e-9;
    const score = Math.abs(dot) / norm;
    if (score > bestCorr) {
      bestCorr = score;
      bestLag = lag;
    }
  }

  const rmsNoiseFloor = Math.sqrt(sumSqCorr / Math.max(1, count)) + 1e-6;
  const snrRatio = bestCorr / rmsNoiseFloor;
  const snrDb = Math.max(0, Math.round(20 * Math.log10(Math.max(1, snrRatio)) * 10) / 10);
  const confidence = Math.max(0, Math.min(1, Number(((snrDb - 3) / 15).toFixed(2))));

  return {
    arrivalMs: Math.round((bestLag / sampleRate) * 1000 * 10) / 10,
    snrDb,
    confidence,
  };
}

/**
 * Outlier rejection for repeated acoustic chirp measurements using MAD.
 */
export function rejectMeasurementOutliers(
  measurements: CalibrationMeasurement[],
  minSnrDb = 6,
): CalibrationMeasurement[] {
  const validCandidates = measurements
    .filter((m) => m.snrDb >= minSnrDb && m.confidence >= 0.25)
    .map((m) => m.arrivalMs)
    .sort((a, b) => a - b);

  if (validCandidates.length === 0) {
    return measurements.map((m) => ({
      ...m,
      rejected: true,
      reason: 'Môi trường ồn hoặc tín hiệu quá nhỏ — hãy dùng Manual Sync.',
    }));
  }

  const median = validCandidates[Math.floor(validCandidates.length / 2)];
  const absDevs = validCandidates
    .map((v) => Math.abs(v - median))
    .sort((a, b) => a - b);
  const mad = Math.max(45, absDevs[Math.floor(absDevs.length / 2)] * 3.5);

  return measurements.map((m) => {
    if (m.snrDb < minSnrDb) {
      return {
        ...m,
        rejected: true,
        reason: `SNR thấp (${m.snrDb.toFixed(1)} dB)`,
      };
    }
    if (validCandidates.length >= 3 && Math.abs(m.arrivalMs - median) > Math.max(450, mad)) {
      return {
        ...m,
        rejected: true,
        reason: 'Lệch bất thường so với nhóm loa',
      };
    }
    return { ...m, rejected: false };
  });
}

export function applyStageLayoutToSpeakers(speakers: SpeakerConfig[]): SpeakerConfig[] {
  const layout = computeSpeakerStagePositions(speakers.length);
  return speakers.map((sp, idx) => ({
    ...sp,
    stagePosition: sp.customPosition ?? layout[idx] ?? { x: 0, z: 0, rotationY: 0 },
  }));
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
