import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  GraphicsQuality,
  SpeakerConfig,
  StageThemeId,
  VisualizerTelemetry,
} from '../types/syncbeat';
import { getStageTheme } from '../audio/stageThemes';
import { createProceduralTextures, type ProceduralTexturePack } from './proceduralTextures';
import { buildSpeakerRig, type SpeakerRigHandles } from './speakerModels';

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
  onMoveSpeakerPosition?: (speakerId: string, x: number, z: number) => void;
  onStageReady?: () => void;
}

// Reusable scratch helpers outside loop (zero GC)
const _targetColor = new THREE.Color();
const _greyColor = new THREE.Color(0x555961);
const _pointer = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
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
  onStageReady,
}: AudioStage3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  // Store changing React props in refs so WebGLRenderer mounts ONCE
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
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const applyPixelRatio = () => {
      const q = propsRef.current.graphicsQuality;
      if (isSoftwareGl || q === 'low') {
        renderer.setPixelRatio(1);
      } else if (q === 'medium') {
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      } else {
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      }
    };
    applyPixelRatio();

    const width = container.clientWidth || 1280;
    const height = container.clientHeight || 720;
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('data-testid', 'syncbeat-3d-canvas');
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('Kết nối đồ họa 3D tạm gián đoạn. Đang chờ khôi phục...');
    };
    const onContextRestored = () => {
      setWebglError(null);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    const initialTheme = getStageTheme(propsRef.current.stageTheme);
    scene.background = new THREE.Color(initialTheme.bgHex);
    const fog = new THREE.FogExp2(initialTheme.fogHex, initialTheme.fogDensity);
    scene.fog = fog;

    // Mandatory studio environment map for realistic brushed metal & brass reflections
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 80);
    camera.position.set(0, 2.5, 8.2);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.72, -0.35);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 2.8;
    controls.maxDistance = 14.5;
    controls.maxPolarAngle = Math.PI * 0.475;
    controls.minPolarAngle = 0.22;
    controls.enablePan = false;
    controls.update();

    let desiredCamZ = 8.2;
    let cameraAutoAdjustActive = true;
    const onControlStart = () => {
      cameraAutoAdjustActive = false;
    };
    controls.addEventListener('start', onControlStart);

    // Lighting rig: Warm Key + Cool Hemisphere Fill + Acoustic Rim Backlight
    const hemiLight = new THREE.HemisphereLight(
      initialTheme.hemiSkyHex,
      initialTheme.hemiGroundHex,
      initialTheme.hemiIntensity,
    );
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(
      initialTheme.keyLightHex,
      initialTheme.keyLightIntensity,
    );
    keyLight.position.set(4.5, 7.5, 5.5);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -6.5;
    keyLight.shadow.camera.right = 6.5;
    keyLight.shadow.camera.top = 5.5;
    keyLight.shadow.camera.bottom = -4.5;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 22;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(
      initialTheme.rimLightHex,
      initialTheme.rimLightIntensity,
    );
    rimLight.position.set(-4.5, 4.2, -5.0);
    scene.add(rimLight);

    const fillAccentLight = new THREE.PointLight(initialTheme.accentHex, 1.8, 16, 1.5);
    fillAccentLight.position.set(0, 2.8, -1.8);
    scene.add(fillAccentLight);

    // Procedural PBR textures
    const textures: ProceduralTexturePack = createProceduralTextures(
      renderer.capabilities.getMaxAnisotropy(),
    );

    // Grounded architectural graphite studio floor
    const floorMat = new THREE.MeshStandardMaterial({
      color: initialTheme.floorHex,
      roughness: initialTheme.floorRoughness,
      roughnessMap: textures.floorRoughness,
      bumpMap: textures.floorBump,
      bumpScale: 0.015,
      metalness: initialTheme.floorMetalness,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(46, 46), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    floor.receiveShadow = true;
    scene.add(floor);

    // Subtle circular main stage deck (offset +0.02 to prevent Z-fighting with floor)
    const deckMat = new THREE.MeshStandardMaterial({
      color: initialTheme.plinthHex,
      roughness: 0.36,
      metalness: 0.32,
    });
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.45, 0.04, 64), deckMat);
    deck.position.y = -0.019;
    deck.receiveShadow = true;
    scene.add(deck);

    // Outer recessed architectural stage rim accent ring
    const stageRimMat = new THREE.MeshStandardMaterial({
      color: initialTheme.accentHex,
      emissive: new THREE.Color(initialTheme.accentHex),
      emissiveIntensity: 0.28,
      roughness: 0.28,
      metalness: 0.65,
    });
    const stageRim = new THREE.Mesh(new THREE.TorusGeometry(5.22, 0.016, 10, 96), stageRimMat);
    stageRim.rotation.x = Math.PI / 2;
    stageRim.position.y = 0.008;
    scene.add(stageRim);

    // Empty-stage subtle center guide ring (only visible when 0 speakers)
    const emptyGuideMat = new THREE.MeshStandardMaterial({
      color: initialTheme.accentHex,
      emissive: new THREE.Color(initialTheme.accentHex),
      emissiveIntensity: 0.3,
      roughness: 0.3,
      metalness: 0.5,
      transparent: true,
      opacity: 0.65,
    });
    const emptyGuideGroup = new THREE.Group();
    const outerGuide = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.012, 10, 64), emptyGuideMat);
    outerGuide.rotation.x = Math.PI / 2;
    outerGuide.position.y = 0.02;
    emptyGuideGroup.add(outerGuide);

    const innerGuide = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.008, 8, 48), emptyGuideMat);
    innerGuide.rotation.x = Math.PI / 2;
    innerGuide.position.y = 0.02;
    emptyGuideGroup.add(innerGuide);
    scene.add(emptyGuideGroup);

    // Back acoustic studio wall + Real-time LED Audio Waveform Backdrop
    const backWallMat = new THREE.MeshStandardMaterial({
      color: initialTheme.wallHex,
      roughness: 0.78,
      metalness: 0.14,
    });
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(16.5, 6.2, 0.4), backWallMat);
    backWall.position.set(0, 3.05, -3.55);
    backWall.receiveShadow = true;
    scene.add(backWall);

    // Acoustic vertical timber/slate slats along both sides of the backdrop via InstancedMesh
    const slatGeo = new THREE.BoxGeometry(0.08, 5.4, 0.12);
    const slatMat = new THREE.MeshStandardMaterial({
      color: 0x222630,
      roughness: 0.72,
      metalness: 0.12,
    });
    const slatCount = 32;
    const slats = new THREE.InstancedMesh(slatGeo, slatMat, slatCount);
    const _dummy = new THREE.Object3D();
    let idx = 0;
    for (let i = 0; i < slatCount; i++) {
      const side = i < slatCount / 2 ? -1 : 1;
      const localIdx = i < slatCount / 2 ? i : i - slatCount / 2;
      _dummy.position.set(side * (4.15 + localIdx * 0.24), 2.75, -3.32);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      slats.setMatrixAt(idx++, _dummy.matrix);
    }
    slats.instanceMatrix.needsUpdate = true;
    slats.computeBoundingSphere();
    scene.add(slats);

    // Real-time LED Visualizer Backdrop Screen (CanvasTexture)
    const ledCanvas = document.createElement('canvas');
    ledCanvas.width = 512;
    ledCanvas.height = 192;
    const ledCtx = ledCanvas.getContext('2d')!;
    const ledTexture = new THREE.CanvasTexture(ledCanvas);
    ledTexture.colorSpace = THREE.SRGBColorSpace;
    ledTexture.minFilter = THREE.LinearFilter;
    ledTexture.magFilter = THREE.LinearFilter;

    const screenFrameMat = new THREE.MeshStandardMaterial({
      color: 0x161920,
      roughness: 0.35,
      metalness: 0.75,
    });
    const screenFrame = new THREE.Mesh(new THREE.BoxGeometry(7.75, 2.45, 0.12), screenFrameMat);
    screenFrame.position.set(0, 2.02, -3.3);
    scene.add(screenFrame);

    const screenMat = new THREE.MeshBasicMaterial({
      map: ledTexture,
    });
    const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(7.45, 2.2), screenMat);
    screenMesh.position.set(0, 2.02, -3.225);
    scene.add(screenMesh);

    const drawLedScreen = (
      telemetry: VisualizerTelemetry,
      themeAccent: string,
      themeBg: string,
      hasSpeakers: boolean,
    ) => {
      ledCtx.fillStyle = themeBg;
      ledCtx.fillRect(0, 0, 512, 192);

      // Subtle architectural grid lines
      ledCtx.strokeStyle = 'rgba(255,255,255,0.045)';
      ledCtx.lineWidth = 1;
      for (let y = 32; y < 192; y += 32) {
        ledCtx.beginPath();
        ledCtx.moveTo(0, y);
        ledCtx.lineTo(512, y);
        ledCtx.stroke();
      }

      const centerY = 96;
      // Quiet clean baseline when silent (never fake dancing bars!)
      if (!telemetry.hasSignal) {
        ledCtx.strokeStyle = 'rgba(255,255,255,0.16)';
        ledCtx.lineWidth = 1.5;
        ledCtx.beginPath();
        ledCtx.moveTo(32, centerY);
        ledCtx.lineTo(480, centerY);
        ledCtx.stroke();

        // Subtle calm bar ticks reflecting zero level
        ledCtx.fillStyle = 'rgba(255,255,255,0.08)';
        for (let i = 0; i < 32; i++) {
          const x = 44 + i * 13.5;
          ledCtx.fillRect(x, centerY - 2, 7, 4);
        }

        if (!hasSpeakers) {
          ledCtx.fillStyle = 'rgba(255,255,255,0.28)';
          ledCtx.font = '600 13px "Outfit", sans-serif';
          ledCtx.textAlign = 'center';
          ledCtx.fillText('SYNCBEAT STAGE', 256, 152);
        }
      } else {
        // Real FFT Spectrum Mirror Bars with subtle gradient sheen
        const grad = ledCtx.createLinearGradient(0, 20, 0, 172);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.35, themeAccent);
        grad.addColorStop(0.65, themeAccent);
        grad.addColorStop(1, '#ffffff');
        ledCtx.fillStyle = grad;
        for (let i = 0; i < 32; i++) {
          const v = Math.min(1, telemetry.bins[i] * 1.15);
          const barH = Math.max(4, v * 132);
          const x = 44 + i * 13.5;
          ledCtx.globalAlpha = 0.28 + v * 0.72;
          ledCtx.fillRect(x, centerY - barH / 2, 8, barH);
        }
        ledCtx.globalAlpha = 1;

        // Real Time-Domain Oscilloscope Trace
        ledCtx.strokeStyle = '#ffffff';
        ledCtx.lineWidth = 2;
        ledCtx.beginPath();
        for (let i = 0; i < 64; i++) {
          const x = 32 + (i / 63) * 448;
          const y = centerY + telemetry.waveform[i] * 62;
          if (i === 0) ledCtx.moveTo(x, y);
          else ledCtx.lineTo(x, y);
        }
        ledCtx.stroke();
      }

      ledTexture.needsUpdate = true;
    };

    // Speaker rigs registry inside Three.js scene
    const rigs = new Map<string, { shapeId: string; rig: SpeakerRigHandles }>();
    const hitProxies: THREE.Object3D[] = [];

    const syncSceneSpeakers = (
      speakerList: SpeakerConfig[],
      plinthHex: number,
    ) => {
      const aliveIds = new Set(speakerList.map((s) => s.id));
      for (const [id, entry] of rigs.entries()) {
        if (!aliveIds.has(id)) {
          scene.remove(entry.rig.root);
          entry.rig.dispose();
          rigs.delete(id);
        }
      }

      hitProxies.length = 0;
      for (const sp of speakerList) {
        const existing = rigs.get(sp.id);
        if (existing && existing.shapeId !== sp.assetId) {
          scene.remove(existing.rig.root);
          existing.rig.dispose();
          rigs.delete(sp.id);
        }

        let entry = rigs.get(sp.id);
        if (!entry) {
          const rig = buildSpeakerRig(sp.assetId, sp.id, textures, plinthHex);
          rig.root.position.set(sp.stagePosition.x, 0, sp.stagePosition.z);
          rig.root.rotation.y = sp.stagePosition.rotationY;
          rig.root.scale.set(0.01, 0.01, 0.01); // smooth entrance scale-in
          scene.add(rig.root);
          entry = { shapeId: sp.assetId, rig };
          rigs.set(sp.id, entry);
        }
        hitProxies.push(entry.rig.hitProxy);
      }

      // Compute graceful framing distance when speaker count changes
      const count = speakerList.length;
      const targetZ =
        count === 0 ? 8.2 : count === 1 ? 6.4 : count === 2 ? 7.4 : count === 3 ? 8.5 : Math.min(11.4, 8.0 + count * 0.55);
      if (Math.abs(targetZ - desiredCamZ) > 0.05) {
        desiredCamZ = targetZ;
        cameraAutoAdjustActive = true;
      }

      emptyGuideGroup.visible = count === 0;
    };

    // Raycasting pointer click / hover (strictly on simplified proxy layer 1)
    let pointerDownX = 0;
    let pointerDownY = 0;
    let lastHoverCheck = 0;

    const handlePointerDown = (e: PointerEvent) => {
      pointerDownX = e.clientX;
      pointerDownY = e.clientY;
    };

    const handlePointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
      if (moved > 6) return; // orbit drag, not click

      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(hitProxies, false);
      if (hits.length > 0) {
        const sid = hits[0].object.userData.speakerId as string | undefined;
        if (sid) {
          propsRef.current.onSelectSpeaker(sid);
          return;
        }
      }
      propsRef.current.onSelectSpeaker(null);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 75) return;
      lastHoverCheck = now;

      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(hitProxies, false);
      renderer.domElement.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);

    const handleResize = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      applyPixelRatio();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    // Pre-compile shaders on real GPU only
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let lastFrameTime = performance.now();
    let lastLedDrawTime = 0;
    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;

      const {
        speakers: curSpeakers,
        selectedSpeakerId: selId,
        stageTheme: curThemeId,
        ecoPaused: isEco,
        measuringPaused: isMeasuring,
        sampleAudio: getAudio,
      } = propsRef.current;

      // In eco / tray-minimized mode, skip 3D rendering to save CPU/GPU for Audio Engine
      if (isEco || document.hidden) {
        frameId = window.setTimeout(tick, 350);
        return;
      }

      // During acoustic measurement, render calmly at low cadence (~6 fps) so audio thread keeps 100% priority
      if (isMeasuring) {
        controls.update();
        renderer.render(scene, camera);
        frameId = window.setTimeout(tick, 160);
        return;
      }

      const theme = getStageTheme(curThemeId);
      const dampAmt = 1 - Math.exp(-5.5 * dt);

      // Smoothly transition theme colors without restarting Audio Engine
      _targetColor.setHex(theme.bgHex);
      (scene.background as THREE.Color).lerp(_targetColor, dampAmt);
      fog.color.lerp(_targetColor, dampAmt);
      fog.density = THREE.MathUtils.damp(fog.density, theme.fogDensity, 5, dt);

      floorMat.color.lerp(_targetColor.setHex(theme.floorHex), dampAmt);
      floorMat.roughness = THREE.MathUtils.damp(floorMat.roughness, theme.floorRoughness, 5, dt);
      floorMat.metalness = THREE.MathUtils.damp(floorMat.metalness, theme.floorMetalness, 5, dt);
      deckMat.color.lerp(_targetColor.setHex(theme.plinthHex), dampAmt);
      backWallMat.color.lerp(_targetColor.setHex(theme.wallHex), dampAmt);
      keyLight.color.lerp(_targetColor.setHex(theme.keyLightHex), dampAmt);
      hemiLight.color.lerp(_targetColor.setHex(theme.hemiSkyHex), dampAmt);
      hemiLight.groundColor.lerp(_targetColor.setHex(theme.hemiGroundHex), dampAmt);
      hemiLight.intensity = THREE.MathUtils.damp(hemiLight.intensity, theme.hemiIntensity, 5, dt);
      rimLight.color.lerp(_targetColor.setHex(theme.rimLightHex), dampAmt);
      fillAccentLight.color.lerp(_targetColor.setHex(theme.accentHex), dampAmt);
      stageRimMat.color.lerp(_targetColor.setHex(theme.accentHex), dampAmt);
      stageRimMat.emissive.lerp(_targetColor.setHex(theme.accentHex), dampAmt);
      emptyGuideMat.color.lerp(_targetColor.setHex(theme.accentHex), dampAmt);
      emptyGuideMat.emissive.lerp(_targetColor.setHex(theme.accentHex), dampAmt);

      syncSceneSpeakers(curSpeakers, theme.plinthHex);

      // Sample REAL audio telemetry (zero fake random animation!)
      const { telemetry, speakerLevels } = getAudio();

      // Gentle reactive stage lighting strictly from real audio bass energy
      const bassBoost = telemetry.hasSignal ? telemetry.bass : 0;
      keyLight.intensity = theme.keyLightIntensity + bassBoost * 0.45;
      rimLight.intensity = theme.rimLightIntensity + bassBoost * 1.1;
      fillAccentLight.intensity = 1.6 + bassBoost * 2.2;
      stageRimMat.emissiveIntensity = 0.22 + bassBoost * 0.95;

      // Update speaker positions, real woofer excursion, and status colors
      for (const sp of curSpeakers) {
        const entry = rigs.get(sp.id);
        if (!entry) continue;
        const rig = entry.rig;

        // Smooth positional interpolation on stage
        rig.root.position.x = THREE.MathUtils.damp(rig.root.position.x, sp.stagePosition.x, 6.5, dt);
        rig.root.position.z = THREE.MathUtils.damp(rig.root.position.z, sp.stagePosition.z, 6.5, dt);
        rig.root.rotation.y = THREE.MathUtils.damp(rig.root.rotation.y, sp.stagePosition.rotationY, 6.5, dt);

        // Smooth entrance scale-in
        const targetScale = selId === sp.id ? 1.05 : 1.0;
        rig.root.scale.x = THREE.MathUtils.damp(rig.root.scale.x, targetScale, 8, dt);
        rig.root.scale.y = THREE.MathUtils.damp(rig.root.scale.y, targetScale, 8, dt);
        rig.root.scale.z = THREE.MathUtils.damp(rig.root.scale.z, targetScale, 8, dt);

        const isDisconnected = sp.status === 'DISCONNECTED' || sp.status === 'ERROR';
        const isMuted = sp.muted || sp.status === 'MUTED';
        const spLevel = isDisconnected || isMuted ? 0 : (speakerLevels[sp.id] ?? 0);

        // Grayscale / dimmed treatment for disconnected or muted speaker
        for (let i = 0; i < rig.bodyMaterials.length; i++) {
          const mat = rig.bodyMaterials[i];
          mat.color.lerp(isDisconnected ? _greyColor : rig.originalColors[i], dampAmt);
        }

        // Pedestal LED halo reflects selection + real per-speaker signal level
        const haloColor = isDisconnected
          ? 0xef4444
          : selId === sp.id
            ? 0xffffff
            : isMuted
              ? 0x4b5563
              : rig.accentHex;
        rig.pedestalRingMat.color.lerp(_targetColor.setHex(haloColor), dampAmt);
        rig.pedestalRingMat.emissive.lerp(_targetColor.setHex(haloColor), dampAmt);
        rig.pedestalRingMat.emissiveIntensity = isDisconnected
          ? 0.18
          : selId === sp.id
            ? 1.15
            : isMuted
              ? 0.08
              : 0.25 + spLevel * 1.4;

        // Per-speaker LEDs react strictly to real audio output level
        for (const lm of rig.ledMaterials) {
          lm.emissiveIntensity = isDisconnected || isMuted ? 0.05 : 0.28 + spLevel * 1.65;
        }

        // Physical woofer cone excursion driven by real bass energy * per-speaker level (disabled under reduced-motion)
        const punch =
          reducedMotion || isDisconnected || isMuted || !telemetry.hasSignal
            ? 0
            : telemetry.bass * Math.max(0.25, spLevel) * 0.055;
        for (let i = 0; i < rig.bassCones.length; i++) {
          const cone = rig.bassCones[i];
          const baseScale = rig.baseConeScales[i];
          const basePos = rig.baseConePositions[i];
          cone.scale.set(
            baseScale.x + punch * 0.85,
            baseScale.y + punch * 0.85,
            baseScale.z + punch * 1.6,
          );
          cone.position.z = basePos.z + punch * 0.25;
        }
      }

      // Smooth camera distance adjustment when speaker count changes
      if (cameraAutoAdjustActive) {
        camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamZ, 3.2, dt);
        if (Math.abs(camera.position.z - desiredCamZ) < 0.04) {
          cameraAutoAdjustActive = false;
        }
      }

      // Update LED backdrop canvas at ~20fps (crisp & low CPU)
      if (now - lastLedDrawTime > (isSoftwareGl ? 140 : 45)) {
        lastLedDrawTime = now;
        drawLedScreen(telemetry, theme.accentCss, theme.ledBgHex, curSpeakers.length > 0);
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    // Draw initial backdrop cleanly before starting loop
    drawLedScreen(
      propsRef.current.sampleAudio().telemetry,
      initialTheme.accentCss,
      initialTheme.ledBgHex,
      propsRef.current.speakers.length > 0,
    );
    propsRef.current.onStageReady?.();
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      for (const entry of rigs.values()) {
        scene.remove(entry.rig.root);
        entry.rig.dispose();
      }
      rigs.clear();

      textures.dispose();
      ledTexture.dispose();
      envTarget.dispose();
      slatGeo.dispose();
      slatMat.dispose();
      floor.geometry.dispose();
      floorMat.dispose();
      deck.geometry.dispose();
      deckMat.dispose();
      stageRim.geometry.dispose();
      stageRimMat.dispose();
      backWall.geometry.dispose();
      backWallMat.dispose();
      screenFrame.geometry.dispose();
      screenFrameMat.dispose();
      screenMesh.geometry.dispose();
      screenMat.dispose();
      renderer.dispose();
    };
  }, []);

  if (webglError) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#0B0D10] text-[#A1A6B0] px-6 text-center">
        <div className="max-w-md space-y-2">
          <h2 className="text-lg font-semibold text-[#F4F4F6] font-[var(--font-display)]">
            Sân khấu 3D tạm không khả dụng
          </h2>
          <p className="text-sm leading-relaxed">{webglError}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={mountRef}
      className="relative w-full h-full select-none"
      data-testid="audio-stage-mount"
      aria-label="Sân khấu loa 3D thời gian thực"
    />
  );
}
