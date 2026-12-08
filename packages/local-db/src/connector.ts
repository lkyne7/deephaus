import {
  AbstractPowerSyncDatabase,
  CrudEntry,
  CrudTransaction,
  PowerSyncBackendConnector,
  UpdateType,
} from "@powersync/common";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isConnectionFailure } from "./sync-logger.js";

export interface SupabaseConnectorOptions {
  client: SupabaseClient;
  powersyncUrl: string;
  uploadAuth?: { userId: string; url: string; anonKey: string };
}

/**
 * Columns that are jsonb / arrays in Postgres but JSON strings in the local
 * SQLite replica, and booleans stored locally as 0/1. Upload payloads must be
 * converted back before hitting the Data API.
 */
const JSON_COLUMNS: Record<string, string[]> = {
  projects: ["settings"],
  sources: ["edited_content"],
  cards: ["tags", "occlusion_data"],
  review_logs: ["response_payload", "next_state", "previous_state"],
  user_fsrs_params: ["params", "fsrs7_params"],
  user_study_settings: ["easy_days"],
};

const BOOLEAN_COLUMNS: Record<string, string[]> = {
  sources: ["extract_images", "is_favorite"],
  cards: ["user_edited", "one_by_one"],
  card_reviews: ["suspended"],
  review_logs: ["undone", "hint_used", "explain_used"],
  user_study_settings: ["space_out_siblings"],
};

/** Required by apply_card_review's p_review payload for an existing row. */
const CARD_REVIEW_RPC_COLUMNS = [
  "due",
  "stability",
  "difficulty",
  "elapsed_days",
  "scheduled_days",
  "reps",
  "lapses",
  "state",
] as const;

const UPLOAD_RETRY_BASE_MS = 5_000;
const UPLOAD_RETRY_MAX_MS = 2 * 60_000;

/** Tables synced with `user_id AS id`; uploads must target user_id instead. */
const USER_KEYED_TABLES = new Set(["user_study_settings", "user_fsrs_params"]);

/** Tables clients may write. Anything else in the CRUD queue is a bug. */
const WRITABLE_TABLES = new Set([
  "projects",
  "sources",
  "generation_jobs",
  "cards",
  "card_reviews",
  "review_logs",
  "user_study_settings",
  "user_fsrs_params",
]);

/**
 * Tables whose rows are made once and then only changed by updates. Uploading
 * such a row a second time must not overwrite what the server holds.
 */
const INSERT_ONCE_TABLES = new Set([
  "sources",
  "generation_jobs",
  "cards",
  "card_reviews",
  "review_logs",
]);

/**
 * Cram Plans kept their own tables until Exams replaced them. A cram answer
 * queued by a build from before that has nowhere to go: the tables and the
 * function that recorded it are gone, and cram history was not carried over.
 * It is dropped so it cannot hold up the reviews queued behind it.
 */
const RETIRED_TABLES = new Set([
  "cram_plans",
  "cram_plan_deck_profiles",
  "cram_plan_items",
  "cram_review_logs",
]);

function transformPayload(table: string, data: Record<string, unknown>) {
  const payload: Record<string, unknown> = { ...data };
  for (const col of JSON_COLUMNS[table] ?? []) {
    const value = payload[col];
    if (typeof value === "string" && value.length > 0) {
      try {
        payload[col] = JSON.parse(value);
      } catch {
        // Leave as-is; Postgres will reject and surface the real error.
      }
    }
  }
  for (const col of BOOLEAN_COLUMNS[table] ?? []) {
    const value = payload[col];
    if (typeof value === "number") payload[col] = value !== 0;
  }
  for (const [col, value] of Object.entries(payload)) {
    payload[col] = storableValue(value);
  }
  return payload;
}

/**
 * Text Postgres can store. A NUL character (pasted from a PDF) or half of a
 * surrogate pair is refused by the server on every attempt (22P05), and one
 * refused write holds up every change queued behind it.
 */
