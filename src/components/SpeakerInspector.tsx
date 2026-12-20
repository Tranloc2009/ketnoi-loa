import { useMemo } from 'react';
import { AudioWaveform, BellRing, Minus, Plus, RotateCcw, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import type { ChannelRole, SpeakerConfig, SpeakerShapeId } from '../types/syncbeat';
import { SPEAKER_ASSETS } from '../audio/speakerRegistry';
import {
  evaluateCompositeResponseDb,
  freqToNormX,
  gainToNormY,
  type ParametricEqConfig,
} from '../audio/parametricEq';

interface SpeakerInspectorProps {
  speaker: SpeakerConfig;
  speakerEq: ParametricEqConfig;
  sampleRate: number;
  isLightTheme: boolean;
  onClose: () => void;
  onUpdate: (speakerId: string, patch: Partial<SpeakerConfig>) => void;
  onAdjustDelay: (speakerId: string, deltaMs: number) => void;
  onResetDelay: (speakerId: string) => void;
  onOpenEq: (speakerId: string) => void;
  onTestSound: (speakerId: string) => void;
  onRemove: (speakerId: string) => void;
}

const STATUS_LABEL_VI: Record<SpeakerConfig['status'], string> = {
  PAIRED: 'Đã ghép đôi',
  AVAILABLE: 'Sẵn sàng',
  INITIALIZING: 'Đang khởi tạo',
  READY: 'Sẵn sàng',
  STREAMING: 'Đang phát',
  MUTED: 'Đã tắt tiếng',
  DISCONNECTED: 'Mất kết nối',
  ERROR: 'Lỗi kết nối',
};

const ROUTING_LABEL_VI: Record<NonNullable<SpeakerConfig['routingMode']>, string> = {
  'native-wasapi': 'WASAPI độc lập',
  'own-sink': 'Sink riêng (setSinkId)',
  'routed-to-default': 'Loa mặc định (Web Fallback)',
  demo: 'Mô phỏng Demo',
  error: 'Lỗi định tuyến',
};

export function SpeakerInspector({
  speaker,
  speakerEq,
  sampleRate,
  isLightTheme,
  onClose,
  onUpdate,
  onAdjustDelay,
  onResetDelay,
  onOpenEq,
  onTestSound,
  onRemove,
}: SpeakerInspectorProps) {
  const totalDelay = Math.round(speaker.compensationDelayMs + speaker.manualDelayMs);
  const activeBands = speakerEq.bands.filter((b) => b.enabled);

  // Exact composite EQ curve SVG path for mini preview inside the 3D speaker inspector
  const miniEqSvg = useMemo(() => {
    const w = 228;
    const h = 56;
    const points = 64;
    const freqs = new Float32Array(points + 1);
    for (let i = 0; i <= points; i++) {
      freqs[i] = 20 * Math.pow(1000, i / points);
    }
    const dbs = evaluateCompositeResponseDb(
      speakerEq.bands,
      freqs,
      sampleRate,
      0,
      speakerEq.bypass,
    );
    const coords: string[] = [];
    for (let i = 0; i <= points; i++) {
      const x = ((i / points) * w).toFixed(1);
      const y = (gainToNormY(dbs[i]) * h).toFixed(1);
      coords.push(`${i === 0 ? 'M' : 'L'}${x} ${y}`);
    }
    const dots = speakerEq.bands
      .filter((b) => b.enabled)
      .map((b) => ({
        id: b.id,
        cx: freqToNormX(b.frequency) * w,
        cy:
          gainToNormY(
            b.type === 'lowcut' || b.type === 'highcut' || b.type === 'bandpass' ? 0 : b.gainDb,
          ) * h,
        color: b.color,
      }));
    return { path: coords.join(' '), dots, w, h };
  }, [speakerEq, sampleRate]);
  const surfaceClass = isLightTheme
    ? 'bg-[#F8F9FB]/95 text-[#14171D] border-black/10'
    : 'bg-[#13161C]/95 text-[#F4F4F6] border-white/10';
  const mutedText = isLightTheme ? 'text-[#5B616E]' : 'text-[#A1A6B0]';
  const subtleBtn = isLightTheme
    ? 'bg-black/6 hover:bg-black/12 text-[#14171D]'
    : 'bg-white/7 hover:bg-white/14 text-[#E4E6EB]';
  const dividerClass = isLightTheme ? 'border-black/8' : 'border-white/8';

  return (
    <aside
      aria-label={`Điều khiển loa ${speaker.customName || speaker.name}`}
      className={`w-full sm:w-[276px] max-h-[46vh] sm:max-h-[calc(100vh-220px)] overflow-y-auto studio-scroll rounded-2xl border shadow-2xl ${surfaceClass}`}
    >
      <div className={`flex items-start justify-between gap-3 px-4 py-3.5 border-b ${dividerClass}`}>
        <div className="min-w-0">
          <h3
            className="text-sm font-semibold truncate"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {speaker.customName || speaker.name}
          </h3>
          <p className={`text-xs mt-0.5 ${mutedText}`}>
            {STATUS_LABEL_VI[speaker.status]}
            {speaker.routingMode ? ` · ${ROUTING_LABEL_VI[speaker.routingMode]}` : ''}
            {speaker.channelRole !== 'stereo' ? ` · ${speaker.channelRole === 'left' ? 'Trái' : 'Phải'}` : ''}
          </p>
          {speaker.lastError && (
            <p className="text-[11px] text-red-400 mt-1 leading-snug">{speaker.lastError}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng bảng điều khiển loa"
          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${subtleBtn}`}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-4 py-3.5 space-y-4">
        {/* Individual Volume */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className={mutedText}>Âm lượng riêng</span>
            <span className="font-mono tabular-nums font-medium">
              {speaker.muted ? 'Tắt' : `${Math.round(speaker.volume * 100)}%`}
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onUpdate(speaker.id, { muted: !speaker.muted })}
              aria-label={speaker.muted ? 'Bật tiếng loa' : 'Tắt tiếng loa'}
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                speaker.muted ? 'bg-[#E89A3C] text-[#0B0D10]' : subtleBtn
              }`}
            >
              {speaker.muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(speaker.volume * 100)}
              onChange={(e) =>
                onUpdate(speaker.id, {
                  volume: Number(e.target.value) / 100,
                  muted: false,
                })
              }
              aria-label="Thanh âm lượng riêng của loa"
              className={`studio-slider flex-1 min-w-0 ${isLightTheme ? 'studio-slider-light' : ''}`}
            />
          </div>
        </div>

        {/* Manual Delay Compensation */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className={mutedText}>Độ trễ bù trừ</span>
            <span className="font-mono tabular-nums font-medium">{totalDelay} ms</span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            <button
              type="button"
              onClick={() => onAdjustDelay(speaker.id, -10)}
              className={`py-1.5 rounded-md text-xs font-mono tabular-nums transition-colors ${subtleBtn}`}
              aria-label="Giảm 10 ms"
            >
              -10
            </button>
            <button
              type="button"
              onClick={() => onAdjustDelay(speaker.id, -1)}
              className={`py-1.5 rounded-md text-xs font-mono tabular-nums flex items-center justify-center transition-colors ${subtleBtn}`}
              aria-label="Giảm 1 ms"
            >
              <Minus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onResetDelay(speaker.id)}
              className={`py-1.5 rounded-md text-xs flex items-center justify-center transition-colors ${subtleBtn}`}
              aria-label="Đặt lại độ trễ về 0"
              title="Đặt lại độ trễ"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onAdjustDelay(speaker.id, 1)}
              className={`py-1.5 rounded-md text-xs font-mono tabular-nums flex items-center justify-center transition-colors ${subtleBtn}`}
              aria-label="Tăng 1 ms"
            >
              <Plus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onAdjustDelay(speaker.id, 10)}
              className={`py-1.5 rounded-md text-xs font-mono tabular-nums transition-colors ${subtleBtn}`}
              aria-label="Tăng 10 ms"
            >
              +10
            </button>
          </div>
        </div>

        {/* Channel Role */}
        <div className="space-y-1.5">
          <span className={`text-xs ${mutedText}`}>Vai trò kênh</span>
          <div className={`grid grid-cols-3 gap-1 p-1 rounded-lg ${isLightTheme ? 'bg-black/6' : 'bg-white/6'}`}>
            {(
              [
                { id: 'left', label: 'Trái' },
                { id: 'stereo', label: 'Stereo' },
                { id: 'right', label: 'Phải' },
              ] as Array<{ id: ChannelRole; label: string }>
            ).map((role) => (
              <button
                key={role.id}
                type="button"
                onClick={() => onUpdate(speaker.id, { channelRole: role.id })}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  speaker.channelRole === role.id
                    ? 'bg-[#E89A3C] text-[#0B0D10]'
                    : mutedText
                }`}
              >
                {role.label}
              </button>
            ))}
          </div>
        </div>

        {/* 3D Model Override */}
        <div className="space-y-1.5">
          <label htmlFor={`shape-${speaker.id}`} className={`text-xs ${mutedText}`}>
            Kiểu dáng mô hình 3D
          </label>
          <select
            id={`shape-${speaker.id}`}
            value={speaker.assetId}
            onChange={(e) =>
              onUpdate(speaker.id, {
                assetId: e.target.value as SpeakerShapeId,
                assetManualOverride: true,
              })
            }
            className={`w-full rounded-lg px-2.5 py-2 text-xs border ${
              isLightTheme
                ? 'bg-white border-black/12 text-[#14171D]'
                : 'bg-[#0D1015] border-white/10 text-[#F4F4F6]'
            }`}
          >
            {SPEAKER_ASSETS.map((a) => (
              <option key={a.assetId} value={a.assetId}>
                {a.label}
              </option>
            ))}
          </select>
        </div>

        {/* Per-Speaker Parametric EQ Preview */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className={mutedText}>EQ riêng của loa</span>
            <span className="font-mono tabular-nums text-[11px] font-medium text-[#E89A3C]">
              {speakerEq.bypass
                ? 'Bypass'
                : activeBands.length > 0
                  ? `${activeBands.length} dải`
                  : 'Phẳng 0 dB'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onOpenEq(speaker.id)}
            aria-label={`Mở biểu đồ EQ riêng cho ${speaker.customName || speaker.name}`}
            className={`group w-full rounded-xl border p-2 text-left transition-colors ${
              isLightTheme
                ? 'bg-[#0E1117] border-black/15 hover:border-[#E89A3C]'
                : 'bg-[#0A0D12] border-white/10 hover:border-[#E89A3C]/70'
            }`}
          >
            <svg
              viewBox={`0 0 ${miniEqSvg.w} ${miniEqSvg.h}`}
              className="w-full h-[54px] block overflow-visible"
              aria-hidden="true"
            >
              {/* 0 dB reference line */}
              <line
                x1={0}
                y1={miniEqSvg.h / 2}
                x2={miniEqSvg.w}
                y2={miniEqSvg.h / 2}
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {/* Composite response curve */}
              <path
                d={miniEqSvg.path}
                fill="none"
                stroke={speakerEq.bypass ? '#707887' : '#F4B04F'}
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {miniEqSvg.dots.map((d) => (
                <circle
                  key={d.id}
                  cx={d.cx}
                  cy={d.cy}
                  r="3"
                  fill={d.color}
                  stroke="#0B0D10"
                  strokeWidth="1"
                />
              ))}
            </svg>
            <div className="flex items-center justify-between mt-1.5 text-[11px] text-[#B8BEC9] group-hover:text-[#F4B04F] transition-colors">
              <span className="inline-flex items-center gap-1 font-medium">
                <AudioWaveform className="w-3.5 h-3.5" />
                Mở biểu đồ EQ Pro
              </span>
              <span className="font-mono text-[10px] text-[#7D8494]">20Hz–20kHz</span>
            </div>
          </button>
        </div>

        {/* Sony Ambient Indirect LED Control (Section 06G: default amber gold, toggleable & customizable) */}
        {speaker.assetId === 'sony-tower' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className={mutedText}>Đèn viền khuếch tán</span>
              <button
                type="button"
                onClick={() => onUpdate(speaker.id, { ledEnabled: !(speaker.ledEnabled ?? true) })}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  (speaker.ledEnabled ?? true)
                    ? 'bg-[#E89A3C]/20 text-[#FFB55C] border border-[#FFB55C]/35'
                    : subtleBtn
                }`}
              >
                {(speaker.ledEnabled ?? true) ? 'Đang bật' : 'Đã tắt'}
              </button>
            </div>
            {(speaker.ledEnabled ?? true) && (
              <div className="flex items-center gap-2">
                {[
                  { label: 'Vàng hổ phách', hex: '#ff8c1a' },
                  { label: 'Champagne', hex: '#f4c675' },
                  { label: 'Trắng ấm', hex: '#ffe5bf' },
                  { label: 'Xanh studio', hex: '#52b4ff' },
                  { label: 'Đỏ ruby', hex: '#e84d4d' },
                ].map((sw) => {
                  const active = (speaker.ledColor || '#ff8c1a').toLowerCase() === sw.hex;
                  return (
                    <button
                      key={sw.hex}
                      type="button"
                      title={sw.label}
                      aria-label={`Màu đèn ${sw.label}`}
                      onClick={() => onUpdate(speaker.id, { ledColor: sw.hex, ledEnabled: true })}
                      className={`w-6 h-6 rounded-full border-2 transition-transform ${
                        active ? 'border-white scale-110' : 'border-white/15 hover:scale-105'
                      }`}
                      style={{ backgroundColor: sw.hex }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Actions */}
        <div className={`flex items-center gap-2 pt-2 border-t ${dividerClass}`}>
          <button
            type="button"
            onClick={() => onTestSound(speaker.id)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-medium bg-[#E89A3C] text-[#0B0D10] hover:bg-[#F0A94F] transition-colors whitespace-nowrap"
          >
            <BellRing className="w-3.5 h-3.5" />
            Thử âm thanh
          </button>
          <button
            type="button"
            onClick={() => onRemove(speaker.id)}
            aria-label={`Ngắt kết nối ${speaker.customName || speaker.name}`}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-red-400 hover:bg-red-500/15 transition-colors shrink-0"
            title="Ngắt kết nối"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
