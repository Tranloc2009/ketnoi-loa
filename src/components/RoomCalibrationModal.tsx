import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { AlertTriangle, CheckCircle2, RotateCcw, Upload, X } from 'lucide-react';
import type { NativeDiagnosticsSnapshot, SpeakerConfig } from '../types/syncbeat';
import {
  buildRoomCalibrationPlan,
  type BassModeId,
  type RoomProfileV3,
  type TargetCurveId,
} from '../audio/v3DspPlanner';
import {
  SIGNAL_PLAN_V3,
  type RoomReportV3,
} from '../audio/v3SignalPlan';
import { buildNativeV3DspPayload } from '../audio/roomProfileStore';
import {
  applyNativeV3Dsp,
  captureNativeCalibrationSnapshot,
  controlNativePlayback,
  restoreNativeCalibrationSnapshot,
  selectNativeSource,
  updateNativeOutput,
} from '../audio/nativeBridge';
import { RoomResponseChart } from './RoomResponseChart';
import '../../public/phone-signal.js';

interface PhoneSessionLink {
  token: string;
  urls: string[];
  expiresAtMs?: number;
  adapters?: Array<{ ip: string; name: string }>;
}

interface RoomCalibrationModalProps {
  open: boolean;
  initialMode?: 'quick-room' | 'multi-room' | 'quick-delay';
  pair: SpeakerConfig[];
  nativeUrl: string;
  diagnostics: NativeDiagnosticsSnapshot | null;
  existingProfile: RoomProfileV3 | null;
  manualBaselineFingerprint: string;
  muted: boolean;
  ensureOutputs: () => Promise<boolean>;
  onOpenEarAb: () => void;
  onSaveProfile: (profile: RoomProfileV3) => void;
  onClose: () => void;
}

type ModalMode = 'quick-room' | 'multi-room' | 'quick-delay' | 'import-pc';

