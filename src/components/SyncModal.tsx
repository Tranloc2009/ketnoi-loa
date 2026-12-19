import { useRef, useState } from 'react';
import { Mic, RotateCcw, Sliders, X } from 'lucide-react';
import type {
  CalibrationMeasurement,
  SpeakerConfig,
  SyncQualityStatus,
} from '../types/syncbeat';
import { computeLatencyCompensation } from '../audio/syncEngine';

interface SyncModalProps {
  open: boolean;
  onClose: () => void;
  speakers: SpeakerConfig[];
  syncQuality: SyncQualityStatus;
  lastCalibratedAt: number | null;
  onAdjustDelay: (speakerId: string, deltaMs: number) => void;
  onSetManualDelay: (speakerId: string, delayMs: number) => void;
  onResetAllDelays: () => void;
  onRunAutoCalibration: (
    onProgress: (step: string, speakerName?: string) => void,
    signal: AbortSignal,
  ) => Promise<{
    ok: boolean;
    measurements: CalibrationMeasurement[];
    error: string | null;
  }>;
  onApplyMeasurements: (measurements: CalibrationMeasurement[]) => void;
}

const SYNC_QUALITY_VI: Record<SyncQualityStatus, string> = {
  uncalibrated: 'Chưa hiệu chỉnh',
  calibrating: 'Đang hiệu chỉnh',
  calibrated: 'Đã hiệu chỉnh bằng micro',
  recheck: 'Cần kiểm tra lại',
  unverified: 'Chỉnh thủ công (chưa đo micro)',
};

