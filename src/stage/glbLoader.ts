import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { SpeakerShapeId } from '../types/syncbeat';

export type LodLevel = 0 | 1 | 2;

/** Cache-busting version bumped whenever Blender exports fresh GLB production assets. */
export const BLENDER_ASSET_VERSION = '321';

const SPEAKER_LOD_PATHS: Partial<Record<SpeakerShapeId, Record<LodLevel, string>>> = {
  'sony-tower': {
    0: `/models/speakers/sony-xp500/sony-xp500-lod0.glb?v=${BLENDER_ASSET_VERSION}`,
    1: `/models/speakers/sony-xp500/sony-xp500-lod1.glb?v=${BLENDER_ASSET_VERSION}`,
    2: `/models/speakers/sony-xp500/sony-xp500-lod2.glb?v=${BLENDER_ASSET_VERSION}`,
  },
  'bose-compact': {
    0: `/models/speakers/bose-flex-se/bose-flex-se-lod0.glb?v=${BLENDER_ASSET_VERSION}`,
    1: `/models/speakers/bose-flex-se/bose-flex-se-lod1.glb?v=${BLENDER_ASSET_VERSION}`,
    2: `/models/speakers/bose-flex-se/bose-flex-se-lod2.glb?v=${BLENDER_ASSET_VERSION}`,
  },
};

export const STUDIO_GLB_URL = `/models/studio/syncbeat-studio.glb?v=${BLENDER_ASSET_VERSION}`;
export const PEDESTAL_GLB_URL = `/models/studio/speaker-pedestal.glb?v=${BLENDER_ASSET_VERSION}`;
export const LISTENING_ROOM_GLB_URL = `/models/environment/listening-room.glb?v=${BLENDER_ASSET_VERSION}`;

const loader = new GLTFLoader();
const templateCache = new Map<string, Promise<THREE.Group | null>>();

export function hasGlbForShape(shapeId: SpeakerShapeId): boolean {
  return Boolean(SPEAKER_LOD_PATHS[shapeId]);
}

export function getSpeakerGlbUrl(shapeId: SpeakerShapeId, lod: LodLevel = 0): string | null {
  return SPEAKER_LOD_PATHS[shapeId]?.[lod] ?? null;
}

function loadRawTemplate(
  url: string,
  normalizePivotToBottomCenter: boolean,
  onProgress?: (ratio: number) => void,
): Promise<THREE.Group | null> {
  let cached = templateCache.get(url);
  if (!cached) {
    cached = new Promise<THREE.Group | null>((resolve) => {
      loader.load(
        url,
        (gltf) => {
          const root = gltf.scene;
          root.updateMatrixWorld(true);
          if (normalizePivotToBottomCenter) {
            const box = new THREE.Box3().setFromObject(root);
            const center = new THREE.Vector3();
            box.getCenter(center);
            root.position.set(-center.x, -box.min.y, -center.z);
          }
          const wrapper = new THREE.Group();
          wrapper.add(root);
          resolve(wrapper);
        },
        (evt) => {
          if (evt.total > 0) {
            onProgress?.(Math.min(1, evt.loaded / evt.total));
          }
        },
        () => {
          // Drop failed cache entry so retry works if network/dev server momentarily restarted
          templateCache.delete(url);
          resolve(null);
        },
      );
    });
    templateCache.set(url, cached);
  } else {
    onProgress?.(1);
  }
  return cached;
}

export interface ClonedSpeakerGlb {
  group: THREE.Group;
  lod: LodLevel;
  ledMaterials: THREE.MeshStandardMaterial[];
  bodyMaterials: THREE.MeshStandardMaterial[];
  bassCones: THREE.Object3D[];
  originalColors: THREE.Color[];
  dispose: () => void;
}

/**
 * Clones a cached Blender-exported PBR GLB model at the requested LOD (0, 1, or 2)
 * with independent materials per instance so dimming/muting/LED color/RMS glow
 * on one speaker never mutates another instance.
 */
