import assert from "node:assert/strict";
import test from "node:test";
import {
  SupabaseConnector,
  isPermanentUploadRejection,
  storableText,
} from "../dist/connector.js";

const LOG_ID = "11111111-1111-4111-8111-111111111111";

const reviewPair = [
  {
    table: "card_reviews",
    id: "review-1",
    op: "PATCH",
    opData: {
      due: "2026-12-01T00:00:00.000Z",
      stability: 1,
      difficulty: 5,
      elapsed_days: 0,
      scheduled_days: 1,
      learning_steps: 0,
      reps: 2,
      lapses: 0,
      state: 2,
      last_review: "2026-11-30T09:00:00.000Z",
      version: 8,
    },
  },
  {
    table: "review_logs",
    id: LOG_ID,
    op: "PUT",
    opData: {
      card_id: "card-1",
      user_id: "user-1",
      cloze_ord: 0,
      rating: 3,
      state: 1,
      review: "2026-11-30T09:00:00.000Z",
      base_version: 7,
    },
  },
];

const undo = (undone, ...extra) => [
  { table: "review_logs", id: LOG_ID, op: "PATCH", opData: { undone } },
  ...extra,
  {
    table: "card_reviews",
    id: "review-1",
    op: "PATCH",
    opData: { state: 0, version: 9 },
  },
];

const liveSession = () => ({
  data: {
    session: { user: { id: "user-1" }, expires_at: Date.now() / 1000 + 3600 },
  },
});

/**
 * A Supabase client double. `respond(call)` returns the `{ data, error }` for
 * each request; every request is recorded.
 */
function harness(
  crud,
  respond = () => ({ error: null }),
  session = liveSession,
  localRow = () => null,
) {
  const calls = [];
  const finish = (call) => {
    calls.push(call);
    return Promise.resolve({ data: null, error: null, ...respond(call) });
  };
  const filters = (call) => {
    const chain = {
      eq(column, value) {
        call.filters.push([column, value]);
        return chain;
      },
      single: () => finish({ ...call, single: true }),
      limit: () => chain,
      or(expression) {
        call.or = expression;
        return chain;
      },
      // update(...).eq(...).select(...): return the rows the write touched.
      select(columns) {
        call.returning = columns;
        return chain;
      },
      then: (resolve, reject) => finish(call).then(resolve, reject),
    };
    return chain;
  };
  const client = {
    auth: { getSession: async () => session() },
    rpc: (fn, args) => finish({ op: "rpc", fn, args }),
    from: (table) => ({
      select: (columns) => filters({ table, op: "select", columns, filters: [] }),
      update: (payload) => filters({ table, op: "update", payload, filters: [] }),
      delete: () => filters({ table, op: "delete", filters: [] }),
      upsert: (payload, options) =>
        finish({ table, op: "upsert", payload, options }),
    }),
  };
  const connector = new SupabaseConnector({
    client,
    powersyncUrl: "https://sync.example.test",
  });
  let completed = 0;
  let queue = Array.isArray(crud[0]) ? [...crud] : [crud];
  const database = {
    getOptional: async (sql, params) => localRow(sql, params),
    getNextCrudTransaction: async () =>
      queue.length === 0
        ? null
        : {
            crud: queue[0],
            complete: async () => {
              completed += 1;
              queue = queue.slice(1);
            },
          },
  };
  return {
    calls,
    completed: () => completed,
    upload: () => connector.uploadData(database),
  };
}

const cardNotFound = { code: "42501", message: "Card not found" };

const conflict = { code: "PT409", message: "Card review changed" };

