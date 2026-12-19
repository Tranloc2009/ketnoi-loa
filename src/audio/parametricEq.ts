/**
 * Pure Biquad IIR Parametric EQ DSP math, frequency response evaluation,
 * logarithmic canvas coordinate transforms, presets, and undo/redo history.
 *
 * Implements Robert Bristow-Johnson's Audio EQ Cookbook formulas so the
 * visual curve matches both Web Audio BiquadFilterNode and C# Native Biquad DSP.
 */

export type EqFilterType =
  | 'bell'
  | 'lowshelf'
  | 'highshelf'
  | 'lowcut'
  | 'highcut'
  | 'notch'
  | 'bandpass';

export interface EqBand {
  id: string;
  type: EqFilterType;
  frequency: number; // 20..20000 Hz
  gainDb: number; // -24..+24 dB
  q: number; // 0.1..18
  enabled: boolean;
  color: string;
}

export interface ParametricEqConfig {
  bands: EqBand[];
  preampDb: number; // -18..+18 dB
  bypass: boolean;
  presetId: string;
}

export interface EqPresetDefinition {
  id: string;
  name: string;
  description: string;
  preampDb: number;
  isUserPreset?: boolean;
  bands: Array<{
    type: EqFilterType;
    frequency: number;
    gainDb: number;
    q: number;
  }>;
}

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

export const EQ_MIN_FREQ = 20;
export const EQ_MAX_FREQ = 20000;
export const EQ_MIN_GAIN = -24;
export const EQ_MAX_GAIN = 24;
export const EQ_MIN_Q = 0.1;
export const EQ_MAX_Q = 18;
export const EQ_MAX_BANDS = 24;

export const EQ_BAND_COLORS: string[] = [
  '#F5A623', // acoustic amber
  '#38BDF8', // sky cyan
  '#34D399', // emerald
  '#FB7185', // coral rose
  '#A78BFA', // violet
  '#FBBF24', // warm gold
  '#2DD4BF', // teal
  '#F97316', // sunset orange
  '#60A5FA', // cobalt blue
  '#A3E635', // lime
  '#F472B6', // magenta rose
  '#22D3EE', // bright cyan
];

export const EQ_FILTER_LABELS: Record<EqFilterType, string> = {
  bell: 'Bell / Peak',
  lowshelf: 'Low Shelf',
  highshelf: 'High Shelf',
  lowcut: 'Low Cut',
  highcut: 'High Cut',
  notch: 'Notch',
  bandpass: 'Band Pass',
};

export function mapEqTypeToWebAudio(type: EqFilterType): BiquadFilterType {
  switch (type) {
    case 'bell':
      return 'peaking';
    case 'lowshelf':
      return 'lowshelf';
    case 'highshelf':
      return 'highshelf';
    case 'lowcut':
      return 'highpass';
    case 'highcut':
      return 'lowpass';
    case 'notch':
      return 'notch';
    case 'bandpass':
      return 'bandpass';
  }
}

export function filterUsesGain(type: EqFilterType): boolean {
  return type === 'bell' || type === 'lowshelf' || type === 'highshelf';
}

export function clampFreq(freq: number): number {
  if (!Number.isFinite(freq)) return 1000;
  return Math.max(EQ_MIN_FREQ, Math.min(EQ_MAX_FREQ, Math.round(freq * 10) / 10));
}

export function clampGain(gainDb: number): number {
  if (!Number.isFinite(gainDb)) return 0;
  return Math.max(EQ_MIN_GAIN, Math.min(EQ_MAX_GAIN, Math.round(gainDb * 10) / 10));
}

export function clampQ(q: number): number {
  if (!Number.isFinite(q)) return 1.0;
  return Math.max(EQ_MIN_Q, Math.min(EQ_MAX_Q, Math.round(q * 100) / 100));
}

export function clampPreamp(preampDb: number): number {
  if (!Number.isFinite(preampDb)) return 0;
  return Math.max(-18, Math.min(18, Math.round(preampDb * 10) / 10));
}

const LOG_MIN = Math.log10(EQ_MIN_FREQ);
const LOG_MAX = Math.log10(EQ_MAX_FREQ);
const LOG_SPAN = LOG_MAX - LOG_MIN;

