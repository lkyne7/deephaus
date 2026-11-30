import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const owner = '10000000-0000-4000-8000-000000000031';
const maintainer = '10000000-0000-4000-8000-000000000032';
const learner = '10000000-0000-4000-8000-000000000033';
const stranger = '10000000-0000-4000-8000-000000000034';
const ownerDeck = '20000000-0000-4000-8000-000000000031';
const publication = '30000000-0000-4000-8000-000000000031';
const suggestion = '70000000-0000-4000-8000-000000000031';
const sourceCard = '50000000-0000-4000-8000-000000000031';

async function as(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${owner}','o@example.test'),('${maintainer}','m@example.test'),('${learner}','l@example.test'),('${stranger}','s@example.test');
    insert into projects(id,user_id,name,deck_name) values('${ownerDeck}','${owner}','Cardiology','Cardiology');
    insert into deck_publications(id,publisher_id,source_project_id,title,card_count)
      values('${publication}','${owner}','${ownerDeck}','Cardiology',1);
    insert into deck_members(publication_id,user_id,role,invited_by) values('${publication}','${maintainer}','maintainer','${owner}');
    insert into deck_suggestions(id,publication_id,author_id,base_version,note)
      values('${suggestion}','${publication}','${learner}',1,'Fix the murmur card');
    insert into deck_suggestion_items(suggestion_id,op,source_card_id,kind,base,proposed,base_revision)
      values('${suggestion}','edit','${sourceCard}','content_error','{"back":"TR"}','{"back":"MR"}',1);
  `);
}

test('a new listing makes its publisher the owner', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    const members = (await db.query('select user_id, role, status from deck_members order by role desc')).rows;
    assert.deepEqual(members, [
      { user_id: owner, role: 'owner', status: 'active' },
      { user_id: maintainer, role: 'maintainer', status: 'active' },
    ]);
  } finally { await db.close(); }
});

test('suggestions are read by their author and the deck maintainers only', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    for (const [who, count] of [[learner, 1], [owner, 1], [maintainer, 1], [stranger, 0]]) {
      await as(db, who);
      assert.equal((await db.query('select * from deck_suggestions')).rows.length, count, who);
      assert.equal((await db.query('select * from deck_suggestion_items')).rows.length, count, who);
    }
    // Nobody writes them directly; the API does.
    await as(db, learner);
    await assert.rejects(
      db.query(`insert into deck_suggestions(publication_id,author_id,base_version) values($1,$2,1)`, [publication, learner]),
      /row-level security/,
    );
  } finally { await db.close(); }
});

test('an invited maintainer has no say until they accept', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await db.exec(`update deck_members set status='invited' where user_id='${maintainer}'`);
    await as(db, maintainer);
    assert.equal((await db.query('select public.is_deck_maintainer($1) ok', [publication])).rows[0].ok, false);
    assert.equal((await db.query('select * from deck_suggestions')).rows.length, 0);
    // They can see their own invitation, and others can't.
    assert.equal((await db.query('select * from deck_members where user_id=$1', [maintainer])).rows.length, 1);
    await as(db, stranger);
    assert.equal((await db.query('select * from deck_members where user_id=$1', [maintainer])).rows.length, 0);
  } finally { await db.close(); }
});

test('suggestion items must say what they change', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await assert.rejects(
      db.query(`insert into deck_suggestion_items(suggestion_id,op,proposed) values($1,'edit','{}')`, [suggestion]),
      /check/,
    );
    await db.query(`insert into deck_suggestion_items(suggestion_id,op,proposed) values($1,'add','{"front":"Q"}')`, [suggestion]);
    await assert.rejects(
      db.query(`insert into deck_suggestion_items(suggestion_id,op,source_card_id,base,proposed) values($1,'remove',$2,'{}','{}')`, [suggestion, sourceCard]),
      /check/,
    );
  } finally { await db.close(); }
});

test('people read and mark only their own notifications', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await db.exec(`insert into notifications(user_id,kind,publication_id,suggestion_id,actor_id)
      values('${learner}','suggestion_accepted','${publication}','${suggestion}','${maintainer}')`);
    await as(db, stranger);
    assert.equal((await db.query('select * from notifications')).rows.length, 0);
    await db.query('update notifications set read_at = now()');
    await as(db, learner);
    const [row] = (await db.query('select read_at from notifications')).rows;
    assert.equal(row.read_at, null);
    await db.query('update notifications set read_at = now()');
    assert.ok((await db.query('select read_at from notifications')).rows[0].read_at);
  } finally { await db.close(); }
});

test('a suggestion can keep its AI check', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await db.query(`update deck_suggestions set ai_check = $1, ai_checked_at = now() where id = $2`, [
      JSON.stringify({ verdict: 'looks_right', summary: 'Fine', items: [] }),
      suggestion,
    ]);
    const [row] = (await db.query('select ai_check from deck_suggestions')).rows;
    assert.equal(row.ai_check.verdict, 'looks_right');
  } finally { await db.close(); }
});
