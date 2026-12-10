import { occlusionOrdinals, parseImageOcclusionData } from "@deephaus/shared";
import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { getLocalStudySettings } from "../queries/dashboard";
import { getLocalDeckSettings, suspendLocalCard } from "../queries/session";
import { generateUuid } from "../uuid";

export interface LocalCardUpdateFields {
  type?: "basic" | "cloze" | "image-occlusion";
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
  tags?: string[];
  occlusion_data?: unknown;
  one_by_one?: boolean;
  source_chunk_id?: string | null;
  source_ref?: string | null;
  source_quote?: string | null;
}

const UPDATABLE_COLUMNS: Array<keyof LocalCardUpdateFields> = [
  "type",
  "front",
  "back",
  "cloze_text",
  "extra",
  "tags",
  "occlusion_data",
  "one_by_one",
  "source_chunk_id",
  "source_ref",
  "source_quote",
];

/** Edit card content locally; marks user_edited like PUT /api/cards/[id]. */
/**
 * Text pasted from a PDF can carry a NUL character. SQLite ends the text
 * there, so everything after it was lost on save, and Postgres refuses it.
 */
function withoutNul(text: string): string {
  return text.includes("\u0000") ? text.replaceAll("\u0000", "") : text;
}

export async function updateLocalCard(
  db: AbstractPowerSyncDatabase,
  cardId: string,
  fields: LocalCardUpdateFields,
): Promise<void> {
  const sets: string[] = ["user_edited = 1", "updated_at = ?"];
  const args: unknown[] = [new Date().toISOString()];
  for (const key of UPDATABLE_COLUMNS) {
    if (!(key in fields)) continue;
    sets.push(`${key} = ?`);
    const value = fields[key];
    if (key === "tags" || key === "occlusion_data") {
      args.push(value == null ? null : JSON.stringify(value));
    } else if (key === "one_by_one") {
      // Booleans are 0/1 in the replica; the connector turns them back for upload.
      args.push(value ? 1 : 0);
    } else {
      args.push(typeof value === "string" ? withoutNul(value) : (value ?? null));
    }
  }
  args.push(cardId);
  if (!("occlusion_data" in fields) || fields.occlusion_data == null) {
    await db.execute(`UPDATE cards SET ${sets.join(", ")} WHERE id = ?`, args);
    return;
  }
  await db.writeTransaction(async (tx) => {
    await tx.execute(`UPDATE cards SET ${sets.join(", ")} WHERE id = ?`, args);
    const card = await tx.getOptional<{ type: string | null }>(
      `SELECT type FROM cards WHERE id = ?`,
      [cardId],
    );
    if (card?.type === "image-occlusion")
      await reconcileLocalOcclusionReviews(tx, cardId, fields.occlusion_data);
  });
}

const OCCLUSION_REVIEW_COLUMNS = [
  "due",
  "stability",
  "difficulty",
  "elapsed_days",
  "scheduled_days",
  "learning_steps",
  "reps",
  "lapses",
  "state",
  "last_review",
  "stability_fast",
  "fsrs_version",
  "suspended",
] as const;

/**
 * Keep an image-occlusion card's schedules in step with its regions, as
 * PUT /api/cards/[id] does on the server (reconcileOcclusionStudyReviews). An
 * edit saved here only uploads the card, so without this a removed region kept
 * its schedule and stayed due with nothing hidden, and a region added to a
 * card already in review was served as a brand-new card.
 *
 * A card nobody has studied gets no rows: with none, every region is new.
 */
async function reconcileLocalOcclusionReviews(
  tx: Pick<AbstractPowerSyncDatabase, "getAll" | "execute">,
  cardId: string,
  occlusionData: unknown,
): Promise<void> {
  const data = parseImageOcclusionData(occlusionData);
  if (!data) return;
  const ords = occlusionOrdinals(data);
  const rows = await tx.getAll<Record<string, unknown>>(
    `SELECT * FROM card_reviews WHERE card_id = ?`,
    [cardId],
  );
  const byOrd = new Map(rows.map((row) => [Number(row.cloze_ord ?? 0), row]));
  const keep = new Set(ords);
  for (const [ord, row] of byOrd) {
    if (ord > 0 && !keep.has(ord))
      await tx.execute(`DELETE FROM card_reviews WHERE id = ?`, [row.id]);
  }
  const template = byOrd.get(ords[0] ?? 1) ?? byOrd.get(0) ?? null;
  if (!template || typeof template.user_id !== "string" || !template.due) return;
  const nowIso = new Date().toISOString();
  for (const ord of ords) {
    if (byOrd.has(ord)) continue;
    await tx.execute(
      `INSERT INTO card_reviews (
         id, card_id, user_id, cloze_ord, ${OCCLUSION_REVIEW_COLUMNS.join(", ")},
         version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ${OCCLUSION_REVIEW_COLUMNS.map(() => "?").join(", ")}, 0, ?, ?)`,
      [
        generateUuid(),
        cardId,
        template.user_id,
        ord,
        ...OCCLUSION_REVIEW_COLUMNS.map((column) => template[column] ?? null),
        nowIso,
        nowIso,
      ],
    );
  }
}

/**
 * Delete a card locally. Postgres cascades reviews and logs on the
 * server; locally we remove them explicitly so offline views stay consistent
 * (the duplicate uploaded deletes are idempotent).
 */
export async function deleteLocalCard(
  db: AbstractPowerSyncDatabase,
  cardId: string,
): Promise<void> {
  await db.writeTransaction(async (tx) => {
    await tx.execute(`DELETE FROM card_reviews WHERE card_id = ?`, [cardId]);
    await tx.execute(`DELETE FROM review_logs WHERE card_id = ?`, [cardId]);
    await tx.execute(`DELETE FROM cards WHERE id = ?`, [cardId]);
  });
}

