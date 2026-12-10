import {
  documentToPlainText,
  documentToProseMirror,
  EXTRACTION_VERSION,
  extractPdfHybrid,
  sanitizeForPostgres,
  shouldSeedExtractedContent,
  type ExtractedDocument,
} from "@deephaus/pdf-extraction";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerConfig } from "./config.js";
import {
  reserveWorkerCredits,
  settleWorkerCredits,
} from "./credits.js";
import { updateJob, type ExtractionJobRow } from "./jobs.js";
import {
  copySourceFigures,
  copySourceImages,
  findReusableJob,
  sha256Hex,
} from "./reuse.js";
import { downloadPdf, persistExtractedImages } from "./storage.js";

/** Mistral OCR runs about US$0.002 a page, so 2 credits covers it (2026-12-08 pricing). */
const OCR_CREDITS_PER_PAGE = 2;

export function userIdFromSource(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const projects = (value as { projects?: unknown }).projects;
  const project = Array.isArray(projects) ? projects[0] : projects;
  if (!project || typeof project !== "object") return null;
  const userId = (project as { user_id?: unknown }).user_id;
  return typeof userId === "string" ? userId : null;
}

/**
 * The worker reads storage with the service key, and a job row (or the source
 * it copies its path from) can be written by its owner directly. Only a file
 * in the owner's own folder may be read, so a row can't point the worker at
 * someone else's upload.
 */
export function assertOwnedStoragePath(storagePath: string, userId: string): void {
  if (!storagePath.startsWith(`${userId}/`) || storagePath.includes("..")) {
    throw new Error("The stored file for this source could not be read.");
  }
}

/** Page rows written per request. Rows hold text and image links, not image data. */
const PAGE_WRITE_BATCH = 25;
/** Page rows read per request, well under the API's 1,000-row cap. */
const PAGE_READ_BATCH = 200;

type PersistedPageRow = {
  page_number: number;
  extractor: string;
  extractor_version: string | null;
  quality_score: number | null;
  inspection: unknown;
  normalized_blocks: unknown;
  markdown: string | null;
};

async function persistPages(
  supabase: SupabaseClient,
  job: ExtractionJobRow,
  document: ExtractedDocument,
): Promise<void> {
  for (let start = 0; start < document.pages.length; start += PAGE_WRITE_BATCH) {
    const rows = document.pages.slice(start, start + PAGE_WRITE_BATCH).map((page) => ({
      job_id: job.id,
      source_id: job.source_id,
      page_number: page.pageNumber,
      extractor: page.provider,
      extractor_version: document.version,
      route:
        page.provider === "mistral-ocr"
          ? "ocr"
          : page.provider === "local-fallback"
            ? "fallback"
            : "local",
      quality_score: page.qualityScore,
      inspection: sanitizeForPostgres(page.inspection ?? null),
      // NULs from PDF text break Postgres jsonb ("unsupported Unicode escape sequence").
      normalized_blocks: sanitizeForPostgres(page.blocks),
      markdown: sanitizeForPostgres(page.markdown),
      updated_at: new Date().toISOString(),
    }));
    const { error } = await supabase
      .from("source_extraction_pages")
      .upsert(rows, { onConflict: "job_id,page_number" });
    if (error) throw new Error(error.message);
    const saved = start + rows.length;
    await updateJob(supabase, job.id, {
      phase: "persisting",
      pages_completed: saved,
      progress: 82 + Math.round((saved / document.pages.length) * 10),
      heartbeat_at: new Date().toISOString(),
    });
  }
}

async function loadPersistedDocument(
  supabase: SupabaseClient,
  job: Pick<ExtractionJobRow, "id" | "pages_total">,
): Promise<ExtractedDocument | null> {
  if (!job.pages_total || job.pages_total <= 0) return null;
  // One request returns at most 1,000 rows, so a longer book never matched its
  // page count here and every retry ran the whole OCR again.
  const data: PersistedPageRow[] = [];
  for (let from = 0; ; from += PAGE_READ_BATCH) {
    const { data: rows, error } = await supabase
      .from("source_extraction_pages")
      .select(
        "page_number,extractor,extractor_version,quality_score,inspection,normalized_blocks,markdown",
      )
      .eq("job_id", job.id)
      .order("page_number", { ascending: true })
      .range(from, from + PAGE_READ_BATCH - 1);
    if (error) throw new Error(error.message);
    data.push(...((rows ?? []) as PersistedPageRow[]));
    if (!rows || rows.length < PAGE_READ_BATCH) break;
  }
  if (data.length !== job.pages_total) return null;

  return {
    version: String(data[0]?.extractor_version ?? EXTRACTION_VERSION),
    pageCount: data.length,
    pages: data.map((row) => ({
      pageNumber: Number(row.page_number),
      width: 0,
      height: 0,
      provider: row.extractor as ExtractedDocument["pages"][number]["provider"],
      qualityScore: Number(row.quality_score ?? 0),
      blocks:
        row.normalized_blocks as ExtractedDocument["pages"][number]["blocks"],
      markdown: String(row.markdown ?? ""),
      inspection:
        (row.inspection as ExtractedDocument["pages"][number]["inspection"]) ??
        undefined,
    })),
  };
}

