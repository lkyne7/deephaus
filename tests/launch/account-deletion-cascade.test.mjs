import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const id = (kind, n) => `${kind}0000000-0000-4000-8000-00000000000${n}`;
const people = [[owner, 1], [other, 2]];

// Two accounts that each paid for an extraction and a generation, then studied.
async function setup() {
  const { db } = await fullSchema();
  for (const [user, n] of people) {
    await db.exec(`
      insert into auth.users(id,email) values('${user}','person${n}@example.test');
      insert into projects(id,user_id,name,deck_name) values('${id(2, n)}','${user}','Deck','Deck');
      insert into sources(id,user_id,project_id,type) values('${id(3, n)}','${user}','${id(2, n)}','pdf');
      insert into ai_credit_transactions(id,user_id,idempotency_key,action,reserved_credits,resource_type,resource_id) values
        ('${id(4, n)}','${user}','generate','generate',1,'generation_job','${id(6, n)}'),
        ('${id(5, n)}','${user}','extract','extract',1,'source_extraction_job','${id(7, n)}');
      insert into generation_jobs(id,source_id) values('${id(6, n)}','${id(3, n)}');
      insert into source_extraction_jobs(id,source_id,storage_path,filename,generation_job_id)
        values('${id(7, n)}','${id(3, n)}','${user}/a.pdf','a.pdf','${id(6, n)}');
      insert into cards(id,job_id,type,front,back) values('${id(8, n)}','${id(6, n)}','basic','Question','Answer');
      insert into review_logs(card_id,user_id,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review)
        values('${id(8, n)}','${user}',3,2,now(),1,5,0,0,1,now());
    `);
  }
  // The guards link each job to the credits it was paid with.
  assert.deepEqual(await links(db), [id(4, 1), id(5, 1), id(4, 2), id(5, 2)].sort());
  return db;
}
const links = async (db) =>
  (await db.query(`select credit_transaction_id as id from generation_jobs
    union all select credit_transaction_id from source_extraction_jobs order by 1`)).rows.map((row) => row.id);
const count = async (db, table) => (await db.query(`select count(*)::int n from ${table}`)).rows[0].n;
const tables = ['projects', 'sources', 'generation_jobs', 'source_extraction_jobs', 'cards', 'review_logs', 'user_stats'];

// What goes first when the auth user is deleted follows the internal ids of the
// foreign keys, so a rebuilt or restored database can differ from this one.
const [decks, credits, sources] = ['projects', 'ai_credit_transactions', 'sources'];
for (const order of [
  null,
  [decks, credits, sources], [decks, sources, credits], [credits, decks, sources],
  [credits, sources, decks], [sources, decks, credits], [sources, credits, decks],
]) {
  test(`an account that generated cards can be deleted: ${order?.join(', ') ?? 'order as migrated'}`, async () => {
    const db = await setup();
    try {
      for (const name of order ?? []) {
        await db.exec(`alter table ${name} drop constraint ${name}_user_id_fkey;
          alter table ${name} add constraint ${name}_user_id_fkey foreign key(user_id) references auth.users(id) on delete cascade;`);
      }
      // As the account route does: file the request, then delete the auth user.
      await db.exec(`insert into account_deletion_requests(user_id,status) values('${owner}','processing');
        delete from auth.users where id='${owner}';`);
      for (const name of tables) assert.equal(await count(db, name), 1, name);
      assert.equal(await count(db, 'ai_credit_transactions'), 2);
      assert.deepEqual(await links(db), [id(4, 2), id(5, 2)]);
    } finally { await db.close(); }
  });
}

test('a deleted credit record leaves no job pointing at it', async () => {
  const db = await setup();
  try {
    await db.exec(`delete from ai_credit_transactions where user_id='${owner}'`);
    assert.deepEqual(await links(db), [id(4, 2), id(5, 2), null, null]);
  } finally { await db.close(); }
});

test('the guards still own the credit link and refuse jobs without an owner', async () => {
  const db = await setup();
  try {
    for (const [table, job, credit, error] of [
      ['generation_jobs', id(6, 1), id(4, 1), 'GENERATION_JOB'],
      ['source_extraction_jobs', id(7, 1), id(5, 1), 'SOURCE_EXTRACTION_JOB'],
    ]) {
      const extra = table === 'generation_jobs' ? ['', ''] : [',storage_path,filename', ",'a','a'"];
      await assert.rejects(db.exec(`insert into ${table}(source_id${extra[0]}) values('${id(9, 9)}'${extra[1]})`), new RegExp(`${error}_OWNER_MISSING`));
      // The link cannot be cleared or moved by anyone but the service role.
      await db.exec(`select set_config('request.jwt.claim.role','authenticated',false);
        update ${table} set credit_transaction_id=null, plan_priority=2 where id='${job}';`);
      const row = (await db.query(`select credit_transaction_id, plan_priority from ${table} where id='${job}'`)).rows[0];
      assert.deepEqual(row, { credit_transaction_id: credit, plan_priority: 0 });
      // Nor by the service role to somebody else's credits.
      await db.exec(`select set_config('request.jwt.claim.role','service_role',false)`);
      await assert.rejects(db.exec(`update ${table} set credit_transaction_id='${id(4, 2)}' where id='${job}'`), new RegExp(`${error}_CREDIT_TRANSACTION_MISMATCH`));
      await db.exec(`select set_config('request.jwt.claim.role','',false)`);
    }
  } finally { await db.close(); }
});
