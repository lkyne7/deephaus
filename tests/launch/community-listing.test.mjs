import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const author = '10000000-0000-4000-8000-000000000011';
const learner = '10000000-0000-4000-8000-000000000012';
const stranger = '10000000-0000-4000-8000-000000000013';
const authorDeck = '20000000-0000-4000-8000-000000000011';
const learnerDeck = '20000000-0000-4000-8000-000000000012';
const publication = '30000000-0000-4000-8000-000000000011';
const subscription = '40000000-0000-4000-8000-000000000011';
const sourceCard = '50000000-0000-4000-8000-000000000011';

async function asUser(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${author}','author@example.test'),('${learner}','learner@example.test'),('${stranger}','stranger@example.test');
    insert into user_profiles(user_id,username,full_name) values('${author}','maya_k','Private Name')
      on conflict (user_id) do update set username = excluded.username, full_name = excluded.full_name;
    insert into projects(id,user_id,name,deck_name) values
      ('${authorDeck}','${author}','Anatomy','Anatomy'),('${learnerDeck}','${learner}','Anatomy','Anatomy');
    insert into sources(id,project_id,type) values('${learnerDeck}','${learnerDeck}','text');
    insert into generation_jobs(id,source_id) values('${learnerDeck}','${learnerDeck}');
    insert into cards(id,job_id,type,front,back) values('${learnerDeck}','${learnerDeck}','basic','Q','A');
    insert into deck_publications(id,publisher_id,source_project_id,title,card_count,subject)
      values('${publication}','${author}','${authorDeck}','Anatomy',3,'medicine');
    insert into publication_cards(publication_id,type,front,back,cloze_text,tags,sort_order,source_card_id) values
      ('${publication}','basic','Q1','A1',null,'{heart,valves}',0,'${sourceCard}'),
      ('${publication}','basic','Q2','A2',null,'{heart}',1,gen_random_uuid()),
      ('${publication}','cloze',null,null,'{{c1::Aorta}}','{vessels,heart}',2,gen_random_uuid());
    insert into deck_subscriptions(id,publication_id,subscriber_id,sync_mode,local_project_id)
      values('${subscription}','${publication}','${learner}','follow','${learnerDeck}');
  `);
}

test('existing listings get a content date and the subject is length-checked', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    const row = (await db.query('select subject, content_updated_at from deck_publications')).rows[0];
    assert.equal(row.subject, 'medicine');
    assert.ok(row.content_updated_at);
    await assert.rejects(
      db.query('update deck_publications set subject=$1', ['x'.repeat(41)]),
      /deck_publications_subject_length/,
    );
  } finally { await db.close(); }
});

test('publication_card_facts counts card types and ranks tags for a signed-in reader', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, stranger);
    const facts = (await db.query('select publication_card_facts($1) f', [publication])).rows[0].f;
    assert.deepEqual(facts.types, { basic: 2, cloze: 1 });
    assert.deepEqual(facts.tags, ['heart', 'valves', 'vessels']);
    const two = (await db.query('select publication_card_facts($1, 1) f', [publication])).rows[0].f;
    assert.deepEqual(two.tags, ['heart']);
    const none = (await db.query('select publication_card_facts(gen_random_uuid()) f')).rows[0].f;
    assert.deepEqual(none, { types: {}, tags: [] });
  } finally { await db.close(); }
});

test('publisher usernames are readable by the server only, and nothing else comes with them', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, stranger);
    await assert.rejects(db.query('select * from get_publication_authors($1)', [[author]]), /permission denied/);
    await db.exec('reset role; set role service_role;');
    const rows = (await db.query('select * from get_publication_authors($1)', [[author, stranger]])).rows;
    assert.deepEqual(rows.filter(row => row.user_id === author), [{ user_id: author, username: 'maya_k' }]);
  } finally { await db.close(); }
});

test('card links belong to the subscriber and go with the card or the subscription', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    const link = 'insert into deck_subscription_cards(subscription_id,source_card_id,local_card_id) values($1,$2,$3)';

    await asUser(db, stranger);
    await assert.rejects(db.query(link, [subscription, sourceCard, learnerDeck]), /row-level security/);

    await asUser(db, learner);
    await db.query(link, [subscription, sourceCard, learnerDeck]);
    assert.equal((await db.query('select * from deck_subscription_cards')).rows.length, 1);

    await asUser(db, stranger);
    assert.equal((await db.query('select * from deck_subscription_cards')).rows.length, 0);
    await asUser(db, author);
    assert.equal((await db.query('select * from deck_subscription_cards')).rows.length, 0);

    // Deleting the learner's card removes its link; the published card is untouched.
    await db.exec('reset role');
    await db.exec(`delete from cards where id='${learnerDeck}'`);
    assert.equal((await db.query('select * from deck_subscription_cards')).rows.length, 0);
    assert.equal((await db.query('select * from publication_cards')).rows.length, 3);
  } finally { await db.close(); }
});

const card = (front, sortOrder, source = null) => ({
  type: 'basic', front, back: `${front} answer`, cloze_text: null, extra: null,
  occlusion_data: null, tags: ['t'], sort_order: sortOrder, source_card_id: source,
});

test('publish_deck replaces the cards and bumps the version in one step, keeping unsent listing words', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, author);
    const cards = [card('New 1', 0, sourceCard), card('New 2', 1), card('New 3', 2), card('New 4', 3)];
    const row = (await db.query('select * from publish_deck($1, $2, $3, $4)',
      [authorDeck, { description: '  Fresh words  ' }, 'Anatomy', JSON.stringify(cards)])).rows[0];
    assert.equal(row.id, publication);
    assert.equal(row.version, 2);
    assert.equal(row.card_count, 4);
    assert.equal(row.title, 'Anatomy');
    assert.equal(row.description, 'Fresh words');
    assert.equal(row.subject, 'medicine');

    const stored = (await db.query(
      'select front, tags, sort_order, source_card_id from publication_cards where publication_id = $1 order by sort_order',
      [publication])).rows;
    assert.deepEqual(stored.map(c => c.front), ['New 1', 'New 2', 'New 3', 'New 4']);
    assert.deepEqual(stored[0].tags, ['t']);
    assert.equal(stored[0].source_card_id, sourceCard);

    // A failure part-way changes nothing: the version, count and cards stay as they were.
    const bad = [card('Kept?', 0), { ...card('Broken', 1), type: 'not-a-type' }];
    await assert.rejects(db.query('select publish_deck($1, $2, $3, $4)',
      [authorDeck, { subject: null }, 'Anatomy', JSON.stringify(bad)]), /publication_cards_type_check/);
    const after = (await db.query('select version, card_count, subject from deck_publications where id = $1', [publication])).rows[0];
    assert.deepEqual(after, { version: 2, card_count: 4, subject: 'medicine' });
    assert.equal((await db.query('select count(*)::int n from publication_cards where publication_id = $1', [publication])).rows[0].n, 4);

    await assert.rejects(db.query('select publish_deck($1, $2, $3, $4)', [authorDeck, {}, 'Anatomy', '[]']), /at least one card/);
  } finally { await db.close(); }
});

test('publish_deck creates a first listing for the deck owner and no one else', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asUser(db, learner);
    const row = (await db.query('select * from publish_deck($1, $2, $3, $4)',
      [learnerDeck, { subject: 'medicine' }, 'My anatomy', JSON.stringify([card('Q', 0)])])).rows[0];
    assert.equal(row.publisher_id, learner);
    assert.equal(row.title, 'My anatomy');
    assert.equal(row.version, 1);
    assert.equal(row.card_count, 1);
    assert.equal(row.subject, 'medicine');

    // Someone else's deck: neither its listing nor its cards can be touched.
    await assert.rejects(db.query('select publish_deck($1, $2, $3, $4)',
      [authorDeck, {}, 'Anatomy', JSON.stringify([card('Hijack', 0)])]), /row-level security/);
    await db.exec('reset role;');
    const original = (await db.query('select version, card_count from deck_publications where id = $1', [publication])).rows[0];
    assert.deepEqual(original, { version: 1, card_count: 3 });
    assert.equal((await db.query('select count(*)::int n from publication_cards where publication_id = $1', [publication])).rows[0].n, 3);

    await asUser(db, stranger);
    await db.exec(`select set_config('request.jwt.claim.sub','',false)`);
    await assert.rejects(db.query('select publish_deck($1, $2, $3, $4)',
      [learnerDeck, {}, 'x', JSON.stringify([card('Q', 0)])]), /Not authorized/);
  } finally { await db.close(); }
});
