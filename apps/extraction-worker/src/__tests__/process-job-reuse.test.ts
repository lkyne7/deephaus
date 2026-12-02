import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { cleanup, extractPdfHybrid, reserveWorkerCredits, settleWorkerCredits, updateJob } =
  vi.hoisted(() => ({
    cleanup: vi.fn(),
    extractPdfHybrid: vi.fn(),
    reserveWorkerCredits: vi.fn(),
    settleWorkerCredits: vi.fn(),
    updateJob: vi.fn(),
  }));

vi.mock("@deephaus/pdf-extraction", () => ({
  EXTRACTION_VERSION: "pdf-test",
  documentToPlainText: () => "A sufficiently long extracted document body.",
  documentToProseMirror: () => ({ type: "doc", content: [] }),
  extractPdfHybrid,
  sanitizeForPostgres: (value: unknown) => value,
  shouldSeedExtractedContent: () => true,
}));
vi.mock("../credits.js", () => ({ reserveWorkerCredits, settleWorkerCredits }));
vi.mock("../jobs.js", () => ({ updateJob }));
vi.mock("../storage.js", () => ({
  downloadPdf: vi.fn(async () => ({
    bytes: Buffer.from("same pdf bytes"),
    signedUrl: "https://storage.test/source.pdf",
    cleanup,
  })),
  persistExtractedImages: vi.fn(async (_client, _user, _source, document) => document),
}));

import { processJob } from "../process-job.js";
import type { ExtractionJobRow } from "../jobs.js";
import { mediaPathFromUrl } from "../reuse.js";

const SHA = createHash("sha256").update(Buffer.from("same pdf bytes")).digest("hex");
const BASE = "https://project.supabase.co/storage/v1/object/public/card-media";
const DONOR_JOB = "33333333-3333-4333-8333-333333333333";
const DONOR_SOURCE = "44444444-4444-4444-8444-444444444444";
const NEW_SOURCE = "22222222-2222-4222-8222-222222222222";

function job(overrides: Partial<ExtractionJobRow> = {}): ExtractionJobRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    source_id: NEW_SOURCE,
    kind: "extract",
    storage_path: "user-1/project/source.pdf",
    filename: "source.pdf",
    file_size: 100,
    status: "processing",
    phase: "starting",
    progress: 0,
    pages_total: null,
    pages_completed: 0,
    requested_generation: null,
    extract_images: true,
    attempts: 1,
    ...overrides,
  };
}

function donorPage(pageNumber: number, imageUrl: string) {
  return {
    page_number: pageNumber,
    extractor: "mistral-ocr",
    extractor_version: "pdf-test",
    quality_score: 0.9,
    inspection: null,
    normalized_blocks: [
      { id: `t${pageNumber}`, kind: "paragraph", order: 0, text: "A sufficiently long body." },
      {
        id: `i${pageNumber}`,
        kind: "image",
        order: 1,
        markdown: `![Figure](${imageUrl})`,
        image: { id: `img-${pageNumber}`, mime: "image/png", storageUrl: imageUrl },
      },
    ],
    markdown: `A sufficiently long body.\n\n![Figure](${imageUrl})`,
  };
}

