import * as THREE from 'three';
import type { SpeakerShapeId } from '../types/syncbeat';
import type { ProceduralTexturePack } from './proceduralTextures';

export interface SpeakerRigHandles {
  root: THREE.Group;
  modelGroup: THREE.Group;
  pedestalRing: THREE.Mesh;
  pedestalRingMat: THREE.MeshStandardMaterial;
  hitProxy: THREE.Mesh;
  bassCones: THREE.Object3D[];
  ledMaterials: THREE.MeshStandardMaterial[];
  bodyMaterials: THREE.MeshStandardMaterial[];
  accentHex: number;
  baseConeScales: THREE.Vector3[];
  baseConePositions: THREE.Vector3[];
  originalColors: THREE.Color[];
  dispose: () => void;
}

function createRoundedBoxGeometry(
  w: number,
  h: number,
  d: number,
  r: number,
): THREE.ExtrudeGeometry {
  const hw = w / 2 - r;
  const hh = h / 2 - r;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh - r);
  shape.lineTo(hw, -hh - r);
  shape.quadraticCurveTo(hw + r, -hh - r, hw + r, -hh);
  shape.lineTo(hw + r, hh);
  shape.quadraticCurveTo(hw + r, hh + r, hw, hh + r);
  shape.lineTo(-hw, hh + r);
  shape.quadraticCurveTo(-hw - r, hh + r, -hw - r, hh);
  shape.lineTo(-hw - r, -hh);
  shape.quadraticCurveTo(-hw - r, -hh - r, -hw, -hh - r);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: d,
    bevelEnabled: true,
    bevelThickness: r * 0.45,
    bevelSize: r * 0.35,
    bevelSegments: 3,
    curveSegments: 6,
  });
  geo.center();
  return geo;
}

function buildPedestal(
  radius: number,
  height: number,
  accentHex: number,
  contactShadow: THREE.CanvasTexture,
  plinthHex: number,
): {
  pedestalGroup: THREE.Group;
  ring: THREE.Mesh;
  ringMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();

  // Soft radial contact shadow on stage floor (disjoint Y offset to avoid Z-fighting)
  const shadowMat = new THREE.MeshBasicMaterial({
    map: contactShadow,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
  });
  const shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(radius * 1.48, 32), shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.015;
  group.add(shadowDisc);

  // Main cylindrical plinth (bottom at y=0, top at y=height)
  const plinthMat = new THREE.MeshStandardMaterial({
    color: plinthHex,
    roughness: 0.55,
    metalness: 0.25,
  });
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.96, radius * 1.04, height, 36),
    plinthMat,
  );
  plinth.position.y = height / 2;
  plinth.receiveShadow = true;
  plinth.castShadow = true;
  group.add(plinth);

  // Machined metallic bevel cap
  const capMat = new THREE.MeshStandardMaterial({
    color: 0x303642,
    roughness: 0.28,
    metalness: 0.82,
  });
  const cap = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.92, radius * 0.96, 0.025, 36),
    capMat,
  );
  cap.position.y = height + 0.0125;
  cap.receiveShadow = true;
  group.add(cap);

  // Subtle acoustic level LED halo around plinth top edge
  const ringMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: new THREE.Color(accentHex),
    emissiveIntensity: 0.25,
    roughness: 0.3,
    metalness: 0.4,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.95, 0.012, 10, 48), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = height + 0.008;
  group.add(ring);

  return { pedestalGroup: group, ring, ringMat };
}

