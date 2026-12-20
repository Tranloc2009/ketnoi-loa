import { useState } from 'react';
import { Monitor, PlayCircle, RefreshCw, Save, X } from 'lucide-react';
import type {
  AudioModeId,
  AudioOutputFormatInfo,
  GraphicsQuality,
  HardwareTestRow,
  NativeDiagnosticsSnapshot,
  NativeEngineStatus,
  RuntimeBackendLabel,
  SpeakerProfilePreset,
  StageThemeId,
} from '../types/syncbeat';
import { AUDIO_MODES, STAGE_THEMES } from '../audio/stageThemes';
import {
  computeBiquadCoefficients,
  evaluateBiquadMagnitudeDb,
  evaluateCompositeResponseDb,
  createEqBand,
} from '../audio/parametricEq';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  stageTheme: StageThemeId;
  audioMode: AudioModeId;
  graphicsQuality: GraphicsQuality;
  ecoPaused: boolean;
  profiles: SpeakerProfilePreset[];
  activeProfileId: string;
  nativeStatus: NativeEngineStatus;
  nativeDiagnostics: NativeDiagnosticsSnapshot | null;
  runtimeBackend: RuntimeBackendLabel;
  outputFormat: AudioOutputFormatInfo;
  speakerCount: number;
  acousticVerified: boolean;
  onChangeTheme: (id: StageThemeId) => void;
  onChangeAudioMode: (id: AudioModeId) => void;
  onChangeGraphics: (q: GraphicsQuality) => void;
  onToggleEcoPaused: () => void;
  onSaveProfile: (name: string) => void;
  onLoadProfile: (profileId: string) => void;
  onProbeNative: () => void;
}

const VERDICT_STYLE: Record<HardwareTestRow['verdict'], string> = {
  PASS: 'text-emerald-400',
  PARTIAL: 'text-[#E89A3C]',
  FAIL: 'text-red-400',
  'HARDWARE REQUIRED': 'text-[#D8B480]',
  'NOT TESTED': 'text-[#8C929E]',
  UNSUPPORTED: 'text-[#6F7682]',
};

