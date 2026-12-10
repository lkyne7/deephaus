import { z } from "zod";
import { fetchPublic } from "@deephaus/anki-export";
import type { DeckAgentToolResult } from "@deephaus/llm";
import { CARD_IMAGE_MIME_TYPES, MAX_CARD_IMAGE_BYTES, cardMediaSnippet } from "@deephaus/shared";
import { imageCredits } from "@/lib/create-agent/credits";
import {
  clip,
  inPool,
  invalid,
  numbersText,
  resolveCards,
  type DeckWorkspace,
  type WorkspaceCard,
} from "@/lib/create-agent/deck-workspace";

/**
 * The assistant's pictures for cards: find_images looks through the deck's
 * sources and Wikimedia Commons, add_images puts one on a card's front or back
 * (or draws one). Pictures are copied into the person's card-media folder, so
 * they keep working offline, in exports and after a source is deleted.
 */

/** A picture the assistant may add, under the short id find_images gave it. */
export type ImageCandidate = {
  id: string;
  kind: "figure" | "wikimedia";
  /** Where to fetch it: the source's stored file, or Commons' resized copy. */
  url: string;
  alt: string;
  /** What the assistant reads to choose. */
  description: string;
  /** Commons' attribution, written under the picture on the card. */
  credit?: { title: string; author: string; license: string; page: string };
};

/** Picture generation, supplied by the route. */
export type CardImageMaker = (prompt: string) => Promise<{ bytes: Uint8Array; mimeType: string; free: boolean }>;

/** Results one find_images call returns. */
const FIND_DEFAULT = 6;
const FIND_MAX = 10;
/** Cards one add_images call changes, and pictures it draws. */
export const ADD_IMAGES_MAX = 10;
/** Pictures one call draws; they're drawn at the same time, so a call takes about as long as one picture. */
const GENERATE_MAX = ADD_IMAGES_MAX;
/** Sources read for figures in one call when none is named. */
const FIGURE_SOURCES_MAX = 12;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
/** Where Commons serves its files and resized copies from. */
const COMMONS_IMAGE_HOSTS = new Set(["upload.wikimedia.org", "thumb.wikimedia.org"]);
/** Wikimedia asks automated clients to name themselves. */
const USER_AGENT = "Dekki/1.0 (flashcard app; https://dekki.ai)";
/** Width Commons resizes a picture to before it goes on a card. */
const COMMONS_WIDTH = 960;
const MEDIA_PREFIX = "/storage/v1/object/public/card-media/";

/** Candidates found this message, per workspace (one per message). */
const found = new WeakMap<DeckWorkspace, Map<string, ImageCandidate>>();
/** Figures read from each source this message. */
const figureCache = new WeakMap<DeckWorkspace, Map<string, Promise<SourceFigure[]>>>();

function candidates(ws: DeckWorkspace): Map<string, ImageCandidate> {
  let map = found.get(ws);
  if (!map) found.set(ws, (map = new Map()));
  return map;
}

// --- Figures in sources ------------------------------------------------------------

export type SourceFigure = {
  src: string;
  alt: string;
  caption: string;
  /** Text just before and after the picture. */
  context: string;
  page: number | null;
  heading: string;
};

type Block =
  | { kind: "image"; src: string; alt: string }
  | { kind: "caption"; text: string }
  | { kind: "heading"; text: string; page: number | null }
  | { kind: "text"; text: string };

type PmNode = { type?: unknown; attrs?: Record<string, unknown> | null; content?: unknown; text?: unknown };

function nodeText(node: PmNode): string {
  if (typeof node.text === "string") return node.text;
  return Array.isArray(node.content) ? (node.content as PmNode[]).map(nodeText).join(node.type === "paragraph" ? "" : " ") : "";
}

