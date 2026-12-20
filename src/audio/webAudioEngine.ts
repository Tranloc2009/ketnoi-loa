import type {
  AudioModeId,
  AudioOutputFormatInfo,
  ChannelRole,
  DiscoveredEndpoint,
  SpeakerConfig,
  VisualizerTelemetry,
} from '../types/syncbeat';
import { AUDIO_MODES } from './stageThemes';
import { inferConnectionType } from './speakerRegistry';
import {
  clampDelayMs,
  computeCorrelationPeak,
  generateLogChirp,
  rejectMeasurementOutliers,
} from './syncEngine';
import {
  createFlatEqConfig,
  EQ_MAX_BANDS,
  filterUsesGain,
  mapEqTypeToWebAudio,
  type EqBand,
  type ParametricEqConfig,
} from './parametricEq';
import type { CalibrationMeasurement } from '../types/syncbeat';

/**
 * Reusable real-time multi-band Biquad EQ chain with:
 * - 15 ms smooth parameter updates while dragging frequency/gain/Q
 * - Double-buffered A/B filter slots with 20 ms smooth crossfade when adding/removing/changing
 *   filter types so structural chain updates never cause clicks or pops.
 */
class WebAudioEqChain {
  public readonly input: GainNode;
  public readonly output: GainNode;
  private readonly preampNode: GainNode;
  private readonly wetGain: GainNode;
  private readonly dryGain: GainNode;
  private readonly slotAGain: GainNode;
  private readonly slotBGain: GainNode;
  private readonly ctx: AudioContext;
  private slotANodes: BiquadFilterNode[] = [];
  private slotBNodes: BiquadFilterNode[] = [];
  private activeSlot: 'A' | 'B' = 'A';
  private cleanupTimer: number | null = null;
  private activeBandSignature = '';

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.preampNode = ctx.createGain();
    this.wetGain = ctx.createGain();
    this.dryGain = ctx.createGain();
    this.slotAGain = ctx.createGain();
    this.slotBGain = ctx.createGain();

    this.wetGain.gain.value = 1;
    this.dryGain.gain.value = 0;
    this.slotAGain.gain.value = 1;
    this.slotBGain.gain.value = 0;

    this.input.connect(this.dryGain);
    this.dryGain.connect(this.output);

    this.input.connect(this.preampNode);
    // Initial pass-through on active Slot A
    this.preampNode.connect(this.slotAGain);
    this.slotAGain.connect(this.wetGain);
    this.slotBGain.connect(this.wetGain);
    this.wetGain.connect(this.output);
  }

  public apply(config: ParametricEqConfig): void {
    const now = this.ctx.currentTime;
    const smoothSec = 0.015;

    // Crossfade wet/dry smoothly to eliminate clicks on Bypass toggle
    this.wetGain.gain.setTargetAtTime(config.bypass ? 0 : 1, now, smoothSec);
    this.dryGain.gain.setTargetAtTime(config.bypass ? 1 : 0, now, smoothSec);

    const linearPreamp = Math.pow(10, config.preampDb / 20);
    this.preampNode.gain.setTargetAtTime(linearPreamp, now, smoothSec);

    const enabledBands = config.bands.filter((b) => b.enabled).slice(0, EQ_MAX_BANDS);
    const signature = enabledBands.map((b) => `${b.id}:${b.type}`).join('|');

    if (signature !== this.activeBandSignature) {
      this.crossfadeToNewChain(enabledBands, now);
      this.activeBandSignature = signature;
    } else {
      // Fast zero-allocation real-time parameter smoothing while dragging points
      const activeNodes = this.activeSlot === 'A' ? this.slotANodes : this.slotBNodes;
      const nyquist = this.ctx.sampleRate * 0.49;
      for (let i = 0; i < enabledBands.length; i++) {
        const band = enabledBands[i];
        const node = activeNodes[i];
        if (!node) continue;
        node.frequency.setTargetAtTime(
          Math.max(20, Math.min(nyquist, band.frequency)),
          now,
          smoothSec,
        );
        node.Q.setTargetAtTime(Math.max(0.1, Math.min(18, band.q)), now, smoothSec);
        node.gain.setTargetAtTime(filterUsesGain(band.type) ? band.gainDb : 0, now, smoothSec);
      }
    }
  }

  private crossfadeToNewChain(enabledBands: EqBand[], now: number): void {
    const nextSlot: 'A' | 'B' = this.activeSlot === 'A' ? 'B' : 'A';
    const nextGain = nextSlot === 'A' ? this.slotAGain : this.slotBGain;
    const prevGain = nextSlot === 'A' ? this.slotBGain : this.slotAGain;
    const oldNextNodes = nextSlot === 'A' ? this.slotANodes : this.slotBNodes;

    // Clean any stale nodes sitting in the target (inactive) slot
    for (const n of oldNextNodes) {
      try {
        n.disconnect();
      } catch {
        // ignore
      }
    }

    const newNodes: BiquadFilterNode[] = [];
    if (enabledBands.length === 0) {
      this.preampNode.connect(nextGain);
    } else {
      const nyquist = this.ctx.sampleRate * 0.49;
      let prev: AudioNode = this.preampNode;
      for (const band of enabledBands) {
        const bq = this.ctx.createBiquadFilter();
        bq.type = mapEqTypeToWebAudio(band.type);
        bq.frequency.setValueAtTime(Math.max(20, Math.min(nyquist, band.frequency)), now);
        bq.Q.setValueAtTime(Math.max(0.1, Math.min(18, band.q)), now);
        bq.gain.setValueAtTime(filterUsesGain(band.type) ? band.gainDb : 0, now);
        prev.connect(bq);
        prev = bq;
        newNodes.push(bq);
      }
      prev.connect(nextGain);
    }

    if (nextSlot === 'A') {
      this.slotANodes = newNodes;
    } else {
      this.slotBNodes = newNodes;
    }

    // 20 ms linear equal-gain crossfade prevents clicks/pops during filter insertion/removal
    const fadeSec = 0.02;
    nextGain.gain.cancelScheduledValues(now);
    prevGain.gain.cancelScheduledValues(now);
    nextGain.gain.setValueAtTime(nextGain.gain.value, now);
    prevGain.gain.setValueAtTime(prevGain.gain.value, now);
    nextGain.gain.linearRampToValueAtTime(1, now + fadeSec);
    prevGain.gain.linearRampToValueAtTime(0, now + fadeSec);

    const retiringSlot = this.activeSlot;
    this.activeSlot = nextSlot;

    if (this.cleanupTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
      // Flush immediately so rapid consecutive EQ edits never leak retiring biquad nodes.
      const staleSlotNodes = nextSlot === 'A' ? this.slotANodes : this.slotBNodes;
      for (const n of staleSlotNodes) {
        try { n.disconnect(); } catch { /* ignore */ }
      }
    }
    if (typeof window !== 'undefined') {
      this.cleanupTimer = window.setTimeout(() => {
        const retiringNodes = retiringSlot === 'A' ? this.slotANodes : this.slotBNodes;
        const retiringGain = retiringSlot === 'A' ? this.slotAGain : this.slotBGain;
        for (const n of retiringNodes) {
          try {
            n.disconnect();
          } catch {
            // ignore
          }
        }
        try {
          if (retiringNodes.length === 0) {
            this.preampNode.disconnect(retiringGain);
          }
        } catch {
          // ignore
        }
        if (retiringSlot === 'A') this.slotANodes = [];
        else this.slotBNodes = [];
        this.cleanupTimer = null;
      }, 45);
    }
  }

  public dispose(): void {
    if (this.cleanupTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    try {
      this.input.disconnect();
      this.preampNode.disconnect();
      this.slotAGain.disconnect();
      this.slotBGain.disconnect();
      this.wetGain.disconnect();
      this.dryGain.disconnect();
      this.output.disconnect();
      for (const n of this.slotANodes) n.disconnect();
      for (const n of this.slotBNodes) n.disconnect();
    } catch {
      // ignore
    }
    this.slotANodes = [];
    this.slotBNodes = [];
  }
}