test("only rejections the server repeats on every retry count as permanent", () => {
  assert.equal(isPermanentUploadRejection(cardNotFound), true);
  assert.equal(isPermanentUploadRejection(conflict), true);
  assert.equal(
    isPermanentUploadRejection({
      code: "23503",
      message: 'insert or update on table "card_reviews" violates foreign key constraint',
    }),
    true,
  );
  for (const transient of [
    { code: "42501", message: "Authentication required" },
    { code: "42501", message: "A verified review ID is required" },
    { code: "42501", message: "Account deletion is in progress" },
    { code: "42501", message: 'new row violates row-level security policy for table "cards"' },
    { code: "PGRST301", message: "JWT expired" },
    { code: "PGRST303", message: "JWT expired" },
    { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" },
    // A real serialization failure, and the conflict code of a database from
    // before 20261207120000: both may pass on a retry.
    { code: "40001", message: "could not serialize access due to concurrent update" },
    { code: "40001", message: "Card review changed" },
    { code: "23505", message: "duplicate key value" },
    { code: "", message: "TypeError: Network request failed" },
    null,
    "Card not found",
  ]) {
    assert.equal(isPermanentUploadRejection(transient), false, JSON.stringify(transient));
  }
});

test("a queued review of a card deleted elsewhere is dropped instead of blocking the queue", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const later = [{ table: "cards", id: "card-2", op: "PATCH", opData: { front: "Q" } }];
  const { calls, completed, upload } = harness([reviewPair, later], (call) =>
    call.op === "rpc" ? { error: cardNotFound } : {},
  );

  await upload();
  assert.equal(completed(), 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /Card not found/);

  // The change behind it goes straight up: no backoff was scheduled.
  await upload();
  assert.equal(completed(), 2);
  assert.equal(calls.at(-1).table, "cards");
});

test("a review the server answers with a conflict (PT409) is dropped instead of blocking the queue", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const later = [{ table: "cards", id: "card-2", op: "PATCH", opData: { front: "Q" } }];
  const { calls, completed, upload } = harness([reviewPair, later], (call) =>
    call.op === "rpc" ? { error: conflict } : {},
  );

  await upload();
  assert.equal(completed(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /PT409 Card review changed/);

  await upload();
  assert.equal(completed(), 2);
  assert.equal(calls.at(-1).table, "cards");
});

test("an undo the server answers with a conflict (PT409) is dropped", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { completed, upload } = harness(undo(1), (call) =>
    call.single
      ? { data: { card_id: "card-1", cloze_ord: 0 } }
      : call.op === "rpc"
        ? {
            error: {
              code: "PT409",
              message: "This review needs to sync before undo is available",
            },
          }
        : {},
  );
  await upload();
  assert.equal(completed(), 1);
});

test("a serialization failure (40001) keeps the review queued for a retry", async (t) => {
  t.mock.method(console, "warn", () => {});
  const error = {
    code: "40001",
    message: "could not serialize access due to concurrent update",
  };
  const { completed, upload } = harness(reviewPair, () => ({ error }));
  await assert.rejects(upload, error);
  assert.equal(completed(), 0);
});

test("auth failures keep the review queued for a retry after the session refreshes", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const error of [
    { code: "42501", message: "Authentication required" },
    { code: "PGRST301", message: "JWT expired" },
  ]) {
    const { completed, upload } = harness(reviewPair, () => ({ error }));
    await assert.rejects(upload, error);
    assert.equal(completed(), 0, error.message);
  }
});

test("without a live session a 'Card not found' is not trusted", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { completed, upload } = harness(
    reviewPair,
    () => ({ error: cardNotFound }),
    () => ({ data: { session: null } }),
  );
  await assert.rejects(upload, cardNotFound);
  assert.equal(completed(), 0);
});

test("an undo whose review log went with its card is dropped", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { calls, completed, upload } = harness(undo(1), (call) =>
    call.single
      ? {
          error: {
            code: "PGRST116",
            message: "JSON object requested, multiple (or no) rows returned",
          },
        }
      : {},
  );
  await upload();
  assert.equal(completed(), 1);
  assert.equal(calls.filter((call) => call.op === "rpc").length, 0);
});

test("an undo restore on a deleted card is dropped", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { completed, upload } = harness(undo(1), (call) =>
    call.single
      ? { data: { card_id: "card-1", cloze_ord: 0 } }
      : call.op === "rpc"
        ? { error: cardNotFound }
        : {},
  );
  await upload();
  assert.equal(completed(), 1);
});

test("an undo lookup that fails for another reason stays queued", async (t) => {
  t.mock.method(console, "warn", () => {});
  const error = { code: "PGRST301", message: "JWT expired" };
  const { completed, upload } = harness(undo(1), () => ({ error }));
  await assert.rejects(upload, error);
  assert.equal(completed(), 0);
});

