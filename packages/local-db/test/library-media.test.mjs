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
const { getLibraryMedia, createLibraryMediaSource } = await import("../dist/queries/media.js");

const USER = "user-1";
const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const img = (name) => `<img src="https://cdn.example.test/${name}.png">`;

function replica() {
  const db = sqliteDb();
  db.insert("projects", { id: "deck-1", user_id: USER, name: "Deck" });
  db.insert("projects", { id: "deck-other", user_id: "someone-else", name: "Theirs" });
  db.insert("sources", { id: "s-1", project_id: "deck-1", user_id: USER });
  db.insert("sources", { id: "s-2", project_id: "deck-other", user_id: "someone-else" });
  db.insert("generation_jobs", { id: "j-1", source_id: "s-1" });
  db.insert("generation_jobs", { id: "j-2", source_id: "s-2" });
  const card = (id, front, job_id = "j-1") =>
    db.insert("cards", { id, job_id, type: "basic", front, sort_order: 0 });
  let review = 0;
  const due = (card_id, at, cloze_ord = 0) =>
    db.insert("card_reviews", { id: `r-${++review}`, card_id, user_id: USER, cloze_ord, due: at, suspended: 0 });

  card("c-new", img("new"));
  card("c-later", img("later"));
  due("c-later", "2026-12-20T00:00:00.000Z");
  card("c-due-old", img("due-old"));
  due("c-due-old", "2026-11-01T00:00:00.000Z");
  // Two blanks: the earliest due date counts.
  card("c-due-recent", `${img("due-recent")} ${img("shared")}`);
  due("c-due-recent", "2026-12-25T00:00:00.000Z", 1);
  due("c-due-recent", "2026-12-01T00:00:00.000Z", 2);
  card("c-shared", img("shared"));
  card("c-text", "No media here");
  card("c-theirs", img("theirs"), "j-2");
  return db;
}

const EXPECTED = [
  "https://cdn.example.test/due-old.png",
  "https://cdn.example.test/due-recent.png",
  "https://cdn.example.test/shared.png",
  "https://cdn.example.test/new.png",
  "https://cdn.example.test/later.png",
];

test("library media lists due cards first, then new, then later, without other users' cards", async () => {
  assert.deepEqual(await getLibraryMedia(replica(), USER, { now: NOW }), EXPECTED);
});

test("library media gives the same answer whatever the batch size", async () => {
  const db = replica();
  for (const batchSize of [1, 2, 3, 500]) {
    assert.deepEqual(await getLibraryMedia(db, USER, { now: NOW, batchSize }), EXPECTED, `batch ${batchSize}`);
  }
});

test("library media reads one batch per statement", async () => {
  const db = replica();
  const statements = [];
  const getAll = db.getAll;
  db.getAll = (sql, params) => {
    statements.push(params);
    return getAll(sql, params);
  };
  await getLibraryMedia(db, USER, { now: NOW, batchSize: 3 });
  // 6 owned cards in batches of 3: two full batches, then an empty one.
  assert.deepEqual(statements.map((params) => params[2]), ["", "c-later", "c-text"]);
});

test("the media source scans again only after a watched table changes, a retry, or the age limit", async () => {
  let listener = null;
  let watched = null;
  const db = {
    onChange(handler, options) {
      listener = handler.onChange;
      watched = options.tables;
      return () => {
        listener = null;
      };
    },
  };
  let scans = 0;
  const source = createLibraryMediaSource(db, USER, {
    maxAgeMs: 60_000,
    scan: async () => [`scan-${++scans}`],
  });
  assert.deepEqual(watched, ["cards", "generation_jobs", "sources", "projects"]);

  assert.deepEqual(await source.read(), ["scan-1"]);
  assert.deepEqual(await source.read(), ["scan-1"]);
  listener({ changedTables: ["ps_data__cards"] });
  assert.deepEqual(await source.read(), ["scan-2"]);
  source.invalidate();
  assert.deepEqual(await source.read(), ["scan-3"]);
  assert.equal(scans, 3);

  source.dispose();
  assert.equal(listener, null);
});

test("a failed scan is retried on the next read", async () => {
  const db = { onChange: () => () => {} };
  let fail = true;
  const source = createLibraryMediaSource(db, USER, {
    scan: async () => {
      if (fail) throw new Error("database busy");
      return ["ok"];
    },
  });
  await assert.rejects(source.read(), /database busy/);
  fail = false;
  assert.deepEqual(await source.read(), ["ok"]);
});

test("an old scan ages out", async () => {
  const db = { onChange: () => () => {} };
  let scans = 0;
  const source = createLibraryMediaSource(db, USER, { maxAgeMs: 0, scan: async () => [`scan-${++scans}`] });
  await source.read();
  await new Promise((resolve) => setTimeout(resolve, 2));
  assert.deepEqual(await source.read(), ["scan-2"]);
});
