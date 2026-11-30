import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const owner = '10000000-0000-4000-8000-000000000041';
const maintainer = '10000000-0000-4000-8000-000000000042';
const student = '10000000-0000-4000-8000-000000000043';
const invited = '10000000-0000-4000-8000-000000000044';
const stranger = '10000000-0000-4000-8000-000000000045';
const ownerDeck = '20000000-0000-4000-8000-000000000041';
const publication = '30000000-0000-4000-8000-000000000041';
const sourceCard = '50000000-0000-4000-8000-000000000041';

async function as(db, id) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
    select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
}

async function seed(db, visibility = 'public') {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${owner}','o@uni.example.edu'),('${maintainer}','m@example.test'),('${student}','s@uni.example.edu'),
      ('${invited}','i@example.test'),('${stranger}','x@example.test');
    insert into user_profiles(user_id,username,university_name,university_domain,university_email,university_email_verified_at)
      values('${student}','sam','Example University','uni.example.edu','s@uni.example.edu',now())
      on conflict (user_id) do update set university_name = excluded.university_name,
        university_domain = excluded.university_domain, university_email = excluded.university_email,
        university_email_verified_at = excluded.university_email_verified_at;
    insert into projects(id,user_id,name,deck_name) values('${ownerDeck}','${owner}','Neuro','Neuro');
    insert into deck_publications(id,publisher_id,source_project_id,title,card_count,visibility,university_domain)
      values('${publication}','${owner}','${ownerDeck}','Neuro',1,'${visibility}','uni.example.edu');
    insert into publication_cards(publication_id,type,front,back,source_card_id)
      values('${publication}','basic','Q','A','${sourceCard}');
    insert into deck_members(publication_id,user_id,role,status) values
      ('${publication}','${maintainer}','maintainer','active'),('${publication}','${invited}','learner','invited');
  `);
}

async function sees(db, who) {
  await as(db, who);
  const decks = (await db.query('select id from deck_publications')).rows.length;
  const cards = (await db.query('select id from publication_cards')).rows.length;
  return decks === 1 && cards === 1;
}

test('a public deck is readable by anyone signed in', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db, 'public');
    for (const who of [owner, maintainer, student, invited, stranger]) assert.equal(await sees(db, who), true, who);
  } finally { await db.close(); }
});

test('a private deck is readable by its people only', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db, 'private');
    assert.equal(await sees(db, owner), true);
    assert.equal(await sees(db, maintainer), true);
    assert.equal(await sees(db, invited), true, 'an invited learner can read what they are invited to');
    assert.equal(await sees(db, student), false);
    assert.equal(await sees(db, stranger), false);
  } finally { await db.close(); }
});

test('a university deck is readable by verified students of that university', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db, 'university');
    assert.equal(await sees(db, student), true);
    assert.equal(await sees(db, stranger), false);
    await db.exec(`reset role; update user_profiles set university_email_verified_at = null where user_id = '${student}'`);
    assert.equal(await sees(db, student), false, 'an unverified email is not enough');
    await db.exec('reset role');
    await assert.rejects(
      db.query(`update deck_publications set university_domain = null where id = $1`, [publication]),
      /deck_publications_university_domain_check/,
    );
  } finally { await db.close(); }
});

test('an unlisted deck is opened by the server through its link, and only maintainers read the link', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db, 'unlisted');
    assert.equal(await sees(db, stranger), false);
    await as(db, owner);
    const [link] = (await db.query('select token from deck_links')).rows;
    assert.match(link.token, /^[0-9a-f]{64}$/);
    await as(db, maintainer);
    assert.equal((await db.query('select token from deck_links')).rows.length, 1);
    await as(db, invited);
    assert.equal((await db.query('select token from deck_links')).rows.length, 0, 'an invited learner is not a maintainer');
    await as(db, stranger);
    assert.equal((await db.query('select token from deck_links')).rows.length, 0);
  } finally { await db.close(); }
});

test('discussions follow the deck; flags are for the flagger and maintainers', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db, 'public');
    await db.exec(`
      insert into deck_threads(id,publication_id,source_card_id,author_id,title)
        values('80000000-0000-4000-8000-000000000041','${publication}','${sourceCard}','${student}','Is this right?');
      insert into deck_thread_comments(thread_id,author_id,body)
        values('80000000-0000-4000-8000-000000000041','${student}','The answer looks off');
      insert into deck_flags(publication_id,source_card_id,user_id,reason,note)
        values('${publication}','${sourceCard}','${student}','wrong','It is mitral');
    `);
    await as(db, stranger);
    assert.equal((await db.query('select * from deck_threads')).rows.length, 1);
    assert.equal((await db.query('select * from deck_thread_comments')).rows.length, 1);
    assert.equal((await db.query('select * from deck_flags')).rows.length, 0);
    for (const who of [student, maintainer, owner]) {
      await as(db, who);
      assert.equal((await db.query('select * from deck_flags')).rows.length, 1, who);
    }
    await db.exec('reset role');
    await assert.rejects(
      db.query(`insert into deck_flags(publication_id,source_card_id,user_id,reason) values($1,$2,$3,'unclear')`, [publication, sourceCard, student]),
      /deck_flags_one_open_per_person/,
    );
    await db.exec(`reset role; update deck_publications set visibility='private' where id='${publication}'`);
    await as(db, stranger);
    assert.equal((await db.query('select * from deck_threads')).rows.length, 0);
  } finally { await db.close(); }
});

test('contributor counts include maintainers and everyone whose change was published', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db, 'public');
    await db.exec(`insert into deck_changes(publication_id,version,author_id) values
      ('${publication}',2,'${student}'),('${publication}',3,'${maintainer}')`);
    await as(db, stranger);
    const [row] = (await db.query('select * from publication_contributor_counts($1)', [[publication]])).rows;
    // The listing's opening change is the owner's; maintainers are owner + maintainer.
    assert.deepEqual(row, { publication_id: publication, maintainers: 2, contributors: 3 });
  } finally { await db.close(); }
});

test('a publisher reads back the deck they just published, whatever its visibility', async () => {
  const { db } = await fullSchema();
  try {
    await db.exec(`insert into auth.users(id,email) values('${owner}','o@example.test');
      insert into projects(id,user_id,name,deck_name) values('${ownerDeck}','${owner}','Neuro','Neuro');`);
    await as(db, owner);
    for (const visibility of ['public', 'private']) {
      const { rows } = await db.query(
        `insert into deck_publications(publisher_id,source_project_id,title,visibility) values($1,$2,$3,$4) returning id`,
        [owner, ownerDeck, `Neuro ${visibility}`, visibility],
      );
      assert.equal(rows.length, 1, visibility);
      await db.query('delete from deck_publications where id = $1', [rows[0].id]);
    }
  } finally { await db.close(); }
});
