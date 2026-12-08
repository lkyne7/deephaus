import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import {
  rewriteMediaRefs,
  extractMediaFilenames,
  type ImportedCard,
  type ImportedDeck,
  type ParsedApkg,
} from "@deephaus/apkg";
import {
  ANKI_MEDIA_MAX_BYTES,
  DEFAULT_DESIRED_RETENTION,
  DEFAULT_NEW_CARDS_PER_DAY,
  ankiMediaContentType,
  ankiMediaKey,
  ankiMediaKeyContentType,
  buildOcclusionCardFront,
  sharedAnkiMediaPath,
  userAnkiMediaPath,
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
  /** Of those, files that were already stored (by an earlier import, or shared), so nothing was uploaded. */
  mediaReused: number;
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
  /** Cloze deletions numbered above c99: their text is imported, but they make no study card. */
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
  /**
   * Keys of media a slim package left out because the server said it already
   * had them (Anki filename -> key). A key is only ever resolved to the
   * importing user's own copy or the shared pool.
   */
  clientMediaKeys?: ReadonlyMap<string, string>;
  /**
   * Client for the stored-media index (service role). Defaults to the import's
   * own client; pass one when that client runs as the user.
   */
  mediaIndex?: SupabaseClient;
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
   * down). The decks created so far are removed and
   * {@link ImportAbortedError} is thrown. Stored media stays: it is named by
   * its content, so the next try finds it instead of uploading it again.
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
/** Reading and hashing the files ends here; uploading the new ones takes the rest. */
const MEDIA_PROGRESS_HASHED = 22;
const MEDIA_PROGRESS_END = 55;
/** Keys per index lookup or record call. */
const MEDIA_INDEX_CHUNK = 1000;
const DECKS_PROGRESS_END = 98;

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

export type MediaStoreOutcome =
  /** The file is in the bucket at this path (stored now, or it was there already). */
  | "stored"
  /** The bucket will not take this file; trying again cannot help. */
  | "rejected"
  /** Every try hit a failure that could have passed. */
  | "failed";

/** SHA-256 of a file, in lower-case hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Store one media file at `storagePath`, a path named by the file's content.
 * A failure that could pass (rate limit, server error, dropped connection) is
 * tried again with a growing wait. "Already exists" is success on any try:
 * the path says what the bytes are, so the file there is this file.
 */
export async function storeAnkiMediaFile(
  supabase: SupabaseClient,
  storagePath: string,
  bytes: Uint8Array,
  contentType: string,
  retryMs = MEDIA_UPLOAD_RETRY_MS,
): Promise<MediaStoreOutcome> {
  const bucket = supabase.storage.from("card-media");

  for (let attempt = 1; attempt <= MEDIA_UPLOAD_ATTEMPTS; attempt += 1) {
    const lastAttempt = attempt === MEDIA_UPLOAD_ATTEMPTS;
    try {
      const { error } = await bucket.upload(storagePath, bytes, {
        contentType,
        upsert: false,
        // The path is the file's content hash, so what is there never changes.
        cacheControl: "31536000",
      });
      if (!error || isDuplicateUploadError(error)) return "stored";
      if (isPermanentUploadError(error)) return "rejected";
    } catch (error) {
      if (lastAttempt) throw error;
    }
    if (!lastAttempt) await sleep(Math.min(retryMs * 2 ** (attempt - 1), MEDIA_UPLOAD_RETRY_MAX_MS));
  }
  return "failed";
}

type IndexError = { message?: string; code?: string | null; status?: number } | null;

/** Call an index function, trying again after a failure that could pass. */
async function callMediaIndex(
  index: SupabaseClient,
  fn: "lookup_anki_media" | "record_anki_media",
  args: Record<string, unknown>,
): Promise<{ data: unknown; error: IndexError }> {
  for (let attempt = 1; ; attempt += 1) {
    let data: unknown = null;
    let error: IndexError;
    try {
      ({ data, error } = await index.rpc(fn, args));
    } catch (thrown) {
      error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
    }
    if (!error || !isRetryableWriteError(error) || attempt >= WRITE_ATTEMPTS) return { data, error };
    await sleep(Math.min(WRITE_RETRY_MS * 2 ** (attempt - 1), WRITE_RETRY_MAX_MS));
  }
}

/**
 * Which of `keys` are already stored for `owner` or in the shared pool. The
 * value is true for a shared file. Pass `owner` null to ask about the shared
 * pool alone. A lookup that fails throws.
 */
export async function lookupAnkiMedia(
  index: SupabaseClient,
  owner: string | null,
  keys: string[],
): Promise<Map<string, boolean>> {
  const known = new Map<string, boolean>();
  for (const batch of chunk(keys, MEDIA_INDEX_CHUNK)) {
    const { data, error } = await callMediaIndex(index, "lookup_anki_media", { p_owner: owner, p_keys: batch });
    if (error) throw new Error(error.message || "Could not look up stored media");
    for (const row of (data ?? []) as Array<{ key: string; shared: boolean }>) {
      // The shared copy wins when both exist.
      if (row.shared || !known.has(row.key)) known.set(row.key, Boolean(row.shared));
    }
  }
  return known;
}

