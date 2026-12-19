import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Copy,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { SpeakerConfig } from '../types/syncbeat';
import {
  BUILTIN_EQ_PRESETS,
  buildEqConfigFromPreset,
  clampFreq,
  clampGain,
  clampPreamp,
  clampQ,
  cloneEqConfig,
  createEqBand,
  createFlatEqConfig,
  EQ_FILTER_LABELS,
  EQ_MAX_BANDS,
  filterUsesGain,
  formatFreqLabel,
  formatGainLabel,
  type EqFilterType,
  type EqPresetDefinition,
  type ParametricEqConfig,
} from '../audio/parametricEq';
import type { LiveSpectrumSnapshot } from '../audio/webAudioEngine';
import { ParametricEqCanvas } from './ParametricEqCanvas';

interface ParametricEqModalProps {
  open: boolean;
  onClose: () => void;
  targetId: 'master' | string;
  onChangeTarget: (targetId: 'master' | string) => void;
  speakers: SpeakerConfig[];
  masterEq: ParametricEqConfig;
  speakerEqMap: Record<string, ParametricEqConfig>;
  customPresets: EqPresetDefinition[];
  sampleRate: number;
  sampleSpectrumForTarget: (targetId: 'master' | string) => LiveSpectrumSnapshot;
  onUpdateEq: (targetId: 'master' | string, next: ParametricEqConfig) => void;
  onCopyEq: (fromTargetId: 'master' | string, toTargetId: 'master' | 'all-speakers' | string) => void;
  onSaveCustomPreset: (name: string, config: ParametricEqConfig) => void;
  onDeleteCustomPreset: (presetId: string) => void;
}

interface HistoryStack {
  past: ParametricEqConfig[];
  future: ParametricEqConfig[];
}

const FILTER_OPTIONS: EqFilterType[] = [
  'bell',
  'lowshelf',
  'highshelf',
  'lowcut',
  'highcut',
  'notch',
  'bandpass',
];