export interface BranchRuntimeSnapshot {
  id: string;
  endpointId: string;
  rendererReady: boolean;
  routingMode: 'own-sink' | 'routed-to-default' | 'demo' | 'error';
  hasSignal: boolean;
  peakLevel: number;
  lastError: string | null;
}

interface SpeakerBranch {
  id: string;
  endpointId: string;
  isDemo: boolean;
  splitter: ChannelSplitterNode;
  gainLL: GainNode;
  gainLR: GainNode;
  gainRL: GainNode;
  gainRR: GainNode;
  merger: ChannelMergerNode;
  eqChain: WebAudioEqChain;
  limiter: DynamicsCompressorNode;
  delay: DelayNode;
  gain: GainNode;
  analyser: AnalyserNode;
  analyserData: Uint8Array<ArrayBuffer>;
  spectrumFloatBuf: Float32Array<ArrayBuffer>;
  streamDest: MediaStreamAudioDestinationNode | null;
  audioEl: HTMLAudioElement | null;
  routedToOwnSink: boolean;
  feedsDefaultDest: boolean;
  routingMode: 'own-sink' | 'routed-to-default' | 'demo' | 'error';
  lastError: string | null;
  lastLevel: number;
}

export interface LiveSpectrumSnapshot {
  sampleRate: number;
  fftSize: number;
  preDb: Float32Array;
  postDb: Float32Array;
  hasSignal: boolean;
  isClipping: boolean;
  peakDb: number;
}

type CaptureEndedCallback = () => void;
type TrackEndedCallback = () => void;

