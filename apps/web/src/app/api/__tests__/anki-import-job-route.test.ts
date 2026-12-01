import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  job: {} as Record<string, unknown>,
  heartbeats: [] as Array<{ worker: string; seen_at: string }> | null,
  updates: [] as Array<Record<string, unknown>>,
  updateWins: true,
  removed: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ user: { id: "user-1" }, response: null }),
}));
vi.mock("@/lib/perf/with-api-timing", () => ({ withApiTiming: (handler: unknown) => handler }));
vi.mock("@/lib/import/apkg-storage-server", () => ({
  removeApkgImportObject: async (_client: unknown, path: string) => {
    state.removed.push(path);
  },
}));
vi.mock("@/lib/supabase/server", () => {
  /** A query builder whose every filter returns itself. */
  const query = (result: () => unknown) => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq"]) builder[method] = () => builder;
    builder.single = async () => result();
    builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve);
    return builder;
  };
  return {
    createClient: async () => ({
      from: () => ({
        select: () => query(() => ({ data: state.job, error: null })),
        update: (patch: Record<string, unknown>) => {
          state.updates.push(patch);
          return query(() => ({ data: state.updateWins ? [{ id: state.job.id }] : [], error: null }));
        },
      }),
    }),
    createServiceClient: () => ({
      rpc: async () =>
        state.heartbeats ? { data: state.heartbeats, error: null } : { data: null, error: { message: "down" } },
    }),
  };
});

import { GET } from "@/app/api/import/anki/jobs/[id]/route";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

async function poll() {
  const response = await GET(new Request("https://app.test"), { params: Promise.resolve({ id: "job-1" }) });
  return (await response.json()) as Record<string, unknown>;
}

describe("GET /api/import/anki/jobs/[id] for a queued job", () => {
  beforeEach(() => {
    state.job = {
      id: "job-1",
      status: "pending",
      phase: null,
      progress: 0,
      storage_path: "user-1/import-1/AnKing.apkg",
      created_at: minutesAgo(10),
      updated_at: minutesAgo(10),
    };
    state.heartbeats = [];
    state.updates = [];
    state.updateWins = true;
    state.removed = [];
  });

  it("fails the job and frees its package when no worker is running", async () => {
    const job = await poll();
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/importer isn't running/);
    expect(job).not.toHaveProperty("storage_path");
    expect(state.removed).toEqual(["user-1/import-1/AnKing.apkg"]);
  });

  it("keeps waiting while the worker is busy with another import", async () => {
    state.heartbeats = [{ worker: "anki-worker", seen_at: minutesAgo(1) }];
    const job = await poll();
    expect(job.status).toBe("pending");
    expect(state.updates).toHaveLength(0);
  });

  it("treats a stale heartbeat as a stopped worker", async () => {
    state.heartbeats = [{ worker: "anki-worker", seen_at: minutesAgo(20) }];
    expect((await poll()).status).toBe("failed");
  });

  it("doesn't fail a job on a heartbeat it can't read", async () => {
    state.heartbeats = null;
    expect((await poll()).status).toBe("pending");
  });

  it("gives a just-queued job time for the worker to claim it", async () => {
    state.job.updated_at = minutesAgo(1);
    expect((await poll()).status).toBe("pending");
    expect(state.updates).toHaveLength(0);
  });

  it("leaves the job alone when a worker claimed it in the meantime", async () => {
    state.updateWins = false;
    const job = await poll();
    expect(job.status).toBe("pending");
    expect(state.removed).toHaveLength(0);
  });
});