/**
 * The pages of an earlier finished extraction of the same file by the same
 * person, copied onto this job (with their own image files), or null when
 * there is none or copying fails and the file should be extracted afresh.
 */
async function reuseFinishedExtraction(
  supabase: SupabaseClient,
  job: ExtractionJobRow,
  userId: string,
  fileSha256: string,
): Promise<ExtractedDocument | null> {
  try {
    const donor = await findReusableJob(supabase, {
      userId,
      sha256: fileSha256,
      extractorVersion: EXTRACTION_VERSION,
      extractImages: job.extract_images,
      excludeJobId: job.id,
    });
    if (!donor) return null;
    const saved = await loadPersistedDocument(supabase, donor);
    if (!saved) return null;
    await updateJob(supabase, job.id, {
      phase: "reusing",
      progress: 10,
      pages_total: saved.pageCount,
      heartbeat_at: new Date().toISOString(),
    });
    const { document, urlMap } = await copySourceImages(
      supabase,
      { userId, fromSourceId: donor.source_id, toSourceId: job.source_id },
      saved,
    );
    await persistPages(supabase, job, document);
    await updateJob(supabase, job.id, { reused_from_job_id: donor.id });
    try {
      await copySourceFigures(
        supabase,
        { fromSourceId: donor.source_id, toSourceId: job.source_id },
        urlMap,
      );
    } catch (error) {
      console.warn(
        `[extraction-worker] Could not copy figure results for ${job.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    console.info(
      `[extraction-worker] Reused extraction ${donor.id} for ${job.id} (${document.pageCount} pages, ${urlMap.size} images)`,
    );
    return document;
  } catch (error) {
    console.warn(
      `[extraction-worker] Could not reuse an earlier extraction for ${job.id}; extracting again: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

type GenerationStartResult =
  | { generationJobId: string; quotaError?: never }
  | { generationJobId?: never; quotaError: string };

async function startRequestedGeneration(
  config: WorkerConfig,
  jobId: string,
): Promise<GenerationStartResult> {
  const response = await fetch(`${config.appBaseUrl}/api/internal/source-extraction/complete`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.workerSecret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ extraction_job_id: jobId }),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    generation_job_id?: string;
    error?: string;
    code?: string;
  };
  if (response.status === 402) {
    return {
      quotaError:
        payload.error ??
        "The source was added, but cards couldn't be generated because you've reached your usage limit.",
    };
  }
  if (response.status === 429) {
    return {
      quotaError:
        payload.error ??
        "Extraction completed, but generation could not start because too many generations are running.",
    };
  }
  if (!response.ok || !payload.generation_job_id) {
    throw new Error(payload.error ?? `Could not start generation (${response.status}).`);
  }
  return { generationJobId: payload.generation_job_id };
}

export async function processJob(
  supabase: SupabaseClient,
  config: WorkerConfig,
  job: ExtractionJobRow,
): Promise<void> {
  const { data: source, error: sourceError } = await supabase
    .from("sources")
    .select("id, content_edited_at, projects!inner(user_id)")
    .eq("id", job.source_id)
    .single();
  if (sourceError || !source) throw new Error(sourceError?.message ?? "Source not found.");
  const userId = userIdFromSource(source);
  if (!userId) throw new Error("Source owner could not be resolved.");
  assertOwnedStoragePath(job.storage_path, userId);

  await updateJob(supabase, job.id, { phase: "downloading", progress: 2 });
  const downloaded = await downloadPdf(supabase, job.storage_path, config.tempDir);
  const heartbeat = setInterval(() => {
    void updateJob(supabase, job.id, {
      heartbeat_at: new Date().toISOString(),
    }).catch(() => undefined);
  }, 30_000);
  let ocrCreditTransactionId: string | null =
    job.credit_transaction_id ?? null;

  try {
    const fileSha256 = sha256Hex(downloaded.bytes);
    // Without the hash column (a database not yet migrated) the file is
    // still extracted; it just can't be reused later.
    const hashSaved = await updateJob(supabase, job.id, { file_sha256: fileSha256 }).then(
      () => true,
      (error: unknown) => {
        console.warn(
          `[extraction-worker] Could not record the file hash for ${job.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return false;
      },
    );
    let document = await loadPersistedDocument(supabase, job);
    if (!document && hashSaved) {
      document = await reuseFinishedExtraction(supabase, job, userId, fileSha256);
    }
    if (!document) {
      const extracted = await extractPdfHybrid({
        data: downloaded.bytes,
        documentUrl: downloaded.signedUrl,
        mistralApiKey: config.mistralApiKey,
        mistralModel: config.mistralModel,
        includeImages: job.extract_images,
        onOcrError: (pageNumbers, message) => {
          console.warn(
            `[extraction-worker] OCR batch failed for ${job.id} (pages ${pageNumbers[0]}–${pageNumbers[pageNumbers.length - 1]}): ${message.slice(0, 300)}`,
          );
        },
        onOcrPlan: async (pageNumbers) => {
          ocrCreditTransactionId = await reserveWorkerCredits(supabase, {
            userId,
            idempotencyKey: `pdf-ocr:${job.id}`,
            action: "pdf_ocr",
            credits: pageNumbers.length * OCR_CREDITS_PER_PAGE,
            // Read the whole book with whatever is left of the usage limit.
            allowPartial: true,
            resourceType: "source_extraction_job",
            resourceId: job.id,
            metadata: { pageNumbers },
          });
          await updateJob(supabase, job.id, {
            credit_transaction_id: ocrCreditTransactionId,
          });
        },
        onProgress: async ({ phase, completed, total }) => {
          const progress = Math.min(
            80,
            8 + Math.round((completed / Math.max(1, total)) * 70),
          );
          await updateJob(supabase, job.id, {
            phase,
            progress,
            pages_total: total,
            pages_completed: completed,
            heartbeat_at: new Date().toISOString(),
          });
        },
      });

      // Images go to storage first, so page rows carry links instead of
      // base64 data (a long textbook's inline images are hundreds of MB and
      // time out the database). The rows are then saved once; a retry rebuilds
      // the document from them without calling the OCR vendor again.
      document = job.extract_images
        ? await persistExtractedImages(supabase, userId, job.source_id, extracted)
        : {
            ...extracted,
            pages: extracted.pages.map((page) => ({
              ...page,
              blocks: page.blocks.filter((block) => block.kind !== "image"),
            })),
          };
      await persistPages(supabase, job, document);
    } else if (
      job.extract_images &&
      document.pages.some((page) => page.blocks.some((block) => block.image?.dataUrl))
    ) {
      // Pages saved by an older worker still hold inline image data.
      document = await persistExtractedImages(supabase, userId, job.source_id, document);
      await persistPages(supabase, job, document);
    }

    const rawText = documentToPlainText(document);
    const imageCount = document.pages.reduce(
      (count, page) =>
        count + page.blocks.filter((block) => block.kind === "image").length,
      0,
    );
    if (
      rawText.replace(/--- Page \d+ ---/g, "").trim().length < 20 &&
      imageCount === 0
    ) {
      throw new Error(
        "The PDF did not contain enough extractable text. OCR may be unavailable for this document.",
      );
    }
    const editedContent = documentToProseMirror(document);
    const quality =
      document.pages.reduce((sum, page) => sum + page.qualityScore, 0) /
      Math.max(1, document.pages.length);

    await updateJob(supabase, job.id, {
      phase: "finalizing",
      progress: 94,
      extractor_version: EXTRACTION_VERSION,
      quality_score: quality,
    });
    const contentEditedAt = (source as { content_edited_at?: string | null })
      .content_edited_at;
    if (shouldSeedExtractedContent(contentEditedAt)) {
      const { error: sourceUpdateError } = await supabase
        .from("sources")
        .update({
          raw_text: sanitizeForPostgres(rawText),
          page_count: document.pageCount,
          edited_content: sanitizeForPostgres(editedContent),
        })
        .eq("id", job.source_id)
        .is("content_edited_at", null);
      if (sourceUpdateError) throw new Error(sourceUpdateError.message);
      await supabase.from("source_chunks").delete().eq("source_id", job.source_id);
    }

    let generationJobId: string | undefined;
    let generationStatus:
      | "not_requested"
      | "pending"
      | "started"
      | "quota_exhausted"
      | "failed" = job.requested_generation?.generate
        ? "pending"
        : "not_requested";
    let generationError: string | null = null;
    if (job.requested_generation?.generate) {
      await updateJob(supabase, job.id, {
        phase: "starting-generation",
        progress: 97,
      });
      const generation = await startRequestedGeneration(config, job.id);
      generationJobId = generation.generationJobId;
      if (generation.quotaError) {
        generationStatus = "quota_exhausted";
        generationError = generation.quotaError;
      } else {
        generationStatus = "started";
      }
    }

    // Settlement is deliberately after page/source persistence and follow-on
    // generation handoff. Until this point transient failures keep the stable
    // reservation open so the retry can reuse cached OCR output.
    if (ocrCreditTransactionId) {
      const ocrPageCount = document.pages.filter(
        (page) => page.provider === "mistral-ocr",
      ).length;
      await settleWorkerCredits(
        supabase,
        ocrCreditTransactionId,
        ocrPageCount * OCR_CREDITS_PER_PAGE,
      );
    }

    await updateJob(supabase, job.id, {
      status: "ready",
      phase: "ready",
      progress: 100,
      pages_total: document.pageCount,
      pages_completed: document.pageCount,
      generation_job_id: generationJobId,
      generation_status: generationStatus,
      generation_error: generationError,
      heartbeat_at: new Date().toISOString(),
      error: null,
    });
  } finally {
    clearInterval(heartbeat);
    await downloaded.cleanup();
  }
}
