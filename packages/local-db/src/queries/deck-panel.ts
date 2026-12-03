import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { parseGenerationSettings, type ReviewOrderSettings } from "@deephaus/shared";
import { getLocalStudySettings, getLocalUserFsrsWeights } from "./dashboard";
import { resolveLocalDeckSettings } from "./session";

const SAMPLE_CARDS = 3;

const SOURCE_TITLES: Record<string, string> = {
  text: "Pasted text",
  youtube: "YouTube transcript",
  notion: "Notion page",
  video: "Video transcript",
  xlsx: "Spreadsheet",
  website: "Website",
};

/**
 * Local replica of GET /api/decks/{id}/summary, for the Decks page's side
 * panel offline: a few cards, the sources, the study settings and the latest
 * generation run. Community state lives on the server only and is left null,
 * so the panel's sharing actions still need a connection.
 *
 * A hand-made deck keeps its cards under an empty text source, which the
 * server hides by its empty text. Source text is not synced, so here a text
 * source is listed when something else shows it was really added: a title, an
 * edit, or a generation run that used the model.
 */
export interface LocalDeckPanelSummary {
  id: string;
  settings: {
    desiredRetention: number;
    newCardsPerDay: number;
    hasCustomFsrsParams: boolean;
  };
  studySettings: {
    deck: {
      desiredRetention: number;
      newCardsPerDay: number;
      useGlobalFsrsSettings?: boolean;
      fsrsParams?: number[];
      reviewOrder: ReviewOrderSettings;
    };
    global: {
      desiredRetention: number;
      newCardsPerDay: number;
      reviewOrder: ReviewOrderSettings;
    };
    hasOptimizedParams: boolean;
  };
  job: { id: string; status: string; error: string | null; progress: number } | null;
  sampleCards: Array<{
    id: string;
    type: string;
    front: string | null;
    back: string | null;
    cloze_text: string | null;
    extra: string | null;
  }>;
  sources: Array<{ id: string; type: string; title: string; cardCount: number }>;
  publication: null;
  subscription: null;
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function getLocalDeckPanelSummary(
  db: AbstractPowerSyncDatabase,
  deckId: string,
): Promise<LocalDeckPanelSummary | null> {
  const project = await db.getOptional<{ id: string; settings: string | null }>(
    `SELECT id, settings FROM projects WHERE id = ?`,
    [deckId],
  );
  if (!project) return null;

  const [global, userWeights, cards, sources, jobs] = await Promise.all([
    getLocalStudySettings(db),
    getLocalUserFsrsWeights(db),
    // Jobs first, then each job's cards by index: a join from cards scans them all.
    db.getAll<Record<string, unknown>>(
      `SELECT c.id, c.type, c.front, c.back, c.cloze_text, c.extra
       FROM (SELECT gj.id AS id FROM sources s JOIN generation_jobs gj ON gj.source_id = s.id
             WHERE s.project_id = ?) j
       JOIN cards c ON c.job_id = j.id
       ORDER BY c.sort_order ASC LIMIT ${SAMPLE_CARDS}`,
      [deckId],
    ),
    db.getAll<Record<string, unknown>>(
      `SELECT s.id, s.type, s.title,
              (SELECT COUNT(*) FROM generation_jobs gj JOIN cards c ON c.job_id = gj.id
               WHERE gj.source_id = s.id) AS card_count
       FROM sources s
       WHERE s.project_id = ?
         AND s.type NOT IN ('topic', 'apkg')
         AND (s.type <> 'text' OR COALESCE(s.raw_text, '') <> ''
              OR COALESCE(TRIM(s.title), '') <> '' OR s.content_edited_at IS NOT NULL
              OR EXISTS (SELECT 1 FROM generation_jobs gj
                         WHERE gj.source_id = s.id
                           AND (COALESCE(gj.token_usage, 0) > 0 OR gj.credit_transaction_id IS NOT NULL)))
       ORDER BY s.created_at DESC`,
      [deckId],
    ),
    db.getAll<Record<string, unknown>>(
      `SELECT gj.id, gj.status, gj.error, gj.progress
       FROM sources s JOIN generation_jobs gj ON gj.source_id = s.id
       WHERE s.project_id = ?
       ORDER BY gj.created_at DESC LIMIT 1`,
      [deckId],
    ),
  ]);

  const resolved = resolveLocalDeckSettings(project.settings, global);
  // The deck's own numbers, before a deck that follows the defaults takes theirs.
  let own = { desiredRetention: resolved.desiredRetention, newCardsPerDay: resolved.newCardsPerDay };
  try {
    const parsed = parseGenerationSettings(parseJson(project.settings) ?? {});
    own = { desiredRetention: parsed.desiredRetention, newCardsPerDay: parsed.newCardsPerDay };
  } catch {
    // Unreadable settings fall back to the resolved values.
  }
  const job = jobs[0];

  return {
    id: deckId,
    settings: {
      desiredRetention: resolved.desiredRetention,
      newCardsPerDay: resolved.newCardsPerDay,
      hasCustomFsrsParams: Boolean(resolved.fsrsParams?.length),
    },
    studySettings: {
      deck: {
        ...own,
        useGlobalFsrsSettings: resolved.useGlobalFsrsSettings,
        fsrsParams: resolved.fsrsParams,
        reviewOrder: resolved.reviewOrder,
      },
      global: {
        desiredRetention: global.desired_retention,
        newCardsPerDay: global.new_cards_per_day,
        reviewOrder: global.review_order,
      },
      hasOptimizedParams: Boolean(userWeights.fsrs7),
    },
    job: job
      ? {
          id: String(job.id),
          status: String(job.status),
          error: (job.error as string | null) ?? null,
          progress: Number(job.progress ?? 0),
        }
      : null,
    sampleCards: cards.map((card) => ({
      id: String(card.id),
      type: String(card.type),
      front: (card.front as string | null) ?? null,
      back: (card.back as string | null) ?? null,
      cloze_text: (card.cloze_text as string | null) ?? null,
      extra: (card.extra as string | null) ?? null,
    })),
    sources: sources.map((row) => {
      const type = String(row.type);
      const title = typeof row.title === "string" ? row.title.trim() : "";
      return {
        id: String(row.id),
        type,
        title: title || SOURCE_TITLES[type] || "Document",
        cardCount: Number(row.card_count ?? 0),
      };
    }),
    publication: null,
    subscription: null,
  };
}
