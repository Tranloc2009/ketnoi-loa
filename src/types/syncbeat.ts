export type AudioSourceMode = 'youtube' | 'flac';

export type SpeakerConnectionStatus =
  | 'PAIRED'
  | 'AVAILABLE'
  | 'INITIALIZING'
  | 'READY'
  | 'STREAMING'
  | 'MUTED'
  | 'DISCONNECTED'
  | 'ERROR';

export type ChannelRole = 'stereo' | 'left' | 'right';

export type SpeakerShapeId =
  | 'jbl-cylindrical'
  | 'jbl-partybox'
  | 'marshall-amp'
  | 'sony-ult'
  | 'harman-dome'
  | 'studio-monitor';

export type AudioModeId = 'party' | 'stereo' | 'bass' | 'chill' | 'custom';

export type StageThemeId =
  | 'luxury-studio'
  | 'concert-arena'
  | 'minimal-white'
  | 'neon-club'
  | 'rooftop-party';

export type GraphicsQuality = 'auto' | 'low' | 'medium' | 'high';

export type SyncQualityStatus =
  | 'uncalibrated'
  | 'calibrating'
  | 'calibrated'
  | 'recheck'
  | 'unverified';

export type EngineBackendMode = 'web-audio' | 'windows-native';

export type RepeatMode = 'off' | 'all' | 'one';

export type HardwareTestVerdict =
  | 'PASS'
  | 'FAIL'
  | 'PARTIAL'
  | 'NOT TESTED'
  | 'HARDWARE REQUIRED'
  | 'UNSUPPORTED';

export interface SpeakerAssetMeta {
  assetId: SpeakerShapeId;
  brand: string;
  label: string;
  model: string;
  nameAliases: string[];
  dimensions: { width: number; height: number; depth: number };
  accentColor: string;
  description: string;
}

export interface StagePosition {
  x: number;
  z: number;
  rotationY: number;
}

export interface SpeakerConfig {
  id: string;
  endpointId: string;
  name: string;
  customName?: string;
  brand: string;
  model: string;
  connectionType: 'bluetooth' | 'usb' | 'aux' | 'hdmi' | 'internal' | 'demo';
  assetId: SpeakerShapeId;
  status: SpeakerConnectionStatus;
  volume: number; // 0..1
  muted: boolean;
  channelRole: ChannelRole;
  manualDelayMs: number; // 0..1000
  measuredLatencyMs: number | null; // null if never measured
  compensationDelayMs: number; // computed by Smart Sync Engine
  driftPpm: number; // estimated clock drift
  underrunCount: number;
  stagePosition: StagePosition;
  customPosition?: StagePosition | null;
  lastError?: string | null;
  isDemo?: boolean;
  /** Output level 0..1 updated from real audio routing / analyser */
  liveLevel?: number;
}

export interface DiscoveredEndpoint {
  endpointId: string;
  label: string;
  connectionType: 'bluetooth' | 'usb' | 'aux' | 'hdmi' | 'internal';
  isDefault: boolean;
  kind: 'audiooutput';
  supportsSinkRouting: boolean;
}

export interface FlacTrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  fileName: string;
  fileSizeBytes: number;
  codec: 'FLAC' | 'WAV' | 'MP3' | 'SYNTH';
  bitDepth: number | null; // e.g. 16 or 24
  sampleRateHz: number | null; // e.g. 44100, 48000, 96000, 192000
  channels: number | null;
  coverDataUrl: string | null;
  addedAt: number;
  isStoredLocally: boolean;
  isDemoSample?: boolean;
}

export interface AudioOutputFormatInfo {
  sampleRateHz: number;
  channelCount: number;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  label: string;
  isBitPerfect: boolean;
}

export interface BrowserCaptureState {
  active: boolean;
  signalDetected: boolean;
  sourceLabel: string | null;
  browserHint: string | null;
  error: string | null;
  echoGuardTipVisible: boolean;
}

export interface VisualizerTelemetry {
  bins: Float32Array; // 32 normalized frequency bands 0..1
  waveform: Float32Array; // 64 normalized time-domain samples -1..1
  rms: number; // 0..1
  peak: number; // 0..1
  bass: number; // 0..1
  mid: number; // 0..1
  treble: number; // 0..1
  isClipping: boolean;
  hasSignal: boolean;
}

export interface CalibrationMeasurement {
  speakerId: string;
  speakerName: string;
  arrivalMs: number;
  snrDb: number;
  confidence: number; // 0..1
  rejected: boolean;
  reason?: string;
}

export interface SpeakerProfilePreset {
  id: string;
  name: string;
  updatedAt: number;
  speakers: Array<Omit<SpeakerConfig, 'liveLevel' | 'status'>>;
  audioMode: AudioModeId;
  stageTheme: StageThemeId;
  masterVolume: number;
}

export interface NativeEngineStatus {
  connected: boolean;
  url: string;
  version: string | null;
  osHint: string | null;
  lastCheckedAt: number | null;
  error: string | null;
}

export interface HardwareTestRow {
  id: string;
  title: string;
  verdict: HardwareTestVerdict;
  detail: string;
}

import type { EqPresetDefinition, ParametricEqConfig } from '../audio/parametricEq';

export interface SyncBeatPersistedState {
  sourceMode: AudioSourceMode;
  audioMode: AudioModeId;
  stageTheme: StageThemeId;
  graphicsQuality: GraphicsQuality;
  masterVolume: number;
  masterMuted: boolean;
  speakers: Array<Omit<SpeakerConfig, 'liveLevel' | 'status'>>;
  activeProfileId: string;
  profiles: SpeakerProfilePreset[];
  syncQuality: SyncQualityStatus;
  lastCalibratedAt: number | null;
  repeatMode: RepeatMode;
  shuffle: boolean;
  trayEcoHintDismissed: boolean;
  masterEq: ParametricEqConfig;
  speakerEqMap: Record<string, ParametricEqConfig>;
  customEqPresets: EqPresetDefinition[];
}
