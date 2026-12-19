/**
 * Pure binary FLAC metadata parser (STREAMINFO, VORBIS_COMMENT, PICTURE).
 * Zero external dependencies — parses real 16-bit / 24-bit FLAC files up to 192 kHz.
 */

export interface ParsedFlacMetadata {
  valid: boolean;
  sampleRateHz: number | null;
  channels: number | null;
  bitDepth: number | null;
  totalSamples: number | null;
  durationSec: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  coverBytes: Uint8Array | null;
  coverMime: string | null;
}

const FLAC_MAGIC_0 = 0x66; // 'f'
const FLAC_MAGIC_1 = 0x4c; // 'L'
const FLAC_MAGIC_2 = 0x61; // 'a'
const FLAC_MAGIC_3 = 0x43; // 'C'

function readUint24BE(view: DataView, offset: number): number {
  return (
    (view.getUint8(offset) << 16) |
    (view.getUint8(offset + 1) << 8) |
    view.getUint8(offset + 2)
  );
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function isFlacBuffer(buffer: ArrayBuffer | Uint8Array): boolean {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 4) return false;
  return (
    bytes[0] === FLAC_MAGIC_0 &&
    bytes[1] === FLAC_MAGIC_1 &&
    bytes[2] === FLAC_MAGIC_2 &&
    bytes[3] === FLAC_MAGIC_3
  );
}

export function parseFlacMetadata(buffer: ArrayBuffer | Uint8Array): ParsedFlacMetadata {
  const empty: ParsedFlacMetadata = {
    valid: false,
    sampleRateHz: null,
    channels: null,
    bitDepth: null,
    totalSamples: null,
    durationSec: 0,
    title: null,
    artist: null,
    album: null,
    coverBytes: null,
    coverMime: null,
  };

  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (!isFlacBuffer(bytes) || bytes.byteLength < 42) {
    return empty;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 4;
  let isLast = false;

  const result: ParsedFlacMetadata = {
    ...empty,
    valid: true,
  };

  while (!isLast && offset + 4 <= bytes.byteLength) {
    const headerByte = view.getUint8(offset);
    isLast = (headerByte & 0x80) !== 0;
    const blockType = headerByte & 0x7f;
    const blockLength = readUint24BE(view, offset + 1);
    const blockStart = offset + 4;
    const blockEnd = blockStart + blockLength;

    if (blockEnd > bytes.byteLength) {
      break;
    }

    if (blockType === 0 && blockLength >= 34) {
      // STREAMINFO block
      const b10 = view.getUint8(blockStart + 10);
      const b11 = view.getUint8(blockStart + 11);
      const b12 = view.getUint8(blockStart + 12);
      const b13 = view.getUint8(blockStart + 13);
      const b14 = view.getUint8(blockStart + 14);
      const b15 = view.getUint8(blockStart + 15);
      const b16 = view.getUint8(blockStart + 16);
      const b17 = view.getUint8(blockStart + 17);

      const sampleRateHz = (b10 << 12) | (b11 << 4) | (b12 >> 4);
      const channels = ((b12 >> 1) & 0x07) + 1;
      const bitDepth = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;

      const totalHigh = b13 & 0x0f;
      const totalLow =
        ((b14 << 24) >>> 0) + (b15 << 16) + (b16 << 8) + b17;
      const totalSamples = totalHigh * 4294967296 + totalLow;

      result.sampleRateHz = sampleRateHz || null;
      result.channels = channels || null;
      result.bitDepth = bitDepth || null;
      result.totalSamples = totalSamples > 0 ? totalSamples : null;
      if (sampleRateHz > 0 && totalSamples > 0) {
        result.durationSec = totalSamples / sampleRateHz;
      }
    } else if (blockType === 4 && blockLength >= 8) {
      // VORBIS_COMMENT block (little-endian lengths!)
      let p = blockStart;
      const vendorLength = readUint32LE(view, p);
      p += 4 + vendorLength;
      if (p + 4 <= blockEnd) {
        const commentCount = readUint32LE(view, p);
        p += 4;
        for (let i = 0; i < commentCount && p + 4 <= blockEnd; i++) {
          const len = readUint32LE(view, p);
          p += 4;
          if (p + len > blockEnd) break;
          const entry = decodeUtf8(bytes.subarray(p, p + len));
          p += len;
          const eqIdx = entry.indexOf('=');
          if (eqIdx === -1) continue;
          const key = entry.slice(0, eqIdx).toUpperCase();
          const val = entry.slice(eqIdx + 1).trim();
          if (!val) continue;
          if (key === 'TITLE' && !result.title) result.title = val;
          else if ((key === 'ARTIST' || key === 'ALBUMARTIST') && !result.artist)
            result.artist = val;
          else if (key === 'ALBUM' && !result.album) result.album = val;
        }
      }
    } else if (blockType === 6 && blockLength >= 32) {
      // PICTURE block (big-endian lengths)
      let p = blockStart;
      const pictureType = view.getUint32(p, false);
      p += 4;
      const mimeLen = view.getUint32(p, false);
      p += 4;
      if (p + mimeLen + 4 <= blockEnd) {
        const mime = decodeUtf8(bytes.subarray(p, p + mimeLen)) || 'image/jpeg';
        p += mimeLen;
        const descLen = view.getUint32(p, false);
        p += 4 + descLen;
        // Skip width, height, depth, indexed colors (16 bytes)
        p += 16;
        if (p + 4 <= blockEnd) {
          const dataLen = view.getUint32(p, false);
          p += 4;
          if (
            dataLen > 0 &&
            p + dataLen <= blockEnd &&
            (!result.coverBytes || pictureType === 3)
          ) {
            result.coverBytes = bytes.slice(p, p + dataLen);
            result.coverMime = mime;
          }
        }
      }
    }

    offset = blockEnd;
  }

  return result;
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  // Safe base64 conversion in chunks to avoid call stack limits
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return `data:${mime};base64,${base64}`;
}

export function formatQualityBadge(
  codec: string,
  bitDepth: number | null,
  sampleRateHz: number | null,
): string {
  const parts: string[] = [codec];
  if (bitDepth) {
    parts.push(`${bitDepth}-bit`);
  }
  if (sampleRateHz) {
    const khz = sampleRateHz / 1000;
    const formatted = Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`;
    parts.push(formatted);
  }
  return parts.join(' / ');
}

export function parseWavHeader(buffer: ArrayBuffer | Uint8Array): {
  sampleRateHz: number | null;
  channels: number | null;
  bitDepth: number | null;
} {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 44) {
    return { sampleRateHz: null, channels: null, bitDepth: null };
  }
  const riff = decodeUtf8(bytes.subarray(0, 4));
  const wave = decodeUtf8(bytes.subarray(8, 12));
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    return { sampleRateHz: null, channels: null, bitDepth: null };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = decodeUtf8(bytes.subarray(offset, offset + 4));
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'fmt ' && offset + 24 <= bytes.byteLength) {
      const channels = view.getUint16(offset + 10, true);
      const sampleRateHz = view.getUint32(offset + 12, true);
      const bitDepth = view.getUint16(offset + 22, true);
      return {
        channels: channels || null,
        sampleRateHz: sampleRateHz || null,
        bitDepth: bitDepth || null,
      };
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return { sampleRateHz: null, channels: null, bitDepth: null };
}

export function stripFileExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
}
