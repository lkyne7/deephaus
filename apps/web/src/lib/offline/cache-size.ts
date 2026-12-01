/**
 * How much of the local database SQLite may keep in memory, in KB.
 *
 * Every page SQLite reads comes through IndexedDB, and PowerSync's default of
 * 50 MB is far smaller than an imported collection: 32,000 Anki cards make a
 * 400 MB database whose cards alone take between 128 and 192 MB. With less
 * cache than that, each pass over the cards read them from disk again, and the
 * deck counts took 7 seconds against 1 with the cards held in memory.
 *
 * The desktop app keeps the whole collection on this computer and has the
 * memory for it. 256 MB holds the cards of a collection of roughly 45,000;
 * past that the counts slow down again. SQLite only uses what the database
 * needs, so a small collection costs nothing extra. A browser tab keeps the
 * default.
 */
export function sqliteCacheSizeKb(
  desktop: boolean,
  deviceMemoryGb: number | undefined,
): number | undefined {
  if (!desktop) return undefined;
  // Chromium reports at most 8, and nothing at all outside secure contexts.
  const memoryGb = deviceMemoryGb ?? 8;
  if (memoryGb >= 8) return 256 * 1024;
  if (memoryGb >= 4) return 128 * 1024;
  return undefined;
}
