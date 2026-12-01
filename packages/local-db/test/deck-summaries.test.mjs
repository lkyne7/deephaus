import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { sqliteDb } from "./sqlite-db.mjs";

// dist keeps the source's extensionless relative imports (bundler
// resolution); resolve them the way the apps' bundlers do.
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
const { getLocalDeckSummaries } = await import("../dist/queries/dashboard.js");

const USER = "user-1";
const DECK = "deck-1";
const NOW = "2026-12-01T12:00:00.000Z";
const START_OF_DAY = "2026-12-01T05:00:00.000Z";

let reviewId = 0;
function review(db, card_id, cloze_ord, fields) {
  db.insert("card_reviews", {
    id: `review-${++reviewId}`,
    card_id,
    user_id: USER,
    cloze_ord,
    due: "2026-11-30T10:00:00.000Z",
    stability: 3,
    difficulty: 5,
    state: 2,
    suspended: 0,
    ...fields,
  });
}

test("deck summaries count new and suspended cards, not review rows", async () => {
  const db = sqliteDb();
  db.insert("projects", { id: DECK, user_id: USER, name: "Deck" });
  db.insert("sources", { id: "source-1", project_id: DECK, user_id: USER });
  db.insert("generation_jobs", { id: "job-1", source_id: "source-1" });
  const card = (id, type, cloze_text = null) =>
    db.insert("cards", { id, job_id: "job-1", type, cloze_text, sort_order: 0 });

  // New: never studied, no review rows.
  card("fresh", "basic");
  // New: c1 studied and due, c2 never studied.
  card("half", "cloze", "{{c1::a}} and {{c2::b}}");
  review(db, "half", 1, {});
  // Suspended as a whole, never studied: an imported suspended card (one row per gap).
  card("parked", "cloze", "{{c1::a}} {{c2::b}} {{c3::c}}");
  for (const ord of [1, 2, 3]) review(db, "parked", ord, { state: 0, suspended: 1 });
  // Studied and due on two gaps: due counts it twice, in cards once.
  card("due", "cloze", "{{c1::a}} {{c2::b}}");
  review(db, "due", 1, {});
  review(db, "due", 2, {});
  // Studied, not due.
  card("later", "basic");
  review(db, "later", 0, { due: "2026-12-20T10:00:00.000Z" });

  const [deck] = await getLocalDeckSummaries(db, NOW, START_OF_DAY);
  assert.equal(deck.card_count, 5);
  // Previously: every state-0 row (three for "parked") plus cards without rows.
  assert.equal(deck.new_count, 2);
  assert.equal(deck.suspended_count, 1);
  assert.equal(deck.due_count, 3);
  assert.equal(deck.due_card_count, 2);
  // "half" has a review due today, so spacing holds its new gap back.
  assert.equal(deck.new_cards_spaced, 1);
});
