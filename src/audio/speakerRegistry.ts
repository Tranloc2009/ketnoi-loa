import type { SpeakerAssetMeta, SpeakerShapeId } from '../types/syncbeat';

export const SPEAKER_ASSETS: SpeakerAssetMeta[] = [
  {
    assetId: 'jbl-cylindrical',
    brand: 'JBL',
    label: 'JBL Portable (Charge / Flip / Xtreme)',
    model: 'Charge 5',
    nameAliases: ['jbl', 'charge', 'flip', 'xtreme', 'boombox', 'go 3', 'go 4', 'clip'],
    dimensions: { width: 1.18, height: 0.56, depth: 0.56 },
    accentColor: '#F06A35',
    description: 'Thân trụ bọc vải âm học, màng bass thụ động hai bên.',
  },
  {
    assetId: 'jbl-partybox',
    brand: 'JBL',
    label: 'Party Tower (PartyBox / XBOOM)',
    model: 'PartyBox',
    nameAliases: ['partybox', 'xboom', 'lg ', 'tower', 'stage 320'],
    dimensions: { width: 0.86, height: 1.62, depth: 0.72 },
    accentColor: '#F59E0B',
    description: 'Tháp loa công suất lớn với đôi woofer và viền ánh sáng nhịp điệu.',
  },
  {
    assetId: 'marshall-amp',
    brand: 'Marshall',
    label: 'Marshall Classic (Emberton / Stanmore)',
    model: 'Emberton II',
    nameAliases: ['marshall', 'emberton', 'middleton', 'kilburn', 'stockwell', 'acton', 'stanmore', 'woburn', 'tufton'],
    dimensions: { width: 1.24, height: 0.68, depth: 0.58 },
    accentColor: '#D4A853',
    description: 'Vỏ da sần cổ điển, lưới đan và núm xoay đồng thau.',
  },
  {
    assetId: 'sony-ult',
    brand: 'Sony',
    label: 'Sony ULT / Extra Bass (SRS-XB)',
    model: 'ULT Field 1',
    nameAliases: ['sony', 'ult', 'srs-xb', 'srs-', 'x-series', 'xe200', 'xe300', 'xg300'],
    dimensions: { width: 1.15, height: 0.62, depth: 0.6 },
    accentColor: '#5CC8E0',
    description: 'Thiết kế vát cạnh chắc chắn, dải đèn viền phản ứng theo tín hiệu thật.',
  },
  {
    assetId: 'harman-dome',
    brand: 'Harman Kardon',
    label: 'Harman Kardon (Onyx / Aura Studio)',
    model: 'Onyx Studio',
    nameAliases: ['harman', 'kardon', 'onyx', 'aura', 'go + play', 'soundsticks'],
    dimensions: { width: 1.05, height: 1.08, depth: 0.64 },
    accentColor: '#E5E7EB',
    description: 'Khung vòng kim loại điêu khắc và vòm âm học sang trọng.',
  },
  {
    assetId: 'studio-monitor',
    brand: 'Studio Hi-Fi',
    label: 'Loa Bookshelf / Phổ thông',
    model: 'Reference Monitor',
    nameAliases: ['bose', 'soundlink', 'soundcore', 'edifier', 'xiaomi', 'creative', 'logitech', 'realtek', 'speaker', 'hdmi', 'usb', 'dac'],
    dimensions: { width: 0.82, height: 1.22, depth: 0.72 },
    accentColor: '#E89A3C',
    description: 'Thùng loa kiểm âm gỗ óc chó & nhôm phay, phù hợp mọi thiết bị.',
  },
];

export function matchSpeakerAsset(deviceLabel: string): SpeakerAssetMeta {
  const normalized = deviceLabel.toLowerCase();
  // Check PartyBox before generic JBL so PartyBox gets tower geometry
  const partyBox = SPEAKER_ASSETS.find((a) => a.assetId === 'jbl-partybox')!;
  if (partyBox.nameAliases.some((alias) => normalized.includes(alias))) {
    return partyBox;
  }

  for (const asset of SPEAKER_ASSETS) {
    if (asset.assetId === 'studio-monitor' || asset.assetId === 'jbl-partybox') continue;
    if (asset.nameAliases.some((alias) => normalized.includes(alias))) {
      return asset;
    }
  }

  return SPEAKER_ASSETS.find((a) => a.assetId === 'studio-monitor')!;
}

export function getSpeakerAssetById(assetId: SpeakerShapeId): SpeakerAssetMeta {
  return (
    SPEAKER_ASSETS.find((a) => a.assetId === assetId) ??
    SPEAKER_ASSETS[SPEAKER_ASSETS.length - 1]
  );
}

export function inferConnectionType(
  label: string,
): 'bluetooth' | 'usb' | 'aux' | 'hdmi' | 'internal' {
  const l = label.toLowerCase();
  if (
    l.includes('bluetooth') ||
    l.includes('jbl') ||
    l.includes('marshall') ||
    l.includes('sony') ||
    l.includes('bose') ||
    l.includes('harman') ||
    l.includes('soundcore') ||
    l.includes('airpods') ||
    l.includes('hands-free') ||
    l.includes('stereo')
  ) {
    return 'bluetooth';
  }
  if (l.includes('usb') || l.includes('dac') || l.includes('focusrite') || l.includes('scarlett')) {
    return 'usb';
  }
  if (l.includes('hdmi') || l.includes('displayport') || l.includes('monitor') || l.includes('lg ') || l.includes('tv')) {
    return 'hdmi';
  }
  if (l.includes('headphone') || l.includes('aux') || l.includes('line out')) {
    return 'aux';
  }
  return 'internal';
}

export const DEMO_SPEAKER_SEEDS: Array<{
  name: string;
  brand: string;
  model: string;
  assetId: SpeakerShapeId;
  connectionType: 'demo';
}> = [
  {
    name: 'JBL Charge 5 (Demo)',
    brand: 'JBL',
    model: 'Charge 5',
    assetId: 'jbl-cylindrical',
    connectionType: 'demo',
  },
  {
    name: 'Marshall Emberton II (Demo)',
    brand: 'Marshall',
    model: 'Emberton II',
    assetId: 'marshall-amp',
    connectionType: 'demo',
  },
  {
    name: 'Sony ULT Field 1 (Demo)',
    brand: 'Sony',
    model: 'ULT Field 1',
    assetId: 'sony-ult',
    connectionType: 'demo',
  },
];