export async function loadClonedSpeakerGlb(
  shapeId: SpeakerShapeId,
  lod: LodLevel = 0,
  maxAnisotropy = 4,
  onProgress?: (ratio: number) => void,
): Promise<ClonedSpeakerGlb | null> {
  const url = getSpeakerGlbUrl(shapeId, lod);
  if (!url) return null;
  const template = await loadRawTemplate(url, true, onProgress);
  if (!template) return null;

  const clone = template.clone(true);
  const ledMaterials: THREE.MeshStandardMaterial[] = [];
  const bodyMaterials: THREE.MeshStandardMaterial[] = [];
  const bassCones: THREE.Object3D[] = [];
  const originalColors: THREE.Color[] = [];
  const clonedMaterials: THREE.Material[] = [];

  clone.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.userData.fromGlbCache = true;
    node.castShadow = true;
    node.receiveShadow = true;

    const name = (node.name || '').toLowerCase();
    if (name.includes('woofer')) {
      bassCones.push(node);
    }

    const srcMat = node.material;
    const matList = Array.isArray(srcMat) ? srcMat : [srcMat];
    const nextMats = matList.map((m) => {
      if (!(m instanceof THREE.MeshStandardMaterial)) return m;
      const mat = m.clone();
      clonedMaterials.push(mat);

      // Anti-moiré mipmap + anisotropic filtering on perforated steel grilles & woven nylon strap
      for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) {
        if (tex) {
          tex.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.needsUpdate = true;
        }
      }

      const matName = (mat.name || '').toLowerCase();
      // Keep Bose soft-touch matte silicone & ballistic nylon weave true deep charcoal under bright studio PMREM
      if (matName.includes('silicone')) {
        mat.color.setHex(0x181a1e);
        mat.roughness = 0.78;
        mat.metalness = 0.04;
        mat.envMapIntensity = 0.42;
      } else if (matName.includes('fabric')) {
        mat.color.multiplyScalar(0.68);
        mat.envMapIntensity = 0.50;
      }
      // Sony wrap-around perforated metal grille uses glTF alphaMode MASK (alphaTest = 0.45)
      if (name.includes('grille') && (matName.includes('sony') || mat.alphaTest > 0 || mat.transparent)) {
        mat.transparent = false;
        mat.alphaTest = 0.45;
        mat.side = THREE.DoubleSide;
        mat.depthWrite = true;
      }

      if (name.includes('led') || matName.includes('led')) {
        mat.emissiveIntensity = name.includes('status') ? 2.4 : 1.85;
        ledMaterials.push(mat);
      } else if (!name.includes('logo')) {
        bodyMaterials.push(mat);
        originalColors.push(mat.color.clone());
      }
      return mat;
    });

    node.material = Array.isArray(srcMat) ? nextMats : nextMats[0];
  });

  return {
    group: clone,
    lod,
    ledMaterials,
    bodyMaterials,
    bassCones,
    originalColors,
    dispose: () => {
      for (const m of clonedMaterials) m.dispose();
    },
  };
}

export interface ClonedGenericGlb {
  group: THREE.Group;
  materials: THREE.MeshStandardMaterial[];
  dispose: () => void;
}

/**
 * Loads a studio, pedestal, or modular listening-room GLB asset with independent cloned materials
 * and proper anisotropic filtering.
 */
export async function loadClonedSceneGlb(
  url: string,
  options?: { normalizeBottomCenter?: boolean; maxAnisotropy?: number; receiveShadow?: boolean; castShadow?: boolean },
): Promise<ClonedGenericGlb | null> {
  const template = await loadRawTemplate(url, options?.normalizeBottomCenter ?? false);
  if (!template) return null;

  const clone = template.clone(true);
  const materials: THREE.MeshStandardMaterial[] = [];
  const maxAniso = options?.maxAnisotropy ?? 4;

  clone.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.userData.fromGlbCache = true;
    node.receiveShadow = options?.receiveShadow ?? true;
    node.castShadow = options?.castShadow ?? true;

    const srcMat = node.material;
    const matList = Array.isArray(srcMat) ? srcMat : [srcMat];
    const nextMats = matList.map((m) => {
      if (!(m instanceof THREE.MeshStandardMaterial)) return m;
      const mat = m.clone();
      materials.push(mat);
      for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) {
        if (tex) {
          tex.anisotropy = Math.max(1, Math.min(8, maxAniso));
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.needsUpdate = true;
        }
      }
      return mat;
    });
    node.material = Array.isArray(srcMat) ? nextMats : nextMats[0];
  });

  return {
    group: clone,
    materials,
    dispose: () => {
      for (const m of materials) m.dispose();
    },
  };
}

/** Preload primary studio + speaker GLBs cleanly without blocking audio startup. */
export function preloadStudioAndSpeakers(lod: LodLevel = 0): Promise<void> {
  const urls = [
    STUDIO_GLB_URL,
    PEDESTAL_GLB_URL,
    SPEAKER_LOD_PATHS['sony-tower']?.[lod],
    SPEAKER_LOD_PATHS['bose-compact']?.[lod],
  ].filter((u): u is string => Boolean(u));
  return Promise.all(urls.map((u) => loadRawTemplate(u, u.includes('/speakers/')))).then(() => undefined);
}
