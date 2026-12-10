import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fullSchema } from './full-schema.mjs';

const student = '10000000-0000-4000-8000-000000000061';
const staff = '10000000-0000-4000-8000-000000000062';
const leaving = '10000000-0000-4000-8000-000000000063';
const migration = readFileSync(
  new URL('../../supabase/migrations/20270104120000_canonical_university_domains.sql', import.meta.url),
  'utf8',
);

test('stored universities move to one domain each, and it can run again', async () => {
  const { db } = await fullSchema();
  await db.exec(`
    insert into auth.users(id,email) values
      ('${student}','a@example.test'),('${staff}','b@example.test'),('${leaving}','c@example.test');
    update user_profiles set university_name='Laurier', university_email='x@mylaurier.ca',
      university_domain='mylaurier.ca', university_email_verified_at=now() where user_id in ('${student}','${leaving}');
    update user_profiles set university_name='Laurier', university_email='x@wlu.ca',
      university_domain='wlu.ca', university_email_verified_at=now() where user_id='${staff}';
    insert into account_deletion_requests(user_id) values('${leaving}');
  `);

  for (let run = 0; run < 2; run += 1) {
    await db.exec(`begin; ${migration} commit;`);
    const { rows } = await db.query(
      `select user_id, university_domain from user_profiles where user_id in ('${student}','${staff}') order by user_id`,
    );
    assert.deepEqual(rows.map((row) => row.university_domain), ['wlu.ca', 'wlu.ca']);
  }
  await db.close();
});
