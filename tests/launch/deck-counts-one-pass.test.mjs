import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fullSchema } from './full-schema.mjs';

// 20261217120000_deck_counts_in_one_pass.sql rewrote the deck counts and the
// new-card functions to read each table once. They must answer exactly as the
// versions before them did, which looked things up card by card. Those are
// rebuilt here under other names from their own migrations and compared on a
// deck that has every kind of card and schedule. Those versions stopped at
// gap 9, so the cards here stay within what both rules agree on; the gaps
// past 9 (20261227120000_cloze_deletions_up_to_99.sql) have their own test.
const BEFORE = [
  '20261211120000_study_counts_without_row_security.sql',
  '20261213120000_study_reads_without_row_security.sql',
  '20261214120000_deck_summaries_count_new_cards.sql',
];
const REWRITTEN = [
  'get_study_deck_summaries',
  'count_new_study_cards',
  'fetch_new_study_cards',
  'count_new_reviews_today_for_deck',
];

const users = ['10000000-0000-4000-8000-0000000000a1', '10000000-0000-4000-8000-0000000000a2'];
const uuid = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A small repeatable generator, so a failure can be reproduced.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sql = (value) => (value == null ? 'null' : `'${String(value).replaceAll("'", "''")}'`);

const CLOZE_TEXTS = [
  'The {{c1::heart}} pumps blood',
  '{{c1::A}} and {{c2::B}} and {{c3::C}}',
  '{{C1::Upper}} case marker and {{c2::lower}}',
  '{{c2::Only the second gap}}',
  'Nine gaps {{c1::a}}{{c2::b}}{{c3::c}}{{c4::d}}{{c5::e}}{{c6::f}}{{c7::g}}{{c8::h}}{{c9::i}}',
  'Gap one hundred is not a study gap: {{c100::hundred}}',
  'No gaps at all',
  '{{c1::same}} gap twice {{c1::again}}',
  '',
  null,
];

const OCCLUSIONS = [
  null,
  {},
  { rects: [] },
  { rects: 'not a list' },
  { rects: [{ ord: 1 }, { ord: 2 }, { ord: 2 }] },
  { rects: [{ ord: 1, enabled: false }, { ord: 3 }] },
  { rects: [{ ord: 1, enabled: false }] },
  { rects: [{ ord: 9 }, { ord: 0 }, { ord: 2.7 }] },
  { rects: [{ ord: 'two' }, 'junk', { enabled: true }] },
];

