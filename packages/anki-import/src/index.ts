import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import {
  rewriteMediaRefs,
  extractMediaFilenames,
  type ImportedCard,
  type ImportedDeck,
  type ParsedApkg,
} from "@deephaus/apkg";
import {
  DEFAULT_DESIRED_RETENTION,
  DEFAULT_NEW_CARDS_PER_DAY,
  buildOcclusionCardFront,
  parseGenerationSettings,
  type ImageOcclusionData,
} from "@deephaus/shared";
import {
  convertToFsrs7Memory,
  isCompleteHistory,
  parseStoredWeights,
  replayMemory,
} from "@deephaus/scheduling";

export interface AnkiImportResult {
  decks: Array<{ id: string; name: string; cardCount: number }>;
  cardsImported: number;
  scheduledImported: number;
  suspendedImported: number;
  reviewLogsImported: number;
  mediaImported: number;
  /** Media left out because the package lacks the file, its type is unsupported, or the bucket rejected it. */
  mediaSkipped: number;
  /** Media that could not be uploaded after every retry (network or server trouble). Their cards import without them. */
  mediaFailed: number;
  fsrsPresetsApplied: number;
  /** Anki Image Occlusion notes imported as image-occlusion cards. */
  occlusionCardsImported: number;
  /** Image Occlusion notes left out because their image (or every shape) could not be imported. */
  occlusionCardsSkipped: number;
  /** Occlusion shapes left out because their group is above C9. */
  occlusionShapesSkipped: number;
  /** Cloze deletions numbered above c9: their text is imported, but they make no study card. */
  clozeOrdinalsSkipped: number;
}

/** Reads one media file's bytes by Anki filename, or null when unavailable. */
export type MediaReader = (filename: string) => Promise<Uint8Array | null>;

export type AnkiImportPhase = "media" | "decks";

export interface AnkiImportOptions {
  /** Merge every Anki deck into one new deck with this name. */
  deckNameOverride?: string;
  /**
   * Import per-card scheduling state, review history and the deck's FSRS
   * preset. When false, cards come in as fresh "new" cards with default
   * scheduling.
   */
  importScheduling?: boolean;
  /**
   * Lazy media reader for large packages. When omitted, falls back to the
   * in-memory {@link ParsedApkg.media} map (small/eager imports).
   */
  mediaReader?: MediaReader;
  /** Coarse progress reporting (0-100) for durable job tracking. */
  onProgress?: (progress: number, phase: AnkiImportPhase) => void | Promise<void>;
  /** How many media files upload at once. Defaults to {@link DEFAULT_MEDIA_UPLOAD_CONCURRENCY}. */
  mediaUploadConcurrency?: number;
  /** First wait before a failed upload is tried again; it doubles each try. Defaults to 500 ms. */
  mediaUploadRetryMs?: number;
  /** First wait before a failed database write is tried again; it doubles each try. Defaults to 500 ms. */
  writeRetryMs?: number;
  /**
   * Stops the import between media files and card batches (a worker shutting
   * down). The decks and media created so far are removed and
   * {@link ImportAbortedError} is thrown.
   */
  signal?: AbortSignal;
}

/** Thrown when {@link AnkiImportOptions.signal} stops an import partway. */
export class ImportAbortedError extends Error {
  constructor() {
    super("The import was stopped before it finished.");
    this.name = "ImportAbortedError";
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ImportAbortedError();
}

/** Storage removes at most this many paths per call. */
const STORAGE_REMOVE_CHUNK = 1000;

/**
 * Best-effort removal of the media a failed or stopped import uploaded. Each
 * import writes to fresh paths, so nothing else points at them.
 */
async function removeMedia(supabase: SupabaseClient, paths: string[]): Promise<void> {
  for (const batch of chunk(paths, STORAGE_REMOVE_CHUNK)) {
    try {
      const { error } = await supabase.storage.from("card-media").remove(batch);
      if (error) console.error("[anki-import] could not remove uploaded media", error.message);
    } catch (error) {
      console.error("[anki-import] could not remove uploaded media", error);
    }
  }
}

const MEDIA_CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  webm: "audio/webm",
};

