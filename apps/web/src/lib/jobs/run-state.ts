import { z } from "zod";
import type { NewCardPlace } from "@/lib/cards/new-card-place";

/**
 * A long run is written in steps: one server call may only work for a few
 * minutes, and a whole textbook takes longer than that. Each step writes the
 * sections it has time for and hands the rest, with these running totals, to
 * the next.
 */
export const generationRunStateSchema = z.object({
  /** Which step comes next; the first hand-off carries 1. */
  step: z.number().int().min(1).max(1000),
  /** Chunk indices still to write. */
  pending: z.array(z.number().int().min(0)).min(1).max(50_000),
  /**
   * The deck's lowest sort position when the run began, for a run whose cards go
   * before the deck's own, so every step's cards line up.
   */
  existingMin: z.number().nullable(),
  /** The same for a run whose cards go after them: the deck's highest position. */
  existingMax: z.number().nullable().optional(),
  tokenUsage: z.number().min(0),
  /** Sections the model failed on so far. */
  failedChunks: z.number().int().min(0),
  /** Which sections those were, so the run can be continued over them. */
  failed: z.array(z.number().int().min(0)).max(50_000).optional(),
  /** Text cards saved by earlier steps. */
  savedCards: z.number().int().min(0),
  occlusionCards: z.number().int().min(0),
  occlusionNote: z.string().max(600).nullable(),
  /** The source the run writes from. Deleting it hands the job to another source of the deck. */
  sourceId: z.string().max(64).optional(),
});

export type GenerationRunState = z.infer<typeof generationRunStateSchema>;

/** Where a run's cards go, as its state carries it from step to step. */
export function placeRunState(place: NewCardPlace): Pick<GenerationRunState, "existingMin" | "existingMax"> {
  return place.placement === "end"
    ? { existingMin: null, existingMax: place.edge }
    : { existingMin: place.edge };
}

export function runStatePlace(state: Pick<GenerationRunState, "existingMin" | "existingMax">): NewCardPlace {
  return state.existingMax != null
    ? { placement: "end", edge: state.existingMax }
    : { placement: "start", edge: state.existingMin };
}

/** The usage a run holds for its picture cards, apart from the hold for its text cards. */
export const occlusionCreditKey = (jobId: string) => `generation-occlusion:${jobId}`;

/** Far more steps than any book needs; a run that reaches it is going nowhere. */
export const MAX_RUN_STEPS = 100;

/**
 * How long a step keeps starting new sections. With the grace below and the
 * closing work it stays inside the 300 s a server call is allowed.
 */
const DEFAULT_STEP_WORK_MS = 150_000;

/** Requests still under way this long after a step stopped starting sections are ended; their sections move to the next step. */
export const STEP_GRACE_MS = 75_000;

/**
 * At Extra high a full section in one card type takes up to about 80 s (2026-12-10),
 * past the grace. Such a step stops starting sections this much earlier and gives
 * the open ones this much longer, so it ends when any other step would.
 */
const LONG_SECTION_SHIFT_MS = 40_000;

export function stepWorkMs(env: Record<string, string | undefined> = process.env): number {
  const seconds = Number(env.GENERATION_STEP_SECONDS);
  return Number.isFinite(seconds) && seconds >= 5 && seconds <= 600 ? seconds * 1000 : DEFAULT_STEP_WORK_MS;
}

/** A step always gets this long to write, however long it took to get ready. */
const MIN_STEP_WRITE_MS = 30_000;

/**
 * When a step stops starting sections, and when it ends the requests still
 * under way. Both count from the start of the server call, which is what the
 * 300 s limit counts from; a step that was slow to get ready (reading a whole
 * book into sections) still gets time to write, so no step ends empty-handed.
 */
export function stepClock(input: {
  stepStarted: number;
  writeStarted: number;
  workMs: number;
  /** The run's sections take long to write (Extra high detail). */
  longSections?: boolean;
}): {
  pauseAt: number;
  deadlineAt: number;
} {
  const pauseAt = Math.max(
    input.stepStarted + input.workMs,
    input.writeStarted + Math.min(input.workMs, MIN_STEP_WRITE_MS),
  );
  const deadlineAt = pauseAt + STEP_GRACE_MS;
  if (!input.longSections) return { pauseAt, deadlineAt };
  // Never so early that a step starts nothing.
  const earliest = input.writeStarted + Math.min(input.workMs, MIN_STEP_WRITE_MS) / 2;
  return { pauseAt: Math.max(earliest, pauseAt - LONG_SECTION_SHIFT_MS), deadlineAt };
}

export type StepOutcome =
  /** Sections are left and this step made progress: hand them to another step. */
  | { next: "continue"; step: number }
  /** Nothing is left to do, or nothing more can be done; `abandoned` sections count as failed. */
  | { next: "finish"; abandoned: number };

/** What a run does after a step, given the sections that step did not get to. */
export function stepOutcome(input: {
  /** The step that just ran: 0 for the first. */
  step: number;
  /** Sections the step set out to write. */
  attempted: number;
  /** Sections it did not write. */
  unfinished: number;
  stopRequested: boolean;
}): StepOutcome {
  if (input.stopRequested || input.unfinished <= 0) return { next: "finish", abandoned: 0 };
  // A step that wrote nothing would repeat itself for ever.
  const progressed = input.attempted - input.unfinished > 0;
  if (!progressed || input.step + 1 >= MAX_RUN_STEPS) return { next: "finish", abandoned: input.unfinished };
  return { next: "continue", step: input.step + 1 };
}

/**
 * The work's answer, or `late()` when it has not answered within `ms`. For work
 * that must not hold a step past its time: a request that hangs never settles.
 * The work itself is left running; its answer is then ignored.
 */
export function settleWithin<T>(work: Promise<T>, ms: number, late: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        resolve(late());
      } catch (error) {
        reject(error);
      }
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
