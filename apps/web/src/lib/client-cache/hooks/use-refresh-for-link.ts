"use client";

import { useEffect, useState } from "react";

/**
 * A list on screen can be last time's, without a deck that was just imported
 * or made. When a link names an item the list doesn't have, ask for the list
 * once more before taking the item as gone. Returns true while that is open.
 */
export function useRefreshForLink(
  requestedId: string | null,
  ids: readonly string[] | undefined,
  swr: { isValidating: boolean; mutate: () => Promise<unknown> },
): boolean {
  const { isValidating, mutate } = swr;
  const [checkedFor, setCheckedFor] = useState<string | null>(null);
  const awaiting =
    requestedId !== null && ids !== undefined && checkedFor !== requestedId && !ids.includes(requestedId);
  useEffect(() => {
    if (!awaiting || isValidating) return;
    void mutate()
      .catch(() => undefined)
      .finally(() => setCheckedFor(requestedId));
  }, [awaiting, isValidating, mutate, requestedId]);
  return awaiting;
}
