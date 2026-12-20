/**
 * SYNCBEAT 3D v3.1 — Placement Advisor Schema, Sanitized Metrics, Offline Fallback & EXIF Photo Stripper.
 */

import type { NativePlacementAdvice } from './nativeBridge';
import type { RoomProfileV3 } from './v3DspPlanner';

export interface TopDownPoint {
  x: number; // 0..1 left -> right wall
  y: number; // 0..1 front wall -> rear wall
}

export interface RoomLayoutInput {
  hasDimensions: boolean;
  widthM: number | null;
  lengthM: number | null;
  sony: TopDownPoint;
  bose: TopDownPoint;
  seat: TopDownPoint;
  sonyNearCorner: boolean;
  boseObstructed: boolean;
}

export const DEFAULT_ROOM_LAYOUT: RoomLayoutInput = {
  hasDimensions: false,
  widthM: null,
  lengthM: null,
  sony: { x: 0.22, y: 0.16 },
  bose: { x: 0.78, y: 0.18 },
  seat: { x: 0.5, y: 0.72 },
  sonyNearCorner: false,
  boseObstructed: false,
};

export interface SanitizedAdvisorMetrics {
  relativeDeltaMs: number;
  levelDiffDb: number;
  levelReliable: boolean;
  bassPeakDb: number;
  bassPeakHz: number;
  bassDipDb: number;
  bassDipHz: number;
  crossoverDipDb: number;
  confidence: number;
  verified: boolean;
  pointsCount: number;
  bassMode: string;
  autoEqBandsA: number;
  autoEqBandsB: number;
  roomEqBands: number;
}

const VALID_ACTIONS = new Set(['keep', 'try_move', 'try_rotate', 'ask_layout', 'remeasure']);
const VALID_SPEAKERS = new Set(['sony', 'bose', 'both', 'none']);
const VALID_DIRECTIONS = new Set([
  'away_from_corner',
  'away_from_wall',
  'closer_to_wall',
  'forward_edge',
  'toe_in',
  'toe_out',
  'widen',
  'narrow',
  'none',
]);
const VALID_CONFIDENCE = new Set(['low', 'medium', 'high']);

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function buildSanitizedAdvisorMetrics(profile: RoomProfileV3): SanitizedAdvisorMetrics {
  const bands = profile.bandsHz;
  const activeSum = profile.remeasuredSum ?? profile.measuredSum;
  const midVals = activeSum.filter((_, i) => bands[i] >= 400 && bands[i] <= 2500);
  const anchor = midVals.length ? median(midVals) : -20;

  let bassPeakDb = 0;
  let bassPeakHz = 80;
  let bassDipDb = 0;
  let bassDipHz = 100;
  let crossoverDipDb = 0;

  for (let i = 0; i < bands.length; i++) {
    const f = bands[i];
    const rel = Math.round(((activeSum[i] ?? anchor) - anchor) * 10) / 10;
    if (f >= 50 && f <= 250) {
      if (rel > bassPeakDb) {
        bassPeakDb = rel;
        bassPeakHz = f;
      }
      if (rel < bassDipDb) {
        bassDipDb = rel;
        bassDipHz = f;
      }
    }
    if (f >= 80 && f <= 200 && rel < crossoverDipDb) {
      crossoverDipDb = rel;
    }
  }

  return {
    relativeDeltaMs: profile.relativeDeltaMs,
    levelDiffDb: Math.round(profile.levelTrim.measuredDiffDb * 10) / 10,
    levelReliable: profile.levelTrim.reliable,
    bassPeakDb,
    bassPeakHz,
    bassDipDb,
    bassDipHz,
    crossoverDipDb,
    confidence: profile.confidence,
    verified: profile.verification === 'verified',
    pointsCount: profile.reports.length,
    bassMode: profile.bassPlan.bypass || profile.layerBypass.bass ? 'full-range' : profile.bassPlan.mode,
    autoEqBandsA: profile.autoEqA.bands.length,
    autoEqBandsB: profile.autoEqB.bands.length,
    roomEqBands: profile.roomEq.bands.length,
  };
}