export function ParametricEqModal({
  open,
  onClose,
  targetId,
  onChangeTarget,
  speakers,
  masterEq,
  speakerEqMap,
  customPresets,
  sampleRate,
  sampleSpectrumForTarget,
  onUpdateEq,
  onCopyEq,
  onSaveCustomPreset,
  onDeleteCustomPreset,
}: ParametricEqModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showSpectrum, setShowSpectrum] = useState(true);
  const [showPrePost, setShowPrePost] = useState(true);
  const [showPeakHold, setShowPeakHold] = useState(true);
  const [peakResetNonce, setPeakResetNonce] = useState(0);
  const [clipState, setClipState] = useState({ clipping: false, peakDb: -96 });

  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');

  // Per-target Undo / Redo stacks
  const [historyByTarget, setHistoryByTarget] = useState<Record<string, HistoryStack>>({});

  const activeConfig = useMemo<ParametricEqConfig>(() => {
    if (targetId === 'master') return masterEq;
    return speakerEqMap[targetId] ?? createFlatEqConfig();
  }, [targetId, masterEq, speakerEqMap]);

  const activeHistory = historyByTarget[targetId] ?? { past: [], future: [] };

  const allPresets = useMemo(
    () => [...BUILTIN_EQ_PRESETS, ...customPresets],
    [customPresets],
  );

  // Reset band selection when switching target
  useEffect(() => {
    setSelectedIds([]);
    setCopyMenuOpen(false);
  }, [targetId]);

  const commitChange = useCallback(
    (next: ParametricEqConfig) => {
      const snapshot = cloneEqConfig(activeConfig);
      setHistoryByTarget((prev) => {
        const cur = prev[targetId] ?? { past: [], future: [] };
        return {
          ...prev,
          [targetId]: {
            past: [...cur.past.slice(-39), snapshot],
            future: [],
          },
        };
      });
      onUpdateEq(targetId, next);
    },
    [activeConfig, targetId, onUpdateEq],
  );

  const handleUndo = useCallback(() => {
    const cur = historyByTarget[targetId];
    if (!cur || cur.past.length === 0) return;
    const previous = cur.past[cur.past.length - 1];
    const currentSnapshot = cloneEqConfig(activeConfig);
    setHistoryByTarget((prev) => ({
      ...prev,
      [targetId]: {
        past: cur.past.slice(0, -1),
        future: [currentSnapshot, ...cur.future.slice(0, 39)],
      },
    }));
    onUpdateEq(targetId, previous);
  }, [historyByTarget, targetId, activeConfig, onUpdateEq]);

  const handleRedo = useCallback(() => {
    const cur = historyByTarget[targetId];
    if (!cur || cur.future.length === 0) return;
    const next = cur.future[0];
    const currentSnapshot = cloneEqConfig(activeConfig);
    setHistoryByTarget((prev) => ({
      ...prev,
      [targetId]: {
        past: [...cur.past.slice(-39), currentSnapshot],
        future: cur.future.slice(1),
      },
    }));
    onUpdateEq(targetId, next);
  }, [historyByTarget, targetId, activeConfig, onUpdateEq]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    const delSet = new Set(selectedIds);
    const next: ParametricEqConfig = {
      ...activeConfig,
      presetId: 'custom',
      bands: activeConfig.bands.filter((b) => !delSet.has(b.id)),
    };
    setSelectedIds([]);
    commitChange(next);
  }, [selectedIds, activeConfig, commitChange]);

  // Keyboard shortcuts: Delete, Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z, Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        handleRedo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleUndo, handleRedo, handleDeleteSelected, selectedIds.length, onClose]);

  const sampleSpectrum = useCallback(
    () => sampleSpectrumForTarget(targetId),
    [sampleSpectrumForTarget, targetId],
  );

  const primarySelectedBand = useMemo(() => {
    if (selectedIds.length === 0) return null;
    return activeConfig.bands.find((b) => b.id === selectedIds[selectedIds.length - 1]) ?? null;
  }, [selectedIds, activeConfig.bands]);

  if (!open) return null;

  const activeSpeakerObj =
    targetId === 'master' ? null : speakers.find((s) => s.id === targetId) ?? null;

  const handleApplyPreset = (presetId: string) => {
    const found = allPresets.find((p) => p.id === presetId);
    if (!found) return;
    setSelectedIds([]);
    commitChange(buildEqConfigFromPreset(found));
  };

  const handleAddBandQuick = () => {
    if (activeConfig.bands.length >= EQ_MAX_BANDS) return;
    // Pick an unoccupied musical frequency slot
    const slots = [60, 120, 250, 500, 1000, 2200, 4500, 8500, 14000, 40, 180, 750, 3200, 6500, 11500];
    const freq =
      slots.find((f) => activeConfig.bands.every((b) => Math.abs(Math.log2(b.frequency / f)) > 0.35)) ??
      Math.round(80 * Math.pow(1.4, activeConfig.bands.length % 14));
    const band = createEqBand(freq, 0, activeConfig.bands.length, 'bell', 1.4);
    setSelectedIds([band.id]);
    commitChange({
      ...activeConfig,
      presetId: 'custom',
      bands: [...activeConfig.bands, band],
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="parametric-eq-title"
    >
      <div className="w-full max-w-[1060px] max-h-[94vh] flex flex-col rounded-2xl bg-[#11141B] border border-white/12 shadow-2xl overflow-hidden">
        {/* Top Header: Title + Master / Per-Speaker Switcher + Copy + Close */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-white/8 bg-[#0E1117] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div>
              <h2
                id="parametric-eq-title"
                className="text-base font-semibold text-[#F4F4F6] tracking-tight whitespace-nowrap"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                Parametric EQ Pro
              </h2>
              <p className="text-[11px] text-[#8C929E] font-mono tabular-nums">
                {activeConfig.bands.filter((b) => b.enabled).length}/{EQ_MAX_BANDS} dải ·{' '}
                {(sampleRate / 1000).toFixed(sampleRate % 1000 === 0 ? 0 : 1)} kHz Biquad IIR
              </p>
            </div>

            {/* Target Mode Tabs: Master EQ vs Each Connected Speaker */}
            <div
              className="flex items-center gap-1 p-1 rounded-xl bg-white/5 overflow-x-auto max-w-[52vw] sm:max-w-[520px]"
              role="tablist"
              aria-label="Chọn đối tượng EQ"
            >
              <button
                type="button"
                role="tab"
                aria-selected={targetId === 'master'}
                onClick={() => onChangeTarget('master')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  targetId === 'master'
                    ? 'bg-[#E89A3C] text-[#0B0D10]'
                    : 'text-[#A1A6B0] hover:text-white'
                }`}
              >
                Master EQ
                {masterEq.bands.length > 0 ? ` (${masterEq.bands.length})` : ''}
              </button>

              {speakers.map((sp) => {
                const count = speakerEqMap[sp.id]?.bands.length ?? 0;
                const cleanName = (sp.customName || sp.name).replace(' (Demo)', '');
                return (
                  <button
                    key={sp.id}
                    type="button"
                    role="tab"
                    aria-selected={targetId === sp.id}
                    onClick={() => onChangeTarget(sp.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      targetId === sp.id
                        ? 'bg-[#E89A3C] text-[#0B0D10] font-semibold'
                        : 'text-[#A1A6B0] hover:text-white'
                    }`}
                  >
                    {cleanName}
                    {count > 0 ? ` (${count})` : ''}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Copy EQ Menu */}
            {speakers.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setCopyMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/7 text-[#E4E6EB] hover:bg-white/14 transition-colors whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Sao chép EQ
                </button>
                {copyMenuOpen && (
                  <div className="absolute right-0 mt-1.5 w-56 rounded-xl bg-[#161B24] border border-white/12 shadow-2xl p-1.5 z-40">
                    <p className="px-2.5 py-1 text-[11px] text-[#8C929E]">
                      Áp dụng cấu hình hiện tại sang:
                    </p>
                    {targetId !== 'master' && (
                      <button
                        type="button"
                        onClick={() => {
                          onCopyEq(targetId, 'master');
                          setCopyMenuOpen(false);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-[#F4F4F6] hover:bg-white/10"
                      >
                        Master EQ
                      </button>
                    )}
                    {speakers
                      .filter((s) => s.id !== targetId)
                      .map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            onCopyEq(targetId, s.id);
                            setCopyMenuOpen(false);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-[#F4F4F6] hover:bg-white/10 truncate"
                        >
                          {(s.customName || s.name).replace(' (Demo)', '')}
                        </button>
                      ))}
                    <button
                      type="button"
                      onClick={() => {
                        onCopyEq(targetId, 'all-speakers');
                        setCopyMenuOpen(false);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#E89A3C] hover:bg-[#E89A3C]/12 border-t border-white/8 mt-1 pt-1.5"
                    >
                      Tất cả các loa ({speakers.length})
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng Parametric EQ Pro"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/10 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Pro Toolbar: Presets, Undo/Redo, Spectrum Controls, Preamp, Clipping, Bypass */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 border-b border-white/8 bg-[#12161E] shrink-0">
          {/* Left: Presets + Save Preset + Add Band */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Chọn preset EQ"
              value={
                allPresets.some((p) => p.id === activeConfig.presetId)
                  ? activeConfig.presetId
                  : 'custom'
              }
              onChange={(e) => {
                if (e.target.value !== 'custom') {
                  handleApplyPreset(e.target.value);
                }
              }}
              className="rounded-lg bg-[#0D1016] border border-white/12 px-2.5 py-1.5 text-xs font-medium text-[#F4F4F6]"
            >
              <optgroup label="Preset có sẵn">
                {BUILTIN_EQ_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              {customPresets.length > 0 && (
                <optgroup label="Preset cá nhân">
                  {customPresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="custom">Custom</option>
            </select>

            <div className="relative">
              <button
                type="button"
                onClick={() => setSavePresetOpen((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/6 text-[#D2D6DC] hover:bg-white/12 hover:text-white transition-colors whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                Lưu preset
              </button>
              {savePresetOpen && (
                <div className="absolute left-0 mt-1.5 w-64 rounded-xl bg-[#161B24] border border-white/12 shadow-2xl p-3 z-40 space-y-2">
                  <p className="text-xs font-medium text-[#F4F4F6]">Lưu preset cá nhân</p>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newPresetName}
                      onChange={(e) => setNewPresetName(e.target.value)}
                      placeholder="VD: Phòng ngủ chill..."
                      className="flex-1 rounded-lg bg-[#0D1016] border border-white/12 px-2.5 py-1.5 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={!newPresetName.trim()}
                      onClick={() => {
                        onSaveCustomPreset(newPresetName.trim(), activeConfig);
                        setNewPresetName('');
                        setSavePresetOpen(false);
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#E89A3C] text-[#0B0D10] disabled:opacity-40"
                    >
                      Lưu
                    </button>
                  </div>
                  {customPresets.length > 0 && (
                    <div className="pt-2 border-t border-white/8 space-y-1 max-h-28 overflow-y-auto studio-scroll">
                      {customPresets.map((cp) => (
                        <div key={cp.id} className="flex items-center justify-between text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              handleApplyPreset(cp.id);
                              setSavePresetOpen(false);
                            }}
                            className="text-[#D2D6DC] hover:text-white truncate"
                          >
                            {cp.name}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteCustomPreset(cp.id)}
                            aria-label={`Xóa preset ${cp.name}`}
                            className="text-[#8C929E] hover:text-red-400 p-1"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={activeConfig.bands.length >= EQ_MAX_BANDS}
              onClick={handleAddBandQuick}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/6 text-[#D2D6DC] hover:bg-white/12 hover:text-white disabled:opacity-40 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Thêm điểm
            </button>

            <div className="flex items-center gap-1 pl-1 border-l border-white/10">
              <button
                type="button"
                disabled={activeHistory.past.length === 0}
                onClick={handleUndo}
                aria-label="Hoàn tác (Ctrl+Z)"
                title="Hoàn tác (Ctrl+Z)"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/10 disabled:opacity-30 transition-colors"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={activeHistory.future.length === 0}
                onClick={handleRedo}
                aria-label="Làm lại (Ctrl+Y)"
                title="Làm lại (Ctrl+Y)"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/10 disabled:opacity-30 transition-colors"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  commitChange(createFlatEqConfig());
                }}
                aria-label="Đặt lại phẳng 0 dB"
                title="Đặt lại Flat (0 dB)"
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/10 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Right: Spectrum Controls + Preamp + Limiter/Clip + Bypass */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Spectrum Analyzer Controls */}
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-white/5">
              <button
                type="button"
                onClick={() => setShowSpectrum((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  showSpectrum ? 'bg-white/14 text-white' : 'text-[#8C929E] hover:text-white'
                }`}
              >
                <Activity className="w-3 h-3" />
                Spectrum
              </button>
              {showSpectrum && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowPrePost((v) => !v)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                      showPrePost ? 'bg-white/14 text-white' : 'text-[#8C929E] hover:text-white'
                    }`}
                  >
                    Pre / Post
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (showPeakHold) setPeakResetNonce((n) => n + 1);
                      setShowPeakHold((v) => !v);
                    }}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                      showPeakHold ? 'bg-white/14 text-white' : 'text-[#8C929E] hover:text-white'
                    }`}
                  >
                    Peak
                  </button>
                </>
              )}
            </div>

            {/* Preamp Control */}
            <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#0D1016] border border-white/8">
              <span className="text-[11px] text-[#8C929E]">Preamp</span>
              <input
                type="range"
                min={-18}
                max={18}
                step={0.5}
                value={activeConfig.preampDb}
                onChange={(e) =>
                  onUpdateEq(targetId, {
                    ...activeConfig,
                    preampDb: clampPreamp(Number(e.target.value)),
                  })
                }
                aria-label="Preamp dB"
                className="studio-slider w-16"
              />
              <span className="font-mono tabular-nums text-[11px] text-[#E4E6EB] w-[56px] whitespace-nowrap shrink-0 text-right">
                {formatGainLabel(activeConfig.preampDb)}
              </span>
            </div>

            {/* Real Clipping / Limiter Status */}
            <div
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-mono tabular-nums border ${
                clipState.clipping
                  ? 'bg-red-500/18 border-red-500/40 text-red-300'
                  : 'bg-[#0D1016] border-white/8 text-[#8C929E]'
              }`}
              title="Output Limiter luôn bảo vệ tín hiệu tránh vỡ tiếng"
            >
              {clipState.clipping && <AlertTriangle className="w-3 h-3 text-red-400" />}
              <span>{clipState.clipping ? 'CLIP' : 'Limiter'}</span>
            </div>

            {/* Bypass EQ (A/B compare raw vs processed) */}
            <button
              type="button"
              onClick={() =>
                commitChange({
                  ...activeConfig,
                  bypass: !activeConfig.bypass,
                })
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                activeConfig.bypass
                  ? 'bg-red-500/20 text-red-300 border border-red-500/35'
                  : 'bg-[#E89A3C]/16 text-[#E89A3C] border border-[#E89A3C]/35 hover:bg-[#E89A3C]/24'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              {activeConfig.bypass ? 'Đã Bypass' : 'Đang bật EQ'}
            </button>
          </div>
        </div>

        {/* Center Hero: Full-Width Interactive Parametric EQ Canvas */}
        <div className="px-4 sm:px-5 py-3.5 flex-1 overflow-y-auto studio-scroll space-y-3">
          <ParametricEqCanvas
            config={activeConfig}
            sampleRate={sampleRate}
            selectedIds={selectedIds}
            showSpectrum={showSpectrum}
            showPrePost={showPrePost}
            showPeakHold={showPeakHold}
            peakResetNonce={peakResetNonce}
            sampleSpectrum={sampleSpectrum}
            onSelectIds={setSelectedIds}
            onLiveChange={(next) => onUpdateEq(targetId, next)}
            onCommitChange={commitChange}
            onClippingChange={(clipping, peakDb) =>
              setClipState((prev) =>
                prev.clipping === clipping && Math.abs(prev.peakDb - peakDb) < 1
                  ? prev
                  : { clipping, peakDb },
              )
            }
          />

          {/* Compact Selected Band Bar or Quick Usage Guide */}
          <div className="min-h-[44px] flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-[#0D1016] border border-white/8 text-xs">
            {primarySelectedBand ? (
              <>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#F4F4F6]">
                    <span
                      className="w-2.5 h-2.5 rounded-full"
                      style={{ backgroundColor: primarySelectedBand.color }}
                    />
                    {selectedIds.length > 1
                      ? `Đang chọn ${selectedIds.length} điểm`
                      : `Điểm #${activeConfig.bands.findIndex((b) => b.id === primarySelectedBand.id) + 1}`}
                  </span>

                  <select
                    aria-label="Loại bộ lọc của điểm đang chọn"
                    value={primarySelectedBand.type}
                    onChange={(e) => {
                      const nextType = e.target.value as EqFilterType;
                      commitChange({
                        ...activeConfig,
                        presetId: 'custom',
                        bands: activeConfig.bands.map((b) =>
                          b.id === primarySelectedBand.id
                            ? {
                                ...b,
                                type: nextType,
                                gainDb: filterUsesGain(nextType) ? b.gainDb : 0,
                              }
                            : b,
                        ),
                      });
                    }}
                    className="rounded-md bg-[#161B24] border border-white/10 px-2 py-1 text-xs text-[#F4F4F6]"
                  >
                    {FILTER_OPTIONS.map((ft) => (
                      <option key={ft} value={ft}>
                        {EQ_FILTER_LABELS[ft]}
                      </option>
                    ))}
                  </select>

                  <label className="inline-flex items-center gap-1.5 text-[#A1A6B0]">
                    <span>Freq</span>
                    <input
                      type="number"
                      min={20}
                      max={20000}
                      value={Math.round(primarySelectedBand.frequency)}
                      onChange={(e) =>
                        commitChange({
                          ...activeConfig,
                          presetId: 'custom',
                          bands: activeConfig.bands.map((b) =>
                            b.id === primarySelectedBand.id
                              ? { ...b, frequency: clampFreq(Number(e.target.value)) }
                              : b,
                          ),
                        })
                      }
                      className="w-18 rounded-md bg-[#161B24] border border-white/10 px-2 py-1 font-mono tabular-nums text-xs text-white"
                    />
                    <span className="font-mono text-[11px]">
                      ({formatFreqLabel(primarySelectedBand.frequency)})
                    </span>
                  </label>

                  {filterUsesGain(primarySelectedBand.type) && (
                    <label className="inline-flex items-center gap-1.5 text-[#A1A6B0]">
                      <span>Gain</span>
                      <input
                        type="number"
                        min={-24}
                        max={24}
                        step={0.5}
                        value={primarySelectedBand.gainDb}
                        onChange={(e) =>
                          commitChange({
                            ...activeConfig,
                            presetId: 'custom',
                            bands: activeConfig.bands.map((b) =>
                              b.id === primarySelectedBand.id
                                ? { ...b, gainDb: clampGain(Number(e.target.value)) }
                                : b,
                            ),
                          })
                        }
                        className="w-16 rounded-md bg-[#161B24] border border-white/10 px-2 py-1 font-mono tabular-nums text-xs text-white"
                      />
                    </label>
                  )}

                  <label className="inline-flex items-center gap-1.5 text-[#A1A6B0]">
                    <span>Q</span>
                    <input
                      type="number"
                      min={0.1}
                      max={18}
                      step={0.1}
                      value={primarySelectedBand.q}
                      onChange={(e) =>
                        commitChange({
                          ...activeConfig,
                          presetId: 'custom',
                          bands: activeConfig.bands.map((b) =>
                            b.id === primarySelectedBand.id
                              ? { ...b, q: clampQ(Number(e.target.value)) }
                              : b,
                          ),
                        })
                      }
                      className="w-15 rounded-md bg-[#161B24] border border-white/10 px-2 py-1 font-mono tabular-nums text-xs text-white"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      commitChange({
                        ...activeConfig,
                        presetId: 'custom',
                        bands: activeConfig.bands.map((b) =>
                          selectedIds.includes(b.id) ? { ...b, enabled: !b.enabled } : b,
                        ),
                      })
                    }
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-white/7 text-[#E4E6EB] hover:bg-white/14"
                  >
                    {primarySelectedBand.enabled ? 'Bypass điểm' : 'Bật điểm'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-red-400 bg-red-500/12 hover:bg-red-500/22"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Xóa ({selectedIds.length})
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 w-full text-[11px] text-[#8C929E]">
                <span>
                  {activeSpeakerObj
                    ? `Đang chỉnh EQ riêng cho ${activeSpeakerObj.customName || activeSpeakerObj.name}`
                    : 'Đang chỉnh Master EQ áp dụng cho toàn bộ dàn loa'}
                </span>
                <span>
                  Nhấp đúp: tạo điểm · Kéo: Tần số &amp; Gain · Cuộn chuột: chỉnh Q · Ctrl+Click: chọn nhóm · Chuột phải: đổi bộ lọc · Del: xóa
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