/** Record files as stored for `owner` (null for the shared pool). */
export async function recordAnkiMedia(
  index: SupabaseClient,
  owner: string | null,
  files: Array<{ key: string; size: number }>,
): Promise<void> {
  for (const batch of chunk(files, MEDIA_INDEX_CHUNK)) {
    const { error } = await callMediaIndex(index, "record_anki_media", {
      p_owner: owner,
      p_keys: batch.map((file) => file.key),
      p_sizes: batch.map((file) => file.size),
    });
    if (error) throw new Error(error.message || "Could not record stored media");
  }
}

/** Run `work` over `items`, `limit` at a time. The first error stops new work and is thrown. */
async function runPool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const run = async () => {
    while (!failure && next < items.length) {
      const item = items[next]!;
      next += 1;
      try {
        await work(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  if (failure) throw (failure as { error: unknown }).error;
}

/**
 * Make sure every referenced image and audio file is in the public card-media
 * bucket and return a filename -> hosted URL map.
 *
 * Each file is named by its content (`<sha256>.<ext>`), so a file is stored
 * once however many imports or filenames use it. The files are hashed, the
 * index says which are already stored (in the user's own folder, or in the
 * shared pool), and only the rest upload, several at once. A file the package
 * lacks, of a type or size the bucket refuses, is skipped; one whose upload
 * keeps failing is tried again after the rest and counted as failed if it
 * still will not go. Cards import either way, and a reference with no hosted
 * file is dropped on rewrite.
 *
 * Nothing stored here is removed if the import later fails: an earlier deck
 * may use the same file, and the next try will find it instead of uploading.
 */
async function uploadMedia(
  supabase: SupabaseClient,
  userId: string,
  parsed: ParsedApkg,
  options: AnkiImportOptions,
): Promise<{ map: Map<string, string>; imported: number; reused: number; skipped: number; failed: number }> {
  const refs = [...referencedMedia(parsed.decks)];
  const index = options.mediaIndex ?? supabase;
  const publicUrl = (path: string) => supabase.storage.from("card-media").getPublicUrl(path).data.publicUrl;
  const retryMs = Math.max(0, options.mediaUploadRetryMs ?? MEDIA_UPLOAD_RETRY_MS);
  const requested = Math.floor(options.mediaUploadConcurrency ?? DEFAULT_MEDIA_UPLOAD_CONCURRENCY);
  const limit = Math.max(1, Math.min(MAX_MEDIA_UPLOAD_CONCURRENCY, requested || 1));
  const readFile = async (filename: string): Promise<Uint8Array | null> =>
    options.mediaReader ? options.mediaReader(filename) : parsed.media.get(filename) ?? null;

  let lastProgressAt = Date.now();
  const reportProgress = async (from: number, to: number, done: number, total: number) => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (now - lastProgressAt < MEDIA_PROGRESS_INTERVAL_MS) return;
    // Claimed before awaiting, so one worker reports per interval.
    lastProgressAt = now;
    await options.onProgress(Math.round(from + (done / Math.max(1, total)) * (to - from)), "media");
  };

  // 1. A key for every file: hashed from the package's bytes, or the one the
  //    client gave for a file it left out of a slim package.
  const keyOf = new Map<string, string>();
  /** For each key hashed here: a filename that has those bytes, and their size. */
  const inPackage = new Map<string, { filename: string; size: number }>();
  let skipped = 0;
  let hashed = 0;
  await runPool(refs, limit, async (filename) => {
    throwIfAborted(options.signal);
    const contentType = ankiMediaContentType(filename);
    const bytes = contentType ? await readFile(filename) : null;
    if (bytes) {
      const key = bytes.length > 0 && bytes.length <= ANKI_MEDIA_MAX_BYTES
        ? ankiMediaKey(sha256Hex(bytes), filename)
        : null;
      if (key) {
        keyOf.set(filename, key);
        if (!inPackage.has(key)) inPackage.set(key, { filename, size: bytes.length });
      } else {
        skipped += 1;
      }
    } else {
      const claimed = contentType ? options.clientMediaKeys?.get(filename) : undefined;
      if (claimed && ankiMediaKeyContentType(claimed) === contentType) keyOf.set(filename, claimed);
      else skipped += 1;
    }
    hashed += 1;
    await reportProgress(MEDIA_PROGRESS_START, MEDIA_PROGRESS_HASHED, hashed, refs.length);
  });

  // 2. What is already stored. If the index cannot be read, every file is
  //    sent; one that is already there answers "already exists".
  const keys = [...new Set(keyOf.values())];
  let known = new Map<string, boolean>();
  try {
    known = await lookupAnkiMedia(index, userId, keys);
  } catch (error) {
    console.error("[anki-import] could not read the stored-media index; uploading every file", error);
  }

  // 3. Upload what is new, and record each file as it lands.
  const toUpload = [...inPackage.keys()].filter((key) => !known.has(key));
  const stored = new Set<string>();
  const rejected = new Set<string>();
  let unrecorded: Array<{ key: string; size: number }> = [];
  const flushRecords = async () => {
    const batch = unrecorded;
    unrecorded = [];
    if (batch.length === 0) return;
    try {
      await recordAnkiMedia(index, userId, batch);
    } catch (error) {
      // The file is stored either way; the next import finds it by "already exists".
      console.error("[anki-import] could not record stored media", error);
    }
  };

  let uploaded = 0;
  /** Upload `batch` several at once; returns the keys whose upload kept failing. */
  const uploadRound = async (batch: string[], firstRound: boolean): Promise<string[]> => {
    const stillFailing: string[] = [];
    await runPool(batch, limit, async (key) => {
      throwIfAborted(options.signal);
      const source = inPackage.get(key)!;
      const bytes = await readFile(source.filename);
      const contentType = ankiMediaKeyContentType(key);
      const outcome: MediaStoreOutcome = bytes && contentType
        ? await storeAnkiMediaFile(supabase, userAnkiMediaPath(userId, key), bytes, contentType, retryMs)
        : "rejected";
      if (outcome === "stored") {
        stored.add(key);
        unrecorded.push({ key, size: source.size });
        if (unrecorded.length >= MEDIA_INDEX_CHUNK) await flushRecords();
      } else if (outcome === "rejected") {
        rejected.add(key);
      } else {
        stillFailing.push(key);
      }
      if (firstRound) uploaded += 1;
      // Later rounds change no count, but the write shows the job is alive.
      await reportProgress(MEDIA_PROGRESS_HASHED, MEDIA_PROGRESS_END, uploaded, toUpload.length);
    });
    return stillFailing;
  };

  try {
    let failing = await uploadRound(toUpload, true);
    for (let round = 0; round < MEDIA_UPLOAD_EXTRA_ROUNDS && failing.length > 0; round += 1) {
      // Whatever broke the first tries (a dropped connection, a busy server) has
      // had the rest of the upload to clear.
      await sleep(Math.min(retryMs * 4, MEDIA_UPLOAD_RETRY_MAX_MS));
      failing = await uploadRound(failing, false);
    }
  } finally {
    await flushRecords();
  }

  // 4. Point each filename at its hosted file.
  const map = new Map<string, string>();
  let reused = 0;
  let failed = 0;
  for (const [filename, key] of keyOf) {
    const shared = known.get(key);
    if (shared !== undefined || stored.has(key)) {
      const path = shared ? sharedAnkiMediaPath(key) : userAnkiMediaPath(userId, key);
      map.set(filename, publicUrl(path));
      if (shared !== undefined) reused += 1;
    } else if (rejected.has(key)) {
      skipped += 1;
    } else {
      // Its upload kept failing, or the client named a file the server does not have.
      failed += 1;
    }
  }

  return { map, imported: map.size, reused, skipped, failed };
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
  one_by_one: boolean;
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
    // On every row: a batch insert sends the union of its rows' keys.
    one_by_one: card.type === "cloze" && card.oneByOne === true,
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
    await writeRows(supabase, "card_anki_notes", buildAnkiNoteRows(batch, rows, userId), "card_id", context);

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

/**
 * Which Anki note each card came from. The guid is the same in every copy of
 * a shared deck, so the same card can be recognised across accounts.
 */
function buildAnkiNoteRows(
  cards: ImportedCard[],
  inserted: Array<{ id: string }>,
  userId: string,
) {
  const rows: Array<Record<string, unknown>> = [];
  cards.forEach((card, i) => {
    const cardId = inserted[i]?.id;
    if (!cardId || !card.ankiGuid) return;
    rows.push({
      card_id: cardId,
      user_id: userId,
      guid: card.ankiGuid.slice(0, 200),
      note_type: card.ankiNoteType?.slice(0, 300) ?? null,
    });
  });
  return rows;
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
        // Marked as imported: these answers were given in Anki, under its scheduler.
        rows.push({ id: randomUUID(), card_id: cardId, user_id: userId, cloze_ord: unit.clozeOrd, surface: "import", ...log });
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
  const {
    map: mediaMap,
    imported: mediaImported,
    reused: mediaReused,
    skipped: mediaSkipped,
    failed: mediaFailed,
  } = await uploadMedia(supabase, userId, parsed, options);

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
    mediaReused,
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
    throw error;
  }

  return result;
}
