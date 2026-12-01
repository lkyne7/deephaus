import { fullSchema } from "./full-schema.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const u = "10000000-0000-4000-8000-000000000001";
const p = "20000000-0000-4000-8000-000000000001";
const job = (n) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function setup() {
  const { db } = await fullSchema();
  await db.exec(`
    insert into auth.users(id,email) values('${u}','owner@example.test');
    insert into public.projects(id,user_id,name,deck_name) values('${p}','${u}','Fixture','Fixture');
    insert into public.sources(id,user_id,project_id,type) values('${p}','${u}','${p}','pdf');
  `);
  return db;
}

/** A job the worker claimed `attempts` times and last heard from `minutes` ago. */
async function processingJob(db, n, attempts, minutes) {
  await db.exec(`
    insert into public.source_extraction_jobs(id,source_id,storage_path,filename,status,phase,attempts,heartbeat_at)
      values('${job(n)}','${p}','${u}/${p}/book.pdf','book.pdf','processing','ocr',${attempts},now() - interval '${minutes} minutes');
  `);
}

const row = async (db, n) =>
  (await db.query("select status, phase, progress, attempts, error from source_extraction_jobs where id=$1", [job(n)])).rows[0];
const claim = async (db) => (await db.query("select (claim_source_extraction_job()).id as id")).rows[0].id;

test("a job whose worker died on its last attempt is failed and its OCR credits released", async () => {
  const db = await setup();
  try {
    await processingJob(db, 1, 3, 11);
    await db.exec(`
      insert into ai_credit_transactions(user_id,idempotency_key,action,reserved_credits,resource_type,resource_id)
        values('${u}','pdf-ocr:${job(1)}','pdf_ocr',40,'source_extraction_job','${job(1)}');
    `);
    assert.equal((await db.query("select reserved from ai_credit_periods")).rows[0].reserved, 40);

    assert.equal(await claim(db), null);

    const failed = await row(db, 1);
    assert.equal(failed.status, "failed");
    assert.equal(failed.phase, "failed");
    assert.equal(failed.progress, 100);
    assert.equal(failed.attempts, 3);
    assert.match(failed.error, /stopped unexpectedly/);
    assert.deepEqual(
      (await db.query("select status, charged_credits from ai_credit_transactions")).rows[0],
      { status: "released", charged_credits: 0 },
    );
    assert.deepEqual((await db.query("select reserved, used from ai_credit_periods")).rows[0], { reserved: 0, used: 0 });

    // A second claim finds nothing left to fail and leaves the row alone.
    assert.equal(await claim(db), null);
    assert.equal((await row(db, 1)).status, "failed");
  } finally { await db.close(); }
});

test("stale jobs with attempts left are still taken back, and live jobs are left alone", async () => {
  const db = await setup();
  try {
    await processingJob(db, 1, 2, 11); // stale, one attempt left
    await processingJob(db, 2, 3, 2); // last attempt, still heartbeating
    await processingJob(db, 3, 1, 2); // running normally

    assert.equal(await claim(db), job(1));
    assert.deepEqual(
      { ...(await row(db, 1)), progress: undefined },
      { status: "processing", phase: "starting", progress: undefined, attempts: 3, error: null },
    );
    assert.equal((await row(db, 2)).status, "processing");
    assert.equal((await row(db, 3)).status, "processing");
    assert.equal(await claim(db), null);
  } finally { await db.close(); }
});