async function seed(db, seedNumber) {
  const rand = random(seedNumber);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const statements = [
    `insert into auth.users(id,email) values ${users.map((id, i) => `('${id}','user${i}@example.test')`).join(',')};`,
  ];
  const decks = [];
  let cardNumber = 0;
  for (const [userIndex, user] of users.entries()) {
    for (let d = 0; d < 4; d += 1) {
      const deck = uuid('2', userIndex * 10 + d);
      decks.push({ deck, user });
      statements.push(
        `insert into projects(id,user_id,name,deck_name) values('${deck}','${user}','Deck ${d}','Deck ${d}');`,
        `insert into sources(id,project_id,type,user_id) values('${deck}','${deck}','text','${user}');`,
        `insert into generation_jobs(id,source_id) values('${deck}','${deck}');`,
      );
      // The last deck of each user stays empty.
      const cards = d === 3 ? 0 : 60 + Math.floor(rand() * 60);
      for (let i = 0; i < cards; i += 1) {
        cardNumber += 1;
        const id = uuid('3', cardNumber);
        const kind = rand();
        const type = kind < 0.55 ? 'cloze' : kind < 0.85 ? 'basic' : 'image-occlusion';
        const clozeText = type === 'cloze' ? pick(CLOZE_TEXTS) : rand() < 0.1 ? '{{c1::stray text on a basic card}}' : null;
        const occlusion = type === 'image-occlusion' || rand() < 0.05 ? pick(OCCLUSIONS) : null;
        statements.push(
          `insert into cards(id,job_id,type,front,back,cloze_text,occlusion_data,sort_order) values(` +
          `'${id}','${deck}','${type}','F','B',${sql(clozeText)},${occlusion == null ? 'null' : `${sql(JSON.stringify(occlusion))}::jsonb`},${Math.floor(rand() * 40)});`,
        );
        // Schedules: none, some gaps, all gaps; for the owner and sometimes
        // for the other user too (a shared deck leaves those behind).
        for (const reviewer of users) {
          if (reviewer !== user && rand() < 0.8) continue;
          const shape = rand();
          if (shape < 0.2) continue;
          const ords = type === 'basic' ? [0] : [0, 1, 2, 3, 9].filter(() => rand() < 0.45);
          const allSuspended = rand() < 0.15;
          for (const ord of ords) {
            const state = pick([0, 0, 1, 2, 2, 2, 3]);
            const dueHours = Math.floor(rand() * 96) - 48;
            statements.push(
              `insert into card_reviews(card_id,user_id,cloze_ord,due,state,reps,lapses,stability,difficulty,scheduled_days,last_review,suspended) values(` +
              `'${id}','${reviewer}',${ord},now() + interval '${dueHours} hours',${state},1,0,3,5,2,null,${allSuspended || rand() < 0.15});`,
            );
          }
          // Grades: some before the day began, some after, some undone, some
          // without a gap number.
          const grades = rand() < 0.4 ? Math.floor(rand() * 4) : 0;
          for (let g = 0; g < grades; g += 1) {
            const hoursAgo = Math.floor(rand() * 40);
            const ord = rand() < 0.1 ? 'null' : pick(ords.length ? ords : [0, 1]);
            statements.push(
              `insert into review_logs(card_id,user_id,cloze_ord,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review,undone) values(` +
              `'${id}','${reviewer}',${ord},3,${pick([0, 0, 1, 2, 2, 3])},now(),1,5,0,0,1,now() - interval '${hoursAgo} hours',${rand() < 0.15});`,
            );
          }
        }
      }
    }
  }
  await db.exec(statements.join('\n'));
  return decks;
}

async function createPreviousVersions(db) {
  const directory = new URL('../../supabase/migrations/', import.meta.url);
  for (const name of BEFORE) {
    let text = await readFile(new URL(name, directory), 'utf8');
    // The forecast function is re-created there too; keep that copy apart as well.
    for (const fn of [...REWRITTEN, 'get_deck_scheduled_reviews']) {
      text = text.replaceAll(`public.${fn}(`, `public.${fn}__before(`);
    }
    await db.exec(text);
  }
}

const rows = async (db, text, params) => (await db.query(text, params)).rows;

for (const seedNumber of [1, 2, 3]) {
  test(`the one-pass deck counts answer as the per-card ones did (data set ${seedNumber})`, async () => {
    const { db } = await fullSchema({ supabaseFunctionGrants: true });
    try {
      await createPreviousVersions(db);
      const decks = await seed(db, seedNumber);
      const startOfDay = `now() - interval '12 hours'`;

      for (const user of users) {
        const own = decks.filter((entry) => entry.user === user).map((entry) => entry.deck);
        for (const ids of [null, [own[0]], [own[1], own[2]], [own[3]], decks.map((entry) => entry.deck)]) {
          const summaries = (name) => rows(
            db,
            `select * from ${name}($1, now(), ${startOfDay}, $2) order by project_id`,
            [user, ids],
          );
          const before = await summaries('get_study_deck_summaries__before');
          assert.deepEqual(await summaries('get_study_deck_summaries'), before);
          // An empty deck has no row; asking for all decks gives the three with cards.
          if (ids === null) assert.equal(before.length, 3);
        }

        for (const { deck } of decks) {
          const one = async (name, extra = '') =>
            (await rows(db, `select ${name}($1, $2${extra}) as value`, [deck, user]))[0].value;
          assert.equal(
            await one('count_new_study_cards'),
            await one('count_new_study_cards__before'),
            `new cards in ${deck} for ${user}`,
          );
          assert.equal(
            await one('count_new_reviews_today_for_deck', `, ${startOfDay}`),
            await one('count_new_reviews_today_for_deck__before', `, ${startOfDay}`),
            `new cards studied today in ${deck} for ${user}`,
          );
          for (const limit of [0, 7, 1000]) {
            const cards = (name) => rows(db, `select * from ${name}($1, $2, $3)`, [deck, user, limit]);
            assert.deepEqual(await cards('fetch_new_study_cards'), await cards('fetch_new_study_cards__before'));
          }
        }
      }

      // The comparison would pass on empty answers, so make sure it had data.
      const [totals] = await rows(
        db,
        `select sum(new_card_count)::int as fresh, sum(due_count)::int as due, sum(suspended_card_count)::int as suspended,
                sum(new_studied_today)::int as studied, sum(review_due_cards_spaced)::int as spaced, sum(new_cards_spaced)::int as fresh_spaced
         from get_study_deck_summaries($1, now(), ${startOfDay}, null)`,
        [users[0]],
      );
      for (const [name, value] of Object.entries(totals)) assert.ok(value > 0, `${name} should be counted`);
    } finally { await db.close(); }
  });
}