function client(options: {
  donors?: Array<{ id: string; source_id: string; pages_total: number | null }>;
  donorImagePath?: string;
  copyError?: string;
}) {
  const imageUrl = `${BASE}/${options.donorImagePath ?? `user-1/source-media/${DONOR_SOURCE}/pdf-v2-1-img.png`}`;
  const donorRows = [donorPage(1, imageUrl), donorPage(2, imageUrl)];
  const savedPages: Array<Record<string, unknown>> = [];
  const savedFigures: Array<Record<string, unknown>> = [];
  const copies: Array<[string, string]> = [];
  const jobFilters: Array<[string, unknown]> = [];

  const supabase = {
    storage: {
      from: vi.fn(() => ({
        copy: vi.fn(async (from: string, to: string) => {
          copies.push([from, to]);
          return { error: options.copyError ? { message: options.copyError } : null };
        }),
        getPublicUrl: (path: string) => ({ data: { publicUrl: `${BASE}/${path}` } }),
      })),
    },
    from: vi.fn((table: string) => {
      if (table === "sources") {
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn(() => query),
          single: vi.fn(async () => ({
            data: { id: NEW_SOURCE, content_edited_at: null, projects: { user_id: "user-1" } },
            error: null,
          })),
          update: vi.fn(() => query),
          is: vi.fn(async () => ({ error: null })),
        };
        return query;
      }
      if (table === "source_extraction_jobs") {
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn((column: string, value: unknown) => {
            jobFilters.push([column, value]);
            return query;
          }),
          neq: vi.fn(() => query),
          gt: vi.fn(() => query),
          order: vi.fn(() => query),
          limit: vi.fn(async () => ({ data: options.donors ?? [], error: null })),
        };
        return query;
      }
      if (table === "source_extraction_pages") {
        let jobId = "";
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn((_column: string, value: string) => {
            jobId = value;
            return query;
          }),
          order: vi.fn(() => query),
          range: vi.fn(async (from: number, to: number) => ({
            data: jobId === DONOR_JOB ? donorRows.slice(from, to + 1) : [],
            error: null,
          })),
          upsert: vi.fn(async (rows: Array<Record<string, unknown>>) => {
            savedPages.push(...rows);
            return { error: null };
          }),
        };
        return query;
      }
      if (table === "source_figures") {
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn(() => query),
          order: vi.fn(() => query),
          range: vi.fn(async () => ({
            data: [
              { image_url: imageUrl, labels: 5, words: 9, drawing: 0.5, is_diagram: true, sample: ["a"], error: null, scanned_at: "t" },
              { image_url: `${BASE}/elsewhere.png`, labels: 0, words: 0, drawing: 0, is_diagram: false, sample: [], error: null, scanned_at: "t" },
            ],
            error: null,
          })),
          upsert: vi.fn(async (rows: Array<Record<string, unknown>>) => {
            savedFigures.push(...rows);
            return { error: null };
          }),
        };
        return query;
      }
      if (table === "source_chunks") {
        return { delete: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })) };
      }
      throw new Error(`Unexpected table: ${table}`);
    }),
  };
  return { supabase, savedPages, savedFigures, copies, jobFilters, imageUrl };
}

const config = {
  appBaseUrl: "https://app.test",
  workerSecret: "worker-secret",
  mistralApiKey: "mistral-key",
  mistralModel: "mistral-ocr-latest",
  tempDir: "/tmp",
} as never;

const freshDocument = {
  version: "pdf-test",
  pageCount: 1,
  pages: [
    {
      pageNumber: 1,
      width: 100,
      height: 100,
      provider: "local-pdfjs",
      qualityScore: 0.9,
      blocks: [{ id: "b", kind: "paragraph", order: 0, text: "Fresh text." }],
      markdown: "Fresh text.",
    },
  ],
};

