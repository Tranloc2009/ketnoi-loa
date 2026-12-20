import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Compass,
  MoveRight,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { RoomProfileV3 } from '../audio/v3DspPlanner';
import {
  requestCkeyPlacementAdvice,
  type NativeCkeyModelInfo,
  type NativeCkeyStatus,
  type NativePlacementAdvice,
} from '../audio/nativeBridge';
import {
  buildSanitizedAdvisorMetrics,
  computeGhostArrowTarget,
  computeLocalPlacementAdvice,
  DEFAULT_ROOM_LAYOUT,
  stripExifAndResizePhoto,
  validatePlacementAdvice,
  type RoomLayoutInput,
} from '../audio/placementAdvisor';

interface PlacementAdvicePanelProps {
  profile: RoomProfileV3;
  nameA: string;
  nameB: string;
  nativeUrl: string;
  ckeyStatus: NativeCkeyStatus | null;
  ckeyModels: NativeCkeyModelInfo[];
  initialAdvice?: NativePlacementAdvice | null;
  onAdviceChange?: (advice: NativePlacementAdvice) => void;
  onTryMoveAndRemeasure: (advice: NativePlacementAdvice) => void;
  onKeepCurrent?: () => void;
  onOpenCkeySettings?: () => void;
}

const CONFIDENCE_VI: Record<NativePlacementAdvice['confidence'], { label: string; cls: string }> = {
  high: { label: 'Độ chắc chắn cao', cls: 'bg-[#34D399]/16 text-[#34D399] border-[#34D399]/30' },
  medium: { label: 'Độ chắc chắn vừa', cls: 'bg-[#FFB55C]/16 text-[#FFB55C] border-[#FFB55C]/30' },
  low: { label: 'Gợi ý thận trọng', cls: 'bg-white/8 text-[#B7BDC9] border-white/15' },
};

const SPEAKER_LABEL: Record<NativePlacementAdvice['speaker'], string> = {
  sony: 'Sony (giữ bass)',
  bose: 'Bose (trung / cao)',
  both: 'Cả hai loa',
  none: 'Giữ nguyên vị trí',
};

const LAYOUT_STORAGE_KEY = 'syncbeat:room-layout:v31';

function loadSavedLayout(): RoomLayoutInput {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_ROOM_LAYOUT;
    const parsed = JSON.parse(raw) as Partial<RoomLayoutInput>;
    return {
      ...DEFAULT_ROOM_LAYOUT,
      ...parsed,
      sony: parsed.sony ?? DEFAULT_ROOM_LAYOUT.sony,
      bose: parsed.bose ?? DEFAULT_ROOM_LAYOUT.bose,
      seat: parsed.seat ?? DEFAULT_ROOM_LAYOUT.seat,
    };
  } catch {
    return DEFAULT_ROOM_LAYOUT;
  }
}

