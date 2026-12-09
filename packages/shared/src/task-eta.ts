/**
 * Time-left estimates for long tasks: card runs, reading a PDF, Anki imports
 * and exports. One module for web and phone, so every screen says the same.
 *
 * A task is measured in real units where the server reports them (sections
 * written, pages read) and in the job's own percentage otherwise. The pace is
 * what this stretch of work has actually done, counted from where it began,
 * never from zero: a run picked up at 31% has not done 31% of its work in the
 * few seconds it has been watched. Until the first unit lands the estimate
 * leans on how long such work usually takes; a stretch with nothing to go on
 * gives no estimate, which is better than a made-up one.
 */

export type EtaSample = { at: number; done: number };

/** One stretch of a task whose pace is measured. */
export type EtaTrack = {
  /** Changes when the work changes kind (reading, then writing): the pace starts over. */
  stage: string;
  total: number;
  /** Oldest first: where the stretch began, then recent readings. */
  samples: EtaSample[];
  /** When the task should end, eased so the shown figure doesn't jump about. */
  finishAt?: number;
};

export type EtaModel = {
  /** Usual wait before the first units finish, when measured from the very start. */
  leadMs?: number;
  /**
   * Units worked on at once. From the start they all land around the end of
   * that wait, and afterwards they land in bursts, a round at a time.
   */
  atOnce?: number;
  /** Usual time per unit. Without it there is no estimate until units have finished. */
  unitMs?: number;
  /** Time still to come after the last unit: saving, or the work that follows this stretch. */
  tailMs?: number;
  /** Units that must finish before a pace with no usual time behind it is believed. */
  minDone?: number;
};

export type EtaReading = {
  stage: string;
  done: number;
  total: number;
  at: number;
  /** When the stretch began, if that is known and it began with nothing done. */
  startedAt?: number;
};

/** Kept readings sit at least this far apart, so a dozen of them span a couple of minutes. */
const SAMPLE_SPACING_MS = 10_000;
const MAX_SAMPLES = 13;
/** The pace over about the last minute and a half counts as much as the pace overall. */
const RECENT_MS = 90_000;
const RECENT_MIN_MS = 20_000;
/** How many units' worth the usual time counts for, against what was measured. */
const PRIOR_UNITS = 4;
/** Past its usual time with nothing finished, a task is taken to need a quarter as long again. */
const OVERDUE_SHARE = 0.25;
/** How far the shown finish time moves toward a new estimate at each reading. */
const SETTLE_SHARE = 0.35;

function validNumber(value: number): boolean {
  return Number.isFinite(value);
}

/** Adds a reading to a task's track, starting a new track when the work changed. */
export function advanceEtaTrack(track: EtaTrack | undefined, reading: EtaReading): EtaTrack | undefined {
  if (!validNumber(reading.done) || !validNumber(reading.total) || reading.total <= 0) return undefined;
  const done = Math.min(Math.max(reading.done, 0), reading.total);
  const last = track?.samples[track.samples.length - 1];
  if (!track || !last || track.stage !== reading.stage || track.total !== reading.total || done < last.done) {
    const known =
      reading.startedAt != null && validNumber(reading.startedAt) && reading.startedAt <= reading.at
        ? reading.startedAt
        : null;
    // Measured from the true start when that is known; otherwise from this reading on.
    const samples: EtaSample[] = known != null ? [{ at: known, done: 0 }] : [{ at: reading.at, done }];
    if (known != null && done > 0) samples.push({ at: reading.at, done });
    return { stage: reading.stage, total: reading.total, samples };
  }
  if (done === last.done) return track;
  const samples = track.samples.slice();
  const before = samples[samples.length - 2];
  // The newest reading replaces the one before it until they are well apart.
  if (before && samples.length > 2 && last.at - before.at < SAMPLE_SPACING_MS) samples.pop();
  samples.push({ at: Math.max(reading.at, last.at), done });
  while (samples.length > MAX_SAMPLES) samples.splice(1, 1);
  return { ...track, samples };
}

