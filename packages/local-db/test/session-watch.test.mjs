// An open study session follows the replica: what another device answered,
// suspended, deleted or edited leaves or changes the queue; a replica that is
// merely behind the server changes nothing.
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
const {
  getLocalSessionCardStates,
  reconcileSessionQueue,
  applySessionQueueChange,
  undoneSessionKeysToSkip,
} = await import(
  "../dist/queries/session-watch.js"
);
const { studyQueueKey } = await import("@deephaus/shared");

const USER = "user-1";

function replica() {
  const db = sqliteDb();
  db.insert("projects", { id: "deck", user_id: USER, name: "Deck" });
  db.insert("sources", { id: "source", project_id: "deck", user_id: USER });
  db.insert("generation_jobs", { id: "job", source_id: "source" });
  for (const id of ["a", "b", "c", "d"]) {
    db.insert("cards", { id, job_id: "job", type: "basic", front: `front ${id}`, back: "back", tags: "[]" });
  }
  db.insert("cards", {
    id: "z",
    job_id: "job",
    type: "cloze",
    cloze_text: "{{c1::one}} and {{c2::two}}",
    tags: "[]",
  });
  return db;
}

const entry = (id, ord = null, reps = 0) => ({
  id,
  queue_key: studyQueueKey(id, ord),
  cloze_ord: ord,
  reps,
  front: `front ${id}`,
});

/** A session over a queue: each `sync` reads the replica and applies what changed. */
function session(db, queue) {
  const baselines = new Map();
  const state = { queue, at: 0 };
  return {
    state,
    async sync(skip) {
      const states = await getLocalSessionCardStates(
        db,
        state.queue.slice(state.at).map((card) => card.id),
      );
      const change = reconcileSessionQueue(state.queue, state.at, states, baselines, skip);
      state.queue = [...change.queue];
      return change;
    },
  };
}

test("every card asked about gets a state, in or out of the replica", async () => {
  const db = replica();
  db.insert("card_reviews", { id: "r1", card_id: "a", user_id: USER, cloze_ord: 0, reps: 3, suspended: 0 });
  const states = await getLocalSessionCardStates(db, ["a", "b", "missing", "a"]);
  assert.equal(states.size, 3);
  assert.equal(states.get("a").reps[0], 3);
  assert.equal(states.get("b").content.front, "front b");
  assert.deepEqual(states.get("b").reps, {});
  assert.equal(states.get("missing").content, null);
});

test("the first look changes nothing, even when the replica is behind the queue", async () => {
  const db = replica();
  // The server sent a card the replica has not downloaded yet, and counts the
  // replica has not caught up with.
  const s = session(db, [entry("a", null, 2), entry("not-here-yet"), entry("b")]);
  const change = await s.sync();
  assert.equal(change.removed.length, 0);
  assert.equal(change.content.size, 0);
  assert.equal(s.state.queue.length, 3);
});

test("a card that arrives late is not taken for a deleted one", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("late")]);
  await s.sync();
  db.insert("cards", { id: "late", job_id: "job", type: "basic", front: "front late", back: "x", tags: "[]" });
  const change = await s.sync();
  assert.equal(change.removed.length, 0);
});

test("a card answered on another device leaves the queue", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("b"), entry("c")]);
  await s.sync();
  db.insert("card_reviews", { id: "r1", card_id: "b", user_id: USER, cloze_ord: 0, reps: 1, suspended: 0 });
  const change = await s.sync();
  assert.deepEqual(
    change.removed.map((r) => [r.card.id, r.index, r.reason]),
    [["b", 1, "answered"]],
  );
  assert.deepEqual(s.state.queue.map((card) => card.id), ["a", "c"]);
});

test("only the answered gap of a cloze leaves", async () => {
  const db = replica();
  const s = session(db, [entry("z", 1), entry("z", 2), entry("a")]);
  await s.sync();
  db.insert("card_reviews", { id: "r1", card_id: "z", user_id: USER, cloze_ord: 2, reps: 1, suspended: 0 });
  const change = await s.sync();
  assert.deepEqual(change.removed.map((r) => r.card.queue_key), [studyQueueKey("z", 2)]);
  assert.equal(s.state.queue.length, 2);
});

test("suspending a card elsewhere takes every gap of it out", async () => {
  const db = replica();
  const s = session(db, [entry("z", 1), entry("a"), entry("z", 2)]);
  await s.sync();
  db.insert("card_reviews", { id: "r1", card_id: "z", user_id: USER, cloze_ord: 0, reps: 0, suspended: 1 });
  const change = await s.sync();
  assert.deepEqual(change.removed.map((r) => r.reason), ["suspended", "suspended"]);
  assert.deepEqual(s.state.queue.map((card) => card.id), ["a"]);
});

test("a card deleted elsewhere leaves the queue", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("b")]);
  await s.sync();
  db.sqlite.exec("DELETE FROM cards WHERE id = 'a'");
  const change = await s.sync();
  assert.deepEqual(change.removed.map((r) => [r.card.id, r.reason]), [["a", "deleted"]]);
});

