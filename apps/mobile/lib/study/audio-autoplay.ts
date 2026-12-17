import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useState } from "react";

/** Per-device preference: play a card's audio clips automatically while studying. */
const STORAGE_KEY = "deephaus:study-audio-autoplay";

export async function readStoredStudyAudioAutoplay(): Promise<boolean> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  return raw == null ? true : raw === "1";
}

export async function writeStoredStudyAudioAutoplay(enabled: boolean) {
  await AsyncStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
}

/**
 * The autoplay switch for Settings: null until the stored choice has been
 * read. The study screen reads the stored choice when a session starts.
 */
export function useStudyAudioAutoplay(): [boolean | null, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    readStoredStudyAudioAutoplay()
      .then((value) => {
        if (!cancelled) setEnabled(value);
      })
      .catch(() => {
        if (!cancelled) setEnabled(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const update = useCallback((next: boolean) => {
    setEnabled(next);
    void writeStoredStudyAudioAutoplay(next).catch(() => undefined);
  }, []);
  return [enabled, update];
}
