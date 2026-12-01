import { fullSchema } from "./full-schema.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const u = "10000000-0000-4000-8000-000000000001";
const c = "20000000-0000-4000-8000-000000000001";

async function setup(settings) {
  const { db } = await fullSchema();
  await db.exec(`
    insert into auth.users(id,email) values('${u}','owner@example.test');
    insert into public.projects(id,user_id,name,deck_name) values('${c}','${u}','Fixture','Fixture');
    insert into public.sources(id,user_id,project_id,type) values('${c}','${u}','${c}','text');
    insert into public.generation_jobs(id,source_id) values('${c}','${c}');
    insert into public.cards(id,job_id,type,front,back) values('${c}','${c}','basic','Question','Answer');
    ${settings ? `insert into public.user_study_settings(user_id,timezone,day_start_hour) values('${u}','${settings.timezone}',${settings.hour});` : ""}
    select set_config('request.jwt.claim.sub','${u}',false);
    select set_config('request.jwt.claim.role','authenticated',false);
  `);
  return db;
}

async function review(db, at, undone = false) {
  await db.query(
    `insert into public.review_logs(card_id,user_id,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review,undone)
     values($1,$2,3,2,$3,1,5,0,0,1,$3,$4)`,
    [c, u, at, undone],
  );
}

const days = async (db, start, end) =>
  (
    await db.query(
      "select to_char(day,'YYYY-MM-DD') as day, count::int as count from review_counts_by_day($1,$2,$3)",
      [u, start, end],
    )
  ).rows;

test("reviews are counted on the user's study day, not the UTC date", async () => {
  const db = await setup({ timezone: "America/Los_Angeles", hour: 4 });
  try {
    await review(db, "2026-12-02T02:00:00Z"); // 6 pm on Dec 1 in Los Angeles
    await review(db, "2026-12-02T03:30:00Z"); // 7:30 pm on Dec 1
    await review(db, "2026-12-02T10:00:00Z"); // 2 am on Dec 2: before the rollover, still Dec 1
    await review(db, "2026-12-02T13:00:00Z"); // 5 am on Dec 2
    assert.deepEqual(await days(db, "2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z"), [
      { day: "2026-12-01", count: 3 },
      { day: "2026-12-02", count: 1 },
    ]);
    // The same days the streak is counted in.
    const streakDays = (
      await db.query("select to_char(day,'YYYY-MM-DD') as day from get_user_study_days($1,$2) order by 1", [
        u,
        "2026-12-01T00:00:00Z",
      ])
    ).rows.map((row) => row.day);
    assert.deepEqual(streakDays, ["2026-12-01", "2026-12-02"]);
  } finally {
    await db.close();
  }
});

test("a review that was undone is not counted", async () => {
  const db = await setup({ timezone: "America/Los_Angeles", hour: 4 });
  try {
    await review(db, "2026-12-01T20:00:00Z", true);
    await review(db, "2026-12-01T20:00:05Z");
    assert.deepEqual(await days(db, "2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z"), [
      { day: "2026-12-01", count: 1 },
    ]);
  } finally {
    await db.close();
  }
});

test("no saved settings, or an unknown timezone, means UTC days with the 4 am rollover", async () => {
  for (const settings of [null, { timezone: "Not/AZone", hour: 4 }]) {
    const db = await setup(settings);
    try {
      await review(db, "2026-12-02T03:00:00Z"); // before 4 am UTC: Dec 1
      await review(db, "2026-12-02T05:00:00Z");
      assert.deepEqual(await days(db, "2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z"), [
        { day: "2026-12-01", count: 1 },
        { day: "2026-12-02", count: 1 },
      ]);
    } finally {
      await db.close();
    }
  }
});

test("the range still bounds the reviews by instant, as the deployed app passes it", async () => {
  const db = await setup({ timezone: "Australia/Sydney", hour: 4 });
  try {
    await review(db, "2026-11-30T23:59:00Z"); // outside
    await review(db, "2026-12-01T00:30:00Z"); // 11:30 am on Dec 1 in Sydney
    assert.deepEqual(await days(db, "2026-12-01T00:00:00Z", "2026-12-01T23:59:59Z"), [
      { day: "2026-12-01", count: 1 },
    ]);
  } finally {
    await db.close();
  }
});
