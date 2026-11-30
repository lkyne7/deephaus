import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const author = '10000000-0000-4000-8000-000000000041';
const stranger = '10000000-0000-4000-8000-000000000042';
const authorDeck = '20000000-0000-4000-8000-000000000041';
const publication = '30000000-0000-4000-8000-000000000041';
const missing = '30000000-0000-4000-8000-000000000049';
const first = 'a0000000-0000-4000-8000-000000000001';
const second = 'a0000000-0000-4000-8000-000000000002';

async function asUser(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values ('${author}','author@example.test'),('${stranger}','stranger@example.test');
    insert into projects(id,user_id,name,deck_name) values ('${authorDeck}','${author}','Cardiology','Cardiology');
    insert into deck_publications(id,publisher_id,source_project_id,title,card_count,version)
      values('${publication}','${author}','${authorDeck}','Cardiology',2,3);
  `);
}

const claim = async (db, token, deck = publication) =>
  (await db.query('select public.claim_deck_write($1, $2) as ok', [deck, token])).rows[0].ok;
const release = (db, token) => db.query('select public.release_deck_write($1, $2)', [publication, token]);
const lockOf = async (db) =>
  (await db.query('select write_lock from deck_publications where id = $1', [publication])).rows[0]?.write_lock ?? null;

test('one writer holds a shared deck at a time, until it releases', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, author);
    assert.equal(await claim(db, first), true);
    assert.equal(await claim(db, second), false);
    // Claiming again with the same token keeps it.
    assert.equal(await claim(db, first), true);
    // Only the holder's token releases it.
    await release(db, second);
    assert.equal(await lockOf(db), first);
    await release(db, first);
    assert.equal(await lockOf(db), null);
    assert.equal(await claim(db, second), true);
    // Taking the lock leaves the version alone.
    assert.equal((await db.query('select version from deck_publications')).rows[0].version, 3);
  } finally { await db.close(); }
});

test('a claim from a writer that died lapses on its own', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, author);
    assert.equal(await claim(db, first), true);
    await db.exec(`reset role; update deck_publications set write_locked_at = now() - interval '7 minutes'`);
    await asUser(db, author);
    assert.equal(await claim(db, second), true);
    assert.equal(await lockOf(db), second);
  } finally { await db.close(); }
});

test('only someone who may change the deck can claim it, and a missing deck says so', async () => {
  // As on Supabase, where every new function starts out callable by anon.
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await asUser(db, stranger);
    assert.notEqual(await claim(db, first), true);
    await db.exec('reset role');
    assert.equal(await lockOf(db), null);

    await db.exec(`set role service_role`);
    assert.equal(await claim(db, first), true);
    assert.equal(await claim(db, first, missing), null);

    await db.exec('reset role; set role anon');
    await assert.rejects(claim(db, second), /permission denied/);
    await assert.rejects(release(db, first), /permission denied/);
  } finally { await db.close(); }
});
