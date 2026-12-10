import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { requireUser, requireAdmin, recordAdminAction, createServiceClient, after, notify, alertSlack } = vi.hoisted(
  () => ({
    requireUser: vi.fn(),
    requireAdmin: vi.fn(),
    recordAdminAction: vi.fn(),
    createServiceClient: vi.fn(),
    after: vi.fn(),
    notify: vi.fn(),
    alertSlack: vi.fn(),
  }),
);

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after }));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/admin/access", async (original) => ({
  ...(await original<typeof import("@/lib/admin/access")>()),
  requireAdmin,
  recordAdminAction,
}));
vi.mock("@/lib/community/authors", () => ({ loadPublisherNames: vi.fn(async () => new Map()) }));
vi.mock("@/lib/community/inbox-push", () => ({ pushInboxItems: vi.fn() }));
vi.mock("@/lib/community/notifications", () => ({ notify, setInboxPusher: vi.fn() }));
vi.mock("@/lib/feedback/slack", () => ({ alertSlack }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient,
  createClient: vi.fn(),
  getRequestBearerToken: vi.fn(async () => null),
}));

import { POST as send } from "@/app/api/feedback/route";
import { PUT as vote } from "@/app/api/feedback/ideas/[id]/vote/route";
import { PATCH as updateFeedback } from "@/app/api/admin/feedback/[id]/route";
import { POST as publishIdea } from "@/app/api/admin/ideas/route";
import { PATCH as updateIdea } from "@/app/api/admin/ideas/[id]/route";

const USER = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const VOTER = "00000000-0000-4000-8000-000000000003";
const REPORT = "00000000-0000-4000-8000-0000000000c1";
const IDEA = "00000000-0000-4000-8000-0000000000b1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);

type Row = Record<string, unknown>;
type Write = { table: string; op: "insert" | "update" | "upsert" | "delete"; row?: Row };

let rows: Record<string, Row[]>;
let writes: Write[];
let insertError: { code?: string } | null;
let uploads: string[];
let removed: string[][];
let allowed: boolean;

function service() {
  return {
    rpc: vi.fn(async () => ({ data: allowed, error: null })),
    storage: {
      from: () => ({
        upload: async (path: string) => (uploads.push(path), { error: null }),
        remove: async (paths: string[]) => (removed.push(paths), { error: null }),
      }),
    },
    from: (table: string) => {
      const result = () => ({ data: rows[table] ?? [], error: null });
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "eq", "not", "in", "order", "range", "limit", "ilike"]) builder[name] = () => builder;
      builder.maybeSingle = async () => ({ data: rows[table]?.[0] ?? null, error: null });
      builder.insert = async (row: Row) => (writes.push({ table, op: "insert", row }), { error: insertError });
      builder.upsert = async (row: Row) => (writes.push({ table, op: "upsert", row }), { error: null });
      builder.update = (row: Row) => (writes.push({ table, op: "update", row }), builder);
      builder.delete = () => (writes.push({ table, op: "delete" }), builder);
      builder.then = (resolve: (value: unknown) => unknown) => resolve(result());
      return builder;
    },
  };
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (method: string, body: unknown) =>
  new Request("https://app.example/api", { method, body: JSON.stringify(body) });

function report(fields: Record<string, string> = {}, files: Uint8Array[] = []) {
  const form = new FormData();
  const all = { id: REPORT, kind: "bug", message: "It broke", surface: "web", context: "{}", ...fields };
  for (const [key, value] of Object.entries(all)) form.set(key, value);
  files.forEach((bytes, i) => form.append("screenshots", new File([bytes as BlobPart], `${i}.png`, { type: "image/png" })));
  return new Request("https://app.example/api/feedback", { method: "POST", body: form });
}

/** Runs what the route left for after the answer. */
async function settle() {
  for (const [task] of after.mock.calls) await task();
}

beforeEach(() => {
  vi.clearAllMocks();
  rows = {};
  writes = [];
  insertError = null;
  uploads = [];
  removed = [];
  allowed = true;
  const client = service();
  createServiceClient.mockReturnValue(client);
  requireUser.mockResolvedValue({ user: { id: USER, email: "sender@example.test" }, response: null });
  requireAdmin.mockResolvedValue({ user: { id: ADMIN }, service: client, response: null });
  recordAdminAction.mockResolvedValue(true);
});

describe("sending feedback", () => {
  it("saves a report under the sender and alerts the team", async () => {
    const context = JSON.stringify({ page: "/decks?q=private", version: "1", secret: "no" });
    const response = await send(report({ context }, [PNG]));
    expect(response.status).toBe(201);
    expect(uploads).toEqual([`${USER}/${REPORT}/1.png`]);
    expect(writes).toEqual([
      {
        table: "feedback_items",
        op: "insert",
        row: {
          id: REPORT,
          user_id: USER,
          kind: "bug",
          message: "It broke",
          surface: "web",
          context: { page: "/decks", version: "1" },
          screenshots: [`${USER}/${REPORT}/1.png`],
        },
      },
    ]);
    await settle();
    expect(alertSlack).toHaveBeenCalledWith(
      expect.objectContaining({ id: REPORT, screenshots: 1, email: "sender@example.test" }),
      "https://app.example",
    );
  });

  it("files a retried report once", async () => {
    rows.feedback_items = [{ user_id: USER }];
    expect((await send(report())).status).toBe(200);
    expect(writes).toEqual([]);
    expect(after).not.toHaveBeenCalled();

    rows = {};
    insertError = { code: "23505" };
    expect((await send(report())).status).toBe(200);
    expect(after).not.toHaveBeenCalled();
  });

  it("won't touch a report with the same id from someone else", async () => {
    rows.feedback_items = [{ user_id: VOTER }];
    expect((await send(report({}, [PNG]))).status).toBe(409);
    expect(uploads).toEqual([]);
  });

  it("refuses an empty message, a file that isn't a picture, and too many reports", async () => {
    expect((await send(report({ message: "  " }))).status).toBe(400);
    expect((await send(report({}, [new TextEncoder().encode("<svg onload=alert(1)>")]))).status).toBe(400);
    expect((await send(report({}, [PNG, PNG, PNG, PNG]))).status).toBe(400);
    allowed = false;
    expect((await send(report())).status).toBe(429);
    expect(writes).toEqual([]);
  });

  it("removes the pictures when the report can't be saved", async () => {
    insertError = { code: "XX000" };
    expect((await send(report({}, [PNG]))).status).toBe(503);
    expect(removed).toEqual([[`${USER}/${REPORT}/1.png`]]);
  });
});

