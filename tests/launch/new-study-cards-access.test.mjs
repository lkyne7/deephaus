import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

// The per-deck study counts (count_new_study_cards, fetch_new_study_cards,
// count_due_study_cards, count_new_reviews_today_for_deck) run as their owner
// (row security per row made large decks time out) and check up front what
// row security used to: the caller is p_user_id and owns the deck.
const owner = '10000000-0000-4000-8000-000000000041';
const other = '10000000-0000-4000-8000-000000000042';
const deck = '20000000-0000-4000-8000-000000000041';
const otherDeck = '20000000-0000-4000-8000-000000000042';
const studied = '30000000-0000-4000-8000-000000000041';
const fresh = '30000000-0000-4000-8000-000000000042';
const cloze = '30000000-0000-4000-8000-000000000043';
const suspended = '30000000-0000-4000-8000-000000000044';

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values('${owner}','owner@example.test'),('${other}','other@example.test');
    insert into projects(id,user_id,name,deck_name) values
      ('${deck}','${owner}','Mine','Mine'),('${otherDeck}','${other}','Theirs','Theirs');
    insert into sources(id,project_id,type,user_id) values
      ('${deck}','${deck}','text','${owner}'),('${otherDeck}','${otherDeck}','text','${other}');
    insert into generation_jobs(id,source_id) values('${deck}','${deck}'),('${otherDeck}','${otherDeck}');
    insert into cards(id,job_id,type,front,back,cloze_text,sort_order) values
      ('${studied}','${deck}','basic','Studied','A',null,1),
      ('${fresh}','${deck}','basic','Fresh','A',null,2),
      ('${cloze}','${deck}','cloze',null,null,'{{c1::One}} and {{c2::two}}',3),
      ('${suspended}','${deck}','basic','Suspended','A',null,4),
      ('40000000-0000-4000-8000-000000000041','${otherDeck}','basic','Theirs','A',null,1);
    insert into card_reviews(card_id,user_id,cloze_ord,due,state,reps,last_review,suspended) values
      ('${studied}','${owner}',0,now() + interval '3 days',2,1,now(),false),
      ('${cloze}','${owner}',1,now() + interval '3 days',2,1,now(),false),
      ('${suspended}','${owner}',0,now(),0,0,null,true),
      ('${fresh}','${other}',0,now() - interval '1 day',2,1,now(),false);
    -- The studied card is due now; one card was first studied today.
    update card_reviews set due = now() - interval '1 hour' where card_id = '${studied}';
    insert into review_logs(card_id,user_id,cloze_ord,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review) values
      ('${studied}','${owner}',0,3,0,now(),1,5,0,0,1,now());
  `);
}

async function asUser(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function asServiceRole(db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);
    select set_config('request.jwt.claim.role','service_role',false); set role service_role;`);
}

async function newCards(db, deckId, userId) {
  const counts = await db.query(
    `select count_new_study_cards($1,$2)::int as n,
            count_due_study_cards($1,$2,now())::int as due,
            count_new_reviews_today_for_deck($1,$2,now() - interval '12 hours')::int as today`,
    [deckId, userId],
  );
  const rows = await db.query('select id from fetch_new_study_cards($1,$2,50)', [deckId, userId]);
  const { n, due, today } = counts.rows[0];
  return { count: n, due, today, ids: rows.rows.map((row) => row.id) };
}

const none = { count: 0, due: 0, today: 0, ids: [] };
// A fresh card and c2 of the cloze are new; the studied card and the
// suspended one are not. The studied card is due and was first studied today.
const expected = { count: 2, due: 1, today: 1, ids: [fresh, cloze] };

test('the owner gets their new cards, the same as a direct connection', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    assert.deepEqual(await newCards(db, deck, owner), expected);
    await asUser(db, owner);
    assert.deepEqual(await newCards(db, deck, owner), expected);
  } finally { await db.close(); }
});

test("nobody else gets another person's new cards", async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asUser(db, other);
    // Asking as the owner, about the owner's deck.
    assert.deepEqual(await newCards(db, deck, owner), none);
    // Asking for themself, about the owner's deck (they have a review row on one of its cards).
    assert.deepEqual(await newCards(db, deck, other), none);
    // Their own deck still works.
    assert.equal((await newCards(db, otherDeck, other)).count, 1);
  } finally { await db.close(); }
});

test('the service role (app tokens) gets what it got before', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asServiceRole(db);
    assert.deepEqual(await newCards(db, deck, owner), expected);
  } finally { await db.close(); }
});

test('signed-out visitors cannot call any of them', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await db.exec(`reset role; select set_config('request.jwt.claim.role','anon',false); set role anon;`);
    await assert.rejects(db.query('select count_new_study_cards($1,$2)', [deck, owner]), /permission denied/);
    await assert.rejects(db.query('select * from fetch_new_study_cards($1,$2,5)', [deck, owner]), /permission denied/);
    await assert.rejects(db.query('select count_due_study_cards($1,$2,now())', [deck, owner]), /permission denied/);
    await assert.rejects(
      db.query('select count_new_reviews_today_for_deck($1,$2,now())', [deck, owner]),
      /permission denied/,
    );
  } finally { await db.close(); }
});

test('all four run as their owner, so row security is not applied per row', async () => {
  const { db } = await fullSchema();
  try {
    const { rows } = await db.query(`select proname, prosecdef from pg_proc
      where proname in ('count_new_study_cards','fetch_new_study_cards','count_due_study_cards','count_new_reviews_today_for_deck')
      order by proname`);
    assert.deepEqual(rows, [
      { proname: 'count_due_study_cards', prosecdef: true },
      { proname: 'count_new_reviews_today_for_deck', prosecdef: true },
      { proname: 'count_new_study_cards', prosecdef: true },
      { proname: 'fetch_new_study_cards', prosecdef: true },
    ]);
  } finally { await db.close(); }
});