/**
 * Cards per request. Each row carries the card's text and tags (about 3 KB on
 * AnKing) and runs the per-row account check, and the API cancels a statement
 * after 8 seconds: 500 at a time took 2.5 s on a good day, and one stall in
 * the database sank a 27-minute production import.
 */
const CARD_INSERT_CHUNK = 200;
/** Schedule and review-log rows per request (small rows). */
const REVIEW_INSERT_CHUNK = 500;
/** Tries per write, waiting 0.5 s, 1 s, 2 s then 4 s between them. */
const WRITE_ATTEMPTS = 5;
const WRITE_RETRY_MS = 500;
const WRITE_RETRY_MAX_MS = 8000;
/** A write that timed out is split in half and tried again, down to this many rows. */
const WRITE_MIN_CHUNK = 25;
/** Cards deleted per request when a failed import is cleaned up. */
const CLEANUP_CARD_CHUNK = 100;
const CLEANUP_CONCURRENCY = 4;

type WriteError = { message?: string; code?: string | null; status?: number } | null | undefined;

/** Postgres cancelled the statement: it ran past the statement or lock time limit. */
function isWriteTimeout(error: WriteError): boolean {
  if (!error) return false;
  return (
    error.code === "57014" ||
    error.code === "55P03" ||
    /statement timeout|lock timeout|canceling statement/i.test(error.message ?? "")
  );
}

/**
 * True when the same write may pass on another try: a timeout, a deadlock, the
 * database or gateway being briefly unavailable, or a request that never got
 * an answer. A constraint or permission error is not.
 */
function isRetryableWriteError(error: WriteError): boolean {
  if (!error) return false;
  if (isWriteTimeout(error)) return true;
  const code = error.code ?? "";
  if (code === "40P01" || code.startsWith("08") || code.startsWith("53") || code.startsWith("57P")) return true;
  if (error.status === 429 || (error.status != null && error.status >= 502 && error.status <= 504)) return true;
  // No database code: the request did not reach PostgREST or its reply was lost.
  return !code && /fetch failed|network|socket|econn|etimedout|timed? ?out|terminated|bad gateway|gateway time-?out|service unavailable/i.test(error.message ?? "");
}

interface WriteContext {
  signal?: AbortSignal;
  retryMs: number;
}

/**
 * Insert `rows`, getting through a timeout or a dropped connection. Every row
 * carries its own id (or natural key, `onConflict`), so after a failed try the
 * rows are sent again as "insert unless already there": a try whose reply was
 * lost cannot leave duplicates. A try that timed out is split in half, since
 * the time limit is per statement.
 */
async function writeRows(
  supabase: SupabaseClient,
  table: string,
  rows: Array<Record<string, unknown>>,
  onConflict: string,
  context: WriteContext,
  resend = false,
): Promise<void> {
  if (rows.length === 0) return;
  for (let attempt = 1; ; attempt += 1) {
    throwIfAborted(context.signal);
    let error: WriteError;
    try {
      const response = resend
        ? await supabase.from(table).upsert(rows, { onConflict, ignoreDuplicates: true })
        : await supabase.from(table).insert(rows);
      error = response.error;
    } catch (thrown) {
      error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
    }
    if (!error) return;
    if (!isRetryableWriteError(error) || attempt >= WRITE_ATTEMPTS) {
      throw new Error(error.message || `Failed to write ${table}`);
    }
    resend = true;
    if (isWriteTimeout(error) && rows.length > WRITE_MIN_CHUNK) {
      const half = Math.ceil(rows.length / 2);
      await writeRows(supabase, table, rows.slice(0, half), onConflict, context, true);
      await writeRows(supabase, table, rows.slice(half), onConflict, context, true);
      return;
    }
    await sleep(Math.min(context.retryMs * 2 ** (attempt - 1), WRITE_RETRY_MAX_MS));
  }
}

/**
 * Delete the decks a failed import created. One `delete from projects`
 * cascades through every card, schedule and review log in a single statement,
 * which ran past the 8-second limit on a 17,000-card partial deck and left it
 * behind. The cards go first, a few hundred at a time, then the decks.
 */