export function storableText(text: string): string {
  if (!/[\u0000\uD800-\uDFFF]/.test(text)) return text;
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      } else {
        out += "\uFFFD";
      }
      continue;
    }
    out += code >= 0xdc00 && code <= 0xdfff ? "\uFFFD" : text[i];
  }
  return out;
}

function storableValue(value: unknown): unknown {
  if (typeof value === "string") return storableText(value);
  if (Array.isArray(value)) return value.map(storableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, storableValue(inner)]),
    );
  }
  return value;
}

/**
 * The undo's review log is gone from the server. Uploads run in order, so a
 * review queued on this device reached the server before its undo did: the log
 * only disappears when its card was deleted (review_logs cascade) or when the
 * review itself was dropped as a permanent rejection.
 */
class ReviewLogGoneError extends Error {
  readonly code = "PGRST116";
  constructor() {
    super("The review being undone is no longer on the server");
  }
}

/**
 * A new row whose parent is no longer on the server: a card made offline in a
 * deck that was deleted on another device, a suspend of a card deleted
 * elsewhere. The server refuses it under row-level security or a trigger
 * before it ever checks the foreign key, so it does not arrive as 23503.
 */
class ParentGoneError extends Error {
  readonly code: string;
  constructor(cause: { code?: unknown; message?: unknown }) {
    super(typeof cause.message === "string" ? cause.message : "The row's parent was deleted");
    this.code = typeof cause.code === "string" ? cause.code : "";
  }
}

/** Where a new row hangs: the column naming its parent, and the parent's table. */
const PARENTS: Record<string, { column: string; table: string }> = {
  sources: { column: "project_id", table: "projects" },
  generation_jobs: { column: "source_id", table: "sources" },
  cards: { column: "job_id", table: "generation_jobs" },
  card_reviews: { column: "card_id", table: "cards" },
  review_logs: { column: "card_id", table: "cards" },
};

/**
 * Whether an insert was refused in a way a missing parent would explain: the
 * table's row-level security check, or the trigger that looks up a generation
 * job's owner. Either can also mean something else, so the parent is looked up
 * before the write is given up on.
 */
function mayBeMissingParent(error: { code?: unknown; message?: unknown }): boolean {
  const message = typeof error.message === "string" ? error.message : "";
  if (error.code === "42501") return /row-level security/i.test(message);
  return error.code === "P0001" && message.includes("GENERATION_JOB_OWNER_MISSING");
}

/**
 * Rejections the server repeats on every retry because what the write is about
 * no longer exists: apply_card_review / restore_card_review on a card deleted
 * elsewhere ("Card not found"), a row whose parent was deleted (foreign key,
 * or the security check that runs before it), a value the database cannot
 * store, or an undo whose review log went with its card. Uploads are FIFO and
 * PowerSync applies no downloaded checkpoint while writes are pending, so one
 * of these held in the queue freezes every later change and all server data.
 *
 * PT409 is the server's own "this write conflicts and always will" (a review
 * or undo it cannot place; see 20261207120000). Retrying it froze queues for
 * days, and the server's copy is the one that stands either way.
 *
 * Auth failures are deliberately absent: an expired JWT (401, PGRST301/303) or
 * a missing one ("Authentication required", RLS 42501) clears up once the
 * session refreshes, so those keep retrying. 40001 does too: on a migrated
 * database it can only be a real serialization failure, which a retry clears.
 */
export function isPermanentUploadRejection(error: unknown): boolean {
  if (error instanceof ReviewLogGoneError || error instanceof ParentGoneError) return true;
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "23503" || code === "PT409") return true;
  // A value Postgres cannot store (class 22: bad text, a number out of range)
  // or a row that breaks a not-null or check rule is refused the same way
  // every time. 23505 is left out: a duplicate has its own handling.
  if (typeof code === "string" && (/^22[0-9A-Z]{3}$/.test(code) || code === "23502" || code === "23514"))
    return true;
  return (
    code === "42501" &&
    typeof message === "string" &&
    message.trim().toLowerCase() === "card not found"
  );
}

function describeEntries(entries: readonly CrudEntry[]): string {
  return entries.map((entry) => `${entry.op} ${entry.table}/${entry.id}`).join(", ");
}

