import assert from "node:assert/strict";
import test from "node:test";
import { getLocalBrowseFilters, LOCAL_FILTER_TAG_LIMIT } from "../dist/queries/browse.js";

function recordingDb() {
  const queries = [];
  return {
    queries,
    getAll: async (sql, args) => {
      queries.push({ sql, args });
      return [];
    },
  };
}

test("filter tags stop at the API's 1,000 rows", async () => {
  assert.equal(LOCAL_FILTER_TAG_LIMIT, 1000);
  const db = recordingDb();
  await getLocalBrowseFilters(db);
  const tagQuery = db.queries.find(({ sql }) => /json_each/.test(sql));
  assert.match(tagQuery.sql, /ORDER BY tag\s+LIMIT 1000/);
});

test("the limit applies within one deck too", async () => {
  const db = recordingDb();
  await getLocalBrowseFilters(db, "deck-1");
  const tagQuery = db.queries.find(({ sql }) => /json_each/.test(sql));
  assert.match(tagQuery.sql, /WHERE p\.id = \?\s+ORDER BY tag\s+LIMIT 1000/);
  assert.deepEqual(tagQuery.args, ["deck-1"]);
});
