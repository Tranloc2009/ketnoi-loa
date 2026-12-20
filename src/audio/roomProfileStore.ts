/**
 * SYNCBEAT 3D v3.0 — Versioned Room Profile Persistence & Safe v2.3 Migration.
 *
 * Keys:
 *   - v3.0: syncbeat:room:v3:<sortedEndpointIds>
 *   - legacy v2.3: syncbeat:ear:v1:<sortedEndpointIds> (backed up before migrating, never deleted!)
 *   - backup: syncbeat:ear:v1:backup:<sortedEndpointIds>
 *
 * Never stores API keys, audio, video, or local file paths.
 */

import type { ParametricEqConfig } from './parametricEq';
import type { RoomProfileV3 } from './v3DspPlanner';
import type { NativeV3DspPayload } from './nativeBridge';

export function makePairIdKey(endpointA: string, endpointB: string): string {
  return JSON.stringify([endpointA, endpointB].sort());
}

export function roomProfileKey(endpointA: string, endpointB: string): string {
  return 'syncbeat:room:v3:' + makePairIdKey(endpointA, endpointB);
}

export function roomProfileRollbackKey(endpointA: string, endpointB: string): string {
  return 'syncbeat:room:v3:prev:' + makePairIdKey(endpointA, endpointB);
}

export function legacyEarKey(endpointA: string, endpointB: string): string {
  return 'syncbeat:ear:v1:' + makePairIdKey(endpointA, endpointB);
}

export function legacyBackupKey(endpointA: string, endpointB: string): string {
  return 'syncbeat:ear:v1:backup:' + makePairIdKey(endpointA, endpointB);
}

export function computeManualEqFingerprint(
  masterEq: ParametricEqConfig,
  speakerEqA?: ParametricEqConfig,
  speakerEqB?: ParametricEqConfig,
): string {
  const summarize = (cfg?: ParametricEqConfig) => {
    if (!cfg || cfg.bypass) return 'bypass';
    const active = cfg.bands
      .filter((b) => b.enabled)
      .map((b) => `${b.type}:${Math.round(b.frequency)}:${b.gainDb.toFixed(1)}:${b.q.toFixed(2)}`)
      .sort()
      .join(',');
    return `${cfg.preampDb.toFixed(1)}|${active}`;
  };
  return [summarize(masterEq), summarize(speakerEqA), summarize(speakerEqB)].join('||');
}

export function buildNativeV3DspPayload(profile: RoomProfileV3, revision = Date.now()): NativeV3DspPayload {
  return {
    master: {
      roomEq: profile.roomEq,
      roomEqBypass: profile.layerBypass.roomEq || profile.roomEq.bypass,
      bassPlan: {
        mode: profile.bassPlan.mode,
        bassOwnerEndpointId: profile.bassPlan.bassOwnerEndpointId,
        cutoffHz: profile.bassPlan.cutoffHz,
        shelfCutDb: profile.bassPlan.shelfCutDb,
        filterType: profile.bassPlan.filterType,
        monoBassFold: profile.bassPlan.monoBassFold,
        bypass: profile.layerBypass.bass || profile.bassPlan.bypass,
      },
      revision,
    },
    speakers: {
      [profile.endpointA]: {
        trimDb: profile.levelTrim.trimADb,
        trimBypass: profile.layerBypass.trim || !profile.levelTrim.reliable,
        autoEq: profile.autoEqA,
        autoEqBypass: profile.layerBypass.autoEq || profile.autoEqA.bypass,
      },
      [profile.endpointB]: {
        trimDb: profile.levelTrim.trimBDb,
        trimBypass: profile.layerBypass.trim || !profile.levelTrim.reliable,
        autoEq: profile.autoEqB,
        autoEqBypass: profile.layerBypass.autoEq || profile.autoEqB.bypass,
      },
    },
  };
}