/** Milliseconds the task still needs, or null when there is nothing to go on. */
export function estimateEtaMs(track: EtaTrack | undefined, now: number, model: EtaModel = {}): number | null {
  if (!track || track.samples.length === 0) return null;
  const anchor = track.samples[0];
  const last = track.samples[track.samples.length - 1];
  const tail = Math.max(0, model.tailMs ?? 0);
  const left = track.total - last.done;
  if (left <= 0) return tail;
  const elapsed = Math.max(0, now - anchor.at);
  const done = last.done - anchor.done;
  const fromStart = anchor.done === 0;
  const atOnce = Math.max(1, Math.floor(model.atOnce ?? 1));
  const lead = fromStart ? Math.max(0, model.leadMs ?? 0) : 0;
  const wave = fromStart && lead > 0 ? Math.min(track.total, atOnce) : 0;
  const usual = model.unitMs != null && model.unitMs > 0 ? model.unitMs : null;

  if (usual != null && done < wave) {
    // Still in the first wave: it lands around the usual wait, and the rest follow at the usual pace.
    const waveLeft = wave - done;
    const after = (left - waveLeft) * usual;
    // Past the usual wait with units still out, it needs a while yet.
    const overdue = done === 0 ? elapsed * OVERDUE_SHARE : (waveLeft * usual) / 2;
    return Math.max(lead - elapsed, overdue) + after + tail;
  }
  if (done <= 0) {
    // Joined part-way, or work with no first wave: the usual pace, until a unit lands.
    if (usual == null) return null;
    return Math.max(left * usual - elapsed, elapsed * OVERDUE_SHARE) + tail;
  }

  // The pace up to the last unit that landed. Units land in bursts when several
  // are worked on at once, so the wait since then is not a slower pace: it is
  // time the units in hand have already had, up to one round of them.
  const measured = Math.max(0, last.at - anchor.at);
  let perUnit: number;
  if (usual != null) {
    perUnit = (PRIOR_UNITS * usual + measured) / (PRIOR_UNITS + done);
  } else {
    if (done < (model.minDone ?? 1) || elapsed < 4_000) return null;
    perUnit = measured / done;
  }

  // The oldest reading from the last minute and a half, when it is past the start and its first wave.
  const since = track.samples.find(
    (sample, index) =>
      index > 0 && last.at - sample.at <= RECENT_MS && sample.done < last.done && sample.done - anchor.done >= wave,
  );
  if (since && last.at - since.at >= RECENT_MIN_MS && since.at - anchor.at >= RECENT_MIN_MS) {
    const recent = (last.at - since.at) / (last.done - since.done);
    perUnit = (perUnit + recent) / 2;
  }

  const waited = Math.max(0, now - last.at);
  const round = Math.min(atOnce, left) * perUnit;
  // Waiting longer than a round of them takes is a stall: nothing more comes off, and it gets a little later.
  const stalled = Math.max(0, waited - round);
  return Math.max(left * perUnit - Math.min(waited, round), 0) + stalled * OVERDUE_SHARE + tail;
}

/**
 * The finish time to show. A new estimate pulls it part of the way, so the
 * figure settles on the truth within a few readings without leaping at each one.
 */
export function settleFinishAt(previous: number | undefined, estimateMs: number | null, now: number): number | undefined {
  if (estimateMs == null || !validNumber(estimateMs)) return undefined;
  const target = now + Math.max(0, estimateMs);
  if (previous == null || !validNumber(previous)) return target;
  return previous + (target - previous) * SETTLE_SHARE;
}

/** Takes a reading and moves the shown finish time; the one call a task needs per update. */
export function updateTaskEta(
  track: EtaTrack | undefined,
  reading: EtaReading,
  model: EtaModel = {},
): EtaTrack | undefined {
  const next = advanceEtaTrack(track, reading);
  if (!next) return undefined;
  const sameStretch = next === track || (track != null && next.samples[0] === track.samples[0]);
  const finishAt = settleFinishAt(sameStretch ? track?.finishAt : undefined, estimateEtaMs(next, reading.at, model), reading.at);
  if (next === track && finishAt === track.finishAt) return track;
  return { ...next, finishAt };
}

/** Milliseconds left on a task's track as shown, or null when it has no estimate. */
export function etaLeftMs(track: EtaTrack | undefined, now: number): number | null {
  if (track?.finishAt == null) return null;
  return Math.max(0, track.finishAt - now);
}

/** "~35s left", "~1 min 30s left", "~4 min left", "~1 h 20 min left": rounded to what the estimate can bear. */
export function formatTaskEta(ms: number): string {
  const seconds = Math.max(0, ms / 1000);
  if (seconds < 5) return "Almost done";
  if (seconds < 57.5) return `~${Math.max(5, Math.round(seconds / 5) * 5)}s left`;
  // Up to three minutes a whole minute is too coarse: half minutes.
  if (seconds < 165) {
    const halves = Math.max(2, Math.round(seconds / 30));
    return halves % 2 === 0 ? `~${halves / 2} min left` : `~${(halves - 1) / 2} min 30s left`;
  }
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `~${minutes} min left`;
  const rounded = Math.round(minutes / 5) * 5;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `~${hours} h left` : `~${hours} h ${rest} min left`;
}

// ----- What each kind of task usually takes ----------------------------------
// Measured on hosted staging in December 2026 (118 card runs from 1 to 400
// sections, 11 PDFs from 3 to 1,100 pages, two 5.7 GB Anki packages).

