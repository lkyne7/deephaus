import { fullSchema } from "./full-schema.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const owner = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const deck = (n) => `20000000-0000-4000-8000-00000000000${n}`;
const card = (n) => `50000000-0000-4000-8000-00000000000${n}`;

async function setup() {
  const { db } = await fullSchema();
  await db.exec(`
    insert into auth.users(id,email) values('${owner}','owner@example.test'),('${other}','other@example.test');
    insert into public.projects(id,user_id,name,deck_name) values
      ('${deck(1)}','${owner}','Owner deck','Owner deck'),('${deck(2)}','${other}','Other deck','Other deck');
    insert into public.sources(id,user_id,project_id,type) values
      ('${deck(1)}','${owner}','${deck(1)}','apkg'),('${deck(2)}','${other}','${deck(2)}','text');
    insert into public.generation_jobs(id,source_id) values('${deck(1)}','${deck(1)}'),('${deck(2)}','${deck(2)}');
    insert into public.cards(id,job_id,type,front,back,cloze_text,extra,occlusion_data,source_quote) values
      ('${card(1)}','${deck(1)}','basic','What does pepsin do?','Digests protein.',null,null,null,null),
      ('${card(2)}','${deck(2)}','basic','  What does   pepsin do? ','Digests protein.',null,null,null,'from the text'),
      ('${card(3)}','${deck(1)}','cloze',null,null,'{{c1::Pepsin}} works at pH {{c2::2}}; {{c1::pepsinogen}} is its precursor. $E=mc^2$','<img src="https://example.test/a.png"> [sound:a.mp3]',null,null),
      ('${card(4)}','${deck(1)}','image-occlusion','Label the stomach',null,null,null,'{"imageUrl":"https://example.test/s.png","rects":[{"id":"a"},{"id":"b"},{"id":"c"}]}',null);
  `);
  return db;
}
const content = async (db, n) =>
  (await db.query("select * from private.card_content where card_id=$1", [card(n)])).rows[0];

test("each card has one content record with its fingerprint, size, parts and media", async () => {
  const db = await setup();
  try {
    const basic = await content(db, 1);
    assert.equal(basic.user_id, owner);
    assert.equal(basic.project_id, deck(1));
    assert.match(basic.content_hash, /^[0-9a-f]{64}$/);
    assert.deepEqual(
      [basic.front_chars, basic.back_chars, basic.cloze_chars, basic.study_parts],
      [20, 16, 0, 1],
    );
    assert.deepEqual([basic.has_image, basic.has_audio, basic.has_maths], [false, false, false]);
    assert.equal(basic.source_type, "apkg");

    // The same wording in another account, spaced differently, is the same content.
    const twin = await content(db, 2);
    assert.equal(twin.content_hash, basic.content_hash);
    assert.equal(twin.user_id, other);
    assert.equal(twin.has_source_quote, true);

    const cloze = await content(db, 3);
    assert.notEqual(cloze.content_hash, basic.content_hash);
    // c1 appears twice but is one blank to study.
    assert.equal(cloze.study_parts, 2);
    assert.deepEqual([cloze.has_image, cloze.has_audio, cloze.has_maths], [true, true, true]);

    const occlusion = await content(db, 4);
    assert.equal(occlusion.study_parts, 3);
    assert.equal(occlusion.has_image, true);

    // A change of wording changes the fingerprint; a change of tags does not.
    await db.exec(`update cards set tags='{anatomy}' where id='${card(1)}'`);
    assert.equal((await content(db, 1)).content_hash, basic.content_hash);
    await db.exec(`update cards set back='Breaks down protein.' where id='${card(1)}'`);
    assert.notEqual((await content(db, 1)).content_hash, basic.content_hash);
    // The earlier wording, hashed from what a version row would hold, matches the old fingerprint.
    const earlier = await db.query(
      "select private.card_content_hash('basic','What does pepsin do?','Digests protein.',null,null) as hash",
    );
    assert.equal(earlier.rows[0].hash, basic.content_hash);
  } finally {
    await db.close();
  }
});

test("a card's Anki note is recorded by its owner only and shows in its content record", async () => {
  const db = await setup();
  try {
    await db.exec(`
      set role authenticated;
      select set_config('request.jwt.claim.sub','${owner}',false);
      select set_config('request.jwt.claim.role','authenticated',false);
      insert into card_anki_notes(card_id,user_id,guid,note_type) values('${card(1)}','${owner}','Jq8;k]1!Ab','AnKingOverhaul');
    `);
    // Not for somebody else's card, and not under somebody else's name.
    await assert.rejects(
      db.query(`insert into card_anki_notes(card_id,user_id,guid) values('${card(2)}','${owner}','x')`),
      /row-level security/,
    );
    await assert.rejects(
      db.query(`insert into card_anki_notes(card_id,user_id,guid) values('${card(3)}','${other}','x')`),
      /row-level security/,
    );
    await assert.rejects(db.query(`update card_anki_notes set guid='changed'`), /permission denied/);
    await assert.rejects(db.query("select * from private.card_content"), /permission denied/);
    await db.exec(`select set_config('request.jwt.claim.sub','${other}',false);`);
    assert.equal((await db.query("select count(*)::int as n from card_anki_notes")).rows[0].n, 0);
    await db.exec("reset role;");

    const record = await content(db, 1);
    assert.equal(record.anki_guid, "Jq8;k]1!Ab");
    assert.equal(record.anki_note_type, "AnKingOverhaul");
    assert.equal((await content(db, 3)).anki_guid, null);

    // The note goes when the card goes.
    await db.exec(`delete from cards where id='${card(1)}'`);
    assert.equal((await db.query("select count(*)::int as n from card_anki_notes")).rows[0].n, 0);
  } finally {
    await db.close();
  }
});