export function saveRoomProfileV3(profile: RoomProfileV3, storage: Storage = window.localStorage): void {
  const key = roomProfileKey(profile.endpointA, profile.endpointB);
  const prevKey = roomProfileRollbackKey(profile.endpointA, profile.endpointB);
  const existing = storage.getItem(key);
  if (existing) {
    storage.setItem(prevKey, existing);
  }
  storage.setItem(key, JSON.stringify({ ...profile, schemaVersion: 3 }));
}

export function loadPreviousRoomProfileV3(
  endpointA: string,
  endpointB: string,
  storage: Storage = window.localStorage,
): RoomProfileV3 | null {
  try {
    const raw = storage.getItem(roomProfileRollbackKey(endpointA, endpointB));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RoomProfileV3;
    return parsed && parsed.schemaVersion === 3 ? parsed : null;
  } catch {
    return null;
  }
}

export interface LoadRoomProfileResult {
  profile: RoomProfileV3 | null;
  legacyDelays: Record<string, number> | null;
  migratedBackupCreated: boolean;
  needsRecheckReason: string | null;
}

export function loadRoomProfileOrMigrateLegacy(params: {
  endpointA: string;
  endpointB: string;
  currentSrA?: number;
  currentSrB?: number;
  currentManualFingerprint?: string;
  currentVolumes?: Record<string, number>;
  storage?: Storage;
}): LoadRoomProfileResult {
  const storage = params.storage ?? window.localStorage;
  const v3Key = roomProfileKey(params.endpointA, params.endpointB);
  const oldKey = legacyEarKey(params.endpointA, params.endpointB);
  const backupKey = legacyBackupKey(params.endpointA, params.endpointB);

  try {
    const rawV3 = storage.getItem(v3Key);
    if (rawV3) {
      const parsed = JSON.parse(rawV3) as RoomProfileV3;
      if (parsed && parsed.schemaVersion === 3 && parsed.endpointA && parsed.endpointB) {
        let needsRecheckReason: string | null = null;
        if (
          (params.currentSrA && parsed.sampleRateA && params.currentSrA !== parsed.sampleRateA) ||
          (params.currentSrB && parsed.sampleRateB && params.currentSrB !== parsed.sampleRateB)
        ) {
          needsRecheckReason = 'Tần số lấy mẫu thiết bị đã thay đổi. Nên đo nhanh lại.';
        } else if (
          params.currentManualFingerprint &&
          parsed.manualBaselineFingerprint &&
          params.currentManualFingerprint !== parsed.manualBaselineFingerprint
        ) {
          needsRecheckReason = 'EQ thủ công đã đổi so với lần đo trước. Có thể cần đo lại.';
        } else if (params.currentVolumes && parsed.referenceVolumes) {
          const moved = [params.endpointA, params.endpointB].some(
            (id) =>
              typeof params.currentVolumes![id] === 'number' &&
              typeof parsed.referenceVolumes[id] === 'number' &&
              Math.abs(params.currentVolumes![id] - parsed.referenceVolumes[id]) > 0.12,
          );
          if (moved) needsRecheckReason = 'Âm lượng loa đã thay đổi > 12%. Nên kiểm tra nhanh.';
        }
        return {
          profile: needsRecheckReason ? { ...parsed, verification: 'recheck' } : parsed,
          legacyDelays: null,
          migratedBackupCreated: false,
          needsRecheckReason,
        };
      }
    }

    const rawLegacy = storage.getItem(oldKey);
    if (rawLegacy) {
      const saved = JSON.parse(rawLegacy) as Record<string, number>;
      const valid = [params.endpointA, params.endpointB].every(
        (id) => Number.isFinite(saved[id]) && saved[id] >= 0 && saved[id] <= 300,
      );
      if (valid) {
        let migratedBackupCreated = false;
        if (!storage.getItem(backupKey)) {
          storage.setItem(backupKey, rawLegacy);
          migratedBackupCreated = true;
        }
        return {
          profile: null,
          legacyDelays: saved,
          migratedBackupCreated,
          needsRecheckReason: null,
        };
      }
    }
  } catch {
    // Corrupted JSON falls back cleanly without blocking playback
  }
  return { profile: null, legacyDelays: null, migratedBackupCreated: false, needsRecheckReason: null };
}