export class SyncBeatWebAudioEngine {
  private ctx: AudioContext | null = null;
  private pcmTap: AudioWorkletNode | null = null;
  private pcmSocket: WebSocket | null = null;
  private busInput: GainNode | null = null;
  private preEqAnalyser: AnalyserNode | null = null;
  private bassEQ: BiquadFilterNode | null = null;
  private midEQ: BiquadFilterNode | null = null;
  private trebleEQ: BiquadFilterNode | null = null;
  private masterEqChain: WebAudioEqChain | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterGain: GainNode | null = null;
  private freqBuf: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(1024));
  private timeBuf: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(2048 * 4));
  private preSpectrumBuf: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));
  private postSpectrumBuf: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));

  private branches = new Map<string, SpeakerBranch>();
  private speakerConfigs = new Map<string, SpeakerConfig>();
  private masterEqConfig: ParametricEqConfig = createFlatEqConfig();
  private speakerEqConfigs = new Map<string, ParametricEqConfig>();

  private masterVolume = 0.85;
  private masterMuted = false;
  private audioMode: AudioModeId = 'party';

  // Local FLAC / PCM buffer playback state
  private currentBuffer: AudioBuffer | null = null;
  private bufferSource: AudioBufferSourceNode | null = null;
  private isPlayingBuffer = false;
  private playbackOffsetSec = 0;
  private playbackStartedAtCtx = 0;
  private onTrackEnded: TrackEndedCallback | null = null;

  // Browser YouTube / Tab capture state
  private captureStream: MediaStream | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private onCaptureEnded: CaptureEndedCallback | null = null;

  // Reusable telemetry output (zero GC in render loop)
  public telemetry: VisualizerTelemetry = {
    bins: new Float32Array(32),
    waveform: new Float32Array(64),
    rms: 0,
    peak: 0,
    bass: 0,
    mid: 0,
    treble: 0,
    isClipping: false,
    hasSignal: false,
  };

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'playback', sampleRate: 48000 });

      this.busInput = this.ctx.createGain();

      // Pre-EQ Spectrum Analyser (for Pre vs Post live spectrum comparison!)
      this.preEqAnalyser = this.ctx.createAnalyser();
      this.preEqAnalyser.fftSize = 2048;
      this.preEqAnalyser.smoothingTimeConstant = 0.78;

      this.bassEQ = this.ctx.createBiquadFilter();
      this.bassEQ.type = 'lowshelf';
      this.bassEQ.frequency.value = 110;

      this.midEQ = this.ctx.createBiquadFilter();
      this.midEQ.type = 'peaking';
      this.midEQ.frequency.value = 1000;
      this.midEQ.Q.value = 0.8;

      this.trebleEQ = this.ctx.createBiquadFilter();
      this.trebleEQ.type = 'highshelf';
      this.trebleEQ.frequency.value = 6500;

      // Multi-band Master Parametric EQ Chain (up to 24 cascaded Biquads + Preamp + Bypass)
      this.masterEqChain = new WebAudioEqChain(this.ctx);

      // Output safety limiter to protect speakers & prevent harsh digital clipping
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.2;
      this.limiter.knee.value = 5;
      this.limiter.ratio.value = 16;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.1;

      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 2048;
      this.masterAnalyser.smoothingTimeConstant = 0.78;
      this.freqBuf = new Uint8Array(new ArrayBuffer(this.masterAnalyser.frequencyBinCount));
      this.timeBuf = new Float32Array(new ArrayBuffer(this.masterAnalyser.fftSize * 4));
      this.preSpectrumBuf = new Float32Array(
        new ArrayBuffer(this.preEqAnalyser.frequencyBinCount * 4),
      );
      this.postSpectrumBuf = new Float32Array(
        new ArrayBuffer(this.masterAnalyser.frequencyBinCount * 4),
      );

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterMuted ? 0 : this.masterVolume;

      this.busInput.connect(this.preEqAnalyser);
      this.preEqAnalyser.connect(this.bassEQ);
      this.bassEQ.connect(this.midEQ);
      this.midEQ.connect(this.trebleEQ);
      this.trebleEQ.connect(this.masterEqChain.input);
      this.masterEqChain.output.connect(this.limiter);
      this.limiter.connect(this.masterAnalyser);
      this.masterAnalyser.connect(this.masterGain);

      this.applyAudioModeEq(this.audioMode);
      this.masterEqChain.apply(this.masterEqConfig);

      // Reconcile speakers registered before AudioContext was initialized
      for (const cfg of this.speakerConfigs.values()) {
        this.createOrUpdateBranch(cfg);
      }
      this.rebalanceDefaultDestination();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Autoplay policy until next user gesture
      });
    }
    return this.ctx;
  }

  public async connectNativePcm(socket: WebSocket, onLost: () => void): Promise<void> {
    this.disconnectNativePcm();
    this.pcmSocket = socket;
    try {
      const ctx = this.ensureContext();
      if (ctx.sampleRate !== 48000 || !ctx.audioWorklet || !this.busInput) {
        throw new Error(
          `AudioContext đang ở ${ctx.sampleRate} Hz (cần 48000 Hz cho kênh PCM native). Kiểm tra thiết bị mặc định của Windows hoặc dùng Web Fallback.`
        );
      }
      await ctx.resume();
      await ctx.audioWorklet.addModule('/syncbeat-pcm-worklet.js');
      if (socket.readyState !== WebSocket.OPEN || this.pcmSocket !== socket)
        throw new Error('Kênh PCM đã ngắt.');
      const tap = new AudioWorkletNode(ctx, 'syncbeat-pcm-tap', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: 'explicit',
      });
      tap.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 131072) {
          socket.close(); // Cap queue at ~340 ms so transient CPU spikes recover cleanly without runaway latency.
          return;
        }
        socket.send(event.data);
      };
      tap.onprocessorerror = () => socket.close();
      socket.onclose = () => {
        if (this.pcmSocket === socket) {
          this.disconnectNativePcm();
          onLost();
        }
      };
      this.pcmTap = tap;
      this.busInput.connect(tap);
      tap.connect(ctx.destination); // worklet output is always zeros
    } catch (error) {
      this.disconnectNativePcm();
      throw error;
    }
  }

  public hasNativePcm(): boolean {
    return this.pcmSocket?.readyState === WebSocket.OPEN && this.pcmTap !== null;
  }

  public disconnectNativePcm(): void {
    if (this.pcmTap) {
      try { this.busInput?.disconnect(this.pcmTap); } catch { /* already disconnected */ }
      this.pcmTap.disconnect();
      this.pcmTap.port.onmessage = null;
      this.pcmTap.port.close();
      this.pcmTap = null;
    }
    if (this.pcmSocket) {
      const socket = this.pcmSocket;
      this.pcmSocket = null;
      socket.onclose = null;
      socket.close();
    }
  }

  public getSampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  public setMasterEq(config: ParametricEqConfig): void {
    this.masterEqConfig = config;
    if (this.masterEqChain) {
      this.masterEqChain.apply(config);
    }
  }

  public setSpeakerEq(speakerId: string, config: ParametricEqConfig): void {
    this.speakerEqConfigs.set(speakerId, config);
    const branch = this.branches.get(speakerId);
    if (branch) {
      branch.eqChain.apply(config);
    }
  }

  public syncAllSpeakerEqs(eqMap: Record<string, ParametricEqConfig>): void {
    this.speakerEqConfigs.clear();
    for (const [id, cfg] of Object.entries(eqMap)) {
      this.speakerEqConfigs.set(id, cfg);
    }
    for (const [id, branch] of this.branches.entries()) {
      branch.eqChain.apply(this.speakerEqConfigs.get(id) ?? createFlatEqConfig());
    }
  }

  /**
   * Reads live Pre-EQ and Post-EQ float dB FFT spectra (zero allocation per frame)
   * for the Interactive Parametric EQ Pro spectrum analyzer.
   */
  public sampleSpectrumForTarget(targetId: 'master' | string): LiveSpectrumSnapshot {
    if (!this.ctx || !this.preEqAnalyser || !this.masterAnalyser || this.ctx.state !== 'running') {
      this.preSpectrumBuf.fill(-120);
      this.postSpectrumBuf.fill(-120);
      return {
        sampleRate: this.getSampleRate(),
        fftSize: 2048,
        preDb: this.preSpectrumBuf,
        postDb: this.postSpectrumBuf,
        hasSignal: false,
        isClipping: false,
        peakDb: -120,
      };
    }

    this.preEqAnalyser.getFloatFrequencyData(this.preSpectrumBuf);

    let postBuf: Float32Array = this.postSpectrumBuf;
    if (targetId !== 'master') {
      const branch = this.branches.get(targetId);
      if (branch) {
        branch.analyser.getFloatFrequencyData(branch.spectrumFloatBuf);
        postBuf = branch.spectrumFloatBuf;
      } else {
        this.masterAnalyser.getFloatFrequencyData(this.postSpectrumBuf);
      }
    } else {
      this.masterAnalyser.getFloatFrequencyData(this.postSpectrumBuf);
    }

    const peak = this.telemetry.peak;
    const peakDb = peak > 1e-5 ? Math.round(20 * Math.log10(peak) * 10) / 10 : -96;

    return {
      sampleRate: this.ctx.sampleRate,
      fftSize: this.masterAnalyser.fftSize,
      preDb: this.preSpectrumBuf,
      postDb: postBuf,
      hasSignal: this.telemetry.hasSignal,
      isClipping: this.telemetry.isClipping || peak >= 0.985,
      peakDb,
    };
  }

  public getOutputFormatInfo(): AudioOutputFormatInfo {
    if (!this.ctx) {
      return {
        sampleRateHz: 48000,
        channelCount: 2,
        baseLatencyMs: null,
        outputLatencyMs: null,
        label: 'Chưa khởi tạo AudioContext',
        isBitPerfect: false,
      };
    }
    const baseMs =
      typeof this.ctx.baseLatency === 'number'
        ? Math.round(this.ctx.baseLatency * 1000 * 10) / 10
        : null;
    const outMs =
      typeof this.ctx.outputLatency === 'number' && this.ctx.outputLatency > 0
        ? Math.round(this.ctx.outputLatency * 1000 * 10) / 10
        : null;
    return {
      sampleRateHz: this.ctx.sampleRate,
      channelCount: this.ctx.destination.channelCount || 2,
      baseLatencyMs: baseMs,
      outputLatencyMs: outMs,
      label: `Web Audio PCM ${(this.ctx.sampleRate / 1000).toFixed(this.ctx.sampleRate % 1000 === 0 ? 0 : 1)} kHz (Shared OS Mixer)`,
      isBitPerfect: false,
    };
  }

  public setOnTrackEnded(cb: TrackEndedCallback | null): void {
    this.onTrackEnded = cb;
  }

  public setOnCaptureEnded(cb: CaptureEndedCallback | null): void {
    this.onCaptureEnded = cb;
  }

  public static supportsSinkRouting(): boolean {
    if (typeof document === 'undefined') return false;
    const testEl = document.createElement('audio') as HTMLMediaElement & {
      setSinkId?: (id: string) => Promise<void>;
    };
    return typeof testEl.setSinkId === 'function';
  }

  public async discoverOutputDevices(): Promise<{
    devices: DiscoveredEndpoint[];
    permissionNote: string | null;
  }> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return {
        devices: [],
        permissionNote: 'Trình duyệt này không hỗ trợ liệt kê thiết bị đầu ra âm thanh.',
      };
    }

    const supportsSink = SyncBeatWebAudioEngine.supportsSinkRouting();
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const rawOutputs = all.filter((d) => d.kind === 'audiooutput');
      // Deduplicate Chrome/Edge 'communications' alias so two logical aliases aren't counted as two speakers
      const seenLabels = new Set<string>();
      const outputs = rawOutputs.filter((d) => {
        if (d.deviceId === 'communications') return false;
        const norm = (d.label || '').replace(/^(Default|Communications)\s*-\s*/i, '').trim().toLowerCase();
        if (norm && seenLabels.has(norm) && d.deviceId !== 'default') {
          return false;
        }
        if (norm) seenLabels.add(norm);
        return true;
      });

      const missingLabels = outputs.length > 0 && outputs.every((d) => !d.label);
      const devices: DiscoveredEndpoint[] = outputs.map((d, idx) => {
        const label =
          d.label ||
          (d.deviceId === 'default'
            ? 'Đầu ra mặc định của hệ thống'
            : `Thiết bị đầu ra ${idx + 1}`);
        return {
          endpointId: d.deviceId,
          sourceNamespace: 'web',
          label,
          connectionType: inferConnectionType(label),
          isDefault: d.deviceId === 'default' || idx === 0,
          kind: 'audiooutput',
          supportsSinkRouting: supportsSink,
        };
      });

      const permissionNote = missingLabels
        ? 'Trình duyệt ẩn tên loa thật cho đến khi bạn cấp quyền micro hoặc chạy ứng dụng Windows Native.'
        : !supportsSink
          ? 'Trình duyệt hiện tại không hỗ trợ setSinkId — mọi loa sẽ định tuyến qua đầu ra mặc định. Hãy dùng Chrome/Edge hoặc Windows Native Engine.'
          : null;

      return { devices, permissionNote };
    } catch {
      return {
        devices: [],
        permissionNote: 'Không thể truy vấn danh sách thiết bị âm thanh.',
      };
    }
  }

  public setMasterVolume(volume: number, muted: boolean): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    this.masterMuted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.masterMuted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.015,
      );
    }
  }

  public setAudioMode(mode: AudioModeId): void {
    this.audioMode = mode;
    this.applyAudioModeEq(mode);
  }

  private applyAudioModeEq(mode: AudioModeId): void {
    if (!this.ctx || !this.bassEQ || !this.midEQ || !this.trebleEQ) return;
    const spec = AUDIO_MODES.find((m) => m.id === mode) ?? AUDIO_MODES[0];
    const now = this.ctx.currentTime;
    this.bassEQ.gain.setTargetAtTime(spec.bassGainDb, now, 0.04);
    this.midEQ.gain.setTargetAtTime(spec.midGainDb, now, 0.04);
    this.trebleEQ.gain.setTargetAtTime(spec.trebleGainDb, now, 0.04);
  }

  public syncSpeakers(speakers: SpeakerConfig[]): void {
    speakers = speakers.filter((sp) => sp.sourceNamespace !== 'win');
    const incomingIds = new Set(speakers.map((s) => s.id));
    this.speakerConfigs.clear();
    for (const sp of speakers) {
      this.speakerConfigs.set(sp.id, sp);
    }

    for (const [id, branch] of this.branches.entries()) {
      if (!incomingIds.has(id)) {
        this.disposeBranch(branch);
        this.branches.delete(id);
      }
    }

    if (this.ctx) {
      for (const sp of speakers) {
        this.createOrUpdateBranch(sp);
      }
      this.rebalanceDefaultDestination();
    }
  }

  private createOrUpdateBranch(cfg: SpeakerConfig): void {
    if (!this.ctx || !this.masterGain) return;
    let branch = this.branches.get(cfg.id);

    if (!branch) {
      const splitter = this.ctx.createChannelSplitter(2);
      const gainLL = this.ctx.createGain();
      const gainLR = this.ctx.createGain();
      const gainRL = this.ctx.createGain();
      const gainRR = this.ctx.createGain();
      const merger = this.ctx.createChannelMerger(2);
      const eqChain = new WebAudioEqChain(this.ctx);
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.2;
      limiter.knee.value = 5;
      limiter.ratio.value = 14;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.1;

      const delay = this.ctx.createDelay(1.1);
      const gain = this.ctx.createGain();
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.76;

      splitter.connect(gainLL, 0);
      splitter.connect(gainRL, 1);
      splitter.connect(gainLR, 0);
      splitter.connect(gainRR, 1);

      gainLL.connect(merger, 0, 0);
      gainRL.connect(merger, 0, 0);
      gainLR.connect(merger, 0, 1);
      gainRR.connect(merger, 0, 1);

      // Signal order preserves Smart Sync delay alignment: Merger -> Per-Speaker EQ -> Limiter -> Delay -> Gain -> Analyser
      merger.connect(eqChain.input);
      eqChain.output.connect(limiter);
      limiter.connect(delay);
      delay.connect(gain);
      gain.connect(analyser);

      this.masterGain.connect(splitter);

      branch = {
        id: cfg.id,
        endpointId: cfg.endpointId,
        isDemo: Boolean(cfg.isDemo),
        splitter,
        gainLL,
        gainLR,
        gainRL,
        gainRR,
        merger,
        eqChain,
        limiter,
        delay,
        gain,
        analyser,
        analyserData: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
        spectrumFloatBuf: new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4)),
        streamDest: null,
        audioEl: null,
        routedToOwnSink: false,
        feedsDefaultDest: false,
        routingMode: cfg.isDemo
          ? 'demo'
          : cfg.endpointId === 'default'
            ? 'routed-to-default'
            : 'routed-to-default',
        lastError: null,
        lastLevel: 0,
      };
      this.branches.set(cfg.id, branch);

      // Apply any saved per-speaker EQ immediately
      const existingEq = this.speakerEqConfigs.get(cfg.id);
      if (existingEq) {
        branch.eqChain.apply(existingEq);
      }

      if (
        !cfg.isDemo &&
        cfg.endpointId &&
        cfg.endpointId !== 'default' &&
        SyncBeatWebAudioEngine.supportsSinkRouting()
      ) {
        void this.attachSinkOutput(branch, cfg.endpointId);
      }
    }

    const now = this.ctx.currentTime;
    const totalDelaySec = clampDelayMs(cfg.compensationDelayMs + cfg.manualDelayMs) / 1000;
    branch.delay.delayTime.setTargetAtTime(totalDelaySec, now, 0.018);

    const activeVol =
      cfg.muted || cfg.status === 'DISCONNECTED' || cfg.status === 'ERROR' ? 0 : cfg.volume;
    branch.gain.gain.setTargetAtTime(activeVol, now, 0.015);

    this.applyChannelMatrix(branch, cfg.channelRole, now);
  }

  private async attachSinkOutput(branch: SpeakerBranch, endpointId: string): Promise<void> {
    if (!this.ctx) return;
    try {
      const dest = this.ctx.createMediaStreamDestination();
      const audioEl = new Audio() as HTMLAudioElement & {
        setSinkId?: (id: string) => Promise<void>;
      };
      audioEl.autoplay = true;
      audioEl.srcObject = dest.stream;
      if (typeof audioEl.setSinkId !== 'function') {
        branch.routedToOwnSink = false;
        branch.routingMode = 'routed-to-default';
        branch.lastError = 'Trình duyệt không hỗ trợ setSinkId — đang phát qua loa mặc định.';
        this.rebalanceDefaultDestination();
        return;
      }

      // Strictly verify BOTH setSinkId() AND audioEl.play() before reporting own-sink routing
      await audioEl.setSinkId(endpointId);
      await audioEl.play();

      branch.analyser.connect(dest);
      branch.streamDest = dest;
      branch.audioEl = audioEl;
      branch.routedToOwnSink = true;
      branch.routingMode = 'own-sink';
      branch.lastError = null;
      this.rebalanceDefaultDestination();
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Không mở được sink đầu ra.';
      branch.routedToOwnSink = false;
      branch.routingMode = 'error';
      branch.lastError = `setSinkId/play thất bại (${detail}). Kiểm tra quyền âm thanh trình duyệt hoặc dùng Windows Native Engine.`;
      this.rebalanceDefaultDestination();
    }
  }

  private rebalanceDefaultDestination(): void {
    if (!this.ctx) return;
    let connectedDefaultCount = 0;

    for (const branch of this.branches.values()) {
      const canFeedDefault =
        !branch.routedToOwnSink &&
        branch.routingMode !== 'error' &&
        (connectedDefaultCount === 0 || (!branch.isDemo && branch.endpointId === 'default'));

      if (canFeedDefault && !branch.feedsDefaultDest && connectedDefaultCount === 0) {
        try {
          branch.analyser.connect(this.ctx.destination);
          branch.feedsDefaultDest = true;
          if (!branch.isDemo) branch.routingMode = 'routed-to-default';
          connectedDefaultCount++;
        } catch {
          // Already connected
        }
      } else if (!canFeedDefault && branch.feedsDefaultDest) {
        try {
          branch.analyser.disconnect(this.ctx.destination);
        } catch {
          // Not connected
        }
        branch.feedsDefaultDest = false;
      } else if (branch.feedsDefaultDest) {
        connectedDefaultCount++;
      }
    }
  }

  public getBranchRuntimeSnapshots(): Record<string, BranchRuntimeSnapshot> {
    const out: Record<string, BranchRuntimeSnapshot> = {};
    for (const [id, b] of this.branches.entries()) {
      const rendererReady =
        b.routingMode !== 'error' && (b.routedToOwnSink || b.feedsDefaultDest || b.isDemo);
      out[id] = {
        id: b.id,
        endpointId: b.endpointId,
        rendererReady,
        routingMode: b.routingMode,
        hasSignal: this.telemetry.hasSignal && b.lastLevel > 0.01,
        peakLevel: b.lastLevel,
        lastError: b.lastError,
      };
    }
    return out;
  }

  private applyChannelMatrix(branch: SpeakerBranch, role: ChannelRole, now: number): void {
    if (role === 'left') {
      branch.gainLL.gain.setTargetAtTime(1, now, 0.02);
      branch.gainRL.gain.setTargetAtTime(0, now, 0.02);
      branch.gainLR.gain.setTargetAtTime(1, now, 0.02);
      branch.gainRR.gain.setTargetAtTime(0, now, 0.02);
    } else if (role === 'right') {
      branch.gainLL.gain.setTargetAtTime(0, now, 0.02);
      branch.gainRL.gain.setTargetAtTime(1, now, 0.02);
      branch.gainLR.gain.setTargetAtTime(0, now, 0.02);
      branch.gainRR.gain.setTargetAtTime(1, now, 0.02);
    } else {
      branch.gainLL.gain.setTargetAtTime(1, now, 0.02);
      branch.gainRL.gain.setTargetAtTime(0, now, 0.02);
      branch.gainLR.gain.setTargetAtTime(0, now, 0.02);
      branch.gainRR.gain.setTargetAtTime(1, now, 0.02);
    }
  }

  private disposeBranch(branch: SpeakerBranch): void {
    try {
      this.masterGain?.disconnect(branch.splitter);
    } catch {
      // ignore
    }
    try {
      branch.eqChain.dispose();
      branch.limiter.disconnect();
      branch.analyser.disconnect();
      branch.gain.disconnect();
      branch.delay.disconnect();
      branch.merger.disconnect();
      branch.splitter.disconnect();
    } catch {
      // ignore
    }
    if (branch.audioEl) {
      branch.audioEl.pause();
      branch.audioEl.srcObject = null;
    }
  }

  // --- Browser YouTube Audio Capture (Web Fallback with suppressLocalAudioPlayback detection) ---
  public async startBrowserCapture(): Promise<{
    ok: boolean;
    sourceLabel: string | null;
    suppressLocalAudioApplied: boolean;
    error: string | null;
  }> {
    this.stopBrowserCapture();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      return {
        ok: false,
        sourceLabel: null,
        suppressLocalAudioApplied: false,
        error:
          'Trình duyệt không hỗ trợ thu âm thẻ (hãy dùng Chrome/Edge hoặc ứng dụng Windows Native).',
      };
    }

    try {
      const ctx = this.ensureContext();
      const supportedConstraints =
        (navigator.mediaDevices.getSupportedConstraints?.() as Record<string, boolean> | undefined) ??
        {};
      const wantsSuppressLocal = 'suppressLocalAudioPlayback' in supportedConstraints;

      let stream: MediaStream;
      let suppressApplied = false;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            ...(wantsSuppressLocal ? { suppressLocalAudioPlayback: true } : {}),
          } as MediaTrackConstraints,
        });
        const settings = stream.getAudioTracks()[0]?.getSettings() as
          | (MediaTrackSettings & { suppressLocalAudioPlayback?: boolean })
          | undefined;
        suppressApplied = settings?.suppressLocalAudioPlayback === true;
      } catch (firstErr) {
        if (firstErr instanceof Error && firstErr.name === 'NotAllowedError') {
          throw firstErr;
        }
        // Retry without suppressLocalAudioPlayback on browsers that reject it
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      }

      const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
      if (surface && surface !== 'browser') {
        stream.getTracks().forEach((t) => t.stop());
        return { ok: false, sourceLabel: null, suppressLocalAudioApplied: false,
          error: 'Hãy chọn Thẻ trình duyệt (YouTube), không chọn toàn màn hình hoặc cửa sổ.' };
      }
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        return {
          ok: false,
          sourceLabel: null,
          suppressLocalAudioApplied: false,
          error:
            'Chưa nhận được kênh âm thanh. Hãy tích vào "Chia sẻ âm thanh thẻ" khi chọn thẻ YouTube.',
        };
      }

      // Keep the selected tab's video track alive (unused); stopping it can terminate sharing.

      const source = ctx.createMediaStreamSource(stream);
      if (this.busInput) {
        source.connect(this.busInput);
      }

      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => {
          if (this.captureStream !== stream) return;
          this.stopBrowserCapture();
          this.onCaptureEnded?.();
        }, { once: true });
      }

      this.captureStream = stream;
      this.captureSource = source;
      return {
        ok: true,
        sourceLabel: audioTracks[0].label || 'Thẻ trình duyệt (YouTube)',
        suppressLocalAudioApplied: suppressApplied,
        error: null,
      };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Bạn đã hủy chia sẻ âm thanh trình duyệt.'
          : 'Không thể bắt đầu thu âm từ trình duyệt. Vui lòng thử lại trên Chrome hoặc Edge.';
      return { ok: false, sourceLabel: null, suppressLocalAudioApplied: false, error: msg };
    }
  }

  public stopBrowserCapture(): void {
    if (this.captureSource) {
      try {
        this.captureSource.disconnect();
      } catch {
        // ignore
      }
      this.captureSource = null;
    }
    if (this.captureStream) {
      this.captureStream.getTracks().forEach((t) => t.stop());
      this.captureStream = null;
    }
  }

  // --- Local FLAC / PCM Player (Single Decode -> Fan-Out) ---
  public async decodeAudioBlob(blob: Blob): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    return await ctx.decodeAudioData(arrayBuffer);
  }

  public loadDecodedBuffer(buffer: AudioBuffer): void {
    this.stopBufferPlayback(false);
    this.currentBuffer = buffer;
    this.playbackOffsetSec = 0;
  }

  public loadSynthesizedReferenceTrack(durationSec = 24): AudioBuffer {
    const ctx = this.ensureContext();
    const sr = ctx.sampleRate;
    const totalSamples = Math.floor(sr * durationSec);
    const buffer = ctx.createBuffer(2, totalSamples, sr);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    const chords = [
      [110.0, 164.81, 261.63, 329.63, 392.0],
      [87.31, 130.81, 220.0, 261.63, 329.63],
      [130.81, 196.0, 246.94, 293.66, 392.0],
      [98.0, 146.83, 196.0, 246.94, 329.63],
    ];
    const barSec = 3.0;
    const beatSec = 0.5;

    for (let i = 0; i < totalSamples; i++) {
      const t = i / sr;
      const chordIdx = Math.floor(t / barSec) % chords.length;
      const chord = chords[chordIdx];
      const barPos = (t % barSec) / barSec;
      const padEnv =
        Math.sin(Math.PI * Math.min(1, barPos / 0.15)) *
        (barPos > 0.85 ? (1 - barPos) / 0.15 : 1);

      let padL = 0;
      let padR = 0;
      for (let c = 1; c < chord.length; c++) {
        const f = chord[c];
        const w =
          Math.sin(2 * Math.PI * f * t + Math.sin(2 * Math.PI * 0.25 * t) * 0.4) +
          0.18 * Math.sin(2 * Math.PI * f * 3 * t);
        const pan = c / (chord.length - 1);
        padL += w * (1 - pan * 0.5) * 0.05;
        padR += w * (0.5 + pan * 0.5) * 0.05;
      }

      const beatTime = t % (beatSec * 2);
      const kickEnv = Math.exp(-beatTime * 11);
      const kickFreq = 52 + 88 * Math.exp(-beatTime * 28);
      const kick = Math.sin(2 * Math.PI * kickFreq * beatTime) * kickEnv * 0.34;

      const rootFreq = chord[0];
      const bass =
        (Math.sin(2 * Math.PI * rootFreq * t) + 0.25 * Math.sin(2 * Math.PI * rootFreq * 2 * t)) *
        0.14;

      // Crisp high-frequency percussive air for clear upper-spectrum EQ testing
      const hatTime = t % (beatSec * 0.5);
      const hatEnv = Math.exp(-hatTime * 32);
      const hat =
        (Math.sin(2 * Math.PI * 6400 * t) + Math.sin(2 * Math.PI * 9800 * t)) * hatEnv * 0.04;

      const stepTime = t % (beatSec * 0.5);
      const arpNote = chord[1 + (Math.floor(t / (beatSec * 0.5)) % (chord.length - 1))] * 2;
      const arpEnv = Math.exp(-stepTime * 9.5);
      const arp = Math.sin(2 * Math.PI * arpNote * stepTime) * arpEnv * 0.06;

      const fadeIn = Math.min(1, t / 0.5);
      const fadeOut = Math.min(1, (durationSec - t) / 0.8);
      const master = fadeIn * fadeOut;

      left[i] = Math.tanh((padL * padEnv + kick + bass + arp * 1.1 + hat) * master);
      right[i] = Math.tanh((padR * padEnv + kick + bass + arp * 0.7 + hat * 0.85) * master);
    }

    this.loadDecodedBuffer(buffer);
    return buffer;
  }

  public playBuffer(offsetSec?: number): boolean {
    if (!this.currentBuffer) return false;
    const ctx = this.ensureContext();
    if (!this.busInput) return false;

    this.stopBufferPlayback(true);
    const startOffset = Math.max(
      0,
      Math.min(this.currentBuffer.duration - 0.05, offsetSec ?? this.playbackOffsetSec),
    );

    const src = ctx.createBufferSource();
    src.buffer = this.currentBuffer;
    src.connect(this.busInput);
    src.onended = () => {
      if (this.bufferSource === src && this.isPlayingBuffer) {
        this.isPlayingBuffer = false;
        this.playbackOffsetSec = 0;
        this.bufferSource = null;
        this.onTrackEnded?.();
      }
    };

    this.bufferSource = src;
    this.playbackOffsetSec = startOffset;
    this.playbackStartedAtCtx = ctx.currentTime;
    this.isPlayingBuffer = true;
    src.start(0, startOffset);
    return true;
  }

  public pauseBuffer(): number {
    if (this.isPlayingBuffer && this.ctx) {
      this.playbackOffsetSec = Math.min(
        this.currentBuffer?.duration ?? 0,
        this.playbackOffsetSec + (this.ctx.currentTime - this.playbackStartedAtCtx),
      );
    }
    this.stopBufferPlayback(true);
    return this.playbackOffsetSec;
  }

  private stopBufferPlayback(keepOffset: boolean): void {
    if (this.bufferSource) {
      const old = this.bufferSource;
      this.bufferSource = null;
      old.onended = null;
      try {
        old.stop();
        old.disconnect();
      } catch {
        // ignore
      }
    }
    this.isPlayingBuffer = false;
    if (!keepOffset) {
      this.playbackOffsetSec = 0;
    }
  }

  public getPlaybackPositionSec(): number {
    if (!this.currentBuffer) return 0;
    if (this.isPlayingBuffer && this.ctx) {
      return Math.min(
        this.currentBuffer.duration,
        this.playbackOffsetSec + (this.ctx.currentTime - this.playbackStartedAtCtx),
      );
    }
    return this.playbackOffsetSec;
  }

  public getBufferDurationSec(): number {
    return this.currentBuffer?.duration ?? 0;
  }

  public hasLoadedBuffer(): boolean {
    return this.currentBuffer !== null;
  }

  public playTestChime(speakerId?: string): void {
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const env = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(523.25, now);
    osc1.frequency.exponentialRampToValueAtTime(783.99, now + 0.14);
    osc2.frequency.setValueAtTime(1046.5, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);

    osc1.connect(env);
    osc2.connect(env);

    const branch = speakerId ? this.branches.get(speakerId) : undefined;
    if (branch) {
      env.connect(branch.eqChain.input);
      if (!branch.feedsDefaultDest && !branch.routedToOwnSink) {
        env.connect(ctx.destination);
      }
    } else if (this.masterAnalyser) {
      env.connect(this.masterAnalyser);
      env.connect(ctx.destination);
    }

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.45);
    osc2.stop(now + 0.45);
  }

  public async runMicrophoneCalibration(
    speakers: SpeakerConfig[],
    onProgress: (step: string, speakerName?: string) => void,
    signal: AbortSignal,
  ): Promise<{
    ok: boolean;
    measurements: CalibrationMeasurement[];
    error: string | null;
  }> {
    if (speakers.length === 0) {
      return {
        ok: false,
        measurements: [],
        error: 'Hãy thêm ít nhất một loa trước khi hiệu chỉnh.',
      };
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return {
        ok: false,
        measurements: [],
        error: 'Trình duyệt không hỗ trợ truy cập micro. Hãy dùng hiệu chỉnh thủ công.',
      };
    }

    let micStream: MediaStream | null = null;
    try {
      onProgress('Đang yêu cầu quyền sử dụng micro...');
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch {
      return {
        ok: false,
        measurements: [],
        error:
          'Không thể truy cập micro. Vui lòng cấp quyền hoặc chuyển sang chỉnh độ trễ thủ công.',
      };
    }

    const ctx = this.ensureContext();
    const sr = ctx.sampleRate;
    const chirpData = generateLogChirp(sr, 0.18, 380, 4200);
    const chirpBuffer = ctx.createBuffer(1, chirpData.length, sr);
    chirpBuffer.getChannelData(0).set(chirpData);

    const micSource = ctx.createMediaStreamSource(micStream);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    let capturing: Float32Array[] = [];
    let isCapturing = false;
    let captureNode: AudioNode;
    let workletBlobUrl: string | null = null;

    // Prefer modern AudioWorkletNode; only fall back to ScriptProcessor if AudioWorklet unavailable
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      const workletCode = `
        class SyncBeatMicTap extends AudioWorkletProcessor {
          process(inputs) {
            const ch = inputs[0]?.[0];
            if (ch && ch.length) this.port.postMessage(new Float32Array(ch));
            return true;
          }
        }
        registerProcessor('syncbeat-mic-tap', SyncBeatMicTap);
      `;
      workletBlobUrl = URL.createObjectURL(
        new Blob([workletCode], { type: 'application/javascript' }),
      );
      await ctx.audioWorklet.addModule(workletBlobUrl);
      const workletNode = new AudioWorkletNode(ctx, 'syncbeat-mic-tap');
      workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
        if (isCapturing && ev.data) capturing.push(ev.data);
      };
      captureNode = workletNode;
    } else {
      const recorder = ctx.createScriptProcessor(4096, 1, 1);
      recorder.onaudioprocess = (ev) => {
        if (!isCapturing) return;
        capturing.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      captureNode = recorder;
    }

    micSource.connect(captureNode);
    captureNode.connect(silentGain);
    silentGain.connect(ctx.destination);

    const rawMeasurements: CalibrationMeasurement[] = [];

    try {
      for (const sp of speakers) {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const branch = this.branches.get(sp.id);
        const canRouteExplicitly =
          (branch && branch.routedToOwnSink && branch.streamDest !== null) ||
          (!sp.isDemo && sp.endpointId === 'default');

        // NEVER route a non-default speaker to ctx.destination and misattribute default speaker delay to it!
        if (!canRouteExplicitly) {
          rawMeasurements.push({
            speakerId: sp.id,
            speakerName: sp.customName || sp.name,
            arrivalMs: 0,
            snrDb: 0,
            confidence: 0,
            rejected: true,
            reason:
              'CALIBRATION_UNAVAILABLE: Không định tuyến được đầu ra riêng tới loa này (cần Windows Native hoặc quyền setSinkId).',
          });
          continue;
        }

        onProgress('Đang phát tín hiệu kiểm tra...', sp.customName || sp.name);
        capturing = [];
        isCapturing = true;

        const src = ctx.createBufferSource();
        src.buffer = chirpBuffer;
        if (branch && branch.routedToOwnSink && branch.streamDest) {
          src.connect(branch.streamDest);
        } else {
          src.connect(ctx.destination);
        }
        src.start();

        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(resolve, 1050);
          signal.addEventListener(
            'abort',
            () => {
              window.clearTimeout(timer);
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        });

        isCapturing = false;

        const total = capturing.reduce((acc, c) => acc + c.length, 0);
        const flat = new Float32Array(total);
        let offset = 0;
        for (const chunk of capturing) {
          flat.set(chunk, offset);
          offset += chunk.length;
        }

        const peak = computeCorrelationPeak(flat, chirpData, sr, 0, 950);
        rawMeasurements.push({
          speakerId: sp.id,
          speakerName: sp.customName || sp.name,
          arrivalMs: peak.arrivalMs,
          snrDb: peak.snrDb,
          confidence: peak.confidence,
          rejected: false,
        });

        await new Promise((r) => window.setTimeout(r, 200));
      }

      const validCandidates = rawMeasurements.filter((m) => !m.rejected);
      const unavailable = rawMeasurements.filter((m) => m.rejected);
      const filtered = [...rejectMeasurementOutliers(validCandidates, 6), ...unavailable];
      const anyValid = filtered.some((m) => !m.rejected);
      return {
        ok: anyValid,
        measurements: filtered,
        error: anyValid
          ? null
          : 'Không có loa nào đủ điều kiện định tuyến riêng hoặc đủ SNR để hiệu chỉnh tự động. Hãy dùng Windows Native Engine hoặc Manual Sync.',
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { ok: false, measurements: [], error: 'Đã hủy quá trình hiệu chỉnh.' };
      }
      return {
        ok: false,
        measurements: [],
        error: 'Quá trình hiệu chỉnh gặp sự cố. Hãy chuyển sang chỉnh độ trễ thủ công.',
      };
    } finally {
      isCapturing = false;
      try {
        captureNode.disconnect();
      } catch {
        // ignore
      }
      micSource.disconnect();
      silentGain.disconnect();
      micStream.getTracks().forEach((t) => t.stop());
      if (workletBlobUrl) {
        URL.revokeObjectURL(workletBlobUrl);
      }
    }
  }

  public sampleTelemetry(): {
    telemetry: VisualizerTelemetry;
    speakerLevels: Record<string, number>;
  } {
    const t = this.telemetry;
    const speakerLevels: Record<string, number> = {};

    if (!this.masterAnalyser || !this.ctx || this.ctx.state !== 'running') {
      t.bins.fill(0);
      t.waveform.fill(0);
      t.rms = 0;
      t.peak = 0;
      t.bass = 0;
      t.mid = 0;
      t.treble = 0;
      t.isClipping = false;
      t.hasSignal = false;
      for (const id of this.branches.keys()) {
        speakerLevels[id] = 0;
      }
      return { telemetry: t, speakerLevels };
    }

    this.masterAnalyser.getByteFrequencyData(this.freqBuf);
    this.masterAnalyser.getFloatTimeDomainData(this.timeBuf);

    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < this.timeBuf.length; i++) {
      const s = Math.abs(this.timeBuf[i]);
      sumSq += s * s;
      if (s > peak) peak = s;
    }
    const rms = Math.sqrt(sumSq / this.timeBuf.length);

    const wStep = Math.floor(this.timeBuf.length / 64);
    for (let i = 0; i < 64; i++) {
      t.waveform[i] = this.timeBuf[i * wStep] ?? 0;
    }

    let bassSum = 0;
    let midSum = 0;
    let trebleSum = 0;
    const maxUsefulBin = Math.min(this.freqBuf.length, 420);
    for (let b = 0; b < 32; b++) {
      const start = Math.floor(Math.pow(b / 32, 1.85) * maxUsefulBin);
      const end = Math.max(start + 1, Math.floor(Math.pow((b + 1) / 32, 1.85) * maxUsefulBin));
      let acc = 0;
      for (let k = start; k < end; k++) {
        acc += this.freqBuf[k];
      }
      const val = acc / ((end - start) * 255);
      t.bins[b] = t.bins[b] * 0.45 + val * 0.55;
      if (b < 6) bassSum += t.bins[b];
      else if (b < 18) midSum += t.bins[b];
      else trebleSum += t.bins[b];
    }

    t.rms = t.rms * 0.4 + rms * 0.6;
    t.peak = Math.max(peak, t.peak * 0.88);
    t.bass = bassSum / 6;
    t.mid = midSum / 12;
    t.treble = trebleSum / 14;
    t.isClipping = peak >= 0.985;
    t.hasSignal = rms > 0.004 || t.bass > 0.04;

    for (const [id, branch] of this.branches.entries()) {
      branch.analyser.getByteFrequencyData(branch.analyserData);
      let sAcc = 0;
      const sampleEnd = Math.min(128, branch.analyserData.length);
      for (let i = 0; i < sampleEnd; i++) {
        sAcc += branch.analyserData[i];
      }
      const level = Math.min(1, (sAcc / (sampleEnd * 255)) * 2.2);
      branch.lastLevel = level;
      speakerLevels[id] = level;
    }

    return { telemetry: t, speakerLevels };
  }

  public dispose(): void {
    this.disconnectNativePcm();
    this.stopBufferPlayback(false);
    this.stopBrowserCapture();
    this.masterEqChain?.dispose();
    for (const branch of this.branches.values()) {
      this.disposeBranch(branch);
    }
    this.branches.clear();
    if (this.ctx) {
      void this.ctx.close().catch(() => {
        // ignore
      });
      this.ctx = null;
    }
  }
}

