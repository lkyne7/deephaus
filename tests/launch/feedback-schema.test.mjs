import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

// Feedback, ideas and votes: only the server can touch them, deleting an
// account takes its own feedback and votes but not the team's ideas, and the
// inbox and admin log accept the new kinds.
const id = (n) => `20000000-0000-4000-8000-0000000000${n}`;
const admin = id('a1');
const sender = id('a2');
const voter = id('a3');
const idea = id('b1');
const report = id('c1');

async function seed(db) {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${admin}','admin@example.test'),('${sender}','sender@example.test'),('${voter}','voter@example.test');
    insert into feature_ideas(id,title,created_by) values('${idea}','Dark icons','${admin}');
    insert into feedback_items(id,user_id,kind,message,idea_id) values('${report}','${sender}','feature','Dark icons please','${idea}');
    insert into feature_votes(idea_id,user_id) values('${idea}','${sender}'),('${idea}','${voter}');
  `);
}
const count = async (db, table) => Number((await db.query(`select count(*) n from ${table}`)).rows[0].n);

test('signed-in and anonymous clients cannot read or write feedback', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    for (const role of ['anon', 'authenticated']) {
      for (const table of ['feedback_items', 'feature_ideas', 'feature_votes']) {
        for (const privilege of ['select', 'insert', 'update', 'delete']) {
          const { rows } = await db.query('select has_table_privilege($1,$2,$3) ok', [role, `public.${table}`, privilege]);
          assert.equal(rows[0].ok, false, `${role} must not ${privilege} ${table}`);
        }
      }
    }
    const { rows } = await db.query(
      `select relname, relrowsecurity from pg_class where relname in ('feedback_items','feature_ideas','feature_votes')`,
    );
    assert.equal(rows.length, 3);
    assert.ok(rows.every((row) => row.relrowsecurity));
    const bucket = await db.query(`select public from storage.buckets where id = 'feedback-media'`);
    assert.equal(bucket.rows[0].public, false);
  } finally {
    await db.close();
  }
});

test('deleting accounts removes their feedback and votes but keeps ideas', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await db.query('delete from auth.users where id = $1', [sender]);
    assert.equal(await count(db, 'feedback_items'), 0);
    assert.equal(await count(db, 'feature_votes'), 1);
    await db.query('delete from auth.users where id = $1', [admin]);
    const { rows } = await db.query('select created_by from feature_ideas where id = $1', [idea]);
    assert.deepEqual(rows, [{ created_by: null }]);
  } finally {
    await db.close();
  }
});

test('deleting an idea keeps the requests that were part of it', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await db.query('delete from feature_ideas where id = $1', [idea]);
    assert.equal(await count(db, 'feature_votes'), 0);
    const { rows } = await db.query('select idea_id from feedback_items where id = $1', [report]);
    assert.deepEqual(rows, [{ idea_id: null }]);
  } finally {
    await db.close();
  }
});

test('the inbox and the admin log take feedback', async () => {
  const { db } = await fullSchema();
  try {
    await seed(db);
    await db.query(`insert into notifications(user_id,kind,data) values($1,'feedback_update','{}')`, [sender]);
    await db.query(`insert into notifications(user_id,kind,data) values($1,'deck_updated','{}')`, [sender]);
    for (const [action, type] of [
      ['update_feedback', 'feedback'],
      ['publish_idea', 'idea'],
      ['update_idea', 'idea'],
      ['delete_idea', 'idea'],
      ['delete_user', 'user'],
      ['verify_deck', 'deck'],
    ]) {
      await db.query('insert into admin_actions(admin_id,action,target_type,target_id) values($1,$2,$3,$4)', [admin, action, type, idea]);
    }
    await assert.rejects(db.query(`insert into notifications(user_id,kind,data) values($1,'made_up','{}')`, [sender]));
  } finally {
    await db.close();
  }
});
