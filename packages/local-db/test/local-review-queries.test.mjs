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
const { restoreLocalReviewState } = await import("../dist/queries/session.js");
const { countLocalNewReviewsToday } = await import("../dist/queries/study.js");

const USER = "user-1";
const DECK = "deck-1";
const CARD = "card-1";

function deckWithCard() {
  const db = sqliteDb();
  db.insert("projects", { id: DECK, user_id: USER, name: "Deck" });
  db.insert("sources", { id: "source-1", project_id: DECK, user_id: USER });
  db.insert("generation_jobs", { id: "job-1", source_id: "source-1" });
  db.insert("cards", { id: CARD, job_id: "job-1", type: "basic", sort_order: 0 });
  return db;
}

const schedule = {
  due: "2026-11-21T10:00:00.000Z",
  stability: 2,
  difficulty: 5,
  elapsed_days: 0,
  scheduled_days: 1,
  learning_steps: 0,
  reps: 1,
  lapses: 0,
  state: 2,
  last_review: "2026-11-20T10:00:00.000Z",
  stability_fast: null,
  fsrs_version: 6,
};

function insertLog(db, row) {
  db.insert("review_logs", {
    card_id: CARD,
    user_id: USER,
    cloze_ord: 0,
    rating: 3,
    state: 0,
    created_at: row.review,
    ...row,
  });
}

test("redo queues one review_logs change, so the undo upload takes the restore RPC", async () => {
  const db = deckWithCard();
  insertLog(db, {
    id: "log-1",
    review: "2026-11-20T10:00:00.000Z",
    undone: 1,
    next_state: JSON.stringify(schedule),
    previous_state: null,
  });

  const restored = await restoreLocalReviewState(db, {
    userId: USER,
    cardId: CARD,
    clozeOrd: 0,
    reviewState: null,
    logAction: "insert",
    logId: "log-1",
  });

  const logPatches = db
    .crud()
    .filter((entry) => entry.table === "review_logs" && entry.id === "log-1");
  assert.deepEqual(logPatches, [
    { op: "PATCH", table: "review_logs", id: "log-1", changed: ["undone"] },
  ]);
  const log = await db.getOptional(`SELECT undone FROM review_logs WHERE id = ?`, [
    "log-1",
  ]);
  assert.equal(Number(log.undone), 0);
  assert.equal(restored.state, schedule.state);
});

test("undo still marks the review undone", async () => {
  const db = deckWithCard();
  insertLog(db, {
    id: "log-1",
    review: "2026-11-20T10:00:00.000Z",
    undone: 0,
    next_state: JSON.stringify(schedule),
    previous_state: null,
  });

  await restoreLocalReviewState(db, {
    userId: USER,
    cardId: CARD,
    clozeOrd: 0,
    reviewState: null,
    logAction: "delete_latest",
    logId: "log-1",
  });

  const log = await db.getOptional(`SELECT undone FROM review_logs WHERE id = ?`, [
    "log-1",
  ]);
  assert.equal(Number(log.undone), 1);
});

test("an undone new-card review gives its daily new-card allowance back", async () => {
  const db = deckWithCard();
  const today = "2026-11-30T00:00:00.000Z";
  insertLog(db, { id: "kept", review: "2026-11-30T09:00:00.000Z", undone: 0 });
  insertLog(db, { id: "undone", review: "2026-11-30T09:05:00.000Z", undone: 1 });
  insertLog(db, { id: "legacy", review: "2026-11-30T09:10:00.000Z", undone: null });
  insertLog(db, { id: "yesterday", review: "2026-11-29T09:00:00.000Z", undone: 0 });
  insertLog(db, {
    id: "review",
    review: "2026-11-30T09:15:00.000Z",
    undone: 0,
    state: 2,
  });

  assert.equal(await countLocalNewReviewsToday(db, DECK, today), 2);
});