export function freqToNormX(freq: number): number {
  const f = Math.max(EQ_MIN_FREQ, Math.min(EQ_MAX_FREQ, freq));
  return (Math.log10(f) - LOG_MIN) / LOG_SPAN;
}

export function normXToFreq(normX: number): number {
  const clamped = Math.max(0, Math.min(1, normX));
  return clampFreq(Math.pow(10, LOG_MIN + clamped * LOG_SPAN));
}

export function gainToNormY(gainDb: number): number {
  const clamped = Math.max(EQ_MIN_GAIN, Math.min(EQ_MAX_GAIN, gainDb));
  return 0.5 - clamped / (EQ_MAX_GAIN - EQ_MIN_GAIN);
}

export function normYToGain(normY: number): number {
  const clamped = Math.max(0, Math.min(1, normY));
  return clampGain((0.5 - clamped) * (EQ_MAX_GAIN - EQ_MIN_GAIN));
}

export function formatFreqLabel(freq: number): string {
  if (freq >= 1000) {
    const khz = freq / 1000;
    return khz >= 10 ? `${khz.toFixed(1)} kHz` : `${khz.toFixed(2)} kHz`;
  }
  return `${Math.round(freq)} Hz`;
}

export function formatGainLabel(gainDb: number): string {
  const sign = gainDb > 0 ? '+' : '';
  return `${sign}${gainDb.toFixed(1)} dB`;
}

/**
 * Computes exact normalized digital biquad coefficients for a single filter band
 * using RBJ Audio EQ Cookbook equations (matching Web Audio BiquadFilterNode).
 */
