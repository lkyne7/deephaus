import test from 'node:test';
import assert from 'node:assert/strict';
import { fullSchema } from './full-schema.mjs';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const deck = '20000000-0000-4000-8000-000000000001';
const importedDeck = '20000000-0000-4000-8000-000000000002';
const runningJob = '20000000-0000-4000-8000-000000000003';
const cardId = (n) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function asRole(db, role, user = '') {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await db.query("select set_config('request.jwt.claim.role',$1,false)", [role]);
  // Fixed test role names only, never request input.
  await db.exec(`set role ${role}`);
}

async function seed(db) {
  await db.query('insert into auth.users(id,email) values($1,$2),($3,$4)',
    [owner, 'owner@example.test', other, 'other@example.test']);
  await db.query('insert into projects(id,user_id,name,deck_name) values($1,$2,$3,$3),($4,$2,$5,$5)',
    [deck, owner, 'Psych', importedDeck, 'Anki deck']);
  await db.query("insert into sources(id,project_id,type,raw_text) values($1,$1,'text','Notes'),($2,$2,'apkg','Imported from Anki (.apkg)')",
    [deck, importedDeck]);
  await db.query("insert into generation_jobs(id,source_id,status) values($1,$1,'ready'),($2,$2,'ready'),($3,$1,'generating')",
    [deck, importedDeck, runningJob]);
  // 1-3: generated cloze and basic cards. 4: hand-written. 5: image occlusion.
  // 6: imported. 7: still being generated. 8-9: more generated cards.
  await db.query(`insert into cards(id,job_id,type,front,back,cloze_text,user_edited) values
    ($1,$10,'cloze',null,null,'The {{c1::amygdala}} processes {{c2::fear}}.',false),
    ($2,$10,'basic','What does the hippocampus do?','It forms new long-term memories.',null,false),
    ($3,$10,'basic','Who ran the prison study?','Zimbardo',null,false),
    ($4,$10,'basic','My own question','My own answer',null,true),
    ($5,$10,'image-occlusion','Heart diagram',null,null,false),
    ($6,$11,'basic','Imported question','Imported answer',null,false),
    ($7,$12,'basic','Fresh question','Fresh answer',null,false),
    ($8,$10,'basic','Another question','Another answer',null,false),
    ($9,$10,'basic','One more question','One more answer',null,false)`,
    [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(cardId), deck, importedDeck, runningJob]);
}

const signals = async (db) => {
  await db.exec('reset role');
  return (await db.query('select card_id, kind, origin, project_id, before, after from card_style_signals order by created_at, card_id')).rows;
};
const signalFor = async (db, n) => (await signals(db)).find((row) => row.card_id === cardId(n));

test('adaptive generation: the cards trigger records what the owner changes and removes', async () => {
  // Supabase's default grants, so the service role can write cards as it does in production.
  const { db } = await fullSchema();
  try {
    await seed(db);
    await asRole(db, 'authenticated', owner);

    // First edit of a generated card keeps the original and the new text.
    await db.query("update cards set cloze_text='The {{c1::amygdala}} processes fear.', user_edited=true where id=$1", [cardId(1)]);
    let signal = await signalFor(db, 1);
    assert.equal(signal.kind, 'edited');
    assert.equal(signal.origin, 'generated');
    assert.equal(signal.project_id, deck);
    assert.equal(signal.before.cloze_text, 'The {{c1::amygdala}} processes {{c2::fear}}.');
    assert.equal(signal.after.cloze_text, 'The {{c1::amygdala}} processes fear.');
    assert.equal(signal.before.type, 'cloze');

    // Autosave: later edits move "after" and leave the original alone.
    await asRole(db, 'authenticated', owner);
    await db.query("update cards set cloze_text='The {{c1::amygdala}} handles fear.', extra='Limbic system', user_edited=true where id=$1", [cardId(1)]);
    signal = await signalFor(db, 1);
    assert.equal(signal.before.cloze_text, 'The {{c1::amygdala}} processes {{c2::fear}}.');
    assert.equal(signal.after.cloze_text, 'The {{c1::amygdala}} handles fear.');
    assert.equal(signal.after.extra, 'Limbic system');
    assert.equal((await signals(db)).length, 1);

    // Tags, order and scheduling changes are not edits.
    await asRole(db, 'authenticated', owner);
    await db.query("update cards set tags='{Neuro}', sort_order=5, user_edited=true where id=$1", [cardId(8)]);
    assert.equal(await signalFor(db, 8), undefined);

    // A background writer (Community catching up) leaves user_edited alone and is ignored.
    await asRole(db, 'authenticated', owner);
    await db.query("update cards set back='Synced answer' where id=$1", [cardId(9)]);
    assert.equal(await signalFor(db, 9), undefined);

    // Hand-written and image occlusion cards are not signals.
    await asRole(db, 'authenticated', owner);
    await db.query("update cards set back='My better answer', user_edited=true where id=$1", [cardId(4)]);
    await db.query("update cards set front='Heart', user_edited=true where id=$1", [cardId(5)]);
    await db.query('delete from cards where id=$1', [cardId(4)]);
    assert.equal(await signalFor(db, 4), undefined);
    assert.equal(await signalFor(db, 5), undefined);

    // Editing an imported card is a signal; deleting an untouched one is not.
    await asRole(db, 'authenticated', owner);
    await db.query("update cards set back='Shorter', user_edited=true where id=$1", [cardId(6)]);
    assert.equal((await signalFor(db, 6)).origin, 'imported');

    // Deleting an untouched generated card is a signal.
    await asRole(db, 'authenticated', owner);
    await db.query('delete from cards where id=$1', [cardId(3)]);
    signal = await signalFor(db, 3);
    assert.equal(signal.kind, 'deleted');
    assert.equal(signal.before.back, 'Zimbardo');
    assert.equal(signal.after, null);

    // Deleting an edited card turns its signal into a deletion of the original.
    await asRole(db, 'authenticated', owner);
    await db.query('delete from cards where id=$1', [cardId(1)]);
    signal = await signalFor(db, 1);
    assert.equal(signal.kind, 'deleted');
    assert.equal(signal.before.cloze_text, 'The {{c1::amygdala}} processes {{c2::fear}}.');
    assert.equal(signal.after, null);

    // A run removing its own cards before it finishes is not the person rejecting them.
    await asRole(db, 'authenticated', owner);
    await db.query('delete from cards where id=$1', [cardId(7)]);
    assert.equal(await signalFor(db, 7), undefined);

    // The service role writing on someone's behalf is ignored.
    await asRole(db, 'service_role');
    await db.query("update cards set back='Server rewrite', user_edited=true where id=$1", [cardId(2)]);
    assert.equal(await signalFor(db, 2), undefined);

    assert.deepEqual((await signals(db)).map((row) => [row.card_id, row.kind]).sort(), [
      [cardId(1), 'deleted'],
      [cardId(3), 'deleted'],
      [cardId(6), 'edited'],
    ]);
  } finally { await db.close(); }
});

