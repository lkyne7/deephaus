import type {
  CardRegion,
  GenerationPreferences,
  NewDeckSettings,
  TargetExam,
} from "@deephaus/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { useOnline } from "@/lib/use-online";

/** Footnote under Settings' Card generation rows, shared by iOS and Android. */
export const GENERATION_PREFERENCES_FOOTNOTE =
  "Exam and region shape medical and health-sciences cards in every deck. A deck can choose its own exam in Create.";

const SAVE_ERROR = "Couldn't save that. Check your connection and try again.";

/**
 * The exam, region and new deck defaults in Settings. They live on the
 * server, which writes the cards, so they load and save through the API and
 * are unavailable offline (`preferences` stays null and the rows hide).
 * Changes show at once and go back if the save fails.
 */
export function useGenerationPreferences() {
  const online = useOnline();
  const [preferences, setPreferences] = useState<GenerationPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the server last said, to go back to when a save fails.
  const confirmed = useRef<GenerationPreferences | null>(null);
  // Only the newest save's answer is shown, so quick changes can't arrive out of order.
  const latest = useRef(0);

  useEffect(() => {
    if (!online || confirmed.current) return;
    let cancelled = false;
    api
      .getGenerationPreferences()
      .then((response) => {
        if (cancelled || confirmed.current) return;
        confirmed.current = response;
        setPreferences(response);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [online]);

  const save = useCallback(
    async (patch: Partial<GenerationPreferences>) => {
      if (!confirmed.current) return;
      const request = ++latest.current;
      setPreferences((current) => (current ? { ...current, ...patch } : current));
      setSaving(true);
      setError(null);
      try {
        const response = await api.updateGenerationPreferences({
          ...patch,
          newDeckSettings:
            patch.newDeckSettings === undefined
              ? undefined
              : (patch.newDeckSettings as Record<string, unknown> | null),
        });
        confirmed.current = response;
        if (request === latest.current) setPreferences(response);
      } catch {
        if (request === latest.current) {
          setPreferences(confirmed.current);
          setError(SAVE_ERROR);
        }
      } finally {
        if (request === latest.current) setSaving(false);
      }
    },
    [],
  );

  const setTargetExam = useCallback((targetExam: TargetExam | null) => save({ targetExam }), [save]);
  const setRegion = useCallback((region: CardRegion | null) => save({ region }), [save]);
  const setNewDeckSettings = useCallback(
    (newDeckSettings: NewDeckSettings | null) => save({ newDeckSettings }),
    [save],
  );

  return { preferences, saving, error, setTargetExam, setRegion, setNewDeckSettings };
}