export function validatePlacementAdvice(raw: unknown): NativePlacementAdvice | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (
    typeof o.action !== 'string' || !VALID_ACTIONS.has(o.action) ||
    typeof o.speaker !== 'string' || !VALID_SPEAKERS.has(o.speaker) ||
    typeof o.direction !== 'string' || !VALID_DIRECTIONS.has(o.direction) ||
    typeof o.confidence !== 'string' || !VALID_CONFIDENCE.has(o.confidence) ||
    typeof o.reasonVi !== 'string' || o.reasonVi.trim().length < 6 || o.reasonVi.length > 420 ||
    typeof o.instructionVi !== 'string' || o.instructionVi.trim().length < 6 || o.instructionVi.length > 420 ||
    typeof o.verifyVi !== 'string' || o.verifyVi.trim().length < 6 || o.verifyVi.length > 320 ||
    !Array.isArray(o.evidence) || o.evidence.length === 0 || o.evidence.length > 8
  ) {
    return null;
  }

  let trialCm: [number, number] | null = null;
  if (o.trialCm !== null && o.trialCm !== undefined) {
    if (
      !Array.isArray(o.trialCm) ||
      o.trialCm.length !== 2 ||
      typeof o.trialCm[0] !== 'number' ||
      typeof o.trialCm[1] !== 'number' ||
      !Number.isInteger(o.trialCm[0]) ||
      !Number.isInteger(o.trialCm[1]) ||
      o.trialCm[0] < 5 ||
      o.trialCm[1] > 100 ||
      o.trialCm[0] > o.trialCm[1]
    ) {
      return null;
    }
    trialCm = [o.trialCm[0], o.trialCm[1]];
  }

  return {
    action: o.action as NativePlacementAdvice['action'],
    speaker: o.speaker as NativePlacementAdvice['speaker'],
    direction: o.direction as NativePlacementAdvice['direction'],
    trialCm,
    evidence: o.evidence.map((e) => String(e).slice(0, 64)),
    reasonVi: o.reasonVi.trim(),
    instructionVi: o.instructionVi.trim(),
    verifyVi: o.verifyVi.trim(),
    confidence: o.confidence as NativePlacementAdvice['confidence'],
    source: (o.source === 'ckey' || o.source === 'ckey-cache' ? o.source : 'local-fallback'),
    fallbackReason: typeof o.fallbackReason === 'string' ? o.fallbackReason : null,
  };
}

