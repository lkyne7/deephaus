import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

// The admin page's account list: each filter, the sort orders, paging, and
// that nobody but the service role can call it.
const id = (n) => `10000000-0000-4000-8000-0000000000${n}`;
const admin = id('a1');
const renewing = id('a2');
const lapsed = id('a3');
const ending = id('a4');
const quiet = id('a5');

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email,created_at,last_sign_in_at) values
      ('${admin}','admin@example.test',now() - interval '300 days',now() - interval '1 hour'),
      ('${renewing}','renewing_1@example.test',now() - interval '60 days',now() - interval '50 days'),
      ('${lapsed}','lapsed@example.test',now() - interval '20 days',now() - interval '5 days'),
      ('${ending}','ending@example.test',now() - interval '3 days',now() - interval '2 days'),
      ('${quiet}','quiet@example.test',now() - interval '200 days',now() - interval '90 days');
    insert into staff_roles(user_id) values('${admin}');
    insert into user_profiles(user_id,username,full_name) values('${renewing}','maya_q','Maya Quinn')
      on conflict (user_id) do update set username = excluded.username, full_name = excluded.full_name;
    insert into billing_accounts(user_id,plan,status,will_renew,expires_at) values
      ('${renewing}','plus','active',true,now() + interval '10 days'),
      ('${lapsed}','pro','active',true,now() - interval '1 day'),
      ('${ending}','pro','trialing',false,now() + interval '4 days')
      on conflict (user_id) do update set plan = excluded.plan, status = excluded.status,
        will_renew = excluded.will_renew, expires_at = excluded.expires_at;
    insert into projects(id,user_id,name,deck_name) values('${renewing}','${renewing}','Deck','Deck');
    insert into sources(id,project_id,type,user_id) values('${renewing}','${renewing}','text','${renewing}');
    insert into generation_jobs(id,source_id) values('${renewing}','${renewing}');
    insert into cards(id,job_id,type,front,back,sort_order) values('${renewing}','${renewing}','basic','Q','A',1);
    insert into review_logs(card_id,user_id,cloze_ord,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review)
      values('${renewing}','${renewing}',0,3,0,now(),1,5,0,0,1,now() - interval '2 hours');
  `);
}

async function list(db, args = {}) {
  const names = Object.keys(args);
  const { rows } = await db.query(
    `select * from admin_list_users(${names.map((name, i) => `p_${name} => $${i + 1}`).join(', ')})`,
    names.map((name) => args[name]),
  );
  return rows;
}
const emails = (rows) => rows.map((row) => row.email.split('@')[0]);

test('admin_list_users filters, sorts and pages accounts', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);

    const all = await list(db);
    assert.deepEqual(emails(all), ['ending', 'lapsed', 'renewing_1', 'quiet', 'admin']);
    assert.equal(Number(all[0].total_count), 5);

    const byEmail = Object.fromEntries(all.map((row) => [row.email.split('@')[0], row]));
    assert.equal(byEmail.lapsed.plan, 'basic', 'a lapsed Pro account is on Basic now');
    assert.equal(byEmail.lapsed.billing_status, 'expired');
    assert.equal(byEmail.lapsed.will_renew, false);
    assert.equal(byEmail.quiet.billing_status, 'inactive');
    assert.equal(byEmail.renewing_1.plan, 'plus');
    assert.equal(Number(byEmail.renewing_1.deck_count), 1);
    assert.equal(byEmail.renewing_1.last_active_at.getTime(), byEmail.renewing_1.last_studied_at.getTime());

    assert.deepEqual(emails(await list(db, { plan: 'basic' })), ['lapsed', 'quiet', 'admin']);
    assert.deepEqual(emails(await list(db, { plan: 'pro' })), ['ending']);
    assert.deepEqual(emails(await list(db, { subscription: 'renews' })), ['renewing_1']);
    assert.deepEqual(emails(await list(db, { subscription: 'ends' })), ['ending']);
    assert.deepEqual(emails(await list(db, { subscription: 'trial' })), ['ending']);
    assert.deepEqual(emails(await list(db, { subscription: 'lapsed' })), ['lapsed']);
    assert.deepEqual(emails(await list(db, { activity: 'day' })), ['renewing_1', 'admin']);
    assert.deepEqual(emails(await list(db, { activity: 'quiet' })), ['quiet']);
    assert.deepEqual(emails(await list(db, { activity: 'never_studied' })), ['ending', 'lapsed', 'quiet', 'admin']);
    assert.deepEqual(emails(await list(db, { joined_days: 30 })), ['ending', 'lapsed']);
    assert.deepEqual(emails(await list(db, { account: 'admin' })), ['admin']);
    assert.deepEqual(emails(await list(db, { plan: 'basic', joined_days: 30 })), ['lapsed']);

    assert.deepEqual(emails(await list(db, { query: 'MAYA' })), ['renewing_1'], 'name and username match');
    assert.deepEqual(emails(await list(db, { query: 'm_ya' })), [], '_ is a plain character');
    assert.deepEqual(emails(await list(db, { query: '%' })), [], '% is a plain character');
    assert.deepEqual(emails(await list(db, { query: quiet })), ['quiet']);

    assert.deepEqual(emails(await list(db, { sort: 'active' })), ['admin', 'renewing_1', 'ending', 'lapsed', 'quiet']);
    assert.deepEqual(emails(await list(db, { sort: 'oldest' })), ['admin', 'quiet', 'renewing_1', 'lapsed', 'ending']);

    const page = await list(db, { limit: 2, offset: 2 });
    assert.deepEqual(emails(page), ['renewing_1', 'quiet']);
    assert.equal(Number(page[0].total_count), 5);

    await db.exec('set role service_role');
    assert.equal((await list(db)).length, 5);
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`reset role; set role ${role}`);
      await assert.rejects(list(db), /permission denied/);
    }
  } finally {
    await db.exec('reset role').catch(() => {});
    await db.close();
  }
});
