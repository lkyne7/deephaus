import assert from "node:assert/strict";
import test from "node:test";
import {
  hasSyncedPastServerWrite,
  shouldUseLocalRead,
  shouldUseLocalWrite,
} from "../dist/offline-routing.js";
import {
  getLocalOwnerIds,
  localDataNeedsReset,
} from "../dist/queries/user-scope.js";
import { SupabaseConnector } from "../dist/connector.js";

test("local owner detection reads persisted account identifiers", async () => {
  let query = "";
  const db = {
    getAll: async (sql) => {
      query = sql;
      return [{ user_id: "user-a" }];
    },
  };

  await assert.doesNotReject(async () => {
    assert.deepEqual(await getLocalOwnerIds(db), ["user-a"]);
  });
  assert.match(query, /FROM projects/);
  assert.match(query, /FROM user_profiles/);
  assert.match(query, /LIMIT 2/);
});

test("local reads preserve pending writes while online", () => {
  assert.equal(
    shouldUseLocalRead({ online: true, hasPendingWrites: true }),
    true,
  );
  assert.equal(
    shouldUseLocalRead({ online: true, hasPendingWrites: false }),
    false,
  );
});

test("local reads handle offline and transport-failure fallbacks", () => {
  assert.equal(shouldUseLocalRead({ online: false }), true);
  assert.equal(shouldUseLocalRead({ online: true, forceLocal: true }), true);
});

test("online writes use the server until the first local sync", () => {
  assert.equal(
    shouldUseLocalWrite({
      online: true,
      hasPendingWrites: false,
      hasSyncedData: false,
    }),
    false,
  );
  assert.equal(
    shouldUseLocalWrite({
      online: true,
      hasPendingWrites: false,
      hasSyncedData: true,
    }),
    true,
  );
});

test("writes still queue when offline or after a transport failure", () => {
  assert.equal(
    shouldUseLocalWrite({ online: false, hasSyncedOnce: true }),
    true,
  );
  assert.equal(
    shouldUseLocalWrite({ online: true, forceLocal: true, hasSyncedOnce: true }),
    true,
  );
});

test("offline writes are blocked until the first full sync completes", () => {
  // An empty/partial replica must not accept authoritative writes; the API
  // call is allowed to fail visibly instead.
  assert.equal(shouldUseLocalWrite({ online: false }), false);
  assert.equal(
    shouldUseLocalWrite({ online: false, hasSyncedOnce: false }),
    false,
  );
  assert.equal(shouldUseLocalWrite({ online: true, forceLocal: true }), false);
  // Pending writes always stay local so the queue drains in order.
  assert.equal(
    shouldUseLocalWrite({ online: false, hasPendingWrites: true }),
    true,
  );
});

test("server writes hold local routing until a newer sync checkpoint", () => {
  const serverWriteAt = Date.parse("2026-08-24T20:00:00.000Z");
  assert.equal(
    hasSyncedPastServerWrite(
      true,
      new Date("2026-08-24T19:59:59.000Z"),
      serverWriteAt,
    ),
    false,
  );
  assert.equal(
    hasSyncedPastServerWrite(
      true,
      new Date("2026-08-24T20:00:01.000Z"),
      serverWriteAt,
    ),
    true,
  );
  assert.equal(hasSyncedPastServerWrite(true, undefined, 0), true);
});

test("persisted data is cleared for a different account", () => {
  assert.equal(localDataNeedsReset(["user-a"], null, "user-b"), true);
  assert.equal(localDataNeedsReset(["user-a"], "user-a", "user-b"), true);
  assert.equal(localDataNeedsReset(["user-a"], "user-a", "user-a"), false);
  assert.equal(localDataNeedsReset([], null, "user-a"), false);
});

test("unsupported writes remain queued instead of being silently discarded", async () => {
  let completed = false;
  const connector = new SupabaseConnector({
    client: {},
    powersyncUrl: "https://sync.example.test",
  });
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [{ table: "user_profiles", id: "profile-1", op: "PUT" }],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await assert.rejects(
    connector.uploadData(database),
    /Refusing write to non-writable table user_profiles/,
  );
  assert.equal(completed, false);
});

test("writes queued for the retired Cram tables are dropped, not left blocking the queue", async () => {
  // A build from before Exams may still hold a cram answer. Its tables and
  // its function no longer exist, and cram history was not carried over.
  let completed = false;
  const touched = [];
  const connector = new SupabaseConnector({
    client: {
      rpc: async (name) => {
        touched.push(name);
        return { error: null };
      },
      from: (table) => {
        touched.push(table);
        return {};
      },
    },
    powersyncUrl: "https://sync.example.test",
  });
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [
        { table: "cram_plan_items", id: "item-1", op: "PATCH", opData: { version: 4 } },
        {
          table: "cram_review_logs",
          id: "log-1",
          op: "PUT",
          opData: { plan_id: "plan-1", rating: 3 },
        },
      ],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await connector.uploadData(database);

  assert.equal(completed, true);
  assert.deepEqual(touched, []);
});

