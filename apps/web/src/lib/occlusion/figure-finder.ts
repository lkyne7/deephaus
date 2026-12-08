import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createOcrSession, type OcrSession } from "@/lib/occlusion/ocr";
import { scoreFigure } from "@/lib/occlusion/figure-score";

/** A picture the finder thinks is a labelled diagram, for the source reader's badge. */
export type SourceFigure = {
  imageUrl: string;
  labels: number;
  sample: string[];
};

export type SourceFiguresResult = {
  /** Labelled diagrams found so far, in document order. */
  figures: SourceFigure[];
  /** Pictures in the document. */
  total: number;
  /** Pictures already looked at. */
  scanned: number;
  done: boolean;
};

export type FigureRow = {
  image_url: string;
  labels: number;
  is_diagram: boolean;
  sample: string[] | null;
};

/** Larger pictures are skipped; a figure this big is a scan of a whole poster. */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
/** How many pictures one request may look at before it hands back, even with time left. */
const MAX_PER_REQUEST = 400;

/** Picture URLs in a source document, in reading order, without repeats. */
export function sourceDocumentImageUrls(content: unknown): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const { type, attrs, content: children } = node as { type?: unknown; attrs?: { src?: unknown }; content?: unknown };
    if (type === "image" && typeof attrs?.src === "string" && attrs.src && !seen.has(attrs.src)) {
      seen.add(attrs.src);
      urls.push(attrs.src);
    }
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk(content);
  return urls;
}

/**
 * The storage URL the finder may download for a picture: only the user's own
 * files in the public card-media bucket, rebuilt from our Supabase origin so a
 * pasted outside link is never fetched.
 */
export function ownedImageDownloadUrl(imageUrl: string, userId: string, supabaseUrl: string): string | null {
  let parsed: URL;
  let origin: URL;
  try {
    parsed = new URL(imageUrl);
    origin = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (parsed.origin !== origin.origin) return null;
  const prefix = "/storage/v1/object/public/card-media/";
  if (!parsed.pathname.startsWith(prefix)) return null;
  const path = decodeURIComponent(parsed.pathname.slice(prefix.length));
  if (!path.startsWith(`${userId}/`) || path.includes("..")) return null;
  return `${origin.origin}${prefix}${path.split("/").map(encodeURIComponent).join("/")}`;
}

export async function downloadFigure(url: string): Promise<Buffer> {
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw new Error(`Could not load the picture (${response.status}).`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_IMAGE_BYTES) throw new Error("Picture is too large to read.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("Picture is too large to read.");
  if (bytes.byteLength === 0) throw new Error("Picture was empty.");
  return bytes;
}

function toResult(urls: string[], rows: Map<string, FigureRow>): SourceFiguresResult {
  const figures: SourceFigure[] = [];
  let scanned = 0;
  for (const url of urls) {
    const row = rows.get(url);
    if (!row) continue;
    scanned += 1;
    if (row.is_diagram) figures.push({ imageUrl: url, labels: row.labels, sample: row.sample ?? [] });
  }
  return { figures, total: urls.length, scanned, done: scanned >= urls.length };
}

async function loadSource(supabase: SupabaseClient, sourceId: string, userId: string) {
  const { data } = await supabase
    .from("sources")
    .select("id, edited_content, projects!inner(user_id)")
    .eq("id", sourceId)
    .eq("projects.user_id", userId)
    .maybeSingle();
  return data as { id: string; edited_content: unknown } | null;
}

export async function loadSourceFigureRows(
  supabase: SupabaseClient,
  sourceId: string,
): Promise<Map<string, FigureRow>> {
  const rows = new Map<string, FigureRow>();
  // Pages of 1,000, the API's row cap; a textbook can have well over that many pictures.
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("source_figures")
      .select("image_url, labels, is_diagram, sample")
      .eq("source_id", sourceId)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as FigureRow[]) rows.set(row.image_url, row);
    if (!data || data.length < 1000) break;
  }
  return rows;
}

