import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type {
  GraphicsQuality,
  SpeakerConfig,
  StageThemeId,
  VisualizerTelemetry,
} from '../types/syncbeat';
import { getStageTheme } from '../audio/stageThemes';
import { createProceduralTextures, type ProceduralTexturePack } from './proceduralTextures';
import {
  loadClonedSceneGlb,
  preloadStudioAndSpeakers,
  STUDIO_GLB_URL,
  type LodLevel,
} from './glbLoader';
import { buildSpeakerRig, STAGE_METERS_SCALE, type SpeakerRigHandles } from './speakerModels';

export interface StagePerfMetrics {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  textures: number;
}

interface ProjectedCallout {
  id: string;
  anchorX: number;
  anchorY: number;
  elbowX: number;
  elbowY: number;
  boxX: number;
  boxY: number;
  side: 'left' | 'right';
}

interface AudioStage3DProps {
  speakers: SpeakerConfig[];
  selectedSpeakerId: string | null;
  stageTheme: StageThemeId;
  graphicsQuality: GraphicsQuality;
  isPlaying: boolean;
  ecoPaused: boolean;
  measuringPaused?: boolean;
  sampleAudio: () => {
    telemetry: VisualizerTelemetry;
    speakerLevels: Record<string, number>;
  };
  onSelectSpeaker: (speakerId: string | null) => void;
  onUpdateSpeakerVolume?: (speakerId: string, volume: number, muted?: boolean) => void;
  onMoveSpeakerPosition?: (speakerId: string, x: number, z: number) => void;
  onPerfMetrics?: (metrics: StagePerfMetrics) => void;
  onStageReady?: () => void;
}

// Reusable scratch vectors outside animation loop (zero per-frame GC)
const _targetColor = new THREE.Color();
const _greyColor = new THREE.Color(0x4a4e56);
const _pointer = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _projVec = new THREE.Vector3();
const _desiredCamPos = new THREE.Vector3(0, 1.05, 5.15);
const _desiredTarget = new THREE.Vector3(0, 0.72, 0.05);
_raycaster.layers.set(1);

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

function getHeroPositionForSpeaker(
  sp: SpeakerConfig,
  index: number,
  total: number,
  speakerList?: SpeakerConfig[],
): { x: number; z: number; rotY: number } {
  // Hero showroom composition matching SYNCBEAT_Studio_Master.blend & refs/01-stage.png:
  // Sony tower always anchors the left hero plinth, Bose Flex SE anchors the right elevated plinth
  if (total === 2) {
    const hasSony = speakerList?.some((s) => s.assetId === 'sony-tower') ?? false;
    const hasBose = speakerList?.some((s) => s.assetId === 'bose-compact') ?? false;
    if (hasSony && hasBose) {
      if (sp.assetId === 'sony-tower') return { x: -0.64, z: 0.0, rotY: 0.08 };
      if (sp.assetId === 'bose-compact') return { x: 0.76, z: 0.14, rotY: -0.10 };
    }
    if (sp.assetId === 'sony-tower') return { x: index === 0 ? -0.64 : 0.64, z: 0.0, rotY: index === 0 ? 0.08 : -0.08 };
    if (sp.assetId === 'bose-compact') return { x: index === 0 ? -0.76 : 0.76, z: 0.14, rotY: index === 0 ? 0.10 : -0.10 };
    return index === 0
      ? { x: -0.76, z: 0.0, rotY: 0.08 }
      : { x: 0.76, z: 0.10, rotY: -0.08 };
  }
  return {
    x: sp.stagePosition.x * 0.72,
    z: sp.stagePosition.z * 0.65,
    rotY: sp.stagePosition.rotationY,
  };
}

const HOVER_STATUS_VI: Record<SpeakerConfig['status'], string> = {
  PAIRED: 'Đã ghép đôi',
  AVAILABLE: 'Sẵn sàng',
  INITIALIZING: 'Đang khởi tạo',
  READY: 'Sẵn sàng',
  STREAMING: 'Đang phát',
  MUTED: 'Đã tắt tiếng',
  DISCONNECTED: 'Mất kết nối',
  ERROR: 'Lỗi kết nối',
};