/** The document as a flat run of pictures, captions, headings and paragraphs, in reading order. */
function flatten(content: unknown): Block[] {
  const blocks: Block[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const pm = node as PmNode;
    const attrs = pm.attrs ?? {};
    if (pm.type === "image") {
      if (typeof attrs.src === "string" && attrs.src) blocks.push({ kind: "image", src: attrs.src, alt: typeof attrs.alt === "string" ? attrs.alt : "" });
      return;
    }
    if (pm.type === "heading") {
      const page = typeof attrs.sourcePage === "number" ? attrs.sourcePage : null;
      blocks.push({ kind: "heading", text: nodeText(pm).trim(), page });
      return;
    }
    if (pm.type === "paragraph") {
      const text = nodeText(pm).replace(/\s+/g, " ").trim();
      // Images can sit inline in a paragraph (web pages, Word files).
      if (Array.isArray(pm.content)) for (const child of pm.content as PmNode[]) if (child?.type === "image") walk(child);
      if (text) blocks.push(attrs.class === "source-figure-caption" ? { kind: "caption", text } : { kind: "text", text });
      return;
    }
    if (Array.isArray(pm.content)) (pm.content as unknown[]).forEach(walk);
  };
  walk(content);
  return blocks;
}

/** Pictures in a source document with what's around them: caption, nearby text, page and heading. */
export function sourceFigures(content: unknown): SourceFigure[] {
  const blocks = flatten(content);
  const figures: SourceFigure[] = [];
  const seen = new Set<string>();
  let page: number | null = null;
  let heading = "";
  blocks.forEach((block, index) => {
    if (block.kind === "heading") {
      if (block.page !== null) page = block.page;
      else heading = block.text;
      return;
    }
    if (block.kind !== "image" || seen.has(block.src)) return;
    seen.add(block.src);
    const near = (offsets: number[], kind: Block["kind"]) =>
      offsets
        .map((offset) => blocks[index + offset])
        .filter((other): other is Extract<Block, { text: string }> => Boolean(other && other.kind === kind))
        .map((other) => other.text);
    const caption = near([1, -1, 2, -2], "caption")[0] ?? "";
    const before = near([-2, -1], "text").join(" ");
    const after = near([1, 2], "text").join(" ");
    figures.push({
      src: block.src,
      alt: /^extracted figure$/i.test(block.alt.trim()) ? "" : block.alt.trim(),
      caption: clip(caption, 300),
      context: clip(`${before.slice(-220)} … ${after.slice(0, 220)}`.replace(/^ … | … $/g, "").trim(), 460),
      page,
      heading: clip(heading, 80),
    });
  });
  return figures;
}

function words(value: string): string[] {
  return value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2);
}

/** How well a figure matches the request: query words in its caption and alt count most, nearby text less. */
export function figureScore(figure: SourceFigure, query: string): number {
  const wanted = new Set(words(query));
  if (wanted.size === 0) return 0;
  const count = (text: string) => words(text).filter((word) => wanted.has(word)).length;
  return 3 * count(`${figure.caption} ${figure.alt}`) + count(figure.heading) * 2 + count(figure.context);
}

function loadFigures(ws: DeckWorkspace, sourceId: string): Promise<SourceFigure[]> {
  let cache = figureCache.get(ws);
  if (!cache) figureCache.set(ws, (cache = new Map()));
  let loading = cache.get(sourceId);
  if (!loading) {
    loading = (async () => {
      const { data } = await ws.supabase
        .from("sources")
        .select("edited_content")
        .eq("id", sourceId)
        .eq("project_id", ws.deck.deckId)
        .maybeSingle();
      return sourceFigures((data as { edited_content?: unknown } | null)?.edited_content);
    })();
    cache.set(sourceId, loading);
  }
  return loading;
}

async function findFigures(ws: DeckWorkspace, query: string, sourceId: string | undefined, max: number): Promise<ImageCandidate[]> {
  const sources = sourceId ? ws.deck.sources.filter((source) => source.id === sourceId) : ws.deck.sources.slice(0, FIGURE_SOURCES_MAX);
  const lists = await Promise.all(sources.map(async (source) => ({ source, figures: await loadFigures(ws, source.id) })));
  const scored = lists.flatMap(({ source, figures }) =>
    figures.map((figure, order) => ({ source, figure, order, score: figureScore(figure, query) })),
  );
  const picked = scored
    .filter((entry) => entry.score > 0 || (sourceId && !words(query).length))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, max);
  return picked.map(({ source, figure }) => {
    const where = [figure.page ? `page ${figure.page}` : null, figure.heading || null].filter(Boolean).join(", ");
    const said = [figure.caption && `caption “${figure.caption}”`, figure.alt && `alt “${clip(figure.alt, 120)}”`, figure.context && `near: ${figure.context}`]
      .filter(Boolean)
      .join("; ");
    return {
      id: "",
      kind: "figure" as const,
      url: figure.src,
      alt: clip(figure.caption || figure.alt || `Figure from ${source.title}`, 120),
      description: `Figure in “${clip(source.title, 60)}”${where ? ` (${where})` : ""}: ${said || "no caption or nearby text"}`,
    };
  });
}

