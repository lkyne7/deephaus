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
const { getLocalExamDetail } = await import("../dist/queries/exams.js");

function replica() {
  const db = sqliteDb();
  db.insert("projects", { id: "deck", user_id: "u", name: "Medicine" });
  db.insert("sources", { id: "s", project_id: "deck", user_id: "u" });
  db.insert("generation_jobs", { id: "j", source_id: "s" });
  const card = (id, sort_order, tags) =>
    db.insert("cards", { id, job_id: "j", type: "basic", front: id, sort_order, tags: JSON.stringify(tags) });
  card("parent", 0, ["Cardiology"]);
  card("child", 1, ["Cardiology::Arrhythmia"]);
  card("grandchild", 2, ["Cardiology::Arrhythmia::AF"]);
  // Starts with the same letters but is a different tag.
  card("lookalike", 3, ["Cardiology II"]);
  card("other", 4, ["Renal"]);
  // LIKE wildcards in a tag must not match other tags.
  card("wild", 5, ["#AK_Step1::Pharm"]);
  card("wild-miss", 6, ["#AKxStep1::Pharm"]);
  return db;
}

const ids = (result) => result.cards.map((card) => card.id);

test("a tag filter takes the tag and its subtags, not lookalike tags", async () => {
  const db = replica();
  assert.deepEqual(ids(await browseLocalCards(db, { tag: "Cardiology" })), ["parent", "child", "grandchild"]);
  assert.deepEqual(ids(await browseLocalCards(db, { tag: "Cardiology::Arrhythmia" })), ["child", "grandchild"]);
  assert.deepEqual(ids(await browseLocalCards(db, { tag: "Cardiology::Arrhythmia::AF" })), ["grandchild"]);
  assert.deepEqual(ids(await browseLocalCards(db, { tag: "Cardio" })), []);
});

test("underscores and percent signs in a tag filter are literal", async () => {
  const db = replica();
  assert.deepEqual(ids(await browseLocalCards(db, { tag: "#AK_Step1" })), ["wild"]);
});

test("select all honours a parent tag filter", async () => {
  const result = await browseLocalCardTargets(replica(), { tag: "Cardiology" });
  assert.deepEqual(result.ids, ["parent", "child", "grandchild"]);
  assert.equal(result.total, 3);
});

test("an exam on a parent tag covers its subtags", async () => {
  const db = replica();
  db.insert("exams", {
    id: "exam",
    user_id: "u",
    name: "Cardio block",
    exam_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    timezone: "UTC",
    target_recall: 0.9,
    selection_spec: JSON.stringify({ tags: ["Cardiology::Arrhythmia", "Renal"] }),
  });
  const detail = await getLocalExamDetail(db, "exam");
  assert.equal(detail.snapshot.total, 3);
});
