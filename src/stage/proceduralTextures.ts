import * as THREE from 'three';

export interface ProceduralTexturePack {
  fabricAlbedo: THREE.CanvasTexture;
  fabricBump: THREE.CanvasTexture;
  leatherBump: THREE.CanvasTexture;
  marshallGrille: THREE.CanvasTexture;
  walnutAlbedo: THREE.CanvasTexture;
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

  // 5. Architectural studio floor roughness & subtle slab seam bump
  const [frC, frCtx] = makeCanvas(256, 256);
  frCtx.fillStyle = '#525252';
  frCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 320; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    const w = 12 + rand() * 48;
    const v = 58 + Math.floor(rand() * 46);
    frCtx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    frCtx.fillRect(x, y, w, 2 + rand() * 6);
  }
  frCtx.strokeStyle = '#909090';
  frCtx.lineWidth = 2;
  frCtx.strokeRect(1, 1, 254, 254);

  const [fbC, fbCtx] = makeCanvas(256, 256);
  fbCtx.fillStyle = '#808080';
  fbCtx.fillRect(0, 0, 256, 256);
  fbCtx.strokeStyle = '#383838';
  fbCtx.lineWidth = 3;
  fbCtx.strokeRect(1.5, 1.5, 253, 253);

  const floorRoughness = configureTexture(frC, maxAnisotropy, false, 10, 10);
  const floorBump = configureTexture(fbC, maxAnisotropy, false, 10, 10);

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
    floorRoughness,
    floorBump,
    contactShadow,
    dispose: () => {
      fabricAlbedo.dispose();
      fabricBump.dispose();
      leatherBump.dispose();
      marshallGrille.dispose();
      walnutAlbedo.dispose();
      floorRoughness.dispose();
      floorBump.dispose();
      contactShadow.dispose();
    },
  };
}
