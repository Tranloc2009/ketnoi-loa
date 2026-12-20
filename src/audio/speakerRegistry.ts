import type { SpeakerAssetMeta, SpeakerShapeId } from '../types/syncbeat';

export const SPEAKER_ASSETS: SpeakerAssetMeta[] = [
  {
    assetId: 'sony-tower',
    brand: 'Sony',
    label: 'Sony Tower (SRS-XP500 / XP700 / XV)',
    model: 'SRS-XP500',
    nameAliases: ['xp500', 'xp700', 'xv500', 'xv800', 'xv900', 'ult tower', 'srs-xp', 'srs-xv'],
    dimensions: { width: 0.84, height: 1.56, depth: 0.68 },
    accentColor: '#5CC8E0',
    description: 'Thùng loa đứng hai woofer lớn với dải đèn viền phản ứng theo tín hiệu thật.',
  },
  {
    assetId: 'bose-compact',
    brand: 'Bose',
    label: 'Bose Compact (SoundLink Flex / Mini)',
    model: 'SoundLink Flex SE',
    nameAliases: ['bose', 'soundlink', 'flex se', 'flex', 'revolve', 'soundlink mini'],
    dimensions: { width: 1.06, height: 0.44, depth: 0.34 },
    accentColor: '#9CA3AF',
    description: 'Loa ngang nhỏ gọn mặt lưới kim loại bo viền silicone chống va đập.',
  },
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
    nameAliases: ['soundcore', 'edifier', 'xiaomi', 'creative', 'logitech', 'realtek', 'speaker', 'hdmi', 'usb', 'dac'],
    dimensions: { width: 0.82, height: 1.22, depth: 0.72 },
    accentColor: '#E89A3C',
    description: 'Thùng loa kiểm âm gỗ óc chó & nhôm phay, phù hợp mọi thiết bị.',
  },
];

export function matchSpeakerAsset(deviceLabel: string): SpeakerAssetMeta {
  const normalized = deviceLabel.toLowerCase();
  // Match Sony vertical tower & Bose compact horizontal shapes first for accurate 3D stage representation.
  const sonyTower = SPEAKER_ASSETS.find((a) => a.assetId === 'sony-tower')!;
  if (sonyTower.nameAliases.some((alias) => normalized.includes(alias))) {
    return sonyTower;
  }
  const boseCompact = SPEAKER_ASSETS.find((a) => a.assetId === 'bose-compact')!;
  if (boseCompact.nameAliases.some((alias) => normalized.includes(alias))) {
    return boseCompact;
  }
  // Check PartyBox before generic JBL so PartyBox gets tower geometry
  const partyBox = SPEAKER_ASSETS.find((a) => a.assetId === 'jbl-partybox')!;
  if (partyBox.nameAliases.some((alias) => normalized.includes(alias))) {
    return partyBox;
  }

  for (const asset of SPEAKER_ASSETS) {
    if (
      asset.assetId === 'studio-monitor' ||
      asset.assetId === 'jbl-partybox' ||
      asset.assetId === 'sony-tower' ||
      asset.assetId === 'bose-compact'
    ) continue;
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
    l.includes('srs-') ||
    l.includes('xp500') ||
    l.includes('xp700') ||
    l.includes('bose') ||
    l.includes('soundlink') ||
    l.includes('flex se') ||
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
    name: 'Sony SRS-XP500 (Xem trước 3D)',
    brand: 'Sony',
    model: 'SRS-XP500',
    assetId: 'sony-tower',
    connectionType: 'demo',
  },
  {
    name: 'Bose SoundLink Flex SE (Xem trước 3D)',
    brand: 'Bose',
    model: 'SoundLink Flex SE',
    assetId: 'bose-compact',
    connectionType: 'demo',
  },
];
