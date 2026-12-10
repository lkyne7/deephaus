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
const { browseLocalCards, browseLocalCardTargets } = await import("../dist/queries/browse.js");

function replica() {
  const db = sqliteDb();
  db.insert("projects", { id: "deck-b", user_id: "u", name: "Biology" });
  db.insert("projects", { id: "deck-a", user_id: "u", name: "Anatomy" });
  db.insert("sources", { id: "s-a", project_id: "deck-a", user_id: "u" });
  db.insert("sources", { id: "s-b", project_id: "deck-b", user_id: "u" });
  db.insert("generation_jobs", { id: "j-a", source_id: "s-a" });
  db.insert("generation_jobs", { id: "j-b", source_id: "s-b" });
  const card = (id, job_id, sort_order, tags, front = id) =>
    db.insert("cards", { id, job_id, type: "basic", front, sort_order, tags: JSON.stringify(tags) });
  card("b1", "j-b", 0, ["cell"]);
  card("a2", "j-a", 1, ["bone", "limb"]);
  card("a1", "j-a", 0, ["bone"]);
  card("a3", "j-a", 2, [], "heart valve");
  // a2 has a suspended blank and an active one; it counts once.
  db.insert("card_reviews", { id: "r1", card_id: "a2", user_id: "u", cloze_ord: 1, suspended: 1 });
  db.insert("card_reviews", { id: "r2", card_id: "a2", user_id: "u", cloze_ord: 2, suspended: 0 });
  db.insert("card_reviews", { id: "r3", card_id: "a1", user_id: "u", cloze_ord: 0, suspended: 0 });
  return db;
}

test("select all returns every matching id in deck order, with suspended count and top tags", async () => {
  const result = await browseLocalCardTargets(replica());
  assert.deepEqual(result, {
    ids: ["a1", "a2", "a3", "b1"],
    suspended: 1,
    total: 4,
    tags: ["bone", "cell", "limb"],
    truncated: false,
  });
});

test("select all honours deck, tag, search and state filters", async () => {
  const db = replica();
  assert.deepEqual((await browseLocalCardTargets(db, { deck_id: "deck-b" })).ids, ["b1"]);
  assert.deepEqual((await browseLocalCardTargets(db, { tag: "bone" })).ids, ["a1", "a2"]);
  assert.deepEqual((await browseLocalCardTargets(db, { q: "valve" })).ids, ["a3"]);
  assert.deepEqual((await browseLocalCardTargets(db, { state: "suspended" })).ids, ["a2"]);
  assert.deepEqual((await browseLocalCardTargets(db, { state: "active" })).ids, ["a1", "a3", "b1"]);
});

test("select all and the list keep to one source, run or set of cards", async () => {
  const db = replica();
  db.insert("sources", { id: "s-a2", project_id: "deck-a", user_id: "u" });
  db.insert("generation_jobs", { id: "j-a2", source_id: "s-a2" });
  db.insert("cards", { id: "a4", job_id: "j-a2", type: "basic", front: "a4", sort_order: 3, tags: "[]" });
  const both = async (params) => {
    const { ids } = await browseLocalCardTargets(db, { deck_id: "deck-a", ...params });
    const page = await browseLocalCards(db, { deck_id: "deck-a", ...params });
    assert.deepEqual(page.cards.map((card) => card.id), ids);
    assert.equal(page.total, ids.length);
    return ids;
  };
  assert.deepEqual(await both({ source_id: "s-a2" }), ["a4"]);
  assert.deepEqual(await both({ job_ids: ["j-a2"] }), ["a4"]);
  assert.deepEqual(await both({ card_ids: ["a1", "a3"] }), ["a1", "a3"]);
  // A run and single cards together: either one, still inside the deck.
  assert.deepEqual(await both({ job_ids: ["j-a2"], card_ids: ["a1", "b1"] }), ["a1", "a4"]);
  assert.deepEqual(await both({ source_id: "s-a2", card_ids: ["a1", "a4"] }), ["a4"]);
});

test("select all past the limit says it was cut short", async () => {
  const result = await browseLocalCardTargets(replica(), {}, { limit: 2, tagLimit: 1 });
  assert.deepEqual(result.ids, ["a1", "a2"]);
  assert.equal(result.total, 4);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.tags, ["bone"]);
});
