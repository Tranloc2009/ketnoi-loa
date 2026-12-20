import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { SpeakerShapeId } from '../types/syncbeat';

const GLB_PATHS: Partial<Record<SpeakerShapeId, string>> = {
  'sony-tower': '/models/sony-srs-xp500.glb',
  'bose-compact': '/models/bose-soundlink-flex-se.glb',
};

const loader = new GLTFLoader();
const templateCache = new Map<string, Promise<THREE.Group | null>>();

export function hasGlbForShape(shapeId: SpeakerShapeId): boolean {
  return Boolean(GLB_PATHS[shapeId]);
}

function loadTemplate(url: string): Promise<THREE.Group | null> {
  let cached = templateCache.get(url);
  if (!cached) {
    cached = new Promise<THREE.Group | null>((resolve) => {
      loader.load(
        url,
        (gltf) => {
          const root = gltf.scene;
          // Ensure bottom-center pivot strictly sits at y = 0 in meters
          root.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(root);
          const center = new THREE.Vector3();
          box.getCenter(center);
          root.position.set(-center.x, -box.min.y, -center.z);
          const wrapper = new THREE.Group();
          wrapper.add(root);
          resolve(wrapper);
        },
        undefined,
        () => {
          resolve(null);
        },
      );
    });
    templateCache.set(url, cached);
  }
  return cached;
}

export interface ClonedSpeakerGlb {
  group: THREE.Group;
  ledMaterials: THREE.MeshStandardMaterial[];
  bodyMaterials: THREE.MeshStandardMaterial[];
  originalColors: THREE.Color[];
  dispose: () => void;
}

/**
 * Clones a cached Blender-exported PBR GLB model with independent materials per instance
 * so dimming/muting/RMS glow on one speaker never mutates another instance.
 */
export async function loadClonedSpeakerGlb(
  shapeId: SpeakerShapeId,
  maxAnisotropy = 4,
): Promise<ClonedSpeakerGlb | null> {
  const url = GLB_PATHS[shapeId];
  if (!url) return null;
  const template = await loadTemplate(url);
  if (!template) return null;

  const clone = template.clone(true);
  const ledMaterials: THREE.MeshStandardMaterial[] = [];
  const bodyMaterials: THREE.MeshStandardMaterial[] = [];
  const originalColors: THREE.Color[] = [];
  const clonedMaterials: THREE.Material[] = [];

  clone.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = true;
    node.receiveShadow = true;

    const srcMat = node.material;
    if (Array.isArray(srcMat)) return;
    if (!(srcMat instanceof THREE.MeshStandardMaterial)) return;

    const mat = srcMat.clone();
    clonedMaterials.push(mat);
    node.material = mat;

    // Anti-moiré mipmap + anisotropic filtering on perforated grille & woven strap maps
    for (const tex of [mat.map, mat.normalMap, mat.roughnessMap]) {
      if (tex) {
        tex.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.needsUpdate = true;
      }
    }

    const name = (node.name || '').toLowerCase();
    const matName = (mat.name || '').toLowerCase();
    if (name.includes('led') || matName.includes('led')) {
      mat.emissiveIntensity = 1.6;
      ledMaterials.push(mat);
    } else if (!name.includes('logo')) {
      bodyMaterials.push(mat);
      originalColors.push(mat.color.clone());
    }
  });

  return {
    group: clone,
    ledMaterials,
    bodyMaterials,
    originalColors,
    dispose: () => {
      for (const m of clonedMaterials) m.dispose();
    },
  };
}
