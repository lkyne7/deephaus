import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeForPostgres } from "@deephaus/pdf-extraction";
import {
  assignOcclusionOrdinals,
  buildOcclusionCardFront,
  type ImageOcclusionData,
  type SourceType,
  type TextChunk,
} from "@deephaus/shared";
import { getEffectivePlan, planIncludes } from "@/lib/billing/access";
import {
  isAiCreditsExhaustedError,
  releaseAiCredits,
  reserveAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";
import { detectOcclusionRegions } from "@/lib/occlusion/detect";
import { AUTO_OCCLUSION_CREDITS, occlusionKeys } from "@/lib/occlusion/detect-for-user";
import {
  diagramsLeftNote,
  placeFigures,
  sourceDocumentFigures,
  spreadEvenly,
  type DocumentFigure,
} from "@/lib/occlusion/document-figures";
import { downloadFigure, ownedImageDownloadUrl, scoreSourceFigureUrls } from "@/lib/occlusion/figure-finder";
import { parseSegmentPageRange } from "@/lib/sources/chunks";
import { occlusionCreditKey, settleWithin } from "@/lib/jobs/run-state";
import type { PersistedChunk } from "@/lib/sources/source-chunks";
import { buildSourceDocument } from "@/lib/sources/source-document";

/** Most diagrams one run turns into cards; a later run picks up the rest. */
export const MAX_OCCLUSION_CARDS_PER_RUN = 40;
/** How long a run may spend finding which pictures are labelled diagrams (free OCR). */
const SCORE_BUDGET_MS = 50_000;
/** The whole step ends by then, so it never holds up a run's text cards for long. */
const STEP_BUDGET_MS = 170_000;
/** One picture gets this long; a reader that hangs must not take the others with it. */
const PICTURE_TIMEOUT_MS = 60_000;
/** Past this the step is over whatever is still under way, so the run can move on. */
const HARD_STOP_MS = STEP_BUDGET_MS + 30_000;
const SCORE_CONCURRENCY = 3;
const DETECT_CONCURRENCY = 4;
/** A diagram needs this many labels to be worth a card. */
const MIN_LABELS = 2;
/** Occlusion cards sit after their section's text cards, in these sort slots. */
const OCCLUSION_SLOT_START = 200;
const FOREIGN_KEY_VIOLATION = "23503";

export type SourceOcclusionResult = {
  cards: number;
  /** Something the learner should know, such as a plan or usage limit. */
  note: string | null;
};

export type SourceOcclusionRun = {
  /** Settles when the step is over. Never rejects. */
  done: Promise<SourceOcclusionResult>;
  /** Wind down: the run failed or was stopped. */
  stop(): void;
  /** Close the usage record once `done` has settled: charge for kept cards, or hand it all back. */
  close(keepCards: boolean): Promise<void>;
};

export type SourceOcclusionInput = {
  jobId: string;
  userId: string;
  projectId: string;
  source: {
    id: string;
    type: SourceType;
    raw_text: string | null;
    storage_path: string | null;
    extract_images?: boolean | null;
    edited_content: unknown;
  };
  /** The sections this run writes cards for, in order. */
  chunks: TextChunk[];
  /** True when the run covers only part of the source. */
  partial: boolean;
  chunkById: ReadonlyMap<number, PersistedChunk>;
  /** Sort order for a card in the given section and slot. */
  sortOrderFor: (chunkPosition: number, slot: number) => number;
  shouldStop: () => Promise<boolean>;
};

/** The source's document, built and saved first for a file nobody has opened yet. */
async function sourceDocument(supabase: SupabaseClient, input: SourceOcclusionInput): Promise<unknown> {
  const { source } = input;
  if (source.edited_content) return source.edited_content;
  if (!source.storage_path || (source.type !== "docx" && source.type !== "pptx" && source.type !== "pdf")) {
    return null;
  }
  const { content } = await buildSourceDocument(supabase, input.userId, {
    id: source.id,
    type: source.type,
    raw_text: source.raw_text,
    storage_path: source.storage_path,
    extract_images: source.extract_images,
  });
  // Only if still unbuilt, so a document the learner opened meanwhile is kept.
  const { data } = await supabase
    .from("sources")
    .update({ edited_content: sanitizeForPostgres(content) })
    .eq("id", source.id)
    .is("edited_content", null)
    .select("id");
  if (data?.length) return content;
  const { data: current } = await supabase.from("sources").select("edited_content").eq("id", source.id).maybeSingle();
  return current?.edited_content ?? content;
}

/** Pictures this deck already has an occlusion card for. */
async function cardedImageUrls(supabase: SupabaseClient, projectId: string): Promise<Set<string>> {
  const urls = new Set<string>();
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await supabase
      .from("cards")
      .select("image_url:occlusion_data->>imageUrl, generation_jobs!inner(sources!inner(project_id))")
      .eq("type", "image-occlusion")
      .eq("generation_jobs.sources.project_id", projectId)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error || !data?.length) break;
    for (const row of data as Array<{ image_url: string | null }>) if (row.image_url) urls.add(row.image_url);
    if (data.length < 1000) break;
  }
  return urls;
}