/** Read one picture, save what the finder learned about it, and hand the row back. */
async function readAndSaveFigure(
  supabase: SupabaseClient,
  session: OcrSession,
  sourceId: string,
  userId: string,
  url: string,
  supabaseUrl: string,
): Promise<FigureRow> {
  let row: Record<string, unknown>;
  try {
    const downloadUrl = ownedImageDownloadUrl(url, userId, supabaseUrl);
    if (!downloadUrl) throw new Error("Picture is not stored with this account.");
    const score = await scoreFigure(session, await downloadFigure(downloadUrl));
    row = score
      ? {
          labels: score.labels,
          words: score.words,
          drawing: score.drawing,
          is_diagram: score.isDiagram,
          sample: score.sample,
          error: null,
        }
      : { error: "Picture could not be read." };
  } catch (error) {
    row = { error: error instanceof Error ? error.message.slice(0, 200) : "Picture could not be read." };
  }
  const record = {
    source_id: sourceId,
    image_url: url,
    labels: 0,
    words: 0,
    drawing: 0,
    is_diagram: false,
    sample: [] as string[],
    ...row,
    scanned_at: new Date().toISOString(),
  };
  const { error } = await supabase.from("source_figures").upsert(record, { onConflict: "source_id,image_url" });
  if (error) throw new Error(error.message);
  return {
    image_url: url,
    labels: record.labels as number,
    is_diagram: record.is_diagram as boolean,
    sample: record.sample as string[],
  };
}

/**
 * Read the given pictures of a source that the finder hasn't looked at yet,
 * a few at a time, until `shouldStop` says so. Returns every row it knows for
 * the source afterwards. Free: OCR only. A picture that can't be read is
 * recorded as not a diagram; a failure to save ends the pass quietly.
 */
export async function scoreSourceFigureUrls(
  supabase: SupabaseClient,
  sourceId: string,
  userId: string,
  urls: string[],
  options: { supabaseUrl: string; concurrency?: number; shouldStop: () => boolean },
): Promise<Map<string, FigureRow>> {
  const rows = await loadSourceFigureRows(supabase, sourceId);
  const queue = [...new Set(urls)].filter((url) => !rows.has(url));
  if (queue.length === 0) return rows;
  let next = 0;
  const worker = async () => {
    let session: OcrSession | null = null;
    try {
      session = await createOcrSession();
      while (next < queue.length && !options.shouldStop()) {
        const url = queue[next++]!;
        rows.set(url, await readAndSaveFigure(supabase, session, sourceId, userId, url, options.supabaseUrl));
      }
    } catch (error) {
      console.warn("[figure-finder] scoring stopped early:", error instanceof Error ? error.message : error);
    } finally {
      await session?.close().catch(() => undefined);
    }
  };
  const workers = Math.max(1, Math.min(options.concurrency ?? 2, queue.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return rows;
}

/** What the finder knows about a source's pictures, without reading any. Null when the source isn't the user's. */
export async function getSourceFigures(
  supabase: SupabaseClient,
  sourceId: string,
  userId: string,
): Promise<SourceFiguresResult | null> {
  const source = await loadSource(supabase, sourceId, userId);
  if (!source) return null;
  return toResult(sourceDocumentImageUrls(source.edited_content), await loadSourceFigureRows(supabase, sourceId));
}

/**
 * Read pictures the finder hasn't looked at yet, for up to `budgetMs`, and save
 * what it learns. Pictures in `prefer` (the ones on screen) go first, then the
 * rest in document order. Free: OCR runs here, no model is called.
 */
export async function scanSourceFigures(
  supabase: SupabaseClient,
  sourceId: string,
  userId: string,
  options: { budgetMs: number; prefer?: string[]; supabaseUrl: string; signal?: AbortSignal },
): Promise<SourceFiguresResult | null> {
  const started = Date.now();
  const source = await loadSource(supabase, sourceId, userId);
  if (!source) return null;
  const urls = sourceDocumentImageUrls(source.edited_content);
  const rows = await loadSourceFigureRows(supabase, sourceId);

  const inDocument = new Set(urls);
  const preferred = (options.prefer ?? []).filter((url) => inDocument.has(url));
  const queue = [...new Set([...preferred, ...urls])].filter((url) => !rows.has(url)).slice(0, MAX_PER_REQUEST);
  if (queue.length === 0) return toResult(urls, rows);

  let session: OcrSession | null = null;
  try {
    session = await createOcrSession();
    for (const url of queue) {
      // Out of time, or nobody is waiting for the answer any more.
      if (Date.now() - started > options.budgetMs || options.signal?.aborted) break;
      rows.set(url, await readAndSaveFigure(supabase, session, sourceId, userId, url, options.supabaseUrl));
    }
  } finally {
    await session?.close();
  }
  return toResult(urls, rows);
}