async function removePartialDecks(
  supabase: SupabaseClient,
  userId: string,
  deckIds: string[],
  cardIds: string[],
): Promise<void> {
  const deleteCards = async (ids: string[]): Promise<void> => {
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
      let error: WriteError;
      try {
        ({ error } = await supabase.from("cards").delete().in("id", ids));
      } catch (thrown) {
        error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
      }
      if (!error) return;
      if (isWriteTimeout(error) && ids.length > 10) {
        const half = Math.ceil(ids.length / 2);
        await deleteCards(ids.slice(0, half));
        await deleteCards(ids.slice(half));
        return;
      }
      if (!isRetryableWriteError(error) || attempt === WRITE_ATTEMPTS) {
        console.error("[anki-import] could not remove partial cards", error.message);
        return;
      }
      await sleep(Math.min(WRITE_RETRY_MS * 2 ** (attempt - 1), WRITE_RETRY_MAX_MS));
    }
  };

  const batches = chunk(cardIds, CLEANUP_CARD_CHUNK);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CLEANUP_CONCURRENCY, batches.length) }, async () => {
      while (next < batches.length) {
        const batch = batches[next]!;
        next += 1;
        await deleteCards(batch);
      }
    }),
  );

  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    let error: WriteError;
    try {
      ({ error } = await supabase.from("projects").delete().eq("user_id", userId).in("id", deckIds));
    } catch (thrown) {
      error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
    }
    if (!error) return;
    if (!isRetryableWriteError(error) || attempt === WRITE_ATTEMPTS) {
      console.error("[anki-import] could not remove partial decks", error.message);
      return;
    }
    await sleep(Math.min(WRITE_RETRY_MS * 2 ** (attempt - 1), WRITE_RETRY_MAX_MS));
  }
}

/**
 * Media files uploaded at once. One at a time, a package with tens of
 * thousands of images spends hours here (about 200 ms a file).
 */
export const DEFAULT_MEDIA_UPLOAD_CONCURRENCY = 16;
const MAX_MEDIA_UPLOAD_CONCURRENCY = 64;
/**
 * Tries per file in one round, waiting 0.5 s, 1 s, 2 s, 4 s then 8 s between
 * them (about 15 s in all). A real AnKing import lost 38 images to a network
 * blip of a few seconds when a round was three tries inside 1.5 s.
 */
const MEDIA_UPLOAD_ATTEMPTS = 6;
const MEDIA_UPLOAD_RETRY_MS = 500;
const MEDIA_UPLOAD_RETRY_MAX_MS = 8000;
/** Files that still failed get this many further rounds once the rest are done. */
const MEDIA_UPLOAD_EXTRA_ROUNDS = 2;
/** Media progress is written at most this often, however many files finish. */
const MEDIA_PROGRESS_INTERVAL_MS = 2000;

/** Media upload occupies this slice of the 0-100 progress range. */
const MEDIA_PROGRESS_START = 12;
const MEDIA_PROGRESS_END = 55;
const DECKS_PROGRESS_END = 98;

function contentTypeFor(filename: string): string | null {
  const ext = filename.split(".").pop()?.toLowerCase();
  return ext ? MEDIA_CONTENT_TYPES[ext] ?? null : null;
}

function safeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "image";
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Filenames actually referenced by any card field across all decks. */
function referencedMedia(decks: ImportedDeck[]): Set<string> {
  const refs = new Set<string>();
  for (const deck of decks) {
    for (const card of deck.cards) {
      for (const name of extractMediaFilenames(card.front, card.back, card.clozeText, card.extra)) {
        refs.add(name);
      }
      if (card.occlusion) refs.add(card.occlusion.imageFilename);
    }
  }
  return refs;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The codes on a Storage error. Storage reports its own code in `statusCode`
 * and does not always repeat it as the HTTP status, so both are read.
 */
function uploadErrorCodes(error: unknown): number[] {
  const fields = error as { status?: unknown; statusCode?: unknown } | null;
  return [Number(fields?.status), Number(fields?.statusCode)].filter((code) => Number.isFinite(code) && code > 0);
}

/**
 * True when trying again cannot help: the bucket turned the file down (too
 * large, type not allowed, bad name). Server errors, rate limits and network
 * failures are worth another try.
 */
function isPermanentUploadError(error: unknown): boolean {
  const codes = uploadErrorCodes(error);
  if (codes.length === 0) return false;
  return !codes.some((code) => code >= 500 || code === 408 || code === 429);
}

function isDuplicateUploadError(error: unknown): boolean {
  return uploadErrorCodes(error).includes(409);
}

type MediaUploadOutcome =
  | { status: "uploaded"; url: string }
  /** The bucket will not take this file; trying again cannot help. */
  | { status: "rejected" }
  /** Every try hit a failure that could have passed. */
  | { status: "failed" };

/**
 * Upload one media file to `storagePath`. A failure that could pass (rate
 * limit, server error, dropped connection) is tried again with a growing wait.
 */
async function uploadMediaFile(
  supabase: SupabaseClient,
  storagePath: string,
  bytes: Uint8Array,
  contentType: string,
  retryMs: number,
  /** True when an earlier round already tried this path, so the file may be there. */
  triedBefore: boolean,
): Promise<MediaUploadOutcome> {
  const bucket = supabase.storage.from("card-media");

  for (let attempt = 1; attempt <= MEDIA_UPLOAD_ATTEMPTS; attempt += 1) {
    const lastAttempt = attempt === MEDIA_UPLOAD_ATTEMPTS;
    try {
      const { error } = await bucket.upload(storagePath, bytes, {
        contentType,
        upsert: false,
        // Each import writes to fresh paths that never change — cache aggressively
        // so images load instantly on repeat views instead of refetching every hour.
        cacheControl: "31536000",
      });
      // "Already exists" on a retry means an earlier try landed though its
      // reply never arrived.
      if (!error || ((attempt > 1 || triedBefore) && isDuplicateUploadError(error))) {
        return { status: "uploaded", url: bucket.getPublicUrl(storagePath).data.publicUrl };
      }
      if (isPermanentUploadError(error)) return { status: "rejected" };
    } catch (error) {
      if (lastAttempt) throw error;
    }
    if (!lastAttempt) await sleep(Math.min(retryMs * 2 ** (attempt - 1), MEDIA_UPLOAD_RETRY_MAX_MS));
  }
  return { status: "failed" };
}

/**
 * Upload referenced image and audio media to the public card-media bucket and
 * return a filename -> hosted URL map. Several files upload at once. A file
 * the package lacks, of an unsupported type, or that the bucket rejects is
 * skipped; one whose upload keeps failing is tried again after the rest and
 * counted as failed if it still will not go. Cards import either way, and a
 * reference with no hosted file is dropped on rewrite. Every stored path is
 * pushed to `created` as it lands, so a failed import can remove it.
 */
async function uploadMedia(
  supabase: SupabaseClient,
  userId: string,
  parsed: ParsedApkg,
  options: AnkiImportOptions,
  created: string[],
): Promise<{ map: Map<string, string>; imported: number; skipped: number; failed: number }> {
  const refs = [...referencedMedia(parsed.decks)];
  const map = new Map<string, string>();
  let imported = 0;
  let skipped = 0;
  let processed = 0;
  let failure: { error: unknown } | null = null;
  let lastProgressAt = Date.now();
  const retryMs = Math.max(0, options.mediaUploadRetryMs ?? MEDIA_UPLOAD_RETRY_MS);
  /** One storage path per file for the whole import, so a later round finds an upload that did land. */
  const storagePaths = new Map<string, string>();
  const pathFor = (filename: string) => {
    let path = storagePaths.get(filename);
    if (!path) {
      path = `${userId}/anki/${randomUUID()}-${safeFileName(filename)}`;
      storagePaths.set(filename, path);
    }
    return path;
  };

  const reportProgress = async () => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (now - lastProgressAt < MEDIA_PROGRESS_INTERVAL_MS) return;
    // Claimed before awaiting, so one uploader reports per interval.
    lastProgressAt = now;
    const frac = processed / refs.length;
    await options.onProgress(
      Math.round(MEDIA_PROGRESS_START + frac * (MEDIA_PROGRESS_END - MEDIA_PROGRESS_START)),
      "media",
    );
  };

  const requested = Math.floor(options.mediaUploadConcurrency ?? DEFAULT_MEDIA_UPLOAD_CONCURRENCY);
  const limit = Math.max(1, Math.min(MAX_MEDIA_UPLOAD_CONCURRENCY, requested || 1));

  /** Upload `filenames` several at once; returns the ones whose upload kept failing. */
  const uploadRound = async (filenames: string[], firstRound: boolean): Promise<string[]> => {
    const stillFailing: string[] = [];
    let next = 0;
    const uploadNext = async () => {
      while (!failure && next < filenames.length) {
        const filename = filenames[next]!;
        next += 1;
        try {
          throwIfAborted(options.signal);
          const bytes = options.mediaReader
            ? await options.mediaReader(filename)
            : parsed.media.get(filename) ?? null;
          const contentType = contentTypeFor(filename);
          const outcome: MediaUploadOutcome = bytes && contentType
            ? await uploadMediaFile(supabase, pathFor(filename), bytes, contentType, retryMs, !firstRound)
            : { status: "rejected" };
          if (outcome.status === "uploaded") {
            map.set(filename, outcome.url);
            created.push(pathFor(filename));
            imported += 1;
          } else if (outcome.status === "rejected") {
            skipped += 1;
          } else {
            stillFailing.push(filename);
          }
          if (firstRound) processed += 1;
          // Later rounds change no count, but the write shows the job is alive.
          await reportProgress();
        } catch (error) {
          // Stop the other uploaders taking new files; the import fails as it
          // did when a single upload threw.
          failure ??= { error };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, filenames.length) }, uploadNext));
    if (failure) throw (failure as { error: unknown }).error;
    return stillFailing;
  };

  let failing = await uploadRound(refs, true);
  for (let round = 0; round < MEDIA_UPLOAD_EXTRA_ROUNDS && failing.length > 0; round += 1) {
    // Whatever broke the first tries (a dropped connection, a busy server) has
    // had the rest of the upload to clear.
    await sleep(Math.min(retryMs * 4, MEDIA_UPLOAD_RETRY_MAX_MS));
    failing = await uploadRound(failing, false);
  }

  if (failing.length > 0) {
    // A try whose reply was lost may still have stored the file; nothing will
    // point at it, so remove what is there.
    const leftovers = failing.map((filename) => pathFor(filename));
    for (const batch of chunk(leftovers, 100)) {
      try {
        await supabase.storage.from("card-media").remove(batch);
      } catch {
        // Best effort: an unused file is harmless.
      }
    }
  }

  return { map, imported, skipped, failed: failing.length };
}