/**
 * Make image-occlusion cards from the labelled diagrams in a source, alongside
 * a run's text cards ("Image Occlusion" under Card types). The free figure
 * finder picks which pictures are diagrams; the occlusion model then chooses
 * the labels to hide, and each diagram becomes one card saved beside the text
 * cards of its page. Best effort: nothing here fails the run.
 */
export function startSourceOcclusion(supabase: SupabaseClient, input: SourceOcclusionInput): SourceOcclusionRun {
  const started = Date.now();
  const creditKey = occlusionCreditKey(input.jobId);
  let stopped = false;
  let reserved = false;
  let cards = 0;

  const outOfTime = () => stopped || Date.now() - started > STEP_BUDGET_MS;

  const run = async (): Promise<SourceOcclusionResult> => {
    const keys = occlusionKeys();
    if (!keys || input.chunks.length === 0) return { cards: 0, note: null };
    if (!planIncludes(await getEffectivePlan(input.userId), "plus")) {
      return { cards: 0, note: "Image Occlusion cards need the Plus plan." };
    }

    const figures = sourceDocumentFigures(await sourceDocument(supabase, input));
    if (figures.length === 0) return { cards: 0, note: null };

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    const carded = await cardedImageUrls(supabase, input.projectId);
    const placed = placeFigures(
      figures,
      input.chunks.map((chunk) => ({ pages: parseSegmentPageRange(chunk.sourceRef), text: chunk.text })),
      input.partial,
    ).filter(
      ({ figure }) =>
        !carded.has(figure.imageUrl) && ownedImageDownloadUrl(figure.imageUrl, input.userId, supabaseUrl) !== null,
    );
    if (placed.length === 0) return { cards: 0, note: null };

    const rows = await scoreSourceFigureUrls(
      supabase,
      input.source.id,
      input.userId,
      placed.map(({ figure }) => figure.imageUrl),
      {
        supabaseUrl,
        concurrency: SCORE_CONCURRENCY,
        shouldStop: () => stopped || Date.now() - started > SCORE_BUDGET_MS,
      },
    );
    const found = placed.filter(({ figure }) => rows.get(figure.imageUrl)?.is_diagram);
    let diagrams = spreadEvenly(found, MAX_OCCLUSION_CARDS_PER_RUN);
    if (diagrams.length === 0 || outOfTime() || (await input.shouldStop())) return { cards: 0, note: null };

    // One reservation for the step; it is settled for the cards actually made.
    const reserve = (count: number) =>
      reserveAiCredits({
        userId: input.userId,
        idempotencyKey: creditKey,
        action: "cards:auto-occlusion",
        reservedCredits: count * AUTO_OCCLUSION_CREDITS,
        metadata: { job_id: input.jobId, source_id: input.source.id, images: count },
      });
    try {
      await reserve(diagrams.length);
    } catch (error) {
      if (!isAiCreditsExhaustedError(error)) throw error;
      const affordable = Math.floor((error.allowance - error.consumed) / AUTO_OCCLUSION_CREDITS);
      if (affordable < 1) return { cards: 0, note: "Image Occlusion cards were skipped: the usage limit was reached." };
      diagrams = diagrams.slice(0, affordable);
      await reserve(diagrams.length);
    }
    reserved = true;

    /** How many occlusion cards each section has so far, for their sort slots. */
    const slotByPosition = new Map<number, number>();
    for (const diagram of diagrams) {
      const slot = slotByPosition.get(diagram.position) ?? 0;
      slotByPosition.set(diagram.position, slot + 1);
      (diagram as typeof diagram & { slot: number }).slot = slot;
    }

    let next = 0;
    const worker = async () => {
      while (next < diagrams.length) {
        const diagram = diagrams[next++] as (typeof diagrams)[number] & { slot: number };
        if (outOfTime() || (await input.shouldStop())) return;
        try {
          if (await makeCard(diagram.figure, diagram.position, diagram.slot)) cards += 1;
        } catch (error) {
          console.warn("[source-occlusion] picture failed:", error instanceof Error ? error.message : error);
        }
      }
    };

    const makeCard = async (figure: DocumentFigure, position: number, slot: number): Promise<boolean> => {
      const downloadUrl = ownedImageDownloadUrl(figure.imageUrl, input.userId, supabaseUrl);
      if (!downloadUrl) return false;
      const detection = await settleWithin(
        (async () => detectOcclusionRegions(await downloadFigure(downloadUrl), { keys }))(),
        PICTURE_TIMEOUT_MS,
        () => {
          throw new Error("reading the picture took too long");
        },
      );
      // Only the model's pick is good enough to save unreviewed; OCR guesses are not.
      if (detection.engine !== "model") return false;
      const rects = assignOcclusionOrdinals(detection.rects);
      if (rects.length < MIN_LABELS) {
        // Not a diagram after all: remember, so later runs don't read it again.
        await supabase
          .from("source_figures")
          .update({ is_diagram: false })
          .eq("source_id", input.source.id)
          .eq("image_url", figure.imageUrl);
        return false;
      }
      if (stopped) return false;

      const chunk = input.chunks[position];
      const persisted = chunk ? (input.chunkById.get(chunk.index) ?? null) : null;
      const occlusion_data: ImageOcclusionData = { imageUrl: figure.imageUrl, rects };
      const row = {
        job_id: input.jobId,
        type: "image-occlusion" as const,
        front: buildOcclusionCardFront(figure.imageUrl, figure.header),
        back: null,
        cloze_text: null,
        extra: null,
        occlusion_data,
        tags: [] as string[],
        sort_order: input.sortOrderFor(position, OCCLUSION_SLOT_START + slot),
        source_chunk_id: persisted?.id ?? null,
        source_ref:
          figure.page !== null && chunk && parseSegmentPageRange(chunk.sourceRef)
            ? chunk.sourceRef.replace(/::Page\d+(?:-\d+)?$/, `::Page${figure.page}`)
            : (chunk?.sourceRef ?? persisted?.source_ref ?? null),
        source_quote: null,
      };
      let { error } = await supabase.from("cards").insert(row);
      if (error?.code === FOREIGN_KEY_VIOLATION && row.source_chunk_id) {
        ({ error } = await supabase.from("cards").insert({ ...row, source_chunk_id: null }));
      }
      if (error) throw new Error(error.message);
      return true;
    };

    await Promise.all(Array.from({ length: Math.min(DETECT_CONCURRENCY, diagrams.length) }, worker));
    return { cards, note: found.length > diagrams.length ? diagramsLeftNote(cards, found.length) : null };
  };

  const done = settleWithin(
    run().catch((error): SourceOcclusionResult => {
      console.warn("[source-occlusion] step failed:", error instanceof Error ? error.message : error);
      return { cards, note: null };
    }),
    HARD_STOP_MS,
    (): SourceOcclusionResult => {
      // Something hung (a picture reader that never answered). Keep what was made.
      console.warn("[source-occlusion] step ran out of time; keeping", cards, "cards");
      stopped = true;
      return { cards, note: null };
    },
  );

  return {
    done,
    stop() {
      stopped = true;
    },
    async close(keepCards) {
      if (!reserved) return;
      reserved = false;
      try {
        if (keepCards && cards > 0) {
          await settleAiCredits({
            userId: input.userId,
            idempotencyKey: creditKey,
            chargedCredits: cards * AUTO_OCCLUSION_CREDITS,
          });
        } else {
          await releaseAiCredits({ userId: input.userId, idempotencyKey: creditKey });
        }
      } catch (error) {
        console.error("[source-occlusion] failed to close the usage record", error);
      }
    },
  };
}