async function phoneLocal<T = Record<string, unknown>>(
  action: string,
  token = '',
  body?: unknown,
): Promise<T> {
  const res = await fetch('/phone/' + action, {
    method: 'POST',
    headers: {
      'X-Syncbeat': 'phone',
      'X-Pair': token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) {
    throw new Error('Không mở được phiên QR nội bộ. Kiểm tra Wi-Fi riêng hoặc dùng bản Windows v3.0.');
  }
  if (action === 'close') return {} as T;
  return res.json() as Promise<T>;
}

function getBadgeInfo(status: RoomProfileV3['verification']): { text: string; cls: string } {
  switch (status) {
    case 'verified':
      return { text: 'Đã đo lại', cls: 'bg-[#34D399]/18 text-[#34D399] border-[#34D399]/35' };
    case 'computed':
      return { text: 'Đã tính (Dự kiến)', cls: 'bg-[#E89A3C]/18 text-[#FFD08D] border-[#E89A3C]/35' };
    case 'recheck':
      return { text: 'Cần kiểm tra', cls: 'bg-[#FBBF24]/18 text-[#FDE68A] border-[#FBBF24]/35' };
    default:
      return { text: 'Chưa đo', cls: 'bg-white/10 text-[#AEB6C2] border-white/15' };
  }
}

export function RoomCalibrationModal({
  open,
  initialMode = 'multi-room',
  pair,
  nativeUrl,
  diagnostics,
  existingProfile,
  manualBaselineFingerprint,
  muted,
  ensureOutputs,
  onOpenEarAb,
  onSaveProfile,
  onClose,
}: RoomCalibrationModalProps) {
  const [first, second] = pair;
  const [mode, setMode] = useState<ModalMode>(initialMode);
  const [roomName, setRoomName] = useState(existingProfile?.roomName ?? 'Phòng nghe chính');
  const [targetPoints, setTargetPoints] = useState(3);
  const [activePointIdx, setActivePointIdx] = useState(0);
  const [reports, setReports] = useState<(RoomReportV3 | null)[]>([]);
  const [bassMode, setBassMode] = useState<BassModeId>(existingProfile?.bassPlan.mode ?? 'sony-bass');
  const [bassOwnerId, setBassOwnerId] = useState<string>(
    existingProfile?.bassPlan.bassOwnerEndpointId ?? first?.endpointId ?? '',
  );
  const [targetCurve, setTargetCurve] = useState<TargetCurveId>(existingProfile?.targetCurve ?? 'natural');
  const [intensityPct, setIntensityPct] = useState(existingProfile?.intensityPct ?? 85);
  const [allowBoost, setAllowBoost] = useState(existingProfile?.allowBoost ?? false);

  const [link, setLink] = useState<PhoneSessionLink | null>(null);
  const [adapterIdx, setAdapterIdx] = useState(0);
  const [seen, setSeen] = useState(false);
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [waiting, setWaiting] = useState(false);
  const [status, setStatus] = useState('Đang chuẩn bị phiên cân phòng…');
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<RoomProfileV3 | null>(existingProfile);
  const [previewBypass, setPreviewBypass] = useState(false);
  const [quickDelayResult, setQuickDelayResult] = useState<{ delta: number; quality: number } | null>(null);

  // Optional CKEY review state (in-memory only, cleared immediately after request)
  const [ckeyModel, setCkeyModel] = useState('');
  const [ckeyKey, setCkeyKey] = useState('');
  const [ckeyText, setCkeyText] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeRoundRef = useRef(0);
  const tokenRef = useRef('');
  const snapshotTakenRef = useRef(false);
  const savingRef = useRef(false);
  const pollHandlerRef = useRef<{
    ingest: (rep: RoomReportV3, pointIdx: number) => void;
    activePointIdx: number;
    first: SpeakerConfig;
    second: SpeakerConfig;
  } | null>(null);

  const totalPositions = mode === 'multi-room' ? targetPoints : 1;
  const srA = diagnostics?.branches.find((b) => b.endpointId === first?.endpointId)?.sampleRateHz ?? 48000;
  const srB = diagnostics?.branches.find((b) => b.endpointId === second?.endpointId)?.sampleRateHz ?? 44100;

  // Capture rollback snapshot on modal open; restore if user closes/cancels without saving.
  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setError('');
    setQuickDelayResult(null);
    setDraft(existingProfile);
    savingRef.current = false;
    void captureNativeCalibrationSnapshot(nativeUrl).then((ok) => {
      snapshotTakenRef.current = ok;
    });

    let cancelled = false;
    const openSession = async () => {
      try {
        const res = await phoneLocal<PhoneSessionLink>('open');
        if (cancelled) {
          void phoneLocal('close', res.token).catch(() => {});
          return;
        }
        tokenRef.current = res.token;
        setLink(res);
        setExpiresAtMs(res.expiresAtMs ?? Date.now() + 5 * 60_000);
        setStatus('Quét QR bằng Camera iPhone trên cùng mạng Wi-Fi riêng.');
      } catch (e) {
        if (!cancelled) {
          setLink(null);
          setStatus('Không mở được QR mạng nội bộ. Bạn vẫn có thể dùng “Nhập bản thu trên PC” hoặc “Về A/B bằng tai”.');
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    };
    void openSession();

    const clock = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(clock);
      if (activeRoundRef.current) {
        void controlNativePlayback('stop', undefined, nativeUrl);
        activeRoundRef.current = 0;
      }
      if (tokenRef.current) {
        void phoneLocal('close', tokenRef.current).catch(() => {});
        tokenRef.current = '';
      }
      if (!savingRef.current && snapshotTakenRef.current) {
        void restoreNativeCalibrationSnapshot(nativeUrl);
        snapshotTakenRef.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialMode]);

  // Escape key safely cancels & restores snapshot
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !waiting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, waiting, onClose]);

  // Poll PhoneLink session status for incoming v2.3 delay or v3 room measurements.
  // Keep a stable interval independent of the 1s countdown clock re-renders!
  useEffect(() => {
    if (!open || !link) return;
    let busyPoll = false;
    const id = window.setInterval(async () => {
      if (busyPoll || !tokenRef.current) return;
      busyPoll = true;
      try {
        const state = await phoneLocal<{
          seen: boolean;
          round: number;
          report?: { delta: number; quality: number; delays: number[] } | null;
          reportV3?: RoomReportV3 | null;
          expiresAtMs?: number;
        }>('status', tokenRef.current);
        setSeen(Boolean(state.seen));
        if (state.expiresAtMs) setExpiresAtMs(state.expiresAtMs);

        const h = pollHandlerRef.current;
        if (h && activeRoundRef.current && state.round === activeRoundRef.current) {
          if (state.reportV3) {
            activeRoundRef.current = 0;
            setWaiting(false);
            void controlNativePlayback('stop', undefined, nativeUrl);
            h.ingest(state.reportV3, h.activePointIdx);
          } else if (state.report) {
            activeRoundRef.current = 0;
            setWaiting(false);
            void controlNativePlayback('stop', undefined, nativeUrl);
            setQuickDelayResult({ delta: state.report.delta, quality: state.report.quality });
            const curOffset = h.first.manualDelayMs + h.first.compensationDelayMs - h.second.manualDelayMs - h.second.compensationDelayMs;
            const nextOffset = Math.max(-300, Math.min(300, Math.abs(state.report.delta) <= 3 ? curOffset : curOffset + state.report.delta));
            const nextA = { ...h.first, manualDelayMs: Math.max(0, Math.round(nextOffset)), compensationDelayMs: 0 };
            const nextB = { ...h.second, manualDelayMs: Math.max(0, Math.round(-nextOffset)), compensationDelayMs: 0 };
            await Promise.all([updateNativeOutput(nextA, nativeUrl), updateNativeOutput(nextB, nativeUrl)]);
            setStatus(
              Math.abs(state.report.delta) <= 3
                ? `Đã kiểm tra nhanh: lệch chỉ còn ${Math.abs(state.report.delta)} ms (giữ nguyên EQ).`
                : `Đã bù nhanh ${Math.abs(state.report.delta)} ms (giữ nguyên EQ). Hãy đo lại để xác nhận.`,
            );
          }
        }
      } catch {
        setSeen(false);
        if (activeRoundRef.current) {
          activeRoundRef.current = 0;
          setWaiting(false);
          void controlNativePlayback('stop', undefined, nativeUrl);
        }
      } finally {
        busyPoll = false;
      }
    }, 650);
    return () => window.clearInterval(id);
  }, [open, link, nativeUrl]);

  if (!open || pair.length !== 2) return null;

  const ingestRoomReport = (rep: RoomReportV3, pointIdx: number) => {
    setReports((prev) => {
      const next = [...prev];
      while (next.length < totalPositions) next.push(null);
      next[pointIdx] = { ...rep, positionIndex: pointIdx };
      const valid = next.filter((x): x is RoomReportV3 => x !== null);
      if (valid.length > 0) {
        const plan = buildRoomCalibrationPlan({
          roomName,
          endpointA: first.endpointId,
          endpointB: second.endpointId,
          nameA: first.customName || first.name,
          nameB: second.customName || second.name,
          sampleRateA: srA,
          sampleRateB: srB,
          reports: valid,
          bassMode,
          preferredBassOwnerId: bassOwnerId || first.endpointId,
          targetCurve,
          intensityPct,
          allowBoost,
          currentDelayAMs: first.manualDelayMs + first.compensationDelayMs,
          currentDelayBMs: second.manualDelayMs + second.compensationDelayMs,
          referenceVolumes: { [first.endpointId]: first.volume, [second.endpointId]: second.volume },
          channelRoles: { [first.endpointId]: first.channelRole, [second.endpointId]: second.channelRole },
          manualBaselineFingerprint,
        });
        setDraft(plan);
        setStatus(
          valid.length < totalPositions
            ? `Đã nhận điểm ${pointIdx + 1}/${totalPositions}. Mời đặt iPhone sang điểm tiếp theo rồi bấm “Phát nhịp đo”.`
            : `Hoàn tất ${valid.length}/${totalPositions} điểm đo! Kiểm tra biểu đồ dự kiến, nghe thử và bấm “Giữ cấu hình”.`,
        );
        if (valid.length < totalPositions) {
          const nextEmpty = next.findIndex((x) => x === null);
          if (nextEmpty >= 0) setActivePointIdx(nextEmpty);
        }
      }
      return next;
    });
  };
  pollHandlerRef.current = { ingest: ingestRoomReport, activePointIdx, first, second };

  const handleStartProbe = async (pointIdx = activePointIdx) => {
    setError('');
    if (muted || pair.some((s) => s.muted || s.volume <= 0)) {
      setError('Không tự bật tiếng loa bị mute hoặc âm lượng 0%. Hãy kiểm tra âm lượng trên hai loa trước.');
      return;
    }
    if (!link) {
      setError('Chưa có kết nối QR. Chuyển sang “Nhập bản thu trên PC” nếu Wi-Fi chặn LAN.');
      return;
    }
    setWaiting(true);
    try {
      if (!(await ensureOutputs())) {
        throw new Error('Cần cả hai đầu ra Windows WASAPI đang sẵn sàng.');
      }
      const isDelayOnly = mode === 'quick-delay';
      const probeRes = await selectNativeSource(
        {
          kind: 'test-tone',
          signalKind: isDelayOnly ? 'phone-delay' : 'phone-room-v3',
          durationSec: isDelayOnly ? 30 : SIGNAL_PLAN_V3.totalDurationSec,
          endpointA: first.endpointId,
          endpointB: second.endpointId,
        },
        nativeUrl,
      );
      if (!probeRes.ok) throw new Error(probeRes.error || 'Không phát được tín hiệu đo.');

      const armed = await phoneLocal<{ round: number; expiresAtMs?: number }>('arm', tokenRef.current, {
        mode: isDelayOnly ? 'delay' : 'v3-room',
        positionIndex: pointIdx,
        totalPositions,
        speakerA: (first.customName || first.name).slice(0, 40),
        speakerB: (second.customName || second.name).slice(0, 40),
        recordSec: isDelayOnly ? 9 : SIGNAL_PLAN_V3.recommendedRecordSec,
      });
      activeRoundRef.current = armed.round;
      if (armed.expiresAtMs) setExpiresAtMs(armed.expiresAtMs);
      setActivePointIdx(pointIdx);
      setStatus(
        isDelayOnly
          ? 'Thu 9 giây trên iPhone ngay khi nghe tiếng chirp…'
          : `Đang phát chuỗi đo điểm ${pointIdx + 1}/${totalPositions}. Thu trọn 20 giây trên iPhone.`,
      );
    } catch (e) {
      setWaiting(false);
      await controlNativePlayback('stop', undefined, nativeUrl);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleStopProbe = async () => {
    activeRoundRef.current = 0;
    setWaiting(false);
    await controlNativePlayback('stop', undefined, nativeUrl);
    setStatus('Đã dừng tín hiệu đo.');
  };

  const handleSwitchAdapter = async (idx: number) => {
    setAdapterIdx(idx);
    const chosenIp = link?.adapters?.[idx]?.ip;
    if (!chosenIp) return;
    try {
      const next = await phoneLocal<PhoneSessionLink>('open', '', { selectedIp: chosenIp });
      tokenRef.current = next.token;
      setLink(next);
      setExpiresAtMs(next.expiresAtMs ?? Date.now() + 5 * 60_000);
      setSeen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleRenew = async () => {
    if (!tokenRef.current) return;
    try {
      const r = await phoneLocal<{ expiresAtMs: number }>('renew', tokenRef.current);
      setExpiresAtMs(r.expiresAtMs);
      setStatus('Đã gia hạn phiên đo thêm 5 phút (tối đa 15 phút).');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleImportPcRecording = async (file: File) => {
    setError('');
    setStatus('Đang giải mã và phân tích bản thu cục bộ trên PC…');
    try {
      if (file.size > 90 * 1024 * 1024) throw new Error('Tệp vượt quá 90 MB.');
      const ctx = new OfflineAudioContext(1, 1, 48000);
      const buf = await ctx.decodeAudioData(await file.arrayBuffer());
      const chs: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c));
      const g = globalThis as unknown as {
        syncbeatExtractMono: (c: Float32Array[]) => Float32Array;
        syncbeatAnalyzeRoomV3: (s: Float32Array, r: number, o?: { positionIndex?: number }) => RoomReportV3;
      };
      const mono = g.syncbeatExtractMono(chs);
      const rep = g.syncbeatAnalyzeRoomV3(mono, buf.sampleRate, { positionIndex: activePointIdx });
      ingestRoomReport(rep, activePointIdx);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không đọc được tệp âm thanh trên PC.');
    }
  };

  const toggleDraftLayer = (layer: keyof RoomProfileV3['layerBypass']) => {
    if (!draft) return;
    const next: RoomProfileV3 = {
      ...draft,
      layerBypass: { ...draft.layerBypass, [layer]: !draft.layerBypass[layer] },
    };
    setDraft(next);
    void applyNativeV3Dsp(buildNativeV3DspPayload(next), nativeUrl);
  };

  const recomputeDraft = () => {
    const valid = reports.filter((x): x is RoomReportV3 => x !== null);
    if (valid.length === 0) return;
    const plan = buildRoomCalibrationPlan({
      roomName,
      endpointA: first.endpointId,
      endpointB: second.endpointId,
      nameA: first.customName || first.name,
      nameB: second.customName || second.name,
      sampleRateA: srA,
      sampleRateB: srB,
      reports: valid,
      bassMode,
      preferredBassOwnerId: bassOwnerId || first.endpointId,
      targetCurve,
      intensityPct,
      allowBoost,
      currentDelayAMs: first.manualDelayMs + first.compensationDelayMs,
      currentDelayBMs: second.manualDelayMs + second.compensationDelayMs,
      referenceVolumes: { [first.endpointId]: first.volume, [second.endpointId]: second.volume },
      channelRoles: { [first.endpointId]: first.channelRole, [second.endpointId]: second.channelRole },
      manualBaselineFingerprint,
    });
    setDraft(plan);
    void applyNativeV3Dsp(buildNativeV3DspPayload(plan), nativeUrl);
  };

  const handleTogglePreview = async () => {
    if (!draft) return;
    const nextBypass = !previewBypass;
    setPreviewBypass(nextBypass);
    const previewCfg = nextBypass
      ? { ...draft, layerBypass: { trim: true, bass: true, autoEq: true, roomEq: true } }
      : draft;
    await applyNativeV3Dsp(buildNativeV3DspPayload(previewCfg), nativeUrl);
    await Promise.all([
      updateNativeOutput({ ...first, manualDelayMs: nextBypass ? first.manualDelayMs : draft.delayAMs, compensationDelayMs: 0 }, nativeUrl),
      updateNativeOutput({ ...second, manualDelayMs: nextBypass ? second.manualDelayMs : draft.delayBMs, compensationDelayMs: 0 }, nativeUrl),
    ]);
  };

  const handleSave = async () => {
    if (!draft) return;
    savingRef.current = true;
    await applyNativeV3Dsp(buildNativeV3DspPayload(draft), nativeUrl);
    await Promise.all([
      updateNativeOutput({ ...first, manualDelayMs: draft.delayAMs, compensationDelayMs: 0 }, nativeUrl),
      updateNativeOutput({ ...second, manualDelayMs: draft.delayBMs, compensationDelayMs: 0 }, nativeUrl),
    ]);
    onSaveProfile({ ...draft, roomName: roomName.trim() || 'Phòng nghe chính', updatedAt: Date.now() });
    onClose();
  };

  const handleRevert = async () => {
    savingRef.current = false;
    await restoreNativeCalibrationSnapshot(nativeUrl);
    onClose();
  };

  const handleCkeyReview = async () => {
    if (!draft || !ckeyModel.trim() || !ckeyKey.trim()) return;
    setCkeyText('Đang gửi số liệu ẩn danh tới CKEY…');
    try {
      // Strictly metrics-only payload (no endpointIds, no names, no audio, no paths)
      const metricsOnly = {
        relativeDeltaMs: draft.relativeDeltaMs,
        levelDiffDb: draft.levelTrim.measuredDiffDb,
        levelReliable: draft.levelTrim.reliable,
        confidence: draft.confidence,
        points: draft.reports.length,
        autoEqBandsA: draft.autoEqA.bands.length,
        autoEqBandsB: draft.autoEqB.bands.length,
        roomEqBands: draft.roomEq.bands.length,
        roomEqBypassed: draft.layerBypass.roomEq,
      };
      const res = await fetch('https://api.xah.io/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { Authorization: 'Bearer ' + ckeyKey.trim(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: ckeyModel.trim(),
          messages: [{
            role: 'user',
            content: 'Đánh giá ngắn gọn bằng tiếng Việt độ tin cậy kết quả cân phòng sau đây. Không đoán tên loa hay kích thước phòng. ' + JSON.stringify(metricsOnly),
          }],
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error();
      const text = (await res.json()).choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error();
      setCkeyText(text.slice(0, 800));
    } catch {
      setCkeyText('Không gọi được CKEY (kiểm tra key, model hoặc CORS). DSP cục bộ vẫn hoạt động đầy đủ.');
    } finally {
      setCkeyKey('');
    }
  };

  const remainSec = expiresAtMs ? Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)) : 0;
  const badge = getBadgeInfo(draft?.verification ?? 'unmeasured');

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-cal-title"
    >
      <div className="w-full max-w-4xl max-h-[94vh] rounded-2xl bg-[#12161C] border border-white/10 shadow-2xl flex flex-col overflow-hidden text-[#F4F4F6]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-white/10 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 id="room-cal-title" className="text-base sm:text-lg font-semibold truncate">
                Cân phòng bằng iPhone · v3.0
              </h2>
              <span className={`px-2 py-0.5 text-[11px] font-medium rounded-full border whitespace-nowrap ${badge.cls}`}>
                {badge.text}
              </span>
            </div>
            <p className="text-xs text-[#9AA3B2] truncate mt-0.5">
              A: {first.customName || first.name} ({Math.round(srA / 100) / 10} kHz) · B: {second.customName || second.name} ({Math.round(srB / 100) / 10} kHz)
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenEarAb}
              disabled={waiting}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/8 hover:bg-white/14 disabled:opacity-40 whitespace-nowrap"
            >
              Về A/B bằng tai
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={waiting}
              aria-label="Đóng cửa sổ cân phòng"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#AEB6C2] hover:text-white hover:bg-white/10 disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 px-5 py-2.5 border-b border-white/8 bg-[#0D1015] shrink-0">
          {([
            ['multi-room', 'Cân phòng (3–5 điểm)'],
            ['quick-room', 'Đo nhanh (Tại chỗ ngồi)'],
            ['quick-delay', 'Kiểm tra nhanh (Giữ EQ)'],
            ['import-pc', 'Nhập bản thu trên PC'],
          ] as Array<[ModalMode, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              disabled={waiting}
              onClick={() => setMode(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                mode === id ? 'bg-[#E89A3C] text-[#0D1014]' : 'text-[#AEB6C2] hover:bg-white/8'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto studio-scroll p-5 space-y-5">
          {/* Top Row: QR or PC Import + Options */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-7 rounded-xl bg-[#0D1015] border border-white/8 p-4 space-y-3">
              {mode === 'import-pc' ? (
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold">Nhập bản thu M4A / WAV / MP3 trực tiếp trên PC</h3>
                  <p className="text-xs text-[#9AA3B2] leading-relaxed">
                    Dùng khi Wi-Fi khách hoặc client isolation chặn iPhone truy cập PC. Ghi âm 20 giây chuỗi thử bằng iPhone (Ghi âm → Chia sẻ), chép sang PC rồi chọn tệp dưới đây. Không tải tệp lên mạng.
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*,video/*,.m4a,.wav,.mp3"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportPcRecording(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#E89A3C] text-[#0D1014] text-xs font-semibold hover:bg-[#F0A94F]"
                  >
                    <Upload className="w-4 h-4" />
                    Chọn bản thu để phân tích cục bộ
                  </button>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row gap-4 items-start">
                  {link?.urls?.[adapterIdx] ? (
                    <div className="bg-white p-2 rounded-xl shrink-0">
                      <QRCodeSVG value={link.urls[adapterIdx]} size={132} level="M" marginSize={3} />
                    </div>
                  ) : (
                    <div className="w-[148px] h-[148px] rounded-xl bg-white/5 border border-dashed border-white/15 flex items-center justify-center text-xs text-center text-[#9AA3B2] p-3 shrink-0">
                      Chưa có QR LAN
                    </div>
                  )}
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-xs font-semibold ${seen ? 'text-[#34D399]' : 'text-[#FFD08D]'}`}>
                        {seen ? 'Đã kết nối iPhone' : 'Chờ quét QR'}
                      </span>
                      {expiresAtMs && (
                        <span className="text-[11px] font-mono text-[#9AA3B2]">
                          Còn {Math.floor(remainSec / 60)}:{String(remainSec % 60).padStart(2, '0')}
                        </span>
                      )}
                      {link && (
                        <button type="button" onClick={handleRenew} className="text-[11px] text-[#E89A3C] hover:underline">
                          Gia hạn
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-[#D2D6DC] leading-relaxed" role="status">{status}</p>
                    {link?.adapters && link.adapters.length > 1 && (
                      <label className="block text-[11px] text-[#9AA3B2]">
                        Card mạng (chọn Wi-Fi nội bộ, tránh VPN/WSL):
                        <select
                          className="mt-1 w-full bg-[#151A22] border border-white/10 rounded-lg px-2 py-1 text-xs text-white"
                          value={adapterIdx}
                          onChange={(e) => void handleSwitchAdapter(Number(e.target.value))}
                        >
                          {link.adapters.map((a, i) => (
                            <option key={a.ip} value={i}>{a.name} · {a.ip}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <p className="text-[11px] text-[#8D96A5]">
                      HTTP nội bộ không mã hóa — chỉ dùng trên Wi-Fi nhà riêng. Nếu lỗi: kiểm tra cùng subnet, tắt cách ly AP hoặc dùng tab “Nhập bản thu trên PC”.
                    </p>
                  </div>
                </div>
              )}

              {/* Point pills & Play Probe button */}
              {mode !== 'quick-delay' && mode !== 'import-pc' && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Array.from({ length: totalPositions }).map((_, i) => {
                      const done = Boolean(reports[i]);
                      return (
                        <button
                          key={i}
                          type="button"
                          disabled={waiting}
                          onClick={() => setActivePointIdx(i)}
                          className={`px-2.5 py-1 rounded-lg text-xs border ${
                            activePointIdx === i
                              ? 'border-[#E89A3C] bg-[#E89A3C]/15 text-[#FFD08D]'
                              : done
                                ? 'border-[#34D399]/40 bg-[#34D399]/10 text-[#34D399]'
                                : 'border-white/10 text-[#9AA3B2]'
                          }`}
                        >
                          {i === 0 ? 'Giữa' : `Điểm ${i + 1}`}{done ? ' ✓' : ''}
                        </button>
                      );
                    })}
                    {mode === 'multi-room' && (
                      <select
                        aria-label="Số điểm đo"
                        value={targetPoints}
                        disabled={waiting}
                        onChange={(e) => setTargetPoints(Number(e.target.value))}
                        className="bg-[#151A22] border border-white/10 rounded-lg px-2 py-1 text-xs text-[#D2D6DC]"
                      >
                        <option value={3}>3 điểm</option>
                        <option value={5}>5 điểm</option>
                      </select>
                    )}
                  </div>
                </div>
              )}

              {mode !== 'import-pc' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!waiting ? (
                    <button
                      type="button"
                      disabled={!seen}
                      onClick={() => void handleStartProbe(activePointIdx)}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#E89A3C] text-[#0D1014] hover:bg-[#F0A94F] disabled:opacity-40"
                    >
                      {mode === 'quick-delay'
                        ? 'Phát chirp kiểm tra nhanh'
                        : reports[activePointIdx]
                          ? `Đo lại điểm ${activePointIdx + 1}`
                          : `Phát nhịp đo điểm ${activePointIdx + 1}/${totalPositions}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStopProbe()}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-red-500/20 text-red-300 border border-red-500/35"
                    >
                      Dừng phát ngay
                    </button>
                  )}
                  <span className="text-[11px] text-[#9AA3B2]">
                    Giảm nhỏ âm lượng vật lý trước khi bấm phát.
                  </span>
                </div>
              )}

              {error && (
                <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-200">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            {/* Right: DSP Target & Bass Preferences */}
            <div className="md:col-span-5 rounded-xl bg-[#0D1015] border border-white/8 p-4 space-y-3 text-xs">
              <label className="block">
                <span className="text-[#9AA3B2]">Tên phòng lưu cấu hình</span>
                <input
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  className="mt-1 w-full rounded-lg bg-[#151A22] border border-white/10 px-3 py-1.5 text-white"
                  placeholder="Phòng nghe chính"
                />
              </label>

              <div>
                <span className="text-[#9AA3B2] block mb-1">Phân bổ bass</span>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['full-range', 'Toàn dải'],
                    ['sony-bass', 'Sony giữ bass'],
                    ['custom', 'Tùy chỉnh'],
                  ] as Array<[BassModeId, string]>).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setBassMode(id)}
                      className={`py-1.5 rounded-lg border text-[11px] font-medium ${
                        bassMode === id ? 'border-[#E89A3C] bg-[#E89A3C]/15 text-[#FFD08D]' : 'border-white/10 text-[#9AA3B2]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {bassMode !== 'full-range' && (
                  <select
                    aria-label="Chọn loa giữ bass"
                    value={bassOwnerId}
                    onChange={(e) => setBassOwnerId(e.target.value)}
                    className="mt-1.5 w-full rounded-lg bg-[#151A22] border border-white/10 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value={first.endpointId}>Loa giữ bass: {first.customName || first.name}</option>
                    <option value={second.endpointId}>Loa giữ bass: {second.customName || second.name}</option>
                  </select>
                )}
              </div>

              <div>
                <span className="text-[#9AA3B2] block mb-1">Đường mục tiêu Auto EQ</span>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['natural', 'Tự nhiên'],
                    ['warm', 'Ấm nhẹ'],
                    ['vocal', 'Rõ lời'],
                  ] as Array<[TargetCurveId, string]>).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTargetCurve(id)}
                      className={`py-1.5 rounded-lg border text-[11px] font-medium ${
                        targetCurve === id ? 'border-[#E89A3C] bg-[#E89A3C]/15 text-[#FFD08D]' : 'border-white/10 text-[#9AA3B2]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <div className="flex justify-between text-[#9AA3B2]">
                  <span>Cường độ chỉnh tự động</span>
                  <span className="font-mono text-white">{intensityPct}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={intensityPct}
                  onChange={(e) => setIntensityPct(Number(e.target.value))}
                  className="w-full accent-[#E89A3C] mt-1"
                />
              </label>

              <label className="flex items-center gap-2 text-[#AEB6C2] cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowBoost}
                  onChange={(e) => setAllowBoost(e.target.checked)}
                  className="accent-[#E89A3C]"
                />
                <span>Cho phép nâng nhẹ (≤ +2 dB, mặc định tắt)</span>
              </label>

              {reports.some(Boolean) && (
                <button
                  type="button"
                  onClick={recomputeDraft}
                  className="w-full py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium"
                >
                  Tính lại theo tùy chọn mới
                </button>
              )}
            </div>
          </div>

          {quickDelayResult && mode === 'quick-delay' && (
            <div className="rounded-xl bg-[#34D399]/10 border border-[#34D399]/30 p-3 flex items-center gap-2 text-xs text-[#D1FAE5]">
              <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              <span>
                Kiểm tra nhanh xong: lệch {quickDelayResult.delta} ms · tương quan {quickDelayResult.quality}%. Cấu hình EQ và bass được giữ nguyên.
              </span>
            </div>
          )}

          {/* 4 Summary Cards + Chart */}
          {draft && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {/* Card 1: Khớp nhịp */}
                <div className="rounded-xl bg-[#0D1015] border border-white/10 p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Khớp nhịp</span>
                    <span className="text-[11px] font-mono text-[#E89A3C]">{draft.confidence}% tin cậy</span>
                  </div>
                  <p className="text-sm font-mono font-semibold text-white">
                    A +{draft.delayAMs} ms · B +{draft.delayBMs} ms
                  </p>
                  <p className="text-[11px] text-[#9AA3B2]">Bù loa đến sớm theo đúng endpointId (không cộng dồn).</p>
                </div>

                {/* Card 2: Cân âm lượng */}
                <div className="rounded-xl bg-[#0D1015] border border-white/10 p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Cân âm lượng</span>
                    <button
                      type="button"
                      onClick={() => toggleDraftLayer('trim')}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20"
                    >
                      {draft.layerBypass.trim ? 'Đang tắt' : 'Bật'}
                    </button>
                  </div>
                  <p className="text-sm font-mono font-semibold text-white">
                    A {draft.levelTrim.trimADb} dB · B {draft.levelTrim.trimBDb} dB
                  </p>
                  <p className="text-[11px] text-[#9AA3B2]">
                    {draft.levelTrim.reliable ? 'Chỉ giảm loa lớn (giữ nguyên thanh âm lượng).' : (draft.levelTrim.warning ?? 'Nghi AGC — đã tắt cân tự động.')}
                  </p>
                </div>

                {/* Card 3: Bass Sony */}
                <div className="rounded-xl bg-[#0D1015] border border-white/10 p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Bass Sony</span>
                    <button
                      type="button"
                      onClick={() => toggleDraftLayer('bass')}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20"
                    >
                      {draft.layerBypass.bass ? 'Đang tắt' : 'Bật'}
                    </button>
                  </div>
                  <p className="text-sm font-semibold text-white">
                    {draft.bassPlan.bypass || draft.layerBypass.bass ? 'Hai loa toàn dải' : `${draft.bassPlan.shelfCutDb} dB @ ${draft.bassPlan.cutoffHz} Hz`}
                  </p>
                  <p className="text-[11px] text-[#9AA3B2] line-clamp-2">{draft.bassPlan.reason}</p>
                </div>

                {/* Card 4: Cân phòng */}
                <div className="rounded-xl bg-[#0D1015] border border-white/10 p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Cân phòng</span>
                    <button
                      type="button"
                      onClick={() => toggleDraftLayer('roomEq')}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20"
                    >
                      {draft.layerBypass.roomEq ? 'Bypass' : 'Bật'}
                    </button>
                  </div>
                  <p className="text-sm font-mono font-semibold text-white">
                    {draft.roomEq.bands.length} filter · {draft.autoEqA.bands.length + draft.autoEqB.bands.length} AutoEQ
                  </p>
                  <p className="text-[11px] text-[#9AA3B2]">
                    {draft.reports.length < 2 ? '1 điểm (giới hạn −3 dB).' : `${draft.reports.length} điểm (cắt đỉnh chung).`}
                  </p>
                </div>
              </div>

              <RoomResponseChart
                bandsHz={draft.bandsHz}
                measuredA={draft.measuredA}
                measuredB={draft.measuredB}
                measuredSum={draft.measuredSum}
                predictedSum={draft.predictedSum}
                remeasuredSum={draft.remeasuredSum}
                nameA={draft.nameA}
                nameB={draft.nameB}
              />

              {draft.notes.length > 0 && (
                <ul className="rounded-xl bg-[#0D1015] border border-white/8 p-3 text-xs text-[#AEB6C2] space-y-1 list-disc list-inside">
                  {draft.notes.map((n, i) => <li key={i}>{n}</li>)}
                </ul>
              )}

              {/* Optional CKEY review */}
              <details className="rounded-xl bg-[#0D1015] border border-white/8 p-3 text-xs">
                <summary className="cursor-pointer font-medium text-[#FFD08D]">
                  AI CKEY đánh giá số liệu (tùy chọn, không bắt buộc)
                </summary>
                <p className="text-[#9AA3B2] mt-2">
                  Chỉ gửi số đo ẩn danh (độ lệch, chênh mức, số filter) tới <code>api.xah.io</code> khi bạn bấm. Có thể phát sinh phí API. Khóa chỉ dùng một lần trong RAM và tự xóa sau khi gọi.
                </p>
                <div className="flex flex-wrap gap-2 mt-2">
                  <input
                    className="flex-1 min-w-[140px] rounded-lg bg-[#151A22] border border-white/10 px-2.5 py-1.5"
                    placeholder="Tên model CKEY"
                    value={ckeyModel}
                    onChange={(e) => setCkeyModel(e.target.value)}
                  />
                  <input
                    type="password"
                    autoComplete="off"
                    className="flex-1 min-w-[140px] rounded-lg bg-[#151A22] border border-white/10 px-2.5 py-1.5"
                    placeholder="API key (không lưu)"
                    value={ckeyKey}
                    onChange={(e) => setCkeyKey(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!ckeyModel.trim() || !ckeyKey.trim()}
                    onClick={() => void handleCkeyReview()}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40"
                  >
                    Đánh giá
                  </button>
                </div>
                {ckeyText && <p className="mt-2 text-[#D2D6DC] leading-relaxed">{ckeyText}</p>}
              </details>
            </div>
          )}
        </div>

        {/* Sticky Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-white/10 bg-[#0D1015] shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRevert()}
              disabled={waiting}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/15 disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Hoàn tác
            </button>
            {draft && (
              <button
                type="button"
                onClick={() => void handleTogglePreview()}
                className="px-3 py-2 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/15"
              >
                {previewBypass ? 'Nghe: Gốc (B)' : 'Nghe: Đã cân (A)'}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={waiting || !draft}
              onClick={() => void handleSave()}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#E89A3C] text-[#0D1014] hover:bg-[#F0A94F] disabled:opacity-40"
            >
              Giữ cấu hình
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
