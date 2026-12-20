import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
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
import { RoomDesigner3D, type RoomFurniturePreset } from '../stage/RoomDesigner3D';

interface PlacementAdvicePanelProps {
  profile: RoomProfileV3 | null;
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

function shortHeadlineForAdvice(advice: NativePlacementAdvice, nameA: string, nameB: string): string {
  const sp =
    advice.speaker === 'sony'
      ? nameA.split(' ')[0] || 'Sony'
      : advice.speaker === 'bose'
        ? nameB.split(' ')[0] || 'Bose'
        : 'hai loa';
  if (advice.action === 'keep') return 'Giữ nguyên vị trí hiện tại';
  if (advice.action === 'remeasure') return 'Cần đo thêm để tư vấn';
  if (advice.action === 'ask_layout') return `Kiểm tra vị trí ${sp}`;
  if (advice.action === 'try_rotate') return `Xoay mặt ${sp} về ghế nghe`;
  switch (advice.direction) {
    case 'away_from_corner':
      return `Dịch ${sp} ra khỏi góc`;
    case 'away_from_wall':
      return `Kéo ${sp} cách tường hơn`;
    case 'forward_edge':
      return `Đưa ${sp} ra mép kệ`;
    case 'closer_to_wall':
      return `Đặt ${sp} gần tường hơn`;
    case 'widen':
      return `Tách ${sp} rộng hơn`;
    default:
      return `Thử dịch nhẹ ${sp}`;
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
  const [layoutHistory, setLayoutHistory] = useState<RoomLayoutInput[]>([]);
  const [roomPreset, setRoomPreset] = useState<RoomFurniturePreset>('living');
  const [viewMode, setViewMode] = useState<'3d' | 'top'>('3d');
  const [draggingNode, setDraggingNode] = useState<'sony' | 'bose' | 'seat' | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [dismissedMove, setDismissedMove] = useState(false);

  const updateLayoutWithHistory = useCallback(
    (updater: RoomLayoutInput | ((prev: RoomLayoutInput) => RoomLayoutInput)) => {
      setLayout((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        setLayoutHistory((hist) => {
          const last = hist[hist.length - 1];
          if (
            last &&
            last.sony.x === prev.sony.x &&
            last.sony.y === prev.sony.y &&
            last.bose.x === prev.bose.x &&
            last.bose.y === prev.bose.y &&
            last.seat.x === prev.seat.x &&
            last.seat.y === prev.seat.y &&
            last.widthM === prev.widthM &&
            last.lengthM === prev.lengthM
          ) {
            return hist;
          }
          return [...hist.slice(-14), prev];
        });
        return next;
      });
    },
    [],
  );

  const handleUndoLayout = useCallback(() => {
    setLayoutHistory((hist) => {
      if (hist.length === 0) return hist;
      const prev = hist[hist.length - 1];
      setLayout(prev);
      return hist.slice(0, -1);
    });
  }, []);

  // Truthful live wall & inter-speaker distances (ONLY computed when user enters real room dimensions!)
  const realDistances = useMemo(() => {
    if (!layout.hasDimensions || !layout.widthM || !layout.lengthM) return null;
    const w = layout.widthM;
    const l = layout.lengthM;
    const sonyWallM = Math.min(
      layout.sony.x * w,
      (1 - layout.sony.x) * w,
      layout.sony.y * l,
      (1 - layout.sony.y) * l,
    );
    const boseWallM = Math.min(
      layout.bose.x * w,
      (1 - layout.bose.x) * w,
      layout.bose.y * l,
      (1 - layout.bose.y) * l,
    );
    const dx = (layout.sony.x - layout.bose.x) * w;
    const dy = (layout.sony.y - layout.bose.y) * l;
    const pairSpanM = Math.hypot(dx, dy);
    return {
      sonyWallCm: Math.round(sonyWallM * 100),
      boseWallCm: Math.round(boseWallM * 100),
      pairSpanM: Math.round(pairSpanM * 100) / 100,
    };
  }, [layout]);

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

  const metrics = useMemo(
    () => (profile ? buildSanitizedAdvisorMetrics(profile) : null),
    [profile],
  );

  const localAdvice = useMemo<NativePlacementAdvice>(() => {
    if (!metrics) {
      return {
        action: 'remeasure',
        speaker: 'none',
        direction: 'none',
        trialCm: null,
        evidence: ['no_measurement_yet'],
        reasonVi: 'Chưa có số đo phòng thực tế. Bạn có thể kéo thử vị trí Sony, Bose và ghế nghe trong phòng 3D minh họa.',
        instructionVi: 'Bấm "Đo lại" để quét QR bằng iPhone và nhận gợi ý bố trí dựa trên âm học thật của phòng.',
        verifyVi: 'Mọi gợi ý dịch loa sẽ chỉ dựa trên số đo thực tế sau khi đo.',
        confidence: 'low',
        source: 'local-fallback',
        fallbackReason: null,
      };
    }
    return computeLocalPlacementAdvice(metrics, layout);
  }, [metrics, layout]);

  const activeAdvice = useMemo<NativePlacementAdvice>(() => {
    if (dismissedMove) {
      return {
        action: 'keep',
        speaker: 'none',
        direction: 'none',
        trialCm: null,
        evidence: ['user_cannot_move'],
        reasonVi: 'Đã giữ nguyên vị trí loa hiện tại và duy trì cấu hình DSP đã cân.',
        instructionVi: 'Bạn không cần di chuyển loa. Có thể đổi nhanh Tự nhiên / Bass sâu / Rõ lời ngay trên thanh nhạc.',
        verifyVi: 'Khi nào đổi vị trí loa, chỉ cần quét QR lại một lần.',
        confidence: 'high',
        source: 'local-fallback',
        fallbackReason: null,
      };
    }
    return aiAdvice ?? localAdvice;
  }, [aiAdvice, localAdvice, dismissedMove]);

  const ghostArrow = useMemo(() => {
    const target = computeGhostArrowTarget(activeAdvice, layout);
    if (!target || (activeAdvice.speaker !== 'sony' && activeAdvice.speaker !== 'bose')) return null;
    const distanceLabel = activeAdvice.trialCm
      ? `${activeAdvice.trialCm[0]}–${activeAdvice.trialCm[1]} cm`
      : undefined;
    return {
      ...target,
      speaker: activeAdvice.speaker,
      distanceLabel,
    };
  }, [activeAdvice, layout]);

  const activeModelInfo = useMemo(() => {
    if (!ckeyStatus?.model) return null;
    return ckeyModels.find((m) => m.id === ckeyStatus.model) ?? null;
  }, [ckeyStatus?.model, ckeyModels]);

  const visionVerified = Boolean(ckeyStatus?.configured && activeModelInfo?.supportsVision === true);

  const handleRequestCkey = useCallback(async () => {
    if (!ckeyStatus?.configured || !metrics || aiBusy) return;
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
          if (validated.fallbackReason) setAiError(validated.fallbackReason);
        } else {
          setAiError('Phản hồi AI không đúng chuẩn — đang dùng tư vấn cục bộ an toàn.');
        }
      } else {
        setAiError(res?.error ?? 'Không gọi được CKEY — đang hiển thị tư vấn cục bộ.');
      }
    } catch {
      setAiError('Không kết nối được dịch vụ CKEY cục bộ — đang dùng tư vấn offline.');
    } finally {
      setAiBusy(false);
    }
  }, [ckeyStatus, metrics, aiBusy, visionVerified, photoConsent, photoDataUrl, layout, nativeUrl, onAdviceChange]);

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

  const isAiSource = activeAdvice.source === 'ckey' || activeAdvice.source === 'ckey-cache';
  const headline = shortHeadlineForAdvice(activeAdvice, nameA, nameB);

  const W = 280;
  const H = 200;
  const px = (nx: number) => Math.round(14 + nx * (W - 28));
  const py = (ny: number) => Math.round(14 + ny * (H - 28));

  return (
    <div
      className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch text-[#F5F2EB]"
      data-testid="placement-advice-panel"
    >
      {/* Left 7 cols: Interactive 3D Cutaway Room Designer matching refs/03-room.png */}
      <div className="lg:col-span-7 flex flex-col gap-2.5">
        <RoomDesigner3D
          layout={layout}
          onLayoutChange={updateLayoutWithHistory}
          ghostArrow={ghostArrow}
          nameA={nameA}
          nameB={nameB}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          roomPreset={roomPreset}
        />

        {/* Room Size / Modular Furniture Preset / Undo / Live Wall Distances Bar */}
        <div className="rounded-xl bg-[#1A1E24] border border-white/8 px-3.5 py-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'living', label: 'Phòng khách' },
                  { id: 'bedroom', label: 'Phòng ngủ' },
                  { id: 'studio', label: 'Bàn làm việc' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setRoomPreset(p.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                    roomPreset === p.id
                      ? 'bg-[#FFB55C]/18 text-[#FFB55C] border border-[#FFB55C]/40'
                      : 'bg-white/5 text-[#A9B0BE] hover:text-white border border-transparent'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={layoutHistory.length === 0}
              onClick={handleUndoLayout}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/6 hover:bg-white/12 disabled:opacity-40 text-[11px] text-[#E8E5DE] transition-colors"
            >
              <Undo2 className="w-3 h-3" />
              Hoàn tác
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#D4D9E2]">
                <input
                  type="checkbox"
                  checked={layout.sonyNearCorner}
                  onChange={(e) => updateLayoutWithHistory((p) => ({ ...p, sonyNearCorner: e.target.checked }))}
                  className="accent-[#FFB55C]"
                />
                <span>Sony sát góc</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#D4D9E2]">
                <input
                  type="checkbox"
                  checked={layout.boseObstructed}
                  onChange={(e) => updateLayoutWithHistory((p) => ({ ...p, boseObstructed: e.target.checked }))}
                  className="accent-[#FFB55C]"
                />
                <span>Bose bị che</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#D4D9E2]">
                <input
                  type="checkbox"
                  checked={layout.hasDimensions}
                  onChange={(e) =>
                    updateLayoutWithHistory((p) => ({
                      ...p,
                      hasDimensions: e.target.checked,
                      widthM: e.target.checked ? (p.widthM ?? 4.2) : null,
                      lengthM: e.target.checked ? (p.lengthM ?? 3.8) : null,
                    }))
                  }
                  className="accent-[#FFB55C]"
                />
                <span>Nhập kích thước phòng</span>
              </label>
            </div>

            {layout.hasDimensions && (
              <div className="flex items-center gap-1.5 font-mono text-xs">
                <input
                  type="number"
                  min={2}
                  max={15}
                  step={0.1}
                  value={layout.widthM ?? ''}
                  onChange={(e) =>
                    updateLayoutWithHistory((p) => ({ ...p, widthM: e.target.value ? Number(e.target.value) : null }))
                  }
                  aria-label="Chiều rộng phòng (mét)"
                  className="w-16 rounded-lg bg-[#101216] border border-white/12 px-2 py-1 text-xs"
                />
                <span className="text-[#8D96A5]">×</span>
                <input
                  type="number"
                  min={2}
                  max={20}
                  step={0.1}
                  value={layout.lengthM ?? ''}
                  onChange={(e) =>
                    updateLayoutWithHistory((p) => ({ ...p, lengthM: e.target.value ? Number(e.target.value) : null }))
                  }
                  aria-label="Chiều dài phòng (mét)"
                  className="w-16 rounded-lg bg-[#101216] border border-white/12 px-2 py-1 text-xs"
                />
                <span className="text-[#8D96A5]">m</span>
              </div>
            )}
          </div>

          {/* Truthful Distance Telemetry (only when real dimensions exist — never fabricated!) */}
          {realDistances && (
            <div className="flex flex-wrap items-center gap-3 pt-1.5 border-t border-white/6 text-[11px] font-mono text-[#B6BECA]">
              <span>Sony cách tường: <strong className="text-[#F5F2EB]">{realDistances.sonyWallCm} cm</strong></span>
              <span>·</span>
              <span>Bose cách tường: <strong className="text-[#F5F2EB]">{realDistances.boseWallCm} cm</strong></span>
              <span>·</span>
              <span>Khoảng cách 2 loa: <strong className="text-[#FFB55C]">{realDistances.pairSpanM} m</strong></span>
            </div>
          )}
        </div>
      </div>

      {/* Right 5 cols: Luxury Minimalist AI Placement Card matching refs/03-room.png */}
      <div className="lg:col-span-5 rounded-2xl bg-[#1A1E24] border border-white/10 p-4 sm:p-5 flex flex-col justify-between gap-3.5">
        <div className="space-y-3">
          {/* Card Header */}
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/8">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FFB55C]" />
              <span className="text-sm font-semibold text-[#F5F2EB]">
                {isAiSource ? 'Gợi ý AI' : 'Gợi ý cục bộ'}
              </span>
            </div>
            {ckeyStatus?.configured && metrics ? (
              <button
                type="button"
                disabled={aiBusy}
                onClick={() => void handleRequestCkey()}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FFB55C] hover:underline disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${aiBusy ? 'animate-spin' : ''}`} />
                {aiBusy ? 'Đang phân tích…' : 'Hỏi AI CKEY'}
              </button>
            ) : (
              onOpenCkeySettings && (
                <button
                  type="button"
                  onClick={onOpenCkeySettings}
                  className="text-[11px] text-[#9EA6B5] hover:text-[#FFB55C]"
                >
                  Cấu hình CKEY →
                </button>
              )
            )}
          </div>

          {/* Crisp Bold Headline + Concise Reason */}
          <div className="space-y-1.5">
            <h3
              className="text-xl font-bold tracking-tight text-[#F5F2EB]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {headline}
            </h3>
            <p className="text-xs text-[#C4CAD6] leading-relaxed">
              {activeAdvice.instructionVi}
            </p>
            <p className="text-[11px] text-[#8D96A5] leading-relaxed">
              {activeAdvice.reasonVi}
            </p>
          </div>

          {/* Synced 2D Architectural Blueprint Floorplan SVG (matches refs/03-room.png right sidebar!) */}
          <div className="rounded-xl bg-[#111317] border border-white/12 p-2.5 select-none">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              className="w-full h-[168px] touch-none"
              onPointerMove={handleSvgPointerMove}
              onPointerUp={() => setDraggingNode(null)}
              onPointerLeave={() => setDraggingNode(null)}
              role="img"
              aria-label="Mặt bằng bố trí loa đồng bộ với phòng 3D"
            >
              <defs>
                <marker
                  id="syncbeat-bp-arrow"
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

              {/* Architectural Room Wall Outline */}
              <rect x="10" y="10" width={W - 20} height={H - 20} rx="4" fill="none" stroke="rgba(245,242,235,0.42)" strokeWidth="1.4" />
              {/* Subtle TV Credenza + Rug + Sofa Architectural Outlines */}
              <rect x="66" y="22" width="160" height="22" rx="2" fill="rgba(255,255,255,0.03)" stroke="rgba(245,242,235,0.18)" strokeWidth="1" />
              <rect x="52" y="64" width="176" height="72" rx="2" fill="rgba(255,255,255,0.03)" />

              {/* Shared Displacement Vector + Dimension Callout (only when real dimensions confirmed!) */}
              {ghostArrow && (
                <g data-testid="placement-ghost-arrow">
                  <line
                    x1={px(ghostArrow.from.x)}
                    y1={py(ghostArrow.from.y)}
                    x2={px(ghostArrow.to.x)}
                    y2={py(ghostArrow.to.y)}
                    stroke="#FFB55C"
                    strokeWidth="1.8"
                    markerEnd="url(#syncbeat-bp-arrow)"
                  />
                  <rect
                    x={px(ghostArrow.to.x) - 8}
                    y={py(ghostArrow.to.y) - 11}
                    width="16"
                    height="22"
                    rx="5"
                    fill="#FFB55C"
                    fillOpacity="0.14"
                    stroke="#FFB55C"
                    strokeWidth="1.2"
                    strokeDasharray="3 2"
                  />
                  {ghostArrow.distanceLabel && (
                    <text
                      x={(px(ghostArrow.from.x) + px(ghostArrow.to.x)) / 2}
                      y={Math.min(py(ghostArrow.from.y), py(ghostArrow.to.y)) - 14}
                      textAnchor="middle"
                      fill="#FFB55C"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {ghostArrow.distanceLabel}
                    </text>
                  )}
                </g>
              )}

              {/* Sony (standing capsule) */}
              <g
                transform={`translate(${px(layout.sony.x)}, ${py(layout.sony.y)})`}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingNode('sony');
                }}
              >
                <rect x="-7" y="-11" width="14" height="22" rx="5" fill="#181B21" stroke="#F5F2EB" strokeWidth="1.6" />
              </g>

              {/* Bose (horizontal capsule) */}
              <g
                transform={`translate(${px(layout.bose.x)}, ${py(layout.bose.y)})`}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingNode('bose');
                }}
              >
                <rect x="-12" y="-6" width="24" height="12" rx="5" fill="#181B21" stroke="#F5F2EB" strokeWidth="1.6" />
              </g>

              {/* Sofa + Listening Seat Reticle */}
              <g
                transform={`translate(${px(layout.seat.x)}, ${py(layout.seat.y)})`}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingNode('seat');
                }}
              >
                <rect x="-46" y="-8" width="92" height="28" rx="4" fill="rgba(255,255,255,0.04)" stroke="rgba(245,242,235,0.28)" strokeWidth="1" />
                <circle cx="0" cy="-6" r="4.5" fill="#F5F2EB" />
                <circle cx="0" cy="-6" r="9" fill="none" stroke="rgba(245,242,235,0.35)" strokeWidth="1" />
              </g>
            </svg>
          </div>

          {aiError && (
            <p className="text-[11px] text-[#FBBF24] bg-[#FBBF24]/10 border border-[#FBBF24]/25 rounded-lg px-2.5 py-1.5">
              {aiError}
            </p>
          )}

          {/* Optional Vision Room Photo Toggle */}
          {visionVerified && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowOptions((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] text-[#9EA6B5] hover:text-[#F5F2EB]"
              >
                <Camera className="w-3.5 h-3.5 text-[#FFB55C]" />
                Gửi thêm ảnh phòng đã xóa EXIF (tùy chọn)
                {showOptions ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>

              {showOptions && (
                <div className="mt-2 rounded-xl bg-[#101216] border border-white/8 p-2.5 space-y-2 text-xs">
                  <div className="flex items-center gap-2">
                    <label className="px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/14 cursor-pointer text-[11px]">
                      Chọn ảnh phòng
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
                        onClick={() => { setPhotoDataUrl(null); setPhotoConsent(false); }}
                        className="inline-flex items-center gap-1 text-[11px] text-red-300"
                      >
                        <Trash2 className="w-3 h-3" /> Gỡ ảnh
                      </button>
                    )}
                  </div>
                  {photoError && <p className="text-[11px] text-red-300">{photoError}</p>}
                  {photoDataUrl && (
                    <>
                      <img src={photoDataUrl} alt="Ảnh phòng đã xóa EXIF" className="max-h-24 rounded-lg object-cover" />
                      <p className="text-[10px] text-[#FBBF24] flex items-start gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        Đã xóa toàn bộ EXIF/GPS. Kiểm tra tránh có người trong ảnh.
                      </p>
                      <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={photoConsent}
                          onChange={(e) => setPhotoConsent(e.target.checked)}
                          className="accent-[#FFB55C]"
                        />
                        <span>Đồng ý gửi ảnh tới CKEY</span>
                      </label>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Primary Warm Amber CTA ("Đo lại") + Secondary Actions matching refs/03-room.png */}
        <div className="space-y-2 pt-2">
          <button
            type="button"
            onClick={() => onTryMoveAndRemeasure(activeAdvice)}
            className="w-full min-h-[44px] rounded-xl bg-gradient-to-b from-[#FFC06B] to-[#F59B38] hover:brightness-105 text-[#101216] text-sm font-bold shadow-md transition-all"
          >
            Đo lại
          </button>
          <div className="flex items-center justify-center gap-4 text-xs">
            <button
              type="button"
              onClick={() => {
                setDismissedMove(false);
                onKeepCurrent?.();
              }}
              className="py-1.5 text-[#D4D9E2] hover:text-white transition-colors"
            >
              Giữ nguyên
            </button>
            {activeAdvice.action !== 'keep' && !dismissedMove && (
              <button
                type="button"
                onClick={() => setDismissedMove(true)}
                className="py-1.5 text-[#8D96A5] hover:text-[#F5F2EB] transition-colors"
              >
                Không tiện di chuyển
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