export function AudioStage3D({
  speakers,
  selectedSpeakerId,
  stageTheme,
  graphicsQuality,
  isPlaying,
  ecoPaused,
  measuringPaused = false,
  sampleAudio,
  onSelectSpeaker,
  onUpdateSpeakerVolume,
  onPerfMetrics,
  onStageReady,
}: AudioStage3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [callouts, setCallouts] = useState<ProjectedCallout[]>([]);
  const [cameraMoved, setCameraMoved] = useState(false);
  const [hoveredSpeaker, setHoveredSpeaker] = useState<{ id: string; x: number; y: number } | null>(null);
  const [assetProgress, setAssetProgress] = useState<number>(1);
  const resetCameraFnRef = useRef<(() => void) | null>(null);
  const hoveredIdRef = useRef<string | null>(null);

  const propsRef = useRef({
    speakers,
    selectedSpeakerId,
    stageTheme,
    graphicsQuality,
    isPlaying,
    ecoPaused,
    measuringPaused,
    sampleAudio,
    onSelectSpeaker,
    onPerfMetrics,
    onStageReady,
  });
  propsRef.current = {
    speakers,
    selectedSpeakerId,
    stageTheme,
    graphicsQuality,
    isPlaying,
    ecoPaused,
    measuringPaused,
    sampleAudio,
    onSelectSpeaker,
    onPerfMetrics,
    onStageReady,
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('Trình duyệt hiện tại không hỗ trợ WebGL để hiển thị sân khấu 3D.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // Adaptive DPR & LOD management (Section 17: LOW / MEDIUM / HIGH / AUTO)
    // In AUTO mode: drops DPR first before lowering model LOD, preserving audio stability!
    let autoDprCap = isSoftwareGl ? 1.0 : Math.min(window.devicePixelRatio || 1, 2.0);
    let autoLodLevel: LodLevel = isSoftwareGl ? 2 : 0;
    let lastAppliedQuality: GraphicsQuality | null = null;
    let lastAppliedDpr = 0;

    const resolveTargetLod = (q: GraphicsQuality): LodLevel => {
      if (isSoftwareGl || q === 'low') return 2;
      if (q === 'medium') return 1;
      if (q === 'high') return 0;
      return autoLodLevel;
    };

    const applyQualitySettings = () => {
      const q = propsRef.current.graphicsQuality;
      let targetDpr = 1;
      let wantShadows = !isSoftwareGl;
      if (isSoftwareGl || q === 'low') {
        targetDpr = 1;
        wantShadows = false;
      } else if (q === 'medium') {
        targetDpr = Math.min(window.devicePixelRatio || 1, 1.5);
      } else if (q === 'high') {
        targetDpr = Math.min(window.devicePixelRatio || 1, 2.0);
      } else {
        targetDpr = Math.min(window.devicePixelRatio || 1, autoDprCap);
        wantShadows = autoLodLevel < 2;
      }
      if (Math.abs(targetDpr - lastAppliedDpr) > 0.05 || lastAppliedQuality !== q) {
        lastAppliedDpr = targetDpr;
        lastAppliedQuality = q;
        renderer.setPixelRatio(targetDpr);
        renderer.shadowMap.enabled = wantShadows;
      }
    };
    const applyPixelRatio = applyQualitySettings;
    applyQualitySettings();

    let stageW = container.clientWidth || 1280;
    let stageH = container.clientHeight || 720;
    renderer.setSize(stageW, stageH);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('data-testid', 'syncbeat-3d-canvas');
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('Kết nối đồ họa 3D tạm gián đoạn. Các nút điều khiển âm thanh vẫn hoạt động bình thường.');
    };
    const onContextRestored = () => {
      setWebglError(null);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    const initialTheme = getStageTheme(propsRef.current.stageTheme);
    scene.background = new THREE.Color(initialTheme.bgHex);
    const fog = new THREE.FogExp2(initialTheme.fogHex, 0.032);
    scene.fog = fog;

    // Neutral studio PMREM environment on real GPUs (skipped on software WebGL so audio thread stays 100% responsive!)
    let envTarget: THREE.WebGLRenderTarget | null = null;
    if (!isSoftwareGl) {
      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 0.46;
      pmremGenerator.dispose();
    }

    // Low-distortion telephoto studio lens (30° FOV matching refs/01-stage.png!)
    const camera = new THREE.PerspectiveCamera(30, stageW / stageH, 0.1, 60);
    camera.position.set(0, 1.02, 5.25);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.56, 0.05);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.065;
    controls.minDistance = 2.2;
    controls.maxDistance = 10.5;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minPolarAngle = 0.18;
    controls.enablePan = false;
    controls.autoRotate = false; // Never auto-spin during playback!
    controls.update();

    let userManualOrbit = false;
    const onControlStart = () => {
      userManualOrbit = true;
      setCameraMoved(true);
    };
    controls.addEventListener('start', onControlStart);

    resetCameraFnRef.current = () => {
      userManualOrbit = false;
      hoveredIdRef.current = null;
      setHoveredSpeaker(null);
      setCameraMoved(false);
      propsRef.current.onSelectSpeaker(null);
    };

    // Studio Lighting Rig matching refs/01-stage.png:
    // 1. High-left warm key light casting soft studio floor shadows to lower-right
    const keyLight = new THREE.DirectionalLight(0xffebd4, 2.65);
    keyLight.position.set(-4.2, 6.2, 4.4);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -4.2;
    keyLight.shadow.camera.right = 4.2;
    keyLight.shadow.camera.top = 3.8;
    keyLight.shadow.camera.bottom = -2.8;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 18;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.018;
    scene.add(keyLight);

    // 2. Warm golden-amber rim light from right/back highlighting curves & brass rims
    const rimLight = new THREE.DirectionalLight(0xffa447, 1.95);
    rimLight.position.set(4.4, 3.6, -2.6);
    scene.add(rimLight);

    // 3. Soft hemisphere ambient fill preserving dark matte detail without crushing blacks
    const hemiLight = new THREE.HemisphereLight(0x9fb0c8, 0x261c14, isSoftwareGl ? 1.25 : 0.78);
    scene.add(hemiLight);

    // 4. Extra warm architectural uplights & spot wash on real GPUs only (keeps software WebGL lightweight for audio!)
    const leftWoodGlow = new THREE.PointLight(0xff8f2b, isSoftwareGl ? 0 : 1.35, 3.8, 2.0);
    leftWoodGlow.position.set(-2.65, 0.65, -1.72);
    if (!isSoftwareGl) scene.add(leftWoodGlow);

    const rightWoodGlow = new THREE.PointLight(0xff8f2b, isSoftwareGl ? 0 : 1.35, 3.8, 2.0);
    rightWoodGlow.position.set(2.65, 0.65, -1.72);
    if (!isSoftwareGl) scene.add(rightWoodGlow);

    const ceilingWash = new THREE.SpotLight(0xffe1be, 3.6, 14, Math.PI * 0.34, 0.78, 1.5);
    ceilingWash.position.set(-2.1, 4.2, 1.4);
    ceilingWash.target.position.set(-0.4, 0.5, 0);
    if (!isSoftwareGl) {
      scene.add(ceilingWash);
      scene.add(ceilingWash.target);
    }

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const textures: ProceduralTexturePack = createProceduralTextures(maxAniso);

    // Dark matte mottled slate studio floor matching refs/01-stage.png (rich dark tones, soft diffused reflections)
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x151413,
      map: textures.floorAlbedo,
      roughness: 0.58,
      roughnessMap: textures.floorRoughness,
      bumpMap: textures.floorBump,
      bumpScale: 0.012,
      metalness: 0.16,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(36, 36), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    floor.receiveShadow = true;
    scene.add(floor);

    // Matte dark charcoal architectural rear wall (seamlessly holds the luminous amber audio wave!)
    const backWallMat = new THREE.MeshStandardMaterial({
      color: 0x161412,
      roughness: 0.86,
      metalness: 0.08,
    });
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(16.0, 6.4, 0.25), backWallMat);
    backWall.position.set(0, 3.1, -2.15);
    backWall.receiveShadow = true;
    scene.add(backWall);

    // Left & Right flanking architectural walnut wood-slat walls (angled subtly inward like refs/01-stage.png!)
    const slatGeo = new THREE.BoxGeometry(0.085, 4.8, 0.14);
    const slatMat = new THREE.MeshStandardMaterial({
      color: 0xd0a278,
      map: textures.woodSlatAlbedo,
      roughness: 0.58,
      metalness: 0.06,
    });
    const slatsPerSide = 11;
    const slats = new THREE.InstancedMesh(slatGeo, slatMat, slatsPerSide * 2);
    slats.receiveShadow = true;
    const _dummy = new THREE.Object3D();
    let idx = 0;
    for (const side of [-1, 1]) {
      for (let i = 0; i < slatsPerSide; i++) {
        // Arrange along subtle flanking side perspective walls at outer edges
        const t = i / (slatsPerSide - 1);
        const x = side * (2.28 + t * 1.12);
        const z = -1.92 + t * 1.65;
        _dummy.position.set(x, 2.3, z);
        _dummy.rotation.set(0, side * -0.22, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        slats.setMatrixAt(idx++, _dummy.matrix);
      }
    }
    slats.instanceMatrix.needsUpdate = true;
    slats.computeBoundingSphere();
    scene.add(slats);

    // Load Real Blender Architectural Showroom GLB on real GPUs (syncbeat-studio.glb: honed dark stone floor,
    // matte graphite acoustic wall & warm walnut vertical wood slats matching studio_main_1920x1080.png!).
    // On software CPU WebGL (SwiftShader), keep the lightweight procedural room so AudioWorklet never starves!
    let studioGlbRoot: THREE.Group | null = null;
    let studioGlbDispose: (() => void) | null = null;
    if (!isSoftwareGl) {
      setAssetProgress(0.25);
      void preloadStudioAndSpeakers(resolveTargetLod(propsRef.current.graphicsQuality)).then(() => {
        if (!disposed) setAssetProgress(1);
      });
      void loadClonedSceneGlb(STUDIO_GLB_URL, {
        normalizeBottomCenter: false,
        maxAnisotropy: maxAniso,
        receiveShadow: true,
        castShadow: false,
      }).then((loadedStudio) => {
        if (!loadedStudio) return;
        if (disposed) {
          loadedStudio.dispose();
          return;
        }
        studioGlbDispose = loadedStudio.dispose;
        studioGlbRoot = loadedStudio.group;
        studioGlbRoot.scale.setScalar(STAGE_METERS_SCALE);
        studioGlbRoot.position.set(0, 0, 0);
        studioGlbRoot.visible = propsRef.current.stageTheme !== 'minimal-white';
        scene.add(studioGlbRoot);
        if (studioGlbRoot.visible) {
          floor.visible = false;
          backWall.visible = false;
          slats.visible = false;
        }
      });
    }

    // Empty-stage subtle guide ring (only shown when 0 speakers)
    const emptyGuideMat = new THREE.MeshStandardMaterial({
      color: 0xffb55c,
      emissive: new THREE.Color(0xffb55c),
      emissiveIntensity: 0.28,
      roughness: 0.3,
      metalness: 0.6,
      transparent: true,
      opacity: 0.55,
    });
    const emptyGuideGroup = new THREE.Group();
    const outerGuide = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.009, 10, 64), emptyGuideMat);
    outerGuide.rotation.x = Math.PI / 2;
    outerGuide.position.y = 0.014;
    emptyGuideGroup.add(outerGuide);
    scene.add(emptyGuideGroup);

    // Luminous Real-Time Horizontal Amber Audio Waveform Ribbon integrated directly on the rear wall!
    const waveCanvas = document.createElement('canvas');
    waveCanvas.width = 1024;
    waveCanvas.height = 256;
    const waveCtx = waveCanvas.getContext('2d')!;
    const waveTexture = new THREE.CanvasTexture(waveCanvas);
    waveTexture.colorSpace = THREE.SRGBColorSpace;
    waveTexture.minFilter = THREE.LinearFilter;
    waveTexture.magFilter = THREE.LinearFilter;

    const waveMat = new THREE.MeshBasicMaterial({
      map: waveTexture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wavePlane = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 1.25), waveMat);
    wavePlane.position.set(0, 1.04, -2.02);
    scene.add(wavePlane);

    const drawWallWaveform = (telemetry: VisualizerTelemetry, accentCss: string) => {
      waveCtx.clearRect(0, 0, 1024, 256);
      const midY = 128;
      const barCount = 128;

      if (!telemetry.hasSignal) {
        // Calm, quiet horizontal amber whisper baseline when silent (ZERO fake dancing bars!)
        const grad = waveCtx.createLinearGradient(0, 0, 1024, 0);
        grad.addColorStop(0, 'rgba(255,181,92,0)');
        grad.addColorStop(0.2, 'rgba(255,181,92,0.16)');
        grad.addColorStop(0.5, 'rgba(255,181,92,0.28)');
        grad.addColorStop(0.8, 'rgba(255,181,92,0.16)');
        grad.addColorStop(1, 'rgba(255,181,92,0)');
        waveCtx.strokeStyle = grad;
        waveCtx.lineWidth = 1.5;
        waveCtx.beginPath();
        waveCtx.moveTo(40, midY);
        waveCtx.lineTo(984, midY);
        waveCtx.stroke();

        for (let i = 0; i < barCount; i++) {
          const u = i / (barCount - 1);
          const fade = Math.sin(u * Math.PI);
          const x = 44 + u * 936;
          waveCtx.fillStyle = `rgba(255,185,100,${(0.14 * fade).toFixed(3)})`;
          waveCtx.fillRect(x, midY - 3, 2.5, 6);
        }
      } else {
        // Real audio spectrum & waveform luminous golden-amber ribbon (matching refs/01-stage.png!)
        const glow = waveCtx.createRadialGradient(512, midY, 12, 512, midY, 460);
        glow.addColorStop(0, `rgba(255,155,55,${Math.min(0.28, 0.08 + telemetry.rms * 0.35).toFixed(3)})`);
        glow.addColorStop(1, 'rgba(255,140,40,0)');
        waveCtx.fillStyle = glow;
        waveCtx.fillRect(0, 0, 1024, 256);

        for (let i = 0; i < barCount; i++) {
          const u = i / (barCount - 1);
          const edgeFade = Math.pow(Math.sin(u * Math.PI), 0.75);
          // Mirror real 32 FFT bins smoothly across 128 crisp fine vertical light lines
          const binFloat = Math.abs(u - 0.5) * 2 * (telemetry.bins.length - 1);
          const b0 = Math.min(telemetry.bins.length - 1, Math.floor(binFloat));
          const b1 = Math.min(telemetry.bins.length - 1, b0 + 1);
          const frac = binFloat - b0;
          const binVal = telemetry.bins[b0] * (1 - frac) + telemetry.bins[b1] * frac;
          const wfIdx = Math.min(telemetry.waveform.length - 1, Math.floor(u * telemetry.waveform.length));
          const wfAmp = Math.abs(telemetry.waveform[wfIdx] ?? 0);
          const energy = Math.min(1, binVal * 0.95 + wfAmp * 0.38);

          const h = Math.max(6, energy * 178 * edgeFade);
          const x = 44 + u * 936;

          const barGrad = waveCtx.createLinearGradient(0, midY - h / 2, 0, midY + h / 2);
          barGrad.addColorStop(0, 'rgba(255,140,40,0)');
          barGrad.addColorStop(0.28, accentCss);
          barGrad.addColorStop(0.5, '#fff4df');
          barGrad.addColorStop(0.72, accentCss);
          barGrad.addColorStop(1, 'rgba(255,140,40,0)');

          waveCtx.fillStyle = barGrad;
          waveCtx.globalAlpha = Math.min(1, 0.25 + energy * 0.85) * edgeFade;
          waveCtx.fillRect(x, midY - h / 2, 3, h);
        }
        waveCtx.globalAlpha = 1;
      }
      waveTexture.needsUpdate = true;
    };

    const rigs = new Map<string, { shapeId: string; rig: SpeakerRigHandles }>();
    const hitProxies: THREE.Object3D[] = [];

    const syncSceneSpeakers = (speakerList: SpeakerConfig[], plinthHex: number) => {
      const aliveIds = new Set(speakerList.map((s) => s.id));
      for (const [id, entry] of rigs.entries()) {
        if (!aliveIds.has(id)) {
          scene.remove(entry.rig.root);
          entry.rig.dispose();
          rigs.delete(id);
        }
      }

      hitProxies.length = 0;
      speakerList.forEach((sp, i) => {
        const existing = rigs.get(sp.id);
        if (existing && existing.shapeId !== sp.assetId) {
          scene.remove(existing.rig.root);
          existing.rig.dispose();
          rigs.delete(sp.id);
        }

        let entry = rigs.get(sp.id);
        const desiredLod = resolveTargetLod(propsRef.current.graphicsQuality);
        if (!entry) {
          const rig = buildSpeakerRig(
            sp.assetId,
            sp.id,
            textures,
            plinthHex,
            maxAniso,
            desiredLod,
            (ratio) => {
              if (!disposed) setAssetProgress((prev) => (prev >= 1 ? 1 : Math.max(prev, ratio)));
            },
            isSoftwareGl,
          );
          const pos = getHeroPositionForSpeaker(sp, i, speakerList.length, speakerList);
          rig.root.position.set(pos.x, 0, pos.z);
          rig.root.rotation.y = pos.rotY;
          scene.add(rig.root);
          entry = { shapeId: sp.assetId, rig };
          rigs.set(sp.id, entry);
        } else {
          // Dynamically keep model LOD in sync with quality preset & AUTO performance scaler
          const isZoomedOnThis = propsRef.current.selectedSpeakerId === sp.id;
          const effectiveLod: LodLevel =
            isZoomedOnThis && !isSoftwareGl && propsRef.current.graphicsQuality !== 'low'
              ? 0
              : desiredLod;
          if (entry.rig.currentLod !== effectiveLod) {
            entry.rig.setLod(effectiveLod);
          }
        }
        hitProxies.push(entry.rig.hitProxy);
      });

      emptyGuideGroup.visible = speakerList.length === 0;
    };

    // Raycast click & hover on simplified hit proxies
    let pointerDownX = 0;
    let pointerDownY = 0;
    let lastHoverCheck = 0;

    const handlePointerDown = (e: PointerEvent) => {
      pointerDownX = e.clientX;
      pointerDownY = e.clientY;
    };

    const handlePointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
      if (moved > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(hitProxies, false);
      if (hits.length > 0) {
        const sid = hits[0].object.userData.speakerId as string | undefined;
        if (sid) {
          userManualOrbit = false;
          setCameraMoved(true);
          propsRef.current.onSelectSpeaker(sid);
          return;
        }
      }
      propsRef.current.onSelectSpeaker(null);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 50) return;
      lastHoverCheck = now;
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(hitProxies, false);
      if (hits.length > 0) {
        const sid = hits[0].object.userData.speakerId as string | undefined;
        renderer.domElement.style.cursor = 'pointer';
        if (sid) {
          hoveredIdRef.current = sid;
          setHoveredSpeaker({
            id: sid,
            x: Math.max(90, Math.min(rect.width - 90, e.clientX - rect.left)),
            y: Math.max(70, Math.min(rect.height - 130, e.clientY - rect.top - 18)),
          });
          return;
        }
      }
      renderer.domElement.style.cursor = 'grab';
      if (hoveredIdRef.current !== null) {
        hoveredIdRef.current = null;
        setHoveredSpeaker(null);
      }
    };

    const handlePointerLeave = () => {
      if (hoveredIdRef.current !== null) {
        hoveredIdRef.current = null;
        setHoveredSpeaker(null);
      }
    };

    // Section 14: ESC cleanly exits speaker closeup inspection back to full showroom view!
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (propsRef.current.selectedSpeakerId || userManualOrbit)) {
        resetCameraFnRef.current?.();
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    window.addEventListener('keydown', handleKeyDown);

    const handleResize = () => {
      stageW = container.clientWidth || window.innerWidth;
      stageH = container.clientHeight || window.innerHeight;
      camera.aspect = stageW / stageH;
      camera.updateProjectionMatrix();
      applyPixelRatio();
      renderer.setSize(stageW, stageH);
    };
    window.addEventListener('resize', handleResize);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let lastFrameTime = performance.now();
    let lastWaveDrawTime = 0;
    let lastCalloutEmit = 0;
    let lastPerfEmit = performance.now();
    let perfFrames = 0;
    let frameId = 0;
    let disposed = false;

    // Backpressure for SwiftShader / software WebGL so queued 3D frames NEVER starve AudioWorklet PCM!
    const afterSoftwareDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        frameId = window.setTimeout(cb, 150);
        return;
      }
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const st = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 12);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 150);
        }
      };
      frameId = window.setTimeout(poll, 12);
    };

    const projectCallouts = (speakerList: SpeakerConfig[]) => {
      const next: ProjectedCallout[] = [];
      speakerList.forEach((sp, i) => {
        const entry = rigs.get(sp.id);
        if (!entry) return;
        _projVec.copy(entry.rig.anchorLocal);
        entry.rig.root.localToWorld(_projVec);
        _projVec.project(camera);
        if (_projVec.z > 1) return;

        const anchorX = (_projVec.x * 0.5 + 0.5) * stageW;
        const anchorY = (-_projVec.y * 0.5 + 0.5) * stageH;
        const side: 'left' | 'right' = anchorX < stageW * 0.5 ? 'left' : 'right';

        const dx = side === 'left' ? -52 : 52;
        const dy = -42;
        const elbowX = Math.max(175, Math.min(stageW - 175, anchorX + dx));
        const elbowY = Math.max(96, Math.min(stageH - 180, anchorY + dy));
        const boxX = side === 'left' ? Math.max(20, elbowX - 180) : Math.min(stageW - 196, elbowX + 8);
        const boxY = Math.max(80, elbowY - 26);

        next.push({ id: sp.id, anchorX, anchorY, elbowX, elbowY, boxX, boxY, side });
      });

      // Prevent vertical overlap if viewport is narrow
      if (next.length === 2 && Math.abs(next[0].boxX - next[1].boxX) < 190 && Math.abs(next[0].boxY - next[1].boxY) < 62) {
        next[1].boxY = Math.min(stageH - 180, next[0].boxY + 66);
      }
      setCallouts(next);
    };

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;
      perfFrames += 1;

      const {
        speakers: curSpeakers,
        selectedSpeakerId: selId,
        stageTheme: curThemeId,
        ecoPaused: isEco,
        measuringPaused: isMeasuring,
        sampleAudio: getAudio,
      } = propsRef.current;

      if (isEco || document.hidden) {
        frameId = window.setTimeout(tick, 350);
        return;
      }

      if (isMeasuring) {
        controls.update();
        renderer.render(scene, camera);
        frameId = window.setTimeout(tick, 160);
        return;
      }

      const theme = getStageTheme(curThemeId);
      const dampAmt = reducedMotion ? 1 : 1 - Math.exp(-5.5 * dt);
      applyQualitySettings();

      // Show real Blender architectural showroom GLB for all dark themes (fallback light floor only on Minimal White)
      const useBlenderStudio = curThemeId !== 'minimal-white' && Boolean(studioGlbRoot);
      if (studioGlbRoot) studioGlbRoot.visible = useBlenderStudio;
      floor.visible = !useBlenderStudio;
      backWall.visible = !useBlenderStudio;
      slats.visible = !useBlenderStudio;

      if (curThemeId === 'luxury-studio') {
        (scene.background as THREE.Color).lerp(_targetColor.setHex(0x0f0e0d), dampAmt);
        fog.color.lerp(_targetColor.setHex(0x0f0e0d), dampAmt);
        backWallMat.color.lerp(_targetColor.setHex(0x141210), dampAmt);
        floorMat.color.lerp(_targetColor.setHex(0x151413), dampAmt);
      } else {
        (scene.background as THREE.Color).lerp(_targetColor.setHex(theme.bgHex), dampAmt);
        fog.color.lerp(_targetColor.setHex(theme.fogHex), dampAmt);
        backWallMat.color.lerp(_targetColor.setHex(theme.wallHex), dampAmt);
        floorMat.color.lerp(_targetColor.setHex(theme.floorHex), dampAmt);
      }

      syncSceneSpeakers(curSpeakers, theme.plinthHex);

      // Sample REAL audio telemetry (zero fake animation!)
      const { telemetry, speakerLevels } = getAudio();
      const rmsGlow = telemetry.hasSignal ? telemetry.rms : 0;
      const bassEnergy = telemetry.hasSignal
        ? (telemetry.bins[0] + telemetry.bins[1] + telemetry.bins[2] + telemetry.bins[3]) * 0.25
        : 0;
      rimLight.intensity = 1.85 + rmsGlow * 0.75;
      leftWoodGlow.intensity = 1.45 + rmsGlow * 0.65;
      rightWoodGlow.intensity = 1.45 + rmsGlow * 0.65;

      // Update speaker placement, hover/selection glow, LED color/toggle, and subtle driver-only bass excursion!
      const hoveredId = hoveredIdRef.current;
      curSpeakers.forEach((sp, i) => {
        const entry = rigs.get(sp.id);
        if (!entry) return;
        const rig = entry.rig;
        const pos = getHeroPositionForSpeaker(sp, i, curSpeakers.length, curSpeakers);

        rig.root.position.x = THREE.MathUtils.damp(rig.root.position.x, pos.x, 7, dt);
        rig.root.position.z = THREE.MathUtils.damp(rig.root.position.z, pos.z, 7, dt);
        rig.root.rotation.y = THREE.MathUtils.damp(rig.root.rotation.y, pos.rotY, 7, dt);

        const isDisconnected = sp.status === 'DISCONNECTED' || sp.status === 'ERROR';
        const isMuted = sp.muted || sp.status === 'MUTED';
        const isHovered = hoveredId === sp.id;
        const isSelected = selId === sp.id;
        const spLevel = isDisconnected || isMuted ? 0 : (speakerLevels[sp.id] ?? 0);

        for (let m = 0; m < rig.bodyMaterials.length; m++) {
          const mat = rig.bodyMaterials[m];
          const orig = rig.originalColors[m];
          if (orig) mat.color.lerp(isDisconnected ? _greyColor : orig, dampAmt);
        }

        // Subtle champagne-gold pedestal rim highlight on hover / selection (NEVER distorts speaker geometry!)
        const rimTarget = isDisconnected ? 0xef4444 : isSelected || isHovered ? 0xffd796 : 0xe3a857;
        const rimEmissive = isDisconnected
          ? 0.08
          : isSelected
            ? 0.55
            : isHovered
              ? 0.42
              : 0.14 + spLevel * 0.25;
        for (const pm of rig.pedestalAccentMats) {
          pm.color.lerp(_targetColor.setHex(rimTarget), dampAmt);
          pm.emissiveIntensity = rimEmissive;
        }

        // Sony indirect ambient cove lighting (respects user LED on/off + custom color!)
        const ledOn = (sp.ledEnabled ?? true) && !isDisconnected && !isMuted;
        rig.applyLedStyle(
          ledOn,
          sp.ledColor || '#ff8c1a',
          spLevel,
          isSoftwareGl || propsRef.current.graphicsQuality === 'low',
        );

        // Microscopic physical woofer cone movement ONLY on recessed drivers during real bass (NEVER cabinet bounce!)
        if (rig.bassCones.length > 0 && !reducedMotion) {
          const driverPush = !isDisconnected && !isMuted && telemetry.hasSignal ? bassEnergy * 0.0014 : 0;
          for (let c = 0; c < rig.bassCones.length; c++) {
            const cone = rig.bassCones[c];
            const basePos = rig.baseConePositions[c];
            if (basePos) {
              cone.position.z = THREE.MathUtils.damp(cone.position.z, basePos.z + driverPush, 18, dt);
            }
          }
        }
      });

      // Gentle camera framing: either full hero stage or subtle close-up on selected speaker
      if (!userManualOrbit) {
        const selEntry = selId ? rigs.get(selId) : null;
        if (selEntry) {
          const p = selEntry.rig.root.position;
          const isBose = selEntry.shapeId === 'bose-compact';
          _desiredTarget.set(p.x, isBose ? 0.46 : 0.92, p.z);
          _desiredCamPos.set(p.x * 0.72, isBose ? 0.74 : 1.15, p.z + (isBose ? 2.55 : 3.45));
        } else {
          const aspect = stageW / Math.max(1, stageH);
          const aspectScale = aspect < 1.15 ? 1.28 : aspect < 1.4 ? 1.14 : 1.0;
          const countZ =
            curSpeakers.length === 0 ? 5.5 : curSpeakers.length === 1 ? 4.8 : curSpeakers.length === 2 ? 5.72 : 6.4;
          _desiredTarget.set(0, 0.64, 0.06);
          _desiredCamPos.set(0, 1.06, countZ * aspectScale);
        }
        const camDamp = reducedMotion ? 1 : 1 - Math.exp(-4.5 * dt);
        camera.position.lerp(_desiredCamPos, camDamp);
        controls.target.lerp(_desiredTarget, camDamp);
      }

      // Update wall audio waveform ribbon (~24 fps when playing, calm low cadence when idle)
      const waveInterval = isSoftwareGl ? 150 : telemetry.hasSignal ? 40 : 250;
      if (now - lastWaveDrawTime > waveInterval) {
        lastWaveDrawTime = now;
        drawWallWaveform(telemetry, theme.accentCss);
      }

      controls.update();
      renderer.render(scene, camera);

      // Update 3D-projected floating leader-line speaker labels (~18 fps, zero layout thrash)
      if (now - lastCalloutEmit > 55) {
        lastCalloutEmit = now;
        projectCallouts(curSpeakers);
      }

      // Report real WebGL performance metrics once per second + run AUTO quality governor!
      if (now - lastPerfEmit >= 1000) {
        const elapsed = now - lastPerfEmit;
        const fpsVal = Math.round((perfFrames * 1000) / elapsed);
        const ftMs = Math.round((elapsed / Math.max(1, perfFrames)) * 10) / 10;

        // Section 17 AUTO mode: step down DPR first, then model LOD if frame time rises above 24ms
        if (!isSoftwareGl && propsRef.current.graphicsQuality === 'auto') {
          if (ftMs > 24) {
            if (autoDprCap > 1.05) {
              autoDprCap = Math.max(1.0, Math.round((autoDprCap - 0.25) * 4) / 4);
            } else if (autoLodLevel < 2) {
              autoLodLevel = (autoLodLevel + 1) as LodLevel;
            }
          } else if (ftMs < 14 && fpsVal >= 58) {
            if (autoLodLevel > 0) {
              autoLodLevel = (autoLodLevel - 1) as LodLevel;
            } else if (autoDprCap < Math.min(window.devicePixelRatio || 1, 2.0)) {
              autoDprCap = Math.min(window.devicePixelRatio || 1, Math.min(2.0, autoDprCap + 0.25));
            }
          }
        }

        propsRef.current.onPerfMetrics?.({
          fps: fpsVal,
          frameTimeMs: ftMs,
          drawCalls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          textures: renderer.info.memory.textures,
        });
        perfFrames = 0;
        lastPerfEmit = now;
      }

      if (isSoftwareGl) {
        afterSoftwareDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    drawWallWaveform(propsRef.current.sampleAudio().telemetry, initialTheme.accentCss);
    propsRef.current.onStageReady?.();
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      for (const entry of rigs.values()) {
        scene.remove(entry.rig.root);
        entry.rig.dispose();
      }
      rigs.clear();
      if (studioGlbRoot) scene.remove(studioGlbRoot);
      studioGlbDispose?.();

      textures.dispose();
      waveTexture.dispose();
      envTarget?.dispose();
      slatGeo.dispose();
      slatMat.dispose();
      floor.geometry.dispose();
      floorMat.dispose();
      backWall.geometry.dispose();
      backWallMat.dispose();
      wavePlane.geometry.dispose();
      waveMat.dispose();
      outerGuide.geometry.dispose();
      emptyGuideMat.dispose();
      renderer.dispose();
    };
  }, []);

  if (webglError) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-[#101216] text-[#A9B0BE] px-6 text-center gap-4">
        <div className="max-w-md space-y-2">
          <h2 className="text-lg font-semibold text-[#F5F2EB]" style={{ fontFamily: 'var(--font-display)' }}>
            Sân khấu 3D tạm dừng
          </h2>
          <p className="text-sm leading-relaxed">{webglError}</p>
        </div>
        {speakers.length > 0 && (
          <div className="flex flex-wrap justify-center gap-3">
            {speakers.map((sp) => (
              <div key={sp.id} className="rounded-xl bg-[#1A1E24] border border-white/10 px-4 py-3 text-left min-w-[200px] space-y-2">
                <p className="text-xs font-semibold text-[#F5F2EB]">{(sp.customName || sp.name).replace(' (Xem trước 3D)', '')}</p>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={sp.muted ? 0 : Math.round(sp.volume * 100)}
                  onChange={(e) => onUpdateSpeakerVolume?.(sp.id, Number(e.target.value) / 100, false)}
                  className="studio-slider w-full"
                />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative w-full h-full select-none" data-testid="audio-stage-mount">
      <div ref={mountRef} className="w-full h-full" aria-label="Sân khấu loa 3D thời gian thực" />

      {/* 3D-Projected Floating Speaker Callouts with Crisp Leader Lines (matching refs/01-stage.png!) */}
      {callouts.length > 0 && !measuringPaused && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden z-10">
          <svg className="absolute inset-0 w-full h-full" aria-hidden="true">
            {callouts.map((c) => (
              <g key={c.id}>
                <polyline
                  points={`${c.anchorX},${c.anchorY} ${c.elbowX},${c.elbowY} ${c.side === 'left' ? c.elbowX - 18 : c.elbowX + 18},${c.elbowY}`}
                  fill="none"
                  stroke="rgba(245,242,235,0.62)"
                  strokeWidth="1.2"
                />
                <circle cx={c.anchorX} cy={c.anchorY} r="3" fill="#F5F2EB" />
              </g>
            ))}
          </svg>

          {callouts.map((c) => {
            const sp = speakers.find((s) => s.id === c.id);
            if (!sp) return null;
            const cleanName = (sp.customName || sp.name)
              .replace(' (Demo)', '')
              .replace(' (Xem trước 3D)', '');
            const isSel = selectedSpeakerId === sp.id;
            const offline = sp.status === 'DISCONNECTED' || sp.status === 'ERROR';

            return (
              <div
                key={c.id}
                style={{ left: `${c.boxX}px`, top: `${c.boxY}px` }}
                className="pointer-events-auto absolute w-[176px] space-y-1.5"
              >
                <button
                  type="button"
                  onClick={() => onSelectSpeaker(isSel ? null : sp.id)}
                  className="flex items-center gap-1.5 text-left group max-w-full"
                >
                  {sp.muted ? (
                    <VolumeX className="w-3.5 h-3.5 text-[#9EA6B5] shrink-0" />
                  ) : (
                    <Volume2 className={`w-3.5 h-3.5 shrink-0 ${offline ? 'text-red-400' : 'text-[#F5F2EB]'}`} />
                  )}
                  <span
                    className={`text-xs sm:text-[13px] font-semibold truncate drop-shadow transition-colors ${
                      isSel ? 'text-[#FFB55C]' : 'text-[#F5F2EB] group-hover:text-[#FFB55C]'
                    }`}
                  >
                    {cleanName}
                  </span>
                </button>

                {/* Inline Real Endpoint Volume Slider (warm amber fill matching refs/01-stage.png!) */}
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={sp.muted ? 0 : Math.round(sp.volume * 100)}
                    aria-label={`Âm lượng ${cleanName}`}
                    onChange={(e) => {
                      onUpdateSpeakerVolume?.(sp.id, Number(e.target.value) / 100, false);
                    }}
                    style={{
                      background: `linear-gradient(to right, #FFB55C ${sp.muted ? 0 : Math.round(sp.volume * 100)}%, rgba(255,255,255,0.20) ${sp.muted ? 0 : Math.round(sp.volume * 100)}%)`,
                      height: '4px',
                      borderRadius: '9999px',
                    }}
                    className="studio-slider studio-slider-amber flex-1 min-w-0"
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Subtle Non-Blocking Blender GLB Loading Progress Pill */}
      {assetProgress < 0.99 && (
        <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-20 px-3 py-1 rounded-full bg-[#15181E]/90 border border-white/10 text-[11px] text-[#E8E5DE] flex items-center gap-2 shadow-lg">
          <span className="w-2 h-2 rounded-full bg-[#FFB55C] animate-pulse" />
          <span>Đang tải mô hình 3D... {Math.round(assetProgress * 100)}%</span>
        </div>
      )}

      {/* Hover Tooltip Showing Speaker Name & Real Connection Status (Section 14) */}
      {hoveredSpeaker && !measuringPaused && (() => {
        const sp = speakers.find((s) => s.id === hoveredSpeaker.id);
        if (!sp) return null;
        const cleanName = (sp.customName || sp.name).replace(' (Demo)', '').replace(' (Xem trước 3D)', '');
        const offline = sp.status === 'DISCONNECTED' || sp.status === 'ERROR';
        return (
          <div
            style={{ left: `${hoveredSpeaker.x}px`, top: `${hoveredSpeaker.y}px` }}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-full z-20 px-3 py-1.5 rounded-xl bg-[#13161C]/94 border border-white/12 shadow-xl backdrop-blur-sm whitespace-nowrap"
          >
            <div className="text-xs font-semibold text-[#F5F2EB]">{cleanName}</div>
            <div className="flex items-center gap-1.5 text-[10px] text-[#A9B0BE] mt-0.5">
              <span className={`w-1.5 h-1.5 rounded-full ${offline ? 'bg-red-400' : 'bg-[#34D399]'}`} />
              <span>{HOVER_STATUS_VI[sp.status]}</span>
              <span className="opacity-50">·</span>
              <span>Nhấn để xem chi tiết</span>
            </div>
          </div>
        );
      })()}

      {/* Subtle "Toàn cảnh (ESC)" Reset View Pill when camera has orbited or zoomed onto a speaker */}
      {(cameraMoved || selectedSpeakerId) && !measuringPaused && (
        <button
          type="button"
          onClick={() => resetCameraFnRef.current?.()}
          className="absolute top-16 left-5 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#1A1E24]/90 hover:bg-white/14 border border-white/12 text-xs text-[#F5F2EB] transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#FFB55C]" />
          <span>Toàn cảnh</span>
          <span className="text-[10px] text-[#A9B0BE] font-mono ml-0.5">ESC</span>
        </button>
      )}
    </div>
  );
}