// --- Wikimedia Commons -------------------------------------------------------------

type CommonsPage = {
  index?: number;
  title?: string;
  imageinfo?: Array<{
    thumburl?: string;
    thumbwidth?: number;
    width?: number;
    mime?: string;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: unknown } | undefined>;
  }>;
};

/** Commons metadata is HTML; this keeps its words. */
export function htmlToText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[a-z/!][^>]*>/gi, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

const COMMONS_MIME = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/svg+xml", "image/tiff"]);

export function commonsCandidates(pages: CommonsPage[], max: number): ImageCandidate[] {
  return [...pages]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((page) => {
      const info = page.imageinfo?.[0];
      if (!info?.thumburl || !info.mime || !COMMONS_MIME.has(info.mime)) return [];
      if ((info.width ?? 0) < 200) return [];
      let host: string;
      try {
        host = new URL(info.thumburl).hostname;
      } catch {
        return [];
      }
      if (!COMMONS_IMAGE_HOSTS.has(host)) return [];
      const meta = info.extmetadata ?? {};
      // Wikipedia's own fair-use files can't be reused on cards.
      if (meta.NonFree?.value && String(meta.NonFree.value).toLowerCase() !== "false") return [];
      const title = (page.title ?? "").replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ");
      const license = htmlToText(meta.LicenseShortName?.value) || "see Wikimedia Commons";
      const author = clip(htmlToText(meta.Artist?.value) || "Unknown author", 80);
      const description = clip(htmlToText(meta.ImageDescription?.value), 240);
      return [
        {
          id: "",
          kind: "wikimedia" as const,
          url: info.thumburl,
          alt: clip(title, 120),
          description: `Wikimedia Commons “${clip(title, 90)}”${description ? `: ${description}` : ""} (${license}, ${author})`,
          credit: { title, author, license, page: info.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title ?? "")}` },
        },
      ];
    })
    .slice(0, max);
}

async function findCommons(query: string, max: number): Promise<ImageCandidate[]> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap|drawing`,
    gsrnamespace: "6",
    gsrlimit: String(Math.min(20, max * 2)),
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: String(COMMONS_WIDTH),
    iiextmetadatafilter: "LicenseShortName|Artist|ImageDescription",
    iiextmetadatalanguage: "en",
  });
  const response = await fetch(`${COMMONS_API}?${params}`, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Wikimedia Commons answered ${response.status}.`);
  const body = (await response.json()) as { query?: { pages?: CommonsPage[] } };
  return commonsCandidates(body.query?.pages ?? [], max);
}

// --- Wikipedia articles' lead pictures ---------------------------------------------

type WikipediaArticle = { index?: number; title?: string; pageimage?: string; description?: string };

/** Articles' lead pictures as candidates, in search order, with the article named in the description. */
export function wikipediaCandidates(articles: WikipediaArticle[], files: CommonsPage[], max: number): ImageCandidate[] {
  const byName = new Map(files.map((file) => [(file.title ?? "").replace(/^File:/, "").replace(/ /g, "_"), file]));
  return [...articles]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((article) => {
      const file = article.pageimage ? byName.get(article.pageimage.replace(/ /g, "_")) : undefined;
      if (!file) return [];
      const [candidate] = commonsCandidates([{ ...file, index: 0 }], 1);
      if (!candidate) return [];
      const about = article.description ? ` (${clip(article.description, 80)})` : "";
      return [{ ...candidate, description: `Lead picture of the Wikipedia article “${clip(article.title ?? "", 80)}”${about}: ${candidate.description.replace(/^Wikimedia Commons /, "")}` }];
    })
    .slice(0, max);
}

async function wikiJson<T>(url: string, params: URLSearchParams): Promise<T> {
  const response = await fetch(`${url}?${params}`, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Wikipedia answered ${response.status}.`);
  return (await response.json()) as T;
}

async function findWikipedia(query: string, max: number): Promise<ImageCandidate[]> {
  const search = await wikiJson<{ query?: { pages?: WikipediaArticle[] } }>(
    WIKIPEDIA_API,
    new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      generator: "search",
      gsrsearch: query,
      gsrlimit: String(Math.min(8, max + 2)),
      prop: "pageimages|description",
      piprop: "name",
      pilicense: "free",
    }),
  );
  const articles = (search.query?.pages ?? []).filter((article) => article.pageimage);
  if (articles.length === 0) return [];
  const files = await wikiJson<{ query?: { pages?: CommonsPage[] } }>(
    WIKIPEDIA_API,
    new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      titles: articles.map((article) => `File:${article.pageimage}`).join("|"),
      prop: "imageinfo",
      iiprop: "url|mime|size|extmetadata",
      iiurlwidth: String(COMMONS_WIDTH),
      iiextmetadatafilter: "LicenseShortName|Artist|ImageDescription|NonFree",
      iiextmetadatalanguage: "en",
    }),
  );
  return wikipediaCandidates(articles, files.query?.pages ?? [], max);
}

