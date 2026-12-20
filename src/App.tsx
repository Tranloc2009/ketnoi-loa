import { PhoneSync } from './PhoneSync';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  AudioWaveform,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  ListMusic,
  Pause,
  Play,
  Plus,
  Radio,
  Repeat,
  Repeat1,
  ScanLine,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AudioModeId,
  AudioOutputFormatInfo,
  AudioSourceMode,
  BrowserCaptureState,
  CalibrationMeasurement,
  DiscoveredEndpoint,
  FlacTrackMetadata,
  GraphicsQuality,
  NativeDiagnosticsSnapshot,
  NativeEngineStatus,
  RepeatMode,
  SpeakerConfig,
  SpeakerProfilePreset,
  StageThemeId,
  SyncQualityStatus,
} from './types/syncbeat';
import {
  bytesToDataUrl,
  formatQualityBadge,
  isFlacBuffer,
  parseFlacMetadata,
  parseWavHeader,
  stripFileExtension,
} from './audio/flacParser';
import {
  applyStageLayoutToSpeakers,
  clampDelayMs,
  computeLatencyCompensation,
  formatDuration,
} from './audio/syncEngine';
import { DEMO_SPEAKER_SEEDS, matchSpeakerAsset } from './audio/speakerRegistry';
import { getStageTheme } from './audio/stageThemes';
import {
  deleteTrackFromLibrary,
  loadLibraryTracks,
  loadPersistedState,
  loadTrackBlob,
  savePersistedState,
  saveTrackToLibrary,
} from './audio/persistence';
import { SyncBeatWebAudioEngine } from './audio/webAudioEngine';
import {
  DEFAULT_NATIVE_LOOPBACK_URL,
  applyNativeV3Dsp,
  attachNativeOutput,
  controlNativePlayback,
  deriveTruthfulSpeakerStatus,
  detachNativeOutput,
  fetchCkeyModels,
  fetchCkeyStatus,
  fetchNativeDevices,
  fetchNativeDiagnostics,
  openNativePcmSocket,
  makeStableSpeakerEqKey,
  probeWindowsNativeEngine,
  pushEqToNativeEngine,
  resetNativeV3Dsp,
  resolveRuntimeBackendLabel,
  selectNativeSource,
  setNativeMasterVolume,
  subscribeNativeDiagnostics,
  updateNativeOutput,
  type NativeCkeyModelInfo,
  type NativeCkeyStatus,
} from './audio/nativeBridge';
import {
  buildNativeV3DspPayload,
  computeManualEqFingerprint,
  loadPreviousRoomProfileV3,
  loadRoomProfileOrMigrateLegacy,
  saveRoomProfileV3,
} from './audio/roomProfileStore';
import {
  buildRoomCalibrationPlan,
  type RoomProfileV3,
  type TargetCurveId,
} from './audio/v3DspPlanner';
import { OneScanCalibrationModal } from './components/OneScanCalibrationModal';
import {
  cloneEqConfig,
  createFlatEqConfig,
  type EqPresetDefinition,
  type ParametricEqConfig,
} from './audio/parametricEq';
import { AudioStage3D, type StagePerfMetrics } from './stage/AudioStage3D';
import { AddSpeakerModal } from './components/AddSpeakerModal';
import { SpeakerInspector } from './components/SpeakerInspector';
import { SyncModal } from './components/SyncModal';
import { FlacLibraryDrawer, AlbumArtThumb } from './components/FlacLibraryDrawer';
import { SettingsDrawer } from './components/SettingsDrawer';
import { ParametricEqModal } from './components/ParametricEqModal';

function detectBrowserHint(): string {
  if (typeof navigator === 'undefined') return 'Trình duyệt';
  const ua = navigator.userAgent;
  if (ua.includes('Edg/')) return 'Microsoft Edge';
  if (ua.includes('Chrome/')) return 'Google Chrome';
  if (ua.includes('Firefox/')) return 'Firefox';
  return 'Trình duyệt web';
}

function hydrateSpeakers(
  saved: Array<Omit<SpeakerConfig, 'liveLevel' | 'status'>>,
): SpeakerConfig[] {
  const hydrated: SpeakerConfig[] = saved.map((s) => ({
    ...s,
    sourceNamespace: s.sourceNamespace ?? (s.isDemo ? 'demo' : 'web'),
    routingMode: s.routingMode ?? (s.isDemo ? 'demo' : 'routed-to-default'),
    rendererReady: s.rendererReady ?? Boolean(s.isDemo),
    status: s.muted ? 'MUTED' : s.isDemo ? 'READY' : 'AVAILABLE',
    liveLevel: 0,
  }));
  return applyStageLayoutToSpeakers(hydrated);
}

function EarSync({ phoneFirst, pair, diagnostics, ensure, onFinish, onManual, url, muted }: {
  phoneFirst: boolean;
  pair: SpeakerConfig[];
  diagnostics: NativeDiagnosticsSnapshot | null;
  ensure: () => Promise<boolean>;
  onFinish: (result?: SpeakerConfig[]) => void;
  onManual: () => void;
  url: string;
  muted: boolean;
}) {
  const [phone,setPhone]=useState(phoneFirst);
  const [first, second] = pair;
  const [offset, setOffset] = useState(() => Math.max(-300, Math.min(300, Math.round(
    first.manualDelayMs + first.compensationDelayMs - second.manualDelayMs - second.compensationDelayMs))));
  const [step, setStep] = useState(100);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [previewed, setPreviewed] = useState(false);
  const [a,b] = [Math.max(-300, offset-step),Math.min(300,offset+step)];
  const config = (ms: number) => pair.map((sp,i) => ({ ...sp,
    compensationDelayMs: 0, measuredLatencyMs: null,
    manualDelayMs: Math.max(0, i === 0 ? ms : -ms) }));
  const send = async (list: SpeakerConfig[]) => {
    const ok = await Promise.all(list.map(sp => updateNativeOutput(sp,url)));
    if (!ok.every(Boolean)) throw new Error('Mất kết nối loa. Kiểm tra lại Bluetooth.');
  };
  const audition = async (ms: number) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (muted || pair.some(s => s.muted || !s.volume)) throw new Error('Bật tiếng và kiểm tra âm lượng của cả hai loa trước.');
      if (!await ensure()) throw new Error('Cần hai loa Windows đang kết nối.');
      setPreviewed(true);
      await send(config(ms));
      const result = await selectNativeSource({kind:'test-tone',frequencyHz:0,durationSec:3.1},url);
      if (!result.ok) throw new Error(result.error || 'Không phát được nhịp.');
      setLast(ms);
      await new Promise(resolve => window.setTimeout(resolve,3500));
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  };
  const finish = async (save: boolean, manual = false) => {
    if (busy) return;
    setBusy(true);
    try {
      if (previewed) await controlNativePlayback('stop',undefined,url);
      if (save && !await ensure()) throw new Error('Không thể mở cả hai loa.');
      if (save || previewed) await send(save ? config(offset) : pair);
      if (manual) onManual(); else onFinish(save ? config(offset) : undefined);
    } catch (err) {
      if (!save) { onFinish(); return; }
      setError(String(err));
    } finally { setBusy(false); }
  };
  const choose = (value: number) => {
    setOffset(value); setStep(Math.max(1,Math.round(step/2))); setLast(null);
  };
  const btn='rounded-xl px-3 py-2 bg-white/10 hover:bg-white/15 disabled:opacity-40 text-sm';
  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3">
    <section role="dialog" aria-modal="true" aria-label="Đồng bộ bằng tai" className="max-h-[92vh] overflow-auto w-full max-w-lg bg-[#16191f] text-white rounded-3xl p-5 shadow-2xl space-y-4">
      <div className="flex justify-between items-center"><h2 className="text-xl font-semibold">{phone?'Cân loa bằng QR':'Đồng bộ bằng tai'}</h2>
        <button disabled={busy} className={btn} onClick={()=>void finish(false)}>Hủy</button></div>
      {!phone && <p className="text-sm text-white/75">Auto Sync cân bằng bộ đệm và bù trôi liên tục. Ngồi tại vị trí nghe, giảm âm lượng rồi thử A và B. Chọn bản nghe như một tiếng gõ duy nhất.</p>}
      {pair.map((sp,i)=>{
        const branch=diagnostics?.branches.find(x=>x.endpointId===sp.endpointId);
        return <div key={sp.id} className="flex justify-between items-center text-sm gap-2">
          <div>{sp.customName || sp.name}<div className="text-xs text-white/60">{branch?.rendererReady ? 'Bộ đệm '+branch.bufferFillMs+' ms · Bù trôi '+branch.driftPpm+' ppm' : 'Chờ mở loa'}</div></div>
          <strong className="text-[#f2ab51] whitespace-nowrap">+{Math.max(0,i===0?offset:-offset)} ms</strong></div>;
      })}
      {phone ? <PhoneSync offset={offset} busy={busy}
        stop={()=>controlNativePlayback('stop',undefined,url)}
        start={async()=>{
          if(muted||pair.some(s=>s.muted||!s.volume)||!first.endpointId)throw Error('Kiểm tra âm lượng và loa trước.');
          if(!await ensure())throw Error('Kiểm tra kết nối hai loa.');
          setPreviewed(true);
          await send(config(offset));
          const r=await selectNativeSource({kind:'test-tone',frequencyHz:1,durationSec:30,endpointId:first.endpointId},url);
          if(!r.ok)throw Error(r.error||'Không phát được tiếng đo.');
        }}
        apply={async ms=>{setBusy(true);try{await send(config(ms));setOffset(ms)}catch(e){await send(config(offset));throw e}finally{setBusy(false)}}}
        save={()=>void finish(true)} back={()=>setPhone(false)}/> : <>
      <button className={btn} disabled={busy} onClick={()=>setPhone(true)}>Quét QR bằng iPhone</button>
      <div className="grid grid-cols-2 gap-2">
        {[a,b].map((ms,i)=><div key={i} className="grid gap-2">
          <button disabled={busy} className={btn} onClick={()=>void audition(ms)}>Nghe {i?'B':'A'} · {ms>0?'+':''}{ms} ms</button>
          <button disabled={busy} className={btn} onClick={()=>choose(ms)}>Chọn {i?'B':'A'}</button>
        </div>)}
      </div>
      <p className="text-xs text-white/70">{busy?'Đang xử lý…':last!==null?'Vừa nghe '+last+' ms':'Bước so sánh ±'+step+' ms'} · Số dương làm trễ loa trên, số âm làm trễ loa dưới.</p>
      <input aria-label="Bù trễ tương đối" type="range" min="-300" max="300" step="1" value={offset} disabled={busy} onChange={e=>setOffset(Number(e.currentTarget.value))} className="w-full accent-[#E89A3C]"/>
      <div className="flex gap-2 justify-center">
        <button className={btn} disabled={busy} onClick={()=>setOffset(Math.max(-300,offset-1))}>−1 ms</button>
        <button className={btn} disabled={busy} onClick={()=>void audition(offset)}>Nghe mức đang chọn</button>
        <button className={btn} disabled={busy} onClick={()=>setOffset(Math.min(300,offset+1))}>+1 ms</button>
      </div>
      </>}
      {error && <p role="alert" className="text-red-300 text-sm">{error}</p>}
      {!phone && <div className="flex justify-between gap-2">
        <button disabled={busy} className={btn} onClick={()=>void finish(false,true)}>Chỉnh thủ công</button>
        <button disabled={busy} className="px-4 py-2 rounded-xl bg-[#E89A3C] text-black font-semibold disabled:opacity-40" onClick={()=>void finish(true)}>Lưu cho cặp loa</button>
      </div>}
    </section>
  </div>;
}