describe("reusing an earlier extraction of the same file", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    extractPdfHybrid.mockResolvedValue(freshDocument);
    updateJob.mockResolvedValue(undefined);
  });

  it("copies the earlier pages and images instead of running OCR", async () => {
    const { supabase, savedPages, savedFigures, copies, jobFilters } = client({
      donors: [{ id: DONOR_JOB, source_id: DONOR_SOURCE, pages_total: 2 }],
    });

    await processJob(supabase as never, config, job());

    expect(extractPdfHybrid).not.toHaveBeenCalled();
    expect(reserveWorkerCredits).not.toHaveBeenCalled();
    expect(settleWorkerCredits).not.toHaveBeenCalled();
    expect(updateJob).toHaveBeenCalledWith(supabase, job().id, { file_sha256: SHA });
    // Only this owner's finished jobs of the same file, version and image setting.
    expect(jobFilters).toEqual(
      expect.arrayContaining([
        ["file_sha256", SHA],
        ["status", "ready"],
        ["extractor_version", "pdf-test"],
        ["extract_images", true],
        ["sources.projects.user_id", "user-1"],
      ]),
    );

    // The one shared image is copied once into the new source's folder.
    expect(copies).toEqual([
      [
        `user-1/source-media/${DONOR_SOURCE}/pdf-v2-1-img.png`,
        `user-1/source-media/${NEW_SOURCE}/pdf-v2-1-img.png`,
      ],
    ]);
    expect(savedPages).toHaveLength(2);
    const serialized = JSON.stringify(savedPages);
    expect(serialized).not.toContain(DONOR_SOURCE);
    expect(serialized).toContain(`user-1/source-media/${NEW_SOURCE}/pdf-v2-1-img.png`);
    expect(savedPages.every((row) => row.job_id === job().id && row.source_id === NEW_SOURCE)).toBe(true);

    // Figure results come along for the copied picture only.
    expect(savedFigures).toEqual([
      expect.objectContaining({
        source_id: NEW_SOURCE,
        image_url: `${BASE}/user-1/source-media/${NEW_SOURCE}/pdf-v2-1-img.png`,
        is_diagram: true,
      }),
    ]);
    expect(updateJob).toHaveBeenCalledWith(supabase, job().id, { reused_from_job_id: DONOR_JOB });
    expect(updateJob).toHaveBeenCalledWith(
      supabase,
      job().id,
      expect.objectContaining({ status: "ready", pages_total: 2 }),
    );
  });

  it("extracts from scratch when there is no earlier extraction", async () => {
    const { supabase, copies } = client({ donors: [] });

    await processJob(supabase as never, config, job());

    expect(extractPdfHybrid).toHaveBeenCalledTimes(1);
    expect(copies).toEqual([]);
  });

  it("extracts from scratch when an image can't be copied", async () => {
    const { supabase } = client({
      donors: [{ id: DONOR_JOB, source_id: DONOR_SOURCE, pages_total: 2 }],
      copyError: "Object not found",
    });

    await processJob(supabase as never, config, job());

    expect(extractPdfHybrid).toHaveBeenCalledTimes(1);
    expect(updateJob).not.toHaveBeenCalledWith(supabase, job().id, {
      reused_from_job_id: DONOR_JOB,
    });
  });

  it("won't copy an image from outside the earlier source's own folder", async () => {
    const { supabase, copies } = client({
      donors: [{ id: DONOR_JOB, source_id: DONOR_SOURCE, pages_total: 2 }],
      donorImagePath: "someone-else/source-media/x/pdf-v2-1-img.png",
    });

    await processJob(supabase as never, config, job());

    expect(copies).toEqual([]);
    expect(extractPdfHybrid).toHaveBeenCalledTimes(1);
  });

  it("still extracts when the hash can't be recorded (database not migrated yet)", async () => {
    const { supabase, copies } = client({
      donors: [{ id: DONOR_JOB, source_id: DONOR_SOURCE, pages_total: 2 }],
    });
    updateJob.mockImplementation(async (_client, _id, patch: Record<string, unknown>) => {
      if ("file_sha256" in patch) throw new Error("column \"file_sha256\" does not exist");
    });

    await processJob(supabase as never, config, job());

    expect(copies).toEqual([]);
    expect(extractPdfHybrid).toHaveBeenCalledTimes(1);
    expect(updateJob).toHaveBeenCalledWith(supabase, job().id, expect.objectContaining({ status: "ready" }));
  });

  it("treats an image a retried job already copied as copied", async () => {
    const { supabase } = client({
      donors: [{ id: DONOR_JOB, source_id: DONOR_SOURCE, pages_total: 2 }],
      copyError: "The resource already exists",
    });

    await processJob(supabase as never, config, job());

    expect(extractPdfHybrid).not.toHaveBeenCalled();
  });
});

describe("mediaPathFromUrl", () => {
  it("reads the bucket path of a public card-media link", () => {
    expect(mediaPathFromUrl(`${BASE}/user-1/source-media/s/a%20b.png?x=1`)).toBe(
      "user-1/source-media/s/a b.png",
    );
    expect(mediaPathFromUrl("https://example.com/image.png")).toBeNull();
    expect(mediaPathFromUrl(`${BASE}/user-1/../other/a.png`)).toBeNull();
  });
});
