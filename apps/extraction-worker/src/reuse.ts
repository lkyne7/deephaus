import { createHash } from "node:crypto";
import type { ExtractedDocument } from "@deephaus/pdf-extraction";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Reusing a finished extraction when the same person adds the same PDF again.
 *
 * The worker hashes every file it downloads. A finished job of the same owner
 * with the same hash, extractor version and image setting already holds every
 * page, so the new source gets copies of those pages and of their images
 * instead of a second OCR run. Each source keeps its own image files, so
 * deleting either source (or its deck) never breaks the other. Matches never
 * cross accounts.
 */

const MEDIA_BUCKET = "card-media";
/** Image copies in flight at once (storage copies are server-side and quick). */
const IMAGE_COPY_CONCURRENCY = 16;
/** Figure rows read and written per request, under the API's 1,000-row cap. */
const FIGURE_BATCH = 500;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export type ReusableJob = {
  id: string;
  source_id: string;
  pages_total: number;
};

export async function findReusableJob(
  supabase: SupabaseClient,
  input: {
    userId: string;
    sha256: string;
    extractorVersion: string;
    extractImages: boolean;
    excludeJobId: string;
  },
): Promise<ReusableJob | null> {
  const { data, error } = await supabase
    .from("source_extraction_jobs")
    .select("id, source_id, pages_total, sources!inner(projects!inner(user_id))")
    .eq("file_sha256", input.sha256)
    .eq("status", "ready")
    .eq("kind", "extract")
    .eq("extractor_version", input.extractorVersion)
    .eq("extract_images", input.extractImages)
    .eq("sources.projects.user_id", input.userId)
    .neq("id", input.excludeJobId)
    .gt("pages_total", 0)
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0] as
    | { id: string; source_id: string; pages_total: number | null }
    | undefined;
  if (!row?.pages_total) return null;
  return { id: row.id, source_id: row.source_id, pages_total: row.pages_total };
}

/** The bucket path of a public card-media URL, or null for any other link. */
export function mediaPathFromUrl(url: string): string | null {
  const marker = `/object/public/${MEDIA_BUCKET}/`;
  const index = url.indexOf(marker);
  if (index < 0) return null;
  const path = decodeURIComponent(url.slice(index + marker.length).split(/[?#]/)[0] ?? "");
  return path && !path.includes("..") ? path : null;
}

/**
 * Copy every stored image of `document` from the donor source's folder into
 * the new source's folder and point the pages at the copies. Throws when an
 * image lives anywhere else or can't be copied; the caller then extracts the
 * file from scratch instead.
 */
export async function copySourceImages(
  supabase: SupabaseClient,
  input: { userId: string; fromSourceId: string; toSourceId: string },
  document: ExtractedDocument,
): Promise<{ document: ExtractedDocument; urlMap: Map<string, string> }> {
  const fromPrefix = `${input.userId}/source-media/${input.fromSourceId}/`;
  const toPrefix = `${input.userId}/source-media/${input.toSourceId}/`;
  const urls = new Set<string>();
  for (const page of document.pages) {
    for (const block of page.blocks) {
      if (block.image?.storageUrl) urls.add(block.image.storageUrl);
    }
  }

  const work: Array<{ url: string; from: string; to: string }> = [];
  for (const url of urls) {
    const from = mediaPathFromUrl(url);
    if (!from?.startsWith(fromPrefix)) {
      throw new Error("A page image is not stored with the earlier source.");
    }
    work.push({ url, from, to: toPrefix + from.slice(fromPrefix.length) });
  }

  const urlMap = new Map<string, string>();
  let cursor = 0;
  async function copyNext(): Promise<void> {
    for (;;) {
      const item = work[cursor];
      cursor += 1;
      if (!item) return;
      const { error } = await supabase.storage.from(MEDIA_BUCKET).copy(item.from, item.to);
      // A retried job may already have copied this one.
      if (error && !/exist/i.test(error.message)) {
        throw new Error(`Could not copy a page image: ${error.message}`);
      }
      urlMap.set(
        item.url,
        supabase.storage.from(MEDIA_BUCKET).getPublicUrl(item.to).data.publicUrl,
      );
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(IMAGE_COPY_CONCURRENCY, work.length) }, copyNext),
  );

  return { document: rewriteUrls(document, urlMap), urlMap };
}

function rewriteUrls(document: ExtractedDocument, urlMap: Map<string, string>): ExtractedDocument {
  if (urlMap.size === 0) return document;
  return {
    ...document,
    pages: document.pages.map((page) => {
      const hasImage = page.blocks.some((block) => block.image?.storageUrl);
      if (!hasImage) return page;
      // Links appear in the image, the block's markdown and the page's
      // markdown; swapping them in the serialized page catches all three.
      let json = JSON.stringify(page);
      for (const [from, to] of urlMap) json = json.replaceAll(from, to);
      return JSON.parse(json) as typeof page;
    }),
  };
}

/**
 * Copy what the figure finder already learned about the donor's pictures, so
 * the new source doesn't read them all again. Best effort: the finder fills
 * in anything missing on its own.
 */
export async function copySourceFigures(
  supabase: SupabaseClient,
  input: { fromSourceId: string; toSourceId: string },
  urlMap: Map<string, string>,
): Promise<number> {
  if (urlMap.size === 0) return 0;
  let copied = 0;
  for (let from = 0; ; from += FIGURE_BATCH) {
    const { data, error } = await supabase
      .from("source_figures")
      .select("image_url, labels, words, drawing, is_diagram, sample, error, scanned_at")
      .eq("source_id", input.fromSourceId)
      .order("image_url", { ascending: true })
      .range(from, from + FIGURE_BATCH - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as Array<Record<string, unknown> & { image_url: string }>;
    const copies = rows
      .filter((row) => urlMap.has(row.image_url))
      .map((row) => ({ ...row, source_id: input.toSourceId, image_url: urlMap.get(row.image_url)! }));
    if (copies.length > 0) {
      const { error: writeError } = await supabase
        .from("source_figures")
        .upsert(copies, { onConflict: "source_id,image_url" });
      if (writeError) throw new Error(writeError.message);
      copied += copies.length;
    }
    if (rows.length < FIGURE_BATCH) break;
  }
  return copied;
}
