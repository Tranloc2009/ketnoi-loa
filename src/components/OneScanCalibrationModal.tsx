import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  FolderOpen,
  Mic,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import type { NativeDiagnosticsSnapshot, SpeakerConfig } from '../types/syncbeat';
import {
  buildRoomCalibrationPlan,
  evaluateVerificationAndSelectBest,
  type RoomProfileV3,
  type TargetCurveId,
  type VerificationOutcome,
} from '../audio/v3DspPlanner';
import { SIGNAL_PLAN_V3, type RoomReportV3 } from '../audio/v3SignalPlan';
import {
  buildNativeV3DspPayload,
  loadPreviousRoomProfileV3,
} from '../audio/roomProfileStore';
import {
  applyNativeV3Dsp,
  captureNativeCalibrationSnapshot,
  controlNativePlayback,
  requestCkeyPlacementAdvice,
  restoreNativeCalibrationSnapshot,
  selectNativeSource,
  updateNativeOutput,
  type NativeCkeyModelInfo,
  type NativeCkeyStatus,
  type NativePlacementAdvice,
} from '../audio/nativeBridge';
import {
  checkRelayHealth,
  createRelaySession,
  RelayPcClient,
  resolveConfiguredRelayUrl,
  type CalibrationPhase,
  type RelaySessionInfo,
} from '../audio/v31RelayClient';
import {
  buildSanitizedAdvisorMetrics,
  DEFAULT_ROOM_LAYOUT,
  validatePlacementAdvice,
} from '../audio/placementAdvisor';
import { RoomResponseChart } from './RoomResponseChart';
import { PlacementAdvicePanel } from './PlacementAdvicePanel';
import '../../public/phone-signal.js';

interface OneScanCalibrationModalProps {
  open: boolean;
  initialView?: 'calibrate' | 'results' | 'placement';
  pair: SpeakerConfig[];
  nativeUrl: string;
  diagnostics: NativeDiagnosticsSnapshot | null;
  existingProfile: RoomProfileV3 | null;
  manualBaselineFingerprint: string;
  muted: boolean;
  ckeyStatus: NativeCkeyStatus | null;
  ckeyModels: NativeCkeyModelInfo[];
  ensureOutputs: () => Promise<boolean>;
  onSaveProfile: (profile: RoomProfileV3) => void;
  onRestorePreviousProfile: (prev: RoomProfileV3 | null) => Promise<void>;
  onOpenEarAb: () => void;
  onOpenSettings: () => void;
  onMeasuringChange?: (measuring: boolean) => void;
  onClose: (returnedToMusic: boolean) => void;
}

interface LanSessionLink {
  token: string;
  urls: string[];
  expiresAtMs?: number;
  adapters?: Array<{ ip: string; name: string }>;
}

const QUICK_PRESETS: Array<{ id: TargetCurveId; label: string; desc: string }> = [
  { id: 'natural', label: 'Tự nhiên', desc: 'Cân bằng, nghe lâu không mệt tai' },
  { id: 'deep-bass', label: 'Bass sâu', desc: 'Tăng ấm dải trầm Sony, giữ headroom an toàn' },
  { id: 'vocal', label: 'Rõ lời', desc: 'Làm nổi giọng hát, gọn tiếng ù phòng' },
];

const PROBE_DURATION_SEC = SIGNAL_PLAN_V3.totalDurationSec; // 17.8s

async function phoneLanApi<T = Record<string, unknown>>(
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
    throw new Error('Không mở được phiên QR LAN nội bộ. Hãy chạy SYNCBEAT qua bản Windows.');
  }
  if (action === 'close') return {} as T;
  return res.json() as Promise<T>;
}

function segmentNameForElapsed(sec: number, nameA: string, nameB: string): string {
  if (sec < 1.2) return 'Đang đo tiếng nền phòng…';
  if (sec < 6.0) return 'Đang đồng bộ thời gian hai loa…';
  if (sec < 10.6) return `Đang cân mức ${nameA} & ${nameB}…`;
  if (sec < 13.0) return `Đang quét đáp tuyến ${nameA}…`;
  if (sec < 15.4) return `Đang quét đáp tuyến ${nameB}…`;
  return 'Đang quét đáp tuyến tổng hai loa…';
}

function pickPreferredBassOwner(first: SpeakerConfig, second: SpeakerConfig): string {
  const nameA = (first.customName || first.name).toLowerCase();
  const nameB = (second.customName || second.name).toLowerCase();
  if (nameB.includes('sony') && !nameA.includes('sony')) return second.endpointId;
  return first.endpointId;
}