test('adaptive generation: off records nothing, cascades record nothing, rows stay private', async () => {
  const { db } = await fullSchema({ legacyDefaultGrants: false });
  try {
    await seed(db);

    const expected = { anon: [], authenticated: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] };
    for (const table of ['card_style_signals', 'generation_style_profiles']) {
      for (const [role, allowed] of Object.entries(expected)) {
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
          const { rows: [result] } = await db.query('select has_table_privilege($1,$2,$3) allowed', [role, `public.${table}`, privilege]);
          assert.equal(result.allowed, allowed.includes(privilege), `${table} ${role} ${privilege}`);
        }
      }
      assert.equal((await db.query('select relrowsecurity from pg_class where oid=$1::regclass', [`public.${table}`])).rows[0].relrowsecurity, true);
      const published = await db.query("select 1 from pg_publication_tables where pubname='powersync' and tablename=$1", [table]);
      assert.equal(published.rows.length, 0, `${table} stays off devices`);
    }

    // On by default, with or without a settings row.
    await asRole(db, 'authenticated', owner);
    await db.query('insert into user_study_settings(user_id) values($1)', [owner]);
    assert.equal((await db.query('select adaptive_generation from user_study_settings where user_id=$1', [owner])).rows[0].adaptive_generation, true);
    await db.query("update cards set back='Forms memories', user_edited=true where id=$1", [cardId(2)]);
    assert.equal((await signals(db)).length, 1);

    // Off: nothing more is recorded.
    await asRole(db, 'authenticated', owner);
    await db.query('update user_study_settings set adaptive_generation=false where user_id=$1', [owner]);
    await db.query("update cards set back='Makes memories', user_edited=true where id=$1", [cardId(2)]);
    await db.query("update cards set back='Philip Zimbardo', user_edited=true where id=$1", [cardId(3)]);
    await db.query('delete from cards where id=$1', [cardId(8)]);
    const afterOff = await signals(db);
    assert.equal(afterOff.length, 1);
    assert.equal(afterOff[0].after.back, 'Forms memories');

    // The owner can keep a profile and a typed instruction; another account sees and changes nothing.
    await asRole(db, 'authenticated', owner);
    await db.query("insert into generation_style_profiles(user_id,project_id,guidance) values($1,null,'{Keep answers short.}'),($1,$2,'{Skip dates.}')", [owner, deck]);
    await assert.rejects(
      db.query("insert into generation_style_profiles(user_id,project_id,guidance) values($1,null,'{Again}')", [owner]),
      /duplicate key|unique/, 'one learner-wide profile per person');
    await db.query("insert into card_style_signals(user_id,project_id,kind,note) values($1,$2,'instruction','Focus on brain regions')", [owner, deck]);
    await db.query("insert into card_style_signals(user_id,project_id,kind,note) values($1,$2,'instruction','Skip dates')", [owner, deck]);

    await asRole(db, 'authenticated', other);
    assert.equal((await db.query('select * from card_style_signals')).rows.length, 0);
    assert.equal((await db.query('select * from generation_style_profiles')).rows.length, 0);
    assert.equal((await db.query('delete from card_style_signals returning id')).rows.length, 0);
    await assert.rejects(
      db.query("insert into card_style_signals(user_id,kind,note) values($1,'instruction','forged')", [owner]),
      /row-level security/);
    await assert.rejects(
      db.query("insert into generation_style_profiles(user_id,guidance) values($1,'{forged}')", [owner]),
      /row-level security/);

    // Deleting the deck cascades to its cards without recording them, and clears the deck's rows.
    await asRole(db, 'authenticated', owner);
    await db.query('update user_study_settings set adaptive_generation=true where user_id=$1', [owner]);
    await db.query('delete from projects where id=$1', [deck]);
    assert.equal((await signals(db)).length, 0);
    await db.exec('reset role');
    const profiles = (await db.query('select project_id, guidance from generation_style_profiles')).rows;
    assert.deepEqual(profiles, [{ project_id: null, guidance: ['Keep answers short.'] }]);
  } finally { await db.close(); }
});