/**
 * A card_reviews row the phone created only to carry `suspended` (suspend with
 * no local schedule): a new card with no review behind it.
 */
function isPlaceholderReview(payload: Record<string, unknown>): boolean {
  return (
    Number(payload.state ?? 0) === 0 &&
    Number(payload.reps ?? 0) === 0 &&
    payload.last_review == null &&
    "suspended" in payload
  );
}

/** A card_reviews write that sets `due` to null: an undo back to a new card. */
function isUnscheduledReviewWrite(entry: CrudEntry): boolean {
  return (
    entry.table === "card_reviews" &&
    (entry.op === UpdateType.PATCH || entry.op === UpdateType.PUT) &&
    entry.opData != null &&
    "due" in entry.opData &&
    entry.opData.due == null
  );
}

/** A card_reviews PATCH that only moves `suspended` (and its timestamp). */
function isSuspendOnlyPatch(entry: CrudEntry): boolean {
  if (entry.table !== "card_reviews" || entry.op !== UpdateType.PATCH) return false;
  const columns = Object.keys(entry.opData ?? {});
  return (
    columns.includes("suspended") &&
    columns.every((column) => column === "suspended" || column === "updated_at")
  );
}

/**
 * An UPDATE that changed nothing still queues a PATCH with no columns. Redo in
 * builds before this fix wrote `undone = 0` twice in one transaction, and that
 * empty second PATCH kept the undo off restore_card_review, leaving the
 * server's review event undone.
 */
function isEmptyPatchOf(item: CrudEntry, entry: CrudEntry): boolean {
  return (
    item.table === entry.table &&
    item.id === entry.id &&
    item.op === UpdateType.PATCH &&
    Object.keys(item.opData ?? {}).length === 0
  );
}

export class SupabaseConnector implements PowerSyncBackendConnector {
  private client: SupabaseClient;
  private powersyncUrl: string;
  private uploadClient: SupabaseClient;
  private uploadAuth: SupabaseConnectorOptions["uploadAuth"];
  private uploadFailures = 0;
  private uploadRetryAt = 0;
  private lastUploadError: unknown;
  /** Local placeholder review ids whose suspend landed on the server's own row. */
  private reviewAliases = new Map<
    string,
    { cardId: string; userId: string; clozeOrd: number }
  >();

  constructor(options: SupabaseConnectorOptions) {
    this.client = options.client;
    this.uploadClient = options.client;
    this.uploadAuth = options.uploadAuth;
    this.powersyncUrl = options.powersyncUrl;
  }

  async fetchCredentials() {
    const {
      data: { session },
    } = await this.client.auth.getSession();
    if (
      !session ||
      (this.uploadAuth && session.user.id !== this.uploadAuth.userId)
    )
      return null;

    // Handing PowerSync a token that expires within the refresh margin causes a
    // guaranteed 401 on /sync/stream followed by a reconnect loop (observed as
    // repeated PSYNC_S2103 "JWT has expired" service errors when the mobile app
    // foregrounds). Refresh proactively instead of racing the SDK's lazy
    // refresh; if the refresh fails (e.g. offline), report "no credentials" so
    // PowerSync backs off and retries rather than burning a doomed request.
    const expiresInMs = (session.expires_at ?? 0) * 1000 - Date.now();
    if (expiresInMs < 60_000) {
      const { data, error } = await this.client.auth.refreshSession();
      if (!error && data.session) {
        return {
          endpoint: this.powersyncUrl,
          token: data.session.access_token,
          expiresAt: new Date((data.session.expires_at ?? 0) * 1000),
        };
      }
      if (expiresInMs <= 0) return null;
    }

    return {
      endpoint: this.powersyncUrl,
      token: session.access_token,
      expiresAt: new Date((session.expires_at ?? 0) * 1000),
    };
  }

