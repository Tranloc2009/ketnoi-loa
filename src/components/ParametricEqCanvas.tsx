import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  clampFreq,
  clampGain,
  clampQ,
  createEqBand,
  EQ_FILTER_LABELS,
  EQ_MAX_BANDS,
  evaluateBandResponseDb,
  evaluateCompositeResponseDb,
  filterUsesGain,
  formatFreqLabel,
  formatGainLabel,
  freqToNormX,
  gainToNormY,
  moveBandGroup,
  normXToFreq,
  normYToGain,
  type EqBand,
  type EqFilterType,
  type ParametricEqConfig,
} from '../audio/parametricEq';
import type { LiveSpectrumSnapshot } from '../audio/webAudioEngine';
import { Power, Trash2 } from 'lucide-react';

interface ParametricEqCanvasProps {
  config: ParametricEqConfig;
  sampleRate: number;
  selectedIds: string[];
  showSpectrum: boolean;
  showPrePost: boolean;
  showPeakHold: boolean;
  peakResetNonce: number;
  sampleSpectrum: () => LiveSpectrumSnapshot;
  onSelectIds: (ids: string[]) => void;
  onLiveChange: (next: ParametricEqConfig) => void;
  onCommitChange: (next: ParametricEqConfig) => void;
  onClippingChange?: (clipping: boolean, peakDb: number) => void;
}

const PAD_LEFT = 46;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 28;
const CURVE_POINTS = 260;

const FREQ_GRID = [
  { f: 20, label: '20' },
  { f: 30, label: '30' },
  { f: 50, label: '50' },
  { f: 100, label: '100' },
  { f: 200, label: '200' },
  { f: 500, label: '500' },
  { f: 1000, label: '1k' },
  { f: 2000, label: '2k' },
  { f: 5000, label: '5k' },
  { f: 10000, label: '10k' },
  { f: 20000, label: '20k' },
];

const GAIN_GRID = [24, 18, 12, 6, 0, -6, -12, -18, -24];

const FILTER_TYPES: EqFilterType[] = [
  'bell',
  'lowshelf',
  'highshelf',
  'lowcut',
  'highcut',
  'notch',
  'bandpass',
];

interface ContextMenuState {
  bandId: string;
  x: number;
  y: number;
}