// --- find_images -------------------------------------------------------------------

const PLACES = ["sources", "wikipedia", "wikimedia"] as const;
type Place = (typeof PLACES)[number];
const PLACE_NAMES: Record<Place, string> = { sources: "the deck's sources", wikipedia: "Wikipedia", wikimedia: "Wikimedia Commons" };

const findInput = z
  .object({
    query: z.string().trim().min(1).max(200).optional(),
    queries: z.array(z.string().trim().min(1).max(200)).min(1).max(ADD_IMAGES_MAX).optional(),
    from: z.array(z.enum(PLACES)).min(1).max(3).optional(),
    source_id: z.string().optional(),
    max: z.number().int().min(1).max(FIND_MAX).optional(),
  })
  .refine((value) => Boolean(value.query) || (value.queries?.length ?? 0) > 0, "Give a query, or queries (one per card).");

/** Workspaces whose message already looked for pictures, so drawing is allowed for what wasn't found. */
const searched = new WeakSet<DeckWorkspace>();

/** Whether the person asked for drawn or AI-made pictures in this message. */
export function askedToDraw(message: string): boolean {
  return /\b(draw|draws|drawn|drawing|drawings|sketch\w*|illustrat\w*|generat\w*|paint\w*|cartoons?|ai[- ]?(images?|pictures?|art|generated)|(make|create|design) (an? |some |new |your own )?(images?|pictures?|art))\b/i.test(message);
}

async function searchOne(ws: DeckWorkspace, query: string, from: Set<Place>, sourceId: string | undefined, max: number, problems: Set<string>) {
  const attempt = (place: Place, run: () => Promise<ImageCandidate[]>) =>
    from.has(place)
      ? run().catch((error: unknown) => {
          problems.add(place === "sources" ? "couldn't read the sources' figures" : error instanceof Error ? clip(error.message, 100) : `${PLACE_NAMES[place]} didn't answer`);
          return [] as ImageCandidate[];
        })
      : Promise.resolve([] as ImageCandidate[]);
  const [figures, wikipedia, commons] = await Promise.all([
    ws.deck.sources.length > 0 ? attempt("sources", () => findFigures(ws, query, sourceId, max)) : Promise.resolve([] as ImageCandidate[]),
    attempt("wikipedia", () => findWikipedia(query, Math.max(1, Math.ceil(max / 2)))),
    attempt("wikimedia", () => findCommons(query, max)),
  ]);
  // The same file can come back from Wikipedia and Commons; keep the first.
  const seen = new Set<string>();
  return [...figures, ...wikipedia, ...commons].filter((candidate) => !seen.has(candidate.url) && (seen.add(candidate.url), true)).slice(0, max + 2);
}