  async uploadData(database: AbstractPowerSyncDatabase): Promise<void> {
    const transaction = await database.getNextCrudTransaction();
    if (!transaction) return;
    // Uploads are FIFO, so a rejected transaction blocks the queue and PowerSync
    // retries it indefinitely. Keep it queued but stay off the server until the
    // backoff expires: retries of one rejected undo exhausted the PostgREST pool
    // on staging. Failing here rather than sleeping leaves PowerSync's upload
    // lock free, so disconnecting or switching accounts is never held up.
    if (Date.now() < this.uploadRetryAt) throw this.lastUploadError;
    if (this.uploadAuth) {
      const {
        data: { session },
      } = await this.client.auth.getSession();
      if (
        !session ||
        session.user.id !== this.uploadAuth.userId ||
        (session.expires_at ?? 0) * 1000 <= Date.now()
      )
        throw new Error(
          "Sign back into the original account to upload its saved changes.",
        );
      // Pin the JWT for this transaction. A concurrent account switch must not
      // make a no-op RLS DELETE look like a successful upload under another user.
      this.uploadClient = createClient(
        this.uploadAuth.url,
        this.uploadAuth.anonKey,
        {
          global: {
            headers: { Authorization: `Bearer ${session.access_token}` },
          },
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        },
      );
    }

    try {
      await this.uploadTransaction(transaction, database);
      this.uploadFailures = 0;
      this.uploadRetryAt = 0;
    } catch (error) {
      this.scheduleUploadRetry(error);
      throw error;
    }
  }

  private scheduleUploadRetry(error: unknown) {
    // A dropped connection says nothing about the server, and a long wait here
    // would delay queued reviews after the device comes back online.
    const message = (error as { message?: unknown } | null)?.message;
    if (typeof message === "string" && isConnectionFailure(message)) return;
    const delay = Math.min(
      UPLOAD_RETRY_BASE_MS * 2 ** this.uploadFailures,
      UPLOAD_RETRY_MAX_MS,
    );
    this.uploadFailures += 1;
    // Jitter keeps devices rejected by one outage from returning in step.
    this.uploadRetryAt = Date.now() + delay * (0.5 + Math.random() / 2);
    this.lastUploadError = error;
  }

  private async uploadTransaction(
    transaction: CrudTransaction,
    database: AbstractPowerSyncDatabase,
  ): Promise<void> {
    try {
      if (await this.applyUndoTransaction(transaction.crud)) {
        await transaction.complete();
        return;
      }
      if (await this.applyCardReviewTransaction(transaction.crud)) {
        await transaction.complete();
        return;
      }
    } catch (error) {
      // Never acknowledge a review that the server did not persist, unless the
      // server will never accept it. Older servers may still return a version
      // conflict during staged rollout; that keeps retrying.
      if (!(await this.isPermanentRejection(error))) throw error;
      this.warnDiscarded(transaction.crud, error);
      await transaction.complete();
      return;
    }

    for (const entry of transaction.crud) {
      try {
        await this.applyEntry(entry, database);
      } catch (error) {
        // Skip only the entry the server refuses for good; the rest of the
        // transaction still has somewhere to go.
        if (!(await this.isPermanentRejection(error))) throw error;
        this.warnDiscarded([entry], error);
      }
    }
    await transaction.complete();
  }

  /**
   * Dropping a write is only safe when the rejection was judged under the
   * account that made it. With uploadAuth, uploadData already pinned and
   * checked that session; otherwise require a live session, so a signed-out
   * client's anonymous requests (RLS hides every row) never discard anything.
   */
  private async isPermanentRejection(error: unknown): Promise<boolean> {
    if (!isPermanentUploadRejection(error)) return false;
    if (this.uploadAuth) return true;
    try {
      const {
        data: { session },
      } = await this.client.auth.getSession();
      return !!session && (session.expires_at ?? 0) * 1000 > Date.now();
    } catch {
      return false;
    }
  }

  private warnDiscarded(entries: readonly CrudEntry[], error: unknown) {
    const { code, message } = (error ?? {}) as {
      code?: unknown;
      message?: unknown;
    };
    console.warn(
      `[local-db] Discarding queued change the server will never accept (${String(code ?? "")} ${String(message ?? "")}): ${describeEntries(entries)}`,
    );
  }

