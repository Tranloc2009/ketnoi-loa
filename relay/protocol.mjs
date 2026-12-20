// SYNCBEAT 3D v3.1 — Shared strict relay protocol schema & validation.
// Relay ONLY transfers state, measurement plans, and compact acoustic features.
// NEVER transfers audio PCM, video, voice, CKEY keys, or arbitrary PC control commands.

export const PROTOCOL_VERSION = 'syncbeat-relay-v3.1';
export const MAX_RELAY_MESSAGE_BYTES = 6144;
export const DEFAULT_SESSION_TTL_MS = 10 * 60 * 1000;
export const MAX_SESSION_TTL_MS = 20 * 60 * 1000;

export const VALID_STATES = new Set([
  'IDLE',
  'PAIRING',
  'MIC_READY',
  'COUNTDOWN',
  'MEASURING',
  'COMPUTING',
  'PREVIEW',
  'VERIFYING',
  'COMMITTED',
  'CANCELLED',
  'RETRY',
  'ROLLBACK',
  'ERROR',
]);

export const PC_ALLOWED_TYPES = new Set([
  'session_state',
  'countdown',
  'probe_start',
  'probe_done',
  'result_summary',
  'retry',
  'cancel',
  'error',
  'ping',
  'pong',
]);

export const PHONE_ALLOWED_TYPES = new Set([
  'mic_ready',
  'mic_level',
  'recording_started',
  'report_v3',
  'phone_warning',
  'cancel',
  'error',
  'ping',
  'pong',
]);

const FORBIDDEN_KEYS = new Set([
  'apikey',
  'api_key',
  'authorization',
  'bearer',
  'pcm',
  'samples',
  'audio',
  'video',
  'blob',
  'filepath',
  'file_path',
  'command',
  'exec',
]);

function hasForbiddenKey(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return false;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      if (hasForbiddenKey(obj[i], depth + 1)) return true;
    }
    return false;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase())) return true;
    if (hasForbiddenKey(v, depth + 1)) return true;
  }
  return false;
}

function isFiniteNumArray(arr, minLen, maxLen, lo, hi) {
  if (!Array.isArray(arr) || arr.length < minLen || arr.length > maxLen) return false;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return false;
  }
  return true;
}

export function validateReportV3Payload(r) {
  if (!r || typeof r !== 'object') return 'Thiếu dữ liệu báo cáo âm học.';
  if (r.mode !== 'v3-room') return 'Sai loại báo cáo (cần v3-room).';
  if (typeof r.planVersion !== 'string' || r.planVersion.length > 40) return 'Thiếu planVersion.';
  if (typeof r.delta !== 'number' || !Number.isFinite(r.delta) || r.delta < -300 || r.delta > 300) {
    return 'Độ lệch thời gian ngoài [-300, 300] ms.';
  }
  if (typeof r.quality !== 'number' || !Number.isFinite(r.quality) || r.quality < 14 || r.quality > 100) {
    return 'Chất lượng tương quan không hợp lệ.';
  }
  if (!isFiniteNumArray(r.delays, 3, 40, -305, 305)) return 'Danh sách delays không hợp lệ.';
  if (r.delays.some((d) => Math.abs(d - r.delta) > 5.5)) return 'Các mẫu delay phân tán bất thường.';
  if (typeof r.relativeLevelDb !== 'number' || !Number.isFinite(r.relativeLevelDb) || Math.abs(r.relativeLevelDb) > 30) {
    return 'Chênh mức tương đối ngoài [-30, 30] dB.';
  }
  if (typeof r.noiseFloorDbfs !== 'number' || !Number.isFinite(r.noiseFloorDbfs) || r.noiseFloorDbfs < -130 || r.noiseFloorDbfs > 0) {
    return 'Nhiễu nền không hợp lệ.';
  }
  if (!isFiniteNumArray(r.bandsHz, 10, 32, 20, 20000)) return 'Dải tần số không hợp lệ.';
  const n = r.bandsHz.length;
  if (
    !isFiniteNumArray(r.magA, n, n, -120, 24) ||
    !isFiniteNumArray(r.magB, n, n, -120, 24) ||
    !isFiniteNumArray(r.magSum, n, n, -120, 24) ||
    !isFiniteNumArray(r.snrA, n, n, 0, 100) ||
    !isFiniteNumArray(r.snrB, n, n, 0, 100) ||
    !isFiniteNumArray(r.snrSum, n, n, 0, 100)
  ) {
    return 'Dữ liệu phổ hoặc SNR không khớp kích thước / ngoài biên.';
  }
  return null;
}