export function OneScanCalibrationModal({
  open,
  initialView = 'calibrate',
  pair,
  nativeUrl,
  diagnostics,
  existingProfile,
  manualBaselineFingerprint,
  muted,
  ckeyStatus,
  ckeyModels,
  ensureOutputs,
  onSaveProfile,
  onRestorePreviousProfile,
  onOpenEarAb,
  onOpenSettings,
  onMeasuringChange,
  onClose,
}: OneScanCalibrationModalProps) {
  const [first, second] = pair;
  const nameA = first ? (first.customName || first.name).replace(' (Demo)', '') : 'Loa A';
  const nameB = second ? (second.customName || second.name).replace(' (Demo)', '') : 'Loa B';

  const [transportMode, setTransportMode] = useState<'checking' | 'live-https' | 'lan-file'>('checking');
  const [relayReason, setRelayReason] = useState<string>('');
  const [phase, setPhase] = useState<CalibrationPhase>(
    initialView !== 'calibrate' && existingProfile ? 'COMMITTED' : 'PAIRING',
  );
  const [statusLine, setStatusLine] = useState('Đang chuẩn bị mã QR một lần…');
  const [warningLine, setWarningLine] = useState<string | null>(null);
  const [errorLine, setErrorLine] = useState<string | null>(null);

  // Live HTTPS/WSS Relay state
  const [relaySession, setRelaySession] = useState<RelaySessionInfo | null>(null);
  const [relayLatencyMs, setRelayLatencyMs] = useState<number | null>(null);
  const [phoneConnected, setPhoneConnected] = useState(false);
  const [micLevel, setMicLevel] = useState({ rms: 0, peak: 0 });
  const [countdownSec, setCountdownSec] = useState(3);
  const [roundElapsedSec, setRoundElapsedSec] = useState(0);
  const [activeRoundStage, setActiveRoundStage] = useState<'baseline' | 'verify'>('baseline');

  // LAN Fallback state ("Chế độ nhập bản thu")
  const [lanLink, setLanLink] = useState<LanSessionLink | null>(null);
  const [lanAdapterIdx, setLanAdapterIdx] = useState(0);
  const [lanProbePlaying, setLanProbePlaying] = useState(false);
  const lanRoundRef = useRef(0);
  const [lanCountdown, setLanCountdown] = useState(0);
  const [lanWaitingReport, setLanWaitingReport] = useState(false);
  const [lanStage, setLanStage] = useState<'baseline' | 'verify'>('baseline');

  // Measurement & Profile state
  const [baselineReports, setBaselineReports] = useState<RoomReportV3[]>(existingProfile?.reports ?? []);
  const [activeProfile, setActiveProfile] = useState<RoomProfileV3 | null>(existingProfile);
  const [verifyOutcome, setVerifyOutcome] = useState<VerificationOutcome | null>(null);
  const [showChart, setShowChart] = useState(false);
  const [showPlacement, setShowPlacement] = useState(initialView === 'placement');
  const [abListeningBefore, setAbListeningBefore] = useState(false);
  const [aiAdvice, setAiAdvice] = useState<NativePlacementAdvice | null>(null);
  const [multiPointMode, setMultiPointMode] = useState(false);

  // Mutable refs for async WSS callbacks without stale closures
  const relayClientRef = useRef<RelayPcClient | null>(null);
  const lanLinkRef = useRef<LanSessionLink | null>(null);
  const sessionGenRef = useRef(0);
  const micReadyHandledRef = useRef(false);
  const snapshotCapturedRef = useRef<boolean>(false);
  const roundIdRef = useRef(0);
  const revisionRef = useRef(1);
  const retryCountRef = useRef(0);
  const activeStageRef = useRef<'baseline' | 'verify'>('baseline');
  const candidateRef = useRef<RoomProfileV3 | null>(null);
  const baselineReportsRef = useRef<RoomReportV3[]>(existingProfile?.reports ?? []);
  const beforeLimiterHitsRef = useRef(0);
  const diagnosticsRef = useRef(diagnostics);
  diagnosticsRef.current = diagnostics;
  const abortedRef = useRef(false);
  const probeTimerRef = useRef<number | null>(null);
  const tickTimerRef = useRef<number | null>(null);
  const watchdogTimerRef = useRef<number | null>(null);
  const recordingStartTimerRef = useRef<number | null>(null);
  const autoAdviseSentForProfileRef = useRef<number | null>(null);
  const pcFileInputRef = useRef<HTMLInputElement | null>(null);

  const previousSavedProfile = useMemo(
    () => (first && second ? loadPreviousRoomProfileV3(first.endpointId, second.endpointId) : null),
    [first, second, activeProfile?.updatedAt],
  );

  // Notify parent when actively measuring so 3D stage throttles cleanly
  const isActivelyMeasuring =
    phase === 'COUNTDOWN' ||
    phase === 'MEASURING' ||
    phase === 'COMPUTING' ||
    phase === 'PREVIEW' ||
    phase === 'VERIFYING' ||
    lanProbePlaying;

  useEffect(() => {
    onMeasuringChange?.(open && isActivelyMeasuring);
    return () => onMeasuringChange?.(false);
  }, [open, isActivelyMeasuring, onMeasuringChange]);

  const clearTimers = useCallback(() => {
    if (probeTimerRef.current) { window.clearTimeout(probeTimerRef.current); probeTimerRef.current = null; }
    if (tickTimerRef.current) { window.clearInterval(tickTimerRef.current); tickTimerRef.current = null; }
    if (watchdogTimerRef.current) { window.clearTimeout(watchdogTimerRef.current); watchdogTimerRef.current = null; }
    if (recordingStartTimerRef.current) { window.clearTimeout(recordingStartTimerRef.current); recordingStartTimerRef.current = null; }
  }, []);

  const totalLimiterHits = useCallback(() => {
    const snap = diagnosticsRef.current;
    if (!snap) return 0;
    return snap.branches.reduce((sum, b) => sum + (b.limiterHitCount ?? 0), 0);
  }, []);

  const buildCandidateFromReports = useCallback(
    (reportsList: RoomReportV3[], targetCurve: TargetCurveId): RoomProfileV3 => {
      const bA = diagnosticsRef.current?.branches.find((b) => b.endpointId === first.endpointId);
      const bB = diagnosticsRef.current?.branches.find((b) => b.endpointId === second.endpointId);
      const bassOwner = pickPreferredBassOwner(first, second);
      return buildRoomCalibrationPlan({
        roomName: existingProfile?.roomName ?? 'Phòng nghe chính',
        endpointA: first.endpointId,
        endpointB: second.endpointId,
        nameA,
        nameB,
        sampleRateA: bA?.sampleRateHz || 48000,
        sampleRateB: bB?.sampleRateHz || 44100,
        reports: reportsList,
        bassMode: 'sony-bass',
        preferredBassOwnerId: bassOwner,
        targetCurve,
        intensityPct: 85,
        allowBoost: false,
        currentDelayAMs: Math.round(first.manualDelayMs + first.compensationDelayMs),
        currentDelayBMs: Math.round(second.manualDelayMs + second.compensationDelayMs),
        referenceVolumes: { [first.endpointId]: first.volume, [second.endpointId]: second.volume },
        channelRoles: { [first.endpointId]: first.channelRole, [second.endpointId]: second.channelRole },
        manualBaselineFingerprint,
      });
    },
    [first, second, nameA, nameB, existingProfile?.roomName, manualBaselineFingerprint],
  );

  const applyProfileToNative = useCallback(
    async (profile: RoomProfileV3, bypassAll = false) => {
      const okA = await updateNativeOutput(
        { ...first, manualDelayMs: bypassAll ? first.manualDelayMs : profile.delayAMs, compensationDelayMs: 0 },
        nativeUrl,
      );
      const okB = await updateNativeOutput(
        { ...second, manualDelayMs: bypassAll ? second.manualDelayMs : profile.delayBMs, compensationDelayMs: 0 },
        nativeUrl,
      );
      if (!okA || !okB) throw new Error('Mất kết nối một loa khi áp cấu hình DSP.');
      const payload = buildNativeV3DspPayload(
        bypassAll
          ? { ...profile, layerBypass: { trim: true, bass: true, autoEq: true, roomEq: true } }
          : profile,
      );
      const ok = await applyNativeV3Dsp(payload, nativeUrl);
      if (!ok) throw new Error('Native Engine từ chối áp cấu hình DSP v3.1.');
    },
    [first, second, nativeUrl],
  );

  const restoreRollbackIfNeeded = useCallback(async () => {
    await controlNativePlayback('stop', undefined, nativeUrl);
    if (snapshotCapturedRef.current) {
      await restoreNativeCalibrationSnapshot(nativeUrl);
      snapshotCapturedRef.current = false;
    }
    await updateNativeOutput(first, nativeUrl);
    await updateNativeOutput(second, nativeUrl);
  }, [first, second, nativeUrl]);

  // Trigger optional one-shot CKEY placement advice ONLY if user opted in
  const maybeTriggerAutoCkeyAdvice = useCallback(
    async (profile: RoomProfileV3) => {
      if (!ckeyStatus?.configured || !ckeyStatus.autoAdviseEnabled) return;
      if (autoAdviseSentForProfileRef.current === profile.updatedAt) return;
      autoAdviseSentForProfileRef.current = profile.updatedAt;
      try {
        const metrics = buildSanitizedAdvisorMetrics(profile);
        const res = await requestCkeyPlacementAdvice(
          {
            metrics: { ...metrics },
            layout: { ...DEFAULT_ROOM_LAYOUT },
            includePhoto: false,
            photoDataUrl: null,
            model: ckeyStatus.model || undefined,
          },
          nativeUrl,
        );
        if (res?.ok && res.advice) {
          const valid = validatePlacementAdvice(res.advice);
          if (valid) setAiAdvice(valid);
        }
      } catch {
        // Silent fallback — PlacementAdvicePanel uses deterministic local advice automatically
      }
    },
    [ckeyStatus, nativeUrl],
  );

  // Execute one live round (Baseline or Verify) via WSS Relay
  const startLiveRound = useCallback(
    async (stage: 'baseline' | 'verify', positionIndex = 0) => {
      if (abortedRef.current) return;
      const client = relayClientRef.current;
      if (!client) return;

      clearTimers();
      activeStageRef.current = stage;
      setActiveRoundStage(stage);
      roundIdRef.current += 1;
      const myRoundId = roundIdRef.current;
      setRoundElapsedSec(0);
      setPhase(stage === 'baseline' ? 'MEASURING' : 'VERIFYING');
      setStatusLine(
        stage === 'baseline'
          ? `Lượt 1/2 · Đang đo gốc hai loa (~${Math.ceil(PROBE_DURATION_SEC)}s)…`
          : `Lượt 2/2 · Đang đo kiểm chứng qua cấu hình mới (~${Math.ceil(PROBE_DURATION_SEC)}s)…`,
      );

      client.send('probe_start', myRoundId, revisionRef.current, {
        phase: stage,
        durationSec: PROBE_DURATION_SEC,
        positionIndex,
      });

      // Recording-start guard: if iPhone doesn't confirm recording_started within 10s, fail safely (never emit blind probe!)
      recordingStartTimerRef.current = window.setTimeout(() => {
        if (abortedRef.current || roundIdRef.current !== myRoundId) return;
        void (async () => {
          clearTimers();
          await restoreRollbackIfNeeded();
          setErrorLine('iPhone chưa bắt đầu thu âm. Giữ màn hình Safari sáng, cấp quyền micro rồi thử lại.');
          setPhase('ERROR');
          relayClientRef.current?.send('session_state', myRoundId, revisionRef.current, {
            state: 'ROLLBACK',
            messageVi: 'iPhone chưa xác nhận bắt đầu thu — đã dừng an toàn.',
          });
        })();
      }, 10000);

      // Watchdog: if phone doesn't acknowledge or finish within 42s, fail safely
      watchdogTimerRef.current = window.setTimeout(() => {
        if (abortedRef.current || roundIdRef.current !== myRoundId) return;
        void (async () => {
          await restoreRollbackIfNeeded();
          setErrorLine('Quá thời gian phản hồi từ iPhone. Đã giữ cấu hình an toàn.');
          setPhase('ERROR');
          relayClientRef.current?.send('session_state', myRoundId, revisionRef.current, {
            state: 'ROLLBACK',
            messageVi: 'Quá thời gian đo — đã dừng an toàn.',
          });
        })();
      }, 42000);
    },
    [clearTimers, restoreRollbackIfNeeded],
  );

  // Triggered when phone confirms `recording_started` for the active round
  const playProbeForLiveRound = useCallback(
    async (roundId: number, stage: 'baseline' | 'verify') => {
      if (abortedRef.current || roundId !== roundIdRef.current) return;
      if (recordingStartTimerRef.current) {
        window.clearTimeout(recordingStartTimerRef.current);
        recordingStartTimerRef.current = null;
      }
      if (!(await ensureOutputs())) {
        await restoreRollbackIfNeeded();
        setErrorLine('Một loa bị mất kết nối trong lúc đo. Hãy nối lại loa rồi thử lại.');
        setPhase('ERROR');
        relayClientRef.current?.send('session_state', roundId, revisionRef.current, {
          state: 'ROLLBACK',
          messageVi: 'Mất kết nối loa trên PC.',
        });
        return;
      }

      // 250 ms acoustic pre-roll while phone mic is already recording
      await new Promise((r) => window.setTimeout(r, 250));
      if (abortedRef.current || roundId !== roundIdRef.current) return;

      const res = await selectNativeSource(
        {
          kind: 'test-tone',
          signalKind: 'phone-room-v3',
          filterMode: stage, // 'baseline' bypasses auto v3 layers; 'verify' traverses ALL new layers!
          endpointA: first.endpointId,
          endpointB: second.endpointId,
          durationSec: PROBE_DURATION_SEC,
        },
        nativeUrl,
      );

      if (!res.ok) {
        await restoreRollbackIfNeeded();
        setErrorLine(res.error || 'Không phát được chuỗi đo trên Windows Native Engine.');
        setPhase('ERROR');
        return;
      }

      const startedAt = performance.now();
      if (tickTimerRef.current) window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = window.setInterval(() => {
        const elapsed = (performance.now() - startedAt) / 1000;
        setRoundElapsedSec(Math.min(PROBE_DURATION_SEC, elapsed));
      }, 250);

      probeTimerRef.current = window.setTimeout(() => {
        if (tickTimerRef.current) { window.clearInterval(tickTimerRef.current); tickTimerRef.current = null; }
        setRoundElapsedSec(PROBE_DURATION_SEC);
        if (!abortedRef.current && roundId === roundIdRef.current) {
          setStatusLine(
            stage === 'baseline'
              ? 'Đang chờ iPhone phân tích lượt đo gốc…'
              : 'Đang chờ iPhone phân tích lượt kiểm chứng…',
          );
          relayClientRef.current?.send('probe_done', roundId, revisionRef.current, {});
        }
      }, Math.round((PROBE_DURATION_SEC + 0.35) * 1000));
    },
    [ensureOutputs, first.endpointId, second.endpointId, nativeUrl, restoreRollbackIfNeeded],
  );

  // Process incoming `report_v3` from phone (Live HTTPS/WSS flow)
  const handleLiveReportV3 = useCallback(
    async (roundId: number, report: RoomReportV3) => {
      if (abortedRef.current || roundId !== roundIdRef.current) return;
      clearTimers();

      if (activeStageRef.current === 'baseline') {
        // Round 1 Baseline received -> compute candidate -> apply temporarily -> automatically launch Round 2 Verify!
        setPhase('COMPUTING');
        setStatusLine('Đang tính độ trễ, mức loa, phân bổ bass và Room Correction…');
        relayClientRef.current?.send('session_state', roundId, revisionRef.current, {
          state: 'COMPUTING',
        });

        try {
          const updatedReports = multiPointMode
            ? [...baselineReportsRef.current, report]
            : [report];
          baselineReportsRef.current = updatedReports;
          setBaselineReports(updatedReports);

          const candidate = buildCandidateFromReports(updatedReports, 'natural');
          candidateRef.current = candidate;

          setPhase('PREVIEW');
          setStatusLine('Đang áp dụng cấu hình thử và chuẩn bị lượt đo kiểm chứng tự động…');
          revisionRef.current += 1;
          await applyProfileToNative(candidate, false);
          beforeLimiterHitsRef.current = totalLimiterHits();

          // Short acoustic settle pause (600 ms) then start Round 2 Verify on the EXACT SAME mic session!
          await new Promise((r) => window.setTimeout(r, 600));
          if (abortedRef.current) return;
          await startLiveRound('verify', 0);
        } catch (err) {
          await restoreRollbackIfNeeded();
          const msg = err instanceof Error ? err.message : 'Lỗi khi tính hoặc áp cấu hình thử.';
          setErrorLine(msg);
          setPhase('ROLLBACK');
          relayClientRef.current?.send('session_state', roundId, revisionRef.current, {
            state: 'ROLLBACK',
            messageVi: msg,
          });
        }
      } else {
        // Round 2 Verify received -> evaluate objectively against baseline & limiter telemetry!
        const candidate = candidateRef.current;
        if (!candidate) return;

        const limiterDelta = Math.max(0, totalLimiterHits() - beforeLimiterHitsRef.current);
        const outcome = evaluateVerificationAndSelectBest({
          candidate,
          verifiedReport: report,
          previousProfile: existingProfile,
          limiterHitsDelta: limiterDelta,
        });
        setVerifyOutcome(outcome);

        if (outcome.accepted && outcome.verified) {
          snapshotCapturedRef.current = false; // Commit accepted — discard rollback guard
          setActiveProfile(outcome.selectedProfile);
          onSaveProfile(outcome.selectedProfile);
          setShowPlacement(true); // Show single prioritized placement advice right away without opening chat!
          setPhase('COMMITTED');
          setStatusLine(outcome.reasonVi);

          relayClientRef.current?.send('result_summary', roundId, revisionRef.current, {
            verified: true,
            delayMs: Math.abs(outcome.residualDelayMs),
            levelDiffDb: outcome.residualLevelDiffDb,
            bassLabel: outcome.selectedProfile.bassPlan.bypass ? 'Toàn dải' : 'Sony giữ bass',
            messageVi: 'Đã cân tại chỗ ngồi và tắt micro tự động. Bạn có thể nghe nhạc trên PC.',
          });

          void maybeTriggerAutoCkeyAdvice(outcome.selectedProfile);
        } else {
          // Automatic rollback when verification detects clipping / degraded response / residual delay
          await restoreRollbackIfNeeded();
          setActiveProfile(outcome.selectedProfile);
          setPhase('ROLLBACK');
          setStatusLine(outcome.reasonVi);

          relayClientRef.current?.send('result_summary', roundId, revisionRef.current, {
            verified: false,
            delayMs: Math.abs(outcome.residualDelayMs),
            levelDiffDb: outcome.residualLevelDiffDb,
            bassLabel: 'Giữ cấu hình cũ',
            messageVi: outcome.reasonVi,
          });
        }
      }
    },
    [
      clearTimers,
      multiPointMode,
      buildCandidateFromReports,
      applyProfileToNative,
      totalLimiterHits,
      startLiveRound,
      restoreRollbackIfNeeded,
      existingProfile,
      onSaveProfile,
      maybeTriggerAutoCkeyAdvice,
    ],
  );

  // Stop & cancel safely from ANY step
  const handleEmergencyStop = useCallback(
    async (closeAfter = false) => {
      abortedRef.current = true;
      lanRoundRef.current = 0;
      setLanCountdown(0);
      setLanWaitingReport(false);
      clearTimers();
      setLanProbePlaying(false);
      await restoreRollbackIfNeeded();
      relayClientRef.current?.close(true);
      relayClientRef.current = null;
      if (lanLinkRef.current) {
        void phoneLanApi('close', lanLinkRef.current.token).catch(() => {});
        lanLinkRef.current = null;
      }
      if (closeAfter) {
        onClose(false);
      } else {
        setPhase('CANCELLED');
        setStatusLine('Đã dừng an toàn và khôi phục cấu hình trước đó.');
      }
    },
    [clearTimers, restoreRollbackIfNeeded, onClose],
  );

  // Initialize transport (Mode A: HTTPS/WSS Live Mic vs Mode B: LAN HTTP File Fallback)
  const startSession = useCallback(
    async (forceLan = false) => {
      const myGen = ++sessionGenRef.current;
      abortedRef.current = false;
      micReadyHandledRef.current = false;
      clearTimers();
      setErrorLine(null);
      setWarningLine(null);
      setPhoneConnected(false);
      setVerifyOutcome(null);
      retryCountRef.current = 0;
      roundIdRef.current = 0;
      relayClientRef.current?.close(false);
      relayClientRef.current = null;
      if (lanLinkRef.current) {
        void phoneLanApi('close', lanLinkRef.current.token).catch(() => {});
        lanLinkRef.current = null;
      }
      setLanLink(null);
      lanRoundRef.current = 0;
      setLanCountdown(0);
      setLanProbePlaying(false);
      setLanWaitingReport(false);

      if (!forceLan) {
        setTransportMode('checking');
        setRelayReason('');
        setStatusLine('Đang kiểm tra kết nối HTTPS cho micro iPhone…');
        const configuredUrl = await resolveConfiguredRelayUrl();
        if (abortedRef.current || myGen !== sessionGenRef.current) return;
        if (configuredUrl) {
          const health = await checkRelayHealth(configuredUrl);
          if (abortedRef.current || myGen !== sessionGenRef.current) return;
          if (health.ok) {
            try {
              const session = await createRelaySession(configuredUrl, nameA, nameB);
              if (abortedRef.current || myGen !== sessionGenRef.current) return;
              setRelayLatencyMs(typeof health.latencyMs === 'number' ? health.latencyMs : null);
              setRelaySession(session);
              setTransportMode('live-https');
              setPhase('PAIRING');
              setStatusLine('Quét QR một lần bằng Camera iPhone để mở micro trực tiếp.');

              const client = new RelayPcClient(session, {
                onPeerStatus: (connected) => {
                  if (myGen !== sessionGenRef.current) return;
                  setPhoneConnected(connected);
                  if (connected) {
                    setStatusLine('iPhone đã kết nối — chạm "Bắt đầu cân loa" trên điện thoại rồi đặt xuống.');
                  }
                },
                onMicLevel: (rms, peak) => {
                  if (myGen !== sessionGenRef.current) return;
                  setMicLevel({ rms, peak });
                },
                onMicReady: (info) => {
                  if (abortedRef.current || myGen !== sessionGenRef.current || micReadyHandledRef.current) return;
                  micReadyHandledRef.current = true;
                  if (info.bluetoothHint) {
                    setWarningLine('Phát hiện iPhone đang dùng micro Bluetooth/AirPods — nên ngắt tai nghe để đo chính xác hơn.');
                  }
                  if (muted || pair.some((s) => s.muted || s.volume <= 0)) {
                    micReadyHandledRef.current = false;
                    setErrorLine('Hãy bật tiếng và tăng âm lượng vừa nghe trên cả hai loa trước.');
                    client.send('cancel', 0, revisionRef.current, { reason: 'pc_muted' });
                    return;
                  }
                  void (async () => {
                    snapshotCapturedRef.current = await captureNativeCalibrationSnapshot(nativeUrl);
                    if (abortedRef.current || myGen !== sessionGenRef.current) return;
                    setPhase('COUNTDOWN');
                    for (let s = 3; s >= 1; s--) {
                      if (abortedRef.current || myGen !== sessionGenRef.current) return;
                      setCountdownSec(s);
                      setStatusLine(`Đặt iPhone xuống và giữ yên phòng… (${s}s)`);
                      client.send('countdown', 0, revisionRef.current, { seconds: s });
                      await new Promise((r) => window.setTimeout(r, 1000));
                    }
                    if (!abortedRef.current && myGen === sessionGenRef.current) {
                      await startLiveRound('baseline', 0);
                    }
                  })();
                },
                onRecordingStarted: (rid, st) => {
                  if (myGen !== sessionGenRef.current) return;
                  void playProbeForLiveRound(rid, st === 'verify' ? 'verify' : 'baseline');
                },
                onReportV3: (rid, rep) => {
                  if (myGen !== sessionGenRef.current) return;
                  void handleLiveReportV3(rid, rep);
                },
                onPhoneWarning: (_code, message) => {
                  if (myGen !== sessionGenRef.current) return;
                  setWarningLine(message);
                },
                onPhoneCancel: () => {
                  if (myGen !== sessionGenRef.current) return;
                  void handleEmergencyStop(false);
                },
                onPhoneError: (code, message) => {
                  if (myGen !== sessionGenRef.current) return;
                  if (code === 'ANALYSIS_FAILED' && retryCountRef.current < 1 && !abortedRef.current) {
                    retryCountRef.current += 1;
                    setPhase('RETRY');
                    setWarningLine(`${message} Đang tự thử đo lại một lần (1/1)…`);
                    window.setTimeout(() => {
                      if (!abortedRef.current && myGen === sessionGenRef.current) {
                        void startLiveRound(activeStageRef.current, 0);
                      }
                    }, 1200);
                    return;
                  }
                  void restoreRollbackIfNeeded();
                  setErrorLine(message);
                  setPhase('ERROR');
                },
                onDisconnect: (permanent) => {
                  if (permanent && !abortedRef.current && myGen === sessionGenRef.current) {
                    setWarningLine('Phiên Relay đã đóng hoặc hết hạn. Bấm Quét lại nếu cần đo mới.');
                  }
                },
              });

              if (abortedRef.current || myGen !== sessionGenRef.current) {
                client.close(true);
                return;
              }
              relayClientRef.current = client;
              await client.connect();
              if (abortedRef.current || myGen !== sessionGenRef.current) {
                client.close(true);
                return;
              }
              return;
            } catch (err) {
              setRelayReason(err instanceof Error ? err.message : 'Không khởi tạo được phiên Relay HTTPS.');
            }
          } else {
            setRelayReason(health.error || 'Máy chủ HTTPS Relay chưa phản hồi.');
          }
        } else {
          setRelayReason('Chưa cấu hình máy chủ HTTPS Relay công khai — Safari yêu cầu HTTPS để mở micro trực tiếp.');
        }
      } else {
        setRelayReason('Bạn đã chuyển thủ công sang chế độ dự phòng nhập bản thu (LAN HTTP).');
      }

      // Mode B: Honest LAN HTTP Fallback ("Chế độ nhập bản thu")
      if (abortedRef.current || myGen !== sessionGenRef.current) return;
      setRelaySession(null);
      setTransportMode('lan-file');
      setPhase('PAIRING');
      lanRoundRef.current = 0;
      setLanCountdown(0);
      setLanProbePlaying(false);
      setLanWaitingReport(false);
      setLanLink(null);
      setLanStage('baseline');
      setStatusLine('Đang dùng Chế độ nhập bản thu qua Wi-Fi nội bộ (LAN HTTP).');
      try {
        const opened = await phoneLanApi<LanSessionLink>('open', '', {
          mode: 'v3-room',
          speakerA: nameA,
          speakerB: nameB,
          pointIndex: 0,
        });
        if (abortedRef.current || myGen !== sessionGenRef.current) {
          void phoneLanApi('close', opened.token).catch(() => {});
          return;
        }
        setLanLink(opened);
        lanLinkRef.current = opened;
      } catch (err) {
        setErrorLine(
          err instanceof Error
            ? err.message
            : 'Không mở được QR nội bộ. Bạn vẫn có thể chọn bản thu .wav/.m4a trực tiếp trên PC bên dưới.',
        );
      }
    },
    [
      clearTimers,
      nameA,
      nameB,
      muted,
      pair,
      nativeUrl,
      startLiveRound,
      playProbeForLiveRound,
      handleLiveReportV3,
      handleEmergencyStop,
      restoreRollbackIfNeeded,
    ],
  );

  // Mount / open lifecycle
  useEffect(() => {
    if (!open) return;
    if (initialView === 'placement') {
      setActiveProfile(existingProfile);
      if (existingProfile) {
        setBaselineReports(existingProfile.reports);
        baselineReportsRef.current = existingProfile.reports;
      }
      setPhase('COMMITTED');
      setShowPlacement(true);
      return;
    }
    if (initialView === 'results' && existingProfile) {
      setActiveProfile(existingProfile);
      setBaselineReports(existingProfile.reports);
      baselineReportsRef.current = existingProfile.reports;
      setPhase('COMMITTED');
      setShowPlacement(false);
      return;
    }
    void startSession(false);

    return () => {
      abortedRef.current = true;
      clearTimers();
      relayClientRef.current?.close(false);
      relayClientRef.current = null;
      if (lanLinkRef.current) {
        void phoneLanApi('close', lanLinkRef.current.token).catch(() => {});
        lanLinkRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialView]);

  // Escape key cancels safely
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isActivelyMeasuring) void handleEmergencyStop(true);
        else onClose(phase === 'COMMITTED');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isActivelyMeasuring, handleEmergencyStop, onClose, phase]);

  // LAN HTTP polling when waiting for iPhone file-mode report
  useEffect(() => {
    if (!open || transportMode !== 'lan-file' || !lanLink || !lanWaitingReport) return;
    let alive = true;
    const round = lanRoundRef.current;
    if (!round) return;
    const id = window.setInterval(() => {
      void phoneLanApi<{ seen?: boolean; round: number; reportV3?: RoomReportV3 }>('status', lanLink.token)
        .then((res) => {
          if (!alive) return;
          if (res.seen) setPhoneConnected(true);
          if (round === lanRoundRef.current && res.round === round && res.reportV3?.mode === 'v3-room') {
            lanRoundRef.current = 0;
            setLanWaitingReport(false);
            void handleLanOrPcReport(res.reportV3);
          }
        })
        .catch(() => {
          if (alive && lanRoundRef.current === round) setErrorLine('Không đọc được phiên LAN. Kiểm tra kết nối hoặc mở lại QR.');
        });
    }, 1200);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, transportMode, lanLink, lanWaitingReport, lanStage]);

  // LAN / PC file report processor (also runs true Baseline -> Apply -> Verify!)
  const handleLanOrPcReport = useCallback(
    async (report: RoomReportV3) => {
      setErrorLine(null);
      if (lanStage === 'baseline') {
        const list = multiPointMode ? [...baselineReportsRef.current, report] : [report];
        baselineReportsRef.current = list;
        setBaselineReports(list);
        const candidate = buildCandidateFromReports(list, 'natural');
        candidateRef.current = candidate;

        try {
          snapshotCapturedRef.current = await captureNativeCalibrationSnapshot(nativeUrl);
          await applyProfileToNative(candidate, false);
          beforeLimiterHitsRef.current = totalLimiterHits();
          setActiveProfile(candidate);
          onSaveProfile(candidate);
          setLanStage('verify');
          setPhase('COMMITTED');
          setStatusLine(
            'Đã tính & áp cấu hình (Dự kiến). Bấm "Đo kiểm chứng (Lượt 2)" để xác minh thực tế qua cấu hình mới.',
          );
        } catch (err) {
          await restoreRollbackIfNeeded();
          setErrorLine(err instanceof Error ? err.message : 'Không áp được cấu hình lên loa.');
        }
      } else {
        const candidate = candidateRef.current ?? activeProfile;
        if (!candidate) return;
        const limiterDelta = Math.max(0, totalLimiterHits() - beforeLimiterHitsRef.current);
        const outcome = evaluateVerificationAndSelectBest({
          candidate,
          verifiedReport: report,
          previousProfile: existingProfile,
          limiterHitsDelta: limiterDelta,
        });
        setVerifyOutcome(outcome);
        if (outcome.accepted && outcome.verified) {
          snapshotCapturedRef.current = false;
          setActiveProfile(outcome.selectedProfile);
          onSaveProfile(outcome.selectedProfile);
          setPhase('COMMITTED');
          setStatusLine(outcome.reasonVi);
          void maybeTriggerAutoCkeyAdvice(outcome.selectedProfile);
        } else {
          await restoreRollbackIfNeeded();
          setActiveProfile(outcome.selectedProfile);
          setPhase('ROLLBACK');
          setStatusLine(outcome.reasonVi);
        }
      }
    },
    [
      lanStage,
      multiPointMode,
      buildCandidateFromReports,
      nativeUrl,
      applyProfileToNative,
      totalLimiterHits,
      onSaveProfile,
      restoreRollbackIfNeeded,
      activeProfile,
      existingProfile,
      maybeTriggerAutoCkeyAdvice,
    ],
  );

  const playLanProbe = async (stage: 'baseline' | 'verify') => {
    if (lanProbePlaying) return;
    setErrorLine(null);
    if (muted || pair.some((s) => s.muted || s.volume <= 0)) {
      setErrorLine('Hãy bật tiếng và tăng âm lượng vừa nghe trên cả hai loa trước.');
      return;
    }
    if (!(await ensureOutputs())) {
      setErrorLine('Cần cả hai loa Windows đang kết nối trước khi phát tiếng đo.');
      return;
    }
    if (abortedRef.current) return;
    setLanStage(stage);
    setLanProbePlaying(true);
    setLanWaitingReport(false);
    lanRoundRef.current = 0;
    if (lanLink) {
      try {
        const armed = await phoneLanApi<{round:number;mode:string}>('arm', lanLink.token, {
          mode: 'v3-room', positionIndex: 0, totalPositions: 1, recordSec: 26,
          speakerA: nameA, speakerB: nameB,
        });
        if (!armed.round || armed.mode !== 'v3-room') throw new Error();
        if (abortedRef.current || lanLinkRef.current !== lanLink) return;
        lanRoundRef.current = armed.round;
        for (let n = 7; n > 0; n--) {
          setLanCountdown(n);
          await new Promise(resolve => window.setTimeout(resolve, 1000));
          if (abortedRef.current || lanLinkRef.current !== lanLink) return;
        }
        setLanCountdown(0);
      } catch {
        setLanProbePlaying(false);
        setErrorLine('Không mở được lượt đo trên iPhone. Đóng phiên và quét QR mới.');
        return;
      }
    }
    const res = await selectNativeSource(
      {
        kind: 'test-tone',
        signalKind: 'phone-room-v3',
        filterMode: stage,
        endpointA: first.endpointId,
        endpointB: second.endpointId,
        durationSec: PROBE_DURATION_SEC,
      },
      nativeUrl,
    );
    if (!res.ok) {
      setLanProbePlaying(false);
      setLanWaitingReport(false);
      setErrorLine(res.error || 'Không phát được chuỗi đo.');
      return;
    }
    if (abortedRef.current || lanLinkRef.current !== lanLink) return;
    if (lanLink) setLanWaitingReport(true);
    const startedRound = lanRoundRef.current;
    window.setTimeout(() => {
      if (lanLinkRef.current === lanLink && (lanRoundRef.current === startedRound || !lanRoundRef.current)) setLanProbePlaying(false);
    }, Math.round((PROBE_DURATION_SEC + 0.5) * 1000));
  };

  // Decode a user-picked .wav/.m4a recording directly on PC (offline fallback)
  const handlePcFileImport = async (file: File | null) => {
    if (!file) return;
    setErrorLine(null);
    try {
      const ab = await file.arrayBuffer();
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      try {
        const decoded = await ctx.decodeAudioData(ab.slice(0));
        const mono = decoded.getChannelData(0);
        const analyzer = (window as unknown as { syncbeatAnalyzeRoomV3?: (s: Float32Array, r: number, o?: { positionIndex?: number }) => RoomReportV3 }).syncbeatAnalyzeRoomV3;
        if (!analyzer) throw new Error('Không tải được bộ phân tích âm học v3.');
        const report = analyzer(mono, decoded.sampleRate, { positionIndex: baselineReportsRef.current.length });
        lanRoundRef.current = 0;
        setLanWaitingReport(false);
        await handleLanOrPcReport(report);
      } finally {
        await ctx.close();
      }
    } catch (err) {
      setErrorLine(err instanceof Error ? err.message : 'Không đọc được tệp bản thu này.');
    }
  };

  // Quick preset switch right from the result screen ("Tự nhiên" / "Bass sâu" / "Rõ lời")
  const handleQuickPresetSwitch = async (presetId: TargetCurveId) => {
    if (!activeProfile) return;
    const reportsToUse = activeProfile.reports.length ? activeProfile.reports : baselineReports;
    if (!reportsToUse.length) return;
    try {
      const updated = buildCandidateFromReports(reportsToUse, presetId);
      const merged: RoomProfileV3 = {
        ...updated,
        remeasuredSum: activeProfile.remeasuredSum,
        verification: activeProfile.verification === 'verified' ? 'computed' : activeProfile.verification,
      };
      await applyProfileToNative(merged, false);
      setActiveProfile(merged);
      setAbListeningBefore(false);
      onSaveProfile(merged);
    } catch (err) {
      setErrorLine(err instanceof Error ? err.message : 'Không chuyển được preset âm thanh.');
    }
  };

  // Level-matched A/B toggle ("Nghe trước / sau")
  const handleToggleAb = async () => {
    if (!activeProfile) return;
    const nextBefore = !abListeningBefore;
    try {
      await applyProfileToNative(activeProfile, nextBefore);
      setAbListeningBefore(nextBefore);
    } catch (err) {
      setErrorLine(err instanceof Error ? err.message : 'Không chuyển được chế độ A/B.');
    }
  };

  // 1-tap Rollback ("Hoàn tác")
  const handleRollbackTap = async () => {
    try {
      await onRestorePreviousProfile(previousSavedProfile);
      setActiveProfile(previousSavedProfile);
      setStatusLine(
        previousSavedProfile
          ? 'Đã hoàn tác về cấu hình đã lưu trước đó.'
          : 'Đã hoàn tác về chế độ mặc định chưa cân phòng.',
      );
      setAbListeningBefore(false);
    } catch {
      setErrorLine('Không hoàn tác được cấu hình trên Native Engine.');
    }
  };

  if (!open) return null;

  const isVerified = activeProfile?.verification === 'verified';
  const progressPct =
    phase === 'COUNTDOWN'
      ? Math.round(((4 - countdownSec) / 3) * 12)
      : phase === 'MEASURING'
        ? Math.round(12 + (roundElapsedSec / PROBE_DURATION_SEC) * 38)
        : phase === 'COMPUTING' || phase === 'PREVIEW'
          ? 52
          : phase === 'VERIFYING'
            ? Math.round(54 + (roundElapsedSec / PROBE_DURATION_SEC) * 44)
            : phase === 'COMMITTED'
              ? 100
              : 0;

  const currentLanUrl = lanLink?.urls[lanAdapterIdx] ?? lanLink?.urls[0] ?? '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onescan-modal-title"
      data-testid="onescan-calibration-modal"
    >
      <div
        className={`w-full ${
          showPlacement && (phase === 'COMMITTED' || phase === 'ROLLBACK') ? 'max-w-5xl' : 'max-w-2xl'
        } max-h-[92vh] flex flex-col rounded-3xl bg-[#101216] border border-white/10 text-[#F5F2EB] shadow-2xl overflow-hidden transition-[max-width] duration-200`}
      >
        {/* Clean Minimal Header */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-white/8">
          <div className="min-w-0">
            <h2
              id="onescan-modal-title"
              className="text-lg font-semibold tracking-tight truncate"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {phase === 'COMMITTED'
                ? isVerified
                  ? 'Đã cân tại chỗ ngồi'
                  : 'Cấu hình phòng đã tính'
                : phase === 'ROLLBACK'
                  ? 'Đã giữ cấu hình an toàn'
                  : 'Cân loa bằng iPhone'}
            </h2>
            <p className="text-xs text-[#9EA6B5] truncate mt-0.5">
              {nameA} &amp; {nameB}
            </p>
          </div>

          <button
            type="button"
            onClick={() => (isActivelyMeasuring ? void handleEmergencyStop(true) : onClose(phase === 'COMMITTED'))}
            aria-label="Đóng cửa sổ cân loa"
            className="w-10 h-10 rounded-xl flex items-center justify-center text-[#9EA6B5] hover:text-white hover:bg-white/8 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto studio-scroll px-5 sm:px-6 py-5 space-y-5">
          {/* PAIRING VIEW — Single Clean QR, Zero Technical Clutter */}
          {phase === 'PAIRING' && (
            <div className="space-y-4">
              {transportMode === 'checking' && (
                <div className="py-12 text-center space-y-2">
                  <div className="w-8 h-8 rounded-full border-2 border-[#FFB55C] border-t-transparent animate-spin mx-auto" />
                  <p className="text-sm text-[#B7BDC9]">{statusLine}</p>
                </div>
              )}

              {transportMode === 'live-https' && relaySession && (
                <div className="flex flex-col items-center text-center space-y-4">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-[#34D399]/14 text-[#34D399] border border-[#34D399]/30">
                    <Mic className="w-3.5 h-3.5" />
                    {phoneConnected
                      ? 'iPhone đã ghép — chờ chạm Bắt đầu'
                      : `HTTPS Relay đã kết nối${relayLatencyMs !== null ? ` · ${relayLatencyMs} ms` : ''} · Quét một lần`}
                  </span>

                  {/* Crisp White QR with generous Quiet Zone */}
                  <div className="bg-white p-4 rounded-2xl shadow-lg" data-testid="onescan-qr-box">
                    <QRCodeSVG value={relaySession.phoneUrl} size={208} level="M" includeMargin />
                  </div>

                  <div className="max-w-md space-y-1.5">
                    <p className="text-base font-semibold text-[#F5F2EB]">
                      Đặt điện thoại ngang tai ở chỗ bạn thường ngồi
                    </p>
                    <p className="text-xs text-[#9EA6B5] leading-relaxed">
                      Quét QR bằng Camera iPhone, chạm <strong className="text-[#F5F2EB]">“Bắt đầu cân loa”</strong> rồi đặt máy xuống.
                      SYNCBEAT sẽ tự đo gốc, tự cân Sony &amp; Bose và tự đo kiểm chứng (~38 giây).
                    </p>
                  </div>
                </div>
              )}

              {transportMode === 'lan-file' && (
                <div className="space-y-4">
                  <div className="rounded-2xl bg-[#1A1E24] border border-[#FFB55C]/25 p-3.5 flex items-start gap-3">
                    <Wifi className="w-4 h-4 text-[#FFB55C] shrink-0 mt-0.5" />
                    <div className="text-xs space-y-2 flex-1">
                      <p className="font-semibold text-[#FFB55C]">Chế độ dự phòng nhập bản thu (LAN HTTP)</p>
                      <p className="text-[#B7BDC9] leading-relaxed">
                        {relayReason || 'Không kết nối được máy chủ HTTPS Relay.'}{' '}
                        Bạn có thể thử nối lại HTTPS Relay để mở micro trực tiếp trên Safari hoặc dùng QR nội bộ bên dưới.
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void startSession(false)}
                          className="px-3 py-1.5 rounded-lg bg-[#FFB55C]/18 hover:bg-[#FFB55C]/28 border border-[#FFB55C]/35 text-[#FFB55C] font-semibold"
                        >
                          Thử kết nối lại HTTPS Relay
                        </button>
                        <button
                          type="button"
                          onClick={onOpenSettings}
                          className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 text-[#D4D9E2]"
                        >
                          Cài đặt Relay
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col items-center text-center space-y-3">
                    {currentLanUrl ? (
                      <div className="bg-white p-4 rounded-2xl shadow-lg" data-testid="onescan-qr-box">
                        <QRCodeSVG value={currentLanUrl} size={196} level="M" includeMargin />
                      </div>
                    ) : (
                      <div className="rounded-2xl bg-[#1A1E24] border border-white/10 p-6 text-xs text-[#9EA6B5]">
                        Chưa mở được máy chủ QR nội bộ (chỉ hoạt động khi chạy qua SYNCBEAT Desktop Windows).
                      </div>
                    )}

                    <p className="text-sm font-medium text-[#F5F2EB] max-w-md leading-relaxed">
                      LAN không tự bật mic. Bấm phát trên PC rồi chạm “Quay có tiếng” trên iPhone trong 7 giây đếm ngược. Thu tới khi hết tiếng và chọn Dùng video.
                    </p>

                    {lanLink?.adapters && lanLink.adapters.length > 1 && (
                      <div className="flex flex-wrap items-center justify-center gap-1.5">
                        {lanLink.adapters.map((ad, idx) => (
                          <button
                            key={ad.ip}
                            type="button"
                            onClick={() => setLanAdapterIdx(idx)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-mono ${
                              idx === lanAdapterIdx
                                ? 'bg-[#FFB55C]/20 text-[#FFB55C] border border-[#FFB55C]/40'
                                : 'bg-white/6 text-[#9EA6B5]'
                            }`}
                          >
                            {ad.name} ({ad.ip})
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={lanProbePlaying}
                        onClick={() => void playLanProbe('baseline')}
                        className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#FFB55C] hover:bg-[#FFC47A] text-[#101216] text-xs font-bold disabled:opacity-50"
                      >
                        <Radio className="w-4 h-4" />
                        {lanCountdown ? 'Bắt đầu thu trên iPhone · '+lanCountdown+' s' : lanProbePlaying ? 'Đang phát chuỗi đo (~18s)…' : 'Phát chuỗi đo gốc (~18s)'}
                      </button>

                      <button
                        type="button"
                        onClick={() => pcFileInputRef.current?.click()}
                        className="inline-flex items-center gap-2 min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 text-xs font-medium"
                      >
                        <FolderOpen className="w-4 h-4" />
                        Nhập bản thu trên PC
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Subtle Secondary Fallback Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/8 text-xs text-[#9EA6B5]">
                <div className="flex flex-wrap items-center gap-3">
                  {transportMode === 'live-https' && (
                    <button
                      type="button"
                      onClick={() => void startSession(true)}
                      className="hover:text-[#F5F2EB] transition-colors"
                    >
                      Chuyển sang chế độ nhập bản thu
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => pcFileInputRef.current?.click()}
                    className="hover:text-[#F5F2EB] transition-colors"
                  >
                    Nhập file WAV/M4A trên PC
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void handleEmergencyStop(false);
                    onClose(false);
                    onOpenEarAb();
                  }}
                  className="inline-flex items-center gap-1 hover:text-[#FFB55C] transition-colors"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Cân A/B bằng tai
                </button>
              </div>
            </div>
          )}

          {/* ACTIVE HANDS-FREE MEASUREMENT VIEW (COUNTDOWN -> MEASURING -> COMPUTING -> VERIFYING) */}
          {(phase === 'COUNTDOWN' ||
            phase === 'MEASURING' ||
            phase === 'COMPUTING' ||
            phase === 'PREVIEW' ||
            phase === 'VERIFYING' ||
            phase === 'RETRY') && (
            <div className="py-4 flex flex-col items-center text-center space-y-5" data-testid="onescan-measuring-view">
              {/* Circular Progress Ring */}
              <div className="relative w-40 h-40 flex items-center justify-center">
                <svg className="w-full h-full -rotate-90" viewBox="0 0 120 120">
                  <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="8" />
                  <circle
                    cx="60"
                    cy="60"
                    r="52"
                    fill="none"
                    stroke={phase === 'VERIFYING' ? '#34D399' : '#FFB55C'}
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={326.7}
                    strokeDashoffset={326.7 * (1 - progressPct / 100)}
                    className="transition-all duration-300"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  {phase === 'COUNTDOWN' ? (
                    <span className="text-4xl font-bold font-mono text-[#FFB55C]">{countdownSec}</span>
                  ) : (
                    <>
                      <span className="text-2xl font-bold font-mono">{progressPct}%</span>
                      <span className="text-[11px] text-[#9EA6B5] mt-0.5">
                        {activeRoundStage === 'verify' ? 'Lượt 2 · Kiểm chứng' : 'Lượt 1 · Đo gốc'}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-1.5 max-w-md">
                <p className="text-base font-semibold text-[#F5F2EB]">{statusLine}</p>
                <p className="text-xs text-[#9EA6B5]">
                  {phase === 'MEASURING' || phase === 'VERIFYING'
                    ? segmentNameForElapsed(roundElapsedSec, nameA, nameB)
                    : 'Giữ yên iPhone tại chỗ ngồi — không cần bấm thêm thao tác nào.'}
                </p>
              </div>

              {/* Real Phone Mic Level Bar */}
              <div className="w-full max-w-xs space-y-1">
                <div className="flex justify-between text-[11px] text-[#9EA6B5]">
                  <span>Mức micro iPhone thực tế</span>
                  <span className="font-mono">{Math.round(Math.min(100, micLevel.rms * 240))}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/8 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#34D399] via-[#FFB55C] to-[#F87171] transition-all duration-100"
                    style={{ width: `${Math.min(100, Math.round(micLevel.rms * 260))}%` }}
                  />
                </div>
              </div>

              {/* Prominent Emergency Stop Button */}
              <button
                type="button"
                onClick={() => void handleEmergencyStop(false)}
                className="inline-flex items-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-red-500/18 hover:bg-red-500/28 border border-red-400/35 text-red-200 text-sm font-semibold transition-colors"
              >
                <Square className="w-4 h-4 fill-current" />
                Dừng đo
              </button>
            </div>
          )}

          {/* STANDALONE 3D ROOM PLACEMENT VIEW (when opened before first calibration!) */}
          {phase === 'COMMITTED' && !activeProfile && showPlacement && (
            <div className="space-y-4">
              <PlacementAdvicePanel
                profile={null}
                nameA={nameA}
                nameB={nameB}
                nativeUrl={nativeUrl}
                ckeyStatus={ckeyStatus}
                ckeyModels={ckeyModels}
                initialAdvice={aiAdvice}
                onAdviceChange={setAiAdvice}
                onTryMoveAndRemeasure={() => {
                  setShowPlacement(false);
                  void startSession(false);
                }}
                onKeepCurrent={() => onClose(false)}
                onOpenCkeySettings={onOpenSettings}
              />
            </div>
          )}

          {/* RESULT / COMMITTED / ROLLBACK VIEW */}
          {(phase === 'COMMITTED' || phase === 'ROLLBACK') && activeProfile && (
            <div className="space-y-4" data-testid="onescan-result-view">
              {/* Honest Status Banner */}
              <div
                className={`rounded-2xl p-4 border flex items-start gap-3 ${
                  isVerified
                    ? 'bg-[#34D399]/10 border-[#34D399]/30'
                    : phase === 'ROLLBACK'
                      ? 'bg-[#FBBF24]/10 border-[#FBBF24]/30'
                      : 'bg-[#FFB55C]/10 border-[#FFB55C]/30'
                }`}
              >
                {isVerified ? (
                  <CheckCircle2 className="w-5 h-5 text-[#34D399] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-[#FFB55C] shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 text-xs">
                  <p className="text-sm font-semibold text-[#F5F2EB]">
                    {isVerified
                      ? 'Đã cân tại chỗ ngồi — xác minh thực tế qua cấu hình mới'
                      : phase === 'ROLLBACK'
                        ? 'Đã tự hoàn tác về cấu hình an toàn trước đó'
                        : 'Đã tính cấu hình (Dự kiến — chưa đo lại kiểm chứng)'}
                  </p>
                  <p className="text-[#B7BDC9] leading-relaxed">
                    {verifyOutcome?.reasonVi || statusLine}
                  </p>
                </div>
              </div>

              {/* 3 Essential Metrics — Zero Fake 100/100 Scores */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-2xl bg-[#1A1E24] border border-white/8 p-3.5">
                  <span className="text-[11px] text-[#9EA6B5] block">Lệch thời gian</span>
                  <strong className="text-lg font-mono text-[#F5F2EB] block mt-1">
                    {Math.abs(activeProfile.relativeDeltaMs)} ms
                  </strong>
                  <span className="text-[11px] text-[#34D399]">
                    {activeProfile.delayAMs > 0
                      ? `Trễ ${nameA.slice(0, 10)} +${activeProfile.delayAMs}ms`
                      : activeProfile.delayBMs > 0
                        ? `Trễ ${nameB.slice(0, 10)} +${activeProfile.delayBMs}ms`
                        : 'Đồng pha'}
                  </span>
                </div>

                <div className="rounded-2xl bg-[#1A1E24] border border-white/8 p-3.5">
                  <span className="text-[11px] text-[#9EA6B5] block">Chênh mức</span>
                  <strong className="text-lg font-mono text-[#F5F2EB] block mt-1">
                    {verifyOutcome
                      ? `${verifyOutcome.residualLevelDiffDb} dB`
                      : `${Math.abs(activeProfile.levelTrim.measuredDiffDb).toFixed(1)} dB`}
                  </strong>
                  <span className="text-[11px] text-[#9EA6B5]">
                    {activeProfile.levelTrim.reliable ? 'Cân mức tự động' : 'Giữ mức gốc'}
                  </span>
                </div>

                <div className="rounded-2xl bg-[#1A1E24] border border-white/8 p-3.5">
                  <span className="text-[11px] text-[#9EA6B5] block">Phân bổ bass</span>
                  <strong className="text-base font-semibold text-[#FFB55C] block mt-1 truncate">
                    {activeProfile.bassPlan.bypass || activeProfile.layerBypass.bass
                      ? 'Cả hai toàn dải'
                      : 'Sony giữ bass'}
                  </strong>
                  <span className="text-[11px] text-[#9EA6B5]">
                    {verifyOutcome
                      ? `Bass ${verifyOutcome.bassChangeDb >= 0 ? '+' : ''}${verifyOutcome.bassChangeDb} dB`
                      : activeProfile.bassPlan.bypass
                        ? 'Không cắt trầm'
                        : `Bose lọc ${activeProfile.bassPlan.cutoffHz} Hz`}
                  </span>
                </div>
              </div>

              {/* Quick 3-Preset Selector ("Tự nhiên" / "Bass sâu" / "Rõ lời") */}
              <div className="space-y-2">
                <span className="text-xs font-medium text-[#9EA6B5]">Chất âm nhanh</span>
                <div className="grid grid-cols-3 gap-2">
                  {QUICK_PRESETS.map((p) => {
                    const active = activeProfile.targetCurve === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => void handleQuickPresetSwitch(p.id)}
                        className={`text-left rounded-xl px-3 py-2.5 border transition-colors ${
                          active
                            ? 'bg-[#FFB55C]/15 border-[#FFB55C] text-[#F5F2EB]'
                            : 'bg-[#1A1E24] border-white/8 text-[#B7BDC9] hover:border-white/20'
                        }`}
                      >
                        <span className="text-xs font-semibold block">{p.label}</span>
                        <span className="text-[10px] text-[#8D96A5] block mt-0.5 leading-snug">{p.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Action Buttons: A/B, Rollback, Placement Advice, Chart, LAN Verify */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleAb()}
                  className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                    abListeningBefore
                      ? 'bg-white/14 border-white/30 text-white'
                      : 'bg-[#1A1E24] border-white/10 text-[#F5F2EB] hover:bg-white/10'
                  }`}
                >
                  <Volume2 className="w-3.5 h-3.5 text-[#FFB55C]" />
                  {abListeningBefore ? 'Đang nghe: Trước khi cân' : 'Nghe trước / sau'}
                </button>

                <button
                  type="button"
                  onClick={() => void handleRollbackTap()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A1E24] hover:bg-white/10 border border-white/10 text-xs font-medium text-[#F5F2EB]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Hoàn tác
                </button>

                <button
                  type="button"
                  onClick={() => setShowPlacement((v) => !v)}
                  className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors ${
                    showPlacement
                      ? 'bg-[#FFB55C]/16 border-[#FFB55C]/40 text-[#FFB55C]'
                      : 'bg-[#1A1E24] border-white/10 text-[#F5F2EB] hover:bg-white/10'
                  }`}
                >
                  <Compass className="w-3.5 h-3.5" />
                  Tư vấn đặt loa
                </button>

                <button
                  type="button"
                  onClick={() => setShowChart((v) => !v)}
                  className="inline-flex items-center gap-1 min-h-[40px] px-3 py-2 rounded-xl bg-[#1A1E24] hover:bg-white/10 border border-white/10 text-xs text-[#B7BDC9]"
                >
                  Biểu đồ đáp tuyến
                  {showChart ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>

                {!isVerified && transportMode === 'lan-file' && (
                  <button
                    type="button"
                    disabled={lanProbePlaying}
                    onClick={() => void playLanProbe('verify')}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-[#34D399]/18 hover:bg-[#34D399]/28 border border-[#34D399]/40 text-[#34D399] text-xs font-semibold"
                  >
                    <Radio className="w-3.5 h-3.5" />
                    {lanCountdown ? 'Bắt đầu thu trên iPhone · '+lanCountdown+' s' : lanProbePlaying ? 'Đang phát lượt kiểm chứng…' : 'Đo kiểm chứng (Lượt 2)'}
                  </button>
                )}
              </div>

              {/* Expandable Before / Predicted / Remeasured Frequency Response Chart */}
              {showChart && (
                <RoomResponseChart
                  bandsHz={activeProfile.bandsHz}
                  measuredA={activeProfile.measuredA}
                  measuredB={activeProfile.measuredB}
                  measuredSum={activeProfile.measuredSum}
                  predictedSum={activeProfile.predictedSum}
                  remeasuredSum={activeProfile.remeasuredSum}
                  nameA={nameA}
                  nameB={nameB}
                />
              )}

              {/* Placement Advice Card (Always 1 click or auto-visible!) */}
              {showPlacement && (
                <PlacementAdvicePanel
                  profile={activeProfile}
                  nameA={nameA}
                  nameB={nameB}
                  nativeUrl={nativeUrl}
                  ckeyStatus={ckeyStatus}
                  ckeyModels={ckeyModels}
                  initialAdvice={aiAdvice}
                  onAdviceChange={setAiAdvice}
                  onTryMoveAndRemeasure={() => {
                    setShowPlacement(false);
                    setMultiPointMode(false);
                    void startSession(transportMode === 'lan-file');
                  }}
                  onKeepCurrent={() => setShowPlacement(false)}
                  onOpenCkeySettings={onOpenSettings}
                />
              )}

              {/* Optional Multi-Point Room Expansion */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMultiPointMode(true);
                    void startSession(transportMode === 'lan-file');
                  }}
                  className="text-[#9EA6B5] hover:text-[#FFB55C] transition-colors"
                >
                  + Mở rộng vùng nghe (đo thêm trái/phải 30–50 cm)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMultiPointMode(false);
                    void startSession(false);
                  }}
                  className="text-[#9EA6B5] hover:text-[#F5F2EB] transition-colors"
                >
                  Đo lại từ đầu
                </button>
              </div>
            </div>
          )}

          {/* ERROR / CANCELLED VIEW */}
          {(phase === 'ERROR' || phase === 'CANCELLED') && (
            <div className="py-6 text-center space-y-4">
              <AlertTriangle className="w-10 h-10 text-[#FFB55C] mx-auto" />
              <div className="space-y-1 max-w-md mx-auto">
                <p className="text-base font-semibold">
                  {phase === 'CANCELLED' ? 'Đã dừng phiên đo' : 'Chưa hoàn tất phép đo'}
                </p>
                <p className="text-xs text-[#B7BDC9] leading-relaxed">
                  {errorLine || statusLine}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startSession(false)}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FFB55C] hover:bg-[#FFC47A] text-[#101216] text-xs font-bold"
                >
                  Quét lại bằng iPhone
                </button>
                <button
                  type="button"
                  onClick={() => void startSession(true)}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 text-xs font-medium"
                >
                  Dùng chế độ nhập bản thu
                </button>
              </div>
            </div>
          )}

          {/* Inline Warnings / Errors */}
          {warningLine && (
            <div className="rounded-xl bg-[#FBBF24]/10 border border-[#FBBF24]/30 px-3.5 py-2.5 text-xs text-[#FDE68A]">
              {warningLine}
            </div>
          )}
          {errorLine && phase !== 'ERROR' && (
            <div role="alert" className="rounded-xl bg-red-500/12 border border-red-400/30 px-3.5 py-2.5 text-xs text-red-200">
              {errorLine}
            </div>
          )}
        </div>

        {/* Clean Footer */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-3.5 border-t border-white/8 bg-[#14171D]">
          <span className="text-[11px] text-[#8D96A5] truncate">
            {activeProfile
              ? `${activeProfile.reports.length} điểm đo · ${isVerified ? 'Đã xác minh' : 'Dự kiến'}`
              : 'Không thay đổi âm lượng vật lý Windows'}
          </span>

          <div className="flex items-center gap-2 shrink-0">
            {phase === 'COMMITTED' || phase === 'ROLLBACK' ? (
              <button
                type="button"
                onClick={() => onClose(true)}
                className="min-h-[40px] px-5 py-2 rounded-xl bg-[#FFB55C] hover:bg-[#FFC47A] text-[#101216] text-xs font-bold transition-colors"
              >
                Xong — Về nghe nhạc
              </button>
            ) : (
              <button
                type="button"
                onClick={() => (isActivelyMeasuring ? void handleEmergencyStop(true) : onClose(false))}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-white/8 hover:bg-white/14 text-xs font-medium text-[#F5F2EB]"
              >
                Đóng
              </button>
            )}
          </div>
        </div>

        {/* Hidden PC Audio Recording Input */}
        <input
          ref={pcFileInputRef}
          type="file"
          accept=".wav,.m4a,.mp4,.mp3,audio/*"
          className="hidden"
          onChange={(e) => {
            void handlePcFileImport(e.target.files?.[0] ?? null);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}