/** Batch suspend/unsuspend/delete, mirroring POST /api/browse/batch. */
export async function batchLocalCardAction(
  db: AbstractPowerSyncDatabase,
  input: {
    userId: string;
    action: "suspend" | "unsuspend" | "delete";
    cardIds: string[];
  },
): Promise<void> {
  for (const cardId of input.cardIds) {
    if (input.action === "delete") {
      await deleteLocalCard(db, cardId);
    } else {
      await suspendLocalCard(db, {
        userId: input.userId,
        cardId,
        suspended: input.action === "suspend",
      });
    }
  }
}

export interface CreateLocalCardInput {
  projectId: string;
  type?: "basic" | "cloze" | "image-occlusion";
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
  tags?: string[];
  occlusion_data?: unknown;
  source_chunk_id?: string | null;
  source_ref?: string | null;
  source_quote?: string | null;
  /** True puts the card at the end of the deck; otherwise the "Add new cards" setting decides. */
  append?: boolean;
  /** Owner of any manual source created for a deck without generation jobs. */
  userId: string;
  /**
   * The source the card was made from (an occlusion drawn on its image, a card
   * written beside its document). The card joins that source's latest run, as
   * POST /api/cards does, instead of whichever source ran last.
   */
  sourceId?: string | null;
}

/** The deck or source a new card was meant for is not on this device. */
export class LocalCardParentMissingError extends Error {
  constructor(readonly parent: "deck" | "source") {
    super(parent === "deck" ? "Deck not found" : "Source not found");
  }
}

/**
 * Create a card locally, mirroring POST /api/cards: attach to the deck's most
 * recent generation job, creating a lightweight manual source/job when the
 * deck has none.
 */
export async function createLocalCard(
  db: AbstractPowerSyncDatabase,
  input: CreateLocalCardInput,
): Promise<{ id: string; job_id: string }> {
  const nowIso = new Date().toISOString();
  const cardId = generateUuid();

  // A deck deleted on another device: a card made for it would be refused by
  // the server and vanish at the next sync, after looking saved.
  const deck = await db.getOptional<{ id: string }>(
    `SELECT id FROM projects WHERE id = ?`,
    [input.projectId],
  );
  if (!deck) throw new LocalCardParentMissingError("deck");
  const sourceId = input.sourceId ?? null;
  if (sourceId) {
    const source = await db.getOptional<{ id: string }>(
      `SELECT id FROM sources WHERE id = ? AND project_id = ?`,
      [sourceId, input.projectId],
    );
    if (!source) throw new LocalCardParentMissingError("source");
  }

  const jobRow = sourceId
    ? await db.getOptional<{ id: string }>(
        `SELECT id FROM generation_jobs WHERE source_id = ?
         ORDER BY created_at DESC LIMIT 1`,
        [sourceId],
      )
    : await db.getOptional<{ id: string }>(
        `SELECT gj.id FROM generation_jobs gj
         JOIN sources s ON s.id = gj.source_id
         WHERE s.project_id = ?
         ORDER BY gj.created_at DESC
         LIMIT 1`,
        [input.projectId],
      );

  const insertAtTop =
    input.append !== true &&
    (await getLocalDeckSettings(db, input.projectId, await getLocalStudySettings(db))).reviewOrder
      .newCardPlacement === "start";
  const edgeRow = await db.getOptional<{ sort_order: number }>(
    `SELECT c.sort_order FROM cards c
     JOIN generation_jobs gj ON gj.id = c.job_id
     JOIN sources s ON s.id = gj.source_id
     WHERE s.project_id = ?
     ORDER BY c.sort_order ${insertAtTop ? "ASC" : "DESC"}
     LIMIT 1`,
    [input.projectId],
  );
  const edgeOrder = edgeRow?.sort_order;
  const sortOrder =
    edgeOrder == null ? 0 : insertAtTop ? edgeOrder - 1 : edgeOrder + 1;

  let jobId = jobRow?.id ?? null;

  await db.writeTransaction(async (tx) => {
    if (!jobId) {
      let jobSourceId = sourceId;
      if (!jobSourceId) {
        jobSourceId = generateUuid();
        // user_id must be set locally: the server trigger only heals the first
        // INSERT, and a retried upsert with user_id null violates NOT NULL/RLS
        // and wedges the upload queue.
        await tx.execute(
          `INSERT INTO sources (id, project_id, user_id, type, raw_text, created_at)
           VALUES (?, ?, ?, 'text', '', ?)`,
          [jobSourceId, input.projectId, input.userId, nowIso],
        );
      }
      jobId = generateUuid();
      await tx.execute(
        `INSERT INTO generation_jobs (id, source_id, status, progress, created_at, updated_at)
         VALUES (?, ?, 'ready', 100, ?, ?)`,
        [jobId, jobSourceId, nowIso, nowIso],
      );
    }

    await tx.execute(
      `INSERT INTO cards (
         id, job_id, type, front, back, cloze_text, extra, tags, sort_order,
         user_edited, occlusion_data, source_chunk_id, source_ref, source_quote,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      [
        cardId,
        jobId,
        input.type ?? "basic",
        input.front == null ? null : withoutNul(input.front),
        input.back == null ? null : withoutNul(input.back),
        input.cloze_text == null ? null : withoutNul(input.cloze_text),
        input.extra == null ? null : withoutNul(input.extra),
        JSON.stringify(input.tags ?? []),
        sortOrder,
        input.occlusion_data == null ? null : JSON.stringify(input.occlusion_data),
        input.source_chunk_id ?? null,
        input.source_ref ?? null,
        input.source_quote ?? null,
        nowIso,
        nowIso,
      ],
    );
  });

  return { id: cardId, job_id: jobId! };
}