  private async applyUndoTransaction(
    entries: readonly CrudEntry[],
  ): Promise<boolean> {
    const entry = entries.find(
      (item) =>
        item.table === "review_logs" &&
        (item.op === UpdateType.DELETE ||
          (item.op === UpdateType.PATCH && "undone" in (item.opData ?? {}))),
    );
    if (
      !entry ||
      entries.some(
        (item) =>
          item !== entry &&
          item.table !== "card_reviews" &&
          !isEmptyPatchOf(item, entry),
      )
    )
      return false;
    const { data, error } = await this.uploadClient
      .from("review_logs")
      .select("card_id, cloze_ord")
      .eq("id", entry.id)
      .single();
    if (error?.code === "PGRST116") throw new ReviewLogGoneError();
    if (error || !data) throw error ?? new Error("Review has not synced yet");
    const response = await this.uploadClient.rpc("restore_card_review", {
      p_card_id: data.card_id,
      p_cloze_ord: data.cloze_ord,
      p_log_id: entry.id,
      p_undone:
        entry.op === UpdateType.DELETE || Number(entry.opData?.undone) === 1,
    });
    if (response.error) throw response.error;
    return true;
  }

  private async applyCardReviewTransaction(
    entries: readonly CrudEntry[],
  ): Promise<boolean> {
    // Take the RPC fast path only for a transaction that is exactly the review
    // pair. A looser table-membership match would apply the pair and silently
    // drop any sibling entries batched into the same local transaction.
    if (entries.length !== 2) return false;
    const reviewEntry = entries.find(
      (entry) =>
        entry.table === "card_reviews" &&
        (entry.op === UpdateType.PATCH || entry.op === UpdateType.PUT),
    );
    const logEntry = entries.find(
      (entry) => entry.table === "review_logs" && entry.op === UpdateType.PUT,
    );
    if (!reviewEntry || !logEntry) return false;

    const logPayload = transformPayload(logEntry.table, logEntry.opData ?? {});
    const userId = logPayload.user_id;
    const cardId = logPayload.card_id;
    const clozeOrd = Number(logPayload.cloze_ord ?? 0);
    const expectedVersion = Number(logPayload.base_version ?? 0);

    if (
      typeof userId !== "string" ||
      typeof cardId !== "string" ||
      !Number.isInteger(clozeOrd) ||
      !Number.isInteger(expectedVersion)
    ) {
      throw new Error("[local-db] Malformed queued card review transaction");
    }

    let reviewData =
      (logPayload.next_state as Record<string, unknown> | undefined) ??
      reviewEntry.opData ??
      {};
    const isSparsePatch =
      !logPayload.next_state &&
      reviewEntry.op === UpdateType.PATCH &&
      CARD_REVIEW_RPC_COLUMNS.some((column) => !(column in reviewData));
    if (isSparsePatch) {
      // PowerSync PATCH entries only include columns whose SQLite values
      // changed. apply_card_review expects a complete next-state payload, so
      // hydrate unchanged required columns from the authoritative base row.
      // Reading the local row is unsafe because later queued grades may have
      // already advanced it beyond this transaction.
      const { data: baseReview, error: baseReviewError } = await this.client
        .from("card_reviews")
        .select(
          "id, card_id, user_id, cloze_ord, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, version, stability_fast, fsrs_version",
        )
        .eq("id", reviewEntry.id)
        .maybeSingle();
      if (baseReviewError) throw baseReviewError;
      if (!baseReview) {
        throw new Error(
          "[local-db] Cannot hydrate queued card review from the server",
        );
      }
      reviewData = { ...baseReview, ...reviewData };
    }

    const reviewPayload = transformPayload(reviewEntry.table, reviewData);
    reviewPayload.id = reviewEntry.id;
    const responsePayload =
      logPayload.response_payload &&
      typeof logPayload.response_payload === "object"
        ? logPayload.response_payload
        : {};
    const { error } = await this.uploadClient.rpc("apply_card_review", {
      p_user_id: userId,
      p_card_id: cardId,
      p_cloze_ord: clozeOrd,
      p_expected_version: expectedVersion,
      p_mutation_id: logEntry.id,
      p_review: reviewPayload,
      p_log: logPayload,
      p_response: responsePayload,
    });
    if (error) throw error;
    return true;
  }

