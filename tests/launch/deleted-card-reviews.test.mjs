import { fullSchema } from "./full-schema.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const deck = (n) => `20000000-0000-4000-8000-00000000000${n}`;
const card = (n) => `50000000-0000-4000-8000-00000000000${n}`;
const log = (n) => `60000000-0000-4000-8000-00000000000${n}`;

const LOG_COLUMNS =
  "id,card_id,user_id,cloze_ord,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review";
const logRow = (n, cardN, user, rating, day) =>
  `('${log(n)}','${card(cardN)}','${user}',0,${rating},2,'2026-12-2${day}T09:00:00Z',12.5,5.5,3,1,9,'2026-12-1${day}T09:00:00Z')`;

async function setup() {
  const { db } = await fullSchema();
  await db.exec(`
    insert into auth.users(id,email) values('${owner}','owner@example.test'),('${other}','other@example.test');
    insert into public.projects(id,user_id,name,deck_name) values
      ('${deck(1)}','${owner}','Owner deck','Owner deck'),('${deck(2)}','${other}','Other deck','Other deck');
    insert into public.sources(id,user_id,project_id,type) values
      ('${deck(1)}','${owner}','${deck(1)}','apkg'),('${deck(2)}','${other}','${deck(2)}','text');
    insert into public.generation_jobs(id,source_id) values('${deck(1)}','${deck(1)}'),('${deck(2)}','${deck(2)}');
    insert into public.cards(id,job_id,type,front,back) values
      ('${card(1)}','${deck(1)}','basic','What does pepsin do?','Digests protein.'),
      ('${card(2)}','${deck(1)}','basic','Where is bile made?','In the liver.'),
      ('${card(3)}','${deck(1)}','basic','Never studied','Nobody answered this.'),
      ('${card(4)}','${deck(2)}','basic','What does pepsin do?','Digests protein.');
    insert into public.card_anki_notes(card_id,user_id,guid,note_type) values('${card(1)}','${owner}','Jq8;k]1!Ab','AnKingOverhaul');
    insert into public.review_logs(${LOG_COLUMNS}) values
      ${logRow(1, 1, owner, 3, 1)}, ${logRow(2, 1, owner, 1, 2)}, ${logRow(3, 2, owner, 4, 3)}, ${logRow(4, 4, other, 3, 4)};
    update public.review_logs set hint_used=true, surface='ios', response_ms=4200, desired_retention=0.9,
      response_payload='{"card":{"front":"What does pepsin do?"}}' where id='${log(2)}';
  `);
  return db;
}
const kept = async (db) =>
  (await db.query("select * from private.deleted_card_reviews order by review")).rows;
const keptCards = async (db) =>
  (await db.query("select * from private.deleted_cards order by card_id")).rows;
const hashOf = async (db, front, back) =>
  (await db.query("select private.card_content_hash('basic',$1,$2,null,null) as hash", [front, back]))
    .rows[0].hash;

test("deleting a card keeps its reviews and a record of the card, without its text", async () => {
  const db = await setup();
  try {
    // An edit first, so an earlier wording exists to be dropped too.
    await db.exec(`update cards set back='Breaks down protein.' where id='${card(1)}'`);
    assert.equal((await db.query("select count(*)::int as n from card_content_versions")).rows[0].n, 1);

    // The owner deletes it, as the web app does: one delete of the card.
    await db.exec(`
      set role authenticated;
      select set_config('request.jwt.claim.sub','${owner}',false);
      select set_config('request.jwt.claim.role','authenticated',false);
      delete from cards where id='${card(1)}';
    `);
    // What was kept is not theirs, or anyone's, to read through the API.
    await assert.rejects(db.query("select * from private.deleted_card_reviews"), /permission denied/);
    await assert.rejects(db.query("select * from private.deleted_cards"), /permission denied/);
    await db.exec("reset role;");

    // Gone for the app, as before.
    const live = await db.query(`select count(*)::int as n from review_logs where card_id='${card(1)}'`);
    assert.equal(live.rows[0].n, 0);
    assert.equal((await db.query("select count(*)::int as n from card_content_versions")).rows[0].n, 0);
    assert.equal((await db.query("select count(*)::int as n from card_anki_notes")).rows[0].n, 0);

    // Both answers kept, with what was recorded about them.
    const rows = await kept(db);
    assert.deepEqual(rows.map((row) => row.id), [log(1), log(2)]);
    assert.ok(rows.every((row) => row.card_id === card(1) && row.user_id === owner));
    const back = await db.query(
      `select r.* from private.deleted_card_reviews k,
         jsonb_populate_record(null::public.review_logs, k.log) r where k.id=$1`,
      [log(2)],
    );
    const again = back.rows[0];
    assert.deepEqual(
      [again.rating, again.hint_used, again.surface, again.response_ms, again.desired_retention, again.stability],
      [1, true, "ios", 4200, 0.9, 12.5],
    );
    assert.equal(new Date(again.review).toISOString(), "2026-12-12T09:00:00.000Z");
    // The stored reply to the app, which can quote the card, is not kept.
    assert.equal("response_payload" in rows[1].log, false);

    // The card is recorded by what it was, not what it said.
    const cards = await keptCards(db);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].card_id, card(1));
    assert.equal(cards[0].user_id, owner);
    assert.equal(cards[0].job_id, deck(1));
    assert.equal(cards[0].type, "basic");
    assert.equal(cards[0].anki_guid, "Jq8;k]1!Ab");
    assert.equal(cards[0].anki_note_type, "AnKingOverhaul");
    assert.equal(cards[0].content_hash, await hashOf(db, "What does pepsin do?", "Breaks down protein."));
    const everything = JSON.stringify([rows, cards]);
    for (const wording of ["pepsin", "protein"]) assert.equal(everything.includes(wording), false);
  } finally {
    await db.close();
  }
});