test("queued card reviews replay atomically with their mutation UUID", async () => {
  let completed = false;
  let rpcCall = null;
  const connector = new SupabaseConnector({
    client: {
      rpc: async (name, args) => {
        rpcCall = { name, args };
        return { error: null };
      },
    },
    powersyncUrl: "https://sync.example.test",
  });
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [
        {
          table: "card_reviews",
          id: "review-1",
          op: "PATCH",
          opData: {
            due: "2026-08-25T00:00:00.000Z",
            stability: 1,
            difficulty: 5,
            elapsed_days: 0,
            scheduled_days: 1,
            learning_steps: 0,
            reps: 2,
            lapses: 0,
            state: 2,
            last_review: "2026-08-24T23:00:00.000Z",
            version: 8,
          },
        },
        {
          table: "review_logs",
          id: "11111111-1111-4111-8111-111111111111",
          op: "PUT",
          opData: {
            card_id: "card-1",
            user_id: "user-1",
            cloze_ord: 0,
            rating: 3,
            state: 1,
            due: "2026-08-24T23:00:00.000Z",
            stability: 1,
            difficulty: 5,
            elapsed_days: 0,
            last_elapsed_days: 0,
            scheduled_days: 1,
            review: "2026-08-24T23:00:00.000Z",
            base_version: 7,
            context: "exam",
            exam_id: "22222222-2222-4222-8222-222222222222",
            response_ms: 4200,
            hint_used: 1,
            explain_used: 0,
            surface: "ios",
            desired_retention: 0.9,
          },
        },
      ],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await connector.uploadData(database);

  assert.equal(completed, true);
  assert.equal(rpcCall.name, "apply_card_review");
  assert.equal(rpcCall.args.p_mutation_id, "11111111-1111-4111-8111-111111111111");
  assert.equal(rpcCall.args.p_expected_version, 7);
  assert.equal(rpcCall.args.p_card_id, "card-1");
  // Where and how fast the card was answered travels in the log payload.
  assert.equal(rpcCall.args.p_log.context, "exam");
  assert.equal(rpcCall.args.p_log.exam_id, "22222222-2222-4222-8222-222222222222");
  assert.equal(rpcCall.args.p_log.response_ms, 4200);
  // Help on screen is stored as 0/1 on the device and sent as true/false.
  assert.equal(rpcCall.args.p_log.hint_used, true);
  assert.equal(rpcCall.args.p_log.explain_used, false);
  assert.equal(rpcCall.args.p_log.surface, "ios");
  assert.equal(rpcCall.args.p_log.desired_retention, 0.9);
});

test("sparse card review PATCHes hydrate unchanged fields before replay", async () => {
  let completed = false;
  let rpcCall = null;
  let selectedId = null;
  const connector = new SupabaseConnector({
    client: {
      from: (table) => {
        assert.equal(table, "card_reviews");
        return {
          select: () => ({
            eq: (_column, id) => {
              selectedId = id;
              return {
                maybeSingle: async () => ({
                  data: {
                    id: "review-1",
                    card_id: "card-1",
                    user_id: "user-1",
                    cloze_ord: 0,
                    due: "2026-08-24T23:00:00.000Z",
                    stability: 1,
                    difficulty: 5,
                    elapsed_days: 4,
                    scheduled_days: 7,
                    learning_steps: 0,
                    reps: 2,
                    lapses: 1,
                    state: 2,
                    last_review: "2026-08-20T23:00:00.000Z",
                    version: 7,
                  },
                  error: null,
                }),
              };
            },
          }),
        };
      },
      rpc: async (name, args) => {
        rpcCall = { name, args };
        return { error: null };
      },
    },
    powersyncUrl: "https://sync.example.test",
  });
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [
        {
          table: "card_reviews",
          id: "review-1",
          op: "PATCH",
          // PowerSync omits unchanged non-null columns from PATCH opData.
          opData: {
            due: "2026-08-25T00:00:00.000Z",
            stability: 2,
            version: 8,
          },
        },
        {
          table: "review_logs",
          id: "33333333-3333-4333-8333-333333333333",
          op: "PUT",
          opData: {
            card_id: "card-1",
            user_id: "user-1",
            cloze_ord: 0,
            base_version: 7,
          },
        },
      ],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await connector.uploadData(database);

  assert.equal(completed, true);
  assert.equal(selectedId, "review-1");
  assert.equal(rpcCall.name, "apply_card_review");
  assert.equal(rpcCall.args.p_review.due, "2026-08-25T00:00:00.000Z");
  assert.equal(rpcCall.args.p_review.stability, 2);
  assert.equal(rpcCall.args.p_review.elapsed_days, 4);
  assert.equal(rpcCall.args.p_review.scheduled_days, 7);
  assert.equal(rpcCall.args.p_review.lapses, 1);
  assert.equal(rpcCall.args.p_review.state, 2);
});