/** A card job's progress while its sections are written runs from here… */
export const GENERATION_WRITING_START = 30;
/** …over this many points; the rest is saving. */
export const GENERATION_WRITING_SPAN = 60;

/** Sections a card run writes at once (packages/llm/src/generate.ts). */
export const GENERATION_SECTIONS_AT_ONCE = 8;
/** One section, from the run starting to its cards being saved. */
const GENERATION_FIRST_MS = 16_000;
/** Each further section of the first wave makes the slowest of them a little later. */
const GENERATION_WAVE_EXTRA_MS = 600;
/** After the first wave: eight at a time, each taking about a quarter of a minute. */
const GENERATION_SECTION_MS = 2_050;
/** Sections a page of a PDF becomes, for the card run that follows reading it. */
const SECTIONS_PER_PAGE = 0.8;
const EXTRACTION_BASE_MS = 2_000;
const EXTRACTION_PAGE_MS = 850;
const ANKI_IMPORT_BASE_MS = 3_000;
const ANKI_IMPORT_MB_MS = 210;

function generationLeadMs(sections: number): number {
  const wave = Math.min(Math.max(1, sections), GENERATION_SECTIONS_AT_ONCE);
  return GENERATION_FIRST_MS + (wave - 1) * GENERATION_WAVE_EXTRA_MS;
}

/** How long writing cards from this many sections usually takes, start to finish. */
export function usualGenerationMs(sections: number): number {
  const count = Math.max(1, sections);
  return (
    generationLeadMs(count) +
    Math.max(0, count - GENERATION_SECTIONS_AT_ONCE) * GENERATION_SECTION_MS +
    generationSavingMs(count)
  );
}

function generationSavingMs(sections: number): number {
  return Math.min(10_000, sections * 25);
}

export type GenerationProgress = {
  progress: number;
  sections_total?: number | null;
  sections_done?: number | null;
  /** Sources of the same run still waiting behind this job. */
  queued?: number;
};

/** The reading and model for a card job, or null while it is not writing yet. */
export function generationEta(
  job: GenerationProgress,
  at: number,
  startedAt?: number,
): { reading: EtaReading; model: EtaModel } | null {
  const total = job.sections_total ?? 0;
  if (total > 0) {
    const waiting = (job.queued ?? 0) * usualGenerationMs(total);
    return {
      reading: { stage: "writing", done: job.sections_done ?? 0, total, at, startedAt },
      model: {
        leadMs: generationLeadMs(total),
        atOnce: GENERATION_SECTIONS_AT_ONCE,
        unitMs: GENERATION_SECTION_MS,
        tailMs: generationSavingMs(total) + waiting,
      },
    };
  }
  // A server that does not count sections: the job's own percentage, no usual time.
  if (job.progress < GENERATION_WRITING_START || (job.queued ?? 0) > 0) return null;
  return {
    reading: {
      stage: "writing-percent",
      done: Math.min(GENERATION_WRITING_SPAN, job.progress - GENERATION_WRITING_START),
      total: GENERATION_WRITING_SPAN,
      at,
    },
    model: { minDone: 2, tailMs: 4_000 },
  };
}

export type ExtractionProgress = {
  /** The reading job's own percentage, 0 to 100. */
  progress: number;
  pages_total?: number | null;
  /** Cards are made from the file once it is read. */
  thenGenerates: boolean;
};

/** The reading and model for a PDF being read, or null before its pages are counted. */
export function extractionEta(job: ExtractionProgress, at: number): { reading: EtaReading; model: EtaModel } | null {
  const pages = job.pages_total ?? 0;
  if (pages <= 0) return null;
  const whole = EXTRACTION_BASE_MS + pages * EXTRACTION_PAGE_MS;
  return {
    reading: { stage: "reading", done: Math.min(100, Math.max(0, job.progress)), total: 100, at },
    model: {
      unitMs: whole / 100,
      tailMs: job.thenGenerates ? usualGenerationMs(Math.ceil(pages * SECTIONS_PER_PAGE)) : 0,
    },
  };
}

/** How long the server usually takes over an Anki package of this size, once it has it. */
export function usualAnkiImportMs(bytes: number): number {
  return ANKI_IMPORT_BASE_MS + (Math.max(0, bytes) / 1_000_000) * ANKI_IMPORT_MB_MS;
}

/** A job that only reports a percentage (imports, exports, uploads): its pace speaks for itself. */
export function percentEta(
  stage: string,
  percent: number,
  at: number,
  tailMs = 0,
): { reading: EtaReading; model: EtaModel } {
  return {
    reading: { stage, done: Math.min(100, Math.max(0, percent)), total: 100, at },
    model: { minDone: 2, tailMs },
  };
}
