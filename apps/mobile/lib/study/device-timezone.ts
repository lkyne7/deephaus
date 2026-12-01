import AsyncStorage from "@react-native-async-storage/async-storage";
import type { UpdateFsrsSettingsBody } from "@deephaus/api-client";
import { useEffect } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

/** Accounts already asked about this launch. */
const asked = new Set<string>();

function deviceTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Gives a student with no saved timezone this phone's. Study days (the
 * new-card limit, "reviewed today", the streak, the heatmap) are counted in
 * the saved timezone. Without one the server falls back to UTC while the
 * phone's own replica uses the device's zone, so the two disagreed about when
 * the day turns over, and the timezone was only ever saved with Study
 * settings. A saved timezone is never replaced; once there is one this phone
 * stops asking.
 */
export async function saveDeviceTimezoneIfMissing(userId: string): Promise<void> {
  if (asked.has(userId)) return;
  const timezone = deviceTimeZone();
  if (!timezone) return;
  asked.add(userId);
  const storageKey = `deephaus:study-timezone-saved:${userId}`;
  try {
    if (await AsyncStorage.getItem(storageKey)) return;
    // Read first: every save holds review writes on the server until the
    // replica's next checkpoint, and a save that changes nothing brings none.
    const settings = await api.getFsrsSettings();
    let saved = settings.timezone;
    if (!saved) {
      const body: UpdateFsrsSettingsBody & { onlyIfUnset: true } = {
        timezone,
        onlyIfUnset: true,
      };
      saved = (await api.updateFsrsSettings(body)).timezone;
    }
    if (saved) await AsyncStorage.setItem(storageKey, "1");
  } catch {
    // Offline, signed out, or a server from before timezone-only saves: asked
    // again on the next launch.
    asked.delete(userId);
  }
}

/** Runs the check once for whoever is signed in. */
export function useDeviceTimezone(): void {
  const userId = useAuth().user?.id;
  useEffect(() => {
    if (userId) void saveDeviceTimezoneIfMissing(userId);
  }, [userId]);
}