test("A serialization failure (40001) keeps the review queued for a retry", async () => {
  // Since 20261207120000 the server reconciles a stale-version review itself
  // and sends PT409 for a conflict it cannot place (dropped: see
  // connector-permanent-rejection). 40001 is left for real serialization
  // failures, which pass on a retry.
  let completed = false;
  const connector = new SupabaseConnector({
    client: {
      rpc: async () => ({
        error: {
          code: "40001",
          message: "could not serialize access due to concurrent update",
        },
      }),
    },
    powersyncUrl: "https://sync.example.test",
  });
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [
        {
          table: "card_reviews",
          id: "review-1",
          op: "PATCH",
          opData: {
            due: "2026-08-25T00:00:00.000Z",
            stability: 1,
            difficulty: 5,
            elapsed_days: 0,
            scheduled_days: 1,
            learning_steps: 0,
            reps: 2,
            lapses: 0,
            state: 2,
            last_review: "2026-08-24T23:00:00.000Z",
            version: 8,
          },
        },
        {
          table: "review_logs",
          id: "11111111-1111-4111-8111-111111111111",
          op: "PUT",
          opData: {
            card_id: "card-1",
            user_id: "user-1",
            cloze_ord: 0,
            rating: 3,
            state: 1,
            due: "2026-08-24T23:00:00.000Z",
            stability: 1,
            difficulty: 5,
            elapsed_days: 0,
            last_elapsed_days: 0,
            scheduled_days: 1,
            review: "2026-08-24T23:00:00.000Z",
            base_version: 7,
          },
        },
      ],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await assert.rejects(() => connector.uploadData(database));
  assert.equal(completed, false);
});

test("Non-conflict RPC failures keep the transaction queued", async () => {
  let completed = false;
  const connector = new SupabaseConnector({
    client: {
      rpc: async () => ({
        error: { code: "42501", message: "Authentication required" },
      }),
    },
    powersyncUrl: "https://sync.example.test",
  });
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [
        {
          table: "card_reviews",
          id: "review-1",
          op: "PATCH",
          opData: {
            due: "2026-08-25T00:00:00.000Z",
            stability: 1,
            difficulty: 5,
            elapsed_days: 0,
            scheduled_days: 1,
            learning_steps: 0,
            reps: 2,
            lapses: 0,
            state: 2,
            last_review: "2026-08-24T23:00:00.000Z",
            version: 8,
          },
        },
        {
          table: "review_logs",
          id: "11111111-1111-4111-8111-111111111111",
          op: "PUT",
          opData: {
            card_id: "card-1",
            user_id: "user-1",
            cloze_ord: 0,
            rating: 3,
            state: 1,
            due: "2026-08-24T23:00:00.000Z",
            stability: 1,
            difficulty: 5,
            elapsed_days: 0,
            last_elapsed_days: 0,
            scheduled_days: 1,
            review: "2026-08-24T23:00:00.000Z",
            base_version: 7,
          },
        },
      ],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await assert.rejects(
    connector.uploadData(database),
    (error) => error?.code === "42501",
  );
  assert.equal(completed, false);
});

test("Review fast path is skipped when the transaction has sibling entries", async () => {
  // A transaction that is more than the exact review pair must go through the
  // generic per-entry path; the RPC fast path would silently drop siblings.
  const rpcCalls = [];
  const tableWrites = [];
  const connector = new SupabaseConnector({
    client: {
      rpc: async (name, args) => {
        rpcCalls.push({ name, args });
        return { error: null };
      },
      from: (table) => ({
        upsert: async (payload) => {
          tableWrites.push({ table, op: "upsert", payload });
          return { error: null };
        },
        update: (payload) => ({
          eq: async () => {
            tableWrites.push({ table, op: "update", payload });
            return { error: null };
          },
        }),
        delete: () => ({
          eq: async () => {
            tableWrites.push({ table, op: "delete" });
            return { error: null };
          },
        }),
      }),
    },
    powersyncUrl: "https://sync.example.test",
  });
  let completed = false;
  const database = {
    getNextCrudTransaction: async () => ({
      crud: [
        {
          table: "card_reviews",
          id: "review-1",
          op: "PATCH",
          opData: { state: 2, version: 8 },
        },
        {
          table: "review_logs",
          id: "22222222-2222-4222-8222-222222222222",
          op: "PUT",
          opData: {
            card_id: "card-1",
            user_id: "user-1",
            cloze_ord: 0,
            base_version: 7,
          },
        },
        {
          table: "cards",
          id: "card-1",
          op: "PATCH",
          opData: { front: "edited" },
        },
      ],
      complete: async () => {
        completed = true;
      },
    }),
  };

  await connector.uploadData(database);

  assert.equal(completed, true);
  assert.equal(rpcCalls.length, 0);
  assert.equal(tableWrites.length, 3);
  assert.deepEqual(
    tableWrites.map((write) => write.table),
    ["card_reviews", "review_logs", "cards"],
  );
});