export async function findImages(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = findInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { source_id: sourceId } = parsed.data;
  if (sourceId && !ws.titles.has(sourceId)) return { content: `No source ${sourceId} in this deck.`, isError: true };
  const queries = [...new Set([...(parsed.data.queries ?? []), ...(parsed.data.query ? [parsed.data.query] : [])])].slice(0, ADD_IMAGES_MAX);
  const from = new Set<Place>(parsed.data.from ?? (sourceId ? ["sources"] : PLACES));
  const max = parsed.data.max ?? (queries.length > 1 ? 3 : FIND_DEFAULT);
  const problems = new Set<string>();
  const results = await Promise.all(queries.map((query) => searchOne(ws, query, from, sourceId, max, problems)));
  searched.add(ws);
  const map = candidates(ws);
  const where = [...from].map((place) => PLACE_NAMES[place]).join(", ");
  const lines: string[] = [];
  let total = 0;
  results.forEach((found, index) => {
    const query = queries[index]!;
    if (found.length === 0) {
      lines.push(`“${query}”: nothing found in ${where}.`);
      return;
    }
    lines.push(`“${query}”:`);
    for (const candidate of found) {
      const id = `${candidate.kind === "figure" ? "f" : "w"}${map.size + 1}`;
      map.set(id, { ...candidate, id });
      lines.push(`[${id}] ${candidate.description}`);
      total += 1;
    }
  });
  return {
    content: [
      total > 0 ? "Pictures found (ids work with add_images for the rest of this message):" : `No pictures found in ${where}.`,
      ...lines,
      problems.size ? `Not searched: ${[...problems].join("; ")}.` : null,
      total > 0
        ? "Pick only a picture whose description plainly shows what the card is about. For a card with no fitting picture, search again with other words (the specific name, event or structure); draw one with add_images generate only if that finds nothing either, and tell the person which cards got drawn pictures."
        : "Try other words (the specific name, event or structure). If that finds nothing either, you may draw pictures with add_images generate, and say they're drawn.",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

// --- add_images --------------------------------------------------------------------

const addItem = z
  .object({
    id: z.string().min(1).optional(),
    number: z.number().int().positive().optional(),
    side: z.enum(["front", "back"]).optional(),
    image: z.string().trim().min(1).max(10).optional(),
    generate: z.string().trim().min(3).max(1000).optional(),
    alt: z.string().trim().max(120).optional(),
    replace: z.boolean().optional(),
  })
  .refine((item) => Boolean(item.id) !== (item.number !== undefined), "Give each item a card id or a card number.")
  .refine((item) => Boolean(item.image) !== Boolean(item.generate), "Give each item either an image id from find_images or a generate description.");

const addInput = z.object({ items: z.array(addItem).min(1).max(ADD_IMAGES_MAX) });

type Field = "front" | "back" | "cloze_text" | "extra";

/** The field a side means: a cloze card's front is its text, its back the extra. */
export function imageField(card: Pick<WorkspaceCard, "type">, side: "front" | "back"): Field {
  if (card.type === "cloze") return side === "front" ? "cloze_text" : "extra";
  return side;
}

const CREDIT_LINE = /\n*^\*Image: .*\*$/gm;
const MARKDOWN_IMAGE = /\n*!\[[^\]]*\]\([^)]+\)/g;
const HTML_IMAGE = /\n*<img[^>]*>/gi;

/** A field with its pictures (and their credit lines) taken out. */
export function withoutImages(value: string): string {
  return value.replace(MARKDOWN_IMAGE, "").replace(HTML_IMAGE, "").replace(CREDIT_LINE, "").trim();
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\[\]()*_`])/g, "\\$1");
}

/** The attribution line Commons' licences ask for, in italics under the picture. */
export function creditLine(credit: NonNullable<ImageCandidate["credit"]>): string {
  // Written the way the card editor writes italics around a link, so opening the card doesn't re-save it.
  return `*Image: *[*${escapeMarkdown(clip(credit.title, 80))}*](${credit.page})* · ${escapeMarkdown(credit.author)} · ${escapeMarkdown(credit.license)}*`;
}

/** Alt text without the characters that would end the Markdown image early. */
function cleanAlt(value: string): string {
  return clip(value.replace(/[[\]\n\r]+/g, " ").replace(/\s+/g, " ").trim(), 120) || "image";
}

const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** The storage path of a picture in the person's own card-media folder, or null for anything else. */
export function ownedMediaPath(url: string, userId: string, supabaseUrl: string): string | null {
  let parsed: URL;
  let origin: URL;
  try {
    parsed = new URL(url);
    origin = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (parsed.origin !== origin.origin || !parsed.pathname.startsWith(MEDIA_PREFIX)) return null;
  const path = decodeURIComponent(parsed.pathname.slice(MEDIA_PREFIX.length));
  return path.startsWith(`${userId}/`) && !path.includes("..") ? path : null;
}

async function download(url: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "image/*" },
    redirect: "error",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`couldn't download the picture (${response.status})`);
  const mimeType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!(CARD_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType)) throw new Error(`the picture is ${mimeType || "an unknown type"}`);
  if (Number(response.headers.get("content-length") ?? 0) > MAX_CARD_IMAGE_BYTES) throw new Error("the picture is over 5 MB");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_CARD_IMAGE_BYTES) throw new Error("the picture is over 5 MB");
  return { bytes, mimeType };
}

