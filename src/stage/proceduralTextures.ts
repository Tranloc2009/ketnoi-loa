import * as THREE from 'three';

export interface ProceduralTexturePack {
  fabricAlbedo: THREE.CanvasTexture;
  fabricBump: THREE.CanvasTexture;
  leatherBump: THREE.CanvasTexture;
  marshallGrille: THREE.CanvasTexture;
  walnutAlbedo: THREE.CanvasTexture;
  woodSlatAlbedo: THREE.CanvasTexture;
  floorAlbedo: THREE.CanvasTexture;
  floorRoughness: THREE.CanvasTexture;
  floorBump: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureTexture(
  canvas: HTMLCanvasElement,
  anisotropy: number,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.max(1, Math.min(8, anisotropy));
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTexturePack {
  // 1. Acoustic woven fabric (JBL / Sony grilles)
  const [fabC, fabCtx] = makeCanvas(128, 128);
  fabCtx.fillStyle = '#252930';
  fabCtx.fillRect(0, 0, 128, 128);
  const [fabBC, fabBCtx] = makeCanvas(128, 128);
  fabBCtx.fillStyle = '#606060';
  fabBCtx.fillRect(0, 0, 128, 128);

  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const alt = ((x + y) / 8) % 2 === 0;
      fabCtx.fillStyle = alt ? '#30353e' : '#1d2026';
      fabCtx.fillRect(x, y, 6, 3);
      fabCtx.fillStyle = alt ? '#1f2229' : '#353a44';
      fabCtx.fillRect(x + 2, y + 4, 4, 3);

      fabBCtx.fillStyle = alt ? '#d0d0d0' : '#404040';
      fabBCtx.fillRect(x, y, 5, 3);
      fabBCtx.fillStyle = alt ? '#383838' : '#c4c4c4';
      fabBCtx.fillRect(x + 2, y + 4, 5, 3);
    }
  }
  const fabricAlbedo = configureTexture(fabC, maxAnisotropy, true, 3, 2);
  const fabricBump = configureTexture(fabBC, maxAnisotropy, false, 3, 2);