export function computeBiquadCoefficients(
  band: Pick<EqBand, 'type' | 'frequency' | 'gainDb' | 'q'>,
  sampleRate: number,
): BiquadCoefficients {
  const nyquist = Math.max(1000, sampleRate * 0.495);
  const f0 = Math.max(10, Math.min(nyquist, band.frequency));
  const q = Math.max(EQ_MIN_Q, Math.min(EQ_MAX_Q, band.q));
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10, band.gainDb / 40); // sqrt(10^(dBgain/20))

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (band.type) {
    case 'bell': {
      const alpha = sinW0 / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    }
    case 'lowshelf': {
      // Standard S = 1 shelf slope (matching Web Audio lowshelf behavior)
      const alpha = (sinW0 / 2) * Math.sqrt((A + 1 / A) * (1 / 1 - 1) + 2);
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'highshelf': {
      const alpha = (sinW0 / 2) * Math.sqrt((A + 1 / A) * (1 / 1 - 1) + 2);
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'lowcut': {
      // High-pass filter (Web Audio interprets Q in dB or linear Q; Cookbook linear Q = 0.707 is Butterworth)
      const alpha = sinW0 / (2 * q);
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'highcut': {
      const alpha = sinW0 / (2 * q);
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'notch': {
      const alpha = sinW0 / (2 * q);
      b0 = 1;
      b1 = -2 * cosW0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'bandpass': {
      const alpha = sinW0 / (2 * q);
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a0: 1,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

/**
 * Evaluates exact digital frequency response magnitude (in dB) of a biquad at frequency f.
 * Uses the numerically stable half-angle formulation:
 *   phi = sin^2(omega / 2)
 */
export function evaluateBiquadMagnitudeDb(
  coeffs: BiquadCoefficients,
  freqHz: number,
  sampleRate: number,
): number {
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const sinHalf = Math.sin(omega / 2);
  const phi = sinHalf * sinHalf;

  const { b0, b1, b2, a1, a2 } = coeffs;
  const numSum = b0 + b1 + b2;
  const denSum = 1 + a1 + a2;

  const numSq =
    numSum * numSum -
    4 * (b0 * b1 + 4 * b0 * b2 + b1 * b2) * phi +
    16 * b0 * b2 * phi * phi;
  const denSq =
    denSum * denSum -
    4 * (a1 + 4 * a2 + a1 * a2) * phi +
    16 * a2 * phi * phi;

  const magSq = Math.max(1e-12, numSq) / Math.max(1e-12, denSq);
  const db = 10 * Math.log10(magSq);
  return Math.max(-60, Math.min(36, db));
}

/**
 * Evaluates exact cascaded magnitude response (in dB) across an array of frequencies
 * for all enabled bands plus optional preamp.
 */
export function evaluateCompositeResponseDb(
  bands: EqBand[],
  frequencies: Float32Array | number[],
  sampleRate: number,
  preampDb = 0,
  bypass = false,
): Float32Array {
  const out = new Float32Array(frequencies.length);
  if (bypass) {
    out.fill(0);
    return out;
  }

  const active = bands
    .filter((b) => b.enabled)
    .map((b) => computeBiquadCoefficients(b, sampleRate));

  for (let i = 0; i < frequencies.length; i++) {
    const f = frequencies[i];
    let totalDb = preampDb;
    for (let k = 0; k < active.length; k++) {
      totalDb += evaluateBiquadMagnitudeDb(active[k], f, sampleRate);
    }
    out[i] = totalDb;
  }
  return out;
}

/**
 * Evaluates a single band's frequency response across an array of frequencies (for individual fill).
 */
export function evaluateBandResponseDb(
  band: EqBand,
  frequencies: Float32Array | number[],
  sampleRate: number,
): Float32Array {
  const out = new Float32Array(frequencies.length);
  const coeffs = computeBiquadCoefficients(band, sampleRate);
  for (let i = 0; i < frequencies.length; i++) {
    out[i] = evaluateBiquadMagnitudeDb(coeffs, frequencies[i], sampleRate);
  }
  return out;
}

export function createEqBand(
  frequency: number,
  gainDb: number,
  existingCount: number,
  type: EqFilterType = 'bell',
  q = 1.2,
): EqBand {
  return {
    id: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    frequency: clampFreq(frequency),
    gainDb: filterUsesGain(type) ? clampGain(gainDb) : 0,
    q: clampQ(q),
    enabled: true,
    color: EQ_BAND_COLORS[existingCount % EQ_BAND_COLORS.length],
  };
}

/**
 * Moves a group of selected bands together while preserving their exact
 * logarithmic frequency ratios and gain differences relative to the anchor band.
 */
export function moveBandGroup(
  bands: EqBand[],
  selectedIds: Set<string>,
  anchorSnapshot: Record<string, { frequency: number; gainDb: number }>,
  freqRatio: number,
  deltaGainDb: number,
): EqBand[] {
  return bands.map((b) => {
    if (!selectedIds.has(b.id)) return b;
    const orig = anchorSnapshot[b.id];
    if (!orig) return b;
    return {
      ...b,
      frequency: clampFreq(orig.frequency * freqRatio),
      gainDb: filterUsesGain(b.type) ? clampGain(orig.gainDb + deltaGainDb) : 0,
    };
  });
}

export const BUILTIN_EQ_PRESETS: EqPresetDefinition[] = [
  {
    id: 'flat',
    name: 'Flat',
    description: 'Đáp tuyến phẳng 0 dB, giữ nguyên âm thanh gốc.',
    preampDb: 0,
    bands: [],
  },
  {
    id: 'deep-bass',
    name: 'Deep Bass',
    description: 'Tăng lực sub-bass sâu, kiểm soát mid-low gọn gàng.',
    preampDb: -2.0,
    bands: [
      { type: 'lowcut', frequency: 28, gainDb: 0, q: 0.71 },
      { type: 'lowshelf', frequency: 85, gainDb: 6.5, q: 0.8 },
      { type: 'bell', frequency: 58, gainDb: 3.5, q: 1.6 },
      { type: 'bell', frequency: 260, gainDb: -2.2, q: 1.4 },
      { type: 'highshelf', frequency: 9500, gainDb: 1.8, q: 0.75 },
    ],
  },
  {
    id: 'vocal-clarity',
    name: 'Vocal Clarity',
    description: 'Giọng hát trong trẻo, tách bạch dải trung và hơi thở.',
    preampDb: -1.0,
    bands: [
      { type: 'lowcut', frequency: 65, gainDb: 0, q: 0.71 },
      { type: 'bell', frequency: 240, gainDb: -3.0, q: 1.3 },
      { type: 'bell', frequency: 2800, gainDb: 4.2, q: 1.5 },
      { type: 'bell', frequency: 5400, gainDb: 2.0, q: 2.0 },
      { type: 'highshelf', frequency: 12000, gainDb: 2.2, q: 0.8 },
    ],
  },
  {
    id: 'edm',
    name: 'EDM',
    description: 'Sub-bass uy lực, mid sạch và treble bén cho nhạc điện tử.',
    preampDb: -2.5,
    bands: [
      { type: 'lowcut', frequency: 30, gainDb: 0, q: 0.71 },
      { type: 'lowshelf', frequency: 95, gainDb: 6.0, q: 0.85 },
      { type: 'bell', frequency: 420, gainDb: -2.8, q: 1.1 },
      { type: 'bell', frequency: 3400, gainDb: 2.6, q: 1.4 },
      { type: 'highshelf', frequency: 9000, gainDb: 4.5, q: 0.8 },
    ],
  },
  {
    id: 'vinahouse',
    name: 'Vinahouse',
    description: 'Kick đánh căng 60 Hz, bass ngực chắc, vocal & synth nổi bật.',
    preampDb: -3.0,
    bands: [
      { type: 'lowcut', frequency: 34, gainDb: 0, q: 0.75 },
      { type: 'bell', frequency: 60, gainDb: 7.5, q: 1.8 },
      { type: 'bell', frequency: 125, gainDb: 4.0, q: 1.5 },
      { type: 'bell', frequency: 440, gainDb: -3.5, q: 1.2 },
      { type: 'bell', frequency: 3100, gainDb: 3.8, q: 1.5 },
      { type: 'highshelf', frequency: 10500, gainDb: 4.8, q: 0.85 },
    ],
  },
  {
    id: 'acoustic',
    name: 'Acoustic',
    description: 'Âm mộc tự nhiên, ấm áp ở gỗ đàn và giàu chi tiết dây.',
    preampDb: -0.5,
    bands: [
      { type: 'lowshelf', frequency: 110, gainDb: 2.2, q: 0.75 },
      { type: 'bell', frequency: 380, gainDb: -1.4, q: 1.2 },
      { type: 'bell', frequency: 1800, gainDb: 1.8, q: 1.1 },
      { type: 'highshelf', frequency: 8500, gainDb: 2.8, q: 0.75 },
    ],
  },
  {
    id: 'hifi',
    name: 'Hi-Fi',
    description: 'Đường cong audiophile tinh tế, mở rộng không gian sân khấu.',
    preampDb: -1.0,
    bands: [
      { type: 'lowshelf', frequency: 75, gainDb: 2.5, q: 0.7 },
      { type: 'bell', frequency: 300, gainDb: -1.0, q: 1.0 },
      { type: 'bell', frequency: 2400, gainDb: 1.4, q: 1.2 },
      { type: 'highshelf', frequency: 11000, gainDb: 2.4, q: 0.7 },
    ],
  },
];

export function buildEqConfigFromPreset(preset: EqPresetDefinition): ParametricEqConfig {
  return {
    presetId: preset.id,
    preampDb: clampPreamp(preset.preampDb),
    bypass: false,
    bands: preset.bands.map((b, idx) => ({
      id: `eq_${preset.id}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      type: b.type,
      frequency: clampFreq(b.frequency),
      gainDb: filterUsesGain(b.type) ? clampGain(b.gainDb) : 0,
      q: clampQ(b.q),
      enabled: true,
      color: EQ_BAND_COLORS[idx % EQ_BAND_COLORS.length],
    })),
  };
}

export function createFlatEqConfig(): ParametricEqConfig {
  return {
    bands: [],
    preampDb: 0,
    bypass: false,
    presetId: 'flat',
  };
}

export function cloneEqConfig(cfg: ParametricEqConfig): ParametricEqConfig {
  return {
    preampDb: cfg.preampDb,
    bypass: cfg.bypass,
    presetId: cfg.presetId,
    bands: cfg.bands.map((b) => ({ ...b })),
  };
}