/** Puts a picture in the person's folder for this card and returns its public URL. */
async function store(ws: DeckWorkspace, cardId: string, source: { bytes: Uint8Array; mimeType: string } | { copyFrom: string; mimeType: string }): Promise<string> {
  const bucket = ws.supabase.storage.from("card-media");
  const extension = EXTENSIONS[source.mimeType] ?? "png";
  const path = `${ws.userId}/${cardId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-image.${extension}`;
  if ("copyFrom" in source) {
    const { error } = await bucket.copy(source.copyFrom, path);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await bucket.upload(path, source.bytes, { contentType: source.mimeType, upsert: false, cacheControl: "31536000" });
    if (error) throw new Error(error.message);
  }
  return bucket.getPublicUrl(path).data.publicUrl;
}

function mimeFromPath(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" }[extension] ?? "";
}

/** A found picture, copied into the card's folder: a source's own file is copied in storage, anything else downloaded. */
async function storeCandidate(ws: DeckWorkspace, cardId: string, candidate: ImageCandidate): Promise<string> {
  const owned = ws.userId ? ownedMediaPath(candidate.url, ws.userId, process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") : null;
  if (owned && mimeFromPath(owned)) {
    try {
      return await store(ws, cardId, { copyFrom: owned, mimeType: mimeFromPath(owned) });
    } catch {
      // Fall through to a download (an older file under another name, say).
    }
  }
  if (owned) return store(ws, cardId, await download(candidate.url));
  if (candidate.kind === "wikimedia") {
    if (!COMMONS_IMAGE_HOSTS.has(new URL(candidate.url).hostname)) throw new Error("not a Wikimedia picture");
    return store(ws, cardId, await download(candidate.url));
  }
  // A saved web page's own picture link: fetched only from a public address.
  return store(ws, cardId, await downloadPublic(candidate.url));
}

/** Any outside link, through the fetch that refuses private and local addresses. */
async function downloadPublic(url: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const response = await fetchPublic(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  try {
    if (response.status < 200 || response.status >= 300) throw new Error(`couldn't download the picture (${response.status})`);
    const mimeType = response.contentType.split(";")[0]!.trim().toLowerCase();
    if (!(CARD_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType)) throw new Error(`the picture is ${mimeType || "an unknown type"}`);
    if (response.contentLength > MAX_CARD_IMAGE_BYTES) throw new Error("the picture is over 5 MB");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_CARD_IMAGE_BYTES) throw new Error("the picture is over 5 MB");
      chunks.push(chunk);
    }
    return { bytes: new Uint8Array(Buffer.concat(chunks)), mimeType };
  } finally {
    response.cancel();
  }
}

type Job = {
  card: WorkspaceCard;
  field: Field;
  side: "front" | "back";
  candidate?: ImageCandidate;
  generate?: string;
  alt?: string;
  replace: boolean;
};

