import { fullSchema } from "./full-schema.mjs";
import test from "node:test";
import assert from "node:assert/strict";

// Accounts outside the review_reconciliation rollout used to have a stale
// review refused with SQLSTATE 40001, which PostgREST reruns forever.

const u = "10000000-0000-4000-8000-000000000001";
const c = "20000000-0000-4000-8000-000000000001";
const event = (n) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (day, hour = 12) =>
  `2026-01-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;

const state = (day, reps) => ({
  due: at(day + 3),
  last_review: at(day),
  state: 2,
  stability: reps * 2,
  stability_fast: reps * 3,
  fsrs_version: 7,
  difficulty: 5,
  elapsed_days: 0,
  scheduled_days: 3,
  reps,
  lapses: 0,
  learning_steps: 0,
});

async function setup() {
  const { db } = await fullSchema();
  await db.exec(`
    insert into auth.users(id,email) values('${u}','owner@example.test');
    insert into public.projects(id,user_id,name,deck_name) values('${c}','${u}','Fixture','Fixture');
    insert into public.sources(id,user_id,project_id,type) values('${c}','${u}','${c}','text');
    insert into public.generation_jobs(id,source_id) values('${c}','${c}');
    insert into public.cards(id,job_id,type,front,back) values('${c}','${c}','basic','Question','Answer');
    select set_config('request.jwt.claim.sub','${u}',false);
    select set_config('request.jwt.claim.role','authenticated',false);
  `);
  return db;
}

async function answer(db, id, snapshot, expectedVersion) {
  const log = {
    ...snapshot,
    rating: 3,
    state: 0,
    due: snapshot.last_review,
    review: snapshot.last_review,
    raw_review: snapshot.last_review,
    last_elapsed_days: 0,
    base_version: expectedVersion,
    next_state: snapshot,
  };
  return (
    await db.query(
      `select apply_card_review($1::uuid,$2::uuid,0::smallint,$3,$4::uuid,$5::jsonb,$6::jsonb,'{}'::jsonb) as result`,
      [u, c, expectedVersion, event(id), JSON.stringify(snapshot), JSON.stringify(log)],
    )
  ).rows[0].result;
}

const card = async (db) =>
  (await db.query("select reps,version,last_review,winning_review_id from card_reviews")).rows[0];
const logIds = async (db) =>
  (await db.query("select id from review_logs order by id")).rows.map((row) => row.id);

test("the rollout is off by default, as in production", async () => {
  const db = await setup();
  try {
    const { rows } = await db.query("select enabled from launch_features where name='review_reconciliation'");
    assert.equal(rows[0].enabled, false);
  } finally { await db.close(); }
});

test("an older answer queued on a second device is kept as history and leaves the schedule alone", async () => {
  const db = await setup();
  try {
    // This device graded on day 5 and synced.
    await answer(db, 1, state(5, 1), 0);
    // The other device graded the same new card on day 2, offline, and uploads now.
    const late = await answer(db, 2, state(2, 1), 0);
    assert.equal(late.reconciliation, "history_only");
    const row = await card(db);
    assert.equal(new Date(row.last_review).toISOString(), new Date(at(5)).toISOString());
    assert.equal(row.winning_review_id, event(1));
    assert.deepEqual(await logIds(db), [event(1), event(2)]);
  } finally { await db.close(); }
});

test("a newer answer graded from a stale version sets the schedule", async () => {
  const db = await setup();
  try {
    await answer(db, 1, state(2, 1), 0);
    const late = await answer(db, 2, state(5, 1), 0);
    assert.equal(late.reconciliation, "authoritative");
    const row = await card(db);
    assert.equal(new Date(row.last_review).toISOString(), new Date(at(5)).toISOString());
    assert.equal(row.version, 2);
    assert.equal(row.winning_review_id, event(2));
    assert.deepEqual(await logIds(db), [event(1), event(2)]);
  } finally { await db.close(); }
});

test("a review whose row was removed on the server is applied as a first review", async () => {
  const db = await setup();
  try {
    const result = await answer(db, 1, state(5, 4), 3);
    assert.equal(result.reconciliation, "authoritative");
    assert.equal((await card(db)).reps, 4);
  } finally { await db.close(); }
});

test("a review graded from the current version takes the unchanged path", async () => {
  const db = await setup();
  try {
    await answer(db, 1, state(2, 1), 0);
    const next = await answer(db, 2, state(5, 2), 1);
    assert.equal(next.reconciliation, undefined);
    const row = await card(db);
    assert.deepEqual([row.reps, row.version, row.winning_review_id], [2, 2, event(2)]);
  } finally { await db.close(); }
});

test("replaying a reconciled review returns it without a second log", async () => {
  const db = await setup();
  try {
    await answer(db, 1, state(5, 1), 0);
    await answer(db, 2, state(2, 1), 0);
    await answer(db, 2, state(2, 1), 0);
    assert.deepEqual(await logIds(db), [event(1), event(2)]);
    assert.equal((await card(db)).version, 1);
  } finally { await db.close(); }
});

test("no function raises the code PostgREST reruns", async () => {
  const db = await setup();
  try {
    const { rows } = await db.query(`
      select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname in ('public','private') and p.prosrc like '%''40001''%'`);
    assert.deepEqual(rows, []);
    // The direct conflict still refuses, with a code that answers at once.
    await answer(db, 1, state(2, 1), 0);
    await assert.rejects(
      db.query(
        `select apply_card_review_legacy($1::uuid,$2::uuid,0::smallint,7,$3::uuid,$4::jsonb,$5::jsonb,'{}'::jsonb)`,
        [u, c, event(9), JSON.stringify(state(5, 2)), JSON.stringify({ ...state(5, 2), rating: 3, review: at(5), last_elapsed_days: 0 })],
      ),
      (error) => error.code === "PT409" && /Card review changed/.test(error.message),
    );
    await assert.rejects(
      db.query(`select restore_card_review($1::uuid,0::smallint,$2::uuid,true)`, [c, event(42)]),
      (error) => error.code === "PT409",
    );
  } finally { await db.close(); }
});