export function computeLocalPlacementAdvice(
  metrics: SanitizedAdvisorMetrics,
  layout: RoomLayoutInput | null,
  fallbackReason = 'Tư vấn cục bộ (không cần kết nối AI)',
): NativePlacementAdvice {
  if (metrics.confidence < 40) {
    return {
      action: 'remeasure',
      speaker: 'none',
      direction: 'none',
      trialCm: null,
      evidence: ['low_confidence'],
      reasonVi: 'Độ tin cậy phép đo hiện còn thấp nên chưa đủ bằng chứng để khuyên dịch chuyển loa.',
      instructionVi: 'Giữ phòng yên tĩnh và bấm Cân loa bằng iPhone tại đúng vị trí ngồi.',
      verifyVi: 'Chờ hoàn tất 2 lượt đo tự động để xem gợi ý đáng tin cậy.',
      confidence: 'low',
      source: 'local-fallback',
      fallbackReason,
    };
  }

  if (metrics.bassPeakDb >= 4.0 && layout?.sonyNearCorner) {
    return {
      action: 'try_move',
      speaker: 'sony',
      direction: 'away_from_corner',
      trialCm: [20, 30],
      evidence: [`bass_peak_${metrics.bassPeakHz}hz`, 'sony_near_corner'],
      reasonVi: `Vùng ${metrics.bassPeakHz} Hz nổi lên +${metrics.bassPeakDb} dB khi Sony đặt sát góc tường.`,
      instructionVi: 'Thử dịch Sony ra khỏi góc 20–30 cm, giữ nguyên Bose và ghế ngồi.',
      verifyVi: 'Đặt iPhone lại đúng chỗ ngồi cũ rồi bấm Đo lại.',
      confidence: 'medium',
      source: 'local-fallback',
      fallbackReason,
    };
  }

  if (layout?.boseObstructed) {
    return {
      action: 'try_move',
      speaker: 'bose',
      direction: 'forward_edge',
      trialCm: [10, 20],
      evidence: ['bose_obstructed'],
      reasonVi: 'Bose đang bị che phía trước làm giảm độ rõ lời và chi tiết trung-cao.',
      instructionVi: 'Đưa Bose ra sát mép kệ 10–20 cm và hướng mặt lưới về phía người nghe.',
      verifyVi: 'Giữ nguyên Sony rồi bấm Đo lại tại chỗ ngồi.',
      confidence: 'medium',
      source: 'local-fallback',
      fallbackReason,
    };
  }

  if (metrics.bassPeakDb >= 4.0 && !layout?.hasDimensions) {
    return {
      action: 'ask_layout',
      speaker: 'sony',
      direction: 'away_from_wall',
      trialCm: [15, 25],
      evidence: [`bass_peak_${metrics.bassPeakHz}hz`, 'layout_unknown'],
      reasonVi: `Dải trầm quanh ${metrics.bassPeakHz} Hz hơi dư (+${metrics.bassPeakDb} dB) nhưng chưa rõ Sony có sát tường/góc hay không.`,
      instructionVi: 'Nếu Sony đang sát tường hoặc góc, thử kéo ra 15–25 cm hoặc đánh dấu vị trí trên sơ đồ phòng.',
      verifyVi: 'Chỉ thử dịch một loa mỗi lần rồi bấm Đo lại để so sánh.',
      confidence: 'low',
      source: 'local-fallback',
      fallbackReason,
    };
  }

  return {
    action: 'keep',
    speaker: 'none',
    direction: 'none',
    trialCm: null,
    evidence: ['balanced_response'],
    reasonVi: 'Đáp tuyến sau cân khá đều, không phát hiện cộng hưởng góc quá mạnh.',
    instructionVi: 'Bạn có thể giữ nguyên vị trí đặt Sony và Bose hiện tại.',
    verifyVi: 'Nếu thay đổi vị trí loa sau này, bấm Cân loa bằng iPhone để cập nhật.',
    confidence: 'high',
    source: 'local-fallback',
    fallbackReason,
  };
}

/**
 * Computes an optional ghost target coordinate on the 2D top-down room diagram
 * ONLY when layout coordinates are confirmed and action is `try_move`.
 */
export function computeGhostArrowTarget(
  advice: NativePlacementAdvice,
  layout: RoomLayoutInput,
): { from: TopDownPoint; to: TopDownPoint } | null {
  if (!layout.hasDimensions || advice.action !== 'try_move') return null;
  if (advice.speaker !== 'sony' && advice.speaker !== 'bose') return null;
  const from = advice.speaker === 'sony' ? layout.sony : layout.bose;
  const step = 0.1;
  let dx = 0;
  let dy = 0;
  if (advice.direction === 'away_from_corner') {
    dx = from.x < 0.5 ? step : -step;
    dy = from.y < 0.5 ? step : -step;
  } else if (advice.direction === 'away_from_wall' || advice.direction === 'forward_edge') {
    dy = from.y < 0.5 ? step : -step;
  } else if (advice.direction === 'closer_to_wall') {
    dy = from.y < 0.5 ? -step * 0.7 : step * 0.7;
  } else if (advice.direction === 'widen') {
    dx = from.x < 0.5 ? -step : step;
  } else if (advice.direction === 'narrow') {
    dx = from.x < 0.5 ? step : -step;
  } else {
    return null;
  }
  return {
    from,
    to: {
      x: Math.max(0.08, Math.min(0.92, from.x + dx)),
      y: Math.max(0.08, Math.min(0.92, from.y + dy)),
    },
  };
}

/**
 * Re-encodes a user-selected image via Canvas to strip 100% of EXIF/GPS metadata
 * and keep payload compact (<= ~250 KB) before optional vision analysis.
 */
export async function stripExifAndResizePhoto(file: File, maxDim = 800): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Chỉ hỗ trợ tệp ảnh (JPG/PNG/WEBP).');
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không đọc được tệp ảnh.'));
      el.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Không khởi tạo được bộ xử lý ảnh.');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.78);
  } finally {
    URL.revokeObjectURL(url);
  }
}
