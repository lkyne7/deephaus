import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

// get_study_deck_summaries and get_deck_scheduled_reviews run as their owner
// (row security per row took seconds on a 28,000-card deck) and check up
// front what row security used to: the caller is p_user_id and owns the deck.
const owner = '10000000-0000-4000-8000-000000000051';
const other = '10000000-0000-4000-8000-000000000052';
const deck = '20000000-0000-4000-8000-000000000051';
const secondDeck = '20000000-0000-4000-8000-000000000053';
const otherDeck = '20000000-0000-4000-8000-000000000052';
const due = '30000000-0000-4000-8000-000000000051';
const fresh = '30000000-0000-4000-8000-000000000052';
const later = '30000000-0000-4000-8000-000000000053';
const suspended = '30000000-0000-4000-8000-000000000054';

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values('${owner}','owner@example.test'),('${other}','other@example.test');
    insert into projects(id,user_id,name,deck_name) values
      ('${deck}','${owner}','Mine','Mine'),('${secondDeck}','${owner}','Second','Second'),('${otherDeck}','${other}','Theirs','Theirs');
    insert into sources(id,project_id,type,user_id) values
      ('${deck}','${deck}','text','${owner}'),('${secondDeck}','${secondDeck}','text','${owner}'),('${otherDeck}','${otherDeck}','text','${other}');
    insert into generation_jobs(id,source_id) values('${deck}','${deck}'),('${secondDeck}','${secondDeck}'),('${otherDeck}','${otherDeck}');
    insert into cards(id,job_id,type,front,back,cloze_text,sort_order) values
      ('${due}','${deck}','basic','Due','A',null,1),
      ('${fresh}','${deck}','basic','Fresh','A',null,2),
      ('${later}','${deck}','basic','Later','A',null,3),
      ('${suspended}','${deck}','basic','Suspended','A',null,4),
      ('40000000-0000-4000-8000-000000000053','${secondDeck}','basic','Second','A',null,1),
      ('40000000-0000-4000-8000-000000000051','${otherDeck}','basic','Theirs','A',null,1);
    insert into card_reviews(card_id,user_id,cloze_ord,due,state,reps,lapses,stability,difficulty,scheduled_days,last_review,suspended) values
      ('${due}','${owner}',0,now() - interval '1 hour',2,3,1,12.5,5.5,10,now() - interval '10 days',false),
      ('${later}','${owner}',0,now() + interval '5 days',2,1,0,4,6,5,now(),false),
      ('${suspended}','${owner}',0,now() - interval '1 day',2,2,0,8,5,7,now() - interval '8 days',true),
      ('${fresh}','${owner}',0,now(),0,0,0,0,0,0,null,false),
      -- Someone else's schedule on one of the owner's cards (a shared deck leaves these).
      ('${due}','${other}',0,now() - interval '1 day',2,1,0,3,5,2,now() - interval '3 days',false),
      ('40000000-0000-4000-8000-000000000051','${other}',0,now() - interval '1 day',2,1,0,3,5,2,now() - interval '3 days',false);
    insert into review_logs(card_id,user_id,cloze_ord,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review) values
      ('${later}','${owner}',0,3,0,now(),1,5,0,0,1,now());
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

async function summaries(db, userId, deckIds = null) {
  const { rows } = await db.query(
    `select project_id, card_count::int, due_count::int, new_card_count::int, new_studied_today::int,
            review_due_count::int, learning_due_count::int, reviews_today::int
     from get_study_deck_summaries($1, now(), now() - interval '12 hours', $2) order by project_id`,
    [userId, deckIds],
  );
  return rows;
}

async function scheduled(db, deckId, userId) {
  const { rows } = await db.query('select get_deck_scheduled_reviews($1,$2) as reviews', [deckId, userId]);
  return rows[0].reviews;
}

