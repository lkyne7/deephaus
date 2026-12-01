// The deck counts and the card state breakdown were first written with
// `cards LEFT JOIN card_reviews` and with today's grades as a subquery in
// FROM. On the replica neither can use an index, so they were rewritten; these
// tests hold the rewritten queries to the first versions' answers on a mixed
// collection. (deck-summaries.test.mjs checks what the counts mean.)
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { sqliteDb } from "./sqlite-db.mjs";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      for (const suffix of [".js", "/index.js"]) {
        try {
          return next(specifier + suffix, context);
        } catch {
          // Try the next form.
        }
      }
      throw error;
    }
  },
});
const { getLocalDeckSummaries, getLocalCardStateBreakdown } = await import(
  "../dist/queries/dashboard.js"
);
const { HAS_NEW_ORDINAL } = await import("../dist/queries/study.js");

const USER = "user-1";
const NOW = "2026-12-01T12:00:00.000Z";
const DAY_START = "2026-12-01T04:00:00.000Z";

/** Small repeatable generator, so a failure can be replayed. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/**
 * Three decks of cards in every shape the counts tell apart: never studied
 * (no review row), new with a row, learning, review, relearning, suspended in
 * part and as a whole, due and not due, several cloze ordinals on one card,
 * and grades from today and earlier, some undone. One review row points at a
 * card that is gone.
 */
function collection(seed) {
  const next = random(seed);
  const pick = (values) => values[Math.floor(next() * values.length)];
  const db = sqliteDb();
  const decks = ["deck-a", "deck-b", "deck-c"];
  for (const deck of decks) {
    db.insert("projects", { id: deck, user_id: USER, name: deck, updated_at: NOW });
    db.insert("sources", { id: `source-${deck}`, project_id: deck, user_id: USER });
    db.insert("generation_jobs", { id: `job-${deck}`, source_id: `source-${deck}` });
  }
  // A deck with no cards still appears, with zero counts.
  db.insert("projects", { id: "deck-empty", user_id: USER, name: "Empty", updated_at: NOW });

  let reviewId = 0;
  let logId = 0;
  for (let index = 0; index < 240; index++) {
    const deck = pick(decks);
    const id = `card-${index}`;
    const cloze = next() < 0.3;
    db.insert("cards", {
      id,
      job_id: `job-${deck}`,
      type: cloze ? "cloze" : "basic",
      cloze_text: cloze ? "{{c1::a}} {{c2::b}} {{c3::c}}" : null,
      sort_order: index,
    });
    if (next() < 0.25) continue; // never studied: no review row at all
    const ordinals = cloze ? [1, 2, 3].filter(() => next() < 0.7) : [0];
    // Some cards are suspended as a whole, as an import leaves them.
    const parked = next() < 0.12;
    for (const ord of ordinals) {
      const state = pick([0, 1, 2, 2, 2, 3]);
      db.insert("card_reviews", {
        id: `review-${reviewId++}`,
        card_id: id,
        user_id: USER,
        cloze_ord: ord,
        state,
        suspended: parked ? 1 : pick([0, 0, 0, 0, 1, null]),
        due: next() < 0.6 ? "2026-11-30T09:00:00.000Z" : "2026-12-09T09:00:00.000Z",
      });
      if (next() < 0.5) {
        db.insert("review_logs", {
          id: `log-${logId++}`,
          card_id: id,
          user_id: USER,
          cloze_ord: ord,
          rating: 3,
          state: pick([0, 2]),
          undone: pick([0, 0, 0, 1, null]),
          review: next() < 0.5 ? "2026-12-01T09:30:00.000Z" : "2026-11-28T09:30:00.000Z",
        });
      }
    }
  }
  db.insert("card_reviews", {
    id: "review-orphan",
    card_id: "card-deleted",
    user_id: USER,
    cloze_ord: 0,
    state: 2,
    suspended: 0,
    due: "2026-11-30T09:00:00.000Z",
  });
  return db;
}

const DECK_JOIN =
  "JOIN generation_jobs gj ON gj.id = c.job_id JOIN sources s ON s.id = gj.source_id";
const STUDIED_TODAY = `SELECT DISTINCT rl.card_id, rl.cloze_ord FROM review_logs rl
  WHERE COALESCE(rl.undone, 0) = 0 AND rl.review >= ?`;