function deckSettings(deck: ImportedDeck, importScheduling: boolean) {
  return parseGenerationSettings({
    cardMix: "basic",
    detailLevel: "medium",
    desiredRetention: importScheduling
      ? deck.preset?.desiredRetention ?? DEFAULT_DESIRED_RETENTION
      : DEFAULT_DESIRED_RETENTION,
    newCardsPerDay: DEFAULT_NEW_CARDS_PER_DAY,
    fsrsParams: importScheduling ? deck.preset?.fsrsParams : undefined,
  });
}

interface CardInsert {
  /** Chosen here, not by the database, so a write can be sent again safely. */
  id: string;
  job_id: string;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: ImageOcclusionData;
  tags: string[];
  sort_order: number;
}

/**
 * The database row for one imported card. An image-occlusion card's front is
 * its header plus the hosted image, and its masks point at that image.
 */
export function cardInsertRow(
  card: ImportedCard,
  jobId: string,
  mediaMap: Map<string, string>,
): CardInsert {
  const row: CardInsert = {
    id: randomUUID(),
    job_id: jobId,
    type: card.type,
    front: rewriteCardField(card.front, mediaMap),
    back: rewriteCardField(card.back, mediaMap),
    cloze_text: rewriteCardField(card.clozeText, mediaMap),
    extra: rewriteCardField(card.extra, mediaMap),
    tags: card.tags,
    sort_order: card.sortOrder,
  };
  const imageUrl = card.occlusion ? mediaMap.get(card.occlusion.imageFilename) : undefined;
  if (card.occlusion && imageUrl) {
    row.front = buildOcclusionCardFront(imageUrl, row.front);
    row.occlusion_data = { imageUrl, rects: card.occlusion.rects, mode: card.occlusion.mode };
  }
  return row;
}