export function PlacementAdvicePanel({
  profile,
  nameA,
  nameB,
  nativeUrl,
  ckeyStatus,
  ckeyModels,
  initialAdvice,
  onAdviceChange,
  onTryMoveAndRemeasure,
  onKeepCurrent,
  onOpenCkeySettings,
}: PlacementAdvicePanelProps) {
  const [layout, setLayout] = useState<RoomLayoutInput>(loadSavedLayout);
  const [draggingNode, setDraggingNode] = useState<'sony' | 'bose' | 'seat' | null>(null);
  const [showMapEditor, setShowMapEditor] = useState(false);
  const [dismissedMove, setDismissedMove] = useState(false);

  // Optional EXIF-stripped photo state (strictly opt-in + verified vision model)
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoConsent, setPhotoConsent] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiAdvice, setAiAdvice] = useState<NativePlacementAdvice | null>(initialAdvice ?? null);

  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Ignore storage quota errors
    }
  }, [layout]);

  const metrics = useMemo(() => buildSanitizedAdvisorMetrics(profile), [profile]);
  const localAdvice = useMemo(
    () => computeLocalPlacementAdvice(metrics, layout),
    [metrics, layout],
  );

  const activeAdvice = useMemo<NativePlacementAdvice>(() => {
    if (dismissedMove) {
      return {
        action: 'keep',
        speaker: 'none',
        direction: 'none',
        trialCm: null,
        evidence: ['user_cannot_move'],
        reasonVi: 'Bạn đã chọn giữ vị trí loa hiện tại — SYNCBEAT tiếp tục giữ nguyên cấu hình DSP đã cân.',
        instructionVi: 'Giữ nguyên hai loa tại chỗ. Nếu muốn tăng độ rõ lời hoặc bass, dùng preset nhanh ngay phía trên.',
        verifyVi: 'Bất cứ lúc nào đổi vị trí loa, chỉ cần quét QR lại một lần.',
        confidence: 'high',
        source: 'local-fallback',
        fallbackReason: null,
      };
    }
    return aiAdvice ?? localAdvice;
  }, [aiAdvice, localAdvice, dismissedMove]);

  const ghostArrow = useMemo(
    () => computeGhostArrowTarget(activeAdvice, layout),
    [activeAdvice, layout],
  );

  const activeModelInfo = useMemo(() => {
    if (!ckeyStatus?.model) return null;
    return ckeyModels.find((m) => m.id === ckeyStatus.model) ?? null;
  }, [ckeyStatus?.model, ckeyModels]);

  // Never guess vision support: only enable photo upload if model is verified as vision-capable
  const visionVerified = Boolean(ckeyStatus?.configured && activeModelInfo?.supportsVision === true);

  const handleRequestCkey = useCallback(async () => {
    if (!ckeyStatus?.configured || aiBusy) return;
    setAiBusy(true);
    setAiError(null);
    setDismissedMove(false);
    try {
      const includePhoto = visionVerified && photoConsent && Boolean(photoDataUrl);
      const res = await requestCkeyPlacementAdvice(
        {
          metrics: { ...metrics },
          layout: {
            hasDimensions: layout.hasDimensions,
            widthM: layout.hasDimensions ? layout.widthM : null,
            lengthM: layout.hasDimensions ? layout.lengthM : null,
            sony: layout.sony,
            bose: layout.bose,
            seat: layout.seat,
            sonyNearCorner: layout.sonyNearCorner,
            boseObstructed: layout.boseObstructed,
          },
          includePhoto,
          photoDataUrl: includePhoto && photoDataUrl ? photoDataUrl : null,
          model: ckeyStatus.model || undefined,
        },
        nativeUrl,
      );

      if (res?.ok && res.advice) {
        const validated = validatePlacementAdvice(res.advice);
        if (validated) {
          setAiAdvice(validated);
          onAdviceChange?.(validated);
          if (validated.fallbackReason) {
            setAiError(validated.fallbackReason);
          }
        } else {
          setAiError('Phản hồi AI không đúng chuẩn — đang hiển thị tư vấn cục bộ an toàn.');
        }
      } else {
        setAiError(res?.error ?? 'Không gọi được CKEY — đang hiển thị tư vấn cục bộ.');
      }
    } catch {
      setAiError('Không thể kết nối dịch vụ CKEY cục bộ — đang hiển thị tư vấn offline.');
    } finally {
      setAiBusy(false);
    }
  }, [
    ckeyStatus,
    aiBusy,
    visionVerified,
    photoConsent,
    photoDataUrl,
    metrics,
    layout,
    nativeUrl,
    onAdviceChange,
  ]);

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingNode || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const x = Math.max(0.08, Math.min(0.92, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.08, Math.min(0.92, (e.clientY - rect.top) / rect.height));
    setLayout((prev) => ({
      ...prev,
      [draggingNode]: { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 },
    }));
  };

  const handlePhotoSelect = async (file: File | null) => {
    setPhotoError(null);
    setPhotoConsent(false);
    if (!file) {
      setPhotoDataUrl(null);
      return;
    }
    try {
      const stripped = await stripExifAndResizePhoto(file, 800);
      setPhotoDataUrl(stripped);
    } catch (err) {
      setPhotoDataUrl(null);
      setPhotoError(err instanceof Error ? err.message : 'Không xử lý được ảnh.');
    }
  };

  const confMeta = CONFIDENCE_VI[activeAdvice.confidence];
  const isAiSource = activeAdvice.source === 'ckey' || activeAdvice.source === 'ckey-cache';

  const W = 320;
  const H = 210;
  const px = (nx: number) => Math.round(nx * W);
  const py = (ny: number) => Math.round(ny * H);

  return (
    <div
      className="rounded-2xl bg-[#1A1E24] border border-white/10 p-4 space-y-4 text-[#F5F2EB]"
      data-testid="placement-advice-panel"
    >
      {/* Header + Source Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Compass className="w-4 h-4 text-[#FFB55C] shrink-0" />
          <h3 className="text-sm font-semibold">Gợi ý đặt loa</h3>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
              isAiSource
                ? 'bg-[#FFB55C]/15 text-[#FFB55C] border-[#FFB55C]/30'
                : 'bg-white/6 text-[#B7BDC9] border-white/12'
            }`}
          >
            {isAiSource
              ? activeAdvice.source === 'ckey-cache'
                ? 'AI CKEY (đã lưu)'
                : 'AI CKEY'
              : 'Tư vấn cục bộ'}
          </span>
        </div>
        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${confMeta.cls}`}>
          {confMeta.label}
        </span>
      </div>

      {/* Primary Prioritized Card */}
      <div className="rounded-xl bg-[#101216] border border-white/8 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#FFB55C]">
            {SPEAKER_LABEL[activeAdvice.speaker]}
          </span>
          {activeAdvice.trialCm && (
            <span className="px-2 py-0.5 rounded-md bg-[#FFB55C]/14 text-[#FFB55C] font-mono text-[11px]">
              Dịch thử {activeAdvice.trialCm[0]}–{activeAdvice.trialCm[1]} cm
            </span>
          )}
        </div>
        <p className="text-sm font-medium leading-relaxed text-[#F5F2EB]">
          {activeAdvice.instructionVi}
        </p>
        <p className="text-xs text-[#A9B0BE] leading-relaxed">
          <strong className="text-[#D4D9E2]">Lý do:</strong> {activeAdvice.reasonVi}
        </p>
        <p className="text-xs text-[#34D399]/90 leading-relaxed">
          <strong className="text-[#34D399]">Cách kiểm chứng:</strong> {activeAdvice.verifyVi}
        </p>

        {/* Action Row: 3 clear choices */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {activeAdvice.action !== 'keep' && !dismissedMove && (
            <button
              type="button"
              onClick={() => onTryMoveAndRemeasure(activeAdvice)}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-[#FFB55C] hover:bg-[#FFC47A] text-[#101216] text-xs font-semibold transition-colors"
            >
              <MoveRight className="w-3.5 h-3.5" />
              Thử vị trí này
            </button>
          )}
          {!dismissedMove && activeAdvice.action !== 'keep' && (
            <button
              type="button"
              onClick={() => setDismissedMove(true)}
              className="inline-flex items-center min-h-[40px] px-3.5 py-2 rounded-xl bg-white/8 hover:bg-white/14 text-[#F5F2EB] text-xs font-medium transition-colors"
            >
              Không tiện di chuyển
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDismissedMove(false);
              onKeepCurrent?.();
            }}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/12 text-[#D4D9E2] text-xs font-medium transition-colors"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399]" />
            Giữ như cũ
          </button>
        </div>
      </div>

      {/* Subtle Map + AI Refresh Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setShowMapEditor((v) => !v)}
          className="text-xs font-medium text-[#FFB55C] hover:underline"
        >
          {showMapEditor ? 'Ẩn sơ đồ phòng' : 'Mở sơ đồ phòng & vị trí loa'}
        </button>

        <div className="flex items-center gap-2">
          {ckeyStatus?.configured ? (
            <button
              type="button"
              disabled={aiBusy}
              onClick={() => void handleRequestCkey()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FFB55C]/14 hover:bg-[#FFB55C]/24 border border-[#FFB55C]/30 text-[#FFB55C] text-xs font-medium disabled:opacity-50 transition-colors"
            >
              {aiBusy ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              {aiBusy ? 'Đang hỏi AI CKEY…' : 'Phân tích bằng AI CKEY'}
            </button>
          ) : (
            onOpenCkeySettings && (
              <button
                type="button"
                onClick={onOpenCkeySettings}
                className="text-xs text-[#9EA6B5] hover:text-[#FFB55C] transition-colors"
              >
                Thiết lập CKEY một lần →
              </button>
            )
          )}
        </div>
      </div>

      {aiError && (
        <p className="text-[11px] text-[#FBBF24] bg-[#FBBF24]/10 border border-[#FBBF24]/25 rounded-lg px-3 py-2">
          {aiError}
        </p>
      )}

      {/* Expandable Top-Down Room Map + Optional Vision Photo */}
      {showMapEditor && (
        <div className="space-y-3 pt-1 border-t border-white/8">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-[#D4D9E2]">
              Sơ đồ phòng nhìn từ trên xuống (kéo biểu tượng để đặt đúng chỗ)
            </span>
            <span
              className={`px-2 py-0.5 rounded-md border ${
                layout.hasDimensions
                  ? 'bg-[#34D399]/12 text-[#34D399] border-[#34D399]/25'
                  : 'bg-white/6 text-[#9EA6B5] border-white/10'
              }`}
            >
              {layout.hasDimensions && layout.widthM && layout.lengthM
                ? `Sơ đồ có kích thước thật (${layout.widthM}m × ${layout.lengthM}m)`
                : 'Sơ đồ minh họa (chưa có kích thước)'}
            </span>
          </div>

          {/* Interactive SVG Top-Down Room */}
          <div className="rounded-xl bg-[#101216] border border-white/10 p-2 select-none">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              className="w-full h-[190px] touch-none"
              onPointerMove={handleSvgPointerMove}
              onPointerUp={() => setDraggingNode(null)}
              onPointerLeave={() => setDraggingNode(null)}
              role="img"
              aria-label="Sơ đồ vị trí loa Sony, Bose và chỗ ngồi nhìn từ trên xuống"
            >
              <defs>
                <marker
                  id="syncbeat-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#FFB55C" />
                </marker>
              </defs>

              {/* Room Walls */}
              <rect
                x="10"
                y="10"
                width={W - 20}
                height={H - 20}
                rx="10"
                fill="#141820"
                stroke="rgba(255,255,255,0.16)"
                strokeWidth="1.5"
              />
              <text x={W / 2} y="24" textAnchor="middle" fill="#6F7785" fontSize="9">
                Tường trước
              </text>

              {/* Ghost target + arrow ONLY when real dimensions confirmed & action is try_move */}
              {ghostArrow && (
                <g data-testid="placement-ghost-arrow">
                  <line
                    x1={px(ghostArrow.from.x)}
                    y1={py(ghostArrow.from.y)}
                    x2={px(ghostArrow.to.x)}
                    y2={py(ghostArrow.to.y)}
                    stroke="#FFB55C"
                    strokeWidth="2"
                    strokeDasharray="4 3"
                    markerEnd="url(#syncbeat-arrow)"
                  />
                  <circle
                    cx={px(ghostArrow.to.x)}
                    cy={py(ghostArrow.to.y)}
                    r="13"
                    fill="#FFB55C"
                    fillOpacity="0.14"
                    stroke="#FFB55C"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={px(ghostArrow.to.x)}
                    y={py(ghostArrow.to.y) + 23}
                    textAnchor="middle"
                    fill="#FFB55C"
                    fontSize="9"
                  >
                    Vị trí thử
                  </text>
                </g>
              )}

              {/* Sony (standing) */}
              <g
                transform={`translate(${px(layout.sony.x)}, ${py(layout.sony.y)})`}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingNode('sony');
                }}
              >
                <rect x="-11" y="-15" width="22" height="30" rx="5" fill="#1F2937" stroke="#34D399" strokeWidth="2" />
                <text x="0" y="27" textAnchor="middle" fill="#F5F2EB" fontSize="10" fontWeight="600">
                  {nameA.slice(0, 14)}
                </text>
              </g>

              {/* Bose (horizontal) */}
              <g
                transform={`translate(${px(layout.bose.x)}, ${py(layout.bose.y)})`}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingNode('bose');
                }}
              >
                <rect x="-16" y="-9" width="32" height="18" rx="6" fill="#1F2937" stroke="#93C5FD" strokeWidth="2" />
                <text x="0" y="22" textAnchor="middle" fill="#F5F2EB" fontSize="10" fontWeight="600">
                  {nameB.slice(0, 14)}
                </text>
              </g>

              {/* Listening Seat */}
              <g
                transform={`translate(${px(layout.seat.x)}, ${py(layout.seat.y)})`}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingNode('seat');
                }}
              >
                <circle cx="0" cy="0" r="13" fill="#FFB55C" fillOpacity="0.2" stroke="#FFB55C" strokeWidth="2" />
                <text x="0" y="3.5" textAnchor="middle" fill="#FFB55C" fontSize="9" fontWeight="700">
                  Ghế
                </text>
              </g>
            </svg>
          </div>

          {/* Room Dimensions & Honest Checkboxes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <label className="flex items-center gap-2 rounded-xl bg-[#101216] border border-white/8 px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={layout.sonyNearCorner}
                onChange={(e) => setLayout((p) => ({ ...p, sonyNearCorner: e.target.checked }))}
                className="accent-[#FFB55C]"
              />
              <span>Sony đang đặt sát góc tường</span>
            </label>
            <label className="flex items-center gap-2 rounded-xl bg-[#101216] border border-white/8 px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={layout.boseObstructed}
                onChange={(e) => setLayout((p) => ({ ...p, boseObstructed: e.target.checked }))}
                className="accent-[#FFB55C]"
              />
              <span>Bose đang có vật che gần mặt lưới</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={layout.hasDimensions}
                onChange={(e) =>
                  setLayout((p) => ({
                    ...p,
                    hasDimensions: e.target.checked,
                    widthM: e.target.checked ? (p.widthM ?? 3.5) : null,
                    lengthM: e.target.checked ? (p.lengthM ?? 4.5) : null,
                  }))
                }
                className="accent-[#FFB55C]"
              />
              <span className="text-[#D4D9E2]">Tôi biết kích thước phòng (để hiện mũi tên dịch loa)</span>
            </label>
            {layout.hasDimensions && (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1.5}
                  max={15}
                  step={0.1}
                  value={layout.widthM ?? ''}
                  onChange={(e) =>
                    setLayout((p) => ({ ...p, widthM: e.target.value ? Number(e.target.value) : null }))
                  }
                  placeholder="Rộng (m)"
                  aria-label="Chiều rộng phòng (mét)"
                  className="w-20 rounded-lg bg-[#101216] border border-white/12 px-2 py-1 text-xs font-mono"
                />
                <span className="text-[#8D96A5]">×</span>
                <input
                  type="number"
                  min={1.5}
                  max={20}
                  step={0.1}
                  value={layout.lengthM ?? ''}
                  onChange={(e) =>
                    setLayout((p) => ({ ...p, lengthM: e.target.value ? Number(e.target.value) : null }))
                  }
                  placeholder="Dài (m)"
                  aria-label="Chiều dài phòng (mét)"
                  className="w-20 rounded-lg bg-[#101216] border border-white/12 px-2 py-1 text-xs font-mono"
                />
                <span className="text-[#8D96A5]">m</span>
              </div>
            )}
          </div>

          {/* Optional Room Photo Upload (ONLY if CKEY model explicitly confirmed vision-capable) */}
          <div className="rounded-xl bg-[#101216] border border-white/8 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D4D9E2]">
                <Camera className="w-3.5 h-3.5 text-[#FFB55C]" />
                Ảnh căn phòng (tùy chọn)
              </span>
              {!visionVerified && (
                <span className="text-[11px] text-[#8D96A5]">
                  {ckeyStatus?.configured
                    ? 'Model hiện tại chỉ hỗ trợ văn bản — đang dùng số đo & sơ đồ'
                    : 'Chỉ khả dụng khi kết nối model CKEY có vision'}
                </span>
              )}
            </div>

            {visionVerified && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-xs cursor-pointer">
                    <Camera className="w-3.5 h-3.5" />
                    Chọn ảnh phòng (tự xóa EXIF)
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => void handlePhotoSelect(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  {photoDataUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoDataUrl(null);
                        setPhotoConsent(false);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-500/15 text-red-300 text-xs"
                    >
                      <Trash2 className="w-3 h-3" />
                      Gỡ ảnh
                    </button>
                  )}
                </div>

                {photoError && <p className="text-[11px] text-red-300">{photoError}</p>}

                {photoDataUrl && (
                  <div className="space-y-2">
                    <img
                      src={photoDataUrl}
                      alt="Ảnh xem trước căn phòng đã xóa EXIF"
                      className="max-h-36 rounded-lg border border-white/10 object-cover"
                    />
                    <div className="flex items-start gap-2 text-[11px] text-[#FBBF24]">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Ảnh đã được nén lại và xóa toàn bộ dữ liệu EXIF/GPS. Hãy đảm bảo không có người hoặc thông tin nhạy cảm trong ảnh trước khi gửi.
                      </span>
                    </div>
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={photoConsent}
                        onChange={(e) => setPhotoConsent(e.target.checked)}
                        className="accent-[#FFB55C]"
                      />
                      <span>Tôi đồng ý gửi ảnh này tới CKEY để tư vấn bố trí loa</span>
                    </label>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
