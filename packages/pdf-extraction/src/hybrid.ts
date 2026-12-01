import { inspectPdf } from "./inspect.js";
import { extractLocalPages } from "./local.js";
import { loadPdfForSubsets, pdfSubsetDataUrl } from "./subset.js";
import { extractMistralPages } from "./mistral.js";
import { sanitizeForPostgres } from "./sanitize.js";
import {
  EXTRACTION_VERSION,
  type ExtractedDocument,
  type ExtractedPage,
} from "./types.js";

function batches<T>(values: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    output.push(values.slice(index, index + size));
  }
  return output;
}

function normalizePage(page: ExtractedPage): ExtractedPage {
  const blocks = [...page.blocks]
    .sort((a, b) => a.order - b.order)
    .map((block, order) => ({ ...block, order }));
  return {
    ...page,
    blocks,
    markdown:
      page.markdown ||
      blocks.map((block) => block.markdown ?? block.text ?? "").filter(Boolean).join("\n\n"),
  };
}

function mathPageNumbers(
  inspections: Awaited<ReturnType<typeof inspectPdf>>,
): Set<number> {
  return new Set(
    inspections
      .filter((inspection) => inspection.reasons.includes("math-structure-required"))
      .map((inspection) => inspection.pageNumber),
  );
}

function hasStructuredMath(page: ExtractedPage): boolean {
  if (page.blocks.some((block) => block.kind === "equation" && block.latex?.trim())) {
    return true;
  }
  return /(?:\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\[[\s\S]+?\\\]|\\\([^)\n]+?\\\))/.test(
    page.markdown,
  );
}

function mathOcrError(pageNumbers: number[]): Error {
  return new Error(
    `Math-aware OCR could not preserve equations on page${pageNumbers.length === 1 ? "" : "s"} ` +
      `${pageNumbers.join(", ")}. Please retry the extraction.`,
  );
}

/** Pages named in an error before the rest are counted ("and 154 more"). */
const PAGES_NAMED = 6;

/**
 * The error for pages OCR couldn't read. It is shown to the person who uploaded
 * the file, so it names a few pages and counts the rest rather than listing
 * hundreds of page numbers.
 */
export function unreadablePagesMessage(pageNumbers: number[], ocrFailure?: string): string {
  const count = pageNumbers.length;
  const named = pageNumbers.slice(0, PAGES_NAMED).join(", ");
  const pages =
    count === 1
      ? `page ${named}`
      : count <= PAGES_NAMED
        ? `pages ${named}`
        : `${count} pages (${named} and ${count - PAGES_NAMED} more)`;
  if (ocrFailure) {
    const reason = ocrFailure.length > 200 ? `${ocrFailure.slice(0, 199)}…` : ocrFailure;
    return `OCR could not read ${pages} of this PDF because the OCR service failed (${reason}). Retry the upload later.`;
  }
  return `OCR could not read ${pages} of this PDF. Try a clearer scan, or a PDF with selectable text.`;
}

