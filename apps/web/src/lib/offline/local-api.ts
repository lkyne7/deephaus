"use client";
import {
  deferUnavailableMedia,
  parseStudyQueueOptions,
  type LibraryCardMedia,
  type ReviewContext,
  type ReviewSurface,
} from "@deephaus/shared";
import { mediaDownloadsEnabled } from "./media";

/** Offline with a media library: only cards whose images and audio are on the device can be studied. */
const mediaOffline = () => mediaDownloadsEnabled && !navigator.onLine;
const QUEUE_PAGE = 50;
/** The most a queue query returns; see the queries' own limits. */
const QUEUE_PAGE_MAX = 200;

/** A requested page size as a number, or undefined for the default. */
function pageSize(raw: string | null): number | undefined {
  const size = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(size) ? size : undefined;
}

/**
 * How many cards to read for a page of `limit`. Offline the cards without
 * their media are taken out afterwards, so more are read: with a page's worth
 * of image cards at the head of the queue, the page came back empty and the
 * session failed (or ended as done) with text cards due behind them.
 */
function queueReadSize(limit: number | undefined): number | undefined {
  return mediaOffline() ? QUEUE_PAGE_MAX : limit;
}

/** `payload` as a page of `limit` cards that can be shown now. */
function playablePage<T extends { cards: LibraryCardMedia[] }>(payload: T, limit: number | undefined) {
  if (!mediaOffline()) return payload;
  const playable = deferUnavailableMedia(payload);
  return { ...playable, cards: playable.cards.slice(0, Math.max(1, limit ?? QUEUE_PAGE)) };
}

import { sourceDocToPlainText } from "@deephaus/rich-text";
import { isNewCardMove, type CardPosition } from "@deephaus/shared";
import type { JSONContent } from "@tiptap/core";
import {
  batchLocalCardAction,
  browseLocalCardTargets,
  browseLocalCards,
  getLocalTagOptions,
  createLocalCard,
  LocalCardParentMissingError,
  deleteLocalCard,
  getLocalBrowseCard,
  getLocalBrowseFilters,
  getLocalDashboardStats,
  getLocalExamDetail,
  getLocalExamList,
  getLocalExamQueue,
  getLocalReviewHeatmap,
  getLocalSourceDocument,
  getLocalStudyDeckOptions,
  getLocalStudyFinish,
  getLocalDeckPanelSummary,
  getLocalStudyQueuePayload,
  listLocalProjects,
  localCardExists,
  moveLocalNewCards,
  restoreLocalCardPositions,
  restoreLocalReviewState,
  saveLocalSourceDocument,
  SourceDocumentConflictError,
  shouldUseLocalRead,
  shouldUseLocalWrite,
  submitLocalReview,
  suspendLocalCard,
  updateLocalCard,
  type LocalCardUpdateFields,
  getLocalCardExplanation,
} from "@deephaus/local-db";
import type {
  CardReviewRow,
  FsrsGrade,
  GradeLabel,
} from "@deephaus/scheduling";
import {
  ensurePowerSyncAccountReady,
  getPowerSync,
  hasPendingPowerSyncWrites,
  hasPowerSyncSyncedOnce,
  hasSyncedPowerSyncData,
  offlineEnabled,
} from "@/lib/offline/db";
import { withDeckFlags } from "@/lib/offline/deck-flags";
import { getPowerSyncUserId } from "./db";

