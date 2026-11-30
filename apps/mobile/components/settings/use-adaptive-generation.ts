import { useCallback, useEffect, useState } from "react";

import { api } from "@/lib/api";

/** Footnote under the adaptive generation switch, shared by the iOS and Android settings. */
export const ADAPTIVE_GENERATION_FOOTNOTE =
  "Dekki notices how you change the cards it writes, like the cloze deletions you add or remove and the cards you delete, and looks at the cards already in each deck. New cards are then written the same way. The options you pick for a run always come first.";

/**
 * The adaptive generation switch. It lives on the server, because generation
 * runs there, so it loads and saves through the API and is unavailable
 * offline (`enabled` stays null and the row is hidden).
 */
export function useAdaptiveGeneration() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getGenerationStyle()
      .then((response) => {
        if (!cancelled) setEnabled(response.enabled);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const setAdaptiveGeneration = useCallback(
    async (next: boolean) => {
      const previous = enabled;
      setEnabled(next);
      setSaving(true);
      setError(null);
      try {
        const response = await api.updateGenerationStyle({ enabled: next });
        setEnabled(response.enabled);
      } catch {
        setEnabled(previous);
        setError("Couldn't save that. Check your connection and try again.");
      } finally {
        setSaving(false);
      }
    },
    [enabled],
  );

  return { enabled, saving, error, setAdaptiveGeneration };
}
