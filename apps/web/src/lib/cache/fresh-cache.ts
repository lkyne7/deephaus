import "server-only";

import { unstable_cache } from "next/cache";

/**
 * `unstable_cache` with a real upper age. On its own it answers with an
 * expired entry of any age and refreshes it in the background, so the first
 * read after twenty minutes of studying (grades go from the device straight
 * to the database and never pass a route that clears the cache) or after
 * studying on another device came back with the numbers from before. Here an
 * entry older than its lifetime is not used: the read is done again.
 */
export async function cachedNoOlderThan<T>(
  compute: () => Promise<T>,
  keyParts: string[],
  options: { revalidate: number; tags: string[] },
): Promise<T> {
  const entry = await unstable_cache(
    async () => ({ at: Date.now(), value: await compute() }),
    keyParts,
    options,
  )();
  if (Date.now() - entry.at <= options.revalidate * 1000) return entry.value;
  return compute();
}
