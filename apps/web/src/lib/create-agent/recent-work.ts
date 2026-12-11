import type { CreateWork } from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { turnStatus } from "@/lib/create-agent/turns";
import { isJobTerminal, STALE_JOB_MS } from "@/lib/jobs/limits";

/** Work that ended longer ago than this is old news (turns are only kept this long too). */
export const RECENT_WORK_MS = 2 * 24 * 60 * 60 * 1000;
/** A run over several sources has this long to start its next one before it counts as over. */
const NEXT_SOURCE_WAIT_MS = 60_000;

export type TurnWorkRow = { status: string; updated_at: string };
export type JobWorkRow = {
  status: string;
  created_at: string;
  updated_at: string;
  cancel_requested_at: string | null;
  queued_source_ids: string[] | null;
  next_job_id: string | null;
  chain_error: string | null;
};

type Outcome = { status: CreateWork["status"] | "stopped"; at: string };

function turnOutcome(turn: TurnWorkRow, now: number): Outcome {
  const status = turnStatus(turn, now);
  return { status: status === "error" || status === "lost" ? "failed" : status, at: turn.updated_at };
}

function jobOutcome(job: JobWorkRow, now: number): Outcome | null {
  // Cards added by hand, imported or copied sit under a job made already finished: no run happened.
  if (job.status === "ready" && job.updated_at === job.created_at) return null;
  const quietMs = now - Date.parse(job.updated_at);
  if (!isJobTerminal(job.status)) return { status: quietMs > STALE_JOB_MS ? "failed" : "running", at: job.updated_at };
  if (job.cancel_requested_at) return { status: "stopped", at: job.updated_at };
  if (job.status === "failed") return { status: "failed", at: job.updated_at };
  const nextDue = Boolean(job.queued_source_ids?.length) && !job.next_job_id && !job.chain_error;
  return { status: nextDue && quietMs < NEXT_SOURCE_WAIT_MS ? "running" : "done", at: job.updated_at };
}

/**
 * How one deck's Create work stands, from its assistant turns and card runs:
 * running while any of it is, otherwise how the latest of it ended. Work the
 * person stopped themselves is nothing to report.
 */
export function deckWork(turns: TurnWorkRow[], jobs: JobWorkRow[], now = Date.now()): CreateWork | null {
  let latest: Outcome | null = null;
  for (const outcome of [...turns.map((turn) => turnOutcome(turn, now)), ...jobs.map((job) => jobOutcome(job, now))]) {
    if (!outcome) continue;
    if (outcome.status === "running") return { status: "running", at: outcome.at };
    if (!latest || Date.parse(outcome.at) > Date.parse(latest.at)) latest = outcome;
  }
  return latest && latest.status !== "stopped" ? { status: latest.status as CreateWork["status"], at: latest.at } : null;
}

/**
 * Each deck's work, read with the person's own client (row-level security
 * applies). Null when it can't be read: the list itself still loads.
 */
export async function readDeckWork(
  db: SupabaseClient,
  deckIds: string[],
  now = Date.now(),
): Promise<Map<string, CreateWork | null> | null> {
  if (deckIds.length === 0) return new Map();
  const since = new Date(now - RECENT_WORK_MS).toISOString();
  const [turns, sources] = await Promise.all([
    db
      .from("agent_turns")
      .select("project_id, status, updated_at")
      .in("project_id", deckIds)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(300),
    // From the decks' sources, so only their own jobs are looked at.
    db
      .from("sources")
      .select(
        "project_id, generation_jobs!inner(status, created_at, updated_at, cancel_requested_at, queued_source_ids, next_job_id, chain_error)",
      )
      .in("project_id", deckIds)
      .gte("generation_jobs.updated_at", since),
  ]);
  if (turns.error || sources.error) {
    console.error("[create-recents] could not read deck work", (turns.error ?? sources.error)?.message);
    return null;
  }
  const turnsByDeck = new Map<string, TurnWorkRow[]>();
  for (const turn of turns.data as Array<TurnWorkRow & { project_id: string }>) {
    turnsByDeck.set(turn.project_id, [...(turnsByDeck.get(turn.project_id) ?? []), turn]);
  }
  const jobsByDeck = new Map<string, JobWorkRow[]>();
  for (const source of sources.data as unknown as Array<{ project_id: string; generation_jobs: JobWorkRow[] }>) {
    jobsByDeck.set(source.project_id, [...(jobsByDeck.get(source.project_id) ?? []), ...source.generation_jobs]);
  }
  return new Map(deckIds.map((id) => [id, deckWork(turnsByDeck.get(id) ?? [], jobsByDeck.get(id) ?? [], now)]));
}
