import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const author = '10000000-0000-4000-8000-000000000021';
const learner = '10000000-0000-4000-8000-000000000022';
const stranger = '10000000-0000-4000-8000-000000000023';
const authorDeck = '20000000-0000-4000-8000-000000000021';
const learnerDeck = '20000000-0000-4000-8000-000000000022';
const publication = '30000000-0000-4000-8000-000000000021';
const subscription = '40000000-0000-4000-8000-000000000021';
const sourceCard = '50000000-0000-4000-8000-000000000021';
const localCard = '60000000-0000-4000-8000-000000000021';

async function asUser(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${author}','author@example.test'),('${learner}','learner@example.test'),('${stranger}','stranger@example.test');
    insert into projects(id,user_id,name,deck_name) values
      ('${authorDeck}','${author}','Cardiology','Cardiology'),('${learnerDeck}','${learner}','Cardiology','Cardiology');
    insert into sources(id,project_id,type) values('${learnerDeck}','${learnerDeck}','text');
    insert into generation_jobs(id,source_id) values('${learnerDeck}','${learnerDeck}');
    insert into cards(id,job_id,type,front,back) values('${localCard}','${learnerDeck}','basic','Q1','A1');
    insert into deck_publications(id,publisher_id,source_project_id,title,card_count,version)
      values('${publication}','${author}','${authorDeck}','Cardiology',2,3);
    insert into publication_cards(publication_id,type,front,back,sort_order,source_card_id) values
      ('${publication}','basic','Q1','A1',0,'${sourceCard}');
    insert into deck_subscriptions(id,publication_id,subscriber_id,sync_mode,local_project_id,publication_version)
      values('${subscription}','${publication}','${learner}','follow','${learnerDeck}',3);
    insert into deck_subscription_cards(subscription_id,source_card_id,local_card_id)
      values('${subscription}','${sourceCard}','${localCard}');
  `);
}

test('published cards keep one stable id per deck and start at revision 1', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    const row = (await db.query('select revision, updated_at from publication_cards')).rows[0];
    assert.equal(row.revision, 1);
    assert.ok(row.updated_at);
    await assert.rejects(
      db.query(`insert into publication_cards(publication_id,type,front,source_card_id) values($1,'basic','dup',$2)`, [publication, sourceCard]),
      /publication_cards_publication_source_key/,
    );
    await assert.rejects(
      db.query(`insert into publication_cards(publication_id,type,front) values($1,'basic','no id')`, [publication]),
      /source_card_id/,
    );
  } finally { await db.close(); }
});

test('deleting a card from a copy empties its link instead of removing it', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, learner);
    await db.query('delete from cards where id = $1', [localCard]);
    const links = (await db.query('select source_card_id, local_card_id from deck_subscription_cards')).rows;
    assert.deepEqual(links, [{ source_card_id: sourceCard, local_card_id: null }]);
    // Removing the copy still removes its links.
    await db.exec('reset role');
    await db.query('delete from deck_subscriptions where id = $1', [subscription]);
    assert.equal((await db.query('select count(*)::int n from deck_subscription_cards')).rows[0].n, 0);
  } finally { await db.close(); }
});

test('only the publisher writes changes and card history; any signed-in reader can read them', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, author);
    const change = (await db.query(
      `insert into deck_changes(publication_id,version,author_id,summary,edited) values($1,4,$2,'Fixed a murmur card',1) returning id`,
      [publication, author],
    )).rows[0].id;
    await db.query(
      `insert into publication_card_revisions(publication_id,source_card_id,revision,change_id,op,content)
       values($1,$2,2,$3,'edit','{"front":"Q1","back":"A1, fixed"}')`,
      [publication, sourceCard, change],
    );

    await asUser(db, stranger);
    await assert.rejects(
      db.query(`insert into deck_changes(publication_id,version) values($1,5)`, [publication]),
      /row-level security/,
    );
    await assert.rejects(
      db.query(
        `insert into publication_card_revisions(publication_id,source_card_id,revision,op,content) values($1,$2,3,'edit','{}')`,
        [publication, sourceCard],
      ),
      /row-level security/,
    );
    const versions = (await db.query('select version, summary from deck_changes order by version')).rows;
    assert.deepEqual(versions.map(v => v.version), [4]);
    assert.equal((await db.query('select count(*)::int n from publication_card_revisions')).rows[0].n, 1);
  } finally { await db.close(); }
});

test('a learner link keeps a base and personal fields, empty by default', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    const link = (await db.query('select base, base_revision, personal_fields from deck_subscription_cards')).rows[0];
    assert.deepEqual(link, { base: null, base_revision: null, personal_fields: [] });
  } finally { await db.close(); }
});