test("an edit elsewhere reaches the queued card, and keeps it", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("b")]);
  await s.sync();
  db.sqlite.exec("UPDATE cards SET front = 'rewritten' WHERE id = 'b'");
  const change = await s.sync();
  assert.equal(change.removed.length, 0);
  assert.equal(change.content.get("b").front, "rewritten");
  assert.equal(s.state.queue[1].front, "rewritten");
  assert.equal(s.state.queue[1].queue_key, studyQueueKey("b", null));
  // The same edit is not reported twice.
  assert.equal((await s.sync()).content.size, 0);
});

test("an edit that removes a gap drops that gap only", async () => {
  const db = replica();
  const s = session(db, [entry("z", 1), entry("z", 2)]);
  await s.sync();
  db.sqlite.exec("UPDATE cards SET cloze_text = '{{c1::one}} and two' WHERE id = 'z'");
  const change = await s.sync();
  assert.deepEqual(
    change.removed.map((r) => [r.card.queue_key, r.reason]),
    [[studyQueueKey("z", 2), "edited"]],
  );
  assert.equal(s.state.queue.length, 1);
});

test("cards already answered here keep their places", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("b"), entry("c")]);
  await s.sync();
  // This device answered a and moved on; the grade lands in the replica.
  s.state.at = 1;
  db.insert("card_reviews", { id: "r1", card_id: "a", user_id: USER, cloze_ord: 0, reps: 1, suspended: 0 });
  db.insert("card_reviews", { id: "r2", card_id: "c", user_id: USER, cloze_ord: 0, reps: 1, suspended: 0 });
  // The states are read for the whole queue so the answered card is seen too.
  const states = await getLocalSessionCardStates(db, s.state.queue.map((card) => card.id));
  const change = reconcileSessionQueue(s.state.queue, 1, states, new Map());
  assert.deepEqual(change.removed.map((r) => r.card.id), ["c"]);
  assert.deepEqual(change.queue.map((card) => card.id), ["a", "b"]);
});

test("a card whose own answer is still being saved is left alone", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("b")]);
  await s.sync();
  db.insert("card_reviews", { id: "r1", card_id: "a", user_id: USER, cloze_ord: 0, reps: 1, suspended: 0 });
  const change = await s.sync(new Set([studyQueueKey("a", null)]));
  assert.equal(change.removed.length, 0);
});

test("a change worked out on an older queue applies to the newer one", () => {
  const a = entry("a");
  const b = entry("b");
  const c = entry("c");
  const added = entry("d");
  const change = {
    removed: [{ card: b, index: 1, reason: "answered" }],
    content: new Map([["c", { type: "basic", front: "new", back: null, cloze_text: null, extra: null, occlusion_data: null, tags: [] }]]),
  };
  const next = applySessionQueueChange([a, b, c, added], change);
  assert.deepEqual(next.map((card) => card.id), ["a", "c", "d"]);
  assert.equal(next[1].front, "new");
  assert.equal(next[0], a);
});

test("an answer undone here is not taken for one given elsewhere while the replica catches up", async () => {
  const db = replica();
  const s = session(db, [entry("a"), entry("b")]);
  await s.sync();
  const key = studyQueueKey("a", null);
  const undone = new Map([[key, { id: "a", ord: 0, reps: 1 }]]);
  const look = async () => {
    const states = await getLocalSessionCardStates(db, ["a", "b"]);
    return { states, skip: undoneSessionKeysToSkip(undone, states) };
  };
  // The answer went to the server and came down; the undo has not yet.
  db.insert("card_reviews", { id: "r1", card_id: "a", user_id: USER, cloze_ord: 0, reps: 1, suspended: 0 });
  let { skip } = await look();
  assert.deepEqual([...skip], [key]);
  assert.equal((await s.sync(skip)).removed.length, 0);
  // The undo arrives: nothing left to guard.
  db.sqlite.exec("UPDATE card_reviews SET reps = 0 WHERE id = 'r1'");
  ({ skip } = await look());
  assert.equal(skip.size, 0);
  assert.equal(undone.size, 0);
  assert.equal((await s.sync(skip)).removed.length, 0);
  // Answered on another device afterwards: that does take it out.
  db.sqlite.exec("UPDATE card_reviews SET reps = 1 WHERE id = 'r1'");
  ({ skip } = await look());
  assert.deepEqual((await s.sync(skip)).removed.map((r) => r.card.id), ["a"]);
});

test("a count above the undone answer's is a real answer from elsewhere", async () => {
  const db = replica();
  db.insert("card_reviews", { id: "r1", card_id: "a", user_id: USER, cloze_ord: 0, reps: 2, suspended: 0 });
  const undone = new Map([["k", { id: "a", ord: 0, reps: 1 }]]);
  const states = await getLocalSessionCardStates(db, ["a"]);
  assert.equal(undoneSessionKeysToSkip(undone, states).size, 0);
});