export default function App() {
  const initialPersisted = useMemo(() => loadPersistedState(), []);
  const engineRef = useRef<SyncBeatWebAudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SyncBeatWebAudioEngine();
  }

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<AudioSourceMode>(initialPersisted.sourceMode);
  const [audioMode, setAudioMode] = useState<AudioModeId>(initialPersisted.audioMode);
  const [stageTheme, setStageTheme] = useState<StageThemeId>(initialPersisted.stageTheme);
  const [graphicsQuality, setGraphicsQuality] = useState<GraphicsQuality>(
    initialPersisted.graphicsQuality,
  );
  const [masterVolume, setMasterVolume] = useState(initialPersisted.masterVolume);
  const [masterMuted, setMasterMuted] = useState(initialPersisted.masterMuted);
  const [ecoPaused, setEcoPaused] = useState(false);

  const [speakers, setSpeakers] = useState<SpeakerConfig[]>(() =>
    hydrateSpeakers(initialPersisted.speakers),
  );
  const [selectedSpeakerId, setSelectedSpeakerId] = useState<string | null>(null);

  const [profiles, setProfiles] = useState<SpeakerProfilePreset[]>(initialPersisted.profiles);
  const [activeProfileId, setActiveProfileId] = useState(initialPersisted.activeProfileId);
  const [syncQuality, setSyncQuality] = useState<SyncQualityStatus>(initialPersisted.syncQuality);
  const [lastCalibratedAt, setLastCalibratedAt] = useState<number | null>(
    initialPersisted.lastCalibratedAt,
  );

  // Playback & Library state
  const [isPlaying, setIsPlaying] = useState(false);
  const [tracks, setTracks] = useState<FlacTrackMetadata[]>([]);
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>(initialPersisted.repeatMode);
  const [shuffle, setShuffle] = useState(initialPersisted.shuffle);
  const [outputFormat, setOutputFormat] = useState<AudioOutputFormatInfo>(() =>
    engineRef.current!.getOutputFormatInfo(),
  );

  // Browser YouTube Capture state
  const [captureState, setCaptureState] = useState<BrowserCaptureState>({
    active: false,
    signalDetected: false,
    sourceLabel: null,
    browserHint: detectBrowserHint(),
    error: null,
    echoGuardTipVisible: false,
  });

  // Parametric EQ Pro state (Master + Per-Speaker + Custom Presets)
  const [masterEq, setMasterEq] = useState<ParametricEqConfig>(initialPersisted.masterEq);
  const [speakerEqMap, setSpeakerEqMap] = useState<Record<string, ParametricEqConfig>>(
    initialPersisted.speakerEqMap,
  );
  const [customEqPresets, setCustomEqPresets] = useState<EqPresetDefinition[]>(
    initialPersisted.customEqPresets,
  );
  const [eqModalOpen, setEqModalOpen] = useState(false);
  const [eqTargetId, setEqTargetId] = useState<'master' | string>('master');

  // UI overlays & UX
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [addSpeakerOpen, setAddSpeakerOpen] = useState(false);
  const [phoneFirst, setPhoneFirst] = useState(false);
  const [earOpen, setEarOpen] = useState(false);
  const [roomCalOpen, setRoomCalOpen] = useState(false);
  const [roomCalView, setRoomCalView] = useState<'calibrate' | 'results' | 'placement'>('calibrate');
  const [roomProfile, setRoomProfile] = useState<RoomProfileV3 | null>(null);
  const [presetPopoverOpen, setPresetPopoverOpen] = useState(false);
  const [measuringPaused, setMeasuringPaused] = useState(false);
  const [youtubeNeedsReshare, setYoutubeNeedsReshare] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'general' | 'ai-relay' | 'diagnostics'>('general');
  const [dragActive, setDragActive] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Native DPAPI CKEY state (key NEVER touches browser!)
  const [ckeyStatus, setCkeyStatus] = useState<NativeCkeyStatus | null>(null);
  const [ckeyModels, setCkeyModels] = useState<NativeCkeyModelInfo[]>([]);
  const [stagePerf, setStagePerf] = useState<StagePerfMetrics | null>(null);
  const preCalPlaybackRef = useRef<{ mode: 'flac' | 'youtube'; wasPlaying: boolean; positionSec: number } | null>(null);

  const [nativeStatus, setNativeStatus] = useState<NativeEngineStatus>({
    connected: false,
    url: DEFAULT_NATIVE_LOOPBACK_URL,
    version: null,
    osHint: null,
    processLoopbackSupported: false,
    sessionTokenReady: false,
    lastCheckedAt: null,
    error: null,
  });
  const [nativeDiagnostics, setNativeDiagnostics] = useState<NativeDiagnosticsSnapshot | null>(null);

  const activeTheme = useMemo(() => getStageTheme(stageTheme), [stageTheme]);
  const isLightTheme = activeTheme.isLight;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Resolve per-speaker EQ by stable endpoint key (win:/web:/demo:) with legacy speaker.id fallback
  const resolvedSpeakerEqById = useMemo(() => {
    const map: Record<string, ParametricEqConfig> = {};
    for (const sp of speakers) {
      const stableKey = makeStableSpeakerEqKey(sp);
      const cfg = speakerEqMap[stableKey] ?? speakerEqMap[sp.id];
      if (cfg) {
        map[sp.id] = cfg;
      }
    }
    return map;
  }, [speakers, speakerEqMap]);

  const runtimeBackend = useMemo(
    () => resolveRuntimeBackendLabel(nativeStatus.connected, speakers),
    [nativeStatus.connected, speakers],
  );

  const acousticVerified = useMemo(
    () => syncQuality === 'calibrated' && speakers.some((s) => s.measuredLatencyMs !== null),
    [syncQuality, speakers],
  );

  // Keep engine synced with speakers, master volume, and EQ mode
  useEffect(() => {
    engineRef.current?.syncSpeakers(nativeStatus.connected ? [] : speakers);
  }, [speakers, nativeStatus.connected]);

  useEffect(() => {
    engineRef.current?.setMasterVolume(masterVolume, masterMuted);
    if (nativeStatus.connected) {
      void setNativeMasterVolume(masterVolume, masterMuted, nativeStatus.url);
    }
  }, [masterVolume, masterMuted, nativeStatus.connected, nativeStatus.url]);

  useEffect(() => {
    engineRef.current?.setAudioMode(audioMode);
  }, [audioMode]);

  useEffect(() => {
    engineRef.current?.setMasterEq(masterEq);
    if (nativeStatus.connected) {
      void pushEqToNativeEngine('master', masterEq, nativeStatus.url);
    }
  }, [masterEq, nativeStatus.connected, nativeStatus.url]);

  useEffect(() => {
    engineRef.current?.syncAllSpeakerEqs(resolvedSpeakerEqById);
  }, [resolvedSpeakerEqById]);

  // Subscribe to Windows Native SSE diagnostics & load DPAPI CKEY status when connected
  useEffect(() => {
    if (!nativeStatus.connected) {
      setNativeDiagnostics(null);
      setCkeyStatus(null);
      setCkeyModels([]);
      return;
    }
    void fetchCkeyStatus(nativeStatus.url).then((st) => {
      setCkeyStatus(st);
      if (st?.configured) {
        void fetchCkeyModels(nativeStatus.url).then((m) => {
          if (m.ok) setCkeyModels(m.models);
        });
      }
    });
    const unsub = subscribeNativeDiagnostics(
      (snap) => {
        setNativeDiagnostics(snap);
      },
      undefined,
      nativeStatus.url,
    );
    return unsub;
  }, [nativeStatus.connected, nativeStatus.url]);

  // Persist user configuration (speaker list, delay profiles, theme, mode, volume, Parametric EQ)
  useEffect(() => {
    savePersistedState({
      sourceMode,
      audioMode,
      stageTheme,
      graphicsQuality,
      masterVolume,
      masterMuted,
      speakers: speakers.map(({ liveLevel: _l, status: _s, ...rest }) => rest),
      activeProfileId,
      profiles,
      syncQuality,
      lastCalibratedAt,
      repeatMode,
      shuffle,
      trayEcoHintDismissed: false,
      masterEq,
      speakerEqMap,
      customEqPresets,
    });
  }, [
    sourceMode,
    audioMode,
    stageTheme,
    graphicsQuality,
    masterVolume,
    masterMuted,
    speakers,
    activeProfileId,
    profiles,
    syncQuality,
    lastCalibratedAt,
    repeatMode,
    shuffle,
    masterEq,
    speakerEqMap,
    customEqPresets,
  ]);

  // Initial load: IndexedDB FLAC library only (probe Windows Native manually in Settings or via ?native=1 to avoid ERR_CONNECTION_REFUSED in web-only mode)
  useEffect(() => {
    void loadLibraryTracks().then((saved) => {
      if (saved.length > 0) {
        setTracks(saved);
        setCurrentTrackId(saved[0].id);
        setDurationSec(saved[0].durationSec);
      }
    });
    if (typeof window !== 'undefined' && window.location.search.includes('native=1')) {
      let cancelled = false;
      void (async () => {
        for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
          const status = await probeWindowsNativeEngine(DEFAULT_NATIVE_LOOPBACK_URL, 3500);
          if (cancelled) return;
          if (status.connected || attempt === 2) {
            setNativeStatus(prev => prev.connected ? prev : status);
            return;
          }
          await new Promise(resolve => window.setTimeout(resolve, 400));
        }
      })();
      return () => {
        cancelled = true;
        engineRef.current?.dispose();
      };
    }

    return () => {
      engineRef.current?.dispose();
    };
  }, []);

  // Poll playback position, capture signal, and reconcile truthful speaker statuses (6 Hz)
  useEffect(() => {
    const id = window.setInterval(() => {
      const engine = engineRef.current;
      if (!engine) return;
      if (sourceMode === 'flac' && isPlaying) {
        setPositionSec(engine.getPlaybackPositionSec());
      }
      const engineSignal = engine.telemetry.hasSignal;
      if (captureState.active) {
        const nativeSig = nativeStatus.connected && Boolean(nativeDiagnostics?.source?.hasSignal);
        const hasSig = nativeStatus.connected ? nativeSig : engineSignal;
        setCaptureState((prev) =>
          prev.signalDetected === hasSig ? prev : { ...prev, signalDetected: hasSig },
        );
      }

      // Truthful speaker status reconciliation from real branch telemetry
      const webSnaps = engine.getBranchRuntimeSnapshots();
      const nativeBranches = new Map(
        (nativeDiagnostics?.branches ?? []).map((b) => [b.endpointId, b]),
      );
      const sourceActive = isPlaying || captureState.active;
      const nativeSourceRunning =
        ['CAPTURING_WITH_SIGNAL', 'CAPTURING_SILENCE', 'FILE_PLAYING'].includes(nativeDiagnostics?.source?.state ?? '');

      setSpeakers((prev) => {
        let changed = false;
        const next = prev.map((sp) => {
          const isNativeBranch = nativeStatus.connected && sp.sourceNamespace === 'win';
          if (isNativeBranch) {
            const nb = nativeBranches.get(sp.endpointId);
            const nextStatus = nb
              ? deriveTruthfulSpeakerStatus({
                  muted: sp.muted || nb.state === 'MUTED',
                  disconnected: nb.state === 'DISCONNECTED',
                  rendererReady: nb.rendererReady,
                  hasError: Boolean(nb.lastError) || nb.state === 'ERROR',
                  sourceActive: nativeSourceRunning || sourceActive,
                  signalDetected: nb.hasSignal && nb.submittedFrames > 0,
                })
              : sp.muted
                ? 'MUTED'
                : 'AVAILABLE';
            const nextRouting: SpeakerConfig['routingMode'] = nb?.lastError
              ? 'error'
              : 'native-wasapi';
            const nextReady = nb?.rendererReady ?? false;
            const nextFrames = nb?.submittedFrames ?? sp.submittedFrames ?? 0;
            const nextUnderruns = nb?.underrunSamples ?? sp.underrunCount;
            const nextErr = nb?.lastError ?? null;
            if (
              sp.status !== nextStatus ||
              sp.routingMode !== nextRouting ||
              sp.rendererReady !== nextReady ||
              sp.submittedFrames !== nextFrames ||
              sp.underrunCount !== nextUnderruns ||
              (sp.lastError ?? null) !== nextErr
            ) {
              changed = true;
              return {
                ...sp,
                status: nextStatus,
                routingMode: nextRouting,
                rendererReady: nextReady,
                submittedFrames: nextFrames,
                underrunCount: nextUnderruns,
                lastError: nextErr,
              };
            }
            return sp;
          }

          const ws = webSnaps[sp.id];
          const nextRouting = ws?.routingMode ?? (sp.isDemo ? 'demo' : 'routed-to-default');
          const nextReady = ws?.rendererReady ?? Boolean(sp.isDemo);
          const nextErr = ws?.lastError ?? null;
          const nextStatus = deriveTruthfulSpeakerStatus({
            muted: sp.muted,
            disconnected: sp.status === 'DISCONNECTED',
            rendererReady: nextReady,
            hasError: Boolean(nextErr),
            sourceActive,
            signalDetected: engineSignal,
          });
          if (
            sp.status !== nextStatus ||
            sp.routingMode !== nextRouting ||
            sp.rendererReady !== nextReady ||
            (sp.lastError ?? null) !== nextErr
          ) {
            changed = true;
            return {
              ...sp,
              status: nextStatus,
              routingMode: nextRouting,
              rendererReady: nextReady,
              lastError: nextErr,
            };
          }
          return sp;
        });
        return changed ? next : prev;
      });
    }, 180);
    return () => window.clearInterval(id);
  }, [sourceMode, isPlaying, captureState.active, nativeStatus.connected, nativeDiagnostics]);

  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === currentTrackId) ?? null,
    [tracks, currentTrackId],
  );

  // Reopen saved/missing endpoints before every new source. Never substitute a
  // browser/default endpoint for a Windows endpoint ID.
  const ensureNativeOutputs = useCallback(async (onlyEndpointId?: string) => {
    if (!onlyEndpointId && speakers.some((sp) => !sp.isDemo && sp.sourceNamespace !== 'win')) {
      showToast('Có loa lưu từ Web Fallback. Hãy xóa loa cũ và thêm lại từ danh sách thiết bị Windows.');
      return false;
    }
    const targets = speakers.filter((sp) => sp.sourceNamespace === 'win' && !sp.isDemo && (!onlyEndpointId || sp.endpointId === onlyEndpointId));
    if (targets.length === 0) {
      showToast('Hãy thêm loa Windows thật trước khi phát nhạc.');
      return false;
    }
    const snapshot = await fetchNativeDiagnostics(nativeStatus.url);
    let ready = 0;
    const failed: string[] = [];
    for (const sp of targets) {
      const existing = snapshot?.branches.find((b) => b.endpointId === sp.endpointId);
      const result = existing?.rendererReady
        ? { ok: await updateNativeOutput(sp, nativeStatus.url), error: undefined }
        : await attachNativeOutput(sp, nativeStatus.url);
      if (result.ok) {
        ready++;
        const eq = resolvedSpeakerEqById[sp.id];
        if (eq) await pushEqToNativeEngine(sp.endpointId, eq, nativeStatus.url);
      } else failed.push(sp.name + (result.error ? ': ' + result.error : ''));
    }
    if (failed.length) showToast('Không mở được: ' + failed.join(', '));
    if (failed.length || !ready) return false;
    // Avoid playing to leftover endpoints from a different profile or test run.
    if (!onlyEndpointId) {
      const stale = snapshot?.branches.filter(b => !targets.some(sp => sp.endpointId === b.endpointId)) ?? [];
      for (const old of stale) {
        if (!await detachNativeOutput(old.endpointId, nativeStatus.url)) {
          showToast('Không gỡ được đầu ra cũ. Hãy kiểm tra lại danh sách loa.');
          return false;
        }
      }
    }
    return true;
  }, [speakers, nativeStatus.url, resolvedSpeakerEqById, showToast]);

  const prepareNativePlayback = useCallback(async () => {
    if (!nativeStatus.connected) {
      if (speakers.some((sp) => sp.sourceNamespace === 'win') ||
          window.location.search.includes('native=1')) {
        showToast('Native Engine chưa kết nối. Hãy mở lại ứng dụng Windows.');
        return false;
      }
      return true;
    }
    const engine = engineRef.current!;
    try {
      if (!(await ensureNativeOutputs())) return false;
      if (!engine.hasNativePcm()) {
        const socket = await openNativePcmSocket(nativeStatus.url);
        await engine.connectNativePcm(socket, () => {
          engine.pauseBuffer();
          engine.stopBrowserCapture();
          setIsPlaying(false);
          setCaptureState((prev) => ({ ...prev, active: false, signalDetected: false }));
          showToast('Kênh âm thanh WASAPI đã ngắt. Hãy bấm phát lại.');
        });
      }
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không mở được kênh PCM native.');
      return false;
    }
  }, [nativeStatus.connected, nativeStatus.url, speakers, ensureNativeOutputs, showToast]);

  // Keep the master transport alive during pauses and ordinary source changes.
  // The worklet sends silent frames until the next source starts.
  useEffect(() => {
    if (isPlaying || captureState.active) return;
    const idle = window.setTimeout(() => engineRef.current?.disconnectNativePcm(), 60000);
    return () => window.clearTimeout(idle);
  }, [isPlaying,captureState.active]);

  // Select & decode a track from library
  const loadTrackAndPlay = useCallback(
    async (trackId: string, autoPlay: boolean) => {
      const engine = engineRef.current;
      const track = tracks.find((t) => t.id === trackId);
      if (!engine || !track) return;

      engine.stopBrowserCapture();
      engine.pauseBuffer();
      setIsPlaying(false);
      setCaptureState((prev) => ({ ...prev, active: false, signalDetected: false }));
      setSourceMode('flac');
      if (autoPlay && !(await prepareNativePlayback())) return;
      setCurrentTrackId(track.id);
      setPositionSec(0);
      setDurationSec(track.durationSec);

      if (track.isDemoSample) {
        const buf = engine.loadSynthesizedReferenceTrack(24);
        setDurationSec(buf.duration);
        setOutputFormat(engine.getOutputFormatInfo());
        if (autoPlay) {
          engine.playBuffer(0);
          setIsPlaying(true);
        }
        return;
      }

      const blob = await loadTrackBlob(track.id);
      if (!blob) {
        showToast('Không tìm thấy dữ liệu âm thanh của bài này trong bộ nhớ cục bộ.');
        return;
      }

      try {
        const decoded = await engine.decodeAudioBlob(blob);
        engine.loadDecodedBuffer(decoded);
        setDurationSec(decoded.duration);
        setOutputFormat(engine.getOutputFormatInfo());
        if (autoPlay) {
          engine.playBuffer(0);
          setIsPlaying(true);
        }
      } catch {
        showToast(`Trình duyệt không giải mã được "${track.fileName}".`);
      }
    },
    [tracks, showToast, prepareNativePlayback],
  );

  const handleNextTrack = useCallback(() => {
    if (tracks.length === 0) return;
    if (shuffle && tracks.length > 1) {
      const candidates = tracks.filter((t) => t.id !== currentTrackId);
      const next = candidates[Math.floor(Math.random() * candidates.length)];
      void loadTrackAndPlay(next.id, true);
      return;
    }
    const idx = tracks.findIndex((t) => t.id === currentTrackId);
    const nextIdx = (idx + 1) % tracks.length;
    if (nextIdx === 0 && repeatMode === 'off' && idx === tracks.length - 1) {
      setIsPlaying(false);
      setPositionSec(0);
      return;
    }
    void loadTrackAndPlay(tracks[nextIdx].id, true);
  }, [tracks, currentTrackId, shuffle, repeatMode, loadTrackAndPlay]);

  const handlePrevTrack = useCallback(() => {
    if (tracks.length === 0) return;
    const idx = tracks.findIndex((t) => t.id === currentTrackId);
    const prevIdx = idx <= 0 ? tracks.length - 1 : idx - 1;
    void loadTrackAndPlay(tracks[prevIdx].id, true);
  }, [tracks, currentTrackId, loadTrackAndPlay]);

  // Attach track-ended & capture-ended listeners
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setOnTrackEnded(() => {
      if (repeatMode === 'one' && currentTrackId) {
        void loadTrackAndPlay(currentTrackId, true);
      } else {
        handleNextTrack();
      }
    });
    engine.setOnCaptureEnded(() => {
      setCaptureState((prev) => ({
        ...prev,
        active: false,
        signalDetected: false,
        sourceLabel: null,
        echoGuardTipVisible: false,
      }));
      setIsPlaying(false);
    });
  }, [repeatMode, currentTrackId, loadTrackAndPlay, handleNextTrack]);

  // Load built-in real PCM reference track so users can hear audio & see real FFT immediately
  const handleLoadReferenceTrack = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.stopBrowserCapture();
    setCaptureState((prev) => ({ ...prev, active: false, signalDetected: false }));
    if (!(await prepareNativePlayback())) return;
    const buf = engine.loadSynthesizedReferenceTrack(24);
    const meta: FlacTrackMetadata = {
      id: 'syncbeat-pcm-reference',
      title: 'Bản thử âm thanh gốc (PCM)',
      artist: 'SYNCBEAT Acoustic Reference',
      album: 'Kiểm thử đồng bộ & EQ',
      durationSec: buf.duration,
      fileName: 'syncbeat_reference_pcm.wav',
      fileSizeBytes: Math.round(buf.duration * buf.sampleRate * 4),
      codec: 'SYNTH',
      bitDepth: 32,
      sampleRateHz: buf.sampleRate,
      channels: 2,
      coverDataUrl: null,
      addedAt: Date.now(),
      isStoredLocally: false,
      isDemoSample: true,
    };
    setTracks((prev) => {
      const exists = prev.some((t) => t.id === meta.id);
      return exists ? prev : [meta, ...prev];
    });
    setCurrentTrackId(meta.id);
    setDurationSec(buf.duration);
    setPositionSec(0);
    setSourceMode('flac');
    setOutputFormat(engine.getOutputFormatInfo());
    engine.playBuffer(0);
    setIsPlaying(true);
    setLibraryOpen(false);
    showToast('Đang phát bản thử âm thanh PCM thật để kiểm tra loa và EQ.');
  }, [showToast, prepareNativePlayback]);

  // Import local FLAC / WAV / MP3 files (with real binary metadata & embedded cover parsing!)
  const handleImportFileList = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter((f) =>
        /\.(flac|wav|mp3|ogg|m4a)$/i.test(f.name),
      );
      if (files.length === 0) {
        showToast('Chỉ hỗ trợ file âm thanh (.flac, .wav, .mp3, .ogg, .m4a).');
        return;
      }

      if (!nativeStatus.connected && files.some((f) => f.size > 80 * 1024 * 1024)) {
        showToast(
          'Cảnh báo Web Fallback: File lớn > 80 MB sẽ giải mã toàn bộ vào RAM trình duyệt. Khuyên dùng Windows Native Engine để đọc theo luồng.',
        );
      }

      const engine = engineRef.current!;
      const added: FlacTrackMetadata[] = [];

      for (const file of files) {
        const lower = file.name.toLowerCase();
        const headerSlice = await file.slice(0, Math.min(file.size, 2 * 1024 * 1024)).arrayBuffer();

        let codec: FlacTrackMetadata['codec'] = 'MP3';
        let title = stripFileExtension(file.name);
        let artist = 'Nghệ sĩ chưa rõ';
        let album = '';
        let bitDepth: number | null = null;
        let sampleRateHz: number | null = null;
        let channels: number | null = null;
        let duration = 0;
        let coverDataUrl: string | null = null;

        if (lower.endsWith('.flac') || isFlacBuffer(headerSlice)) {
          codec = 'FLAC';
          const parsed = parseFlacMetadata(headerSlice);
          if (parsed.valid) {
            title = parsed.title || title;
            artist = parsed.artist || artist;
            album = parsed.album || album;
            bitDepth = parsed.bitDepth;
            sampleRateHz = parsed.sampleRateHz;
            channels = parsed.channels;
            duration = parsed.durationSec;
            if (parsed.coverBytes && parsed.coverMime) {
              coverDataUrl = bytesToDataUrl(parsed.coverBytes, parsed.coverMime);
            }
          }
        } else if (lower.endsWith('.wav')) {
          codec = 'WAV';
          const wav = parseWavHeader(headerSlice);
          bitDepth = wav.bitDepth;
          sampleRateHz = wav.sampleRateHz;
          channels = wav.channels;
        }

        const meta: FlacTrackMetadata = {
          id: `trk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          title,
          artist,
          album,
          durationSec: duration,
          fileName: file.name,
          fileSizeBytes: file.size,
          codec,
          bitDepth,
          sampleRateHz,
          channels,
          coverDataUrl,
          addedAt: Date.now(),
          isStoredLocally: false,
        };

        const stored = await saveTrackToLibrary(meta, file);
        meta.isStoredLocally = stored;
        added.push(meta);
      }

      setTracks((prev) => [...prev, ...added]);
      engine.stopBrowserCapture();
      setCaptureState((prev) => ({ ...prev, active: false, signalDetected: false }));
      engine.pauseBuffer();
      setIsPlaying(false);
      setSourceMode('flac');
      const first = added[0];
      if (first) {
        setCurrentTrackId(first.id);
        setPositionSec(0);
        try {
          const decoded = await engine.decodeAudioBlob(files[0]);
          engine.loadDecodedBuffer(decoded);
          setDurationSec(decoded.duration);
          setOutputFormat(engine.getOutputFormatInfo());
          setTracks((prev) =>
            prev.map((t) =>
              t.id === first.id ? { ...t, durationSec: decoded.duration } : t,
            ),
          );
          if (await prepareNativePlayback()) {
            engine.playBuffer(0);
            setIsPlaying(true);
          } else return;
        } catch {
          showToast(`Đã import ${added.length} bài (một số định dạng cần giải mã native).`);
          return;
        }
      }
      showToast(`Đã import ${added.length} bài hát vào thư viện cục bộ.`);
    },
    [showToast, nativeStatus.connected, prepareNativePlayback],
  );

  // Capture the selected browser tab and route it to the same PCM bus as FLAC.
  const handleToggleBrowserCapture = useCallback(async () => {
    const engine = engineRef.current!;
    if (captureState.active) {
      engine.stopBrowserCapture();
      setCaptureState((prev) => ({
        ...prev,
        active: false,
        signalDetected: false,
        sourceLabel: null,
        echoGuardTipVisible: false,
        suppressLocalAudioApplied: false,
      }));
      setIsPlaying(false);
      return;
    }

    // Pause FLAC playback if switching to YouTube capture
    if (isPlaying) {
      engine.pauseBuffer();
      setIsPlaying(false);
    }

    // Tab capture supplies a single PCM stream to the native fan-out, including Windows 10.
    const res = await engine.startBrowserCapture();
    setOutputFormat(engine.getOutputFormatInfo());
    if (!res.ok) {
      setCaptureState((prev) => ({ ...prev, active: false, error: res.error }));
      if (res.error) showToast(res.error);
      return;
    }

    if (!(await prepareNativePlayback())) {
      engine.stopBrowserCapture();
      return;
    }

    setCaptureState({
      active: true,
      signalDetected: false,
      sourceLabel: res.sourceLabel,
      browserHint: detectBrowserHint(),
      error: null,
      echoGuardTipVisible: !res.suppressLocalAudioApplied,
      suppressLocalAudioApplied: res.suppressLocalAudioApplied,
    });
    setIsPlaying(true);
    showToast(
      res.suppressLocalAudioApplied
        ? 'Đã kết nối âm thanh từ thẻ trình duyệt (đã tự tắt âm gốc chống vang).'
        : 'Đã kết nối âm thanh từ thẻ trình duyệt. Nếu nghe vang, kiểm tra tùy chọn chia sẻ âm thanh của thẻ.',
    );
  }, [
    captureState.active,
    isPlaying,
    prepareNativePlayback,
    showToast,
  ]);

  // Main Transport Play/Stop button
  const handleMainPlayToggle = useCallback(async () => {
    const engine = engineRef.current!;
    if (sourceMode === 'youtube') {
      await handleToggleBrowserCapture();
      return;
    }

    if (isPlaying) {
      engine.pauseBuffer();
      setIsPlaying(false);
      return;
    }

    if (engine.hasLoadedBuffer()) {
      if (!(await prepareNativePlayback())) return;
      engine.playBuffer(positionSec);
      setOutputFormat(engine.getOutputFormatInfo());
      setIsPlaying(true);
    } else if (currentTrack) {
      await loadTrackAndPlay(currentTrack.id, true);
    } else {
      handleLoadReferenceTrack();
    }
  }, [
    sourceMode,
    isPlaying,
    positionSec,
    currentTrack,
    handleToggleBrowserCapture,
    loadTrackAndPlay,
    handleLoadReferenceTrack,
    prepareNativePlayback,
  ]);

  const forgetEarPair = useCallback(() => {
    const ids = speakers.filter(sp=>sp.sourceNamespace==='win' && !sp.isDemo).map(sp=>sp.endpointId).sort();
    if (ids.length===2) try {localStorage.removeItem('syncbeat:ear:v1:'+JSON.stringify(ids));} catch {}
  }, [speakers]);

  // Speaker CRUD & real DSP updates
  const handleAddEndpoint = useCallback(
    (ep: DiscoveredEndpoint) => {
      const ns = ep.sourceNamespace ?? (nativeStatus.connected ? 'win' : 'web');
      const asset = matchSpeakerAsset(ep.label);
      const created: SpeakerConfig = {
        id: `sp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        endpointId: ep.endpointId,
        sourceNamespace: ns,
        name: ep.label,
        brand: asset.brand,
        model: asset.model,
        connectionType: ep.connectionType,
        assetId: asset.assetId,
        status: 'AVAILABLE',
        routingMode: ns === 'win' ? 'native-wasapi' : 'routed-to-default',
        rendererReady: false,
        submittedFrames: 0,
        volume: 0.85,
        muted: false,
        channelRole: 'stereo',
        manualDelayMs: 0,
        measuredLatencyMs: null,
        compensationDelayMs: 0,
        driftPpm: 0,
        underrunCount: 0,
        stagePosition: { x: 0, z: 0, rotationY: 0 },
        lastError: null,
        isDemo: false,
      };

      setSpeakers((prev) => {
        if (prev.some((s) => s.endpointId === ep.endpointId && (s.sourceNamespace ?? 'web') === ns)) {
          return prev;
        }
        return applyStageLayoutToSpeakers([...prev, created]);
      });

      if (ns === 'win' && nativeStatus.connected) {
        void attachNativeOutput(created, nativeStatus.url).then((res) => {
          if (!res.ok && res.error) {
            setSpeakers((prev) =>
              prev.map((s) =>
                s.id === created.id
                  ? { ...s, status: 'ERROR', routingMode: 'error', lastError: res.error ?? null }
                  : s,
              ),
            );
            showToast(`Không mở được luồng WASAPI cho "${ep.label}": ${res.error}`);
          }
        });
      }
      showToast(`Đã thêm "${ep.label}" vào sân khấu.`);
    },
    [nativeStatus.connected, nativeStatus.url, showToast],
  );

  const handleAddDemoSet = useCallback(() => {
    setSpeakers((prev) => {
      const existingIds = new Set(prev.map((s) => s.endpointId));
      const newOnes: SpeakerConfig[] = DEMO_SPEAKER_SEEDS.filter(
        (d) => !existingIds.has(`demo_${d.assetId}`),
      ).map((d, idx) => ({
        id: `demo_${d.assetId}_${Date.now()}_${idx}`,
        endpointId: `demo_${d.assetId}`,
        sourceNamespace: 'demo',
        name: d.name,
        brand: d.brand,
        model: d.model,
        connectionType: 'demo',
        assetId: d.assetId,
        status: 'READY',
        routingMode: 'demo',
        rendererReady: true,
        volume: 0.85,
        muted: false,
        channelRole: idx === 0 ? 'left' : idx === 2 ? 'right' : 'stereo',
        manualDelayMs: 0,
        measuredLatencyMs: null,
        compensationDelayMs: 0,
        driftPpm: 0,
        underrunCount: 0,
        stagePosition: { x: 0, z: 0, rotationY: 0 },
        isDemo: true,
      }));
      return applyStageLayoutToSpeakers([...prev, ...newOnes]);
    });
    showToast('Đã mở chế độ xem trước 3D (Sony SRS-XP500 & Bose SoundLink Flex SE).');
  }, [showToast]);

  const handleUpdateSpeaker = useCallback(
    (speakerId: string, patch: Partial<SpeakerConfig>) => {
      setSpeakers((prev) =>
        prev.map((sp) => {
          if (sp.id !== speakerId) return sp;
          const next = { ...sp, ...patch };
          if (patch.muted !== undefined) {
            next.status = patch.muted ? 'MUTED' : sp.rendererReady ? 'READY' : 'AVAILABLE';
          }
          if (nativeStatus.connected && next.sourceNamespace === 'win') {
            void updateNativeOutput(next, nativeStatus.url);
          }
          return next;
        }),
      );
    },
    [nativeStatus.connected, nativeStatus.url],
  );

  const handleAdjustDelay = useCallback(
    (speakerId: string, deltaMs: number) => {
      forgetEarPair();
      setSpeakers((prev) =>
        prev.map((sp) => {
          if (sp.id !== speakerId) return sp;
          const next = { ...sp, manualDelayMs: clampDelayMs(sp.manualDelayMs + deltaMs) };
          if (nativeStatus.connected && next.sourceNamespace === 'win') {
            void updateNativeOutput(next, nativeStatus.url);
          }
          return next;
        }),
      );
      setSyncQuality((q) => (q === 'calibrated' ? 'calibrated' : 'unverified'));
    },
    [forgetEarPair, nativeStatus.connected, nativeStatus.url],
  );

  const handleSetManualDelay = useCallback(
    (speakerId: string, delayMs: number) => {
      forgetEarPair();
      setSpeakers((prev) =>
        prev.map((sp) => {
          if (sp.id !== speakerId) return sp;
          const next = { ...sp, manualDelayMs: clampDelayMs(delayMs) };
          if (nativeStatus.connected && next.sourceNamespace === 'win') {
            void updateNativeOutput(next, nativeStatus.url);
          }
          return next;
        }),
      );
      setSyncQuality((q) => (q === 'calibrated' ? 'calibrated' : 'unverified'));
    },
    [forgetEarPair, nativeStatus.connected, nativeStatus.url],
  );

  const handleResetDelay = useCallback(
    (speakerId: string) => {
      forgetEarPair();
      setSpeakers((prev) =>
        prev.map((sp) => {
          if (sp.id !== speakerId) return sp;
          const next = { ...sp, manualDelayMs: 0 };
          if (nativeStatus.connected && next.sourceNamespace === 'win') {
            void updateNativeOutput(next, nativeStatus.url);
          }
          return next;
        }),
      );
    },
    [forgetEarPair, nativeStatus.connected, nativeStatus.url],
  );

  const handleResetAllDelays = useCallback(() => {
    forgetEarPair();
      setSpeakers((prev) =>
      prev.map((sp) => {
        const next = {
          ...sp,
          manualDelayMs: 0,
          compensationDelayMs: 0,
          measuredLatencyMs: null,
        };
        if (nativeStatus.connected && next.sourceNamespace === 'win') {
          void updateNativeOutput(next, nativeStatus.url);
        }
        return next;
      }),
    );
    setSyncQuality('uncalibrated');
    setLastCalibratedAt(null);
    showToast('Đã đặt lại độ trễ tất cả loa về 0 ms.');
  }, [forgetEarPair, nativeStatus.connected, nativeStatus.url, showToast]);

  const handleRemoveSpeaker = useCallback(
    (speakerId: string) => {
      const target = speakers.find((sp) => sp.id === speakerId);
      if (target && nativeStatus.connected && target.sourceNamespace === 'win') {
        void detachNativeOutput(target.endpointId, nativeStatus.url);
      }
      setSpeakers((prev) =>
        applyStageLayoutToSpeakers(prev.filter((sp) => sp.id !== speakerId)),
      );
      setSelectedSpeakerId((cur) => (cur === speakerId ? null : cur));
      setEqTargetId((cur) => (cur === speakerId ? 'master' : cur));
    },
    [speakers, nativeStatus.connected, nativeStatus.url],
  );

  // Parametric EQ Pro handlers (Master + Per-Speaker with stable endpoint keys + Copy + Custom Presets)
  const handleOpenEqForTarget = useCallback((targetId: 'master' | string) => {
    setEqTargetId(targetId);
    setEqModalOpen(true);
  }, []);

  const handleUpdateEq = useCallback(
    (targetId: 'master' | string, next: ParametricEqConfig) => {
      if (targetId === 'master') {
        setMasterEq(next);
        engineRef.current?.setMasterEq(next);
        if (nativeStatus.connected) {
          void pushEqToNativeEngine('master', next, nativeStatus.url);
        }
        return;
      }
      const sp = speakers.find((s) => s.id === targetId);
      const storageKey = sp ? makeStableSpeakerEqKey(sp) : targetId;
      setSpeakerEqMap((prev) => ({ ...prev, [storageKey]: next }));
      engineRef.current?.setSpeakerEq(targetId, next);
      if (nativeStatus.connected && sp && sp.sourceNamespace === 'win') {
        void pushEqToNativeEngine(sp.endpointId, next, nativeStatus.url);
      }
    },
    [speakers, nativeStatus.connected, nativeStatus.url],
  );

  const handleCopyEq = useCallback(
    (fromTargetId: 'master' | string, toTargetId: 'master' | 'all-speakers' | string) => {
      const source =
        fromTargetId === 'master'
          ? masterEq
          : (resolvedSpeakerEqById[fromTargetId] ?? createFlatEqConfig());

      const makeFreshClone = (): ParametricEqConfig => {
        const cloned = cloneEqConfig(source);
        cloned.bands = cloned.bands.map((b, i) => ({
          ...b,
          id: `eq_cp_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        }));
        return cloned;
      };

      if (toTargetId === 'master') {
        const next = makeFreshClone();
        handleUpdateEq('master', next);
        showToast('Đã sao chép cấu hình EQ sang Master EQ.');
        return;
      }

      if (toTargetId === 'all-speakers') {
        setSpeakerEqMap((prev) => {
          const nextMap = { ...prev };
          for (const sp of speakers) {
            const cloned = makeFreshClone();
            nextMap[makeStableSpeakerEqKey(sp)] = cloned;
            engineRef.current?.setSpeakerEq(sp.id, cloned);
            if (nativeStatus.connected && sp.sourceNamespace === 'win') {
              void pushEqToNativeEngine(sp.endpointId, cloned, nativeStatus.url);
            }
          }
          return nextMap;
        });
        showToast(`Đã áp dụng cấu hình EQ sang tất cả ${speakers.length} loa.`);
        return;
      }

      const targetSpeaker = speakers.find((s) => s.id === toTargetId);
      const cloned = makeFreshClone();
      handleUpdateEq(toTargetId, cloned);
      showToast(
        `Đã sao chép EQ sang ${targetSpeaker ? (targetSpeaker.customName || targetSpeaker.name).replace(' (Demo)', '') : 'loa đã chọn'}.`,
      );
    },
    [
      masterEq,
      resolvedSpeakerEqById,
      speakers,
      handleUpdateEq,
      nativeStatus.connected,
      nativeStatus.url,
      showToast,
    ],
  );

  const handleSaveCustomPreset = useCallback(
    (name: string, config: ParametricEqConfig) => {
      const preset: EqPresetDefinition = {
        id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        description: `Preset tùy chỉnh (${config.bands.length} dải EQ)`,
        isUserPreset: true,
        preampDb: config.preampDb,
        bands: config.bands.map((b) => ({
          type: b.type,
          frequency: b.frequency,
          gainDb: b.gainDb,
          q: b.q,
        })),
      };
      setCustomEqPresets((prev) => [...prev, preset]);
      showToast(`Đã lưu preset EQ "${name}".`);
    },
    [showToast],
  );

  const handleDeleteCustomPreset = useCallback(
    (presetId: string) => {
      setCustomEqPresets((prev) => prev.filter((p) => p.id !== presetId));
      showToast('Đã xóa preset EQ tùy chỉnh.');
    },
    [showToast],
  );

  const sampleSpectrumForTarget = useCallback(
    (targetId: 'master' | string) => engineRef.current!.sampleSpectrumForTarget(targetId),
    [],
  );

  const handleApplyMeasurements = useCallback(
    (measurements: CalibrationMeasurement[]) => {
      const validMap = new Map(
        measurements.filter((m) => !m.rejected).map((m) => [m.speakerId, m.arrivalMs]),
      );
      if (validMap.size === 0) return;

      setSpeakers((prev) => {
        const updated = prev.map((sp) =>
          validMap.has(sp.id)
            ? { ...sp, measuredLatencyMs: Math.round(validMap.get(sp.id)!) }
            : sp,
        );
        const { compensations } = computeLatencyCompensation(
          updated.map((s) => ({
            id: s.id,
            measuredLatencyMs: s.measuredLatencyMs,
            manualDelayMs: s.manualDelayMs,
          })),
        );
        return updated.map((sp) => ({
          ...sp,
          compensationDelayMs: compensations[sp.id]?.autoMs ?? 0,
        }));
      });
      setSyncQuality('calibrated');
      setLastCalibratedAt(Date.now());
      showToast('Đã áp dụng mức bù trễ đo được từ micro.');
    },
    [showToast],
  );

  // Profiles save/load
  const handleSaveProfile = useCallback(
    (name: string) => {
      const preset: SpeakerProfilePreset = {
        id: `prof_${Date.now()}`,
        name,
        updatedAt: Date.now(),
        speakers: speakers.map(({ liveLevel: _l, status: _s, ...rest }) => rest),
        audioMode,
        stageTheme,
        masterVolume,
      };
      setProfiles((prev) => [...prev, preset]);
      setActiveProfileId(preset.id);
      showToast(`Đã lưu profile "${name}".`);
    },
    [speakers, audioMode, stageTheme, masterVolume, showToast],
  );

  const handleLoadProfile = useCallback(
    (profileId: string) => {
      const found = profiles.find((p) => p.id === profileId);
      if (!found) return;
      setActiveProfileId(found.id);
      setSpeakers(hydrateSpeakers(found.speakers));
      setAudioMode(found.audioMode);
      setStageTheme(found.stageTheme);
      setMasterVolume(found.masterVolume);
      showToast(`Đã áp dụng profile "${found.name}".`);
    },
    [profiles, showToast],
  );

  // Drag-and-drop FLAC files directly onto stage
  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!dragActive) setDragActive(true);
  };
  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) setDragActive(false);
  };
  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files?.length > 0) {
      void handleImportFileList(e.dataTransfer.files);
    }
  };

  const pair = speakers.filter(sp => sp.sourceNamespace === 'win' && !sp.isDemo);
  const pairKey = pair.length === 2 ? 'syncbeat:ear:v1:'+JSON.stringify(pair.map(sp=>sp.endpointId).sort()) : '';
  const manualFingerprint = useMemo(
    () =>
      pair.length === 2
        ? computeManualEqFingerprint(masterEq, resolvedSpeakerEqById[pair[0].id], resolvedSpeakerEqById[pair[1].id])
        : computeManualEqFingerprint(masterEq),
    [masterEq, pair, resolvedSpeakerEqById],
  );
  const activePairKey = useRef('');
  // Single source of truth: restore v3 Room Profile first, else safely back up & migrate v2.3 syncbeat:ear:v1.
  useEffect(() => {
    if (!pairKey || !nativeStatus.connected || pair.length !== 2) {
      activePairKey.current = '';
      if (!pairKey) setRoomProfile(null);
      return;
    }
    if (activePairKey.current === pairKey) return;
    activePairKey.current = pairKey;
    const loaded = loadRoomProfileOrMigrateLegacy({
      endpointA: pair[0].endpointId,
      endpointB: pair[1].endpointId,
      currentSrA: nativeDiagnostics?.branches.find((b) => b.endpointId === pair[0].endpointId)?.sampleRateHz,
      currentSrB: nativeDiagnostics?.branches.find((b) => b.endpointId === pair[1].endpointId)?.sampleRateHz,
      currentManualFingerprint: manualFingerprint,
      currentVolumes: { [pair[0].endpointId]: pair[0].volume, [pair[1].endpointId]: pair[1].volume },
    });
    if (loaded.profile) {
      const p = loaded.profile;
      setRoomProfile(p);
      const restored = pair.map((sp) => {
        const delayMs = sp.endpointId === p.endpointA ? p.delayAMs : p.delayBMs;
        return { ...sp, manualDelayMs: delayMs, compensationDelayMs: 0, measuredLatencyMs: sp.endpointId === p.endpointA ? p.delayAMs : p.delayBMs };
      });
      setSpeakers((prev) => prev.map((sp) => restored.find((r) => r.id === sp.id) ?? sp));
      for (const sp of restored) void updateNativeOutput(sp, nativeStatus.url);
      void applyNativeV3Dsp(buildNativeV3DspPayload(p), nativeStatus.url);
      if (loaded.needsRecheckReason) showToast(loaded.needsRecheckReason);
      return;
    }
    if (loaded.legacyDelays) {
      const saved = loaded.legacyDelays;
      const restored = pair.map((sp) => ({
        ...sp,
        manualDelayMs: saved[sp.endpointId],
        compensationDelayMs: 0,
        measuredLatencyMs: null,
      }));
      setSpeakers((prev) => prev.map((sp) => restored.find((r) => r.id === sp.id) ?? sp));
      for (const sp of restored) void updateNativeOutput(sp, nativeStatus.url);
      if (loaded.migratedBackupCreated) {
        showToast('Đã sao lưu cấu hình độ trễ v2.3 và khôi phục an toàn.');
      }
    }
  }, [pairKey, nativeStatus.connected, nativeStatus.url, nativeDiagnostics, manualFingerprint, pair, showToast]);

  const stopActivePlaybackForCalibration = () => {
    if (captureState.active) {
      preCalPlaybackRef.current = { mode: 'youtube', wasPlaying: true, positionSec: 0 };
      engineRef.current?.stopBrowserCapture();
      setCaptureState((prev) => ({ ...prev, active: false, signalDetected: false, sourceLabel: null }));
      setIsPlaying(false);
    } else if (sourceMode === 'flac' && isPlaying) {
      const pos = engineRef.current?.pauseBuffer();
      const savedPos = pos !== undefined ? pos : positionSec;
      setPositionSec(savedPos);
      preCalPlaybackRef.current = { mode: 'flac', wasPlaying: true, positionSec: savedPos };
      setIsPlaying(false);
    } else {
      preCalPlaybackRef.current = null;
    }
    engineRef.current?.disconnectNativePcm();
  };

  const restorePlaybackAfterCalibration = useCallback(async () => {
    const saved = preCalPlaybackRef.current;
    preCalPlaybackRef.current = null;
    if (!saved) return;
    if (saved.mode === 'youtube' && saved.wasPlaying) {
      setSourceMode('youtube');
      setYoutubeNeedsReshare(true);
      showToast('Đã cân xong — bấm "Chia sẻ lại tab" để phát tiếp YouTube.');
      return;
    }
    if (saved.mode === 'flac' && saved.wasPlaying && engineRef.current?.hasLoadedBuffer()) {
      setSourceMode('flac');
      if (await prepareNativePlayback()) {
        engineRef.current.playBuffer(saved.positionSec);
        setPositionSec(saved.positionSec);
        setIsPlaying(true);
      }
    }
  }, [prepareNativePlayback, showToast]);

  const openRoomCalibration = (view: 'calibrate' | 'results' | 'placement' = 'calibrate') => {
    if (view === 'placement' && speakers.length >= 2) {
      setPresetPopoverOpen(false);
      setRoomCalView('placement');
      setRoomCalOpen(true);
      return;
    }
    if (!nativeStatus.connected) {
      showToast('Chưa kết nối Windows Native Engine. Mở bản Windows v3.1.1 hoặc vào Cài đặt để kiểm tra.');
      return;
    }
    if (pair.length !== 2 || speakers.some((sp) => !sp.isDemo && sp.sourceNamespace !== 'win')) {
      showToast('Cần đúng 2 loa Windows (ví dụ Sony & Bose). Gỡ loa cũ và thêm lại từ danh sách Windows.');
      return;
    }
    if (view === 'calibrate') {
      stopActivePlaybackForCalibration();
    }
    setPresetPopoverOpen(false);
    setRoomCalView(view);
    setRoomCalOpen(true);
  };

  const autoCalTriggeredRef = useRef(false);
  useEffect(() => {
    if (autoCalTriggeredRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('calibrate') !== '1') return;
    if (!nativeStatus.connected || pair.length !== 2) return;
    if (speakers.some((sp) => !sp.isDemo && sp.sourceNamespace !== 'win')) return;
    autoCalTriggeredRef.current = true;
    setPresetPopoverOpen(false);
    setRoomCalView('calibrate');
    setRoomCalOpen(true);
  }, [nativeStatus.connected, pair.length, speakers]);

  const handleQuickPresetChangeFromPill = useCallback(
    async (curve: TargetCurveId) => {
      if (!roomProfile || pair.length !== 2 || !roomProfile.reports.length) return;
      const [firstSp, secondSp] = pair;
      const bA = nativeDiagnostics?.branches.find((b) => b.endpointId === firstSp.endpointId);
      const bB = nativeDiagnostics?.branches.find((b) => b.endpointId === secondSp.endpointId);
      const rebuilt = buildRoomCalibrationPlan({
        roomName: roomProfile.roomName,
        endpointA: firstSp.endpointId,
        endpointB: secondSp.endpointId,
        nameA: (firstSp.customName || firstSp.name).replace(' (Demo)', ''),
        nameB: (secondSp.customName || secondSp.name).replace(' (Demo)', ''),
        sampleRateA: bA?.sampleRateHz || 48000,
        sampleRateB: bB?.sampleRateHz || 44100,
        reports: roomProfile.reports,
        bassMode: roomProfile.bassPlan.mode,
        preferredBassOwnerId: roomProfile.bassPlan.bassOwnerEndpointId ?? firstSp.endpointId,
        targetCurve: curve,
        intensityPct: roomProfile.intensityPct,
        allowBoost: roomProfile.allowBoost,
        currentDelayAMs: roomProfile.delayAMs,
        currentDelayBMs: roomProfile.delayBMs,
        referenceVolumes: roomProfile.referenceVolumes,
        channelRoles: roomProfile.channelRoles,
        manualBaselineFingerprint: manualFingerprint,
      });
      const next: RoomProfileV3 = {
        ...rebuilt,
        remeasuredSum: roomProfile.remeasuredSum,
        verification: roomProfile.verification,
      };
      const ok = await applyNativeV3Dsp(buildNativeV3DspPayload(next), nativeStatus.url);
      if (!ok) {
        showToast('Không áp được chất âm mới lên Native Engine.');
        return;
      }
      saveRoomProfileV3(next);
      setRoomProfile(next);
      const label = curve === 'deep-bass' ? 'Bass sâu' : curve === 'vocal' ? 'Rõ lời' : 'Tự nhiên';
      showToast(`Đã chuyển sang chất âm ${label}.`);
    },
    [roomProfile, pair, nativeDiagnostics, manualFingerprint, nativeStatus.url, showToast],
  );

  const handleRestorePreviousRoomProfile = useCallback(
    async (prev: RoomProfileV3 | null) => {
      if (pair.length !== 2) return;
      const [firstSp, secondSp] = pair;
      if (prev) {
        const nextA = { ...firstSp, manualDelayMs: prev.delayAMs, compensationDelayMs: 0 };
        const nextB = { ...secondSp, manualDelayMs: prev.delayBMs, compensationDelayMs: 0 };
        await updateNativeOutput(nextA, nativeStatus.url);
        await updateNativeOutput(nextB, nativeStatus.url);
        await applyNativeV3Dsp(buildNativeV3DspPayload(prev), nativeStatus.url);
        saveRoomProfileV3(prev);
        setRoomProfile(prev);
        setSpeakers((list) =>
          list.map((sp) => (sp.id === nextA.id ? nextA : sp.id === nextB.id ? nextB : sp)),
        );
        showToast('Đã hoàn tác về cấu hình trước đó.');
      } else {
        await resetNativeV3Dsp(nativeStatus.url);
        setRoomProfile(null);
        showToast('Đã tắt lớp cân phòng v3.1 và về mặc định.');
      }
    },
    [pair, nativeStatus.url, showToast],
  );

  const openEarCalibration = () => {
    if (!nativeStatus.connected) {
      showToast('Chưa kết nối Windows Native. Vào Cài đặt để kết nối lại.');
      return;
    }
    if (pair.length !== 2 || speakers.some(sp => !sp.isDemo && sp.sourceNamespace !== 'win')) {
      showToast('Cần đúng 2 loa Windows. Gỡ các loa cũ trong app rồi thêm lại Sony và Bose từ danh sách Windows.');
      return;
    }
    openSync();
  };
  const openSync = () => {
    if (!nativeStatus.connected || pair.length !== 2) { setSyncModalOpen(true); return; }
    stopActivePlaybackForCalibration();
    setPhoneFirst(false);
    setEarOpen(true);
  };

  const selectedSpeaker = useMemo(
    () => speakers.find((s) => s.id === selectedSpeakerId) ?? null,
    [speakers, selectedSpeakerId],
  );

  const activeSpeakerCount = speakers.filter(
    (s) => s.status !== 'DISCONNECTED' && s.status !== 'ERROR' && !s.muted,
  ).length;

  const sampleAudio = useCallback(
    () => engineRef.current!.sampleTelemetry(),
    [],
  );

  const topTextClass = isLightTheme ? 'text-[#14171D]' : 'text-[#F5F2EB]';
  const topMutedClass = isLightTheme ? 'text-[#4B515E]' : 'text-[#A0A8B7]';
  const dockSurface = isLightTheme
    ? 'bg-[#F8F9FB]/95 border-black/10 text-[#14171D]'
    : 'bg-[#1A1E24]/95 border-white/10 text-[#F5F2EB]';
  const dockSubtleBg = isLightTheme ? 'bg-black/6' : 'bg-[#101216]';
  const dockDivider = isLightTheme ? 'border-black/8' : 'border-white/8';

  const disconnectedSpeakers = speakers.filter(
    (s) => s.sourceNamespace === 'win' && !s.isDemo && (s.status === 'DISCONNECTED' || s.status === 'ERROR'),
  );
  const streamingSpeakerCount = speakers.filter((s) => s.status === 'STREAMING').length;
  const statusLine =
    speakers.length === 0
      ? 'Chưa thêm loa'
      : disconnectedSpeakers.length > 0
        ? `Thiếu ${disconnectedSpeakers.map((s) => (s.customName || s.name).replace(' (Demo)', '')).join(', ')}`
        : streamingSpeakerCount > 0
          ? `${streamingSpeakerCount} loa đang phát`
          : isPlaying || captureState.active
            ? `${activeSpeakerCount} loa chờ tín hiệu`
            : `${speakers.length} loa sẵn sàng`;

  const activePresetLabel =
    roomProfile?.targetCurve === 'deep-bass'
      ? 'Bass sâu'
      : roomProfile?.targetCurve === 'vocal'
        ? 'Rõ lời'
        : 'Tự nhiên';
  const activeBassPillLabel =
    roomProfile && !roomProfile.layerBypass.bass && !roomProfile.bassPlan.bypass
      ? 'Sony giữ bass'
      : 'Toàn dải';
  const activeVerifyPillLabel =
    roomProfile?.verification === 'verified'
      ? 'Đã đo tại ghế'
      : roomProfile?.verification === 'recheck'
        ? 'Cần kiểm tra'
        : 'Đã tính (dự kiến)';

  return (
    <div
      className="relative w-full h-full overflow-hidden"
      style={{ backgroundColor: activeTheme.bgCss }}
      data-state={isPlaying || captureState.active ? 'playing' : 'idle'}
      data-speaker-count={speakers.length}
      data-source-mode={sourceMode}
      data-native-connected={nativeStatus.connected ? '1' : '0'}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden File & Folder inputs for FLAC import */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".flac,.wav,.mp3,.ogg,.m4a,audio/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void handleImportFileList(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void handleImportFileList(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Full-viewport 3D Living Audio Stage */}
      <div className="absolute inset-0 z-0">
        <AudioStage3D
          speakers={speakers}
          selectedSpeakerId={selectedSpeakerId}
          stageTheme={stageTheme}
          graphicsQuality={graphicsQuality}
          isPlaying={isPlaying || captureState.active}
          ecoPaused={ecoPaused}
          measuringPaused={measuringPaused || roomCalOpen}
          sampleAudio={sampleAudio}
          onSelectSpeaker={setSelectedSpeakerId}
          onUpdateSpeakerVolume={(sid, vol, mutedFlag) =>
            handleUpdateSpeaker(sid, { volume: vol, ...(mutedFlag !== undefined ? { muted: mutedFlag } : {}) })
          }
          onPerfMetrics={setStagePerf}
        />
      </div>

      {/* Luxury Minimalist Top Bar matching refs/01-stage.png */}
      <header className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between gap-3 px-5 sm:px-8 py-3 bg-[#0C0E11]/88 border-b border-white/6">
        <div className="flex items-center gap-2.5 min-w-0">
          <h1
            className={`text-base sm:text-lg font-bold tracking-[0.06em] whitespace-nowrap shrink-0 ${topTextClass}`}
            style={{ fontFamily: 'var(--font-display)' }}
          >
            SYNCBEAT <span className="text-[#FFB55C]">3D</span>
          </h1>
          <span className="hidden lg:inline-block text-[10px] font-mono text-[#7E8796]">v3.1.1</span>
          {roomProfile && (
            <span className="hidden md:inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] bg-[#1A1E24] text-[#F5F2EB]/90 border border-white/10 truncate max-w-[150px]">
              {roomProfile.roomName}
            </span>
          )}
        </div>

        <div
          className={`hidden sm:flex items-center gap-2 text-xs font-medium whitespace-nowrap truncate ${
            disconnectedSpeakers.length > 0 ? 'text-red-300' : 'text-[#E8E5DE]'
          }`}
          aria-live="polite"
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              disconnectedSpeakers.length > 0
                ? 'bg-red-400'
                : streamingSpeakerCount > 0 || speakers.length > 0
                  ? 'bg-[#34D399]'
                  : 'bg-[#FFB55C]/70'
            }`}
          />
          <span className="truncate">{statusLine}</span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => openRoomCalibration('calibrate')}
            data-testid="primary-calibrate-btn"
            className="inline-flex items-center gap-2 min-h-[38px] rounded-full px-4 py-1.5 text-xs font-semibold border border-[#FFB55C]/85 bg-[#FFB55C]/10 hover:bg-[#FFB55C] text-[#FFB55C] hover:text-[#101216] transition-colors whitespace-nowrap"
          >
            <ScanLine className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Cân loa bằng iPhone</span>
            <span className="sm:hidden">Cân loa iPhone</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsTab('general');
              setSettingsOpen(true);
            }}
            aria-label="Mở cài đặt"
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#D4D9E2] hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Missing-Speaker Truthful Alert Banner (never silently switches to HDMI/virtual/headphones!) */}
      {disconnectedSpeakers.length > 0 && nativeStatus.connected && (
        <div
          role="alert"
          className="absolute top-16 left-1/2 -translate-x-1/2 z-20 px-4 py-2.5 rounded-2xl bg-[#1A1E24]/95 border border-red-400/35 text-xs text-[#F5F2EB] flex items-center gap-3 shadow-xl max-w-[92vw]"
        >
          <span className="truncate">
            Thiếu loa:{' '}
            <strong className="text-red-300">
              {disconnectedSpeakers.map((s) => (s.customName || s.name).replace(' (Demo)', '')).join(', ')}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => void ensureNativeOutputs()}
            className="px-3 py-1.5 rounded-lg bg-[#FFB55C] hover:bg-[#FFC47A] text-[#101216] font-bold whitespace-nowrap"
          >
            Kết nối lại
          </button>
        </div>
      )}

      {/* Explicit Preview 3D Notice Banner when Demo speakers are active (never overlaps Sony handle or fakes connection!) */}
      {speakers.some((s) => s.isDemo) && !selectedSpeaker && (
        <div className="absolute top-[62px] right-5 z-20 px-3 py-1.5 rounded-full bg-[#15181E]/92 border border-[#FFB55C]/35 text-[11px] text-[#F5F2EB] flex items-center gap-2 shadow-lg max-w-[92vw]">
          <span className="w-2 h-2 rounded-full bg-[#FFB55C] shrink-0" />
          <span className="truncate">
            <strong>Xem trước 3D</strong> (chưa kết nối loa vật lý)
          </span>
          <button
            type="button"
            onClick={() => setAddSpeakerOpen(true)}
            className="text-[#FFB55C] font-semibold hover:underline whitespace-nowrap"
          >
            Thêm loa thật
          </button>
        </div>
      )}

      {/* Empty Stage Minimal CTA (disappears once >= 1 speaker is added) */}
      {speakers.length === 0 && (
        <div className="absolute inset-x-0 bottom-[262px] sm:bottom-[218px] z-20 flex flex-col items-center justify-center px-4 pointer-events-none">
          <p className={`text-xs sm:text-sm mb-3 text-center ${topMutedClass}`}>
            Mở YouTube hoặc thư viện FLAC, sau đó thêm loa thật hoặc bật chế độ xem trước 3D Sony &amp; Bose.
          </p>
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => setAddSpeakerOpen(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-[#FFB55C] text-[#101216] hover:bg-[#FFC47A] shadow-lg transition-transform active:scale-[0.98] whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Thêm loa để bắt đầu
            </button>
            <button
              type="button"
              onClick={handleAddDemoSet}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#1A1E24]/92 border border-white/15 text-[#F5F2EB] hover:bg-white/12 shadow-lg whitespace-nowrap"
            >
              Xem trước 3D (Sony &amp; Bose)
            </button>
          </div>
        </div>
      )}

      {/* Selected Speaker Floating Inspector (contextual, responsive on mobile) */}
      {selectedSpeaker && (
        <div className="fixed inset-x-3 bottom-[278px] z-30 sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-16 sm:right-6">
          <SpeakerInspector
            speaker={selectedSpeaker}
            speakerEq={resolvedSpeakerEqById[selectedSpeaker.id] ?? createFlatEqConfig()}
            sampleRate={engineRef.current!.getSampleRate()}
            isLightTheme={isLightTheme}
            onClose={() => setSelectedSpeakerId(null)}
            onUpdate={handleUpdateSpeaker}
            onAdjustDelay={handleAdjustDelay}
            onResetDelay={handleResetDelay}
            onOpenEq={(sid) => handleOpenEqForTarget(sid)}
            onTestSound={(sid) => {
              if (nativeStatus.connected && selectedSpeaker.sourceNamespace === 'win') {
                void (async () => {
                  const engine = engineRef.current!;
                  engine.pauseBuffer();
                  engine.stopBrowserCapture();
                  engine.disconnectNativePcm();
                  setIsPlaying(false);
                  setCaptureState((prev) => ({ ...prev, active: false, signalDetected: false }));
                  if (!(await ensureNativeOutputs(selectedSpeaker.endpointId))) return;
                  const result = await selectNativeSource({ kind: 'test-tone', endpointId: selectedSpeaker.endpointId, frequencyHz: 440, durationSec: 2 }, nativeStatus.url);
                  showToast(result.ok ? 'Đang thử riêng loa ' + selectedSpeaker.name : result.error ?? 'Không phát được âm thử.');
                })();
              } else if (selectedSpeaker.sourceNamespace === 'win') {
                showToast('Native Engine chưa kết nối.');
              } else {
                engineRef.current?.playTestChime(sid);
                showToast('Đang phát âm thanh kiểm tra qua ' + selectedSpeaker.name);
              }
            }}
            onRemove={handleRemoveSpeaker}
          />
        </div>
      )}

      {/* Drag-and-Drop Overlay for FLAC/WAV/MP3 */}
      {dragActive && (
        <div className="fixed inset-0 z-50 bg-[#0B0D10]/85 border-2 border-dashed border-[#E89A3C] m-4 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-2">
            <Upload className="w-10 h-10 text-[#E89A3C] mx-auto" />
            <p
              className="text-xl font-semibold text-white"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Thả file FLAC / WAV / MP3 để phát ngay
            </p>
            <p className="text-xs text-[#A1A6B0]">
              Tự động đọc metadata 16-bit / 24-bit và ảnh bìa album.
            </p>
          </div>
        </div>
      )}

      {/* Zero-speaker playback warning */}
      {(isPlaying || captureState.active) && speakers.length === 0 && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-xl bg-[#13161C]/95 border border-[#E89A3C]/40 text-xs text-[#F4F4F6] flex items-center gap-3">
          <span>Không có đầu ra đang phát — Hãy thêm ít nhất 1 loa để phân phối âm thanh.</span>
          <button
            type="button"
            onClick={() => setAddSpeakerOpen(true)}
            className="text-[#E89A3C] font-medium hover:underline whitespace-nowrap"
          >
            Thêm loa
          </button>
        </div>
      )}

      {/* Eco / Tray-Minimized Notice Banner */}
      {ecoPaused && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-xl bg-[#13161C]/95 border border-white/10 text-xs text-[#D2D6DC] flex items-center gap-3">
          <span>Đã tạm dừng đồ họa 3D để tiết kiệm CPU/GPU. Âm thanh vẫn chạy nền.</span>
          <button
            type="button"
            onClick={() => setEcoPaused(false)}
            className="text-[#E89A3C] font-medium hover:underline whitespace-nowrap"
          >
            Bật lại 3D
          </button>
        </div>
      )}

      {/* Bottom Compact Control Dock (Collapsible Zen Mode) */}
      <div
        className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-30 w-[min(860px,calc(100vw-24px))] transition-transform duration-200 ease-out ${
          dockCollapsed ? 'translate-y-[calc(100%-30px)]' : 'translate-y-0'
        }`}
      >
        {/* Single Minimal Status Pill Above Music Dock (clickable to switch preset & open results/placement!) */}
        {roomProfile && !dockCollapsed && (
          <div className="relative flex justify-center mb-2">
            <button
              type="button"
              onClick={() => setPresetPopoverOpen((o) => !o)}
              data-testid="room-status-pill"
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#1A1E24]/95 hover:bg-[#232831] border border-white/12 text-xs text-[#F5F2EB] shadow-lg transition-colors max-w-full"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  roomProfile.verification === 'verified' ? 'bg-[#34D399]' : 'bg-[#FFB55C]'
                }`}
              />
              <span className="truncate font-medium">
                {activePresetLabel} · {activeBassPillLabel} · {activeVerifyPillLabel}
              </span>
            </button>

            {presetPopoverOpen && (
              <div
                className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 w-[min(360px,calc(100vw-32px))] rounded-2xl bg-[#1A1E24] border border-white/12 p-3.5 shadow-2xl space-y-3 z-40"
                data-testid="room-preset-popover"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#F5F2EB]">Chất âm nhanh</span>
                  <span className="text-[11px] text-[#9EA6B5]">{activeVerifyPillLabel}</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ['natural', 'Tự nhiên'],
                    ['deep-bass', 'Bass sâu'],
                    ['vocal', 'Rõ lời'],
                  ] as Array<[TargetCurveId, string]>).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => void handleQuickPresetChangeFromPill(id)}
                      className={`py-2 px-2 rounded-xl text-xs font-semibold border transition-colors ${
                        roomProfile.targetCurve === id
                          ? 'bg-[#FFB55C] text-[#101216] border-[#FFB55C]'
                          : 'bg-[#101216] text-[#D4D9E2] border-white/10 hover:border-white/25'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/8 text-xs">
                  <button
                    type="button"
                    onClick={() => openRoomCalibration('placement')}
                    className="text-[#FFB55C] font-medium hover:underline"
                  >
                    Xem kết quả &amp; Tư vấn đặt loa
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPresetPopoverOpen(false);
                      const prev =
                        pair.length === 2
                          ? loadPreviousRoomProfileV3(pair[0].endpointId, pair[1].endpointId)
                          : null;
                      void handleRestorePreviousRoomProfile(prev);
                    }}
                    className="text-[#9EA6B5] hover:text-white"
                  >
                    Hoàn tác
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Collapse Toggle + Offline-only Reconnect Chips (normal speaker volume lives cleanly on 3D leader callouts!) */}
        <div className="flex items-end justify-between gap-2 mb-1.5 px-1">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar min-w-0">
            {speakers
              .filter((sp) => sp.status === 'DISCONNECTED' || sp.status === 'ERROR')
              .map((sp) => (
                <div
                  key={sp.id}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl border bg-[#1A1E24]/92 text-[#F5F2EB] border-red-400/35 shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedSpeakerId((cur) => (cur === sp.id ? null : sp.id))}
                    className="text-left min-w-0"
                  >
                    <span className="text-xs font-semibold block max-w-[150px] truncate">
                      {(sp.customName || sp.name).replace(' (Demo)', '').replace(' (Xem trước 3D)', '')}
                    </span>
                    <span className="text-[10px] text-red-400">Mất kết nối</span>
                  </button>
                  {sp.sourceNamespace === 'win' && nativeStatus.connected && (
                    <button
                      type="button"
                      onClick={() => void ensureNativeOutputs(sp.endpointId)}
                      className="px-2 py-1 rounded-md text-[10px] font-semibold bg-[#FFB55C] text-[#101216] whitespace-nowrap"
                    >
                      Kết nối lại
                    </button>
                  )}
                </div>
              ))}
          </div>

          <button
            type="button"
            onClick={() => setDockCollapsed((c) => !c)}
            aria-label={dockCollapsed ? 'Mở thanh điều khiển' : 'Thu gọn thanh điều khiển'}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium border shrink-0 transition-colors ${
              isLightTheme
                ? 'bg-[#F8F9FB]/90 text-[#4B515E] border-black/10 hover:text-[#14171D]'
                : 'bg-[#13161C]/90 text-[#A1A6B0] border-white/10 hover:text-white'
            }`}
          >
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {dockCollapsed ? 'Hiện' : 'Thu gọn'}
          </button>
        </div>

        {/* Main Dock Panel (solid translucent surface, ZERO backdrop-filter!) */}
        <div className={`rounded-2xl border shadow-2xl overflow-hidden ${dockSurface}`}>
          {/* Top Row: Two Audio Sources + Contextual Bar */}
          <div
            className={`flex flex-col md:flex-row md:items-center justify-between gap-3 px-4 py-3 border-b ${dockDivider}`}
          >
            {/* Source Switcher: strictly 2 sources */}
            <div
              className={`inline-flex items-center gap-1 p-1 rounded-lg shrink-0 self-start md:self-center ${dockSubtleBg}`}
              role="tablist"
              aria-label="Chọn nguồn âm thanh"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === 'youtube'}
                onClick={() => { if (sourceMode === 'flac' && isPlaying) { engineRef.current?.pauseBuffer(); setIsPlaying(false); } setSourceMode('youtube'); }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  sourceMode === 'youtube'
                    ? 'bg-[#FFB55C] text-[#101216]'
                    : topMutedClass
                }`}
              >
                YouTube
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === 'flac'}
                onClick={() => { if (captureState.active) void handleToggleBrowserCapture(); setSourceMode('flac'); }}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  sourceMode === 'flac'
                    ? 'bg-[#FFB55C] text-[#101216]'
                    : topMutedClass
                }`}
              >
                Thư viện
              </button>
            </div>

            {/* Contextual Source View */}
            {sourceMode === 'youtube' ? (
              <div className="flex flex-wrap items-center justify-between gap-3 flex-1 min-w-0">
                <div className="min-w-0">
                  <p className="text-xs font-medium truncate">
                    {captureState.active
                      ? captureState.signalDetected
                        ? `Đang nhận tín hiệu · ${captureState.sourceLabel}`
                        : `Đang chờ nhạc · ${captureState.sourceLabel}`
                      : `Chưa thu âm · Sẵn sàng nhận từ ${captureState.browserHint}`}
                  </p>
                  <p className={`text-[11px] truncate mt-0.5 ${topMutedClass}`}>
                    {captureState.active
                      ? captureState.suppressLocalAudioApplied
                        ? 'Đã tự tắt âm thanh gốc của tab đang thu để tránh vang kép.'
                        : 'Nếu âm thanh gốc vẫn phát, kiểm tra tùy chọn chia sẻ âm thanh của thẻ.'
                      : nativeStatus.connected
                        ? 'Chọn thẻ YouTube trong cùng trình duyệt và bật Chia sẻ âm thanh. PCM sẽ phát qua tất cả loa WASAPI.'
                        : 'Mở YouTube như bình thường, sau đó bấm "Thu âm trình duyệt".'}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href="https://www.youtube.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      isLightTheme
                        ? 'bg-black/6 hover:bg-black/12 text-[#14171D]'
                        : 'bg-white/8 hover:bg-white/14 text-[#F4F4F6]'
                    }`}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Mở YouTube
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setYoutubeNeedsReshare(false);
                      void handleToggleBrowserCapture();
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      captureState.active
                        ? 'bg-red-500/20 text-red-300 hover:bg-red-500/30'
                        : youtubeNeedsReshare
                          ? 'bg-[#FFB55C] text-[#101216] hover:bg-[#FFC47A]'
                          : isLightTheme
                            ? 'bg-black/10 hover:bg-black/16 text-[#14171D]'
                            : 'bg-white/10 hover:bg-white/18 text-white'
                    }`}
                  >
                    {captureState.active ? (
                      <>
                        <Square className="w-3 h-3" />
                        Dừng thu
                      </>
                    ) : youtubeNeedsReshare ? (
                      <>
                        <Radio className="w-3.5 h-3.5" />
                        Chia sẻ lại tab
                      </>
                    ) : (
                      <>
                        <Radio className="w-3.5 h-3.5" />
                        Chia sẻ tab
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 min-w-0">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <AlbumArtThumb
                    coverUrl={currentTrack?.coverDataUrl ?? null}
                    title={currentTrack?.title ?? 'FLAC'}
                    size="sm"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold truncate">
                      {currentTrack?.title ?? 'Chưa chọn file nhạc FLAC'}
                    </p>
                    <p className={`text-[11px] truncate font-mono tabular-nums ${topMutedClass}`}>
                      {currentTrack ? (
                        <>
                          {formatQualityBadge(
                            currentTrack.codec,
                            currentTrack.bitDepth,
                            currentTrack.sampleRateHz,
                          )}
                          {` · Đầu ra ${(outputFormat.sampleRateHz / 1000).toFixed(0)} kHz`}
                        </>
                      ) : (
                        'Import FLAC 16/24-bit hoặc kéo thả vào sân khấu'
                      )}
                    </p>
                    {durationSec > 0 && (
                      <div className="flex items-center gap-2 mt-1">
                        <span className={`font-mono tabular-nums text-[10px] ${topMutedClass}`}>
                          {formatDuration(positionSec)}
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(1, durationSec)}
                          step={0.1}
                          value={Math.min(positionSec, durationSec)}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setPositionSec(val);
                            if (isPlaying) engineRef.current?.playBuffer(val);
                          }}
                          aria-label="Thanh tiến trình bài hát"
                          className={`studio-slider flex-1 min-w-0 ${isLightTheme ? 'studio-slider-light' : ''}`}
                        />
                        <span className={`font-mono tabular-nums text-[10px] ${topMutedClass}`}>
                          {formatDuration(durationSec)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShuffle((s) => !s)}
                    aria-label="Phát ngẫu nhiên"
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                      shuffle ? 'text-[#E89A3C] bg-[#E89A3C]/12' : topMutedClass
                    }`}
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handlePrevTrack}
                    aria-label="Bài trước"
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${topMutedClass} hover:text-[#E89A3C]`}
                  >
                    <SkipBack className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleNextTrack}
                    aria-label="Bài tiếp theo"
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${topMutedClass} hover:text-[#E89A3C]`}
                  >
                    <SkipForward className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
                    }
                    aria-label="Chế độ lặp lại"
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                      repeatMode !== 'off' ? 'text-[#E89A3C] bg-[#E89A3C]/12' : topMutedClass
                    }`}
                  >
                    {repeatMode === 'one' ? (
                      <Repeat1 className="w-3.5 h-3.5" />
                    ) : (
                      <Repeat className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Import file nhạc"
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium ml-1 transition-colors whitespace-nowrap ${
                      isLightTheme
                        ? 'bg-black/6 hover:bg-black/12 text-[#14171D]'
                        : 'bg-white/8 hover:bg-white/14 text-[#F4F4F6]'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Import</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLibraryOpen(true)}
                    aria-label="Mở danh sách nhạc FLAC"
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                      isLightTheme
                        ? 'bg-black/6 hover:bg-black/12 text-[#14171D]'
                        : 'bg-white/8 hover:bg-white/14 text-[#F4F4F6]'
                    }`}
                  >
                    <ListMusic className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Row: 3 Main Actions + Master Volume */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAddSpeakerOpen(true)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  isLightTheme
                    ? 'bg-black/7 hover:bg-black/13 text-[#14171D]'
                    : 'bg-white/8 hover:bg-white/14 text-[#F4F4F6]'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                Thêm loa
              </button>

              <button
                type="button"
                onClick={handleMainPlayToggle}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full text-xs font-bold bg-[#F5F2EB] text-[#101216] hover:bg-white transition-colors whitespace-nowrap shrink-0 shadow"
              >
                {isPlaying || captureState.active ? (
                  <>
                    <Pause className="w-3.5 h-3.5 fill-current" />
                    Dừng
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Phát
                  </>
                )}
              </button>

              {speakers.length >= 2 && (
                <button
                  type="button"
                  onClick={() => openRoomCalibration('placement')}
                  data-testid="open-room-3d-btn"
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    isLightTheme
                      ? 'bg-black/7 hover:bg-black/13 text-[#14171D]'
                      : 'bg-white/8 hover:bg-white/14 text-[#F5F2EB]'
                  }`}
                >
                  <Compass className="w-3.5 h-3.5 text-[#FFB55C]" />
                  <span className="hidden md:inline">Bố trí 3D</span>
                  <span className="md:hidden">Phòng 3D</span>
                </button>
              )}

              <button
                type="button"
                onClick={openEarCalibration}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  isLightTheme
                    ? 'bg-black/7 hover:bg-black/13 text-[#14171D]'
                    : 'bg-white/8 hover:bg-white/14 text-[#F4F4F6]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Cân loa A/B
              </button>

              <button
                type="button"
                onClick={() => handleOpenEqForTarget(selectedSpeakerId ?? 'master')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  masterEq.bands.some((b) => b.enabled) && !masterEq.bypass
                    ? 'bg-[#E89A3C]/18 text-[#E89A3C] border border-[#E89A3C]/35 hover:bg-[#E89A3C]/28'
                    : isLightTheme
                      ? 'bg-black/7 hover:bg-black/13 text-[#14171D]'
                      : 'bg-white/8 hover:bg-white/14 text-[#F4F4F6]'
                }`}
              >
                <AudioWaveform className="w-3.5 h-3.5" />
                EQ Pro
                {(() => {
                  const activeCount =
                    (masterEq.bypass ? 0 : masterEq.bands.filter((b) => b.enabled).length) +
                    Object.values(resolvedSpeakerEqById).reduce(
                      (sum, cfg) => sum + (cfg.bypass ? 0 : cfg.bands.filter((b) => b.enabled).length),
                      0,
                    );
                  return activeCount > 0 ? (
                    <span className="font-mono tabular-nums opacity-85">· {activeCount}</span>
                  ) : null;
                })()}
              </button>
            </div>

            {/* Master Volume */}
            <div className="flex items-center gap-2.5 flex-1 sm:flex-none sm:w-[228px] min-w-[140px] pr-1">
              <button
                type="button"
                onClick={() => setMasterMuted((m) => !m)}
                aria-label={masterMuted ? 'Bật âm lượng tổng' : 'Tắt âm lượng tổng'}
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${topMutedClass} hover:text-[#E89A3C]`}
              >
                {masterMuted || masterVolume === 0 ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={masterMuted ? 0 : Math.round(masterVolume * 100)}
                onChange={(e) => {
                  setMasterVolume(Number(e.target.value) / 100);
                  if (masterMuted) setMasterMuted(false);
                }}
                aria-label="Thanh âm lượng tổng"
                style={{
                  background: `linear-gradient(to right, #FFB55C ${masterMuted ? 0 : Math.round(masterVolume * 100)}%, rgba(255,255,255,0.18) ${masterMuted ? 0 : Math.round(masterVolume * 100)}%)`,
                  height: '4px',
                  borderRadius: '9999px',
                }}
                className={`studio-slider flex-1 min-w-0 ${isLightTheme ? 'studio-slider-light' : ''}`}
              />
              <span className={`font-mono tabular-nums text-xs w-10 text-right shrink-0 ${topMutedClass}`}>
                {masterMuted ? '0%' : `${Math.round(masterVolume * 100)}%`}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Subtle transient toast (positioned cleanly below status/preview banner!) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-[108px] left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-[#13161C]/95 border border-white/12 text-xs text-[#F4F4F6] shadow-xl max-w-[90vw] text-center"
        >
          {toast}
        </div>
      )}

      {/* Modals & Drawers */}
      <AddSpeakerModal
        open={addSpeakerOpen}
        onClose={() => setAddSpeakerOpen(false)}
        existingEndpointIds={new Set(speakers.map((s) => s.endpointId))}
        onDiscover={async () => {
          if (nativeStatus.connected) {
            const winDevices = await fetchNativeDevices(nativeStatus.url);
            return { devices: winDevices, permissionNote: winDevices.length ? null : 'Windows chưa có endpoint âm thanh Active. Kiểm tra Bluetooth.' };
          }
          return engineRef.current!.discoverOutputDevices();
        }}
        onAddEndpoint={handleAddEndpoint}
        onAddDemoSet={handleAddDemoSet}
      />

      {roomCalOpen && (pair.length === 2 || (roomCalView === 'placement' && speakers.length >= 2)) && (
        <OneScanCalibrationModal
          open={roomCalOpen}
          initialView={roomCalView}
          pair={pair.length === 2 ? pair : speakers.slice(0, 2)}
          nativeUrl={nativeStatus.url}
          diagnostics={nativeDiagnostics}
          existingProfile={roomProfile}
          manualBaselineFingerprint={manualFingerprint}
          muted={masterMuted || !masterVolume}
          ckeyStatus={ckeyStatus}
          ckeyModels={ckeyModels}
          ensureOutputs={ensureNativeOutputs}
          onOpenEarAb={() => {
            setRoomCalOpen(false);
            openSync();
          }}
          onOpenSettings={() => {
            setRoomCalOpen(false);
            setSettingsTab('ai-relay');
            setSettingsOpen(true);
          }}
          onMeasuringChange={setMeasuringPaused}
          onRestorePreviousProfile={handleRestorePreviousRoomProfile}
          onSaveProfile={(saved) => {
            try {
              saveRoomProfileV3(saved);
            } catch {
              showToast('Không lưu được cấu hình phòng vào bộ nhớ cục bộ.');
            }
            setRoomProfile(saved);
            setSpeakers((prev) =>
              prev.map((sp) => {
                if (sp.endpointId === saved.endpointA) {
                  return { ...sp, manualDelayMs: saved.delayAMs, compensationDelayMs: 0, measuredLatencyMs: saved.delayAMs };
                }
                if (sp.endpointId === saved.endpointB) {
                  return { ...sp, manualDelayMs: saved.delayBMs, compensationDelayMs: 0, measuredLatencyMs: saved.delayBMs };
                }
                return sp;
              }),
            );
            setSyncQuality('calibrated');
            setLastCalibratedAt(saved.updatedAt);
            showToast(
              saved.verification === 'verified'
                ? 'Đã cân tại chỗ ngồi cho cả YouTube và FLAC.'
                : `Đã lưu cấu hình phòng "${saved.roomName}".`,
            );
          }}
          onClose={(returnedToMusic) => {
            setRoomCalOpen(false);
            setMeasuringPaused(false);
            if (returnedToMusic) {
              void restorePlaybackAfterCalibration();
            }
          }}
        />
      )}

      {earOpen && pair.length === 2 && <EarSync phoneFirst={phoneFirst} pair={pair} diagnostics={nativeDiagnostics}
        url={nativeStatus.url} ensure={ensureNativeOutputs} muted={masterMuted || !masterVolume}
        onManual={()=>{ setEarOpen(false); setSyncModalOpen(true); }}
        onFinish={(result)=>{
          if (result) {
            try { localStorage.setItem(pairKey,JSON.stringify(Object.fromEntries(result.map(sp=>[sp.endpointId,sp.manualDelayMs])))); }
            catch { showToast('Trình duyệt không thể lưu cặp loa lâu dài.'); }
            setSpeakers(prev=>prev.map(sp=>{
              const saved=result.find(x=>x.endpointId===sp.endpointId);
              return saved ? {...sp,manualDelayMs:saved.manualDelayMs,compensationDelayMs:0,measuredLatencyMs:null} : sp;
            }));
            setSyncQuality('unverified');
            setLastCalibratedAt(null);
            showToast('Đã lưu độ trễ theo loa cho cả YouTube và FLAC.');
          }
          setEarOpen(false);
        }}/>}
      <SyncModal
        open={syncModalOpen}
        onClose={() => setSyncModalOpen(false)}
        speakers={speakers}
        syncQuality={syncQuality}
        lastCalibratedAt={lastCalibratedAt}
        onAdjustDelay={handleAdjustDelay}
        onSetManualDelay={handleSetManualDelay}
        onResetAllDelays={handleResetAllDelays}
        onRunAutoCalibration={(onProgress, signal) =>
          nativeStatus.connected
            ? Promise.resolve({ ok: false, measurements: [], error: 'Hiệu chỉnh micro tự động chưa hỗ trợ WASAPI. Dùng chỉnh delay thủ công.' })
            : engineRef.current!.runMicrophoneCalibration(speakers, onProgress, signal)
        }
        onApplyMeasurements={handleApplyMeasurements}
      />

      <FlacLibraryDrawer
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        tracks={tracks}
        currentTrackId={currentTrackId}
        isPlaying={isPlaying}
        outputFormat={outputFormat}
        onSelectTrack={(tid) => void loadTrackAndPlay(tid, true)}
        onRemoveTrack={(tid) => {
          void deleteTrackFromLibrary(tid);
          setTracks((prev) => prev.filter((t) => t.id !== tid));
          if (currentTrackId === tid) {
            engineRef.current?.pauseBuffer();
            setIsPlaying(false);
            setCurrentTrackId(null);
            setPositionSec(0);
            setDurationSec(0);
          }
        }}
        onImportFiles={() => fileInputRef.current?.click()}
        onImportFolder={() => folderInputRef.current?.click()}
        onLoadReferenceTrack={handleLoadReferenceTrack}
      />

      <SettingsDrawer
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        stageTheme={stageTheme}
        audioMode={audioMode}
        graphicsQuality={graphicsQuality}
        ecoPaused={ecoPaused}
        profiles={profiles}
        activeProfileId={activeProfileId}
        nativeStatus={nativeStatus}
        nativeDiagnostics={nativeDiagnostics}
        stagePerf={stagePerf}
        runtimeBackend={runtimeBackend}
        outputFormat={outputFormat}
        speakerCount={speakers.length}
        acousticVerified={acousticVerified}
        ckeyStatus={ckeyStatus}
        ckeyModels={ckeyModels}
        onCkeyStatusChange={(st, models) => {
          setCkeyStatus(st);
          if (models) setCkeyModels(models);
        }}
        onChangeTheme={setStageTheme}
        onChangeAudioMode={setAudioMode}
        onChangeGraphics={setGraphicsQuality}
        onToggleEcoPaused={() => setEcoPaused((e) => !e)}
        onSaveProfile={handleSaveProfile}
        onLoadProfile={handleLoadProfile}
        onProbeNative={() => {
          void probeWindowsNativeEngine().then((status) => {
            setNativeStatus(status);
            showToast(
              status.connected
                ? `Đã kết nối Windows Native Audio Engine (${status.version ?? 'v3.1.1'}).`
                : 'Chưa thấy Windows Native Engine chạy ở 127.0.0.1:48731.',
            );
          });
        }}
      />
      <ParametricEqModal
        open={eqModalOpen}
        onClose={() => setEqModalOpen(false)}
        targetId={eqTargetId}
        onChangeTarget={setEqTargetId}
        speakers={speakers}
        masterEq={masterEq}
        speakerEqMap={resolvedSpeakerEqById}
        customPresets={customEqPresets}
        sampleRate={engineRef.current!.getSampleRate()}
        sampleSpectrumForTarget={sampleSpectrumForTarget}
        onUpdateEq={handleUpdateEq}
        onCopyEq={handleCopyEq}
        onSaveCustomPreset={handleSaveCustomPreset}
        onDeleteCustomPreset={handleDeleteCustomPreset}
      />
    </div>
  );
}