test("a device that deletes the review logs before the card leaves the same record", async () => {
  const db = await setup();
  try {
    await db.exec(`
      set role authenticated;
      select set_config('request.jwt.claim.sub','${owner}',false);
      select set_config('request.jwt.claim.role','authenticated',false);
      delete from card_reviews where card_id='${card(2)}';
      delete from review_logs where id='${log(3)}';
      delete from cards where id='${card(2)}';
      reset role;
    `);
    assert.deepEqual((await kept(db)).map((row) => row.id), [log(3)]);
    const cards = await keptCards(db);
    assert.deepEqual(cards.map((row) => row.card_id), [card(2)]);
    assert.equal(cards[0].content_hash, await hashOf(db, "Where is bile made?", "In the liver."));
    assert.equal(cards[0].anki_guid, null);
  } finally {
    await db.close();
  }
});

test("deleting a deck keeps the reviews of its cards; a card nobody reviewed leaves nothing", async () => {
  const db = await setup();
  try {
    await db.exec(`delete from projects where id='${deck(1)}'`);
    assert.equal((await db.query(`select count(*)::int as n from cards where job_id='${deck(1)}'`)).rows[0].n, 0);
    assert.deepEqual((await kept(db)).map((row) => row.id), [log(1), log(2), log(3)]);
    assert.deepEqual((await keptCards(db)).map((row) => row.card_id), [card(1), card(2)]);
    // Somebody else's deck and history are untouched.
    assert.equal((await db.query(`select count(*)::int as n from review_logs where user_id='${other}'`)).rows[0].n, 1);
  } finally {
    await db.close();
  }
});

test("a card brought back under the same id and deleted again is kept once", async () => {
  const db = await setup();
  try {
    await db.exec(`
      delete from cards where id='${card(2)}';
      insert into public.cards(id,job_id,type,front,back) values('${card(2)}','${deck(1)}','basic','Where is bile made?','The liver.');
      insert into public.review_logs(${LOG_COLUMNS}) values ${logRow(3, 2, owner, 4, 3)}, ${logRow(5, 2, owner, 3, 5)};
      delete from cards where id='${card(2)}';
    `);
    assert.deepEqual((await kept(db)).map((row) => row.id), [log(3), log(5)]);
    const cards = await keptCards(db);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].content_hash, await hashOf(db, "Where is bile made?", "The liver."));
  } finally {
    await db.close();
  }
});

test("deleting an account keeps nothing, including what was kept from earlier deletions", async () => {
  const db = await setup();
  try {
    await db.exec(`
      delete from cards where id in ('${card(1)}','${card(4)}');
    `);
    assert.equal((await kept(db)).length, 3);
    assert.equal((await keptCards(db)).length, 2);

    // The account route files the request, then the auth user is deleted.
    await db.exec(`
      insert into public.account_deletion_requests(user_id) values('${owner}');
      delete from auth.users where id='${owner}';
    `);
    assert.equal((await db.query(`select count(*)::int as n from cards where job_id='${deck(1)}'`)).rows[0].n, 0);
    assert.equal((await db.query(`select count(*)::int as n from review_logs where user_id='${owner}'`)).rows[0].n, 0);
    // Only the other person's kept history is left.
    assert.deepEqual((await kept(db)).map((row) => [row.id, row.user_id]), [[log(4), other]]);
    assert.deepEqual((await keptCards(db)).map((row) => [row.card_id, row.user_id]), [[card(4), other]]);

    // A request on file is enough: nothing is kept while deletion is pending.
    await db.exec(`
      insert into public.cards(id,job_id,type,front,back) values('${card(5)}','${deck(2)}','basic','Q','A');
      insert into public.review_logs(${LOG_COLUMNS}) values ${logRow(6, 5, other, 3, 6)};
      insert into public.account_deletion_requests(user_id) values('${other}');
      delete from projects where id='${deck(2)}';
    `);
    assert.deepEqual((await kept(db)).map((row) => row.id), [log(4)]);
    assert.deepEqual((await keptCards(db)).map((row) => row.card_id), [card(4)]);
  } finally {
    await db.close();
  }
});
