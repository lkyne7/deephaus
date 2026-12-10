import assert from 'node:assert/strict';
import test from 'node:test';
import { fullSchema } from './full-schema.mjs';

// "Study first" and "Study last" (move_new_cards) and their undo
// (restore_card_positions): unstudied cards move within their own deck's line,
// studied cards and other people's cards stay where they are.
const owner = '10000000-0000-4000-8000-000000000061';
const other = '10000000-0000-4000-8000-000000000062';
const deck = '20000000-0000-4000-8000-000000000061';
const second = '20000000-0000-4000-8000-000000000062';
const theirs = '20000000-0000-4000-8000-000000000063';
const card = (n) => `30000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values('${owner}','owner@example.test'),('${other}','other@example.test');
    insert into projects(id,user_id,name,deck_name) values
      ('${deck}','${owner}','Mine','Mine'),('${second}','${owner}','Second','Second'),('${theirs}','${other}','Theirs','Theirs');
    insert into sources(id,project_id,type,user_id) values
      ('${deck}','${deck}','text','${owner}'),('${second}','${second}','text','${owner}'),('${theirs}','${theirs}','text','${other}');
    insert into generation_jobs(id,source_id) values('${deck}','${deck}'),('${second}','${second}'),('${theirs}','${theirs}');
    insert into cards(id,job_id,type,front,back,cloze_text,sort_order) values
      ('${card(1)}','${deck}','basic','One','A',null,1),
      ('${card(2)}','${deck}','basic','Two','A',null,2),
      ('${card(3)}','${deck}','basic','Studied','A',null,3),
      ('${card(4)}','${deck}','cloze',null,null,'{{c1::One}} {{c2::two}} {{c3::three}}',4),
      ('${card(5)}','${deck}','basic','Suspended','A',null,5),
      ('${card(6)}','${second}','basic','Six','A',null,10),
      ('${card(7)}','${second}','basic','Seven','A',null,11),
      ('${card(8)}','${theirs}','basic','Theirs','A',null,1);
    insert into card_reviews(card_id,user_id,cloze_ord,due,state,reps,last_review,suspended) values
      ('${card(3)}','${owner}',0,now(),2,1,now(),false),
      ('${card(4)}','${owner}',1,now(),2,1,now(),false),
      ('${card(5)}','${owner}',0,now(),0,0,null,true);
  `);
}

async function as(db, role, id = '') {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','${role}',false); set role ${role};`);
}

async function move(db, ids, first, user = owner) {
  const { rows } = await db.query('select move_new_cards($1,$2::uuid[],$3) as result', [user, ids, first]);
  return rows[0].result;
}

async function line(db, deckId) {
  const { rows } = await db.query(
    `select c.id from cards c join generation_jobs gj on gj.id=c.job_id join sources s on s.id=gj.source_id
     where s.project_id=$1 order by c.sort_order, c.id`, [deckId]);
  return rows.map((row) => Number(row.id.slice(-2)));
}

async function withDb(run) {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await as(db, 'authenticated', owner);
    await run(db);
  } finally { await db.close(); }
}

test('study first puts unstudied cards at the front in the order they had', () => withDb(async (db) => {
  // Asked for out of order, with a studied card and a suspended one among them.
  const result = await move(db, [card(5), card(4), card(3), card(2)], true);
  assert.equal(result.moved, 3);
  assert.equal(result.studied, 1);
  assert.equal(result.suspended, 1);
  assert.deepEqual(await line(db, deck), [2, 4, 5, 1, 3]);
  // The suspended card can't come up; the cloze has two gaps left to learn.
  assert.deepEqual(result.decks, [{ id: deck, cards: 2, gaps: 3 }]);

  const queue = await db.query('select id from fetch_new_study_cards($1,$2,50)', [deck, owner]);
  assert.deepEqual(queue.rows.map((row) => row.id), [card(2), card(4), card(1)]);
}));

test('study last puts them behind the rest, and each deck keeps to itself', () => withDb(async (db) => {
  const result = await move(db, [card(1), card(6)], false);
  assert.equal(result.moved, 2);
  assert.deepEqual(await line(db, deck), [2, 3, 4, 5, 1]);
  assert.deepEqual(await line(db, second), [7, 6]);
  assert.equal(result.decks.length, 2);
}));

test('undo puts every card back', () => withDb(async (db) => {
  const before = (await db.query('select id, sort_order from cards order by id')).rows;
  const { previous } = await move(db, [card(2), card(4), card(7)], true);
  const { rows } = await db.query('select restore_card_positions($1,$2::jsonb) as n', [owner, JSON.stringify(previous)]);
  assert.equal(rows[0].n, 3);
  assert.deepEqual((await db.query('select id, sort_order from cards order by id')).rows, before);
}));

test('a move is not an edit', () => withDb(async (db) => {
  await db.exec('reset role');
  const versions = async () => (await db.query('select count(*)::int as n from card_content_versions')).rows[0].n;
  const before = await versions();
  await as(db, 'authenticated', owner);
  await move(db, [card(1), card(2)], false);
  await db.exec('reset role');
  assert.equal(await versions(), before);
  assert.equal((await db.query('select count(*)::int as n from cards where user_edited')).rows[0].n, 0);
}));

test("nobody can move another person's cards", () => withDb(async (db) => {
  assert.equal((await move(db, [card(8)], true)).moved, 0);
  await assert.rejects(move(db, [card(8)], true, other), /Not allowed/);
  await assert.rejects(
    db.query('select restore_card_positions($1,$2::jsonb)', [other, JSON.stringify([{ id: card(8), sort_order: 99 }])]),
    /Not allowed/,
  );
  const own = await db.query('select restore_card_positions($1,$2::jsonb) as n', [owner, JSON.stringify([{ id: card(8), sort_order: 99 }])]);
  assert.equal(own.rows[0].n, 0);
  await as(db, 'anon');
  await assert.rejects(move(db, [card(1)], true), /permission denied/);
  await db.exec('reset role');
  assert.equal((await db.query('select sort_order from cards where id=$1', [card(8)])).rows[0].sort_order, 1);
}));

test('app tokens (the service role) can move cards for their owner', () => withDb(async (db) => {
  await as(db, 'service_role');
  assert.equal((await move(db, [card(2), card(8)], true)).moved, 1);
}));

test('new cards join the end unless a person chose otherwise', () => withDb(async (db) => {
  await db.exec(`reset role; insert into user_study_settings(user_id) values('${owner}')`);
  const { rows } = await db.query('select new_card_placement from user_study_settings where user_id=$1', [owner]);
  assert.equal(rows[0].new_card_placement, 'end');
  await assert.rejects(db.exec(`update user_study_settings set new_card_placement='middle'`), /check/);
}));