export async function extractPdfHybrid(input: {
  data: Uint8Array;
  documentUrl?: string;
  mistralApiKey?: string;
  mistralModel?: string;
  includeImages?: boolean;
  batchSize?: number;
  ocrConcurrency?: number;
  /** Called after inspection and immediately before any paid OCR requests. */
  onOcrPlan?: (pageNumbers: number[]) => void | Promise<void>;
  /** Called when an OCR batch fails (it is retried once, then falls back to plain text). */
  onOcrError?: (pageNumbers: number[], message: string) => void | Promise<void>;
  onProgress?: (event: {
    phase: "inspecting" | "local" | "ocr";
    completed: number;
    total: number;
  }) => void | Promise<void>;
}): Promise<ExtractedDocument> {
  const inspections = await inspectPdf(input.data);
  const requiredMathPages = mathPageNumbers(inspections);
  await input.onProgress?.({
    phase: "inspecting",
    completed: 0,
    total: inspections.length,
  });
  const localNumbers = inspections
    .filter((inspection) => inspection.route === "local")
    .map((inspection) => inspection.pageNumber);
  const ocrNumbers = inspections
    .filter((inspection) => inspection.route === "ocr")
    .map((inspection) => inspection.pageNumber);

  /** Why OCR failed for pages that then fell back to plain text, if it did. */
  let lastOcrFailure: string | undefined;
  const pages: ExtractedPage[] = await extractLocalPages(
    input.data,
    inspections,
    localNumbers,
    { includeImages: input.includeImages },
  );
  await input.onProgress?.({
    phase: "local",
    completed: pages.length,
    total: inspections.length,
  });

  // Long books are OCR'd a batch at a time as small PDFs of just those pages;
  // without pdf-lib (an unreadable structure), fall back to the document URL.
  const subsetSource = ocrNumbers.length && input.mistralApiKey ? await loadPdfForSubsets(input.data) : null;
  const canUseOcr = Boolean(input.mistralApiKey && (subsetSource || input.documentUrl));
  if (ocrNumbers.length && canUseOcr) {
    await input.onOcrPlan?.(ocrNumbers);
    // Keyed by page number so a batch that is ever run twice can't add its pages twice.
    const ocrPages = new Map<number, ExtractedPage>();
    const ocrFailures: Array<{ pageNumbers: number[]; message: string }> = [];
    async function runBatch(batch: number[]): Promise<boolean> {
      try {
        const extracted = await extractMistralPages({
          documentUrl: input.documentUrl ?? "",
          subsetDocument: subsetSource ? await pdfSubsetDataUrl(subsetSource, batch) : undefined,
          pageNumbers: batch,
          inspections,
          apiKey: input.mistralApiKey!,
          model: input.mistralModel,
        });
        for (const page of extracted) ocrPages.set(page.pageNumber, page);
        // Progress is best-effort. A failed progress write used to count as a
        // failed OCR batch: the batch was sent (and paid for) again and its
        // pages appeared twice.
        try {
          await input.onProgress?.({
            phase: "ocr",
            completed: pages.length + ocrPages.size,
            total: inspections.length,
          });
        } catch {
          // The next batch reports progress again.
        }
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : "OCR request failed";
        ocrFailures.push({ pageNumbers: batch, message });
        await input.onOcrError?.(batch, message);
        return false;
      }
    }
    async function runQueue(queue: number[][], concurrency: number): Promise<number[][]> {
      const failed: number[][] = [];
      let cursor = 0;
      // Each worker keeps taking batches; one failed batch never stops the rest.
      const workers = Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, async () => {
        for (;;) {
          const batch = queue[cursor];
          cursor += 1;
          if (!batch) return;
          if (!(await runBatch(batch))) failed.push(batch);
        }
      });
      await Promise.all(workers);
      return failed;
    }
    const failedOnce = await runQueue(
      batches(ocrNumbers, Math.max(1, input.batchSize ?? 8)),
      input.ocrConcurrency ?? 4,
    );
    // A second, gentler pass for batches that failed (rate limits, timeouts).
    if (failedOnce.length) {
      ocrFailures.length = 0;
      await runQueue(failedOnce, 1);
    }
    lastOcrFailure = ocrFailures[0]?.message;
    pages.push(...ocrPages.values());
    const missing = ocrNumbers.filter((pageNumber) => !ocrPages.has(pageNumber));
    const missingMath = missing.filter((pageNumber) => requiredMathPages.has(pageNumber));
    const malformedMath = [...ocrPages.values()]
      .filter(
        (page) => requiredMathPages.has(page.pageNumber) && !hasStructuredMath(page),
      )
      .map((page) => page.pageNumber);
    const failedMath = [...new Set([...missingMath, ...malformedMath])].sort(
      (left, right) => left - right,
    );
    if (failedMath.length) throw mathOcrError(failedMath);

    const safeFallback = missing.filter((pageNumber) => !requiredMathPages.has(pageNumber));
    if (safeFallback.length) {
      const fallback = await extractLocalPages(input.data, inspections, safeFallback, {
        provider: "local-fallback",
        includeImages: input.includeImages,
      });
      pages.push(...fallback);
      await input.onProgress?.({
        phase: "local",
        completed: pages.length,
        total: inspections.length,
      });
    }
  } else if (ocrNumbers.length) {
    const missingMath = ocrNumbers.filter((pageNumber) =>
      requiredMathPages.has(pageNumber),
    );
    if (missingMath.length) throw mathOcrError(missingMath);

    const fallback = await extractLocalPages(input.data, inspections, ocrNumbers, {
      provider: "local-fallback",
      includeImages: input.includeImages,
    });
    pages.push(...fallback);
    await input.onProgress?.({
      phase: "local",
      completed: pages.length,
      total: inspections.length,
    });
  }

  // Preserving a page image is not a substitute for reading its text. Reject
  // unreadable fallback pages, including those within otherwise readable PDFs.
  const unreadablePages = pages.filter(
    (page) => page.provider === "local-fallback" && page.inspection?.textChars === 0 && page.inspection.imageOps > 0,
  );
  if (unreadablePages.length) {
    throw new Error(unreadablePagesMessage(unreadablePages.map((page) => page.pageNumber), lastOcrFailure));
  }

  return sanitizeForPostgres({
    version: EXTRACTION_VERSION,
    pageCount: inspections.length,
    pages: pages.sort((a, b) => a.pageNumber - b.pageNumber).map(normalizePage),
  });
}
