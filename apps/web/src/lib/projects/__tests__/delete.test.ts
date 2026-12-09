import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { releaseAiCredits, createServiceClient } = vi.hoisted(() => ({
  releaseAiCredits: vi.fn(),
  createServiceClient: vi.fn(),
}));

vi.mock("@/lib/credits/service", () => ({ releaseAiCredits }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));

import { DeleteProjectError, deleteProject } from "@/lib/projects/delete";

type QueryResult = { data: unknown; error: { message: string } | null };

function makeChain(result: QueryResult) {
  const chain: Record<string, unknown> = {};
  for (const method of [
    "select",
    "eq",
    "in",
    "order",
    "range",
    "delete",
    "maybeSingle",
    "single",
  ]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(async () => result);
  chain.single = vi.fn(async () => result);
  chain.then = (resolve: (value: QueryResult) => void) => resolve(result);
  return chain;
}

describe("deleteProject", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releaseAiCredits.mockResolvedValue({ id: "tx-1", status: "released" });
    createServiceClient.mockReturnValue({
      from: vi.fn(() =>
        makeChain({
          data: [{ idempotency_key: "generation:job-1", status: "reserved" }],
          error: null,
        }),
      ),
      storage: {
        from: vi.fn(() => ({
          list: vi.fn(async () => ({ data: [], error: null })),
          remove: vi.fn(async () => ({ data: null, error: null })),
        })),
      },
    });
  });

  it("returns 404 when the deck is missing", async () => {
    const supabase = {
      from: vi.fn(() => makeChain({ data: null, error: null })),
    };

    await expect(
      deleteProject(supabase as never, "missing", "user-1"),
    ).rejects.toMatchObject({
      name: "DeleteProjectError",
      status: 404,
    });
  });

  it("releases reserved credits and deletes the project", async () => {
    let deleted = false;
    const tables: Record<string, ReturnType<typeof makeChain>> = {
      projects: makeChain({
        data: { id: "proj-1", user_id: "user-1" },
        error: null,
      }),
      sources: makeChain({
        data: [
          {
            id: "src-1",
            storage_path: "user-1/proj-1/a.pdf",
            preview_storage_path: null,
          },
        ],
        error: null,
      }),
      generation_jobs: makeChain({
        data: [
          {
            id: "job-1",
            status: "generating",
            credit_transaction_id: "tx-1",
          },
        ],
        error: null,
      }),
      source_extraction_jobs: makeChain({ data: [], error: null }),
      cards: makeChain({ data: [{ id: "card-1" }], error: null }),
    };

    const projectsDelete = makeChain({ data: null, error: null });
    projectsDelete.delete = vi.fn(() => {
      deleted = true;
      return projectsDelete;
    });
    projectsDelete.eq = vi.fn(() => projectsDelete);
    projectsDelete.then = (resolve: (value: QueryResult) => void) =>
      resolve({ data: null, error: null });

    let projectCalls = 0;
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "projects") {
          projectCalls += 1;
          if (projectCalls === 1) return tables.projects;
          return projectsDelete;
        }
        return tables[table] ?? makeChain({ data: [], error: null });
      }),
    };

    await expect(
      deleteProject(supabase as never, "proj-1", "user-1"),
    ).resolves.toEqual({ projectId: "proj-1" });

    expect(releaseAiCredits).toHaveBeenCalledWith({
      userId: "user-1",
      idempotencyKey: "generation:job-1",
    });
    expect(deleted).toBe(true);
  });

  it("surfaces database delete failures", async () => {
    const tables: Record<string, ReturnType<typeof makeChain>> = {
      projects: makeChain({
        data: { id: "proj-1", user_id: "user-1" },
        error: null,
      }),
      sources: makeChain({ data: [], error: null }),
      generation_jobs: makeChain({ data: [], error: null }),
      source_extraction_jobs: makeChain({ data: [], error: null }),
      cards: makeChain({ data: [], error: null }),
    };

    const failingDelete = makeChain({
      data: null,
      error: { message: "boom" },
    });
    failingDelete.delete = vi.fn(() => failingDelete);
    failingDelete.eq = vi.fn(() => failingDelete);

    let projectCalls = 0;
    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "projects") {
          projectCalls += 1;
          if (projectCalls === 1) return tables.projects;
          return failingDelete;
        }
        return tables[table] ?? makeChain({ data: [], error: null });
      }),
    };

    await expect(
      deleteProject(supabase as never, "proj-1", "user-1"),
    ).rejects.toBeInstanceOf(DeleteProjectError);
  });
});

