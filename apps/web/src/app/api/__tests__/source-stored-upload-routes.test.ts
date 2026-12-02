import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const { requireUser, createClient, getEffectivePlan, persistStoredFileSource } = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createClient: vi.fn(),
  getEffectivePlan: vi.fn(),
  persistStoredFileSource: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/billing/access", () => ({
  getEffectivePlan,
  getPlanUploadLimit: (plan: string) =>
    (plan === "basic" ? 25 : plan === "plus" ? 50 : 100) * 1024 * 1024,
}));
vi.mock("@/lib/jobs/source-with-generation", async () => {
  const { z } = await import("zod");
  return {
    GenerationCapacityError: class GenerationCapacityError extends Error {},
    localEngineField: z.string().optional(),
    parseGenerationOptionsFromJson: () => ({ generate: false, options: {} }),
    runSourceGeneration: vi.fn(),
  };
});
vi.mock("@/lib/credits/service", () => ({
  aiCreditsExhaustedResponse: vi.fn(),
  creditIdempotencyKey: () => "key",
  isAiCreditsExhaustedError: () => false,
}));
vi.mock("@/lib/sources/persist-file-source", () => ({ persistStoredFileSource }));
vi.mock("@/lib/sources/preview", () => ({ enqueueSourcePreviewJob: vi.fn() }));

import { POST as enqueue } from "@/app/api/sources/file/enqueue/route";
import { POST as fromStorage } from "@/app/api/sources/file/from-storage/route";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const MB = 1024 * 1024;

/** A client whose storage holds one object of `storedBytes` at the requested path. */
function client(
  objectName: string,
  storedBytes: number | null,
  options: { earlierJobs?: Array<{ storage_path: string }>; copyFails?: string[] } = {},
) {
  const inserts: Record<string, Record<string, unknown>> = {};
  const copies: Array<[string, string]> = [];
  const jobFilters: Array<[string, unknown]> = [];
  const download = vi.fn(async () => ({ data: new Blob([new Uint8Array(8)]), error: null }));
  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "projects") {
        const chain = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          single: vi.fn(async () => ({ data: { id: PROJECT }, error: null })),
        };
        return chain;
      }
      const lookup = {
        eq: vi.fn((column: string, value: unknown) => {
          jobFilters.push([column, value]);
          return lookup;
        }),
        order: vi.fn(() => lookup),
        limit: vi.fn(async () => ({ data: options.earlierJobs ?? [], error: null })),
      };
      return {
        select: vi.fn(() => lookup),
        insert: vi.fn((row: Record<string, unknown>) => {
          inserts[table] = row;
          return { select: () => ({ single: async () => ({ data: { id: `${table}-1`, ...row }, error: null }) }) };
        }),
      };
    }),
    storage: {
      from: vi.fn(() => ({
        list: vi.fn(async () => ({
          data: storedBytes == null ? [] : [{ name: objectName, metadata: { size: storedBytes } }],
          error: null,
        })),
        download,
        copy: vi.fn(async (from: string, to: string) => {
          if (options.copyFails?.includes(from)) return { error: { message: "Object not found" } };
          copies.push([from, to]);
          return { error: null };
        }),
      })),
    },
  };
  return { supabase, inserts, download, copies, jobFilters };
}

