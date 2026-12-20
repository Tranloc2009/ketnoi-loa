import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Box, LayoutGrid } from 'lucide-react';
import type { RoomLayoutInput, TopDownPoint } from '../audio/placementAdvisor';
import {
  BLENDER_ASSET_VERSION,
  loadClonedSceneGlb,
  loadClonedSpeakerGlb,
} from './glbLoader';
import { createProceduralTextures } from './proceduralTextures';

export type RoomFurniturePreset = 'living' | 'bedroom' | 'studio';

interface RoomDesigner3DProps {
  layout: RoomLayoutInput;
  onLayoutChange: (next: RoomLayoutInput) => void;
  ghostArrow: { from: TopDownPoint; to: TopDownPoint; speaker: 'sony' | 'bose'; distanceLabel?: string } | null;
  nameA: string;
  nameB: string;
  viewMode: '3d' | 'top';
  onViewModeChange: (mode: '3d' | 'top') => void;
  roomPreset?: RoomFurniturePreset;
}

interface FloatingTag {
  key: 'sony' | 'bose';
  label: string;
  x: number;
  y: number;
}

function makeHardwoodTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#5c3c24';
  ctx.fillRect(0, 0, 512, 512);
  let seed = 77;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const planks = 8;
  const ph = 512 / planks;
  for (let p = 0; p < planks; p++) {
    const y0 = p * ph;
    const base = 78 + Math.floor(rnd() * 26);
    ctx.fillStyle = `rgb(${base + 24}, ${Math.floor(base * 0.72)}, ${Math.floor(base * 0.44)})`;
    ctx.fillRect(0, y0, 512, ph - 2);
    for (let g = 0; g < 18; g++) {
      ctx.fillStyle = `rgba(38,20,10,${(0.05 + rnd() * 0.1).toFixed(3)})`;
      ctx.fillRect(0, y0 + rnd() * ph, 512, 1 + rnd() * 2);
    }
    ctx.fillStyle = 'rgba(20,12,6,0.45)';
    ctx.fillRect(0, y0 + ph - 2, 512, 2);
    const seamX = Math.floor(((p * 173 + 90) % 420) + 40);
    ctx.fillRect(seamX, y0, 2, ph);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = Math.min(8, aniso);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeRugTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#b9a68c';
  ctx.fillRect(0, 0, 256, 256);
  let seed = 91;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 1600; i++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    const v = 165 + Math.floor(rnd() * 38);
    ctx.fillStyle = `rgba(${v},${v - 14},${v - 30},0.45)`;
    ctx.fillRect(x, y, 2 + rnd() * 3, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 3);
  tex.anisotropy = Math.min(8, aniso);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSunsetArtTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 288;
  const ctx = c.getContext('2d')!;
  const sky = ctx.createLinearGradient(0, 0, 0, 288);
  sky.addColorStop(0, '#1f293c');
  sky.addColorStop(0.45, '#8c5a38');
  sky.addColorStop(0.62, '#f5a94c');
  sky.addColorStop(1, '#1c1816');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 512, 288);
  // Subtle warm sun glow
  const sun = ctx.createRadialGradient(290, 150, 8, 290, 150, 110);
  sun.addColorStop(0, 'rgba(255,244,210,0.92)');
  sun.addColorStop(0.4, 'rgba(255,176,84,0.45)');
  sun.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, 512, 288);
  // Layered mountain silhouettes
  for (const [yOff, col, amp] of [
    [175, '#3b2b26', 24],
    [205, '#251d1a', 18],
    [235, '#151210', 12],
  ] as const) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, 288);
    for (let x = 0; x <= 512; x += 16) {
      const y = yOff + Math.sin(x * 0.016 + yOff) * amp + Math.cos(x * 0.032) * (amp * 0.45);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(512, 288);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function RoomDesigner3D({
  layout,
  onLayoutChange,
  ghostArrow,
  nameA,
  nameB,
  viewMode,
  onViewModeChange,
  roomPreset = 'living',
}: RoomDesigner3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [tags, setTags] = useState<FloatingTag[]>([]);
  const [draggingId, setDraggingId] = useState<'sony' | 'bose' | 'seat' | null>(null);

  const propsRef = useRef({ layout, onLayoutChange, ghostArrow, nameA, nameB, viewMode, roomPreset });
  propsRef.current = { layout, onLayoutChange, ghostArrow, nameA, nameB, viewMode, roomPreset };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const roomW = Math.max(2.6, Math.min(8.0, layout.hasDimensions && layout.widthM ? layout.widthM : 4.2));
    const roomD = Math.max(2.6, Math.min(8.0, layout.hasDimensions && layout.lengthM ? layout.lengthM : 3.8));
    const roomH = 2.45;
    const wallT = 0.14;

    const toWorldX = (nx: number) => (nx - 0.5) * (roomW - 0.36);
    const toWorldZ = (ny: number) => (ny - 0.5) * (roomD - 0.36);
    const toNormX = (wx: number) => Math.max(0.06, Math.min(0.94, wx / (roomW - 0.36) + 0.5));
    const toNormY = (wz: number) => Math.max(0.06, Math.min(0.94, wz / (roomD - 0.36) + 0.5));

    const isSoftwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: !isSoftwareGl, powerPreference: 'high-performance' });
    } catch {
      return;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));

    let w = container.clientWidth || 760;
    let h = container.clientHeight || 480;
    renderer.setSize(w, h);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x131417);

    let envTarget: THREE.WebGLRenderTarget | null = null;
    if (!isSoftwareGl) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 0.58;
      pmrem.dispose();
    }

    const camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 40);
    camera.position.set(0.0, 3.35, 5.15);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.52, -0.18);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 2.6;
    controls.maxDistance = 9.5;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.update();

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const procTex = createProceduralTextures(maxAniso);
    const hardwoodTex = makeHardwoodTexture(maxAniso);
    const rugTex = makeRugTexture(maxAniso);
    const tvTex = makeSunsetArtTexture();

    // Lighting: warm golden window sunlight from left + warm cove wash on back wall + floor lamp glow!
    const hemi = new THREE.HemisphereLight(0xd8ccb8, 0x2c221b, 0.65);
    scene.add(hemi);

    const sunLight = new THREE.DirectionalLight(0xffd7a4, 2.55);
    sunLight.position.set(-4.6, 3.8, 1.4);
    sunLight.castShadow = !isSoftwareGl;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.left = -3.8;
    sunLight.shadow.camera.right = 3.8;
    sunLight.shadow.camera.top = 3.8;
    sunLight.shadow.camera.bottom = -3.8;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);

    const coveWash = new THREE.PointLight(0xffa74c, 3.4, 5.5, 1.6);
    coveWash.position.set(0, 2.2, -roomD * 0.5 + 0.45);
    scene.add(coveWash);

    const lampGlow = new THREE.PointLight(0xffb45c, 2.2, 3.2, 1.8);
    lampGlow.position.set(-roomW * 0.5 + 0.55, 1.18, 0.58);
    scene.add(lampGlow);

    // Cutaway Floor Slab (hardwood top + matte dark architectural cutaway edge)
    const floorMat = new THREE.MeshStandardMaterial({
      map: hardwoodTex,
      roughness: 0.46,
      metalness: 0.08,
    });
    const cutMat = new THREE.MeshStandardMaterial({ color: 0x3b3835, roughness: 0.82, metalness: 0.05 });
    const plasterMat = new THREE.MeshStandardMaterial({ color: 0x45403b, roughness: 0.88, metalness: 0.03 });
    const walnutMat = new THREE.MeshStandardMaterial({
      map: procTex.woodSlatAlbedo,
      color: 0xb6865e,
      roughness: 0.52,
      metalness: 0.06,
    });

    const floorMesh = new THREE.Mesh(new THREE.BoxGeometry(roomW + wallT * 2, 0.12, roomD + wallT), [
      cutMat, cutMat, floorMat, cutMat, cutMat, cutMat,
    ]);
    floorMesh.position.set(0, -0.06, -wallT * 0.5);
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);

    // Back Wall + Left Window Wall + Right Art Wall (architectural cutaway matching refs/03-room.png!)
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(roomW + wallT * 2, roomH, wallT), plasterMat);
    backWall.position.set(0, roomH * 0.5, -roomD * 0.5 - wallT * 0.5);
    backWall.receiveShadow = true;
    scene.add(backWall);

    // Warm vertical walnut acoustic wood slats spanning back wall + warm top cove LED bar
    const slatCount = 34;
    const slatGeo = new THREE.BoxGeometry(0.052, roomH - 0.12, 0.035);
    const backSlats = new THREE.InstancedMesh(slatGeo, walnutMat, slatCount);
    const _d = new THREE.Object3D();
    for (let i = 0; i < slatCount; i++) {
      const u = (i / (slatCount - 1)) - 0.5;
      _d.position.set(u * (roomW - 0.25), roomH * 0.5, -roomD * 0.5 + 0.02);
      _d.updateMatrix();
      backSlats.setMatrixAt(i, _d.matrix);
    }
    backSlats.instanceMatrix.needsUpdate = true;
    scene.add(backSlats);

    const coveStrip = new THREE.Mesh(
      new THREE.BoxGeometry(roomW - 0.25, 0.03, 0.03),
      new THREE.MeshBasicMaterial({ color: 0xffc67c }),
    );
    coveStrip.position.set(0, roomH - 0.06, -roomD * 0.5 + 0.04);
    scene.add(coveStrip);

    // Left cutaway wall with architectural window & dark wood mullions (matching refs/03-room.png!)
    const leftWallBottom = new THREE.Mesh(new THREE.BoxGeometry(wallT, 0.55, roomD), plasterMat);
    leftWallBottom.position.set(-roomW * 0.5 - wallT * 0.5, 0.275, 0);
    scene.add(leftWallBottom);
    const leftWallTop = new THREE.Mesh(new THREE.BoxGeometry(wallT, 0.35, roomD), plasterMat);
    leftWallTop.position.set(-roomW * 0.5 - wallT * 0.5, roomH - 0.175, 0);
    scene.add(leftWallTop);
    const windowGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(roomD - 0.65, roomH - 0.9),
      new THREE.MeshBasicMaterial({ color: 0xffe4b8, side: THREE.DoubleSide }),
    );
    windowGlow.rotation.y = Math.PI / 2;
    windowGlow.position.set(-roomW * 0.5 - 0.05, 1.32, -0.05);
    scene.add(windowGlow);
    const mullionMat = new THREE.MeshStandardMaterial({ color: 0x22201e, roughness: 0.55, metalness: 0.35 });
    for (const mz of [-roomD * 0.32, -0.05, roomD * 0.24]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.05, roomH - 0.88, 0.045), mullionMat);
      bar.position.set(-roomW * 0.5 - 0.02, 1.32, mz);
      scene.add(bar);
    }
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.045, roomD - 0.62), mullionMat);
    hBar.position.set(-roomW * 0.5 - 0.02, 1.32, -0.05);
    scene.add(hBar);

    // Right cutaway wall + framed art
    const rightWall = new THREE.Mesh(new THREE.BoxGeometry(wallT, roomH, roomD), plasterMat);
    rightWall.position.set(roomW * 0.5 + wallT * 0.5, roomH * 0.5, 0);
    rightWall.receiveShadow = true;
    scene.add(rightWall);

    // Low Walnut TV Credenza (matches refs/03-room.png!)
    const credenzaW = Math.min(2.35, roomW * 0.58);
    const credenzaH = 0.44;
    const credenzaD = 0.44;
    const credenza = new THREE.Mesh(new THREE.BoxGeometry(credenzaW, credenzaH, credenzaD), walnutMat);
    credenza.position.set(0.18, credenzaH * 0.5 + 0.06, -roomD * 0.5 + credenzaD * 0.5 + 0.06);
    credenza.castShadow = true;
    credenza.receiveShadow = true;
    scene.add(credenza);

    // Subtle potted green plant on left end of credenza & round walnut side table next to sofa!
    const pot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.085, 0.16, 18),
      new THREE.MeshStandardMaterial({ color: 0xd8cfc2, roughness: 0.78 }),
    );
    pot.position.set(0.18 - credenzaW * 0.42, credenzaH + 0.14, -roomD * 0.5 + 0.28);
    scene.add(pot);
    const foliageMat = new THREE.MeshStandardMaterial({ color: 0x3b6b3a, roughness: 0.82 });
    for (const [ox, oy, oz, r] of [
      [0, 0.12, 0, 0.12],
      [-0.07, 0.08, 0.04, 0.085],
      [0.07, 0.09, -0.03, 0.09],
    ]) {
      const leaf = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 1), foliageMat);
      leaf.position.set(pot.position.x + ox, pot.position.y + oy, pot.position.z + oz);
      scene.add(leaf);
    }
    const sideTableTop = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.03, 28), walnutMat);
    sideTableTop.position.set(1.22, 0.48, 0.72);
    sideTableTop.castShadow = true;
    scene.add(sideTableTop);
    const sideTableLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.035, 0.46, 12), walnutMat);
    sideTableLeg.position.set(1.22, 0.24, 0.72);
    scene.add(sideTableLeg);

    // Wall-mounted TV over credenza
    const tvFrame = new THREE.Mesh(
      new THREE.BoxGeometry(1.52, 0.86, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x121417, roughness: 0.35, metalness: 0.6 }),
    );
    tvFrame.position.set(0.02, 1.35, -roomD * 0.5 + 0.07);
    scene.add(tvFrame);
    const tvScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(1.46, 0.80),
      new THREE.MeshBasicMaterial({ map: tvTex }),
    );
    tvScreen.position.set(0.02, 1.35, -roomD * 0.5 + 0.095);
    scene.add(tvScreen);

    // Plush Cream Woven Area Rug
    const rug = new THREE.Mesh(
      new THREE.BoxGeometry(Math.min(2.7, roomW * 0.66), 0.014, Math.min(1.85, roomD * 0.50)),
      new THREE.MeshStandardMaterial({ map: rugTex, roughness: 0.94, metalness: 0.0 }),
    );
    rug.position.set(0, 0.007, 0.25);
    rug.receiveShadow = true;
    scene.add(rug);

    // Standing Minimalist Floor Lamp on left foreground
    const lampBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.17, 0.02, 24),
      new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.4, metalness: 0.7 }),
    );
    lampBase.position.set(-roomW * 0.5 + 0.52, 0.01, 0.62);
    scene.add(lampBase);
    const lampStem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.014, 1.12, 12),
      new THREE.MeshStandardMaterial({ color: 0x26282e, roughness: 0.35, metalness: 0.8 }),
    );
    lampStem.position.set(-roomW * 0.5 + 0.52, 0.57, 0.62);
    scene.add(lampStem);
    const lampShade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.17, 0.19, 0.28, 24, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0xfff0d4,
        emissive: new THREE.Color(0xffb85c),
        emissiveIntensity: 0.85,
        roughness: 0.85,
        side: THREE.DoubleSide,
      }),
    );
    lampShade.position.set(-roomW * 0.5 + 0.52, 1.18, 0.62);
    scene.add(lampShade);

    // Modern 3-Seat Linen Sofa (centered on Seat Z coordinate!)
    const sofaGroup = new THREE.Group();
    const sofaMat = new THREE.MeshStandardMaterial({ color: 0xcabaa5, roughness: 0.92, metalness: 0.0 });
    const sofaBase = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.34, 0.82), sofaMat);
    sofaBase.position.set(0, 0.20, 0);
    sofaBase.castShadow = true;
    sofaBase.receiveShadow = true;
    sofaGroup.add(sofaBase);
    const sofaBack = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.56, 0.18), sofaMat);
    sofaBack.position.set(0, 0.48, 0.32);
    sofaBack.castShadow = true;
    sofaGroup.add(sofaBack);
    for (const sx of [-0.91, 0.91]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.48, 0.82), sofaMat);
      arm.position.set(sx, 0.34, 0);
      arm.castShadow = true;
      sofaGroup.add(arm);
    }
    scene.add(sofaGroup);

    // Glowing White Listening Seat Reticle (matches refs/03-room.png!)
    const seatGroup = new THREE.Group();
    const seatRing = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.13, 32),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
    );
    seatRing.rotation.x = -Math.PI / 2;
    seatRing.position.y = 0.66;
    const seatDot = new THREE.Mesh(
      new THREE.CircleGeometry(0.048, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
    );
    seatDot.rotation.x = -Math.PI / 2;
    seatDot.position.y = 0.665;
    seatGroup.add(seatRing, seatDot);
    scene.add(seatGroup);

    // Speaker containers (reusing REAL Blender 5.3 GLB models at 1:1 true meters!)
    const sonyGroup = new THREE.Group();
    const boseGroup = new THREE.Group();
    // Instant lightweight placeholders swapped immediately when GLBs resolve
    const sonyPh = new THREE.Mesh(
      new THREE.BoxGeometry(0.275, 0.572, 0.295),
      new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.55 }),
    );
    sonyPh.position.y = 0.286;
    sonyGroup.add(sonyPh);

    const bosePh = new THREE.Mesh(
      new THREE.BoxGeometry(0.2014, 0.0904, 0.0523),
      new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.72 }),
    );
    bosePh.position.y = 0.0452;
    boseGroup.add(bosePh);

    scene.add(sonyGroup, boseGroup);

    // Upgrade modular furniture asynchronously to real Blender GLB assets (/models/furniture/*.glb)!
    let disposed = false;
    const glbDisposers: Array<() => void> = [];
    const furnGlbRoot = new THREE.Group();
    scene.add(furnGlbRoot);

    const mountFurnGlb = (
      file: string,
      target: THREE.Group | THREE.Scene,
      pos: [number, number, number],
      rotY = 0,
      scale: [number, number, number] = [1, 1, 1],
      onMounted?: () => void,
    ) => {
      const url = `/models/furniture/${file}?v=${BLENDER_ASSET_VERSION}`;
      void loadClonedSceneGlb(url, {
        normalizeBottomCenter: true,
        maxAnisotropy: maxAniso,
        receiveShadow: true,
        castShadow: !isSoftwareGl,
      }).then((loaded) => {
        if (!loaded || disposed) {
          loaded?.dispose();
          return;
        }
        glbDisposers.push(loaded.dispose);
        loaded.group.position.set(pos[0], pos[1], pos[2]);
        loaded.group.rotation.y = rotY;
        loaded.group.scale.set(scale[0], scale[1], scale[2]);
        target.add(loaded.group);
        onMounted?.();
      });
    };

    // Load Blender modular furniture matching selected roomPreset ('living' | 'bedroom' | 'studio') on real GPUs
    // (on CPU SwiftShader, keep instant procedural furniture & speakers so modal interactions stay 100% responsive!)
    if (!isSoftwareGl && roomPreset === 'living') {
      // Replace procedural sofa, credenza, lamp, side table, plant & add pleated curtains!
      mountFurnGlb('sofa.glb', sofaGroup, [0, 0, 0], Math.PI, [1, 1, 1], () => {
        sofaBase.visible = false;
        sofaBack.visible = false;
        sofaGroup.children.forEach((c) => {
          if (c instanceof THREE.Mesh) c.visible = false;
        });
      });
      mountFurnGlb(
        'tv-credenza.glb',
        furnGlbRoot,
        [0.18, 0, -roomD * 0.5 + credenzaD * 0.5 + 0.06],
        0,
        [credenzaW / 2.28, 1, 1],
        () => {
          credenza.visible = false;
        },
      );
      mountFurnGlb('floor-lamp.glb', furnGlbRoot, [-roomW * 0.5 + 0.52, 0, 0.62], 0, [1, 1, 1], () => {
        lampBase.visible = false;
        lampStem.visible = false;
        lampShade.visible = false;
      });
      mountFurnGlb('side-table.glb', furnGlbRoot, [1.22, 0, 0.72], 0, [1, 1, 1], () => {
        sideTableTop.visible = false;
        sideTableLeg.visible = false;
      });
      mountFurnGlb(
        'plant.glb',
        furnGlbRoot,
        [0.18 - credenzaW * 0.42, credenzaH + 0.04, -roomD * 0.5 + 0.28],
        0,
        [1, 1, 1],
        () => {
          pot.visible = false;
        },
      );
      mountFurnGlb('curtains.glb', furnGlbRoot, [-roomW * 0.5 + 0.08, 0, 0], 0, [1, 1, roomD / 3.8]);
    } else if (!isSoftwareGl && roomPreset === 'bedroom') {
      credenza.visible = false;
      tvFrame.visible = false;
      tvScreen.visible = false;
      pot.visible = false;
      sideTableTop.visible = false;
      sideTableLeg.visible = false;
      sofaBase.visible = false;
      sofaBack.visible = false;
      sofaGroup.children.forEach((c) => { if (c instanceof THREE.Mesh) c.visible = false; });
      mountFurnGlb('bed.glb', sofaGroup, [0, 0, 0], 0);
      mountFurnGlb('cabinet.glb', furnGlbRoot, [roomW * 0.5 - 0.56, 0, -roomD * 0.5 + 0.26], 0);
      mountFurnGlb('side-table.glb', furnGlbRoot, [-1.15, 0, 0.55], 0);
      mountFurnGlb('floor-lamp.glb', furnGlbRoot, [-roomW * 0.5 + 0.52, 0, 0.62], 0, [1, 1, 1], () => {
        lampBase.visible = false;
        lampStem.visible = false;
        lampShade.visible = false;
      });
      mountFurnGlb('curtains.glb', furnGlbRoot, [-roomW * 0.5 + 0.08, 0, 0], 0, [1, 1, roomD / 3.8]);
    } else if (!isSoftwareGl) {
      // Studio / Desk listening room preset
      credenza.visible = false;
      tvFrame.visible = false;
      tvScreen.visible = false;
      pot.visible = false;
      sideTableTop.visible = false;
      sideTableLeg.visible = false;
      sofaBase.visible = false;
      sofaBack.visible = false;
      sofaGroup.children.forEach((c) => { if (c instanceof THREE.Mesh) c.visible = false; });
      mountFurnGlb('desk.glb', furnGlbRoot, [0, 0, -roomD * 0.5 + 0.44], 0);
      mountFurnGlb('chair.glb', sofaGroup, [0, 0, 0], Math.PI);
      mountFurnGlb('acoustic-panel.glb', furnGlbRoot, [-0.85, 0.85, -roomD * 0.5 + 0.05], 0);
      mountFurnGlb('acoustic-panel.glb', furnGlbRoot, [0.85, 0.85, -roomD * 0.5 + 0.05], 0);
      mountFurnGlb('plant.glb', furnGlbRoot, [roomW * 0.5 - 0.42, 0, -roomD * 0.5 + 0.42], 0, [1.4, 1.4, 1.4]);
    }

    // Load real Blender 5.3 Sony XP500 & Bose Flex SE GLBs (LOD1 for crisp 60fps room view!)
    // + Translucent 3D Ghost Speaker Models for AI Placement target preview (Section 15)!
    const ghostSonyModel = new THREE.Group();
    const ghostBoseModel = new THREE.Group();
    const makeGhostClone = (src: THREE.Group, outGroup: THREE.Group) => {
      const g = src.clone(true);
      const ghostMat = new THREE.MeshStandardMaterial({
        color: 0xffb55c,
        emissive: new THREE.Color(0xff9b2e),
        emissiveIntensity: 0.55,
        roughness: 0.35,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      });
      glbDisposers.push(() => ghostMat.dispose());
      g.traverse((n) => {
        if (n instanceof THREE.Mesh) {
          n.material = ghostMat;
          n.castShadow = false;
          n.receiveShadow = false;
        }
      });
      outGroup.add(g);
    };

    if (!isSoftwareGl) {
      void loadClonedSpeakerGlb('sony-tower', 1, maxAniso).then((loaded) => {
        if (!loaded || disposed) { loaded?.dispose(); return; }
        glbDisposers.push(loaded.dispose);
        sonyGroup.remove(sonyPh);
        sonyGroup.add(loaded.group);
        makeGhostClone(loaded.group, ghostSonyModel);
      });
      void loadClonedSpeakerGlb('bose-compact', 1, maxAniso).then((loaded) => {
        if (!loaded || disposed) { loaded?.dispose(); return; }
        glbDisposers.push(loaded.dispose);
        boseGroup.remove(bosePh);
        boseGroup.add(loaded.group);
        makeGhostClone(loaded.group, ghostBoseModel);
      });
    }

    // Shared 3D Displacement Vector Overlay: Dashed glowing amber footprint + arrow!
    const ghostGroup = new THREE.Group();
    const dashCurve = new THREE.EllipseCurve(0, 0, 0.22, 0.18, 0, Math.PI * 2, false, 0);
    const dashPts = dashCurve.getPoints(48).map((p) => new THREE.Vector3(p.x, 0.025, p.y));
    const dashGeo = new THREE.BufferGeometry().setFromPoints(dashPts);
    const dashMat = new THREE.LineDashedMaterial({ color: 0xffb55c, dashSize: 0.045, gapSize: 0.032 });
    const ghostFootprint = new THREE.LineLoop(dashGeo, dashMat);
    ghostFootprint.computeLineDistances();
    ghostGroup.add(ghostFootprint);

    const arrowLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.04, 0),
      new THREE.Vector3(0, 0.04, 0.35),
    ]);
    const arrowLineMat = new THREE.LineBasicMaterial({ color: 0xffb55c });
    const arrowLine = new THREE.Line(arrowLineGeo, arrowLineMat);
    const arrowHead = new THREE.Mesh(
      new THREE.ConeGeometry(0.055, 0.14, 16),
      new THREE.MeshBasicMaterial({ color: 0xffb55c }),
    );
    arrowHead.rotation.x = Math.PI / 2;
    ghostGroup.add(arrowLine, arrowHead, ghostSonyModel, ghostBoseModel);
    ghostGroup.visible = false;
    scene.add(ghostGroup);

    // Invisible drag hit spheres for intuitive dragging of Sony, Bose, and Seat
    const makeHit = (id: 'sony' | 'bose' | 'seat', r: number) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 12), new THREE.MeshBasicMaterial({ visible: false }));
      m.userData.dragId = id;
      return m;
    };
    const sonyHit = makeHit('sony', 0.34);
    sonyHit.position.y = 0.28;
    sonyGroup.add(sonyHit);
    const boseHit = makeHit('bose', 0.22);
    boseHit.position.y = 0.06;
    boseGroup.add(boseHit);
    const seatHit = makeHit('seat', 0.32);
    seatHit.position.y = 0.55;
    seatGroup.add(seatHit);

    const dragTargets = [sonyHit, boseHit, seatHit];
    const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const hitPt = new THREE.Vector3();
    let activeDrag: 'sony' | 'bose' | 'seat' | null = null;

    const getNdc = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerDown = (e: PointerEvent) => {
      getNdc(e);
      ray.setFromCamera(ndc, camera);
      const hits = ray.intersectObjects(dragTargets, false);
      if (hits.length > 0) {
        const id = hits[0].object.userData.dragId as 'sony' | 'bose' | 'seat';
        activeDrag = id;
        setDraggingId(id);
        controls.enabled = false;
        renderer.domElement.setPointerCapture(e.pointerId);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      getNdc(e);
      ray.setFromCamera(ndc, camera);
      if (!activeDrag) {
        const hover = ray.intersectObjects(dragTargets, false);
        renderer.domElement.style.cursor = hover.length > 0 ? 'grab' : 'default';
        return;
      }
      renderer.domElement.style.cursor = 'grabbing';
      if (ray.ray.intersectPlane(dragPlane, hitPt)) {
        const nx = Math.round(toNormX(hitPt.x) * 100) / 100;
        const ny = Math.round(toNormY(hitPt.z) * 100) / 100;
        const cur = propsRef.current.layout;
        propsRef.current.onLayoutChange({
          ...cur,
          [activeDrag]: { x: nx, y: ny },
        });
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!activeDrag) return;
      activeDrag = null;
      setDraggingId(null);
      controls.enabled = true;
      try { renderer.domElement.releasePointerCapture(e.pointerId); } catch {}
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const onResize = () => {
      const nextW = container.clientWidth;
      const nextH = container.clientHeight;
      if (nextW < 40 || nextH < 40) return;
      w = nextW;
      h = nextH;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);
    const resizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    resizeObs?.observe(container);

    const targetCamPos = new THREE.Vector3();
    const targetLook = new THREE.Vector3();
    const proj = new THREE.Vector3();
    let frameId = 0;
    let lastTagEmit = 0;
    let lastAppliedMode = propsRef.current.viewMode;
    let camTransitionFrames = 0;

    const tick = () => {
      if (disposed) return;
      if (document.hidden) {
        frameId = window.setTimeout(tick, 350);
        return;
      }
      const cur = propsRef.current;

      if (cur.viewMode !== lastAppliedMode) {
        lastAppliedMode = cur.viewMode;
        camTransitionFrames = 36;
      }

      // Sync Sony, Bose & Listening Seat positions (elevate Bose onto credenza if placed near back credenza!)
      const sx = toWorldX(cur.layout.sony.x);
      const sz = toWorldZ(cur.layout.sony.y);
      sonyGroup.position.set(sx, 0, sz);

      const bx = toWorldX(cur.layout.bose.x);
      const bz = toWorldZ(cur.layout.bose.y);
      const onCredenza =
        bx >= 0.18 - credenzaW * 0.5 &&
        bx <= 0.18 + credenzaW * 0.5 &&
        bz <= -roomD * 0.5 + credenzaD + 0.25;
      boseGroup.position.set(bx, onCredenza ? credenzaH + 0.06 : 0, bz);

      const seatX = toWorldX(cur.layout.seat.x);
      const seatZ = toWorldZ(cur.layout.seat.y);
      sofaGroup.position.set(seatX, 0, seatZ);
      seatGroup.position.set(seatX, 0, seatZ);

      // Aim Sony & Bose gently toward listening seat
      sonyGroup.rotation.y = Math.atan2(seatX - sx, seatZ - sz) * 0.55;
      boseGroup.rotation.y = Math.atan2(seatX - bx, seatZ - bz) * 0.55;

      // Shared 3D Displacement Vector Overlay + Translucent 3D Ghost Speaker at recommended spot!
      if (cur.ghostArrow) {
        ghostGroup.visible = true;
        const fx = toWorldX(cur.ghostArrow.from.x);
        const fz = toWorldZ(cur.ghostArrow.from.y);
        const tx = toWorldX(cur.ghostArrow.to.x);
        const tz = toWorldZ(cur.ghostArrow.to.y);
        const ghostOnCredenza =
          cur.ghostArrow.speaker === 'bose' &&
          cur.roomPreset === 'living' &&
          tx >= 0.18 - credenzaW * 0.5 &&
          tx <= 0.18 + credenzaW * 0.5 &&
          tz <= -roomD * 0.5 + credenzaD + 0.25;
        const gy = ghostOnCredenza ? credenzaH + 0.06 : 0;

        ghostFootprint.position.set(tx, gy, tz);
        ghostSonyModel.visible = cur.ghostArrow.speaker === 'sony';
        ghostBoseModel.visible = cur.ghostArrow.speaker === 'bose';
        ghostSonyModel.position.set(tx, gy, tz);
        ghostSonyModel.rotation.y = Math.atan2(seatX - tx, seatZ - tz) * 0.55;
        ghostBoseModel.position.set(tx, gy, tz);
        ghostBoseModel.rotation.y = Math.atan2(seatX - tx, seatZ - tz) * 0.55;

        const posAttr = arrowLineGeo.attributes.position as THREE.BufferAttribute;
        posAttr.setXYZ(0, fx, gy + 0.05, fz);
        posAttr.setXYZ(1, tx, gy + 0.05, tz);
        posAttr.needsUpdate = true;

        arrowHead.position.set(tx, gy + 0.05, tz);
        arrowHead.lookAt(tx + (tx - fx), gy + 0.05, tz + (tz - fz));
      } else {
        ghostGroup.visible = false;
      }

      // Smoothly transition between "Góc nhìn 3D" (isometric-like 3/4) & "Mặt bằng" (overhead top-down), then stay freely orbitable
      if (!activeDrag && camTransitionFrames > 0) {
        camTransitionFrames -= 1;
        if (cur.viewMode === 'top') {
          targetCamPos.set(0, 6.2, 0.18);
          targetLook.set(0, 0, 0);
        } else {
          targetCamPos.set(0.0, 3.35, 5.15);
          targetLook.set(0, 0.52, -0.18);
        }
        camera.position.lerp(targetCamPos, 0.16);
        controls.target.lerp(targetLook, 0.16);
      }

      controls.update();
      renderer.render(scene, camera);

      const now = performance.now();
      if (now - lastTagEmit > 70) {
        lastTagEmit = now;
        const nextTags: FloatingTag[] = [];
        for (const [key, grp, label, yOff] of [
          ['sony', sonyGroup, cur.nameA.split(' ')[0] || 'Sony', 0.72],
          ['bose', boseGroup, cur.nameB.split(' ')[0] || 'Bose', 0.24],
        ] as const) {
          proj.set(grp.position.x, grp.position.y + yOff, grp.position.z);
          proj.project(camera);
          if (proj.z <= 1) {
            nextTags.push({
              key,
              label,
              x: Math.max(36, Math.min(w - 36, (proj.x * 0.5 + 0.5) * w)),
              y: Math.max(24, Math.min(h - 48, (-proj.y * 0.5 + 0.5) * h)),
            });
          }
        }
        setTags(nextTags);
      }

      if (isSoftwareGl) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
        gl.flush();
        if (!sync) {
          frameId = window.setTimeout(tick, 220);
        } else {
          const poll = () => {
            if (disposed) { gl.deleteSync(sync); return; }
            if (gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) {
              frameId = window.setTimeout(poll, 16);
            } else {
              gl.deleteSync(sync);
              frameId = window.setTimeout(tick, 220);
            }
          };
          frameId = window.setTimeout(poll, 16);
        }
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      resizeObs?.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      glbDisposers.forEach((d) => d());
      procTex.dispose();
      hardwoodTex.dispose();
      rugTex.dispose();
      tvTex.dispose();
      envTarget?.dispose();
      renderer.dispose();
    };
    // Re-init cleanly if room real dimensions or modular furniture preset change
  }, [layout.hasDimensions, layout.widthM, layout.lengthM, roomPreset]);

  return (
    <div className="relative w-full h-[320px] sm:h-[380px] rounded-2xl overflow-hidden bg-[#131417] border border-white/10" data-testid="room-designer-3d">
      <div ref={mountRef} className="w-full h-full" />

      {/* Truthful Room Label ("Phòng minh họa" vs "Phòng có kích thước thật") */}
      <div className="absolute top-3 left-3 z-10 flex items-center gap-2 pointer-events-none">
        <span
          className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
            layout.hasDimensions && layout.widthM && layout.lengthM
              ? 'bg-[#101216]/85 text-[#34D399] border-[#34D399]/35'
              : 'bg-[#101216]/85 text-[#FFB55C] border-[#FFB55C]/35'
          }`}
        >
          {layout.hasDimensions && layout.widthM && layout.lengthM
            ? `Sơ đồ thật (${layout.widthM}m × ${layout.lengthM}m)`
            : 'Phòng minh họa · Kéo loa để đặt đúng vị trí'}
        </span>
        {draggingId && (
          <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#FFB55C] text-[#101216] font-bold">
            Đang kéo {draggingId === 'sony' ? 'Sony' : draggingId === 'bose' ? 'Bose' : 'Ghế nghe'} (chưa đổi DSP)
          </span>
        )}
      </div>

      {/* Crisp Projected 3D Speaker Name Tags ("Sony" / "Bose" matching refs/03-room.png) */}
      <div className="pointer-events-none absolute inset-0 z-10">
        {tags.map((t) => (
          <span
            key={t.key}
            style={{ left: `${t.x}px`, top: `${t.y}px` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-md bg-black/55 text-[#F5F2EB] text-xs font-semibold shadow"
          >
            {t.label}
          </span>
        ))}
      </div>

      {/* Bottom Centered View Switcher ("Góc nhìn 3D" / "Mặt bằng" matching refs/03-room.png!) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2">
        <button
          type="button"
          onClick={() => onViewModeChange('3d')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors ${
            viewMode === '3d'
              ? 'bg-[#101216]/90 border-[#FFB55C] text-[#F5F2EB]'
              : 'bg-[#101216]/80 border-white/15 text-[#A9B0BE] hover:text-white'
          }`}
        >
          <Box className="w-3.5 h-3.5 text-[#FFB55C]" />
          Góc nhìn 3D
        </button>
        <button
          type="button"
          onClick={() => onViewModeChange('top')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors ${
            viewMode === 'top'
              ? 'bg-[#101216]/90 border-[#FFB55C] text-[#F5F2EB]'
              : 'bg-[#101216]/80 border-white/15 text-[#A9B0BE] hover:text-white'
          }`}
        >
          <LayoutGrid className="w-3.5 h-3.5 text-[#FFB55C]" />
          Mặt bằng
        </button>
      </div>
    </div>
  );
}