describe("deleteProject and media another deck still shows", () => {
  const CDN = "https://x.supabase.co/storage/v1/object/public/card-media";
  // What is in storage under the deleted deck's card and source folders.
  const stored: Record<string, string[]> = {
    "user-1/card-1": ["own.png", "copied.png", "sp ace.png"],
    "user-1/source-media/src-1": ["fig.png", "masked.png"],
  };

  /** The service client: storage listings, and the cards the other-decks query returns. */
  function service(otherDeckCards: { data: unknown; error: { message: string } | null }) {
    const removed: string[] = [];
    const scan: Record<string, unknown[]> = {};
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "neq", "or", "order", "range"]) {
      chain[method] = vi.fn((...args: unknown[]) => {
        (scan[method] ??= []).push(args);
        return chain;
      });
    }
    chain.then = (resolve: (value: unknown) => void) => resolve(otherDeckCards);
    createServiceClient.mockReturnValue({
      from: vi.fn(() => chain),
      storage: {
        from: vi.fn((bucket: string) => ({
          list: vi.fn(async (prefix: string, options?: { limit?: number; offset?: number }) => {
            const offset = options?.offset ?? 0;
            const names = (stored[prefix] ?? []).slice(offset, offset + (options?.limit ?? 100));
            return {
              data: bucket === "card-media" ? names.map((name) => ({ id: name, name })) : [],
              error: null,
            };
          }),
          remove: vi.fn(async (paths: string[]) => {
            if (bucket === "card-media") removed.push(...paths);
            return { data: null, error: null };
          }),
        })),
      },
    });
    return { removed, scan };
  }

  /** The user's client: one deck with one source, one job and one card. */
  function deck() {
    const tables: Record<string, ReturnType<typeof makeChain>> = {
      projects: makeChain({ data: { id: "proj-1", user_id: "user-1" }, error: null }),
      sources: makeChain({ data: [{ id: "src-1", storage_path: null, preview_storage_path: null }], error: null }),
      generation_jobs: makeChain({ data: [{ id: "job-1", status: "ready", credit_transaction_id: null }], error: null }),
      source_extraction_jobs: makeChain({ data: [], error: null }),
      cards: makeChain({ data: [{ id: "card-1" }], error: null }),
    };
    return { from: vi.fn((table: string) => tables[table] ?? makeChain({ data: [], error: null })) };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the files a duplicate's cards use and removes the rest", async () => {
    const { removed, scan } = service({
      data: [
        { id: "copy-1", front: `Q ![image](${CDN}/user-1/card-1/copied.png)`, back: null, cloze_text: null, extra: null, occlusion_data: null },
        { id: "copy-2", front: null, back: `<img src="${CDN}/user-1/source-media/src-1/fig.png?width=400">`, cloze_text: null, extra: null, occlusion_data: null },
        { id: "copy-3", front: "Heart", back: null, cloze_text: `{{c1::x}} ![image](${CDN}/user-1/card-1/sp%20ace.png)`, extra: null, occlusion_data: { imageUrl: `${CDN}/user-1/source-media/src-1/masked.png`, rects: [] } },
        // Another deck's own image: not one of this deck's files.
        { id: "other", front: `![image](${CDN}/user-1/card-9/own.png)`, back: null, cloze_text: null, extra: null, occlusion_data: null },
      ],
      error: null,
    });

    await deleteProject(deck() as never, "proj-1", "user-1");

    expect(removed).toEqual(["user-1/card-1/own.png"]);
    // The check reads this user's cards in every deck but the one being deleted.
    expect(scan.eq).toEqual([["generation_jobs.sources.projects.user_id", "user-1"]]);
    expect(scan.neq).toEqual([["generation_jobs.sources.project_id", "proj-1"]]);
    expect(String((scan.or as unknown[][])[0]![0])).toContain("front.ilike.%/card-media/user-1/%");
  });

  it("removes every file when no other deck uses them", async () => {
    const { removed } = service({ data: [], error: null });
    await deleteProject(deck() as never, "proj-1", "user-1");
    expect(removed.sort()).toEqual([
      "user-1/card-1/copied.png",
      "user-1/card-1/own.png",
      "user-1/card-1/sp ace.png",
      "user-1/source-media/src-1/fig.png",
      "user-1/source-media/src-1/masked.png",
    ]);
  });

  it("removes every picture of a textbook source, past the first page of the listing", async () => {
    const pictures = Array.from({ length: 1329 }, (_, index) => `pdf-v2-${index}.png`);
    const before = stored["user-1/source-media/src-1"];
    stored["user-1/source-media/src-1"] = pictures;
    try {
      const { removed } = service({ data: [], error: null });
      await deleteProject(deck() as never, "proj-1", "user-1");
      expect(removed.filter((path) => path.startsWith("user-1/source-media/src-1/"))).toHaveLength(1329);
    } finally {
      stored["user-1/source-media/src-1"] = before!;
    }
  });

  it("keeps every file when the other decks can't be read", async () => {
    const { removed } = service({ data: null, error: { message: "timeout" } });
    await expect(deleteProject(deck() as never, "proj-1", "user-1")).resolves.toEqual({ projectId: "proj-1" });
    expect(removed).toEqual([]);
  });
});
