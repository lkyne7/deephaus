// The Decks page's side panel offline: the same answer the server gives, from
// the replica.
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
const { getLocalDeckPanelSummary } = await import("../dist/queries/deck-panel.js");

const USER = "user-1";

function replica() {
  const db = sqliteDb();
  db.insert("projects", { id: "deck", user_id: USER, name: "Deck", settings: null });
  db.insert("projects", { id: "other", user_id: USER, name: "Other", settings: null });
  return db;
}

function source(db, id, fields = {}, job = {}) {
  db.insert("sources", { id, project_id: "deck", user_id: USER, type: "pdf", created_at: "2026-12-01T00:00:00Z", ...fields });
  db.insert("generation_jobs", { id: `job-${id}`, source_id: id, status: "completed", progress: 100, created_at: "2026-12-01T00:00:00Z", ...job });
}

test("a deck the replica does not hold has no summary", async () => {
  assert.equal(await getLocalDeckPanelSummary(replica(), "nope"), null);
});

test("the first three cards in order, from this deck only", async () => {
  const db = replica();
  source(db, "s1");
  db.insert("sources", { id: "s-other", project_id: "other", user_id: USER, type: "pdf" });
  db.insert("generation_jobs", { id: "job-other", source_id: "s-other" });
  db.insert("cards", { id: "x", job_id: "job-other", type: "basic", front: "other deck", sort_order: 0 });
  for (const [id, order] of [["c4", 4], ["c1", 1], ["c3", 3], ["c2", 2]]) {
    db.insert("cards", { id, job_id: "job-s1", type: "basic", front: id, back: "b", sort_order: order });
  }
  const summary = await getLocalDeckPanelSummary(db, "deck");
  assert.deepEqual(summary.sampleCards.map((card) => card.id), ["c1", "c2", "c3"]);
  assert.equal(summary.publication, null);
  assert.equal(summary.subscription, null);
});

test("sources carry a title and a card count; imports and topics are left out", async () => {
  const db = replica();
  source(db, "pdf", { type: "pdf", title: "  Chapter 4  ", created_at: "2026-12-02T00:00:00Z" });
  source(db, "yt", { type: "youtube", created_at: "2026-12-01T00:00:00Z" });
  source(db, "topic", { type: "topic" });
  source(db, "apkg", { type: "apkg" });
  db.insert("cards", { id: "c1", job_id: "job-pdf", type: "basic", sort_order: 0 });
  db.insert("cards", { id: "c2", job_id: "job-pdf", type: "basic", sort_order: 1 });
  const { sources } = await getLocalDeckPanelSummary(db, "deck");
  assert.deepEqual(sources, [
    { id: "pdf", type: "pdf", title: "Chapter 4", cardCount: 2 },
    { id: "yt", type: "youtube", title: "YouTube transcript", cardCount: 0 },
  ]);
});

test("a hand-made deck's empty text source is hidden; a real pasted text is listed", async () => {
  const db = replica();
  // Source text is not synced, so every text source arrives without it.
  source(db, "manual", { type: "text" });
  source(db, "generated", { type: "text" }, { token_usage: 1200 });
  source(db, "paid", { type: "text" }, { credit_transaction_id: "tx" });
  source(db, "titled", { type: "text", title: "Lecture notes" });
  source(db, "edited", { type: "text", content_edited_at: "2026-12-01T00:00:00Z" });
  source(db, "saved-here", { type: "text", raw_text: "typed on this device" });
  const { sources } = await getLocalDeckPanelSummary(db, "deck");
  assert.deepEqual(
    sources.map((s) => s.id).sort(),
    ["edited", "generated", "paid", "saved-here", "titled"],
  );
});

test("the latest generation run is reported", async () => {
  const db = replica();
  source(db, "old", {}, { created_at: "2026-11-01T00:00:00Z" });
  source(db, "new", {}, { status: "failed", error: "No text found", progress: 40, created_at: "2026-12-02T00:00:00Z" });
  const { job } = await getLocalDeckPanelSummary(db, "deck");
  assert.deepEqual(job, { id: "job-new", status: "failed", error: "No text found", progress: 40 });
});

test("a deck with its own settings reports them beside the account defaults", async () => {
  const db = replica();
  db.sqlite
    .prepare("UPDATE projects SET settings = ? WHERE id = 'deck'")
    .run(JSON.stringify({ desiredRetention: 0.85, newCardsPerDay: 7, useGlobalFsrsSettings: false }));
  db.insert("user_study_settings", { id: USER, user_id: USER, desired_retention: 0.9, new_cards_per_day: 20 });
  const summary = await getLocalDeckPanelSummary(db, "deck");
  assert.equal(summary.studySettings.deck.desiredRetention, 0.85);
  assert.equal(summary.studySettings.deck.newCardsPerDay, 7);
  assert.equal(summary.studySettings.global.desiredRetention, 0.9);
  assert.equal(summary.studySettings.global.newCardsPerDay, 20);
  assert.equal(summary.settings.newCardsPerDay, 7);
  assert.equal(summary.studySettings.hasOptimizedParams, false);
});
