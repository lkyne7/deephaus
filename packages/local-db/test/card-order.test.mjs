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
      return next(`${specifier}.js`, context);
    }
  },
});
const { moveLocalNewCards, restoreLocalCardPositions } = await import("../dist/mutations/card-order.js");
const { createLocalCard } = await import("../dist/mutations/cards.js");

const USER = "user-1";

/** The same cards as tests/launch/new-card-order.test.mjs, where the server's move is checked. */
function seeded({ settings = null, placement } = {}) {
  const db = sqliteDb();
  for (const deck of ["mine", "second"]) {
    db.insert("projects", { id: deck, user_id: USER, name: deck, deck_name: deck, settings: deck === "mine" ? settings : null });
    db.insert("sources", { id: deck, project_id: deck, user_id: USER, type: "text" });
    db.insert("generation_jobs", { id: deck, source_id: deck, created_at: "2026-12-01T00:00:00Z" });
  }
  if (placement) db.insert("user_study_settings", { id: USER, user_id: USER, new_cards_per_day: 10, new_card_placement: placement });
  const card = (n, deck, sort, extra = {}) =>
    db.insert("cards", { id: `c${n}`, job_id: deck, type: "basic", front: `Card ${n}`, back: "A", sort_order: sort, user_edited: 0, ...extra });
  card(1, "mine", 1);
  card(2, "mine", 2);
  card(3, "mine", 3);
  card(4, "mine", 4, { type: "cloze", front: null, back: null, cloze_text: "{{c1::One}} {{c2::two}} {{c3::three}}" });
  card(5, "mine", 5);
  card(6, "second", 10);
  card(7, "second", 11);
  const review = (id, ord, state, suspended) =>
    db.insert("card_reviews", { id: `${id}-${ord}`, card_id: id, user_id: USER, cloze_ord: ord, state, suspended, due: "2026-12-01T00:00:00Z" });
  review("c3", 0, 2, 0);
  review("c4", 1, 2, 0);
  review("c5", 0, 0, 1);
  return db;
}

const line = (db, deck) =>
  db.sqlite.prepare("SELECT id FROM cards WHERE job_id = ? ORDER BY sort_order, id").all(deck).map((row) => row.id);

test("study first moves unstudied cards to the front in the order they had", async () => {
  const db = seeded();
  const result = await moveLocalNewCards(db, { cardIds: ["c5", "c4", "c3", "c2"], move: "study_first" });
  assert.deepEqual(line(db, "mine"), ["c2", "c4", "c5", "c1", "c3"]);
  assert.equal(result.moved, 3);
  assert.equal(result.studied, 1);
  assert.equal(result.suspended, 1);
  assert.deepEqual(result.today, { deck_id: "mine", title: "mine", new_today: 0, new_limit: 10, needed: 2 });
  // Only the place is uploaded: a move must not read as an edit.
  for (const write of db.crud()) assert.deepEqual(write.changed, ["sort_order", "updated_at"]);
});

test("study last keeps each deck to itself, and undo puts the cards back", async () => {
  const db = seeded();
  const result = await moveLocalNewCards(db, { cardIds: ["c1", "c6"], move: "study_last" });
  assert.deepEqual(line(db, "mine"), ["c2", "c3", "c4", "c5", "c1"]);
  assert.deepEqual(line(db, "second"), ["c7", "c6"]);
  assert.equal(result.today, null);
  await restoreLocalCardPositions(db, result.previous);
  assert.deepEqual(line(db, "mine"), ["c1", "c2", "c3", "c4", "c5"]);
  assert.deepEqual(line(db, "second"), ["c6", "c7"]);
});

test("studied cards alone change nothing", async () => {
  const db = seeded();
  const result = await moveLocalNewCards(db, { cardIds: ["c3"], move: "study_first" });
  assert.equal(result.moved, 0);
  assert.equal(result.studied, 1);
  assert.deepEqual(db.crud(), []);
});

const added = async (db, input = {}) => {
  const { id } = await createLocalCard(db, { userId: USER, projectId: "mine", front: "New", back: "A", ...input });
  return line(db, "mine").indexOf(id);
};

test("a new card joins the end unless the person or the deck says the start", async () => {
  assert.equal(await added(seeded()), 5);
  // What phones from before the setting send.
  assert.equal(await added(seeded(), { append: false }), 5);
  assert.equal(await added(seeded({ placement: "start" })), 0);
  assert.equal(await added(seeded({ placement: "start" }), { append: true }), 5);
  assert.equal(await added(seeded({ settings: JSON.stringify({ newCardPlacement: "start" }) })), 0);
  assert.equal(
    await added(seeded({ placement: "start", settings: JSON.stringify({ newCardPlacement: "end" }) })),
    5,
  );
  // A deck that follows the study defaults ignores its own old choice.
  assert.equal(
    await added(
      seeded({ placement: "end", settings: JSON.stringify({ newCardPlacement: "start", useGlobalFsrsSettings: true }) }),
    ),
    5,
  );
});
