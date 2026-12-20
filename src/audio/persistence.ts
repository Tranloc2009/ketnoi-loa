import type {
  FlacTrackMetadata,
  SpeakerConfig,
  SyncBeatPersistedState,
} from '../types/syncbeat';
import { createFlatEqConfig } from './parametricEq';
import { matchSpeakerAsset } from './speakerRegistry';

/**
 * Auto-migrate pre-v3.1 saved speakers whose real Windows device name is Sony SRS-XP500/XP700/XV
 * or Bose SoundLink Flex SE, but had legacy fallback assetIds (e.g. harman-dome / marshall-amp / sony-ult)
 * persisted in localStorage before the dedicated Blender 3D models existed.
 */
export function migratePersistedSpeakerAsset<
  T extends Pick<SpeakerConfig, 'name' | 'customName' | 'brand' | 'model' | 'assetId' | 'assetManualOverride'>,
>(sp: T): T {
  if (sp.assetManualOverride) return sp;
  const probe = `${sp.name || ''} ${sp.customName || ''} ${sp.brand || ''} ${sp.model || ''}`;
  const matched = matchSpeakerAsset(probe);
  if (
    (matched.assetId === 'sony-tower' || matched.assetId === 'bose-compact') &&
    sp.assetId !== matched.assetId
  ) {
    return {
      ...sp,
      assetId: matched.assetId,
      brand: matched.brand,
      model: matched.model,
    };
  }
  return sp;
}

const STORAGE_KEY = 'syncbeat_3d_state_v1';
const DB_NAME = 'syncbeat_flac_library_db';
const DB_VERSION = 1;
const STORE_TRACKS = 'tracks';
const STORE_BLOBS = 'blobs';

export const DEFAULT_PERSISTED_STATE: SyncBeatPersistedState = {
  sourceMode: 'youtube',
  audioMode: 'party',
  stageTheme: 'luxury-studio',
  graphicsQuality: 'auto',
  masterVolume: 0.85,
  masterMuted: false,
  speakers: [],
  activeProfileId: 'default-room',
  profiles: [
    {
      id: 'default-room',
      name: 'Mặc định',
      updatedAt: Date.now(),
      speakers: [],
      audioMode: 'party',
      stageTheme: 'luxury-studio',
      masterVolume: 0.85,
    },
  ],
  syncQuality: 'uncalibrated',
  lastCalibratedAt: null,
  repeatMode: 'off',
  shuffle: false,
  trayEcoHintDismissed: false,
  masterEq: createFlatEqConfig(),
  speakerEqMap: {},
  customEqPresets: [],
};

export function loadPersistedState(): SyncBeatPersistedState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PERSISTED_STATE;
    const parsed = JSON.parse(raw) as Partial<SyncBeatPersistedState>;
    const migratedSpeakers = Array.isArray(parsed.speakers)
      ? parsed.speakers.map(migratePersistedSpeakerAsset)
      : [];
    const migratedProfiles =
      Array.isArray(parsed.profiles) && parsed.profiles.length > 0
        ? parsed.profiles.map((prof) => ({
            ...prof,
            speakers: Array.isArray(prof.speakers)
              ? prof.speakers.map(migratePersistedSpeakerAsset)
              : [],
          }))
        : DEFAULT_PERSISTED_STATE.profiles;
    return {
      ...DEFAULT_PERSISTED_STATE,
      ...parsed,
      speakers: migratedSpeakers,
      profiles: migratedProfiles,
      masterEq:
        parsed.masterEq && Array.isArray(parsed.masterEq.bands)
          ? parsed.masterEq
          : createFlatEqConfig(),
      speakerEqMap:
        parsed.speakerEqMap && typeof parsed.speakerEqMap === 'object'
          ? parsed.speakerEqMap
          : {},
      customEqPresets: Array.isArray(parsed.customEqPresets)
        ? parsed.customEqPresets
        : [],
    };
  } catch {
    return DEFAULT_PERSISTED_STATE;
  }
}

export function savePersistedState(state: SyncBeatPersistedState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage quota exceeded or unavailable — non-fatal
  }
}

function openLibraryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB không khả dụng trên trình duyệt này.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Không thể mở thư viện cục bộ.'));
  });
}

export async function saveTrackToLibrary(
  meta: FlacTrackMetadata,
  blob: Blob,
): Promise<boolean> {
  try {
    const db = await openLibraryDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_TRACKS, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_TRACKS).put({ ...meta, isStoredLocally: true });
      tx.objectStore(STORE_BLOBS).put(blob, meta.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function loadLibraryTracks(): Promise<FlacTrackMetadata[]> {
  try {
    const db = await openLibraryDb();
    const rows = await new Promise<FlacTrackMetadata[]>((resolve, reject) => {
      const tx = db.transaction(STORE_TRACKS, 'readonly');
      const req = tx.objectStore(STORE_TRACKS).getAll();
      req.onsuccess = () => resolve((req.result as FlacTrackMetadata[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort((a, b) => a.addedAt - b.addedAt);
  } catch {
    return [];
  }
}

export async function loadTrackBlob(trackId: string): Promise<Blob | null> {
  try {
    const db = await openLibraryDb();
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(trackId);
      req.onsuccess = () => resolve((req.result as Blob) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return blob;
  } catch {
    return null;
  }
}

export async function deleteTrackFromLibrary(trackId: string): Promise<void> {
  try {
    const db = await openLibraryDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_TRACKS, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_TRACKS).delete(trackId);
      tx.objectStore(STORE_BLOBS).delete(trackId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal
  }
}
