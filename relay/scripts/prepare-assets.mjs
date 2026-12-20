// Stages ONLY the exact static files required by the iPhone Safari calibration page
// into relay/public-phone so 3D GLB models, desktop assets, and internal docs are NEVER
// uploaded to Cloudflare Workers.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const relayDir = path.resolve(__dirname, '..');
const sourcePublicDir = path.resolve(relayDir, '../public');
const targetDir = path.resolve(relayDir, 'public-phone');

const REQUIRED_PHONE_FILES = [
  'phone.html',
  'phone-signal.js',
  'phone-page.js',
  'phone-worker.js',
  'phone-live-worklet.js',
  'assets/iphone-pair.png',
  'assets/iphone-sony.png',
  'assets/iphone-bose.png',
];

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });

let totalBytes = 0;
for (const rel of REQUIRED_PHONE_FILES) {
  const src = path.join(sourcePublicDir, rel);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required phone asset: ${src}`);
  }
  const dst = path.join(targetDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  const sz = fs.statSync(dst).size;
  totalBytes += sz;
  console.log(`  staged ${rel} (${(sz / 1024).toFixed(1)} KB)`);
}

if (totalBytes > 5 * 1024 * 1024) {
  throw new Error(`Staged phone assets unexpectedly large (${totalBytes} bytes).`);
}

console.log(`Prepared ${REQUIRED_PHONE_FILES.length} phone-only assets (${(totalBytes / 1024).toFixed(1)} KB total) in relay/public-phone.`);