export function buildSpeakerRig(
  shapeId: SpeakerShapeId,
  speakerId: string,
  textures: ProceduralTexturePack,
  plinthHex: number,
): SpeakerRigHandles {
  const root = new THREE.Group();
  root.userData.speakerId = speakerId;

  const modelGroup = new THREE.Group();
  const bassCones: THREE.Object3D[] = [];
  const ledMaterials: THREE.MeshStandardMaterial[] = [];
  const bodyMaterials: THREE.MeshStandardMaterial[] = [];

  let accentHex = 0xe89a3c;
  let pedestalRadius = 0.82;
  const pedestalHeight = 0.24;

  if (shapeId === 'sony-tower') {
    accentHex = 0x5cc8e0;
    pedestalRadius = 0.82;

    const cabinetMat = new THREE.MeshStandardMaterial({
      color: 0x16191f,
      roughness: 0.65,
      metalness: 0.16,
    });
    const cabinet = new THREE.Mesh(createRoundedBoxGeometry(0.76, 1.52, 0.58, 0.065), cabinetMat);
    cabinet.position.set(0, 0.78, 0);
    cabinet.castShadow = true;
    cabinet.receiveShadow = true;
    modelGroup.add(cabinet);
    bodyMaterials.push(cabinetMat);

    const grilleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.fabricAlbedo,
      bumpMap: textures.fabricBump,
      bumpScale: 0.02,
      roughness: 0.5,
      metalness: 0.45,
    });
    const grille = new THREE.Mesh(new THREE.BoxGeometry(0.64, 1.32, 0.03), grilleMat);
    grille.position.set(0, 0.78, 0.31);
    modelGroup.add(grille);

    const ledMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.45,
      roughness: 0.25,
      metalness: 0.2,
    });
    ledMaterials.push(ledMat);

    // Dual subtle vertical edge light bars (XP500 style)
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.96, 0.02), ledMat);
      strip.position.set(side * 0.34, 0.78, 0.32);
      modelGroup.add(strip);
    }

    const coneMat = new THREE.MeshStandardMaterial({
      color: 0x111418,
      roughness: 0.36,
      metalness: 0.32,
    });
    for (const cy of [0.5, 1.02]) {
      const trim = new THREE.Mesh(
        new THREE.TorusGeometry(0.22, 0.016, 10, 32),
        new THREE.MeshStandardMaterial({ color: 0x3a4350, roughness: 0.32, metalness: 0.8 }),
      );
      trim.position.set(0, cy, 0.326);
      modelGroup.add(trim);

      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.205, 0.07, 28), coneMat);
      cone.rotation.x = Math.PI / 2;
      cone.position.set(0, cy, 0.305);
      modelGroup.add(cone);
      bassCones.push(cone);
    }

    // Recessed top carry handle
    const handle = new THREE.Mesh(
      createRoundedBoxGeometry(0.42, 0.055, 0.14, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x262c35, roughness: 0.4, metalness: 0.72 }),
    );
    handle.position.set(0, 1.56, -0.06);
    modelGroup.add(handle);
  } else if (shapeId === 'bose-compact') {
    accentHex = 0xd6d9df;
    pedestalRadius = 0.72;

    const shellMat = new THREE.MeshStandardMaterial({
      color: 0x272b33,
      roughness: 0.74,
      metalness: 0.12,
    });
    const body = new THREE.Mesh(createRoundedBoxGeometry(0.98, 0.4, 0.28, 0.08), shellMat);
    body.position.set(0, 0.24, 0);
    body.castShadow = true;
    body.receiveShadow = true;
    modelGroup.add(body);
    bodyMaterials.push(shellMat);

    // Powder-coated perforated front metal grille
    const grilleMat = new THREE.MeshStandardMaterial({
      color: 0xd0d4dc,
      map: textures.fabricAlbedo,
      bumpMap: textures.fabricBump,
      bumpScale: 0.014,
      roughness: 0.38,
      metalness: 0.72,
    });
    const grille = new THREE.Mesh(createRoundedBoxGeometry(0.88, 0.3, 0.03, 0.05), grilleMat);
    grille.position.set(0, 0.24, 0.158);
    modelGroup.add(grille);

    const ledMat = new THREE.MeshStandardMaterial({
      color: 0xf4f4f6,
      emissive: new THREE.Color(0xe89a3c),
      emissiveIntensity: 0.25,
      roughness: 0.3,
      metalness: 0.2,
    });
    ledMaterials.push(ledMat);

    // Small center indicator LED + subtle passive diaphragm proxy
    const dot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.016, 0.016), ledMat);
    dot.position.set(0, 0.455, 0.04);
    modelGroup.add(dot);
    const centerBar = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.045, 0.022), shellMat);
    centerBar.position.set(0, 0.24, 0.175);
    modelGroup.add(centerBar);
    bassCones.push(centerBar);

    // Side utility fabric strap loop
    const loop = new THREE.Mesh(
      new THREE.TorusGeometry(0.06, 0.012, 8, 20),
      new THREE.MeshStandardMaterial({ color: 0x3a3f4a, roughness: 0.85, metalness: 0.08 }),
    );
    loop.position.set(0.54, 0.26, 0);
    loop.rotation.y = Math.PI / 2;
    modelGroup.add(loop);
  } else if (shapeId === 'jbl-cylindrical') {
    accentHex = 0xf06a35;
    pedestalRadius = 0.84;

    // Rubberized angled stabilizer base
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x16181c,
      roughness: 0.86,
      metalness: 0.06,
    });
    const base = new THREE.Mesh(createRoundedBoxGeometry(0.95, 0.1, 0.44, 0.03), baseMat);
    base.position.set(0, 0.06, 0);
    base.castShadow = true;
    modelGroup.add(base);

    // Woven acoustic fabric cylindrical hull
    const fabricMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.fabricAlbedo,
      bumpMap: textures.fabricBump,
      bumpScale: 0.018,
      roughness: 0.82,
      metalness: 0.08,
    });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.3, 1.18, 36), fabricMat);
    body.rotation.z = Math.PI / 2;
    body.position.set(0, 0.38, 0);
    body.castShadow = true;
    body.receiveShadow = true;
    modelGroup.add(body);
    bodyMaterials.push(fabricMat);

    // Two brushed anodized end trim rings + pumping passive bass radiators
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x262a31,
      roughness: 0.3,
      metalness: 0.85,
    });
    const radiatorMat = new THREE.MeshStandardMaterial({
      color: 0x1f2228,
      roughness: 0.45,
      metalness: 0.55,
    });
    const badgeEmissiveMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.4,
      roughness: 0.35,
      metalness: 0.3,
    });
    ledMaterials.push(badgeEmissiveMat);

    for (const side of [-1, 1]) {
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.285, 0.035, 12, 32), trimMat);
      collar.rotation.y = Math.PI / 2;
      collar.position.set(side * 0.59, 0.38, 0);
      modelGroup.add(collar);

      const radiator = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.25, 0.05, 28), radiatorMat);
      radiator.rotation.z = Math.PI / 2;
      radiator.position.set(side * 0.61, 0.38, 0);
      modelGroup.add(radiator);
      bassCones.push(radiator);

      const accentCap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 20), badgeEmissiveMat);
      accentCap.rotation.z = Math.PI / 2;
      accentCap.position.set(side * 0.618, 0.38, 0);
      modelGroup.add(accentCap);
      bassCones.push(accentCap);
    }

    // Front emblem plate + top silicone control buttons
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.03), badgeEmissiveMat);
    plate.position.set(0, 0.39, 0.32);
    modelGroup.add(plate);

    const btnStrip = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.025, 0.09), baseMat);
    btnStrip.position.set(0, 0.695, 0.02);
    modelGroup.add(btnStrip);

    // Subtle front bottom status LED strip
    const ledStrip = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.018, 0.02), badgeEmissiveMat);
    ledStrip.position.set(0, 0.12, 0.22);
    modelGroup.add(ledStrip);
  } else if (shapeId === 'jbl-partybox') {
    accentHex = 0xf59e0b;
    pedestalRadius = 0.78;

    const cabinetMat = new THREE.MeshStandardMaterial({
      color: 0x191b20,
      roughness: 0.62,
      metalness: 0.16,
    });
    const cabinet = new THREE.Mesh(createRoundedBoxGeometry(0.76, 1.48, 0.62, 0.06), cabinetMat);
    cabinet.position.set(0, 0.78, 0);
    cabinet.castShadow = true;
    cabinet.receiveShadow = true;
    modelGroup.add(cabinet);
    bodyMaterials.push(cabinetMat);

    // Front metal perforated grille recess
    const grilleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.fabricAlbedo,
      bumpMap: textures.fabricBump,
      bumpScale: 0.02,
      roughness: 0.4,
      metalness: 0.68,
    });
    const grille = new THREE.Mesh(new THREE.BoxGeometry(0.66, 1.32, 0.03), grilleMat);
    grille.position.set(0, 0.79, 0.325);
    modelGroup.add(grille);

    const ledMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.55,
      roughness: 0.2,
      metalness: 0.25,
    });
    ledMaterials.push(ledMat);

    const coneMat = new THREE.MeshStandardMaterial({
      color: 0x121418,
      roughness: 0.38,
      metalness: 0.32,
    });

    // Dual illuminated woofer rings + deep cones
    for (const cy of [0.49, 1.06]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.022, 12, 36), ledMat);
      ring.position.set(0, cy, 0.342);
      modelGroup.add(ring);

      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.22, 0.09, 28), coneMat);
      cone.rotation.x = Math.PI / 2;
      cone.position.set(0, cy, 0.31);
      modelGroup.add(cone);
      bassCones.push(cone);
    }

    // Rubberized feet
    const footMat = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.9, metalness: 0 });
    for (const fx of [-0.28, 0.28]) {
      for (const fz of [-0.2, 0.2]) {
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.05, 16), footMat);
        foot.position.set(fx, 0.025, fz);
        modelGroup.add(foot);
      }
    }

    // Angled top carry handle bar
    const handle = new THREE.Mesh(
      createRoundedBoxGeometry(0.46, 0.06, 0.14, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.35, metalness: 0.78 }),
    );
    handle.position.set(0, 1.54, -0.14);
    modelGroup.add(handle);
  } else if (shapeId === 'marshall-amp') {
    accentHex = 0xd4a853;
    pedestalRadius = 0.88;

    // Pebbled leatherette cabinet
    const leatherMat = new THREE.MeshStandardMaterial({
      color: 0x1e1d1c,
      bumpMap: textures.leatherBump,
      bumpScale: 0.025,
      roughness: 0.72,
      metalness: 0.06,
    });
    const cabinet = new THREE.Mesh(createRoundedBoxGeometry(1.22, 0.72, 0.56, 0.05), leatherMat);
    cabinet.position.set(0, 0.4, 0);
    cabinet.castShadow = true;
    cabinet.receiveShadow = true;
    modelGroup.add(cabinet);
    bodyMaterials.push(leatherMat);

    // Classic salt-and-pepper woven front grille (proud of extruded bevel at z=0.3025)
    const grilleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.marshallGrille,
      bumpMap: textures.fabricBump,
      bumpScale: 0.018,
      roughness: 0.84,
      metalness: 0.14,
    });
    const grille = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.54, 0.022), grilleMat);
    grille.position.set(0, 0.38, 0.308);
    modelGroup.add(grille);

    // Brushed brass perimeter trim + bottom signature bar
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xd4a853,
      roughness: 0.24,
      metalness: 0.92,
    });
    const bottomStrip = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.046, 0.03), brassMat);
    bottomStrip.position.set(0, 0.115, 0.314);
    modelGroup.add(bottomStrip);

    // Brass badge emblem centered on grille
    const emblem = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.068, 0.024), brassMat);
    emblem.position.set(0, 0.39, 0.325);
    modelGroup.add(emblem);
    bassCones.push(emblem);

    // Top recessed brushed brass control panel + 3 knurled knobs
    const topPanel = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.028, 0.24), brassMat);
    topPanel.position.set(0, 0.785, 0.03);
    modelGroup.add(topPanel);

    const knobMat = new THREE.MeshStandardMaterial({
      color: 0x262421,
      roughness: 0.32,
      metalness: 0.78,
    });
    for (const kx of [-0.24, 0, 0.24]) {
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.06, 20), knobMat);
      knob.position.set(kx, 0.825, 0.03);
      knob.castShadow = true;
      modelGroup.add(knob);

      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.012, 20), brassMat);
      cap.position.set(kx, 0.857, 0.03);
      modelGroup.add(cap);
    }

    // Warm amber power indicator LED
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 0.55,
      roughness: 0.2,
      metalness: 0.1,
    });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 12), ledMat);
    led.position.set(0.4, 0.8, 0.06);
    modelGroup.add(led);
    ledMaterials.push(ledMat);

    // Subtle internal rubber feet
    const footMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9, metalness: 0 });
    for (const fx of [-0.46, 0.46]) {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.38), footMat);
      foot.position.set(fx, 0.02, 0);
      modelGroup.add(foot);
    }
  } else if (shapeId === 'sony-ult') {
    accentHex = 0x5cc8e0;
    pedestalRadius = 0.84;

    // Rugged matte chamfered octagonal body
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x20252d,
      bumpMap: textures.fabricBump,
      bumpScale: 0.016,
      roughness: 0.68,
      metalness: 0.18,
    });
    const mainBody = new THREE.Mesh(createRoundedBoxGeometry(1.12, 0.56, 0.54, 0.09), bodyMat);
    mainBody.position.set(0, 0.34, 0);
    mainBody.castShadow = true;
    mainBody.receiveShadow = true;
    modelGroup.add(mainBody);
    bodyMaterials.push(bodyMat);

    // Protective rubber end bumpers
    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x15181d,
      roughness: 0.88,
      metalness: 0.04,
    });
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 0.08, 8), rubberMat);
      cap.rotation.z = Math.PI / 2;
      cap.position.set(side * 0.56, 0.34, 0);
      modelGroup.add(cap);

      const passive = new THREE.Mesh(
        new THREE.CylinderGeometry(0.16, 0.18, 0.05, 24),
        new THREE.MeshStandardMaterial({ color: 0x28303b, roughness: 0.35, metalness: 0.72 }),
      );
      passive.rotation.z = Math.PI / 2;
      passive.position.set(side * 0.6, 0.34, 0);
      modelGroup.add(passive);
      bassCones.push(passive);
    }

    // Glowing contour LED bar driven by live speaker audio output (proud of bevel at z=0.3105)
    const ledMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.5,
      roughness: 0.22,
      metalness: 0.1,
    });
    ledMaterials.push(ledMat);

    const frontBar = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.024, 0.022), ledMat);
    frontBar.position.set(0, 0.52, 0.322);
    modelGroup.add(frontBar);

    const bottomBar = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.024, 0.022), ledMat);
    bottomBar.position.set(0, 0.16, 0.322);
    modelGroup.add(bottomBar);

    // Dual front recessed woofer rings & metallic dust caps
    const wooferRingMat = new THREE.MeshStandardMaterial({
      color: 0x3b4452,
      roughness: 0.32,
      metalness: 0.78,
    });
    const wooferMat = new THREE.MeshStandardMaterial({
      color: 0x16191f,
      roughness: 0.42,
      metalness: 0.45,
    });
    for (const wx of [-0.27, 0.27]) {
      const trim = new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.014, 10, 28), wooferRingMat);
      trim.position.set(wx, 0.34, 0.322);
      modelGroup.add(trim);

      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.135, 0.045, 22), wooferMat);
      cone.rotation.x = Math.PI / 2;
      cone.position.set(wx, 0.34, 0.325);
      modelGroup.add(cone);
      bassCones.push(cone);
    }

    // Sculpted ULT accent button on top
    const ultBtn = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.032, 0.09), ledMat);
    ultBtn.position.set(0, 0.665, 0.04);
    modelGroup.add(ultBtn);
  } else if (shapeId === 'harman-dome') {
    accentHex = 0xe5e7eb;
    pedestalRadius = 0.78;

    // Brushed aluminum circular handle ring base
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0xaab0ba,
      roughness: 0.22,
      metalness: 0.92,
    });
    const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.042, 16, 48), metalMat);
    outerRing.position.set(0, 0.58, -0.02);
    outerRing.castShadow = true;
    modelGroup.add(outerRing);

    // Sculptural tilted woven acoustic dish
    const fabricMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.fabricAlbedo,
      bumpMap: textures.fabricBump,
      bumpScale: 0.015,
      roughness: 0.85,
      metalness: 0.08,
    });
    const dish = new THREE.Mesh(new THREE.SphereGeometry(0.46, 32, 24), fabricMat);
    dish.scale.set(1.0, 1.0, 0.52);
    dish.position.set(0, 0.56, 0.02);
    dish.rotation.x = -0.16;
    dish.castShadow = true;
    modelGroup.add(dish);
    bodyMaterials.push(fabricMat);

    const innerGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0xdbeafe),
      emissiveIntensity: 0.35,
      roughness: 0.25,
      metalness: 0.1,
    });
    ledMaterials.push(innerGlowMat);

    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.012, 10, 32), innerGlowMat);
    halo.position.set(0, 0.58, 0.25);
    halo.rotation.x = -0.16;
    modelGroup.add(halo);
    bassCones.push(halo);

    // Angled rear aluminum leg
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.04, 0.42, 16), metalMat);
    foot.position.set(0, 0.2, -0.22);
    foot.rotation.x = 0.55;
    modelGroup.add(foot);
  } else {
    // studio-monitor — Walnut & graphite reference bookshelf speaker
    accentHex = 0xe89a3c;
    pedestalRadius = 0.72;

    const walnutMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.walnutAlbedo,
      roughness: 0.48,
      metalness: 0.08,
    });
    const cabinet = new THREE.Mesh(createRoundedBoxGeometry(0.76, 1.18, 0.68, 0.035), walnutMat);
    cabinet.position.set(0, 0.61, 0);
    cabinet.castShadow = true;
    cabinet.receiveShadow = true;
    modelGroup.add(cabinet);
    bodyMaterials.push(walnutMat);

    // Matte obsidian front acoustic baffle
    const baffleMat = new THREE.MeshStandardMaterial({
      color: 0x16191e,
      roughness: 0.64,
      metalness: 0.18,
    });
    const baffle = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.1, 0.04), baffleMat);
    baffle.position.set(0, 0.61, 0.34);
    modelGroup.add(baffle);

    // Brushed metallic woofer trim & Kevlar-amber cone
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x8b929e,
      roughness: 0.26,
      metalness: 0.88,
    });
    const wooferRing = new THREE.Mesh(new THREE.TorusGeometry(0.225, 0.018, 12, 36), trimMat);
    wooferRing.position.set(0, 0.44, 0.365);
    modelGroup.add(wooferRing);

    const wooferCone = new THREE.Mesh(
      new THREE.CylinderGeometry(0.065, 0.21, 0.08, 28),
      new THREE.MeshStandardMaterial({ color: 0xc27b2b, roughness: 0.52, metalness: 0.15 }),
    );
    wooferCone.rotation.x = Math.PI / 2;
    wooferCone.position.set(0, 0.44, 0.33);
    modelGroup.add(wooferCone);
    bassCones.push(wooferCone);

    // Waveguide silk-dome tweeter
    const tweeterRing = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.015, 10, 28), trimMat);
    tweeterRing.position.set(0, 0.92, 0.365);
    modelGroup.add(tweeterRing);

    const tweeterDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.072, 20, 14),
      new THREE.MeshStandardMaterial({ color: 0x1a1d24, roughness: 0.28, metalness: 0.25 }),
    );
    tweeterDome.scale.set(1, 1, 0.45);
    tweeterDome.position.set(0, 0.92, 0.355);
    modelGroup.add(tweeterDome);

    const ledMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.45,
      roughness: 0.2,
      metalness: 0.1,
    });
    ledMaterials.push(ledMat);
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.016, 0.012), ledMat);
    led.position.set(0, 0.13, 0.368);
    modelGroup.add(led);
  }

  // Ground pedestal at y = 0, sit speaker flush on top of pedestal cap
  const { pedestalGroup, ring, ringMat } = buildPedestal(
    pedestalRadius,
    pedestalHeight,
    accentHex,
    textures.contactShadow,
    plinthHex,
  );
  root.add(pedestalGroup);

  modelGroup.position.y = pedestalHeight + 0.025;
  root.add(modelGroup);

  // Invisible simplified proxy collider on layer 1 for fast raycasting
  const boxHeight = shapeId === 'jbl-partybox' || shapeId === 'sony-tower' ? 1.85 : shapeId === 'bose-compact' ? 0.92 : shapeId === 'studio-monitor' || shapeId === 'harman-dome' ? 1.48 : 1.15;
  const hitProxy = new THREE.Mesh(
    new THREE.BoxGeometry(1.38, boxHeight, 1.1),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitProxy.position.y = boxHeight / 2;
  hitProxy.layers.set(1);
  hitProxy.userData.speakerId = speakerId;
  root.add(hitProxy);

  const baseConeScales = bassCones.map((c) => c.scale.clone());
  const baseConePositions = bassCones.map((c) => c.position.clone());
  const originalColors = bodyMaterials.map((m) => m.color.clone());

  const dispose = () => {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m?.dispose());
      }
    });
  };

  return {
    root,
    modelGroup,
    pedestalRing: ring,
    pedestalRingMat: ringMat,
    hitProxy,
    bassCones,
    ledMaterials,
    bodyMaterials,
    accentHex,
    baseConeScales,
    baseConePositions,
    originalColors,
    dispose,
  };
}