test("a redo queued with an empty review_logs patch still restores through the RPC", async () => {
  const { calls, completed, upload } = harness(
    undo(0, { table: "review_logs", id: LOG_ID, op: "PATCH", opData: {} }),
    (call) => (call.single ? { data: { card_id: "card-1", cloze_ord: 0 } } : {}),
  );
  await upload();
  assert.equal(completed(), 1);
  const rpc = calls.filter((call) => call.op === "rpc");
  assert.deepEqual(rpc, [
    {
      op: "rpc",
      fn: "restore_card_review",
      args: { p_card_id: "card-1", p_cloze_ord: 0, p_log_id: LOG_ID, p_undone: false },
    },
  ]);
  assert.equal(calls.filter((call) => call.op === "update").length, 0);
});

test("an undo batched with another review_logs change still takes the ordinary path", async () => {
  const { calls, upload } = harness(
    undo(1, { table: "review_logs", id: "other-log", op: "PATCH", opData: {} }),
  );
  await upload();
  assert.equal(calls.filter((call) => call.op === "rpc").length, 0);
});

test("a write whose parent was deleted is skipped and the rest of its transaction applied", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const fkViolation = {
    code: "23503",
    message: 'insert or update on table "card_reviews" violates foreign key constraint',
  };
  const { calls, completed, upload } = harness(
    [
      {
        table: "card_reviews",
        id: "review-9",
        op: "PUT",
        opData: { card_id: "gone", user_id: "user-1", cloze_ord: 0, state: 2, reps: 3 },
      },
      { table: "cards", id: "card-2", op: "PATCH", opData: { front: "Q" } },
    ],
    (call) => (call.op === "upsert" ? { error: fkViolation } : {}),
  );
  await upload();
  assert.equal(completed(), 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(
    calls.map((call) => `${call.op} ${call.table}`),
    ["upsert card_reviews", "update cards"],
  );
});

const suspendPut = {
  table: "card_reviews",
  id: "local-review",
  op: "PUT",
  opData: {
    card_id: "card-1",
    user_id: "user-1",
    cloze_ord: 0,
    due: "2026-11-30T09:00:00.000Z",
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    learning_steps: 0,
    reps: 0,
    lapses: 0,
    state: 0,
    last_review: null,
    suspended: 1,
    version: 0,
    created_at: "2026-11-30T09:00:00.000Z",
    updated_at: "2026-11-30T09:00:00.000Z",
  },
};
const duplicate = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "card_reviews_card_user_ord_key"',
};

test("an offline suspend lands on the server's existing review row without touching its schedule", async () => {
  const unsuspend = {
    table: "card_reviews",
    id: "local-review",
    op: "PATCH",
    opData: { suspended: 0, updated_at: "2026-11-30T09:01:00.000Z" },
  };
  const { calls, completed, upload } = harness([[suspendPut], [unsuspend]], (call) =>
    call.op === "upsert" ? { error: duplicate } : {},
  );
  await upload();
  await upload();
  assert.equal(completed(), 2);
  const naturalKey = [
    ["card_id", "card-1"],
    ["user_id", "user-1"],
    ["cloze_ord", 0],
  ];
  assert.deepEqual(calls.slice(1), [
    {
      table: "card_reviews",
      op: "update",
      payload: { suspended: true, updated_at: "2026-11-30T09:00:00.000Z" },
      filters: naturalKey,
    },
    {
      table: "card_reviews",
      op: "update",
      payload: { suspended: false, updated_at: "2026-11-30T09:01:00.000Z" },
      filters: naturalKey,
    },
  ]);
});