/** Occlusion cards need their image hosted; without it there is nothing to mask. */
function isImportable(card: ImportedCard, mediaMap: Map<string, string>): boolean {
  return !card.occlusion || mediaMap.has(card.occlusion.imageFilename);
}

function rewriteCardField(value: string | null, mediaMap: Map<string, string>): string | null {
  if (!value) return value;
  const rewritten = rewriteMediaRefs(value, mediaMap).trim();
  return rewritten || null;
}

async function createDeck(
  supabase: SupabaseClient,
  userId: string,
  deck: ImportedDeck,
  mediaMap: Map<string, string>,
  importScheduling: boolean,
  fsrs7Weights: number[] | undefined,
  onCardsInserted?: (count: number) => void | Promise<void>,
  onDeckCreated?: (projectId: string) => void,
  context: WriteContext = { retryMs: WRITE_RETRY_MS },
  /** Card ids about to be written, so cleanup can remove them whatever became of the request. */
  onCardsAttempted?: (ids: string[]) => void,
): Promise<{
  id: string;
  name: string;
  cardCount: number;
  scheduled: number;
  suspended: number;
  reviewLogs: number;
  occlusionCards: number;
}> {
  // Ids are chosen here so that a write whose reply is lost can be sent again
  // without creating a second deck, and so cleanup knows what to remove.
  const projectId = randomUUID();
  const sourceId = randomUUID();
  const jobId = randomUUID();
  onDeckCreated?.(projectId);

  await writeRows(
    supabase,
    "projects",
    [{
      id: projectId,
      user_id: userId,
      name: deck.name,
      deck_name: deck.name,
      settings: deckSettings(deck, importScheduling),
    }],
    "id",
    context,
  );
  await writeRows(
    supabase,
    "sources",
    [{ id: sourceId, project_id: projectId, type: "apkg", raw_text: "Imported from Anki (.apkg)" }],
    "id",
    context,
  );
  await writeRows(
    supabase,
    "generation_jobs",
    [{ id: jobId, source_id: sourceId, status: "ready", progress: 100 }],
    "id",
    context,
  );

  let cardCount = 0;
  let scheduled = 0;
  let suspended = 0;
  let reviewLogs = 0;
  let occlusionCards = 0;

  for (const batch of chunk(deck.cards, CARD_INSERT_CHUNK)) {
    throwIfAborted(context.signal);
    const rows: CardInsert[] = batch.map((card) => cardInsertRow(card, jobId, mediaMap));
    occlusionCards += rows.filter((row) => row.occlusion_data).length;

    onCardsAttempted?.(rows.map((row) => row.id));
    await writeRows(supabase, "cards", rows as unknown as Array<Record<string, unknown>>, "id", context);
    cardCount += rows.length;
    await onCardsInserted?.(rows.length);

    if (!importScheduling) continue;

    const reviewRows = buildReviewRows(batch, rows, userId, fsrs7Weights);
    scheduled += reviewRows.length;
    suspended += reviewRows.filter((r) => r.suspended).length;

    for (const reviewBatch of chunk(reviewRows, REVIEW_INSERT_CHUNK)) {
      await writeRows(supabase, "card_reviews", reviewBatch, "card_id,user_id,cloze_ord", context);
    }

    const logRows = buildReviewLogRows(batch, rows, userId);
    for (const logBatch of chunk(logRows, REVIEW_INSERT_CHUNK)) {
      await writeRows(supabase, "review_logs", logBatch, "id", context);
    }
    reviewLogs += logRows.length;
  }

  return { id: projectId, name: deck.name, cardCount, scheduled, suspended, reviewLogs, occlusionCards };
}

