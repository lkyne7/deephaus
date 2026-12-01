import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const author = '10000000-0000-4000-8000-000000000031';
const invited = '10000000-0000-4000-8000-000000000032';
const stranger = '10000000-0000-4000-8000-000000000033';
const authorDeck = '20000000-0000-4000-8000-000000000031';
const invitedDeck = '20000000-0000-4000-8000-000000000032';
const strangerDeck = '20000000-0000-4000-8000-000000000033';
const privateDeck = '30000000-0000-4000-8000-000000000031';
const publicDeck = '30000000-0000-4000-8000-000000000032';
const unlistedDeck = '30000000-0000-4000-8000-000000000033';
const authorDeck2 = '20000000-0000-4000-8000-000000000034';
const authorDeck3 = '20000000-0000-4000-8000-000000000035';

async function asUser(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${author}','author@example.test'),('${invited}','invited@example.test'),('${stranger}','stranger@example.test');
    insert into projects(id,user_id,name,deck_name) values
      ('${authorDeck}','${author}','Class','Class'),('${authorDeck2}','${author}','Open','Open'),
      ('${authorDeck3}','${author}','Link','Link'),
      ('${invitedDeck}','${invited}','Mine','Mine'),('${strangerDeck}','${stranger}','Mine','Mine');
    insert into deck_publications(id,publisher_id,source_project_id,title,card_count,visibility) values
      ('${privateDeck}','${author}','${authorDeck}','Class deck',1,'private'),
      ('${publicDeck}','${author}','${authorDeck2}','Open deck',1,'public'),
      ('${unlistedDeck}','${author}','${authorDeck3}','Link deck',1,'unlisted');
    insert into publication_cards(publication_id,type,front,back,sort_order,source_card_id) values
      ('${privateDeck}','basic','Secret question','Secret answer',0,gen_random_uuid());
    insert into deck_members(publication_id,user_id,role,status) values('${privateDeck}','${invited}','learner','invited');
  `);
}

const add = (db, user, deck, project) =>
  db.query(
    `insert into deck_subscriptions(publication_id,subscriber_id,sync_mode,local_project_id) values($1,$2,'follow',$3)`,
    [deck, user, project],
  );

const cardsSeen = async (db) => (await db.query('select count(*)::int n from publication_cards')).rows[0].n;

test("someone who can't see a deck can't add it to read it", async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, stranger);
    assert.equal(await cardsSeen(db), 0);
    await assert.rejects(add(db, stranger, privateDeck, strangerDeck), /row-level security/);
    await assert.rejects(add(db, stranger, unlistedDeck, strangerDeck), /row-level security/);
    assert.equal(await cardsSeen(db), 0);
  } finally { await db.close(); }
});

test('a public deck, and a private one someone is invited to, are added as before', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, stranger);
    await add(db, stranger, publicDeck, strangerDeck);
    await asUser(db, invited);
    await add(db, invited, privateDeck, invitedDeck);
    assert.equal(await cardsSeen(db), 1);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int n from deck_subscriptions')).rows[0].n, 2);
  } finally { await db.close(); }
});

test("a subscription can't be pointed at a deck its owner can't see, and its own updates still work", async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    // An unlisted deck added by its link is written by the server.
    await db.exec(`insert into deck_subscriptions(publication_id,subscriber_id,sync_mode,local_project_id)
      values('${unlistedDeck}','${stranger}','follow','${strangerDeck}')`);
    await asUser(db, stranger);
    await assert.rejects(
      db.query('update deck_subscriptions set publication_id = $1 where subscriber_id = $2', [privateDeck, stranger]),
      /row-level security/,
    );
    // Recording a synced version, or stopping following, is the subscriber's own write.
    const updated = await db.query(
      `update deck_subscriptions set publication_version = 4, sync_mode = 'fork' where subscriber_id = $1 returning publication_id`,
      [stranger],
    );
    assert.deepEqual(updated.rows, [{ publication_id: unlistedDeck }]);
    assert.equal(await cardsSeen(db), 0);
  } finally { await db.close(); }
});

test('contributor counts are for signed-in people and the server, not anon', async () => {
  // As on Supabase, where every new function starts out callable by anon.
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    await seed(db);
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select * from publication_contributor_counts($1)', [[privateDeck]]), /permission denied/);
    await asUser(db, stranger);
    const rows = (await db.query('select * from publication_contributor_counts($1)', [[publicDeck]])).rows;
    assert.equal(rows.length, 1);
    await db.exec('reset role; set role service_role');
    assert.equal((await db.query('select * from publication_contributor_counts($1)', [[publicDeck]])).rows.length, 1);
  } finally { await db.close(); }
});