// Four cards: one due review, one review due later (first studied today), one
// suspended, one never studied.
const mine = {
  project_id: deck, card_count: 4, due_count: 1, new_card_count: 1, new_studied_today: 1,
  review_due_count: 1, learning_due_count: 0, reviews_today: 0,
};
const second = {
  project_id: secondDeck, card_count: 1, due_count: 0, new_card_count: 1, new_studied_today: 0,
  review_due_count: 0, learning_due_count: 0, reviews_today: 0,
};

test('the owner gets their deck summaries, the same as a direct connection', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    assert.deepEqual(await summaries(db, owner), [mine, second]);
    await asUser(db, owner);
    assert.deepEqual(await summaries(db, owner), [mine, second]);
    assert.deepEqual(await summaries(db, owner, [deck]), [mine]);
  } finally { await db.close(); }
});

test("nobody else gets another person's deck summaries", async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asUser(db, other);
    // Asking as the owner.
    assert.deepEqual(await summaries(db, owner), []);
    assert.deepEqual(await summaries(db, owner, [deck]), []);
    // Asking for themself about the owner's deck.
    assert.deepEqual(await summaries(db, other, [deck]), []);
    // Their own deck still works.
    assert.deepEqual((await summaries(db, other)).map((row) => row.project_id), [otherDeck]);
  } finally { await db.close(); }
});

test('the forecast gets a deck\'s scheduled reviews in one answer: no new or suspended ones', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asUser(db, owner);
    const reviews = await scheduled(db, deck, owner);
    assert.equal(reviews.length, 2);
    const first = reviews.find((row) => row.reps === 3);
    assert.deepEqual(
      { stability: first.stability, difficulty: first.difficulty, state: first.state, scheduled_days: first.scheduled_days,
        lapses: first.lapses, stability_fast: first.stability_fast, learning_steps: first.learning_steps },
      { stability: 12.5, difficulty: 5.5, state: 2, scheduled_days: 10, lapses: 1, stability_fast: null, learning_steps: 0 },
    );
    assert.ok(Date.parse(first.due) < Date.now());
    assert.ok(Date.parse(first.last_review) < Date.now());
    assert.deepEqual(Object.keys(first).sort(), [
      'difficulty', 'due', 'fsrs_version', 'lapses', 'last_review', 'learning_steps', 'reps',
      'scheduled_days', 'stability', 'stability_fast', 'state',
    ]);
    // A deck with nothing scheduled answers with an empty list, not null.
    assert.deepEqual(await scheduled(db, secondDeck, owner), []);
  } finally { await db.close(); }
});

test("nobody else gets another person's scheduled reviews", async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asUser(db, other);
    assert.deepEqual(await scheduled(db, deck, owner), []);
    // Their own schedule on the owner's card does not open the owner's deck.
    assert.deepEqual(await scheduled(db, deck, other), []);
    assert.equal((await scheduled(db, otherDeck, other)).length, 1);
  } finally { await db.close(); }
});

test('the service role (app tokens) gets what a direct connection gets', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asServiceRole(db);
    assert.deepEqual(await summaries(db, owner), [mine, second]);
    assert.equal((await scheduled(db, deck, owner)).length, 2);
  } finally { await db.close(); }
});

test('signed-out visitors cannot call either', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await db.exec(`reset role; select set_config('request.jwt.claim.role','anon',false); set role anon;`);
    await assert.rejects(db.query('select * from get_study_deck_summaries($1, now(), now(), null)', [owner]), /permission denied/);
    await assert.rejects(db.query('select get_deck_scheduled_reviews($1,$2)', [deck, owner]), /permission denied/);
  } finally { await db.close(); }
});

test('both run as their owner, so row security is not applied per row', async () => {
  const { db } = await fullSchema();
  try {
    const { rows } = await db.query(`select proname, prosecdef from pg_proc
      where proname in ('get_study_deck_summaries','get_deck_scheduled_reviews') order by proname`);
    assert.deepEqual(rows, [
      { proname: 'get_deck_scheduled_reviews', prosecdef: true },
      { proname: 'get_study_deck_summaries', prosecdef: true },
    ]);
  } finally { await db.close(); }
});
