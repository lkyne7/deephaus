"use client";

import { useCallback, useEffect } from "react";
import useSWR from "swr";
import {
  EMPTY_GENERATION_PREFERENCES,
  newDeckSettingsFrom,
  type GenerationPreferences,
  type GenerationPreferencesPatch,
} from "@deephaus/shared";
import { apiFetch } from "@/lib/api/fetch";

export const GENERATION_PREFERENCES_KEY = "/api/generation-preferences";

const CACHE_KEY = "deephaus.generationPreferences";

/**
 * The last preferences this browser saw. Create reads a new deck's starting
 * options synchronously on mount, before the request returns.
 */
export function cachedGenerationPreferences(): GenerationPreferences | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? { ...EMPTY_GENERATION_PREFERENCES, ...(JSON.parse(raw) as Partial<GenerationPreferences>) } : null;
  } catch {
    return null;
  }
}

function cacheGenerationPreferences(preferences: GenerationPreferences): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(preferences));
  } catch {
    // Without storage, Create waits for the request instead.
  }
}

async function patchPreferences(patch: GenerationPreferencesPatch): Promise<GenerationPreferences> {
  const response = await apiFetch(GENERATION_PREFERENCES_KEY, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  const payload = (await response.json().catch(() => null)) as (GenerationPreferences & { error?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.error ?? "Couldn't save that. Try again.");
  return payload;
}

/** The learner's exam, region and new-deck options, shared with every device. */
export function useGenerationPreferences() {
  const { data, error, mutate } = useSWR<GenerationPreferences>(GENERATION_PREFERENCES_KEY);

  useEffect(() => {
    if (data) cacheGenerationPreferences(data);
  }, [data]);

  const update = useCallback(
    async (patch: GenerationPreferencesPatch) => {
      const current = data ?? EMPTY_GENERATION_PREFERENCES;
      const optimistic: GenerationPreferences = {
        targetExam: patch.targetExam !== undefined ? patch.targetExam : current.targetExam,
        region: patch.region !== undefined ? patch.region : current.region,
        newDeckSettings:
          patch.newDeckSettings === undefined
            ? current.newDeckSettings
            : patch.newDeckSettings && newDeckSettingsFrom(patch.newDeckSettings),
      };
      await mutate(patchPreferences(patch), { optimisticData: optimistic, rollbackOnError: true, revalidate: false });
    },
    [data, mutate],
  );

  return { preferences: data ?? null, error: error as Error | undefined, update };
}