  /**
   * Suspending a card with no local schedule creates a row under a fresh id,
   * but the server may already hold one for (card_id, user_id, cloze_ord): the
   * card was studied elsewhere before that row synced down. Carry the suspend
   * onto the server's row instead of clobbering its schedule with the
   * placeholder's. The orphan local id never reaches the server, so the next
   * checkpoint drops it and brings down the server's row.
   */
  private async applySuspendToExistingReview(
    localId: string,
    payload: Record<string, unknown>,
    conflict: unknown,
  ): Promise<void> {
    const { card_id: cardId, user_id: userId } = payload;
    const clozeOrd = Number(payload.cloze_ord ?? 0);
    if (
      typeof cardId !== "string" ||
      typeof userId !== "string" ||
      !Number.isInteger(clozeOrd)
    )
      throw conflict;
    if (!isPlaceholderReview(payload)) {
      // A schedule copied onto a new occlusion region here, while the server
      // already holds one for that card and ordinal (the same edit made on
      // another device, or the region studied there). The conflict repeats on
      // every retry, and the server's row is the one with history behind it:
      // keep it. The local row never reached the server, so the next
      // checkpoint replaces it with the server's.
      this.warnDiscarded(
        [{ op: UpdateType.PUT, table: "card_reviews", id: localId } as CrudEntry],
        conflict,
      );
      return;
    }
    const key = { cardId, userId, clozeOrd };
    await this.updateSuspendByKey(key, payload);
    // A later toggle queued against the placeholder id (unsuspend before the
    // checkpoint replaced the row) must reach the same server row.
    this.reviewAliases.set(localId, key);
  }

  private async updateSuspendByKey(
    key: { cardId: string; userId: string; clozeOrd: number },
    payload: Record<string, unknown>,
  ): Promise<void> {
    const update: Record<string, unknown> = {};
    if ("suspended" in payload) update.suspended = payload.suspended;
    if (payload.updated_at != null) update.updated_at = payload.updated_at;
    if (!("suspended" in update)) return;
    const { error } = await this.uploadClient
      .from("card_reviews")
      .update(update)
      .eq("card_id", key.cardId)
      .eq("user_id", key.userId)
      .eq("cloze_ord", key.clozeOrd);
    if (error) throw error;
  }

  /**
   * A suspend queued against a local review id the server never used: the
   * server made the row under its own id (an undo and redo back from "new", or
   * a review it reconciled), so the update by id matches nothing and the
   * suspend would be lost without a word. Carry it onto the server's row for
   * the same card and ordinal. The key columns never change, so the local row
   * is safe to read even with later writes queued behind this one.
   */
  private async applySuspendByLocalKey(
    database: AbstractPowerSyncDatabase,
    localId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const row = await database.getOptional<{
      card_id: string | null;
      user_id: string | null;
      cloze_ord: number | null;
    }>(`SELECT card_id, user_id, cloze_ord FROM card_reviews WHERE id = ?`, [
      localId,
    ]);
    if (!row || typeof row.card_id !== "string" || typeof row.user_id !== "string")
      return;
    await this.updateSuspendByKey(
      {
        cardId: row.card_id,
        userId: row.user_id,
        clozeOrd: Number(row.cloze_ord ?? 0),
      },
      payload,
    );
  }

  /**
   * True only when the server answers that the parent row is not there. A
   * failed lookup proves nothing, so the write stays queued.
   */
  private async parentIsGone(table: string, payload: Record<string, unknown>): Promise<boolean> {
    const parent = PARENTS[table];
    const parentId = parent ? payload[parent.column] : null;
    if (!parent || typeof parentId !== "string" || parentId.length === 0) return false;
    try {
      const { data, error } = await this.uploadClient
        .from(parent.table)
        .select("id")
        .eq("id", parentId)
        .limit(1);
      return !error && Array.isArray(data) && data.length === 0;
    } catch {
      return false;
    }
  }

