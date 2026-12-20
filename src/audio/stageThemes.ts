import type { AudioModeId, StageThemeId } from '../types/syncbeat';

export interface StageThemePalette {
  id: StageThemeId;
  name: string;
  description: string;
  bgHex: number;
  bgCss: string;
  fogHex: number;
  fogDensity: number;
  floorHex: number;
  floorRoughness: number;
  floorMetalness: number;
  plinthHex: number;
  wallHex: number;
  keyLightHex: number;
  keyLightIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  rimLightHex: number;
  rimLightIntensity: number;
  accentHex: number;
  accentCss: string;
  ledBgHex: string;
  isLight: boolean;
}

export const STAGE_THEMES: StageThemePalette[] = [
  {
    id: 'luxury-studio',
    name: 'Luxury Studio',
    description: 'Nền graphite #101216 sang trọng, ánh sáng hổ phách ấm và bóng tiếp xúc mềm.',
    bgHex: 0x101216,
    bgCss: '#101216',
    fogHex: 0x0e1014,
    fogDensity: 0.034,
    floorHex: 0x14171d,
    floorRoughness: 0.28,
    floorMetalness: 0.38,
    plinthHex: 0x1a1e24,
    wallHex: 0x13161c,
    keyLightHex: 0xffebd2,
    keyLightIntensity: 2.35,
    hemiSkyHex: 0x9ab0d4,
    hemiGroundHex: 0x201a14,
    hemiIntensity: 0.92,
    rimLightHex: 0xffb55c,
    rimLightIntensity: 1.45,
    accentHex: 0xffb55c,
    accentCss: '#FFB55C',
    ledBgHex: '#0C0F14',
    isLight: false,
  },
  {
    id: 'concert-arena',
    name: 'Concert Arena',
    description: 'Sân khấu trình diễn rộng lớn với đèn rọi cường độ cao.',
    bgHex: 0x07080d,
    bgCss: '#07080D',
    fogHex: 0x07080d,
    fogDensity: 0.032,
    floorHex: 0x11131a,
    floorRoughness: 0.22,
    floorMetalness: 0.48,
    plinthHex: 0x1a1e28,
    wallHex: 0x0e1118,
    keyLightHex: 0xe6f0ff,
    keyLightIntensity: 2.6,
    hemiSkyHex: 0x5c82c4,
    hemiGroundHex: 0x0c0d14,
    hemiIntensity: 0.85,
    rimLightHex: 0xf97316,
    rimLightIntensity: 2.0,
    accentHex: 0xf97316,
    accentCss: '#F97316',
    ledBgHex: '#06080E',
    isLight: false,
  },
  {
    id: 'minimal-white',
    name: 'Minimal White',
    description: 'Phòng trưng bày âm thanh sáng sủa tối giản.',
    bgHex: 0xe4e6ea,
    bgCss: '#E4E6EA',
    fogHex: 0xe4e6ea,
    fogDensity: 0.028,
    floorHex: 0xd5d8df,
    floorRoughness: 0.48,
    floorMetalness: 0.06,
    plinthHex: 0xf2f3f6,
    wallHex: 0xdadce2,
    keyLightHex: 0xfff8ee,
    keyLightIntensity: 2.2,
    hemiSkyHex: 0xffffff,
    hemiGroundHex: 0xbec3cc,
    hemiIntensity: 1.25,
    rimLightHex: 0xd97706,
    rimLightIntensity: 1.0,
    accentHex: 0xd97706,
    accentCss: '#D97706',
    ledBgHex: '#191C22',
    isLight: true,
  },
  {
    id: 'neon-club',
    name: 'Neon Club',
    description: 'Không gian DJ xanh lam dịu kết hợp điểm nhấn đồng cam.',
    bgHex: 0x080c14,
    bgCss: '#080C14',
    fogHex: 0x080c14,
    fogDensity: 0.038,
    floorHex: 0x0e1420,
    floorRoughness: 0.2,
    floorMetalness: 0.52,
    plinthHex: 0x162032,
    wallHex: 0x0c111b,
    keyLightHex: 0xbde8ff,
    keyLightIntensity: 2.1,
    hemiSkyHex: 0x22d3ee,
    hemiGroundHex: 0x0d111a,
    hemiIntensity: 0.8,
    rimLightHex: 0x38bdf8,
    rimLightIntensity: 2.1,
    accentHex: 0x38bdf8,
    accentCss: '#38BDF8',
    ledBgHex: '#050A12',
    isLight: false,
  },
  {
    id: 'rooftop-party',
    name: 'Rooftop Night',
    description: 'Ánh đèn đêm thành phố ấm áp, chiều sâu không gian mở.',
    bgHex: 0x10131c,
    bgCss: '#10131C',
    fogHex: 0x10131c,
    fogDensity: 0.034,
    floorHex: 0x1a1d24,
    floorRoughness: 0.62,
    floorMetalness: 0.14,
    plinthHex: 0x242831,
    wallHex: 0x151923,
    keyLightHex: 0xffd199,
    keyLightIntensity: 2.25,
    hemiSkyHex: 0x5c7399,
    hemiGroundHex: 0x1e1917,
    hemiIntensity: 0.85,
    rimLightHex: 0xf4a261,
    rimLightIntensity: 1.6,
    accentHex: 0xf4a261,
    accentCss: '#F4A261',
    ledBgHex: '#0D1018',
    isLight: false,
  },
];

export function getStageTheme(id: StageThemeId): StageThemePalette {
  return STAGE_THEMES.find((t) => t.id === id) ?? STAGE_THEMES[0];
}

export interface AudioModeSpec {
  id: AudioModeId;
  name: string;
  shortDesc: string;
  bassGainDb: number;
  midGainDb: number;
  trebleGainDb: number;
}

export const AUDIO_MODES: AudioModeSpec[] = [
  {
    id: 'party',
    name: 'Party',
    shortDesc: 'Mọi loa phát cùng nội dung âm thanh.',
    bassGainDb: 2,
    midGainDb: 0,
    trebleGainDb: 1.5,
  },
  {
    id: 'stereo',
    name: 'Stereo',
    shortDesc: 'Phân tách kênh Trái / Phải theo từng loa.',
    bassGainDb: 0,
    midGainDb: 0,
    trebleGainDb: 0,
  },
  {
    id: 'bass',
    name: 'Bass Boost',
    shortDesc: 'Tăng cường dải trầm kèm limiter chống méo.',
    bassGainDb: 6.5,
    midGainDb: -0.5,
    trebleGainDb: 1,
  },
  {
    id: 'chill',
    name: 'Chill',
    shortDesc: 'Âm thanh ấm áp, dịu tai nghe lâu.',
    bassGainDb: 1.5,
    midGainDb: -1.5,
    trebleGainDb: -2,
  },
  {
    id: 'custom',
    name: 'Custom',
    shortDesc: 'Tùy chỉnh độc lập từng loa và độ trễ.',
    bassGainDb: 0,
    midGainDb: 0,
    trebleGainDb: 0,
  },
];