/** The queries as first written. */
const original = {
  due: `SELECT s.project_id,
      SUM(CASE WHEN cr.suspended = 0 AND cr.due <= ? AND cr.state != 0 THEN 1 ELSE 0 END) AS due_count,
      COUNT(DISTINCT CASE
        WHEN cr.suspended = 0 AND cr.due <= ? AND cr.state != 0 THEN c.id
      END) AS due_card_count
    FROM cards c ${DECK_JOIN}
    LEFT JOIN card_reviews cr ON cr.card_id = c.id
    GROUP BY s.project_id`,
  spacedReviews: `SELECT s.project_id,
      COUNT(DISTINCT CASE
        WHEN cr.state = 2 AND NOT EXISTS (
          SELECT 1 FROM (${STUDIED_TODAY}) st
          WHERE st.card_id = cr.card_id AND st.cloze_ord != cr.cloze_ord
        ) THEN cr.card_id
      END) AS review_due_cards_spaced
    FROM card_reviews cr
    JOIN cards c ON c.id = cr.card_id ${DECK_JOIN}
    WHERE COALESCE(cr.suspended, 0) = 0 AND cr.state != 0 AND cr.due <= ?
    GROUP BY s.project_id`,
  perCard: `SELECT s.project_id,
      SUM(CASE WHEN ${HAS_NEW_ORDINAL} THEN 1 ELSE 0 END) AS new_count,
      SUM(CASE WHEN ${HAS_NEW_ORDINAL}
        AND NOT EXISTS (SELECT 1 FROM (${STUDIED_TODAY}) st WHERE st.card_id = c.id)
        AND NOT EXISTS (
          SELECT 1 FROM card_reviews dr
          WHERE dr.card_id = c.id AND COALESCE(dr.suspended, 0) = 0
            AND dr.state = 2 AND dr.due <= ?
        ) THEN 1 ELSE 0 END) AS new_cards_spaced,
      SUM(CASE WHEN
        EXISTS (SELECT 1 FROM card_reviews sr WHERE sr.card_id = c.id AND COALESCE(sr.suspended, 0) != 0)
        AND NOT EXISTS (SELECT 1 FROM card_reviews sr WHERE sr.card_id = c.id AND COALESCE(sr.suspended, 0) = 0)
        THEN 1 ELSE 0 END) AS suspended_count
    FROM cards c ${DECK_JOIN}
    GROUP BY s.project_id`,
  breakdown: `WITH primary_review AS (
      SELECT c.id AS card_id, cr.state AS state, COALESCE(cr.suspended, 0) AS suspended
      FROM cards c
      LEFT JOIN card_reviews cr ON cr.card_id = c.id
      WHERE cr.id IS NULL
         OR cr.cloze_ord = (SELECT MIN(cr2.cloze_ord) FROM card_reviews cr2 WHERE cr2.card_id = c.id)
    )
    SELECT
      SUM(CASE WHEN COALESCE(state, 0) = 0 THEN 1 ELSE 0 END) AS new_count,
      SUM(CASE WHEN state = 1 THEN 1 ELSE 0 END) AS learning_count,
      SUM(CASE WHEN state = 2 THEN 1 ELSE 0 END) AS review_count,
      SUM(CASE WHEN state = 3 THEN 1 ELSE 0 END) AS relearning_count
    FROM primary_review
    WHERE suspended = 0`,
};

const byDeck = (rows) => new Map(rows.map((row) => [row.project_id, row]));

for (const seed of [1, 7, 42]) {
  test(`deck counts match the first versions of the queries (collection ${seed})`, async () => {
    const db = collection(seed);
    const summaries = await getLocalDeckSummaries(db, NOW, DAY_START);
    const due = byDeck(await db.getAll(original.due, [NOW, NOW]));
    const spaced = byDeck(await db.getAll(original.spacedReviews, [DAY_START, NOW]));
    const perCard = byDeck(await db.getAll(original.perCard, [DAY_START, NOW]));

    assert.equal(summaries.length, 4);
    const totals = { due: 0, dueCards: 0, fresh: 0, spacedNew: 0, suspended: 0 };
    for (const deck of summaries) {
      const expected = {
        due_count: Number(due.get(deck.id)?.due_count ?? 0),
        due_card_count: Number(due.get(deck.id)?.due_card_count ?? 0),
        review_due_cards_spaced: Number(spaced.get(deck.id)?.review_due_cards_spaced ?? 0),
        new_count: Number(perCard.get(deck.id)?.new_count ?? 0),
        new_cards_spaced: Number(perCard.get(deck.id)?.new_cards_spaced ?? 0),
        suspended_count: Number(perCard.get(deck.id)?.suspended_count ?? 0),
      };
      const actual = Object.fromEntries(Object.keys(expected).map((key) => [key, deck[key]]));
      assert.deepEqual(actual, expected, deck.id);
      totals.due += deck.due_count;
      totals.dueCards += deck.due_card_count;
      totals.fresh += deck.new_count;
      totals.spacedNew += deck.new_cards_spaced;
      totals.suspended += deck.suspended_count;
    }
    // The collection is meant to exercise the counts, not agree on zero.
    assert.ok(
      totals.due > 20 && totals.dueCards > 20 && totals.due > totals.dueCards &&
        totals.fresh > 20 && totals.spacedNew > 10 && totals.suspended > 3,
      JSON.stringify(totals),
    );
    const empty = summaries.find((deck) => deck.id === "deck-empty");
    assert.deepEqual(
      [empty.card_count, empty.due_count, empty.due_card_count, empty.new_count, empty.suspended_count],
      [0, 0, 0, 0, 0],
    );
  });

  test(`card state breakdown matches the first version of the query (collection ${seed})`, async () => {
    const db = collection(seed);
    const expected = await db.get(original.breakdown);
    const breakdown = await getLocalCardStateBreakdown(db);
    assert.deepEqual(breakdown, {
      new_count: Number(expected.new_count),
      learning_count: Number(expected.learning_count),
      review_count: Number(expected.review_count),
      relearning_count: Number(expected.relearning_count),
    });
    assert.ok(breakdown.new_count > 20 && breakdown.review_count > 20);
  });
}

test("a deck whose cards were never studied reads as nothing due", async () => {
  const db = sqliteDb();
  db.insert("projects", { id: "deck", user_id: USER, name: "Deck", updated_at: NOW });
  db.insert("sources", { id: "source", project_id: "deck", user_id: USER });
  db.insert("generation_jobs", { id: "job", source_id: "source" });
  db.insert("cards", { id: "one", job_id: "job", type: "basic" });
  db.insert("cards", { id: "two", job_id: "job", type: "basic" });

  const [deck] = await getLocalDeckSummaries(db, NOW, DAY_START);
  assert.deepEqual(
    [deck.card_count, deck.due_count, deck.due_card_count, deck.new_count, deck.suspended_count],
    [2, 0, 0, 2, 0],
  );
  assert.deepEqual(await getLocalCardStateBreakdown(db), {
    new_count: 2,
    learning_count: 0,
    review_count: 0,
    relearning_count: 0,
  });
});
