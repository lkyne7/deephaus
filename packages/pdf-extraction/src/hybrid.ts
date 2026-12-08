import { inspectPdf } from "./inspect.js";
import {
  extractLocalPages,
  figureRegionKey,
  openFigureRenderer,
  renderPagesAsImages,
  type FigureRegion,
} from "./local.js";
import { loadPdfForSubsets, pdfSubsetDataUrl } from "./subset.js";
import { extractMistralPages } from "./mistral.js";
import { sanitizeForPostgres } from "./sanitize.js";
import {
  EXTRACTION_VERSION,
  type ExtractedBlock,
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

/** OCR requests in flight at once. A batch takes 5-10 s, so a 1,400-page book is about two minutes. */
/**
 * Pages per OCR request. A request takes about as long whatever it holds
 * (1, 16 and 32 pages each took 33 s when measured), so fewer, fuller requests
 * finish a book sooner; kept moderate so one failed request re-sends little.
 */
const DEFAULT_OCR_BATCH_PAGES = 16;
const DEFAULT_OCR_CONCURRENCY = 6;

/**
 * Maths pages OCR may fail to return before the extraction is refused. Those
 * few are read as plain text instead, so a single bad page doesn't cost the
 * person the whole book.
 */
function allowedMissingMathPages(ocrPageCount: number): number {
  return Math.max(2, Math.floor(ocrPageCount * 0.02));
}

type ProgressHandler = (event: {
  phase: "inspecting" | "local" | "ocr";
  completed: number;
  total: number;
}) => void | Promise<void>;

/** Progress is best-effort: a failed write must not fail (or repeat) the extraction. */
async function reportProgress(
  handler: ProgressHandler | undefined,
  phase: "inspecting" | "local" | "ocr",
  completed: number,
  total: number,
): Promise<void> {
  try {
    await handler?.({ phase, completed, total });
  } catch {
    // The next report carries the same numbers.
  }
}

/** More pictures than this on one page is the OCR service tiling a single figure (an ECG came back as 421). */
const MAX_OCR_IMAGES_PER_PAGE = 16;
/** A page with a picture drawn on it and less text than this, returned with no picture, is the picture. */
const PICTURE_PAGE_MAX_CHARS = 40;

function pageTextLength(page: ExtractedPage): number {
  return page.blocks
    .filter((block) => block.kind !== "image")
    .reduce((sum, block) => sum + (block.text ?? block.markdown ?? block.html ?? block.latex ?? "").trim().length, 0);
}

/**
 * OCR pages whose pictures should be one picture of the whole page instead:
 * the service cut a full-page figure into tiles, or returned neither text nor
 * a picture for a page that has a picture on it.
 */
export function pagesNeedingWholePagePicture(pages: Iterable<ExtractedPage>): number[] {
  const numbers: number[] = [];
  for (const page of pages) {
    const images = page.blocks.filter((block) => block.kind === "image").length;
    const pictureOnly =
      images === 0 &&
      (page.inspection?.imageOps ?? 0) > 0 &&
      pageTextLength(page) < PICTURE_PAGE_MAX_CHARS;
    if (images > MAX_OCR_IMAGES_PER_PAGE || pictureOnly) numbers.push(page.pageNumber);
  }
  return numbers;
}

/**
 * Swaps the small crops the OCR service returned for the same figures cut from
 * the PDF at full sharpness. Pages are handed over as their OCR batch arrives
 * and drawn one after another while later batches are still out, so on a long
 * book the drawing hides behind the OCR wait. Figures the service gave no
 * position for, and any that can't be drawn, keep their crop.
 */
function figureSharpener(data: Uint8Array): { add(pages: ExtractedPage[]): void; finish(): Promise<void> } {
  const renderer = openFigureRenderer(data);
  let queue: Promise<void> = Promise.resolve();
  const sharpen = async (pages: ExtractedPage[]) => {
    const wanted: FigureRegion[] = [];
    const images = new Map<string, NonNullable<ExtractedBlock["image"]>>();
    for (const page of pages) {
      const pictures = page.blocks.filter((block) => block.kind === "image");
      // A page cut into tiles is replaced by one picture of the whole page instead.
      if (pictures.length > MAX_OCR_IMAGES_PER_PAGE) continue;
      for (const block of pictures) {
        if (!block.image?.region) continue;
        wanted.push({ pageNumber: page.pageNumber, id: block.image.id, region: block.image.region });
        images.set(figureRegionKey(page.pageNumber, block.image.id), block.image);
      }
    }
    for (const [key, figure] of await renderer.render(wanted)) {
      const image = images.get(key);
      if (image) Object.assign(image, figure);
    }
  };
  return {
    add(pages) {
      queue = queue.then(() => sharpen(pages)).catch(() => undefined);
    },
    async finish() {
      await queue;
      await renderer.close();
    },
  };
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
  const pages: ExtractedPage[] = [];
  // Local pages are read while the OCR requests are out, not before them: on a
  // long book the two take about as long as each other.
  let localDone = 0;
  const localPagesPromise = extractLocalPages(input.data, inspections, localNumbers, {
    includeImages: input.includeImages,
  }).then((localPages) => {
    localDone = localPages.length;
    return localPages;
  });
  // Awaited below on every path; this keeps an OCR-side throw from leaving
  // the local read as an unhandled rejection.
  localPagesPromise.catch(() => undefined);

  // Long books are OCR'd a batch at a time as small PDFs of just those pages;
  // without pdf-lib (an unreadable structure), fall back to the document URL.
  const subsetSource = ocrNumbers.length && input.mistralApiKey ? await loadPdfForSubsets(input.data) : null;
  const canUseOcr = Boolean(input.mistralApiKey && (subsetSource || input.documentUrl));
  if (ocrNumbers.length && canUseOcr) {
    await input.onOcrPlan?.(ocrNumbers);
    // Keyed by page number so a batch that is ever run twice can't add its pages twice.
    const ocrPages = new Map<number, ExtractedPage>();
    const ocrFailures: Array<{ pageNumbers: number[]; message: string }> = [];
    const sharpener = input.includeImages ? figureSharpener(input.data) : null;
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
        sharpener?.add(extracted);
        // Progress is best-effort. A failed progress write used to count as a
        // failed OCR batch: the batch was sent (and paid for) again and its
        // pages appeared twice.
        try {
          await input.onProgress?.({
            phase: "ocr",
            completed: localDone + ocrPages.size,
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
      batches(ocrNumbers, Math.max(1, input.batchSize ?? DEFAULT_OCR_BATCH_PAGES)),
      input.ocrConcurrency ?? DEFAULT_OCR_CONCURRENCY,
    );
    // A second, gentler pass for batches that failed (rate limits, timeouts).
    if (failedOnce.length) {
      ocrFailures.length = 0;
      await runQueue(failedOnce, 1);
    }
    lastOcrFailure = ocrFailures[0]?.message;
    await sharpener?.finish();
    if (input.includeImages) {
      const wholePage = pagesNeedingWholePagePicture(ocrPages.values());
      if (wholePage.length) {
        const rendered = await renderPagesAsImages(input.data, wholePage).catch(
          () => new Map<number, ExtractedBlock>(),
        );
        for (const pageNumber of wholePage) {
          const page = ocrPages.get(pageNumber)!;
          const render = rendered.get(pageNumber);
          const text = page.blocks.filter((block) => block.kind !== "image");
          const tiled = page.blocks.length - text.length > MAX_OCR_IMAGES_PER_PAGE;
          // Without a render, a tiled page loses its tiles anyway; a page that
          // only lacked a picture is left as it was.
          if (!render && !tiled) continue;
          const blocks = render ? [render, ...text] : text;
          ocrPages.set(pageNumber, {
            ...page,
            blocks: blocks.map((block, order) => ({ ...block, order })),
            markdown: blocks.map((block) => block.markdown ?? block.text ?? "").filter(Boolean).join("\n\n"),
          });
        }
      }
    }
    pages.push(...(await localPagesPromise));
    pages.push(...ocrPages.values());
    await reportProgress(input.onProgress, "local", pages.length, inspections.length);
    const missing = ocrNumbers.filter((pageNumber) => !ocrPages.has(pageNumber));
    // A page OCR read is kept as OCR read it, whether or not it came back with
    // LaTeX: the maths signal also fires on symbol fonts used for bullets, and
    // one such page used to fail a 1,374-page book after every page was read.
    // Only maths pages OCR never returned are a failure, and then only when
    // they are more than a stray page or two (an outage, a maths paper).
    const missingMath = missing.filter((pageNumber) => requiredMathPages.has(pageNumber));
    if (missingMath.length > allowedMissingMathPages(ocrNumbers.length)) {
      throw mathOcrError(missingMath);
    }

    const safeFallback = missing;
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
    pages.push(...(await localPagesPromise));
    await reportProgress(input.onProgress, "local", pages.length, inspections.length);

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
  } else {
    pages.push(...(await localPagesPromise));
    await reportProgress(input.onProgress, "local", pages.length, inspections.length);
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