describe("voting", () => {
  it("adds a vote while the idea is open, and not after", async () => {
    rows.feature_ideas = [{ status: "planned" }];
    expect((await vote(new Request("https://app.example"), params(IDEA))).status).toBe(200);
    expect(writes).toEqual([{ table: "feature_votes", op: "upsert", row: { idea_id: IDEA, user_id: USER } }]);
    rows.feature_ideas = [{ status: "done" }];
    expect((await vote(new Request("https://app.example"), params(IDEA))).status).toBe(409);
    expect(writes).toHaveLength(1);
  });
});

describe("answering feedback", () => {
  const item = { id: REPORT, user_id: USER, kind: "bug", message: "It broke", status: "open", reply: null, idea_id: null };

  it("saves a reply and tells the sender", async () => {
    rows.feedback_items = [item];
    expect((await updateFeedback(json("PATCH", { reply: "Fixed, thanks" }), params(REPORT))).status).toBe(200);
    expect(writes[0].row).toMatchObject({ reply: "Fixed, thanks", status: "open" });
    await settle();
    expect(notify.mock.calls[0][1]).toEqual([
      {
        user_id: USER,
        kind: "feedback_update",
        data: { feedback_id: REPORT, feedback_kind: "bug", status: "open", excerpt: "It broke", note: "Fixed, thanks" },
      },
    ]);
  });

  it("stays quiet when a reply is removed", async () => {
    rows.feedback_items = [{ ...item, reply: "Old" }];
    await updateFeedback(json("PATCH", { reply: "" }), params(REPORT));
    expect(writes[0].row).toMatchObject({ reply: null, replied_at: null });
    expect(after).not.toHaveBeenCalled();
  });

  it("leaves the status to the idea a request is part of", async () => {
    rows.feedback_items = [{ ...item, idea_id: IDEA }];
    expect((await updateFeedback(json("PATCH", { status: "done" }), params(REPORT))).status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("adding a request to an idea takes its status and counts as a vote", async () => {
    rows.feedback_items = [item];
    rows.feature_ideas = [{ status: "planned" }];
    expect((await updateFeedback(json("PATCH", { idea_id: IDEA }), params(REPORT))).status).toBe(200);
    expect(writes).toEqual([
      { table: "feedback_items", op: "update", row: expect.objectContaining({ idea_id: IDEA, status: "planned" }) },
      { table: "feature_votes", op: "upsert", row: { idea_id: IDEA, user_id: USER } },
    ]);
  });

  it("changes nothing when the admin log can't be written", async () => {
    rows.feedback_items = [item];
    recordAdminAction.mockResolvedValue(false);
    expect((await updateFeedback(json("PATCH", { status: "done" }), params(REPORT))).status).toBe(503);
    expect(writes).toEqual([]);
  });
});

describe("ideas", () => {
  it("publishes the team's words, not the request's", async () => {
    rows.feedback_items = [{ user_id: USER, idea_id: null, message: "my private words" }];
    expect((await publishIdea(json("POST", { title: "Dark icons", feedback_id: REPORT }))).status).toBe(201);
    expect(writes[0]).toEqual({
      table: "feature_ideas",
      op: "insert",
      row: { id: expect.any(String), title: "Dark icons", description: null, created_by: ADMIN },
    });
    expect(writes.map((write) => write.table)).toEqual(["feature_ideas", "feedback_items", "feature_votes"]);
  });

  it("tells people who asked, and voters once it's done, one message each", async () => {
    rows.feature_ideas = [{ id: IDEA, title: "Dark icons", status: "planned" }];
    rows.feedback_items = [{ id: REPORT, user_id: USER, kind: "feature", message: "Dark icons please" }];
    rows.feature_votes = [{ user_id: USER }, { user_id: VOTER }];
    expect((await updateIdea(json("PATCH", { status: "done" }), params(IDEA))).status).toBe(200);
    await settle();
    const told = notify.mock.calls.flatMap((call) => call[1] as Array<{ user_id: string; data: Row }>);
    expect(told.map((row) => row.user_id)).toEqual([USER, VOTER]);
    expect(told[0].data).toMatchObject({ feedback_id: REPORT, status: "done" });
    expect(told[1].data).toEqual({ idea_id: IDEA, status: "done", excerpt: "Dark icons" });
  });

  it("says nothing when only the wording changes", async () => {
    rows.feature_ideas = [{ id: IDEA, title: "Dark icons", status: "planned" }];
    await updateIdea(json("PATCH", { title: "Darker icons" }), params(IDEA));
    expect(after).not.toHaveBeenCalled();
  });
});
