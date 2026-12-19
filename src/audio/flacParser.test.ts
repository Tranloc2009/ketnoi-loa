import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatQualityBadge,
  isFlacBuffer,
  parseFlacMetadata,
  parseWavHeader,
  stripFileExtension,
} from './flacParser';

function buildSyntheticFlacBuffer(opts: {
  sampleRateHz: number;
  channels: number;
  bitDepth: number;
  totalSamples: number;
  title?: string;
  artist?: string;
  album?: string;
  withPicture?: boolean;
}): Uint8Array {
  const chunks: Uint8Array[] = [];
  chunks.push(new Uint8Array([0x66, 0x4c, 0x61, 0x43])); // fLaC

  // STREAMINFO (34 bytes)
  const streamInfo = new Uint8Array(34);
  const sr = opts.sampleRateHz;
  const ch = opts.channels - 1;
  const bps = opts.bitDepth - 1;
  streamInfo[10] = (sr >> 12) & 0xff;
  streamInfo[11] = (sr >> 4) & 0xff;
  streamInfo[12] = ((sr & 0x0f) << 4) | ((ch & 0x07) << 1) | ((bps >> 4) & 0x01);
  streamInfo[13] = ((bps & 0x0f) << 4) | Math.floor(opts.totalSamples / 4294967296);
  const low = opts.totalSamples >>> 0;
  streamInfo[14] = (low >>> 24) & 0xff;
  streamInfo[15] = (low >>> 16) & 0xff;
  streamInfo[16] = (low >>> 8) & 0xff;
  streamInfo[17] = low & 0xff;

  const hasVorbis = Boolean(opts.title || opts.artist || opts.album);
  const hasPic = Boolean(opts.withPicture);

  const siHeader = new Uint8Array(4);
  siHeader[0] = !hasVorbis && !hasPic ? 0x80 : 0x00;
  siHeader[3] = 34;
  chunks.push(siHeader, streamInfo);

  if (hasVorbis) {
    const enc = new TextEncoder();
    const vendor = enc.encode('libFLAC 1.4.3');
    const entries: string[] = [];
    if (opts.title) entries.push(`TITLE=${opts.title}`);
    if (opts.artist) entries.push(`ARTIST=${opts.artist}`);
    if (opts.album) entries.push(`ALBUM=${opts.album}`);

    const encodedEntries = entries.map((e) => enc.encode(e));
    const totalLen =
      4 + vendor.length + 4 + encodedEntries.reduce((s, e) => s + 4 + e.length, 0);
    const vc = new Uint8Array(totalLen);
    const dv = new DataView(vc.buffer);
    let p = 0;
    dv.setUint32(p, vendor.length, true);
    p += 4;
    vc.set(vendor, p);
    p += vendor.length;
    dv.setUint32(p, encodedEntries.length, true);
    p += 4;
    for (const e of encodedEntries) {
      dv.setUint32(p, e.length, true);
      p += 4;
      vc.set(e, p);
      p += e.length;
    }

    const vcHeader = new Uint8Array(4);
    vcHeader[0] = (hasPic ? 0x00 : 0x80) | 4;
    vcHeader[1] = (totalLen >> 16) & 0xff;
    vcHeader[2] = (totalLen >> 8) & 0xff;
    vcHeader[3] = totalLen & 0xff;
    chunks.push(vcHeader, vc);
  }

  if (hasPic) {
    const enc = new TextEncoder();
    const mime = enc.encode('image/png');
    const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
    const totalLen = 4 + 4 + mime.length + 4 + 16 + 4 + imgBytes.length;
    const pic = new Uint8Array(totalLen);
    const dv = new DataView(pic.buffer);
    let p = 0;
    dv.setUint32(p, 3, false); // front cover
    p += 4;
    dv.setUint32(p, mime.length, false);
    p += 4;
    pic.set(mime, p);
    p += mime.length;
    dv.setUint32(p, 0, false); // desc len
    p += 4 + 16; // skip dimensions
    dv.setUint32(p, imgBytes.length, false);
    p += 4;
    pic.set(imgBytes, p);

    const picHeader = new Uint8Array(4);
    picHeader[0] = 0x80 | 6;
    picHeader[1] = (totalLen >> 16) & 0xff;
    picHeader[2] = (totalLen >> 8) & 0xff;
    picHeader[3] = totalLen & 0xff;
    chunks.push(picHeader, pic);
  }

  const size = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

test('parses 24-bit 96kHz FLAC metadata, Vorbis comments, and embedded cover picture', () => {
  const buf = buildSyntheticFlacBuffer({
    sampleRateHz: 96000,
    channels: 2,
    bitDepth: 24,
    totalSamples: 96000 * 185,
    title: 'Đêm Hà Nội',
    artist: 'SYNCBEAT Session',
    album: 'Studio Master',
    withPicture: true,
  });

  assert.equal(isFlacBuffer(buf), true);
  const meta = parseFlacMetadata(buf);
  assert.equal(meta.valid, true);
  assert.equal(meta.sampleRateHz, 96000);
  assert.equal(meta.bitDepth, 24);
  assert.equal(meta.channels, 2);
  assert.equal(Math.round(meta.durationSec), 185);
  assert.equal(meta.title, 'Đêm Hà Nội');
  assert.equal(meta.artist, 'SYNCBEAT Session');
  assert.equal(meta.album, 'Studio Master');
  assert.equal(meta.coverMime, 'image/png');
  assert.equal(meta.coverBytes?.length, 6);
  assert.equal(formatQualityBadge('FLAC', meta.bitDepth, meta.sampleRateHz), 'FLAC / 24-bit / 96 kHz');
});

test('parses 16-bit 44.1kHz FLAC and rejects invalid non-FLAC data', () => {
  const buf16 = buildSyntheticFlacBuffer({
    sampleRateHz: 44100,
    channels: 2,
    bitDepth: 16,
    totalSamples: 44100 * 60,
  });
  const meta = parseFlacMetadata(buf16);
  assert.equal(meta.valid, true);
  assert.equal(meta.sampleRateHz, 44100);
  assert.equal(meta.bitDepth, 16);
  assert.equal(formatQualityBadge('FLAC', meta.bitDepth, meta.sampleRateHz), 'FLAC / 16-bit / 44.1 kHz');

  const invalid = new Uint8Array([0, 1, 2, 3, 4, 5]);
  assert.equal(isFlacBuffer(invalid), false);
  assert.equal(parseFlacMetadata(invalid).valid, false);
});

test('parses WAV header and cleans file extension', () => {
  const wav = new Uint8Array(44);
  const dv = new DataView(wav.buffer);
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt 
  dv.setUint32(16, 16, true);
  dv.setUint16(22, 2, true); // stereo
  dv.setUint32(24, 48000, true);
  dv.setUint16(34, 24, true);

  const info = parseWavHeader(wav);
  assert.equal(info.channels, 2);
  assert.equal(info.sampleRateHz, 48000);
  assert.equal(info.bitDepth, 24);
  assert.equal(stripFileExtension('01_Acoustic_Master.flac'), '01 Acoustic Master');
});