test('due schedules come back in one answer, for the deck owner only', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    const decks = await seed(db, 4);
    const [owner, other] = users;
    const deck = decks[0].deck;
    const expected = async (where) => rows(
      db,
      `select cr.card_id, cr.cloze_ord::int, cr.state::int, c.type, c.sort_order
       from card_reviews cr
       join cards c on c.id = cr.card_id
       join generation_jobs gj on gj.id = c.job_id
       join sources s on s.id = gj.source_id
       where s.project_id = $1 and cr.user_id = $2 and not cr.suspended and cr.state <> 0 and ${where}
       order by cr.card_id, cr.cloze_ord`,
      [deck, owner],
    );
    const slim = (list) => list.map((row) => ({
      card_id: row.card_id, cloze_ord: row.cloze_ord, state: row.state, type: row.type, sort_order: row.sort_order,
    }));
    const call = async (userId, args = '') =>
      (await rows(db, `select get_deck_due_reviews($1, $2${args}) as reviews`, [deck, userId]))[0].reviews;

    await db.exec(`reset role; select set_config('request.jwt.claim.sub','${owner}',false);
      select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
    const dueNow = await call(owner, ', p_due_through => now()');
    await db.exec('reset role');
    assert.ok(dueNow.length > 5);
    assert.deepEqual(slim(dueNow), await expected('cr.due <= now()'));
    assert.deepEqual(Object.keys(dueNow[0]).sort(), [
      'card_id', 'cloze_ord', 'difficulty', 'due', 'elapsed_days', 'fsrs_version', 'lapses', 'last_review',
      'learning_steps', 'reps', 'scheduled_days', 'sort_order', 'stability', 'stability_fast', 'state',
      'suspended', 'type',
    ]);

    // Learning cards due in the next day, and reviews due before a cut-off.
    const ahead = await call(owner, `, p_due_after => now(), p_due_through => now() + interval '1 day', p_states => array[1,3]::smallint[]`);
    assert.deepEqual(slim(ahead), await expected(`cr.due > now() and cr.due <= now() + interval '1 day' and cr.state in (1,3)`));
    const upcoming = await call(owner, `, p_due_after => now(), p_due_before => now() + interval '2 days', p_states => array[2]::smallint[]`);
    assert.deepEqual(slim(upcoming), await expected(`cr.due > now() and cr.due < now() + interval '2 days' and cr.state = 2`));
    assert.ok(ahead.length > 0 && upcoming.length > 0);

    // Someone else gets nothing: not as the owner, not as themself.
    await db.exec(`select set_config('request.jwt.claim.sub','${other}',false);
      select set_config('request.jwt.claim.role','authenticated',false); set role authenticated;`);
    assert.deepEqual(await call(owner, ', p_due_through => now()'), []);
    assert.deepEqual(await call(other, ', p_due_through => now()'), []);

    // Signed-out callers cannot run it at all.
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);
      select set_config('request.jwt.claim.role','anon',false); set role anon;`);
    await assert.rejects(call(owner, ', p_due_through => now()'), /permission denied/);
  } finally { await db.close(); }
});

