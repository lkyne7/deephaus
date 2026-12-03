import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanVideoTitle } from "@/lib/create-agent/web-links";
import type { AddedSourceResult } from "@/lib/create-agent/workspace-tools";
import { WebsiteFetchError, fetchAndExtractWebsite, normalizeWebsiteUrl } from "@/lib/websites/fetch-and-extract";
import { normalizeYouTubeUrl } from "@/lib/youtube/parse";
import { fetchYouTubeTranscript } from "@/lib/youtube/transcript";

type SourceRow = { id: string; title: string | null };

function words(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Save a web page or YouTube video into a deck as a source, for the card
 * assistant: the same rows the composer's Website and YouTube options make. A
 * page the deck already has is returned as it is instead of being added twice.
 * `title` is the name the search result gave, used where the page has none.
 */
export async function addWebSource(
  supabase: SupabaseClient,
  options: { deckId: string; url: string; title?: string },
): Promise<AddedSourceResult> {
  const { deckId } = options;
  const existing = async (column: "external_url" | "storage_path", value: string, type: "website" | "youtube") => {
    const { data } = await supabase
      .from("sources")
      .select("id, title")
      .eq("project_id", deckId)
      .eq("type", type)
      .eq(column, value)
      .limit(1)
      .maybeSingle();
    return data as SourceRow | null;
  };

  const videoUrl = normalizeYouTubeUrl(options.url);
  if (videoUrl && /(^|\.)(youtube\.com|youtu\.be)$/i.test(hostOf(options.url))) {
    const already = await existing("storage_path", videoUrl, "youtube");
    if (already) {
      const title = already.title?.trim() || cleanVideoTitle(options.title ?? "") || "YouTube video";
      return { ok: true, existing: true, id: already.id, title, type: "youtube", url: videoUrl, words: 0 };
    }
    let transcript: Awaited<ReturnType<typeof fetchYouTubeTranscript>>;
    try {
      transcript = await fetchYouTubeTranscript(videoUrl);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "That video's captions couldn't be read." };
    }
    // A pasted link comes with no name, so ask YouTube for the video's.
    const fallbackTitle = cleanVideoTitle(options.title ?? "") || (await videoTitle(videoUrl)) || "YouTube video";
    const { data, error } = await supabase
      .from("sources")
      .insert({
        project_id: deckId,
        type: "youtube",
        title: fallbackTitle.slice(0, 240),
        raw_text: transcript.text,
        storage_path: videoUrl,
        page_count: transcript.segmentCount,
      })
      .select("id, title")
      .single();
    if (error || !data) return { ok: false, message: "The video couldn't be saved." };
    return { ok: true, id: (data as SourceRow).id, title: fallbackTitle, type: "youtube", url: videoUrl, words: words(transcript.text) };
  }

  try {
    const requested = normalizeWebsiteUrl(options.url).toString();
    const before = await existing("external_url", requested, "website");
    if (before) return { ok: true, existing: true, id: before.id, title: before.title?.trim() || options.title || requested, type: "website", url: requested, words: 0 };

    const extracted = await fetchAndExtractWebsite(requested);
    const already = extracted.canonicalUrl === requested ? null : await existing("external_url", extracted.canonicalUrl, "website");
    if (already) return { ok: true, existing: true, id: already.id, title: already.title?.trim() || extracted.title, type: "website", url: extracted.canonicalUrl, words: 0 };

    const { data, error } = await supabase
      .from("sources")
      .insert({
        project_id: deckId,
        type: "website",
        title: extracted.title,
        raw_text: extracted.rawText,
        external_url: extracted.canonicalUrl,
        edited_content: extracted.doc,
        content_edited_at: new Date().toISOString(),
      })
      .select("id, title")
      .single();
    if (error || !data) return { ok: false, message: "The page couldn't be saved." };
    return { ok: true, id: (data as SourceRow).id, title: extracted.title, type: "website", url: extracted.canonicalUrl, words: words(extracted.rawText) };
  } catch (error) {
    if (error instanceof WebsiteFetchError) return { ok: false, message: error.message };
    console.error("[deck-agent add_source] failed", error instanceof Error ? error.message : error);
    return { ok: false, message: "That page couldn't be read." };
  }
}

/** A video's title from YouTube's own embed lookup, or "" when it can't be had quickly. */
async function videoTitle(videoUrl: string): Promise<string> {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(videoUrl)}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return "";
    const body = (await res.json()) as { title?: unknown };
    return typeof body.title === "string" ? body.title.trim().slice(0, 240) : "";
  } catch {
    return "";
  }
}

function hostOf(raw: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`).hostname;
  } catch {
    return "";
  }
}