  private async applyEntry(
    entry: CrudEntry,
    database: AbstractPowerSyncDatabase,
  ): Promise<void> {
    if (RETIRED_TABLES.has(entry.table)) return;
    if (!WRITABLE_TABLES.has(entry.table)) {
      // Retain the transaction in the queue. Silently completing it would
      // permanently discard the user's mutation and every caller would think
      // the change had synced successfully.
      throw new Error(
        `[local-db] Refusing write to non-writable table ${entry.table}`,
      );
    }

    const table = this.uploadClient.from(entry.table);
    const idColumn = USER_KEYED_TABLES.has(entry.table) ? "user_id" : "id";

    if (isUnscheduledReviewWrite(entry)) {
      // card_reviews.due is NOT NULL, so Postgres rejects this write every
      // time and, uploads being FIFO, every change queued after it waits
      // forever. Undo in builds before 960c7f9 wrote "no row before this
      // review" this way. A schedule with no due date is no schedule, which is
      // how restore_card_review reads it too: the card goes back to new.
      const { error } = await table.delete().eq("id", entry.id);
      if (error) throw error;
      return;
    }

    if (entry.op === UpdateType.PUT) {
      const payload = transformPayload(entry.table, entry.opData ?? {});
      payload[idColumn] = entry.id;
      if (idColumn !== "id") delete payload.id;
      // A row made on this device is new to the server. If the server already
      // has it, this is a replay of an upload whose answer was lost, and the
      // server's row may have moved on since (edited or studied on another
      // device): it is left alone rather than set back to how it was made.
      const { error } = await table.upsert(payload, {
        onConflict: idColumn,
        ignoreDuplicates: INSERT_ONCE_TABLES.has(entry.table),
      });
      if (error?.code === "23505" && entry.table === "card_reviews") {
        await this.applySuspendToExistingReview(entry.id, payload, error);
        return;
      }
      if (error && mayBeMissingParent(error) && (await this.parentIsGone(entry.table, payload)))
        throw new ParentGoneError(error);
      if (error) throw error;
      return;
    }

    if (entry.op === UpdateType.PATCH) {
      if (!entry.opData || Object.keys(entry.opData).length === 0) return;
      const payload = transformPayload(entry.table, entry.opData);
      delete payload.id;
      const alias =
        entry.table === "card_reviews"
          ? this.reviewAliases.get(entry.id)
          : undefined;
      if (alias) {
        // Only the suspend flag belongs to the server's row; the placeholder's
        // other columns describe a schedule that row never had.
        await this.updateSuspendByKey(alias, payload);
        return;
      }
      if (isSuspendOnlyPatch(entry)) {
        const { data, error } = await table
          .update(payload)
          .eq(idColumn, entry.id)
          .select("id");
        if (error) throw error;
        if (Array.isArray(data) && data.length === 0)
          await this.applySuspendByLocalKey(database, entry.id, payload);
        return;
      }
      if (entry.table === "sources" && typeof payload.content_edited_at === "string") {
        // A document saved offline. Another device may have saved a later
        // version since, and this upload would put the older text back over
        // it without either side being told. The later edit stands: the
        // update applies only where the server's version is not newer.
        const { data, error } = await table
          .update(payload)
          .eq(idColumn, entry.id)
          .or(`content_edited_at.is.null,content_edited_at.lte."${payload.content_edited_at}"`)
          .select("id");
        if (error) throw error;
        if (Array.isArray(data) && data.length === 0) {
          console.warn(
            `[local-db] Kept the server's newer document for source ${entry.id}; an older offline save was not applied`,
          );
        }
        return;
      }
      const { error } = await table.update(payload).eq(idColumn, entry.id);
      if (error) throw error;
      return;
    }

    if (entry.op === UpdateType.DELETE) {
      const { error } = await table.delete().eq(idColumn, entry.id);
      if (error) throw error;
    }
  }
}