test('new cards come back as a count and a first page, for the deck owner only', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    const decks = await seed(db, 5);
    const [owner, other] = users;
    const deck = decks[0].deck;
    const fresh = async (userId, limit) =>
      (await rows(db, 'select get_new_study_cards($1, $2, $3) as answer', [deck, userId, limit]))[0].answer;
    const as = (id, role) => db.exec(`reset role; select set_config('request.jwt.claim.sub','${id}',false);
      select set_config('request.jwt.claim.role','${role}',false); set role ${role};`);

    await as(owner, 'authenticated');
    const page = await fresh(owner, 5);
    assert.ok(page.total > 5);
    assert.equal(page.cards.length, 5);
    assert.deepEqual(Object.keys(page.cards[0]).sort(), [
      'back', 'cloze_text', 'extra', 'front', 'id', 'occlusion_data', 'sort_order', 'type',
    ]);
    // In deck order, and the count does not depend on how many are asked for.
    const everything = await fresh(owner, 1000);
    assert.equal(everything.total, page.total);
    assert.equal(everything.cards.length, page.total);
    assert.deepEqual(everything.cards.slice(0, 5), page.cards);
    const order = everything.cards.map((card) => [card.sort_order, card.id]);
    assert.deepEqual(order, [...order].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)));
    assert.deepEqual(await fresh(owner, 0), { total: page.total, cards: [] });

    // Someone else gets nothing: not as the owner, not as themself.
    await as(other, 'authenticated');
    assert.deepEqual(await fresh(owner, 5), { total: 0, cards: [] });
    assert.deepEqual(await fresh(other, 5), { total: 0, cards: [] });

    // Signed-out callers cannot run it, nor the helpers it is built from.
    await as('', 'anon');
    await assert.rejects(fresh(owner, 5), /permission denied/);
    await assert.rejects(db.query(`select card_study_gaps('cloze', '{{c1::x}}', null)`), /permission denied/);
  } finally { await db.close(); }
});

test('cloze gaps and occlusion groups count up to 99', async () => {
  const { db } = await fullSchema({ supabaseFunctionGrants: true });
  try {
    const gaps = async (type, clozeText, occlusion) => {
      const [{ bits }] = await rows(
        db,
        'select card_study_gaps($1, $2, $3::jsonb)::text as bits',
        [type, clozeText, occlusion == null ? null : JSON.stringify(occlusion)],
      );
      // Bit n counts from the right, as gap n.
      return [...bits].reverse().flatMap((bit, n) => (bit === '1' ? [n] : []));
    };
    assert.deepEqual(await gaps('cloze', '{{c1::a}} {{c10::b}} {{C42::c}} {{c99::d}} {{c100::e}} {{c0::f}}', null), [1, 10, 42, 99]);
    assert.deepEqual(await gaps('cloze', 'Nine gaps {{c9::i}} and {{C9::j}}', null), [9]);
    assert.deepEqual(await gaps('image-occlusion', null, { rects: [{ ord: 12 }, { ord: 99 }, { ord: 150 }, { ord: 40, enabled: false }] }), [12, 99]);
    assert.deepEqual(await gaps('image-occlusion', null, { rects: [] }), [0]);
    assert.deepEqual(await gaps('basic', null, null), [0]);

    // A card whose only gaps are past 9 is a new card now (before, it had no
    // gaps and was never studied), in the count and the deck summary alike.
    const owner = users[0];
    const deck = uuid('2', 90);
    await db.exec(`
      insert into auth.users(id,email) values('${owner}','owner@example.test');
      insert into projects(id,user_id,name,deck_name) values('${deck}','${owner}','Deck','Deck');
      insert into sources(id,project_id,type,user_id) values('${deck}','${deck}','text','${owner}');
      insert into generation_jobs(id,source_id) values('${deck}','${deck}');
      insert into cards(id,job_id,type,front,back,cloze_text,sort_order) values
        ('${uuid('3', 901)}','${deck}','cloze','F','B','Only {{c12::b}} and {{c99::c}}',0);
      insert into cards(id,job_id,type,front,back,occlusion_data,sort_order) values
        ('${uuid('3', 902)}','${deck}','image-occlusion','F','B','{"rects":[{"ord":10},{"ord":11}]}'::jsonb,1);`);
    const [{ value }] = await rows(db, 'select count_new_study_cards($1, $2) as value', [deck, owner]);
    assert.equal(value, 2);
    const [summary] = await rows(db, `select * from get_study_deck_summaries($1, now(), now() - interval '12 hours', $2)`, [owner, [deck]]);
    assert.equal(summary.new_card_count, 2);
  } finally { await db.close(); }
});
