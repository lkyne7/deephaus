import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { requiredCardMedia, type LibraryCardMedia } from "@deephaus/shared";

/** Cards read per statement while scanning the library. */
const LIBRARY_BATCH_SIZE = 500;

// Cards in id order from `after`, each with its earliest due date. CROSS JOIN
// keeps cards as the outer loop, so each batch walks the card id index instead
// of building and sorting the whole collection. The unary + keeps the due
// lookup on the card_id index: on the user_id index it read every review for
// each card (12 s for 500 cards at 32k).
const LIBRARY_BATCH_SQL = `SELECT c.id, c.front, c.back, c.cloze_text, c.extra, c.occlusion_data,
  (SELECT MIN(cr.due) FROM card_reviews cr WHERE cr.card_id = c.id AND +cr.user_id = ?) AS due
 FROM cards c CROSS JOIN generation_jobs g CROSS JOIN sources s CROSS JOIN projects p
 WHERE g.id = c.job_id AND s.id = g.source_id AND p.id = s.project_id AND p.user_id = ? AND c.id > ?
 ORDER BY c.id
 LIMIT ?`;

type LibraryRow = LibraryCardMedia & { id: string; due: string | null };

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Due cards first (soonest due first), then the rest: never-studied cards,
 * then by due date; ties by id. The order the single-statement query used.
 */
function compareLibraryRows(now: number) {
  const rank = (due: string | null) => (due != null && Date.parse(due) <= now ? 0 : 1);
  return (a: LibraryRow, b: LibraryRow) =>
    rank(a.due) - rank(b.due) ||
    (a.due === b.due ? 0 : a.due == null ? -1 : b.due == null ? 1 : compareText(a.due, b.due)) ||
    compareText(a.id, b.id);
}

/**
 * Every owned card's media; due media comes first, followed by the rest of
 * the library. Read a few hundred cards per statement: the local database
 * serves one statement at a time, and reading a 32k-card collection in one
 * took 2.5 s in a browser, during which every other local read waited.
 */
export async function getLibraryMedia(
  db: AbstractPowerSyncDatabase,
  userId: string,
  { batchSize = LIBRARY_BATCH_SIZE, now = Date.now() }: { batchSize?: number; now?: number } = {},
) {
  const size = Math.max(1, Math.floor(batchSize));
  const rows: LibraryRow[] = [];
  let after = "";
  for (;;) {
    const batch = await db.getAll<LibraryRow>(LIBRARY_BATCH_SQL, [userId, userId, after, size]);
    rows.push(...batch);
    if (batch.length < size) break;
    after = batch[batch.length - 1].id;
  }
  rows.sort(compareLibraryRows(now));
  return [...new Set(rows.flatMap(requiredCardMedia))];
}

/** Tables whose rows decide which media the library holds. */
export const LIBRARY_MEDIA_TABLES = ["cards", "generation_jobs", "sources", "projects"];

export interface LibraryMediaSource {
  /** The library's media, scanned again only after card content changed or the last scan aged out. */
  read(): Promise<string[]>;
  /** Scan again on the next read. */
  invalidate(): void;
  dispose(): void;
}

/**
 * The offline library checks its media on every sync, focus, network change
 * and minute; most of those find no card changed. Keep the last scan until a
 * card, deck or source row changes (synced or local), or until `maxAgeMs`
 * passes, since cards also become due as time goes by.
 */
export function createLibraryMediaSource(
  db: AbstractPowerSyncDatabase,
  userId: string,
  { maxAgeMs = 15 * 60_000, scan = () => getLibraryMedia(db, userId) }: {
    maxAgeMs?: number;
    scan?: () => Promise<string[]>;
  } = {},
): LibraryMediaSource {
  let changed = true;
  let cached: string[] | null = null;
  let scannedAt = 0;
  const dispose = db.onChange(
    { onChange: () => { changed = true; } },
    { tables: LIBRARY_MEDIA_TABLES, throttleMs: 1_000 },
  );
  return {
    async read() {
      if (cached && !changed && Date.now() - scannedAt < maxAgeMs) return cached;
      // Changes that land during the scan mark it stale again.
      changed = false;
      try {
        cached = await scan();
        scannedAt = Date.now();
        return cached;
      } catch (error) {
        changed = true;
        throw error;
      }
    },
    invalidate() {
      changed = true;
    },
    dispose,
  };
}