/** Imported review history, one `review_logs` row per past grade. */
function buildReviewLogRows(
  cards: ImportedCard[],
  inserted: Array<{ id: string }>,
  userId: string,
) {
  const rows: Array<{ card_id: string; user_id: string; cloze_ord: number } & Record<string, unknown>> = [];

  cards.forEach((card, i) => {
    const cardId = inserted[i]?.id;
    if (!cardId) return;
    for (const unit of card.history) {
      for (const log of unit.logs) {
        rows.push({ id: randomUUID(), card_id: cardId, user_id: userId, cloze_ord: unit.clozeOrd, ...log });
      }
    }
  });

  return rows;
}

/** The user's own FSRS-7 weights, when they have trained some. */
async function loadFsrs7Weights(
  supabase: SupabaseClient,
  userId: string,
): Promise<number[] | undefined> {
  const { data, error } = await supabase
    .from("user_fsrs_params")
    .select("fsrs7_params")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return undefined;
  return parseStoredWeights((data as { fsrs7_params?: unknown }).fsrs7_params).fsrs7;
}

/**
 * An imported card's memory as FSRS-7, so it is stored on the current model
 * from the start. A complete Anki history is replayed; otherwise the FSRS-6
 * memory Anki (or the SM-2 estimate) gave it is converted, keeping its interval.
 */
export function importedFsrs7Memory(
  fields: { stability: number; difficulty: number; state: number; last_review: string | null },
  logs: ReadonlyArray<{ rating: number; state: number; review: string }>,
  fsrs7Weights?: number[],
): { stability: number; difficulty: number; stability_fast: number } | null {
  if (fields.state === 0) return null;
  if (logs.length > 0 && isCompleteHistory(logs, fields)) {
    const replayed = replayMemory(7, logs, { fsrs7: fsrs7Weights });
    if (replayed?.stability_fast) {
      return {
        stability: replayed.stability,
        difficulty: replayed.difficulty,
        stability_fast: replayed.stability_fast,
      };
    }
  }
  const converted = convertToFsrs7Memory(fields, fsrs7Weights);
  return converted
    ? {
        stability: converted.stability,
        difficulty: converted.difficulty,
        stability_fast: converted.stabilityFast,
      }
    : null;
}

function buildReviewRows(
  cards: ImportedCard[],
  inserted: Array<{ id: string }>,
  userId: string,
  fsrs7Weights?: number[],
) {
  const rows: Array<{
    card_id: string;
    user_id: string;
    cloze_ord: number;
    suspended: boolean;
  } & Record<string, unknown>> = [];

  cards.forEach((card, i) => {
    const cardId = inserted[i]?.id;
    if (!cardId) return;
    for (const review of card.reviews) {
      const logs = card.history.find((unit) => unit.clozeOrd === review.clozeOrd)?.logs ?? [];
      const memory = importedFsrs7Memory(review.fields, logs, fsrs7Weights);
      rows.push({
        card_id: cardId,
        user_id: userId,
        cloze_ord: review.clozeOrd,
        due: review.fields.due,
        stability: memory?.stability ?? review.fields.stability,
        difficulty: memory?.difficulty ?? review.fields.difficulty,
        stability_fast: memory?.stability_fast ?? null,
        // New (suspended) rows start on FSRS-7 too, as fresh cards always do.
        fsrs_version: memory || review.fields.state === 0 ? 7 : 6,
        elapsed_days: review.fields.elapsed_days,
        scheduled_days: review.fields.scheduled_days,
        reps: review.fields.reps,
        lapses: review.fields.lapses,
        state: review.fields.state,
        last_review: review.fields.last_review,
        learning_steps: review.fields.learning_steps,
        suspended: review.fields.suspended,
      });
    }
  });

  return rows;
}

/** Merge every parsed Anki deck into a single deck for import. */
function mergeDecks(parsed: ParsedApkg, name: string): ImportedDeck {
  const cards = parsed.decks.flatMap((d) => d.cards);
  cards.forEach((card, index) => {
    card.sortOrder = index;
  });
  // Use the preset from the deck contributing the most cards.
  const richest = [...parsed.decks].sort((a, b) => b.cards.length - a.cards.length)[0];
  return { ankiDeckId: "merged", name, preset: richest?.preset, cards };
}

