import { getLocalStudySettings, type LocalStudySettings } from "@deephaus/local-db";
import { DEFAULT_DAY_START_HOUR, startOfNextStudyDay } from "@deephaus/scheduling";
import { studyNow } from "@deephaus/shared";
import { loadStoredSession } from "./auth-session";
import {
  ensurePowerSyncAccountReady,
  getPowerSync,
  hasPowerSyncSyncedOnce,
  offlineEnabled,
} from "./powersync";

/**
 * The study defaults as this device last synced them. Null when the replica
 * has nothing to offer: no offline mode, signed out, or never fully synced
 * (an empty replica would answer with factory defaults).
 */
export async function readLocalStudySettings(): Promise<LocalStudySettings | null> {
  if (!offlineEnabled) return null;
  const session = await loadStoredSession();
  const userId = session?.user.id;
  if (!userId) return null;
  await ensurePowerSyncAccountReady(userId);
  if (!hasPowerSyncSyncedOnce()) return null;
  return getLocalStudySettings(getPowerSync());
}

/**
 * When the current study day ends, by the saved day start hour and timezone
 * (4 AM on this device's clock until they have synced).
 */
export async function nextStudyDayStart(): Promise<Date> {
  const local = await readLocalStudySettings().catch(() => null);
  return startOfNextStudyDay(
    studyNow(),
    local?.day_start_hour ?? DEFAULT_DAY_START_HOUR,
    local?.timezone ?? null,
  );
}
