import type { CardPosition, NewCardMove, NewCardMoveResult } from "@deephaus/shared";
import { expandCardToQueueItems, startOfStudyDayIso, type StudyReviewRow } from "@deephaus/scheduling";
import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { getLocalStudySettings } from "../queries/dashboard";
import { getLocalDeckSettings } from "../queries/session";
import { countLocalNewReviewsToday, fetchLocalReviewsForCards } from "../queries/study";

type OrderRow = {
  id: string;
  type: string;
  cloze_text: string | null;
  occlusion_data: string | null;
  sort_order: number | null;
  project_id: string;
};

/** Cards whose schedules are read at once: each id is a query parameter, and SQLite limits those. */
const REVIEW_READ_CHUNK = 500;

function parsed(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Put the unstudied cards among `cardIds` first or last in their decks' line,
 * in the order they had. Mirrors move_new_cards on the server. Only the place
 * changes: a move is not an edit, so `user_edited` stays as it was.
 */
export async function moveLocalNewCards(
  db: AbstractPowerSyncDatabase,
  input: { cardIds: string[]; move: NewCardMove },
): Promise<NewCardMoveResult> {
  const ids = JSON.stringify([...new Set(input.cardIds)]);
  const rows = await db.getAll<OrderRow>(
    `SELECT c.id, c.type, c.cloze_text, c.occlusion_data, c.sort_order, s.project_id
     FROM cards c
     JOIN generation_jobs gj ON gj.id = c.job_id
     JOIN sources s ON s.id = gj.source_id
     WHERE c.id IN (SELECT value FROM json_each(?))
     ORDER BY c.sort_order, c.id`,
    [ids],
  );
  const reviews = new Map<string, StudyReviewRow[]>();
  for (let start = 0; start < rows.length; start += REVIEW_READ_CHUNK) {
    const part = rows.slice(start, start + REVIEW_READ_CHUNK).map((row) => row.id);
    for (const review of await fetchLocalReviewsForCards(db, part)) {
      const own = reviews.get(review.card_id);
      if (own) own.push(review);
      else reviews.set(review.card_id, [review]);
    }
  }

  const byDeck = new Map<string, { rows: OrderRow[]; cards: number; gaps: number }>();
  const result: NewCardMoveResult = { moved: 0, suspended: 0, studied: 0, previous: [], today: null };
  for (const row of rows) {
    const own = reviews.get(row.id) ?? [];
    const items = expandCardToQueueItems(
      {
        id: row.id,
        type: row.type as "basic" | "cloze" | "image-occlusion",
        front: null,
        back: null,
        extra: null,
        tags: [],
        cloze_text: row.cloze_text,
        occlusion_data: parsed(row.occlusion_data),
        sort_order: Number(row.sort_order ?? 0),
      },
      own,
    );
    const fresh = items.filter((item) => !item.review || item.review.state === 0).length;
    // A cloze card with no blanks yet has nothing to study; it keeps its turn for later.
    if (fresh === 0 && items.length > 0) {
      result.studied += 1;
      continue;
    }
    const suspended = own.length > 0 && own.every((review) => Boolean(review.suspended));
    const deck = byDeck.get(row.project_id) ?? { rows: [], cards: 0, gaps: 0 };
    byDeck.set(row.project_id, deck);
    deck.rows.push(row);
    if (suspended) result.suspended += 1;
    else if (fresh > 0) {
      deck.cards += 1;
      deck.gaps += fresh;
    }
    result.previous.push({ id: row.id, sort_order: Number(row.sort_order ?? 0) });
  }
  result.moved = result.previous.length;
  if (result.moved === 0) return result;

  const nowIso = new Date().toISOString();
  await db.writeTransaction(async (tx) => {
    for (const [deckId, deck] of byDeck) {
      const edges = await tx.get<{ lowest: number | null; highest: number | null }>(
        `SELECT MIN(c.sort_order) AS lowest, MAX(c.sort_order) AS highest
         FROM cards c
         JOIN generation_jobs gj ON gj.id = c.job_id
         JOIN sources s ON s.id = gj.source_id
         WHERE s.project_id = ?`,
        [deckId],
      );
      const start =
        input.move === "study_first"
          ? Number(edges.lowest ?? 0) - deck.rows.length
          : Number(edges.highest ?? 0) + 1;
      for (const [index, row] of deck.rows.entries()) {
        await tx.execute(`UPDATE cards SET sort_order = ?, updated_at = ? WHERE id = ?`, [
          start + index,
          nowIso,
          row.id,
        ]);
      }
    }
  });

  const ready = [...byDeck].filter(([, deck]) => deck.cards > 0);
  if (input.move === "study_first" && ready.length === 1) {
    const [deckId, deck] = ready[0]!;
    const global = await getLocalStudySettings(db);
    const [settings, newToday, project] = await Promise.all([
      getLocalDeckSettings(db, deckId, global),
      countLocalNewReviewsToday(
        db,
        deckId,
        startOfStudyDayIso(new Date(), global.day_start_hour, global.timezone),
      ),
      db.getOptional<{ name: string; deck_name: string | null }>(
        `SELECT name, deck_name FROM projects WHERE id = ?`,
        [deckId],
      ),
    ]);
    result.today = {
      deck_id: deckId,
      title: project?.deck_name || project?.name || "",
      new_today: newToday,
      new_limit: settings.newCardsPerDay,
      needed: settings.reviewOrder.spaceOutSiblings ? deck.cards : deck.gaps,
    };
  }
  return result;
}

/** Put cards back where a move took them from. */
export async function restoreLocalCardPositions(
  db: AbstractPowerSyncDatabase,
  positions: CardPosition[],
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.writeTransaction(async (tx) => {
    for (const { id, sort_order } of positions) {
      await tx.execute(`UPDATE cards SET sort_order = ?, updated_at = ? WHERE id = ?`, [
        sort_order,
        nowIso,
        id,
      ]);
    }
  });
}