  // 2. Pebbled leatherette bump (Marshall cabinet)
  const [lthC, lthCtx] = makeCanvas(128, 128);
  lthCtx.fillStyle = '#404040';
  lthCtx.fillRect(0, 0, 128, 128);
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 420; i++) {
    const cx = rand() * 128;
    const cy = rand() * 128;
    const r = 1.6 + rand() * 2.4;
    const g = lthCtx.createRadialGradient(cx, cy, 0.2, cx, cy, r);
    g.addColorStop(0, '#cfcfcf');
    g.addColorStop(1, '#363636');
    lthCtx.fillStyle = g;
    lthCtx.beginPath();
    lthCtx.arc(cx, cy, r, 0, Math.PI * 2);
    lthCtx.fill();
  }
  const leatherBump = configureTexture(lthC, maxAnisotropy, false, 2, 2);

  // 3. Marshall salt-and-pepper brass-flecked weave grille
  const [mgC, mgCtx] = makeCanvas(128, 128);
  mgCtx.fillStyle = '#1b1a18';
  mgCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 6) {
    for (let x = 0; x < 128; x += 6) {
      const checker = ((x + y) / 6) % 2 === 0;
      mgCtx.fillStyle = checker ? '#b89f6d' : '#2d2b28';
      mgCtx.fillRect(x, y, 3, 2);
      mgCtx.fillStyle = checker ? '#3c3932' : '#968259';
      mgCtx.fillRect(x + 2, y + 3, 3, 2);
    }
  }
  const marshallGrille = configureTexture(mgC, maxAnisotropy, true, 3, 2);

  // 4. Dark walnut wood grain (Studio Monitor)
  const [wC, wCtx] = makeCanvas(128, 256);
  wCtx.fillStyle = '#4f3524';
  wCtx.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 64; i++) {
    const x = i * 2;
    const tone = 60 + Math.floor(Math.sin(i * 0.42) * 18 + rand() * 14);
    wCtx.fillStyle = `rgb(${tone + 18}, ${Math.floor(tone * 0.72)}, ${Math.floor(tone * 0.46)})`;
    wCtx.fillRect(x, 0, 2, 256);
  }
  const walnutAlbedo = configureTexture(wC, maxAnisotropy, true, 1, 1);

  // 4b. Warm vertical walnut wood slats texture (matching refs/01-stage.png & refs/03-room.png)
  const [slC, slCtx] = makeCanvas(128, 512);
  slCtx.fillStyle = '#5c3b22';
  slCtx.fillRect(0, 0, 128, 512);
  for (let i = 0; i < 64; i++) {
    const x = i * 2;
    const wave = Math.sin(i * 0.35) * 14 + rand() * 16;
    const r = Math.min(255, Math.max(40, Math.round(108 + wave)));
    const g = Math.min(255, Math.max(24, Math.round(68 + wave * 0.68)));
    const b = Math.min(255, Math.max(12, Math.round(38 + wave * 0.42)));
    slCtx.fillStyle = `rgb(${r},${g},${b})`;
    slCtx.fillRect(x, 0, 2, 512);
  }
  const woodSlatAlbedo = configureTexture(slC, maxAnisotropy, true, 1, 2);

  // 5. Architectural studio dark slate/concrete mottled floor (albedo + roughness + bump)
  const [faC, faCtx] = makeCanvas(256, 256);
  faCtx.fillStyle = '#1b1a19';
  faCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 420; i++) {
    const cx = rand() * 256;
    const cy = rand() * 256;
    const rad = 10 + rand() * 34;
    const v = 22 + Math.floor(rand() * 20);
    const g = faCtx.createRadialGradient(cx, cy, 1, cx, cy, rad);
    g.addColorStop(0, `rgba(${v + 4},${v + 2},${v},0.16)`);
    g.addColorStop(1, 'rgba(20,19,18,0)');
    faCtx.fillStyle = g;
    faCtx.beginPath();
    faCtx.arc(cx, cy, rad, 0, Math.PI * 2);
    faCtx.fill();
  }
  const floorAlbedo = configureTexture(faC, maxAnisotropy, true, 6, 6);

  const [frC, frCtx] = makeCanvas(256, 256);
  frCtx.fillStyle = '#686868';
  frCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 380; i++) {
    const cx = rand() * 256;
    const cy = rand() * 256;
    const rad = 8 + rand() * 32;
    const v = 54 + Math.floor(rand() * 78);
    const g = frCtx.createRadialGradient(cx, cy, 1, cx, cy, rad);
    g.addColorStop(0, `rgba(${v},${v},${v},0.35)`);
    g.addColorStop(1, 'rgba(95,95,95,0)');
    frCtx.fillStyle = g;
    frCtx.beginPath();
    frCtx.arc(cx, cy, rad, 0, Math.PI * 2);
    frCtx.fill();
  }

  const [fbC, fbCtx] = makeCanvas(256, 256);
  fbCtx.fillStyle = '#808080';
  fbCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 240; i++) {
    const cx = rand() * 256;
    const cy = rand() * 256;
    const v = 108 + Math.floor(rand() * 38);
    fbCtx.fillStyle = `rgba(${v},${v},${v},0.22)`;
    fbCtx.fillRect(cx, cy, 6 + rand() * 18, 4 + rand() * 12);
  }

  const floorRoughness = configureTexture(frC, maxAnisotropy, false, 6, 6);
  const floorBump = configureTexture(fbC, maxAnisotropy, false, 6, 6);

  // 6. Soft radial contact shadow disc
  const [csC, csCtx] = makeCanvas(128, 128);
  const csGrad = csCtx.createRadialGradient(64, 64, 8, 64, 64, 62);
  csGrad.addColorStop(0, 'rgba(0,0,0,0.68)');
  csGrad.addColorStop(0.55, 'rgba(0,0,0,0.28)');
  csGrad.addColorStop(1, 'rgba(0,0,0,0)');
  csCtx.fillStyle = csGrad;
  csCtx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.CanvasTexture(csC);
  contactShadow.colorSpace = THREE.SRGBColorSpace;
  contactShadow.needsUpdate = true;

  return {
    fabricAlbedo,
    fabricBump,
    leatherBump,
    marshallGrille,
    walnutAlbedo,
    woodSlatAlbedo,
    floorAlbedo,
    floorRoughness,
    floorBump,
    contactShadow,
    dispose: () => {
      fabricAlbedo.dispose();
      fabricBump.dispose();
      leatherBump.dispose();
      marshallGrille.dispose();
      walnutAlbedo.dispose();
      woodSlatAlbedo.dispose();
      floorAlbedo.dispose();
      floorRoughness.dispose();
      floorBump.dispose();
      contactShadow.dispose();
    },
  };
}