export async function importAnkiPackage(
  supabase: SupabaseClient,
  userId: string,
  parsed: ParsedApkg,
  options: AnkiImportOptions = {},
): Promise<AnkiImportResult> {
  const createdMedia: string[] = [];
  let uploaded: Awaited<ReturnType<typeof uploadMedia>>;
  try {
    uploaded = await uploadMedia(supabase, userId, parsed, options, createdMedia);
  } catch (error) {
    await removeMedia(supabase, createdMedia);
    throw error;
  }
  const {
    map: mediaMap,
    imported: mediaImported,
    skipped: mediaSkipped,
    failed: mediaFailed,
  } = uploaded;

  const importScheduling = options.importScheduling ?? true;
  const fsrs7Weights = importScheduling ? await loadFsrs7Weights(supabase, userId) : undefined;

  const mergedDecks = options.deckNameOverride?.trim()
    ? [mergeDecks(parsed, options.deckNameOverride.trim())]
    : parsed.decks;
  let occlusionCardsSkipped = parsed.stats.occlusionNotesSkipped ?? 0;
  const targetDecks = mergedDecks.map((deck) => {
    const cards = deck.cards.filter((card) => isImportable(card, mediaMap));
    occlusionCardsSkipped += deck.cards.length - cards.length;
    return { ...deck, cards };
  });

  const totalCards = targetDecks.reduce((sum, deck) => sum + deck.cards.length, 0) || 1;
  let insertedCards = 0;

  const result: AnkiImportResult = {
    decks: [],
    cardsImported: 0,
    scheduledImported: 0,
    suspendedImported: 0,
    reviewLogsImported: 0,
    mediaImported,
    mediaSkipped,
    mediaFailed,
    fsrsPresetsApplied: 0,
    occlusionCardsImported: 0,
    occlusionCardsSkipped,
    occlusionShapesSkipped: parsed.stats.occlusionShapesSkipped ?? 0,
    clozeOrdinalsSkipped: parsed.stats.clozeOrdinalsSkipped ?? 0,
  };

  await options.onProgress?.(MEDIA_PROGRESS_END, "decks");

  // A failure partway leaves earlier decks (and the half-filled current one)
  // behind, and the user's retry would import them all again. Remove every
  // deck this import created before reporting the failure.
  const createdDeckIds: string[] = [];
  const attemptedCardIds: string[] = [];
  const writeContext: WriteContext = {
    signal: options.signal,
    retryMs: Math.max(0, options.writeRetryMs ?? WRITE_RETRY_MS),
  };
  try {
  for (const deck of targetDecks) {
    if (deck.cards.length === 0) continue;
    const created = await createDeck(
      supabase,
      userId,
      deck,
      mediaMap,
      importScheduling,
      fsrs7Weights,
      async (count) => {
        insertedCards += count;
        if (options.onProgress) {
          const frac = Math.min(1, insertedCards / totalCards);
          await options.onProgress(
            Math.round(MEDIA_PROGRESS_END + frac * (DECKS_PROGRESS_END - MEDIA_PROGRESS_END)),
            "decks",
          );
        }
      },
      (projectId) => createdDeckIds.push(projectId),
      writeContext,
      (ids) => attemptedCardIds.push(...ids),
    );
    result.decks.push({ id: created.id, name: created.name, cardCount: created.cardCount });
    result.cardsImported += created.cardCount;
    result.scheduledImported += created.scheduled;
    result.suspendedImported += created.suspended;
    result.reviewLogsImported += created.reviewLogs;
    result.occlusionCardsImported += created.occlusionCards;
    if (importScheduling && deck.preset?.fsrsParams) result.fsrsPresetsApplied += 1;
  }
  } catch (error) {
    // Cleanup never hides why the import failed.
    try {
      if (createdDeckIds.length) {
        await removePartialDecks(supabase, userId, createdDeckIds, attemptedCardIds);
      }
    } catch (cleanupError) {
      console.error("[anki-import] could not remove partial decks", cleanupError);
    }
    await removeMedia(supabase, createdMedia);
    throw error;
  }

  return result;
}