async function requireUserId(): Promise<string> {
  const userId = await getPowerSyncUserId();
  if (!userId) throw new Error("Not signed in");
  return userId;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function readBody(init?: RequestInit): Promise<Record<string, unknown>> {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    const parsed = JSON.parse(init.body);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * What to answer for a card that is not on this device, or undefined when it
 * is. Deleted on another device, it stays in an open study session until
 * answered; saved locally, the answer was refused by the server afterwards and
 * dropped without a word. Offline that is a 404, as the server gives. Online
 * the server decides (null hands the request to it): the replica can also
 * trail a card made a moment ago.
 */
async function cardGoneResponse(
  cardId: string,
  ctx: LocalContext,
): Promise<Response | null | undefined> {
  if (await localCardExists(getPowerSync(), cardId)) return undefined;
  return ctx.askServer ? null : json({ error: "Card not found" }, 404);
}

const UPLOAD_WAIT_MS = 8_000;
const UPLOAD_POLL_MS = 150;

/**
 * Hand a read to the server, once it has the answers given a moment ago.
 * Answers are written locally and uploaded behind the scenes, so a server read
 * made straight away can still offer a card that was just studied.
 */
async function serverAfterUploads(): Promise<null> {
  const deadline = Date.now() + UPLOAD_WAIT_MS;
  while (Date.now() < deadline && (await hasPendingPowerSyncWrites())) {
    await new Promise((resolve) => setTimeout(resolve, UPLOAD_POLL_MS));
  }
  return null;
}

/** What a handler knows about the request beyond its URL and body. */
interface LocalContext {
  /**
   * Whether returning null will reach the server: the browser is online and
   * this is not the retry after a failed request. On that retry null would
   * only surface the network error, so a handler answers from what it has.
   */
  askServer: boolean;
}

/** Handlers may return null to fall through to the network. */
type Handler = (
  match: RegExpMatchArray,
  search: URLSearchParams,
  init: RequestInit | undefined,
  ctx: LocalContext,
) => Promise<Response | null>;

const routes: Array<{
  method: string;
  pattern: RegExp;
  handler: Handler;
  /**
   * Non-idempotent creates must not replay locally after an ambiguous
   * transport failure: the request may already have committed server-side,
   * and a local repeat would sync up as a duplicate row.
   */
  replayUnsafe?: boolean;
}> = [
  {
    method: "GET",
    pattern: /^\/api\/stats\/dashboard$/,
    handler: async () => {
      const stats = await getLocalDashboardStats(getPowerSync());
      return json({ ...stats, per_deck: withDeckFlags(stats.per_deck, (deck) => deck.deck_id) });
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/stats\/heatmap$/,
    handler: async (_match, search) => {
      // The replica's heatmap is account-wide; a single deck needs the server.
      if (search.has("deck")) return null;
      const yearParam = search.get("year");
      const year = yearParam ? Number.parseInt(yearParam, 10) : undefined;
      return json(
        await getLocalReviewHeatmap(
          getPowerSync(),
          Number.isFinite(year) ? year : undefined,
        ),
      );
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/study\/decks$/,
    handler: async () =>
      json({
        decks: withDeckFlags(await getLocalStudyDeckOptions(getPowerSync()), (deck) => deck.id),
      }),
  },
  {
    method: "GET",
    pattern: /^\/api\/study\/finish$/,
    handler: async () => json(await getLocalStudyFinish(getPowerSync())),
  },
  {
    method: "GET",
    pattern: /^\/api\/decks$/,
    handler: async () => {
      const projects = await listLocalProjects(getPowerSync());
      return json({
        decks: projects.map((project) => ({
          id: project.id,
          name: project.deck_name || project.name,
        })),
      });
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/projects$/,
    handler: async () => json(await listLocalProjects(getPowerSync())),
  },
  {
    method: "GET",
    pattern: /^\/api\/projects\/([^/]+)$/,
    handler: async (match, _search, _init, ctx) => {
      const projects = await listLocalProjects(getPowerSync());
      const project = projects.find((candidate) => candidate.id === match[1]);
      if (project) return json(project);
      // Decks are made on the server (a new deck, a Community deck just
      // added) and reach the replica afterwards, and not at all while writes
      // are still queued. Online, the server is asked instead.
      return ctx.askServer ? serverAfterUploads() : json({ error: "Deck not found" }, 404);
    },
  },
  {
    // The Decks page's side panel. Whether a deck is shared or followed is
    // known to the server only, so online the server always answers (after
    // any queued changes have uploaded); the replica answers offline, where
    // the panel used to show an error and a forecast that never loaded.
    method: "GET",
    pattern: /^\/api\/decks\/([^/]+)\/summary$/,
    handler: async (match, _search, _init, ctx) => {
      if (ctx.askServer) return serverAfterUploads();
      const summary = await getLocalDeckPanelSummary(getPowerSync(), match[1]);
      return summary ? json(summary) : json({ error: "Deck not found" }, 404);
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/decks\/([^/]+)\/review$/,
    handler: async (match, search, _init, ctx) => {
      const limit = pageSize(search.get("limit"));
      const payload = await getLocalStudyQueuePayload(
        getPowerSync(),
        match[1],
        {
          limit: queueReadSize(limit),
          ...parseStudyQueueOptions((key) => search.get(key)),
        },
      );
      if (!payload) {
        return ctx.askServer ? serverAfterUploads() : json({ error: "Deck not found" }, 404);
      }
      return json(playablePage(payload, limit));
    },
  },
  {
    // Saved Hint/Explain results only; writing one needs a connection.
    method: "GET",
    pattern: /^\/api\/cards\/([^/]+)\/explain$/,
    handler: async (match, search) => {
      const kind = search.get("kind") === "hint" ? "hint" : "explain";
      const clozeOrd = Number.parseInt(search.get("cloze_ord") ?? "", 10);
      const state = await getLocalCardExplanation(getPowerSync(), match[1], {
        kind,
        clozeOrd: Number.isFinite(clozeOrd) ? clozeOrd : null,
      });
      return state ? json(state) : json({ error: "Card not found" }, 404);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/cards\/([^/]+)\/review$/,
    handler: async (match, _search, init, ctx) => {
      const body = await readBody(init);
      const userId = await requireUserId();
      const grade = (body.grade ?? body.rating) as
        | GradeLabel
        | FsrsGrade
        | undefined;
      if (grade == null) return json({ error: "Missing grade" }, 400);
      const gone = await cardGoneResponse(match[1], ctx);
      if (gone !== undefined) return gone;
      // No check here that the card's images are on this device. A card on
      // screen when the connection dropped could not be answered at all, and
      // put back at the same place it blocked every card after it. A session
      // started offline already leaves such cards out of its queue.
      const result = await submitLocalReview(getPowerSync(), {
        userId,
        cardId: match[1],
        now:
          typeof body.answered_at === "string"
            ? new Date(body.answered_at)
            : undefined,
        rawNow:
          typeof body.raw_answered_at === "string"
            ? new Date(body.raw_answered_at)
            : undefined,
        grade,
        clozeOrd: typeof body.cloze_ord === "number" ? body.cloze_ord : 0,
        mutationId:
          typeof body.client_mutation_id === "string"
            ? body.client_mutation_id
            : crypto.randomUUID(),
        context: body.context as ReviewContext | undefined,
        examId: body.exam_id as string | null | undefined,
        responseMs: body.response_ms as number | null | undefined,
        hintUsed: body.hint_used as boolean | null | undefined,
        explainUsed: body.explain_used as boolean | null | undefined,
        surface: body.surface as ReviewSurface | null | undefined,
      });
      return json(result);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/cards\/([^/]+)\/review\/restore$/,
    handler: async (match, _search, init) => {
      const body = await readBody(init);
      const userId = await requireUserId();
      const restored = await restoreLocalReviewState(getPowerSync(), {
        userId,
        cardId: match[1],
        clozeOrd: typeof body.cloze_ord === "number" ? body.cloze_ord : 0,
        reviewState:
          (body.review_state as CardReviewRow | null | undefined) ?? null,
        logId: typeof body.log_id === "string" ? body.log_id : undefined,
        logAction: body.log_action === "insert" ? "insert" : "delete_latest",
        log: body.log as Record<string, unknown> | undefined,
      });
      return json(restored);
    },
  },
  {
    method: "PATCH",
    pattern: /^\/api\/cards\/([^/]+)\/suspend$/,
    handler: async (match, _search, init, ctx) => {
      const body = await readBody(init);
      const userId = await requireUserId();
      const suspended = body.suspended === true;
      const gone = await cardGoneResponse(match[1], ctx);
      if (gone !== undefined) return gone;
      await suspendLocalCard(getPowerSync(), {
        userId,
        cardId: match[1],
        suspended,
      });
      return json({ suspended });
    },
  },
  // Exams are read-only offline: the list, an exam's page and its study queue
  // come from the replica, built by the same planner the server uses. Answers
  // go through the card review route above, marked as exam study.
  //
  // Exams are made on the server and sync down afterwards, so the replica can
  // be missing one that exists. While online that is the server's question to
  // answer: returning nothing here lets the request go to the network.
  {
    method: "GET",
    pattern: /^\/api\/exams$/,
    handler: async (_match, _search, _init, ctx) => {
      const payload = await getLocalExamList(getPowerSync());
      if (payload.exams.length === 0 && ctx.askServer) return serverAfterUploads();
      return json(payload);
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/exams\/([^/]+)\/queue$/,
    handler: async (match, search, _init, ctx) => {
      const limit = pageSize(search.get("limit"));
      const payload = await getLocalExamQueue(getPowerSync(), match[1], {
        limit: queueReadSize(limit),
      });
      if (!payload) {
        return ctx.askServer ? serverAfterUploads() : json({ error: "Exam not found" }, 404);
      }
      return json(playablePage(payload, limit));
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/exams\/([0-9a-f-]{36})$/,
    handler: async (match, _search, _init, ctx) => {
      const payload = await getLocalExamDetail(getPowerSync(), match[1]);
      if (!payload) {
        return ctx.askServer ? serverAfterUploads() : json({ error: "Exam not found" }, 404);
      }
      return json(payload);
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/browse\/cards$/,
    handler: async (_match, search) => {
      const limit = search.get("limit");
      const offset = search.get("offset");
      const state = search.get("state");
      const idList = (key: string, max: number) => {
        const ids = (search.get(key) ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean)
          .slice(0, max);
        return ids.length > 0 ? ids : undefined;
      };
      // Includes the Create page's source, run and single-card filters, as the
      // server reads them. Left out, a source's cards came back as the whole
      // deck, and "Select all" over one source selected (then deleted) it all.
      const scope = {
        deck_id: search.get("deck_id") ?? undefined,
        tag: search.get("tag") ?? undefined,
        q: search.get("q") ?? undefined,
        state: state === "active" || state === "suspended" ? state : undefined,
        source_id: search.get("source_id") ?? undefined,
        job_ids: idList("job_ids", 50),
        card_ids: idList("card_ids", 200),
      } as const;
      // "Select all" wants every matching card's id, not a page of cards.
      if (search.get("select_all") === "1") {
        return json(await browseLocalCardTargets(getPowerSync(), scope));
      }
      return json(
        await browseLocalCards(getPowerSync(), {
          ...scope,
          sort: search.get("sort") ?? undefined,
          limit: limit ? Number.parseInt(limit, 10) : undefined,
          offset: offset ? Number.parseInt(offset, 10) : undefined,
          filters: search.get("filters") === "1",
        }),
      );
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/browse\/filters$/,
    handler: async (_match, search) => {
      const filters = await getLocalBrowseFilters(
        getPowerSync(),
        search.get("deck_id") ?? undefined,
      );
      return json({ filters });
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/browse\/tags$/,
    handler: async (_match, search) => {
      const limit = Number.parseInt(search.get("limit") ?? "", 10);
      const q = search.get("q") ?? undefined;
      return json(
        await getLocalTagOptions(getPowerSync(), {
          deck_id: search.get("deck_id") ?? undefined,
          q,
          tree: search.get("tree") === "1" && !q?.trim(),
          parent: search.get("parent") ?? undefined,
          limit: Number.isFinite(limit) ? limit : undefined,
        }),
      );
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/browse\/batch$/,
    handler: async (_match, _search, init, ctx) => {
      const body = await readBody(init);
      // Online, every bulk action goes to the server, which does a few hundred
      // cards per request. Done here, each card was its own local write and its
      // own upload, so suspending a few thousand cards took many minutes to
      // reach the server and other devices; the replica catches up from sync.
      // Moving and tagging are the server's to decide: a move depends on which
      // decks follow a Community deck and on where a card's images are kept.
      // Suspend and delete wait their turn behind local writes still queued.
      if (isNewCardMove(body.action) || body.action === "restore_order") {
        if (ctx.askServer && !(await hasPendingPowerSyncWrites())) return null;
        if (body.action === "restore_order") {
          const positions = Array.isArray(body.positions) ? (body.positions as CardPosition[]) : [];
          await restoreLocalCardPositions(getPowerSync(), positions);
          return json({ restored: positions.length });
        }
        const ids = Array.isArray(body.card_ids) ? (body.card_ids as string[]) : [];
        return json(await moveLocalNewCards(getPowerSync(), { cardIds: ids, move: body.action }));
      }
      const serverOnly = body.action === "move" || body.action === "tag" || body.action === "untag";
      if (ctx.askServer && (serverOnly || !(await hasPendingPowerSyncWrites()))) return null;
      if (serverOnly) {
        return json({ error: "Moving and tagging cards needs a connection." }, 503);
      }
      const userId = await requireUserId();
      const action = body.action as "suspend" | "unsuspend" | "delete";
      const cardIds = Array.isArray(body.card_ids)
        ? body.card_ids.filter((id): id is string => typeof id === "string")
        : [];
      if (
        !["suspend", "unsuspend", "delete"].includes(action) ||
        cardIds.length === 0
      ) {
        return json({ error: "Invalid body" }, 400);
      }
      await batchLocalCardAction(getPowerSync(), { userId, action, cardIds });
      return json({ ok: true });
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/cards$/,
    replayUnsafe: true,
    handler: async (_match, _search, init, ctx) => {
      const body = await readBody(init);
      if (typeof body.project_id !== "string") {
        return json({ error: "Invalid body" }, 400);
      }
      let created: { id: string; job_id: string };
      try {
        created = await createLocalCard(getPowerSync(), {
          userId: await requireUserId(),
          projectId: body.project_id,
          sourceId: typeof body.source_id === "string" ? body.source_id : null,
          type: body.type as "basic" | "cloze" | "image-occlusion" | undefined,
          front: (body.front as string | null | undefined) ?? null,
          back: (body.back as string | null | undefined) ?? null,
          cloze_text: (body.cloze_text as string | null | undefined) ?? null,
          extra: (body.extra as string | null | undefined) ?? null,
          tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
          occlusion_data: body.occlusion_data,
          source_ref: (body.source_ref as string | null | undefined) ?? null,
          source_quote: (body.source_quote as string | null | undefined) ?? null,
          append: body.append === true,
        });
      } catch (error) {
        if (!(error instanceof LocalCardParentMissingError)) throw error;
        // The replica can trail a deck or source made a moment ago on the
        // server; online, the server knows whether it exists.
        if (ctx.askServer) return null;
        return json({ error: error.message }, 404);
      }
      const card = await getLocalBrowseCard(getPowerSync(), created.id);
      return json(card ?? { id: created.id });
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/cards\/([^/]+)$/,
    handler: async (match, _search, _init, ctx) => {
      const card = await getLocalBrowseCard(getPowerSync(), match[1]);
      if (!card) return ctx.askServer ? null : json({ error: "Card not found" }, 404);
      return json(card);
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/cards\/([^/]+)$/,
    handler: async (match, _search, init, ctx) => {
      const body = await readBody(init);
      // A card the list showed from the server (a finished import or run)
      // may not have reached the replica yet; the server can still edit it.
      const gone = await cardGoneResponse(match[1], ctx);
      if (gone !== undefined) return gone;
      await updateLocalCard(
        getPowerSync(),
        match[1],
        body as LocalCardUpdateFields,
      );
      const card = await getLocalBrowseCard(getPowerSync(), match[1]);
      if (!card) return json({ error: "Card not found" }, 404);
      return json(card);
    },
  },
  {
    method: "DELETE",
    pattern: /^\/api\/cards\/([^/]+)$/,
    handler: async (match, _search, _init, ctx) => {
      // Deleting a card that is not here yet did nothing and said it worked:
      // the row left the list and was back after a reload.
      if (ctx.askServer && !(await localCardExists(getPowerSync(), match[1]))) return null;
      await deleteLocalCard(getPowerSync(), match[1]);
      return new Response(null, { status: 204 });
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/sources\/([^/]+)\/document$/,
    handler: async (match) => {
      // Unseeded documents need server-side extraction; fall through.
      const doc = await getLocalSourceDocument(getPowerSync(), match[1]);
      if (!doc) return null;
      return json({
        content: doc.content,
        sourceType: doc.sourceType,
        contentEditedAt: doc.contentEditedAt,
        seeded: false,
      });
    },
  },
  {
    method: "PUT",
    pattern: /^\/api\/sources\/([^/]+)\/document$/,
    handler: async (match, _search, init, ctx) => {
      // Online, the server saves it: it refuses a save made over a version
      // another device has since replaced, and says so. A save queued here
      // uploads as a plain update and would overwrite that newer text.
      if (ctx.askServer) return null;
      const body = await readBody(init);
      const content = body.content as JSONContent | undefined;
      if (!content || typeof content !== "object" || content.type !== "doc") {
        return json({ error: "A ProseMirror doc is required" }, 400);
      }
      const expectedEditedAt = body.contentEditedAt;
      if (expectedEditedAt === undefined) {
        return json(
          { error: "Reload the document before saving: contentEditedAt is required." },
          428,
        );
      }
      if (expectedEditedAt !== null && typeof expectedEditedAt !== "string") {
        return json({ error: "contentEditedAt must be a string or null" }, 400);
      }
      try {
        const result = await saveLocalSourceDocument(getPowerSync(), {
          sourceId: match[1],
          content,
          rawText: sourceDocToPlainText(content),
          expectedEditedAt,
        });
        return json({ ok: true, contentEditedAt: result.contentEditedAt });
      } catch (error) {
        if (!(error instanceof SourceDocumentConflictError)) throw error;
        return json({ error: error.message, contentEditedAt: error.currentEditedAt }, 409);
      }
    },
  },
];

/** How long an online read waits on the local replica before asking the server. */
const ONLINE_READ_REPLICA_WAIT_MS = 300;

/** `promise`'s value, or `fallback` if it hasn't settled within `ms` (or fails). */
function settleWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * Serve core study/exam/browse/dashboard API routes from the local PowerSync
 * replica when offline-first mode is configured. Returns null when the URL
 * isn't handled locally, so the caller falls through to the network.
 */
export async function tryLocalApi(
  input: string,
  init?: RequestInit,
  forceLocal = false,
): Promise<Response | null> {
  if (!offlineEnabled) return null;
  const method = (init?.method ?? "GET").toUpperCase();
  // An online read goes to the server unless local writes are still queued,
  // so it shouldn't wait long on the replica to find that out. Opening it can
  // take many seconds while sync applies a large collection, or while another
  // tab holds the database, and every page read used to wait for it.
  const onlineRead = method === "GET" && !forceLocal && navigator.onLine;
  let ready: boolean;
  try {
    ready = onlineRead
      ? await settleWithin(ensurePowerSyncAccountReady(), ONLINE_READ_REPLICA_WAIT_MS, false)
      : await ensurePowerSyncAccountReady();
  } catch (error) {
    // The database on this browser still holds another account's unsent
    // changes, so it cannot be used for this one. That is no reason to refuse
    // a request the server can take: online, everything goes there.
    if (navigator.onLine && !forceLocal) return null;
    throw error;
  }
  if (!ready) return null;
  let url: URL;
  try {
    url = new URL(input, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;

  const hasPendingWrites = onlineRead
    ? await settleWithin(hasPendingPowerSyncWrites(), ONLINE_READ_REPLICA_WAIT_MS, false)
    : await hasPendingPowerSyncWrites();
  // Keep the server authoritative while online. A PowerSync connection can
  // open before its initial sync has populated SQLite; treating "connected" as
  // "ready" caused empty local results to replace real decks, cards, and notes.
  // Pending writes are the exception: local reads preserve read-your-writes
  // until the upload queue drains instead of flashing stale server data.
  // A read that failed on the network falls back to the replica. On a device
  // still downloading its first copy that replica is partial: a few decks and
  // low counts, shown as if complete. Online, the error is the honest answer.
  if (method === "GET" && forceLocal && navigator.onLine && !hasPowerSyncSyncedOnce()) {
    return null;
  }
  if (
    method === "GET" &&
    !shouldUseLocalRead({
      online: navigator.onLine,
      forceLocal,
      hasPendingWrites,
    })
  ) {
    return null;
  }

  // Before the first sync, existing rows may not be present locally yet.
  // Send online mutations to the server until the replica is ready. If the
  // request races with a network outage, apiFetch retries here with forceLocal.
  if (
    method !== "GET" &&
    !shouldUseLocalWrite({
      online: navigator.onLine,
      forceLocal,
      hasPendingWrites,
      hasSyncedData: hasSyncedPowerSyncData(),
      hasSyncedOnce: hasPowerSyncSyncedOnce(),
    })
  ) {
    return null;
  }

  for (const route of routes) {
    if (route.method !== method) continue;
    if (forceLocal && route.replayUnsafe) continue;
    const match = url.pathname.match(route.pattern);
    if (!match) continue;
    try {
      const response = await route.handler(match, url.searchParams, init, {
        askServer: navigator.onLine && !forceLocal,
      });
      if (response) return response;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Local request failed";
      return json({ error: message }, 500);
    }
  }
  return null;
}
