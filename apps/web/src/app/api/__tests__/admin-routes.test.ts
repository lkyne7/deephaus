import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  requireUser,
  createServiceClient,
  createClient,
  after,
  processAccountDeletionFor,
  loadPublisherNames,
  loadBillingStatus,
  getAdvancedStats,
} = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createServiceClient: vi.fn(),
  createClient: vi.fn(),
  after: vi.fn(),
  processAccountDeletionFor: vi.fn(),
  loadPublisherNames: vi.fn(),
  loadBillingStatus: vi.fn(),
  getAdvancedStats: vi.fn(),
}));

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after }));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/account/deletion", () => ({ processAccountDeletionFor }));
vi.mock("@/lib/community/authors", () => ({ loadPublisherNames }));
vi.mock("@/lib/billing/server", () => ({ loadBillingStatus }));
vi.mock("@/lib/fsrs/advanced-stats", () => ({ ADVANCED_STATS_RANGES: [7, 30, 365], getAdvancedStats }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient,
  createClient,
  getRequestBearerToken: vi.fn(async () => null),
}));

import { GET as searchUsers } from "@/app/api/admin/users/route";
import { DELETE as deleteUser, GET as userDetail } from "@/app/api/admin/users/[id]/route";
import { GET as userStats } from "@/app/api/admin/users/[id]/stats/route";
import { DELETE as removeDeck, PATCH as verifyDeck } from "@/app/api/admin/decks/[id]/route";

const ADMIN = "00000000-0000-4000-8000-000000000001";
const TARGET = "00000000-0000-4000-8000-000000000002";
const DECK = "00000000-0000-4000-8000-0000000000d1";

type Table = {
  maybeSingle?: () => Promise<{ data: unknown; error: unknown }>;
  single?: () => Promise<{ data: unknown; error: unknown }>;
  insert?: (row: unknown) => Promise<{ error: unknown }>;
  upsert?: (row: unknown, options: unknown) => Promise<{ error: unknown }>;
  list?: { data: unknown; error: unknown; count?: number };
};

/** A thenable query builder: every filter returns itself. */
function query(table: Table, calls: Record<string, unknown[]>) {
  const builder: Record<string, unknown> = {};
  for (const name of ["select", "eq", "neq", "order", "limit", "in", "is", "not", "or", "ilike", "gte"]) {
    builder[name] = (...args: unknown[]) => {
      (calls[name] ??= []).push(args);
      return builder;
    };
  }
  builder.update = (row: unknown) => {
    (calls.update ??= []).push([row]);
    return builder;
  };
  builder.delete = () => {
    (calls.delete ??= []).push([]);
    return builder;
  };
  builder.maybeSingle = table.maybeSingle ?? (async () => ({ data: null, error: null }));
  builder.single = table.single ?? (async () => ({ data: {}, error: null }));
  builder.insert = table.insert ?? (async () => ({ error: null }));
  builder.upsert = table.upsert ?? (async () => ({ error: null }));
  builder.then = (resolve: (value: unknown) => unknown) => resolve(table.list ?? { data: [], error: null });
  return builder;
}