test("a duplicate review row carrying a real schedule is dropped, leaving the server's row as it is", async (t) => {
  // An occlusion region added on two devices, or studied on one of them: the
  // conflict repeats on every retry, so the copy gives way to the server's row.
  const warn = t.mock.method(console, "warn", () => {});
  const { calls, completed, upload } = harness(
    [{ ...suspendPut, opData: { ...suspendPut.opData, state: 2, reps: 4 } }],
    (call) => (call.op === "upsert" ? { error: duplicate } : {}),
  );
  await upload();
  assert.equal(completed(), 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(calls.filter((call) => call.op === "update").length, 0);
});

const suspendPatch = {
  table: "card_reviews",
  id: "local-review",
  op: "PATCH",
  opData: { suspended: 1, updated_at: "2026-11-30T09:02:00.000Z" },
};

test("a suspend whose local review id the server never used lands on the row for the same card and ordinal", async () => {
  const lookups = [];
  const { calls, completed, upload } = harness(
    [suspendPatch],
    // The update by id touches no row: the server keeps this review under its own id.
    (call) => (call.returning ? { data: [] } : {}),
    liveSession,
    (sql, params) => {
      lookups.push(params);
      return { card_id: "card-1", user_id: "user-1", cloze_ord: 2 };
    },
  );
  await upload();
  assert.equal(completed(), 1);
  assert.deepEqual(lookups, [["local-review"]]);
  const payload = { suspended: true, updated_at: "2026-11-30T09:02:00.000Z" };
  assert.deepEqual(calls, [
    {
      table: "card_reviews",
      op: "update",
      payload,
      filters: [["id", "local-review"]],
      returning: "id",
    },
    {
      table: "card_reviews",
      op: "update",
      payload,
      filters: [
        ["card_id", "card-1"],
        ["user_id", "user-1"],
        ["cloze_ord", 2],
      ],
    },
  ]);
});

test("a suspend that reaches its row by id is sent once", async () => {
  const { calls, completed, upload } = harness(
    [suspendPatch],
    (call) => (call.returning ? { data: [{ id: "local-review" }] } : {}),
    liveSession,
    () => assert.fail("the local row is not needed"),
  );
  await upload();
  assert.equal(completed(), 1);
  assert.equal(calls.length, 1);
});

test("a suspend with no server row and no local row left is acknowledged", async () => {
  // The card went (deleted here later in the queue, or on another device).
  const { calls, completed, upload } = harness([suspendPatch], (call) =>
    call.returning ? { data: [] } : {},
  );
  await upload();
  assert.equal(completed(), 1);
  assert.equal(calls.length, 1);
});

test("a review patch that carries a schedule is never re-keyed", async () => {
  const { calls, upload } = harness(
    [
      {
        table: "card_reviews",
        id: "local-review",
        op: "PATCH",
        opData: { suspended: 0, state: 2, updated_at: "2026-11-30T09:02:00.000Z" },
      },
    ],
    () => ({ data: [] }),
    liveSession,
    () => assert.fail("only a suspend-only patch is carried over by key"),
  );
  await upload();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].returning, undefined);
});

const rlsRefusal = (table) => ({
  code: "42501",
  message: `new row violates row-level security policy for table "${table}"`,
});

test("a card made offline in a deck deleted elsewhere is dropped once its parent is confirmed gone", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { calls, completed, upload } = harness(
    [
      [{ table: "cards", id: "card-new", op: "PUT", opData: { job_id: "job-gone", front: "Q" } }],
      [{ table: "cards", id: "card-2", op: "PATCH", opData: { front: "later" } }],
    ],
    (call) => {
      if (call.op === "upsert") return { error: rlsRefusal("cards") };
      if (call.op === "select") return { data: [] };
      return {};
    },
  );
  await upload();
  await upload();
  assert.equal(completed(), 2);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(
    calls.filter((call) => call.op === "select").map((call) => [call.table, call.filters]),
    [["generation_jobs", [["id", "job-gone"]]]],
  );
  assert.equal(calls.filter((call) => call.op === "update").length, 1);
});

test("a refused insert whose parent is still there stays queued", async () => {
  const { completed, upload } = harness(
    [{ table: "cards", id: "card-new", op: "PUT", opData: { job_id: "job-1", front: "Q" } }],
    (call) => {
      if (call.op === "upsert") return { error: rlsRefusal("cards") };
      if (call.op === "select") return { data: [{ id: "job-1" }] };
      return {};
    },
  );
  await assert.rejects(upload(), { code: "42501" });
  assert.equal(completed(), 0);
});

test("a refused insert stays queued when the parent lookup itself fails", async () => {
  const { completed, upload } = harness(
    [{ table: "card_reviews", id: "review-new", op: "PUT", opData: { card_id: "card-1", suspended: 1, state: 0, reps: 0 } }],
    (call) => {
      if (call.op === "upsert") return { error: rlsRefusal("card_reviews") };
      if (call.op === "select") return { error: { code: "", message: "TypeError: Failed to fetch" } };
      return {};
    },
  );
  await assert.rejects(upload(), { code: "42501" });
  assert.equal(completed(), 0);
});