export function SettingsDrawer({
  open,
  onClose,
  stageTheme,
  audioMode,
  graphicsQuality,
  ecoPaused,
  profiles,
  activeProfileId,
  nativeStatus,
  nativeDiagnostics,
  runtimeBackend,
  outputFormat,
  speakerCount,
  acousticVerified,
  onChangeTheme,
  onChangeAudioMode,
  onChangeGraphics,
  onToggleEcoPaused,
  onSaveProfile,
  onLoadProfile,
  onProbeNative,
}: SettingsDrawerProps) {
  const [section, setSection] = useState<'general' | 'diagnostics'>('general');
  const [profileName, setProfileName] = useState('');
  const [dspSelfCheck, setDspSelfCheck] = useState<{
    verdict: 'PASS' | 'FAIL';
    runAt: string;
    evidence: string;
  } | null>(null);

  if (!open) return null;

  const runLiveDspSelfCheck = () => {
    try {
      // Real runtime verification of W3C Audio EQ Cookbook across 44.1 / 48 / 96 kHz
      const rates = [44100, 48000, 96000];
      let maxErr = 0;
      for (const sr of rates) {
        const bell = createEqBand(1000, 6, 0, 'bell', 1.4);
        const c = computeBiquadCoefficients(bell, sr);
        const db = evaluateBiquadMagnitudeDb(c, 1000, sr);
        maxErr = Math.max(maxErr, Math.abs(db - 6.0));
      }
      const bands24 = Array.from({ length: 24 }, (_, i) =>
        createEqBand(30 * Math.pow(1.3, i), i === 10 ? 6 : 0.4, i, 'bell', 1.8),
      );
      const composite = evaluateCompositeResponseDb(bands24, [100, 1000, 10000], 48000, 0, false);
      const allFinite = Array.from(composite).every((v) => Number.isFinite(v));
      const ok = maxErr < 0.1 && allFinite;
      setDspSelfCheck({
        verdict: ok ? 'PASS' : 'FAIL',
        runAt: new Date().toLocaleTimeString('vi-VN'),
        evidence: `Bell +6dB @1kHz sai số tối đa ${maxErr.toFixed(4)} dB (44.1/48/96 kHz); 24 dải hữu hạn=${allFinite}.`,
      });
    } catch {
      setDspSelfCheck({
        verdict: 'FAIL',
        runAt: new Date().toLocaleTimeString('vi-VN'),
        evidence: 'Lỗi khi chạy tự kiểm thử Biquad DSP.',
      });
    }
  };

  const nativeStreamingBranches =
    nativeDiagnostics?.branches.filter((b) => b.rendererReady && b.submittedFrames > 0) ?? [];

  // Truthful evidence-backed Diagnostics matrix — ZERO hardcoded PASS!
  const testMatrix: HardwareTestRow[] = [
    {
      id: 'T04',
      title: 'Parametric EQ 24 dải (Biquad W3C @44.1/48/96 kHz)',
      verdict: dspSelfCheck ? dspSelfCheck.verdict : 'NOT TESTED',
      detail: dspSelfCheck
        ? dspSelfCheck.evidence
        : 'Bấm "Tự kiểm thử DSP" bên trên hoặc chạy `npm test` / `dotnet test` để xác minh đáp tuyến thật.',
      runAt: dspSelfCheck?.runAt ?? null,
      environment: runtimeBackend,
    },
    {
      id: 'T08',
      title: 'Windows Native WASAPI phát PCM thật (1 loa)',
      verdict: !nativeStatus.connected
        ? 'HARDWARE REQUIRED'
        : nativeStreamingBranches.length >= 1
          ? 'PASS'
          : 'NOT TESTED',
      detail: !nativeStatus.connected
        ? 'Chưa kết nối Windows Native Engine (127.0.0.1:48731). Cần chạy trên máy Windows bằng START_SYNCBEAT.bat.'
        : nativeStreamingBranches.length >= 1
          ? `Đã đẩy ${nativeStreamingBranches[0].submittedFrames} frames thật tới ${nativeStreamingBranches[0].friendlyName}.`
          : 'Native Engine đã kết nối nhưng chưa có nhánh loa nào đẩy frames thực tế.',
      environment: nativeStatus.connected ? (nativeStatus.osHint ?? 'Windows') : 'Web Fallback',
    },
    {
      id: 'T09',
      title: 'Fan-out cùng nguồn PCM tới ≥ 2 đầu ra thật',
      verdict: !nativeStatus.connected
        ? 'HARDWARE REQUIRED'
        : nativeStreamingBranches.length >= 2
          ? 'PASS'
          : 'NOT TESTED',
      detail: !nativeStatus.connected
        ? 'Cần Windows Native Engine và tối thiểu 2 thiết bị đầu ra âm thanh vật lý.'
        : nativeStreamingBranches.length >= 2
          ? `${nativeStreamingBranches.length} nhánh WASAPI độc lập đang cùng nhận Master Stream #${nativeDiagnostics?.masterStreamId}.`
          : `Hiện có ${nativeStreamingBranches.length} nhánh đang đẩy frames (cần ≥ 2).`,
    },
    {
      id: 'T10',
      title: 'Thu âm YouTube (Process Loopback / Web Fallback)',
      verdict: nativeStatus.connected
        ? nativeStatus.processLoopbackSupported
          ? nativeDiagnostics?.source.state === 'CAPTURING_WITH_SIGNAL'
            ? 'PASS'
            : 'NOT TESTED'
          : 'UNSUPPORTED'
        : 'PARTIAL',
      detail: nativeStatus.connected
        ? nativeStatus.processLoopbackSupported
          ? 'Windows hỗ trợ Process Loopback (Build 20348+); trạng thái nguồn hiện tại: ' +
            (nativeDiagnostics?.source.state ?? 'NOT_SELECTED')
          : 'Bản Windows hiện tại dưới Build 20348 (ví dụ Win 10 22H2 build 19045) — cần dùng Web Fallback getDisplayMedia.'
        : 'Web Fallback dùng getDisplayMedia cần bạn xác nhận từng lần; không phải Windows Process Loopback native.',
    },
    {
      id: 'T12',
      title: 'Giải mã FLAC 16/24-bit streaming & phát thật',
      verdict: 'NOT TESTED',
      detail:
        'Binary parser đọc metadata FLAC (STREAMINFO/VORBIS_COMMENT/PICTURE) không thay thế giải mã thực. Cần mở file .flac thật trên máy để kiểm chứng codec Media Foundation / Web Audio.',
    },
    {
      id: 'T16',
      title: '2 loa Bluetooth khác thương hiệu phát đồng thời',
      verdict: 'HARDWARE REQUIRED',
      detail:
        'Phụ thuộc trực tiếp vào Bluetooth adapter, driver Windows và băng thông A2DP trên máy người dùng. Không thể xác nhận nếu chưa đo trên phần cứng thật.',
    },
    {
      id: 'T17',
      title: 'Xác nhận đồng bộ Acoustic qua micro phòng thật',
      verdict: acousticVerified ? 'PASS' : 'HARDWARE REQUIRED',
      detail: acousticVerified
        ? 'Đã có phép đo micro hợp lệ gắn đúng endpoint.'
        : 'Trạng thái đồng bộ acoustic: UNKNOWN (chưa có phép đo micro hợp lệ gắn đúng từng loa).',
    },
    {
      id: 'T14',
      title: 'Soak-test 60 phút (underrun, drift, bộ nhớ)',
      verdict: 'NOT TESTED',
      detail: 'Cần chạy phát nhạc liên tục 60 phút trên máy Windows kèm ghi nhận log phần cứng.',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
    >
      <div className="w-full max-w-md h-full bg-[#13161C] border-l border-white/10 shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/8">
          <h2
            id="settings-drawer-title"
            className="text-lg font-semibold text-[#F4F4F6]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Cài đặt
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cài đặt"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/8 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 px-6 pt-3 pb-2 border-b border-white/8">
          <button
            type="button"
            onClick={() => setSection('general')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              section === 'general'
                ? 'bg-white/12 text-white'
                : 'text-[#8C929E] hover:text-white'
            }`}
          >
            Sân khấu & Âm thanh
          </button>
          <button
            type="button"
            onClick={() => setSection('diagnostics')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              section === 'diagnostics'
                ? 'bg-white/12 text-white'
                : 'text-[#8C929E] hover:text-white'
            }`}
          >
            Chẩn đoán & Kiểm thử
          </button>
        </div>

        <div className="flex-1 overflow-y-auto studio-scroll px-6 py-5 space-y-6">
          {section === 'general' ? (
            <>
              {/* Audio Mode */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-medium text-[#A1A6B0]">Chế độ âm thanh nhanh</h3>
                <div className="grid grid-cols-2 gap-2">
                  {AUDIO_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChangeAudioMode(m.id)}
                      className={`text-left px-3 py-2.5 rounded-xl border transition-colors ${
                        audioMode === m.id
                          ? 'border-[#E89A3C] bg-[#E89A3C]/12 text-[#F4F4F6]'
                          : 'border-white/8 bg-[#0D1015] text-[#D2D6DC] hover:border-white/20'
                      }`}
                    >
                      <span className="text-xs font-semibold block">{m.name}</span>
                      <span className="text-[11px] text-[#8C929E] mt-0.5 block leading-snug">
                        {m.shortDesc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Stage Themes */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-medium text-[#A1A6B0]">
                  Chủ đề sân khấu 3D (không làm gián đoạn nhạc)
                </h3>
                <div className="space-y-1.5">
                  {STAGE_THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onChangeTheme(t.id)}
                      className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                        stageTheme === t.id
                          ? 'border-[#E89A3C] bg-[#E89A3C]/10'
                          : 'border-white/8 bg-[#0D1015] hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className="w-4 h-4 rounded-full border border-white/20 shrink-0"
                          style={{ backgroundColor: t.accentCss }}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#F4F4F6] truncate">{t.name}</p>
                          <p className="text-[11px] text-[#8C929E] truncate">{t.description}</p>
                        </div>
                      </div>
                      {stageTheme === t.id && (
                        <span className="text-[11px] font-medium text-[#E89A3C] shrink-0">
                          Đang dùng
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Graphics Quality & Eco Mode */}
              <div className="space-y-3 pt-2 border-t border-white/8">
                <h3 className="text-xs font-medium text-[#A1A6B0]">Hiệu năng & Chạy ngầm</h3>
                <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-white/6">
                  {(['auto', 'low', 'medium', 'high'] as GraphicsQuality[]).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => onChangeGraphics(q)}
                      className={`py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                        graphicsQuality === q
                          ? 'bg-[#E89A3C] text-[#0B0D10]'
                          : 'text-[#A1A6B0] hover:text-white'
                      }`}
                    >
                      {q === 'auto' ? 'Tự động' : q === 'low' ? 'Thấp' : q === 'medium' ? 'Vừa' : 'Cao'}
                    </button>
                  ))}
                </div>

                <label className="flex items-center justify-between gap-3 py-2 cursor-pointer">
                  <div>
                    <span className="text-xs font-medium text-[#F4F4F6] flex items-center gap-1.5">
                      <Monitor className="w-3.5 h-3.5 text-[#E89A3C]" />
                      Tạm dừng đồ họa 3D (tiết kiệm tài nguyên)
                    </span>
                    <span className="text-[11px] text-[#8C929E] block mt-0.5">
                      Âm thanh vẫn tiếp tục phát nền khi bạn làm việc khác.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={ecoPaused}
                    onChange={onToggleEcoPaused}
                    className="w-4 h-4 accent-[#E89A3C]"
                  />
                </label>
              </div>

              {/* Speaker Profiles */}
              <div className="space-y-2.5 pt-2 border-t border-white/8">
                <h3 className="text-xs font-medium text-[#A1A6B0]">Profile dàn loa cục bộ</h3>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    placeholder="VD: Phòng khách, Party..."
                    className="flex-1 rounded-lg bg-[#0D1015] border border-white/10 px-3 py-2 text-xs text-[#F4F4F6] placeholder:text-[#6F7682]"
                  />
                  <button
                    type="button"
                    disabled={!profileName.trim()}
                    onClick={() => {
                      onSaveProfile(profileName.trim());
                      setProfileName('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/10 text-white hover:bg-white/18 disabled:opacity-40 whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Lưu ({speakerCount})
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {profiles.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onLoadProfile(p.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                        activeProfileId === p.id
                          ? 'border-[#E89A3C] text-[#E89A3C] bg-[#E89A3C]/10'
                          : 'border-white/10 text-[#D2D6DC] hover:bg-white/8'
                      }`}
                    >
                      {p.name} ({p.speakers.length})
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-5">
              {/* Runtime Backend & Native Engine Status */}
              <div className="rounded-xl bg-[#0D1015] border border-white/8 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F4F4F6]">
                    Chế độ vận hành: <span className="text-[#E89A3C] font-mono">{runtimeBackend}</span>
                  </span>
                  <button
                    type="button"
                    onClick={onProbeNative}
                    className="inline-flex items-center gap-1 text-xs text-[#E89A3C] hover:underline"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Kiểm tra Native
                  </button>
                </div>
                <p className="text-xs text-[#A1A6B0] leading-relaxed">
                  {nativeStatus.connected
                    ? `Đã kết nối Windows Native Engine v${nativeStatus.version ?? '2.0'} tại ${nativeStatus.url} (${nativeStatus.osHint ?? 'WASAPI'}) · Process Loopback: ${nativeStatus.processLoopbackSupported ? 'Hỗ trợ' : 'Không hỗ trợ trên build Windows này'}.`
                    : 'Đang chạy Web Fallback trên trình duyệt. Để bật WASAPI đa loa độc lập & Windows Process Loopback, nhấp đúp START_SYNCBEAT.bat trên Windows.'}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-[#8C929E] pt-1 border-t border-white/8">
                  Đầu ra hiện tại: {outputFormat.label}
                  {outputFormat.baseLatencyMs !== null
                    ? ` · Base ${outputFormat.baseLatencyMs} ms`
                    : ''}
                </p>
                {nativeDiagnostics && (
                  <div className="space-y-1 text-[11px] font-mono tabular-nums text-[#8C929E]">
                    <p>
                      Master frames: {nativeDiagnostics.masterFrames} · RMS: {nativeDiagnostics.masterRms.toFixed(3)} · Nhánh WASAPI: {nativeDiagnostics.attachedBranchCount}
                    </p>
                    <p>
                      DSP v3 Rev #{nativeDiagnostics.v3Revision ?? 0} · Room EQ: {nativeDiagnostics.activeRoomEqBands ?? 0} dải · Bass fallback: {nativeDiagnostics.bassFallbackActive ? 'BẬT' : 'Tắt'} · Limiter hits: {nativeDiagnostics.masterLimiterHitCount ?? 0}
                    </p>
                    {nativeDiagnostics.branches.map((b) => (
                      <p key={b.endpointId} className="text-[10px] text-[#7D8696] truncate">
                        {b.friendlyName}: {b.sampleRateHz} Hz · đệm {b.bufferFillMs} ms · trễ bù {b.appliedDelayMs} ms · trim {b.trimDb ?? 0} dB · bass {b.bassRole ?? 'full-range'} · drift {b.driftPpm} ppm · peak {b.samplePeakDbfs ?? -120} dBFS
                      </p>
                    ))}
                  </div>
                )}
              </div>

              {/* Honest Evidence-Backed Test Matrix */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-[#A1A6B0]">
                    Ma trận kiểm thử (không có PASS mặc định)
                  </h3>
                  <button
                    type="button"
                    onClick={runLiveDspSelfCheck}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white/8 text-[#E4E6EB] hover:bg-white/14 transition-colors whitespace-nowrap"
                  >
                    <PlayCircle className="w-3.5 h-3.5 text-[#E89A3C]" />
                    Tự kiểm thử DSP
                  </button>
                </div>
                <ul className="divide-y divide-white/8 border-t border-b border-white/8">
                  {testMatrix.map((row) => (
                    <li key={row.id} className="py-3 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-[#F4F4F6]">
                          {row.id}. {row.title}
                        </span>
                        <span
                          className={`font-mono text-[10px] font-semibold shrink-0 ${VERDICT_STYLE[row.verdict]}`}
                        >
                          {row.verdict}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#8C929E] leading-relaxed">{row.detail}</p>
                      {row.runAt && (
                        <p className="text-[10px] font-mono text-[#6F7682]">
                          Đo lúc {row.runAt} · {row.environment}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