export async function addImages(ws: DeckWorkspace, input: unknown, makeImage?: CardImageMaker): Promise<DeckAgentToolResult> {
  const parsed = addInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.userId) return { content: "That isn't available right now.", isError: true };
  const map = candidates(ws);
  const skipped: string[] = [];
  const jobs: Job[] = [];
  for (const item of parsed.data.items) {
    const { found: cards, missing } = resolveCards(ws.deck.cards, item.id ? { ids: [item.id] } : { numbers: [item.number!] });
    const card = cards[0];
    if (!card) {
      skipped.push(`no card ${missing[0] ?? item.id ?? item.number}`);
      continue;
    }
    if (card.type === "image-occlusion") {
      skipped.push(`card ${card.number} is a picture card already`);
      continue;
    }
    const candidate = item.image ? map.get(item.image) : undefined;
    if (item.image && !candidate) {
      skipped.push(`no picture ${item.image} from find_images this message`);
      continue;
    }
    const side = item.side ?? "back";
    jobs.push({ card, field: imageField(card, side), side, candidate, generate: item.generate, alt: item.alt, replace: Boolean(item.replace) });
  }
  const drawing = jobs.filter((job) => job.generate);
  if (drawing.length > GENERATE_MAX) {
    return { content: `That's ${drawing.length} pictures to draw; draw at most ${GENERATE_MAX} per call.`, isError: true };
  }
  if (drawing.length > 0 && !makeImage) return { content: "Drawing pictures isn't available right now; use find_images instead.", isError: true };
  if (drawing.length > 0 && !searched.has(ws) && !askedToDraw(ws.message)) {
    return {
      content: "Look for real pictures first: call find_images with a query for each of these cards (Wikipedia, Wikimedia Commons and the deck's sources). Draw only for cards where nothing found shows the subject, or when the person asks for drawn pictures.",
      isError: true,
    };
  }
  if (jobs.length === 0) return { content: `No pictures added: ${skipped.join("; ")}.`, isError: true };

  const held = imageCredits(drawing.length);
  const charge = held > 0 ? await ws.hold(held, "image") : null;
  if (charge && !("settle" in charge)) return charge;
  let drawn = 0;
  const problems: string[] = [];
  try {
    const stored = await inPool(jobs, ADD_IMAGES_MAX, async (job) => {
      try {
        let url: string;
        let alt: string;
        if (job.generate) {
          const image = await makeImage!(job.generate);
          if (!(CARD_IMAGE_MIME_TYPES as readonly string[]).includes(image.mimeType)) throw new Error("the image model returned an unusable file");
          if (image.bytes.byteLength > MAX_CARD_IMAGE_BYTES) throw new Error("the drawn picture is over 5 MB");
          url = await store(ws, job.card.id, image);
          if (!image.free) drawn += 1;
          alt = job.alt || job.generate;
        } else {
          url = await storeCandidate(ws, job.card.id, job.candidate!);
          alt = job.alt || job.candidate!.alt;
        }
        return { job, url, alt };
      } catch (error) {
        problems.push(`card ${job.card.number}: ${error instanceof Error ? clip(error.message, 120) : "couldn't add the picture"}`);
        return null;
      }
    });

    // Several pictures for one card become one change, so Undo takes them back together.
    const updates = new Map<string, { card: WorkspaceCard; update: Record<string, string> }>();
    const placed = new Map<string, Set<"front" | "back">>();
    for (const entry of stored) {
      if (!entry) continue;
      const { job, url, alt } = entry;
      const pending = updates.get(job.card.id) ?? { card: job.card, update: {} };
      const current = pending.update[job.field] ?? job.card[job.field] ?? "";
      const base = job.replace && !(placed.get(job.card.id)?.has(job.side)) ? withoutImages(current) : current.trim();
      const credit = job.candidate?.credit ? `\n\n${creditLine(job.candidate.credit)}` : "";
      pending.update[job.field] = `${base}${cardMediaSnippet(url, cleanAlt(alt))}${credit}`.replace(/^\n+/, "");
      updates.set(job.card.id, pending);
      placed.set(job.card.id, new Set([...(placed.get(job.card.id) ?? []), job.side]));
    }
    const saved = await ws.save([...updates.values()], problems);
    const charged = imageCredits(drawn);
    if (charge) await (charged > 0 ? charge.settle(Math.min(held, charged)) : charge.release());
    ws.writerCredits += Math.min(held, charged);
    if (charged > 0) for (const card of saved) ws.writerIds.add(card.id);
    const savedIds = new Set(saved.map((card) => card.id));
    const sides = (side: "front" | "back") =>
      saved.filter((card) => placed.get(card.id)?.has(side));
    const fronts = sides("front");
    const backs = sides("back");
    const credited = stored.some((entry) => entry && savedIds.has(entry.job.card.id) && entry.job.candidate?.credit);
    return {
      content: [
        fronts.length ? `Added a picture to the front of ${fronts.length === 1 ? "card" : "cards"} ${numbersText(fronts)}.` : null,
        backs.length ? `Added a picture to the back of ${backs.length === 1 ? "card" : "cards"} ${numbersText(backs)}.` : null,
        credited ? "Wikimedia pictures carry their credit line under the picture, as their licence asks." : null,
        saved.length ? "The person can press Undo to take them off." : null,
        skipped.length ? `Skipped: ${skipped.join("; ")}.` : null,
        problems.length ? `Failed: ${problems.slice(0, 5).join("; ")}.` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      isError: saved.length === 0,
    };
  } catch (error) {
    if (charge) await charge.release();
    throw error;
  }
}