test("the first card of an empty deck deleted elsewhere does not hold the queue", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { completed, upload } = harness(
    [
      { table: "sources", id: "source-new", op: "PUT", opData: { project_id: "deck-gone", type: "text" } },
      { table: "generation_jobs", id: "job-new", op: "PUT", opData: { source_id: "source-new", status: "ready" } },
      { table: "cards", id: "card-new", op: "PUT", opData: { job_id: "job-new", front: "Q" } },
    ],
    (call) => {
      if (call.op === "select") return { data: [] };
      if (call.op !== "upsert") return {};
      if (call.table === "sources")
        return { error: { code: "23503", message: "violates foreign key constraint" } };
      if (call.table === "generation_jobs")
        return { error: { code: "P0001", message: "GENERATION_JOB_OWNER_MISSING" } };
      return { error: rlsRefusal("cards") };
    },
  );
  await upload();
  assert.equal(completed(), 1);
  assert.equal(warn.mock.callCount(), 3);
});

test("a row uploaded a second time does not overwrite the server's copy", async () => {
  const { calls, upload } = harness([
    { table: "cards", id: "card-new", op: "PUT", opData: { job_id: "job-1", front: "Q" } },
    { table: "user_study_settings", id: "user-1", op: "PUT", opData: { day_start_hour: 4 } },
  ]);
  await upload();
  const upserts = calls.filter((call) => call.op === "upsert");
  assert.deepEqual(upserts.map((call) => [call.table, call.options]), [
    ["cards", { onConflict: "id", ignoreDuplicates: true }],
    ["user_study_settings", { onConflict: "user_id", ignoreDuplicates: false }],
  ]);
});

test("text the database cannot store is cleaned before upload", async () => {
  assert.equal(storableText("plain"), "plain");
  assert.equal(storableText("a\u0000b"), "ab");
  assert.equal(storableText("ok \u{1F600} \uD83D end \uDE00"), "ok \u{1F600} \uFFFD end \uFFFD");
  const { calls, upload } = harness([
    { table: "cards", id: "card-1", op: "PATCH", opData: { front: "bad \u0000 char", tags: JSON.stringify(["a\u0000"]) } },
  ]);
  await upload();
  assert.deepEqual(calls.find((call) => call.op === "update").payload, {
    front: "bad  char",
    tags: ["a"],
  });
});

test("a value the database refuses every time is dropped, not retried forever", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal(isPermanentUploadRejection({ code: "22P05", message: "unsupported Unicode escape sequence" }), true);
  assert.equal(isPermanentUploadRejection({ code: "22003", message: "numeric field overflow" }), true);
  assert.equal(isPermanentUploadRejection({ code: "23502", message: "null value in column" }), true);
  assert.equal(isPermanentUploadRejection({ code: "23514", message: "violates check constraint" }), true);
  const { completed, upload } = harness(
    [
      [{ table: "cards", id: "card-1", op: "PATCH", opData: { sort_order: 1e30 } }],
      [{ table: "cards", id: "card-2", op: "PATCH", opData: { front: "later" } }],
    ],
    (call) =>
      call.op === "update" && call.filters[0][1] === "card-1"
        ? { error: { code: "22003", message: "integer out of range" } }
        : {},
  );
  await upload();
  await upload();
  assert.equal(completed(), 2);
  assert.equal(warn.mock.callCount(), 1);
});

test("a document saved offline does not replace a later save from another device", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const save = {
    table: "sources",
    id: "source-1",
    op: "PATCH",
    opData: {
      edited_content: JSON.stringify({ type: "doc", content: [] }),
      raw_text: "older text",
      content_edited_at: "2026-12-01T10:00:00.000Z",
    },
  };
  const { calls, completed, upload } = harness([[save], [save]], (call) =>
    // First upload: the server's copy is older, one row changes. Second: it is newer.
    call.op === "update" ? { data: completedSoFar() === 0 ? [{ id: "source-1" }] : [] } : {},
  );
  function completedSoFar() {
    return completed();
  }
  await upload();
  await upload();
  assert.equal(completed(), 2);
  const [first] = calls.filter((call) => call.op === "update");
  assert.deepEqual(first.filters, [["id", "source-1"]]);
  assert.equal(
    first.or,
    'content_edited_at.is.null,content_edited_at.lte."2026-12-01T10:00:00.000Z"',
  );
  assert.deepEqual(first.payload.edited_content, { type: "doc", content: [] });
  assert.equal(warn.mock.callCount(), 1);
});