/**
 * Validates any relayed envelope from PC or Phone.
 * Returns { ok: true, msg } or { ok: false, error }.
 */
export function validateRelayMessage(rawText, role, expectedSessionId, lastSeq) {
  if (typeof rawText !== 'string') return { ok: false, error: 'Chỉ chấp nhận khung văn bản JSON.' };
  const byteLen = new TextEncoder().encode(rawText).byteLength;
  if (byteLen === 0 || byteLen > MAX_RELAY_MESSAGE_BYTES) {
    return { ok: false, error: `Gói tin vượt giới hạn ${MAX_RELAY_MESSAGE_BYTES} byte.` };
  }
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'JSON không hợp lệ.' };
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, error: 'Payload phải là JSON object.' };
  }
  if (hasForbiddenKey(msg)) {
    return { ok: false, error: 'Từ chối trường nhạy cảm hoặc dữ liệu media bị cấm trên relay.' };
  }

  const allowed = role === 'pc' ? PC_ALLOWED_TYPES : PHONE_ALLOWED_TYPES;
  if (typeof msg.type !== 'string' || !allowed.has(msg.type)) {
    return { ok: false, error: `Loại thông điệp "${String(msg.type)}" không được phép cho vai trò ${role}.` };
  }

  if (msg.sessionId !== expectedSessionId) {
    return { ok: false, error: 'Sai sessionId.' };
  }

  // Heartbeat messages do not advance replay sequence
  if (msg.type === 'ping' || msg.type === 'pong') {
    return { ok: true, msg, isHeartbeat: true };
  }

  if (typeof msg.sequence !== 'number' || !Number.isInteger(msg.sequence) || msg.sequence <= lastSeq) {
    return { ok: false, error: `Số thứ tự sequence không tăng dần (replay/cũ: ${msg.sequence} <= ${lastSeq}).` };
  }
  if (typeof msg.roundId !== 'number' || !Number.isInteger(msg.roundId) || msg.roundId < 0 || msg.roundId > 1000) {
    return { ok: false, error: 'roundId không hợp lệ.' };
  }
  if (typeof msg.revision !== 'number' || !Number.isInteger(msg.revision) || msg.revision < 0 || msg.revision > 1000000) {
    return { ok: false, error: 'revision không hợp lệ.' };
  }
  if (typeof msg.planVersion !== 'string' || msg.planVersion.length === 0 || msg.planVersion.length > 40) {
    return { ok: false, error: 'Thiếu planVersion.' };
  }

  if (msg.type === 'session_state' && msg.state && !VALID_STATES.has(msg.state)) {
    return { ok: false, error: `Trạng thái không hợp lệ: ${msg.state}` };
  }

  if (msg.type === 'mic_level') {
    if (
      typeof msg.rms !== 'number' || !Number.isFinite(msg.rms) || msg.rms < 0 || msg.rms > 2 ||
      typeof msg.peak !== 'number' || !Number.isFinite(msg.peak) || msg.peak < 0 || msg.peak > 2
    ) {
      return { ok: false, error: 'Thông số mic_level không hợp lệ.' };
    }
  }

  if (msg.type === 'report_v3') {
    const err = validateReportV3Payload(msg.report);
    if (err) return { ok: false, error: err };
  }

  return { ok: true, msg, isHeartbeat: false };
}