export function SyncModal({
  open,
  onClose,
  speakers,
  syncQuality,
  lastCalibratedAt,
  onAdjustDelay,
  onSetManualDelay,
  onResetAllDelays,
  onRunAutoCalibration,
  onApplyMeasurements,
}: SyncModalProps) {
  const [calibrating, setCalibrating] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [results, setResults] = useState<CalibrationMeasurement[] | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!open) return null;

  const { targetLatencyMs } = computeLatencyCompensation(
    speakers.map((s) => ({
      id: s.id,
      measuredLatencyMs: s.measuredLatencyMs,
      manualDelayMs: s.manualDelayMs,
    })),
  );

  const handleStartCalibration = async () => {
    setErrorText(null);
    setResults(null);
    setCalibrating(true);
    setProgressText('Đang chuẩn bị đo tín hiệu...');

    const controller = new AbortController();
    abortRef.current = controller;

    const outcome = await onRunAutoCalibration((step, speakerName) => {
      setProgressText(speakerName ? `${step} (${speakerName})` : step);
    }, controller.signal);

    abortRef.current = null;
    setCalibrating(false);
    setProgressText(null);

    if (outcome.measurements.length > 0) {
      setResults(outcome.measurements);
    }
    if (!outcome.ok) {
      setErrorText(outcome.error ?? 'Không thể xác nhận đồng bộ. Hãy chuyển sang chỉnh thủ công.');
    } else {
      onApplyMeasurements(outcome.measurements);
    }
  };

  const handleCancelCalibration = () => {
    abortRef.current?.abort();
    setCalibrating(false);
    setProgressText(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-modal-title"
    >
      <div className="w-full max-w-xl rounded-2xl bg-[#13161C] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/8">
          <div>
            <h2
              id="sync-modal-title"
              className="text-lg font-semibold text-[#F4F4F6]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Đồng bộ âm thanh thông minh
            </h2>
            <p className="text-xs text-[#A1A6B0] mt-0.5">
              {SYNC_QUALITY_VI[syncQuality]}
              {lastCalibratedAt
                ? ` · Cập nhật ${new Date(lastCalibratedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
                : ''}
              {targetLatencyMs !== null ? ` · Mốc trễ chung ${targetLatencyMs} ms` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (calibrating) handleCancelCalibration();
              onClose();
            }}
            aria-label="Đóng cửa sổ đồng bộ"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/8 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-5 max-h-[72vh] overflow-y-auto studio-scroll">
          {/* Auto Calibration via Microphone */}
          <div className="rounded-xl bg-[#0D1015] border border-white/8 p-4 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-medium text-[#F4F4F6] flex items-center gap-2">
                  <Mic className="w-4 h-4 text-[#E89A3C]" />
                  Tự động hiệu chỉnh bằng micro
                </h3>
                <p className="text-xs text-[#A1A6B0] mt-1 leading-relaxed">
                  Đặt micro tại vị trí nghe, giữ yên tĩnh. Ứng dụng phát xung kiểm tra ngắn (chirp) qua từng loa, không lưu bản ghi âm micro.
                </p>
              </div>
              {calibrating ? (
                <button
                  type="button"
                  onClick={handleCancelCalibration}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-red-500/18 text-red-300 hover:bg-red-500/28 transition-colors whitespace-nowrap shrink-0"
                >
                  Hủy đo
                </button>
              ) : (
                <button
                  type="button"
                  disabled={speakers.length === 0}
                  onClick={handleStartCalibration}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[#E89A3C] text-[#0B0D10] hover:bg-[#F0A94F] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                >
                  Bắt đầu đo
                </button>
              )}
            </div>

            {progressText && (
              <p className="text-xs text-[#E89A3C] font-medium">{progressText}</p>
            )}

            {errorText && (
              <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-2">
                {errorText}
              </p>
            )}

            {results && results.length > 0 && (
              <div className="border-t border-white/8 pt-3 space-y-1.5">
                <p className="text-xs font-medium text-[#D2D6DC]">Kết quả phép đo tương quan:</p>
                {results.map((r) => (
                  <div
                    key={r.speakerId}
                    className="flex items-center justify-between text-xs py-1"
                  >
                    <span className="text-[#E4E6EB] truncate pr-2">{r.speakerName}</span>
                    <span className="font-mono tabular-nums text-[#A1A6B0]">
                      {r.rejected
                        ? `Loại (${r.reason ?? 'nhiễu'})`
                        : `${r.arrivalMs} ms · SNR ${r.snrDb} dB`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Manual Sync Per Speaker */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-[#F4F4F6] flex items-center gap-2">
                <Sliders className="w-4 h-4 text-[#E89A3C]" />
                Chỉnh độ trễ thủ công (0–1000 ms)
              </h3>
              {speakers.length > 0 && (
                <button
                  type="button"
                  onClick={onResetAllDelays}
                  className="inline-flex items-center gap-1.5 text-xs text-[#A1A6B0] hover:text-white transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Đặt lại tất cả
                </button>
              )}
            </div>

            {speakers.length === 0 ? (
              <p className="text-xs text-[#8C929E] py-4 text-center">
                Chưa có loa nào trên sân khấu. Hãy bấm &ldquo;+ Thêm loa&rdquo; trước.
              </p>
            ) : (
              <ul className="divide-y divide-white/8 border-t border-b border-white/8">
                {speakers.map((sp) => {
                  const total = Math.round(sp.compensationDelayMs + sp.manualDelayMs);
                  return (
                    <li key={sp.id} className="py-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-medium text-[#F4F4F6] truncate block">
                            {sp.customName || sp.name}
                          </span>
                          <span className="text-[#8C929E]">
                            {sp.measuredLatencyMs !== null
                              ? `Đo thực: ${sp.measuredLatencyMs} ms · Bù tự động: ${sp.compensationDelayMs} ms`
                              : 'Chưa đo độ trễ thực tế'}
                          </span>
                        </div>
                        <span className="font-mono tabular-nums text-sm font-medium text-[#E89A3C] shrink-0">
                          {total} ms
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onAdjustDelay(sp.id, -10)}
                          className="px-2 py-1 rounded-md text-xs font-mono bg-white/6 hover:bg-white/12 text-[#D2D6DC]"
                        >
                          -10
                        </button>
                        <button
                          type="button"
                          onClick={() => onAdjustDelay(sp.id, -1)}
                          className="px-2 py-1 rounded-md text-xs font-mono bg-white/6 hover:bg-white/12 text-[#D2D6DC]"
                        >
                          -1
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={1000}
                          value={sp.manualDelayMs}
                          onChange={(e) => onSetManualDelay(sp.id, Number(e.target.value))}
                          aria-label={`Độ trễ thủ công cho ${sp.customName || sp.name}`}
                          className="studio-slider flex-1"
                        />
                        <button
                          type="button"
                          onClick={() => onAdjustDelay(sp.id, 1)}
                          className="px-2 py-1 rounded-md text-xs font-mono bg-white/6 hover:bg-white/12 text-[#D2D6DC]"
                        >
                          +1
                        </button>
                        <button
                          type="button"
                          onClick={() => onAdjustDelay(sp.id, 10)}
                          className="px-2 py-1 rounded-md text-xs font-mono bg-white/6 hover:bg-white/12 text-[#D2D6DC]"
                        >
                          +10
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