function post(path: string, body: Record<string, unknown>) {
  return new Request(`https://app.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: PROJECT, ...body }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });
  getEffectivePlan.mockResolvedValue("basic");
  persistStoredFileSource.mockResolvedValue({ source: { id: "source-1", type: "video" }, storageWarning: null });
});

describe("POST /api/sources/file/enqueue", () => {
  const body = { storage_path: `user-1/${PROJECT}/1-book.pdf`, filename: "book.pdf", mime_type: "application/pdf" };

  it("checks the plan limit against the stored object, not the size the client reports", async () => {
    const { supabase, inserts } = client("1-book.pdf", 900 * MB);
    createClient.mockResolvedValue(supabase);

    const response = await enqueue(post("/api/sources/file/enqueue", { ...body, file_size: 1 }));
    expect(response.status).toBe(402);
    expect(((await response.json()) as { code: string }).code).toBe("PLAN_UPLOAD_LIMIT");
    expect(inserts.sources).toBeUndefined();
    expect(inserts.source_extraction_jobs).toBeUndefined();
  });

  it("records the stored size on the job", async () => {
    const { supabase, inserts } = client("1-book.pdf", 3 * MB);
    createClient.mockResolvedValue(supabase);

    const response = await enqueue(post("/api/sources/file/enqueue", { ...body, file_size: 1 }));
    expect(response.status).toBe(202);
    expect(inserts.source_extraction_jobs).toMatchObject({ file_size: 3 * MB, storage_path: body.storage_path });
  });

  it("answers 409 when the object is not in storage", async () => {
    const { supabase } = client("1-book.pdf", null);
    createClient.mockResolvedValue(supabase);
    const response = await enqueue(post("/api/sources/file/enqueue", { ...body, file_size: 3 * MB }));
    expect(response.status).toBe(409);
  });
});

describe("POST /api/sources/file/enqueue with a stored copy", () => {
  const SHA = "a".repeat(64);
  const body = { copy_from_sha256: SHA, filename: "book.pdf", mime_type: "application/pdf", file_size: 3 * MB };

  it("copies the person's earlier upload of the same file instead of taking an upload", async () => {
    const { supabase, inserts, copies, jobFilters } = client("", 3 * MB, {
      earlierJobs: [{ storage_path: "user-1/other-deck/9-book.pdf" }],
    });
    // The listing answers for whatever name the copy got.
    supabase.storage.from = vi.fn(() => ({
      list: vi.fn(async (_folder: string, { search }: { search: string }) => ({
        data: [{ name: search, metadata: { size: 3 * MB } }],
        error: null,
      })),
      download: vi.fn(),
      copy: vi.fn(async (from: string, to: string) => {
        copies.push([from, to]);
        return { error: null };
      }),
    })) as never;
    createClient.mockResolvedValue(supabase);

    const response = await enqueue(post("/api/sources/file/enqueue", body));
    expect(response.status).toBe(202);
    expect(jobFilters).toEqual(expect.arrayContaining([["file_sha256", SHA], ["status", "ready"]]));
    expect(copies).toHaveLength(1);
    expect(copies[0]![0]).toBe("user-1/other-deck/9-book.pdf");
    expect(copies[0]![1]).toMatch(new RegExp(`^user-1/${PROJECT}/\\d+-book\\.pdf$`));
    expect(inserts.source_extraction_jobs).toMatchObject({ storage_path: copies[0]![1], file_size: 3 * MB });
    expect(inserts.sources).toMatchObject({ storage_path: copies[0]![1] });
  });

  it("answers PDF_NOT_STORED when no earlier file can be copied, so the browser uploads", async () => {
    const { supabase, inserts, copies } = client("", 3 * MB, {
      earlierJobs: [
        { storage_path: "someone-else/deck/1-book.pdf" },
        { storage_path: "user-1/../someone-else/1-book.pdf" },
        { storage_path: "user-1/deck/gone.pdf" },
      ],
      copyFails: ["user-1/deck/gone.pdf"],
    });
    createClient.mockResolvedValue(supabase);

    const response = await enqueue(post("/api/sources/file/enqueue", body));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("PDF_NOT_STORED");
    expect(copies).toEqual([]);
    expect(inserts.sources).toBeUndefined();
  });

  it("refuses a request with both an upload path and a hash", async () => {
    const { supabase } = client("1-book.pdf", 3 * MB);
    createClient.mockResolvedValue(supabase);
    const response = await enqueue(
      post("/api/sources/file/enqueue", { ...body, storage_path: `user-1/${PROJECT}/1-book.pdf` }),
    );
    expect(response.status).toBe(400);
  });
});

describe("POST /api/sources/file/from-storage", () => {
  const video = { storage_path: `user-1/${PROJECT}/1-lecture.mp4`, filename: "lecture.mp4", mime_type: "video/mp4" };

  it("accepts a video uploaded through the resumable path", async () => {
    const { supabase, download } = client("1-lecture.mp4", 20 * MB);
    createClient.mockResolvedValue(supabase);

    const response = await fromStorage(post("/api/sources/file/from-storage", video));
    expect(response.status).toBe(201);
    expect(download).toHaveBeenCalledWith(video.storage_path);
    expect(persistStoredFileSource).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "lecture.mp4", mimeType: "video/mp4", storagePath: video.storage_path }),
    );
  });

  it("refuses a video larger than one transcription request, without downloading it", async () => {
    getEffectivePlan.mockResolvedValue("pro");
    const { supabase, download } = client("1-lecture.mp4", 26 * MB);
    createClient.mockResolvedValue(supabase);

    const response = await fromStorage(post("/api/sources/file/from-storage", video));
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: string }).error).toMatch(/Videos must be under 25 MB/);
    expect(download).not.toHaveBeenCalled();
    expect(persistStoredFileSource).not.toHaveBeenCalled();
  });

  it("refuses a document over the plan limit before reading it into memory", async () => {
    const { supabase, download } = client("1-notes.docx", 40 * MB);
    createClient.mockResolvedValue(supabase);

    const response = await fromStorage(
      post("/api/sources/file/from-storage", { storage_path: `user-1/${PROJECT}/1-notes.docx`, filename: "notes.docx" }),
    );
    expect(response.status).toBe(402);
    expect(download).not.toHaveBeenCalled();
  });

  it("answers 409 when the object is not in storage", async () => {
    const { supabase, download } = client("1-notes.docx", null);
    createClient.mockResolvedValue(supabase);
    const response = await fromStorage(
      post("/api/sources/file/from-storage", { storage_path: `user-1/${PROJECT}/1-notes.docx`, filename: "notes.docx" }),
    );
    expect(response.status).toBe(409);
    expect(download).not.toHaveBeenCalled();
  });
});