describe("admin routes", () => {
  let staffRole: string | null;
  let aal: string;
  let rpc: ReturnType<typeof vi.fn>;
  let tables: Record<string, Table>;
  let calls: Record<string, Record<string, unknown[]>>;
  let audit: ReturnType<typeof vi.fn>;
  let getUserById: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    staffRole = "admin";
    aal = "aal2";
    calls = {};
    audit = vi.fn(async () => ({ error: null }));
    getUserById = vi.fn(async () => ({
      data: { user: { app_metadata: { providers: ["google"] }, email_confirmed_at: "2026-12-01T00:00:00Z" } },
      error: null,
    }));
    loadBillingStatus.mockResolvedValue({
      plan: "pro",
      status: "active",
      source: "stripe",
      willRenew: true,
      expiresAt: "2027-01-01T00:00:00Z",
      environment: "production",
      usage: { percentUsed: 12, resetsAt: "2027-01-01T00:00:00Z" },
    });
    getAdvancedStats.mockResolvedValue({ total_reviews: 5 });
    rpc = vi.fn(async () => ({
      data: [{ id: TARGET, email: "learner@example.com", plan: "basic", is_admin: false, total_count: 1 }],
      error: null,
    }));
    tables = {
      staff_roles: { maybeSingle: async () => ({ data: staffRole ? { role: staffRole } : null, error: null }) },
      admin_actions: { insert: audit },
      billing_accounts: { maybeSingle: async () => ({ data: null, error: null }) },
      account_deletion_requests: { upsert: vi.fn(async () => ({ error: null })) },
      deck_publications: {
        maybeSingle: async () => ({ data: { id: DECK, title: "Pharm", version: 3, publisher_id: TARGET }, error: null }),
        single: async () => ({ data: { id: DECK, verified_at: "now", verified_by: ADMIN }, error: null }),
      },
    };
    requireUser.mockResolvedValue({ user: { id: ADMIN }, response: null });
    createClient.mockResolvedValue({ auth: { getClaims: async () => ({ data: { claims: { aal } }, error: null }) } });
    createServiceClient.mockReturnValue({
      rpc,
      auth: { admin: { getUserById } },
      from: (name: string) => query(tables[name] ?? {}, (calls[name] ??= {})),
    });
    loadPublisherNames.mockResolvedValue(new Map());
  });

  const params = (id: string) => ({ params: Promise.resolve({ id }) });

  it("answers 404 to accounts without the admin role", async () => {
    staffRole = null;
    const response = await searchUsers(new Request("http://localhost/api/admin/users?q=a"));
    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks for the authenticator code when the session hasn't entered one", async () => {
    aal = "aal1";
    const response = await searchUsers(new Request("http://localhost/api/admin/users?q=a"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "MFA_REQUIRED" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lists accounts with the filters, sort and page asked for", async () => {
    const response = await searchUsers(
      new Request(
        "http://localhost/api/admin/users?q=learner&plan=pro&subscription=lapsed&joined=30&sort=reviews&offset=50",
      ),
    );
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("admin_list_users", {
      p_query: "learner",
      p_plan: "pro",
      p_subscription: "lapsed",
      p_activity: "all",
      p_joined_days: 30,
      p_account: "all",
      p_sort: "reviews",
      p_limit: 50,
      p_offset: 50,
    });
    expect(await response.json()).toEqual({
      users: [{ id: TARGET, email: "learner@example.com", plan: "basic", is_admin: false }],
      total: 1,
    });
  });

  it("ignores filter values it doesn't know", async () => {
    await searchUsers(new Request("http://localhost/api/admin/users?plan=gold&joined=x&sort=email&offset=-5"));
    expect(rpc).toHaveBeenCalledWith(
      "admin_list_users",
      expect.objectContaining({ p_plan: "all", p_joined_days: null, p_sort: "newest", p_offset: 0 }),
    );
  });

  it("shows one account's sign-in, plan, study settings and published decks", async () => {
    tables.user_study_settings = {
      maybeSingle: async () => ({
        data: { timezone: "America/Toronto", new_cards_per_day: 20, desired_retention: 0.9 },
        error: null,
      }),
    };
    tables.review_logs = { list: { data: [{ surface: "web" }, { surface: "ios" }, { surface: "web" }], error: null } };
    tables.exams = { list: { data: null, error: null, count: 2 } };
    tables.deck_subscriptions = { list: { data: null, error: null, count: 3 } };
    const response = await userDetail(new Request("http://localhost"), params(TARGET));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: { id: TARGET },
      sign_in: { methods: ["google"], email_confirmed: true },
      study: { timezone: "America/Toronto", surfaces: ["web", "ios"], upcoming_exams: 2, community_decks: 3 },
      billing: { plan: "pro", will_renew: true, sandbox: false, ai_percent_used: 12 },
      publications: [],
    });
  });

  it("still shows the account when the sign-in service is down", async () => {
    getUserById.mockResolvedValueOnce({ data: { user: null }, error: { message: "down" } });
    const response = await userDetail(new Request("http://localhost"), params(TARGET));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ sign_in: { methods: null, email_confirmed: null } });
  });

  it("answers 404 for an account that doesn't exist", async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    expect((await userDetail(new Request("http://localhost"), params(TARGET))).status).toBe(404);
    expect((await userDetail(new Request("http://localhost"), params("nope"))).status).toBe(404);
  });

  it("loads one account's statistics for the range asked for", async () => {
    const get = (range: string) => userStats(new Request(`http://localhost/stats?range=${range}`), params(TARGET));
    expect(await (await get("365")).json()).toEqual({ total_reviews: 5 });
    expect(getAdvancedStats).toHaveBeenLastCalledWith(expect.anything(), TARGET, null, 365);
    await get("9999");
    expect(getAdvancedStats).toHaveBeenLastCalledWith(expect.anything(), TARGET, null, 30);
    getAdvancedStats.mockRejectedValueOnce(new Error("down"));
    expect((await get("7")).status).toBe(503);
  });

  it.each([
    ["the admin role", () => { staffRole = null; }, 404],
    ["an authenticator code", () => { aal = "aal1"; }, 403],
  ])("keeps account details and statistics behind %s", async (_name, setUp, status) => {
    setUp();
    expect((await userDetail(new Request("http://localhost"), params(TARGET))).status).toBe(status);
    expect((await userStats(new Request("http://localhost/stats"), params(TARGET))).status).toBe(status);
    expect(rpc).not.toHaveBeenCalled();
    expect(getUserById).not.toHaveBeenCalled();
    expect(getAdvancedStats).not.toHaveBeenCalled();
  });

  it("refuses to delete an account unless its email is typed", async () => {
    const response = await deleteUser(
      new Request("http://localhost", { method: "DELETE", body: JSON.stringify({ confirm_email: "wrong@example.com" }) }),
      params(TARGET),
    );
    expect(response.status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it("won't delete another admin or yourself", async () => {
    rpc.mockResolvedValueOnce({ data: [{ id: TARGET, email: "a@example.com", is_admin: true }], error: null });
    const other = await deleteUser(
      new Request("http://localhost", { method: "DELETE", body: JSON.stringify({ confirm_email: "a@example.com" }) }),
      params(TARGET),
    );
    expect(other.status).toBe(409);
    const self = await deleteUser(new Request("http://localhost", { method: "DELETE", body: "{}" }), params(ADMIN));
    expect(self.status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
  });

  it("records, then queues and starts the deletion", async () => {
    const response = await deleteUser(
      new Request("http://localhost", { method: "DELETE", body: JSON.stringify({ confirm_email: "Learner@Example.com " }) }),
      params(TARGET),
    );
    expect(response.status).toBe(202);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ admin_id: ADMIN, action: "delete_user", target_type: "user", target_id: TARGET }),
    );
    expect(tables.account_deletion_requests.upsert).toHaveBeenCalledWith(
      { user_id: TARGET },
      { onConflict: "user_id", ignoreDuplicates: true },
    );
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("asks for confirmation when the account's subscription renews", async () => {
    tables.billing_accounts.maybeSingle = async () => ({
      data: { status: "active", will_renew: true, expires_at: null, source: "app_store" },
      error: null,
    });
    const body = { confirm_email: "learner@example.com" };
    const first = await deleteUser(new Request("http://localhost", { method: "DELETE", body: JSON.stringify(body) }), params(TARGET));
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ code: "ACTIVE_SUBSCRIPTION_RENEWS" });
    const second = await deleteUser(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({ ...body, acknowledge_subscription_cancellation: true }),
      }),
      params(TARGET),
    );
    expect(second.status).toBe(202);
  });

  it("does nothing when the audit record can't be written", async () => {
    audit.mockResolvedValueOnce({ error: { message: "down" } });
    const response = await verifyDeck(
      new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ verified: true }) }),
      params(DECK),
    );
    expect(response.status).toBe(503);
    expect(calls.deck_publications?.update).toBeUndefined();
  });

  it("verifies a deck and clears verification", async () => {
    const on = await verifyDeck(
      new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ verified: true }) }),
      params(DECK),
    );
    expect(on.status).toBe(200);
    expect(calls.deck_publications.update[0]).toEqual([
      expect.objectContaining({ verified_by: ADMIN, verified_at: expect.any(String) }),
    ]);
    const off = await verifyDeck(
      new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ verified: false }) }),
      params(DECK),
    );
    expect(off.status).toBe(200);
    expect(calls.deck_publications.update[1]).toEqual([{ verified_at: null, verified_by: null }]);
    expect(audit.mock.calls.map(([row]) => (row as { action: string }).action)).toEqual(["verify_deck", "unverify_deck"]);
  });

  it("removes a deck from Community", async () => {
    const response = await removeDeck(new Request("http://localhost", { method: "DELETE" }), params(DECK));
    expect(response.status).toBe(200);
    expect(calls.deck_publications.delete).toHaveLength(1);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "remove_deck", target_id: DECK }));
  });
});