interface DragState {
  anchorBandId: string;
  anchorStartFreq: number;
  anchorStartGain: number;
  selectedSet: Set<string>;
  snapshot: Record<string, { frequency: number; gainDb: number }>;
  moved: boolean;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 245;
  const g = parseInt(clean.slice(2, 4), 16) || 166;
  const b = parseInt(clean.slice(4, 6), 16) || 35;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function ParametricEqCanvas({
  config,
  sampleRate,
  selectedIds,
  showSpectrum,
  showPrePost,
  showPeakHold,
  peakResetNonce,
  sampleSpectrum,
  onSelectIds,
  onLiveChange,
  onCommitChange,
  onClippingChange,
}: ParametricEqCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 880, height: 360 });

  const dragRef = useRef<DragState | null>(null);
  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const propsRef = useRef({
    config,
    sampleRate,
    selectedSet,
    hoveredId,
    showSpectrum,
    showPrePost,
    showPeakHold,
    sampleSpectrum,
    onClippingChange,
  });
  propsRef.current = {
    config,
    sampleRate,
    selectedSet,
    hoveredId,
    showSpectrum,
    showPrePost,
    showPeakHold,
    sampleSpectrum,
    onClippingChange,
  };

  // Precomputed log-spaced frequencies across canvas plot width
  const evalFreqs = useMemo(() => {
    const arr = new Float32Array(CURVE_POINTS);
    for (let i = 0; i < CURVE_POINTS; i++) {
      arr[i] = normXToFreq(i / (CURVE_POINTS - 1));
    }
    return arr;
  }, []);

  // Smoothed spectrum & Peak Hold arrays (zero GC inside animation loop)
  const smoothPostRef = useRef(new Float32Array(CURVE_POINTS).fill(-100));
  const smoothPreRef = useRef(new Float32Array(CURVE_POINTS).fill(-100));
  const peakHoldRef = useRef(new Float32Array(CURVE_POINTS).fill(-100));

  useEffect(() => {
    peakHoldRef.current.fill(-100);
  }, [peakResetNonce]);

  // Track responsive container size via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const getPlotRect = useCallback(
    (w = canvasSize.width, h = canvasSize.height) => {
      const left = PAD_LEFT;
      const top = PAD_TOP;
      const plotW = Math.max(120, w - PAD_LEFT - PAD_RIGHT);
      const plotH = Math.max(120, h - PAD_TOP - PAD_BOTTOM);
      return { left, top, plotW, plotH, right: left + plotW, bottom: top + plotH };
    },
    [canvasSize.width, canvasSize.height],
  );

  const bandToPixel = useCallback(
    (band: EqBand, w = canvasSize.width, h = canvasSize.height) => {
      const { left, top, plotW, plotH } = getPlotRect(w, h);
      const x = left + freqToNormX(band.frequency) * plotW;
      const yGain = filterUsesGain(band.type) ? band.gainDb : 0;
      const y = top + gainToNormY(yGain) * plotH;
      return { x, y };
    },
    [canvasSize.width, canvasSize.height, getPlotRect],
  );

  const findBandAtPixel = useCallback(
    (px: number, py: number, radius = 15): EqBand | null => {
      const bands = latestConfigRef.current.bands;
      let closest: EqBand | null = null;
      let bestDist = radius;
      for (let i = bands.length - 1; i >= 0; i--) {
        const b = bands[i];
        const pos = bandToPixel(b);
        const d = Math.hypot(px - pos.x, py - pos.y);
        if (d <= bestDist) {
          bestDist = d;
          closest = b;
        }
      }
      return closest;
    },
    [bandToPixel],
  );

  // Main Canvas Render Loop (60fps on GPU, lightweight 2D canvas)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastClipNotify = 0;

    const draw = (now: number) => {
      const {
        config: cfg,
        sampleRate: sr,
        selectedSet: selSet,
        hoveredId: hovId,
        showSpectrum: specOn,
        showPrePost: prePostOn,
        showPeakHold: peakOn,
        sampleSpectrum: getSpec,
        onClippingChange: notifyClip,
      } = propsRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvasSize.width;
      const h = canvasSize.height;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Dark graphite studio background
      ctx.fillStyle = '#0D1016';
      ctx.fillRect(0, 0, w, h);

      const { left, top, plotW, plotH, right, bottom } = getPlotRect(w, h);
      const zeroY = top + gainToNormY(0) * plotH;

      // Subtle inner plot surface gradient
      const bgGrad = ctx.createLinearGradient(0, top, 0, bottom);
      bgGrad.addColorStop(0, '#12161E');
      bgGrad.addColorStop(0.5, '#0E1117');
      bgGrad.addColorStop(1, '#0B0D12');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(left, top, plotW, plotH);

      // 2. Frequency & Gain Grid Lines
      ctx.lineWidth = 1;
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';

      for (const g of GAIN_GRID) {
        const y = Math.round(top + gainToNormY(g) * plotH) + 0.5;
        ctx.strokeStyle = g === 0 ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.055)';
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();

        ctx.fillStyle = g === 0 ? 'rgba(244, 244, 246, 0.72)' : 'rgba(161, 166, 176, 0.6)';
        ctx.textAlign = 'right';
        const txt = g > 0 ? `+${g}` : `${g}`;
        ctx.fillText(txt, left - 8, y);
      }

      ctx.textBaseline = 'top';
      for (const fg of FREQ_GRID) {
        const x = Math.round(left + freqToNormX(fg.f) * plotW) + 0.5;
        ctx.strokeStyle =
          fg.f === 100 || fg.f === 1000 || fg.f === 10000
            ? 'rgba(255, 255, 255, 0.095)'
            : 'rgba(255, 255, 255, 0.045)';
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();

        ctx.fillStyle = 'rgba(161, 166, 176, 0.65)';
        ctx.textAlign = 'center';
        ctx.fillText(fg.label, x, bottom + 7);
      }

      // 3. Live Real-Time Audio Spectrum (strictly behind EQ curve)
      const spec = getSpec();
      if (notifyClip && now - lastClipNotify > 160) {
        lastClipNotify = now;
        notifyClip(spec.isClipping, spec.peakDb);
      }

      if (specOn) {
        const binHz = spec.sampleRate / spec.fftSize;
        const maxBin = spec.postDb.length - 1;
        const smoothPost = smoothPostRef.current;
        const smoothPre = smoothPreRef.current;
        const peakHold = peakHoldRef.current;

        const mapDbToY = (dbVal: number) => {
          // Spectrum dynamic range: -96 dBFS (bottom) to -6 dBFS (near top)
          const clamped = Math.max(-96, Math.min(-6, dbVal));
          const norm = (clamped - -96) / (-6 - -96);
          return bottom - norm * (plotH * 0.92);
        };

        for (let i = 0; i < CURVE_POINTS; i++) {
          const f = evalFreqs[i];
          const binFloat = f / binHz;
          const b0 = Math.min(maxBin, Math.max(1, Math.floor(binFloat)));
          const b1 = Math.min(maxBin, b0 + 1);
          const frac = binFloat - b0;

          const rawPost = spec.hasSignal
            ? spec.postDb[b0] * (1 - frac) + spec.postDb[b1] * frac
            : -100;
          const rawPre = spec.hasSignal
            ? spec.preDb[b0] * (1 - frac) + spec.preDb[b1] * frac
            : -100;

          // Smooth attack/release
          smoothPost[i] =
            rawPost > smoothPost[i]
              ? smoothPost[i] * 0.35 + rawPost * 0.65
              : smoothPost[i] * 0.84 + rawPost * 0.16;

          smoothPre[i] =
            rawPre > smoothPre[i]
              ? smoothPre[i] * 0.35 + rawPre * 0.65
              : smoothPre[i] * 0.84 + rawPre * 0.16;

          if (smoothPost[i] > peakHold[i]) {
            peakHold[i] = smoothPost[i];
          } else {
            peakHold[i] = Math.max(-100, peakHold[i] - 0.14);
          }
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, plotW, plotH);
        ctx.clip();

        // Post-EQ Spectrum Fill (cool translucent slate-blue so it stays behind golden EQ curve)
        const specGrad = ctx.createLinearGradient(0, top, 0, bottom);
        specGrad.addColorStop(0, 'rgba(92, 178, 224, 0.24)');
        specGrad.addColorStop(0.55, 'rgba(92, 178, 224, 0.10)');
        specGrad.addColorStop(1, 'rgba(92, 178, 224, 0.01)');

        ctx.beginPath();
        ctx.moveTo(left, bottom);
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = left + (i / (CURVE_POINTS - 1)) * plotW;
          const y = mapDbToY(smoothPost[i]);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(right, bottom);
        ctx.closePath();
        ctx.fillStyle = specGrad;
        ctx.fill();

        // Post-EQ crisp muted rim
        ctx.beginPath();
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = left + (i / (CURVE_POINTS - 1)) * plotW;
          const y = mapDbToY(smoothPost[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(120, 198, 240, 0.42)';
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // Pre-EQ comparison spectrum outline (dashed cool violet-grey)
        if (prePostOn) {
          ctx.beginPath();
          for (let i = 0; i < CURVE_POINTS; i++) {
            const x = left + (i / (CURVE_POINTS - 1)) * plotW;
            const y = mapDbToY(smoothPre[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = 'rgba(180, 190, 210, 0.52)';
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Peak Hold trace
        if (peakOn) {
          ctx.beginPath();
          for (let i = 0; i < CURVE_POINTS; i++) {
            const x = left + (i / (CURVE_POINTS - 1)) * plotW;
            const y = mapDbToY(peakHold[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = 'rgba(186, 230, 253, 0.38)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        ctx.restore();
      }

      // 4. Individual Band Filled Curves (for hovered or selected bands)
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, plotW, plotH);
      ctx.clip();

      for (const band of cfg.bands) {
        if (!band.enabled || cfg.bypass) continue;
        const isFocus = selSet.has(band.id) || hovId === band.id;
        if (!isFocus) continue;

        const resp = evaluateBandResponseDb(band, evalFreqs, sr);
        ctx.beginPath();
        ctx.moveTo(left, zeroY);
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = left + (i / (CURVE_POINTS - 1)) * plotW;
          const y = top + gainToNormY(resp[i]) * plotH;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(right, zeroY);
        ctx.closePath();
        ctx.fillStyle = hexToRgba(band.color, 0.16);
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = left + (i / (CURVE_POINTS - 1)) * plotW;
          const y = top + gainToNormY(resp[i]) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = hexToRgba(band.color, 0.72);
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      // 5. Exact Calculated Composite EQ Response Curve (pure filter transfer function; preamp applied in DSP output stage)
      const compositeDb = evaluateCompositeResponseDb(
        cfg.bands,
        evalFreqs,
        sr,
        0,
        cfg.bypass,
      );

      // Subtle shaded area between composite curve and 0 dB line
      if (!cfg.bypass) {
        ctx.beginPath();
        ctx.moveTo(left, zeroY);
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = left + (i / (CURVE_POINTS - 1)) * plotW;
          const y = top + gainToNormY(compositeDb[i]) * plotH;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(right, zeroY);
        ctx.closePath();
        ctx.fillStyle = 'rgba(245, 166, 35, 0.11)';
        ctx.fill();
      }

      // Bright high-clarity main EQ curve stroke
      ctx.beginPath();
      for (let i = 0; i < CURVE_POINTS; i++) {
        const x = left + (i / (CURVE_POINTS - 1)) * plotW;
        const y = top + gainToNormY(compositeDb[i]) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (cfg.bypass) {
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = 'rgba(161, 166, 176, 0.55)';
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.shadowColor = 'rgba(245, 166, 35, 0.55)';
        ctx.shadowBlur = 10;
        ctx.strokeStyle = '#F7B94B';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      ctx.restore();

      // 6. Plot Frame Border
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, top + 0.5, plotW - 1, plotH - 1);

      // 7. Interactive Glowing EQ Band Nodes
      for (let idx = 0; idx < cfg.bands.length; idx++) {
        const band = cfg.bands[idx];
        const pos = bandToPixel(band, w, h);
        const isSel = selSet.has(band.id);
        const isHov = hovId === band.id;
        const active = band.enabled && !cfg.bypass;

        // Soft outer halo on selected/hovered
        if (isSel || isHov) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, isSel ? 15 : 13, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(band.color, isSel ? 0.28 : 0.18);
          ctx.fill();
        }

        // Node circle
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, isSel ? 9.5 : isHov ? 9 : 8, 0, Math.PI * 2);
        if (active) {
          ctx.shadowColor = hexToRgba(band.color, 0.7);
          ctx.shadowBlur = isSel ? 12 : 6;
          ctx.fillStyle = band.color;
          ctx.fill();
          ctx.shadowBlur = 0;
        } else {
          ctx.fillStyle = '#1E222B';
          ctx.fill();
        }

        ctx.lineWidth = isSel ? 2.2 : 1.5;
        ctx.strokeStyle = isSel ? '#FFFFFF' : active ? '#0B0D10' : band.color;
        ctx.stroke();

        // Band index numeral inside circle
        ctx.fillStyle = active ? '#0B0D10' : '#9AA0AC';
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), pos.x, pos.y + 0.5);
      }

      // 8. Hover Tooltip (Frequency · Gain · Q · Type)
      const tipBand = cfg.bands.find((b) => b.id === hovId);
      if (tipBand) {
        const pos = bandToPixel(tipBand, w, h);
        const label = `${EQ_FILTER_LABELS[tipBand.type]} · ${formatFreqLabel(tipBand.frequency)} · ${
          filterUsesGain(tipBand.type) ? `${formatGainLabel(tipBand.gainDb)} · ` : ''
        }Q ${tipBand.q.toFixed(2)}`;
        ctx.font = '500 11px "JetBrains Mono", monospace';
        const metrics = ctx.measureText(label);
        const tw = metrics.width + 18;
        const th = 26;
        let tx = pos.x - tw / 2;
        let ty = pos.y - 38;
        if (tx < left + 4) tx = left + 4;
        if (tx + tw > right - 4) tx = right - tw - 4;
        if (ty < top + 4) ty = pos.y + 18;

        ctx.fillStyle = 'rgba(13, 16, 22, 0.94)';
        ctx.strokeStyle = hexToRgba(tipBand.color, 0.65);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(tx, ty, tw, th, 7);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#F4F4F6';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, tx + 9, ty + th / 2);
      }

      // 9. Compact Subtle Legend (top-right inside plot) distinguishing measured spectrum vs EQ curve
      ctx.font = '500 10px "DM Sans", sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      let legendX = right - 10;
      const legendY = top + 8;

      ctx.fillStyle = '#F7B94B';
      ctx.fillText('— Đáp tuyến EQ', legendX, legendY);
      legendX -= 92;

      if (specOn) {
        ctx.fillStyle = 'rgba(120, 198, 240, 0.85)';
        ctx.fillText('■ Phổ sau EQ', legendX, legendY);
        legendX -= 84;
        if (prePostOn) {
          ctx.fillStyle = 'rgba(180, 190, 210, 0.8)';
          ctx.fillText('--- Phổ trước EQ', legendX, legendY);
        }
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [canvasSize, evalFreqs, getPlotRect, bandToPixel]);

  // Pointer & Mouse Interactions
  const getLocalCoords = (e: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return; // right-click handled by onContextMenu
    setContextMenu(null);

    const { x, y } = getLocalCoords(e);
    const hit = findBandAtPixel(x, y);
    if (!hit) {
      if (!e.ctrlKey && !e.metaKey) {
        onSelectIds([]);
      }
      return;
    }

    let nextSelected: string[];
    if (e.ctrlKey || e.metaKey) {
      if (selectedSet.has(hit.id)) {
        nextSelected = selectedIds.filter((id) => id !== hit.id);
      } else {
        nextSelected = [...selectedIds, hit.id];
      }
      onSelectIds(nextSelected);
    } else if (selectedSet.has(hit.id)) {
      nextSelected = selectedIds;
    } else {
      nextSelected = [hit.id];
      onSelectIds(nextSelected);
    }

    const activeSet = new Set(nextSelected.length > 0 ? nextSelected : [hit.id]);
    const snapshot: Record<string, { frequency: number; gainDb: number }> = {};
    for (const b of latestConfigRef.current.bands) {
      if (activeSet.has(b.id)) {
        snapshot[b.id] = { frequency: b.frequency, gainDb: b.gainDb };
      }
    }

    dragRef.current = {
      anchorBandId: hit.id,
      anchorStartFreq: hit.frequency,
      anchorStartGain: hit.gainDb,
      selectedSet: activeSet,
      snapshot,
      moved: false,
    };

    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { x, y } = getLocalCoords(e);
    const drag = dragRef.current;

    if (drag) {
      const { left, top, plotW, plotH } = getPlotRect();
      const normX = Math.max(0, Math.min(1, (x - left) / plotW));
      const normY = Math.max(0, Math.min(1, (y - top) / plotH));
      const newAnchorFreq = normXToFreq(normX);
      const newAnchorGain = normYToGain(normY);

      const freqRatio = newAnchorFreq / Math.max(20, drag.anchorStartFreq);
      const deltaGain = newAnchorGain - drag.anchorStartGain;

      const updatedBands = moveBandGroup(
        latestConfigRef.current.bands,
        drag.selectedSet,
        drag.snapshot,
        freqRatio,
        deltaGain,
      );

      drag.moved = true;
      onLiveChange({
        ...latestConfigRef.current,
        presetId: 'custom',
        bands: updatedBands,
      });
      return;
    }

    const hit = findBandAtPixel(x, y);
    setHoveredId(hit?.id ?? null);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag) {
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (drag.moved) {
        onCommitChange(latestConfigRef.current);
      }
    }
  };

  const handleDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    setContextMenu(null);
    const { x, y } = getLocalCoords(e);
    const hit = findBandAtPixel(x, y);
    if (hit) {
      // Double-clicking an existing node resets its gain to 0 dB
      const next: ParametricEqConfig = {
        ...latestConfigRef.current,
        presetId: 'custom',
        bands: latestConfigRef.current.bands.map((b) =>
          b.id === hit.id ? { ...b, gainDb: 0 } : b,
        ),
      };
      onCommitChange(next);
      return;
    }

    if (latestConfigRef.current.bands.length >= EQ_MAX_BANDS) return;

    const { left, top, plotW, plotH, right, bottom } = getPlotRect();
    if (x < left || x > right || y < top || y > bottom) return;

    const freq = normXToFreq((x - left) / plotW);
    const gain = normYToGain((y - top) / plotH);
    const band = createEqBand(freq, gain, latestConfigRef.current.bands.length, 'bell', 1.4);

    const next: ParametricEqConfig = {
      ...latestConfigRef.current,
      presetId: 'custom',
      bands: [...latestConfigRef.current.bands, band],
    };
    onSelectIds([band.id]);
    onCommitChange(next);
  };

  const handleWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    const { x, y } = getLocalCoords(e);
    const hit = findBandAtPixel(x, y, 22);
    const targetIds = hit
      ? selectedSet.has(hit.id)
        ? selectedSet
        : new Set([hit.id])
      : selectedSet;

    if (targetIds.size === 0) return;
    e.preventDefault();

    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const next: ParametricEqConfig = {
      ...latestConfigRef.current,
      presetId: 'custom',
      bands: latestConfigRef.current.bands.map((b) =>
        targetIds.has(b.id) ? { ...b, q: clampQ(b.q * factor) } : b,
      ),
    };
    onCommitChange(next);
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { x, y } = getLocalCoords(e);
    const hit = findBandAtPixel(x, y, 18);
    if (!hit) {
      setContextMenu(null);
      return;
    }
    if (!selectedSet.has(hit.id)) {
      onSelectIds([hit.id]);
    }
    const menuW = 228;
    const menuH = 264;
    const clampedX = Math.max(8, Math.min(canvasSize.width - menuW - 8, x + 8));
    const clampedY = Math.max(8, Math.min(canvasSize.height - menuH - 8, y - 16));
    setContextMenu({ bandId: hit.id, x: clampedX, y: clampedY });
  };

  const contextBand = useMemo(
    () => (contextMenu ? config.bands.find((b) => b.id === contextMenu.bandId) ?? null : null),
    [contextMenu, config.bands],
  );

  const patchBand = (bandId: string, patch: Partial<EqBand>) => {
    const next: ParametricEqConfig = {
      ...latestConfigRef.current,
      presetId: 'custom',
      bands: latestConfigRef.current.bands.map((b) => {
        if (b.id !== bandId) return b;
        const merged = { ...b, ...patch };
        if (patch.type && !filterUsesGain(patch.type)) {
          merged.gainDb = 0;
        }
        return merged;
      }),
    };
    onCommitChange(next);
  };

  const deleteBand = (bandId: string) => {
    const next: ParametricEqConfig = {
      ...latestConfigRef.current,
      presetId: 'custom',
      bands: latestConfigRef.current.bands.filter((b) => b.id !== bandId),
    };
    onSelectIds(selectedIds.filter((id) => id !== bandId));
    setContextMenu(null);
    onCommitChange(next);
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-[300px] sm:h-[360px] lg:h-[400px] rounded-xl overflow-hidden border border-white/10 select-none bg-[#0D1016]"
      data-testid="parametric-eq-graph"
      data-band-count={config.bands.length}
    >
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
        style={{ cursor: hoveredId ? 'grab' : 'crosshair' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (!dragRef.current) setHoveredId(null);
        }}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        onContextMenu={handleContextMenu}
        aria-label="Biểu đồ Parametric EQ tương tác 20 Hz đến 20 kHz"
      />

      {/* Right-click Contextual Popover Menu */}
      {contextMenu && contextBand && (
        <div
          className="absolute z-30 w-[228px] rounded-xl bg-[#151922] border border-white/14 shadow-2xl p-3 space-y-2.5 text-xs"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          aria-label="Tùy chỉnh điểm EQ"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/8">
            <span className="font-semibold text-[#F4F4F6] flex items-center gap-1.5">
              <span
                className="w-2.5 h-2.5 rounded-full inline-block"
                style={{ backgroundColor: contextBand.color }}
              />
              {EQ_FILTER_LABELS[contextBand.type]}
            </span>
            <button
              type="button"
              onClick={() => setContextMenu(null)}
              className="text-[#8C929E] hover:text-white text-[11px]"
            >
              Đóng
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            {FILTER_TYPES.map((ft) => (
              <button
                key={ft}
                type="button"
                onClick={() => patchBand(contextBand.id, { type: ft })}
                className={`px-2 py-1 rounded-md text-[11px] font-medium text-left transition-colors ${
                  contextBand.type === ft
                    ? 'bg-[#E89A3C] text-[#0B0D10]'
                    : 'bg-white/5 text-[#D2D6DC] hover:bg-white/12'
                }`}
              >
                {EQ_FILTER_LABELS[ft]}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-white/8">
            <label className="space-y-0.5">
              <span className="text-[10px] text-[#8C929E] block">Hz</span>
              <input
                type="number"
                min={20}
                max={20000}
                step={1}
                value={Math.round(contextBand.frequency)}
                onChange={(e) =>
                  patchBand(contextBand.id, { frequency: clampFreq(Number(e.target.value)) })
                }
                className="w-full rounded bg-[#0D1016] border border-white/10 px-1.5 py-1 font-mono text-[11px] text-white"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[10px] text-[#8C929E] block">dB</span>
              <input
                type="number"
                min={-24}
                max={24}
                step={0.5}
                disabled={!filterUsesGain(contextBand.type)}
                value={contextBand.gainDb}
                onChange={(e) =>
                  patchBand(contextBand.id, { gainDb: clampGain(Number(e.target.value)) })
                }
                className="w-full rounded bg-[#0D1016] border border-white/10 px-1.5 py-1 font-mono text-[11px] text-white disabled:opacity-40"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[10px] text-[#8C929E] block">Q</span>
              <input
                type="number"
                min={0.1}
                max={18}
                step={0.1}
                value={contextBand.q}
                onChange={(e) => patchBand(contextBand.id, { q: clampQ(Number(e.target.value)) })}
                className="w-full rounded bg-[#0D1016] border border-white/10 px-1.5 py-1 font-mono text-[11px] text-white"
              />
            </label>
          </div>

          <div className="flex items-center gap-1.5 pt-1 border-t border-white/8">
            <button
              type="button"
              onClick={() => patchBand(contextBand.id, { enabled: !contextBand.enabled })}
              className={`flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-md text-[11px] font-medium transition-colors ${
                contextBand.enabled
                  ? 'bg-white/8 text-[#F4F4F6] hover:bg-white/14'
                  : 'bg-[#E89A3C]/20 text-[#E89A3C]'
              }`}
            >
              <Power className="w-3 h-3" />
              {contextBand.enabled ? 'Bypass điểm' : 'Bật lại'}
            </button>
            <button
              type="button"
              onClick={() => deleteBand(contextBand.id)}
              className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium text-red-400 bg-red-500/10 hover:bg-red-500/20 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              Xóa
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
