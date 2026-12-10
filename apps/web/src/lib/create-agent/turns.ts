import type { AgentEvent, AgentTurnPoll, AgentTurnStatus, SequencedAgentEvent } from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Saved assistant turns
 * ---------------------------------------------------------------------
 * A turn sent with a `turnId` is written down as it runs: its events go to
 * `agent_turn_events` a batch at a time, each with its place in the turn
 * (`seq`), and the turn row is bumped while it works. A page that closed, a
 * phone that went to the background or a dropped connection then loses
 * nothing: the client reads the events after the last one it saw and carries
 * on, and a turn nobody is following still finishes on the server.
 */

/** Events wait this long to be written together. */
export const TURN_FLUSH_MS = 350;
/** How often a running turn bumps its row and looks for a stop request. */
export const TURN_HEARTBEAT_MS = 2000;
/** A quiet live stream gets a `ping` this often, so the client can tell it is still connected. */
export const TURN_PING_MS = 10_000;
/** A running turn whose row hasn't been bumped for this long was cut off (the function died). */
export const TURN_LOST_AFTER_MS = 45_000;
/** Turns are kept this long, then cleared out when the same person starts another. */
export const TURN_KEEP_MS = 2 * 24 * 60 * 60 * 1000;
/** The most events one poll returns; the client asks again for the rest. */
export const TURN_POLL_MAX_EVENTS = 2000;
const TURN_POLL_MAX_ROWS = 200;

type Pending = { seq: number; event: AgentEvent };

/**
 * Writes one turn's events in order. `record` is synchronous and never
 * throws: a failed write is logged and the turn goes on, since the live
 * stream still carries the event.
 */
export class TurnRecorder {
  seq = 0;
  private pending: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private finished = false;

  constructor(
    private readonly db: SupabaseClient,
    readonly turnId: string,
  ) {}

  /** Give the event the next sequence number and queue it for writing. */
  record(event: AgentEvent): number {
    this.seq += 1;
    if (this.finished) return this.seq;
    this.pending.push({ seq: this.seq, event });
    if (!this.timer) this.timer = setTimeout(() => void this.flush(), TURN_FLUSH_MS);
    return this.seq;
  }

  /** Write everything queued so far; resolves once it (and every earlier write) is done. */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const batch = this.pending;
    this.pending = [];
    if (batch.length > 0) {
      this.writes = this.writes.then(async () => {
        const { error } = await this.db.from("agent_turn_events").insert({
          turn_id: this.turnId,
          first_seq: batch[0]!.seq,
          last_seq: batch[batch.length - 1]!.seq,
          events: batch.map((item) => item.event),
        });
        if (error) console.error("[agent-turn] failed to save events", error.message);
      });
    }
    return this.writes;
  }

  /**
   * Bump the turn row every few seconds and call `onStop` once someone asked
   * the turn to stop (Stop on any device, which may not be the one streaming).
   */
  watch(onStop: () => void): void {
    if (this.heartbeat) return;
    const beat = async () => {
      const { data } = await this.db
        .from("agent_turns")
        .update({ last_seq: this.seq, updated_at: new Date().toISOString() })
        .eq("id", this.turnId)
        .select("cancel_requested_at")
        .maybeSingle();
      if (data?.cancel_requested_at) onStop();
    };
    this.heartbeat = setInterval(() => {
      void beat().catch(() => undefined);
    }, TURN_HEARTBEAT_MS);
  }

  /** Write what is left and close the turn with its outcome. */
  async finish(status: Exclude<AgentTurnStatus, "running" | "lost">): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    await this.flush();
    this.finished = true;
    const { error } = await this.db
      .from("agent_turns")
      .update({ status, last_seq: this.seq, updated_at: new Date().toISOString() })
      .eq("id", this.turnId);
    if (error) console.error("[agent-turn] failed to close turn", error.message);
  }
}

type TurnRow = {
  id: string;
  status: string;
  message: string;
  created_at: string;
  updated_at: string;
};

/** A running turn not heard from in a while was cut off; anything else is as stored. */
export function turnStatus(row: Pick<TurnRow, "status" | "updated_at">, now = Date.now()): AgentTurnStatus {
  if (row.status !== "running") return row.status as AgentTurnStatus;
  return now - Date.parse(row.updated_at) > TURN_LOST_AFTER_MS ? "lost" : "running";
}

/**
 * Events after `after`, from batches that may straddle it. Rows come back in
 * order; anything at or before `after` is dropped, and each event carries its `seq`.
 */
export function eventsAfter(
  rows: Array<{ first_seq: number; events: unknown }>,
  after: number,
  max = TURN_POLL_MAX_EVENTS,
): { events: SequencedAgentEvent[]; lastSeq: number; more: boolean } {
  const events: SequencedAgentEvent[] = [];
  let lastSeq = after;
  for (const row of rows) {
    const list = Array.isArray(row.events) ? (row.events as AgentEvent[]) : [];
    for (let index = 0; index < list.length; index += 1) {
      const seq = row.first_seq + index;
      if (seq <= lastSeq) continue;
      if (events.length >= max) return { events, lastSeq, more: true };
      events.push({ ...list[index]!, seq });
      lastSeq = seq;
    }
  }
  return { events, lastSeq, more: false };
}

/** One turn and its events after `after`, read with the person's own client (row-level security applies). */
export async function readTurn(
  db: SupabaseClient,
  projectId: string,
  turnId: string,
  after: number,
): Promise<AgentTurnPoll | null> {
  const { data: turn, error: turnError } = await db
    .from("agent_turns")
    .select("id, status, message, created_at, updated_at")
    .eq("id", turnId)
    .eq("project_id", projectId)
    .maybeSingle();
  // A read that failed is not a turn that's gone: the client tries again.
  if (turnError) throw new Error(turnError.message);
  if (!turn) return null;
  // The status is read before the events, so a finished turn's last events are always included.
  const status = turnStatus(turn as TurnRow);
  const { data: rows, error: rowsError } = await db
    .from("agent_turn_events")
    .select("first_seq, events")
    .eq("turn_id", turnId)
    .gt("last_seq", after)
    .order("first_seq", { ascending: true })
    .limit(TURN_POLL_MAX_ROWS);
  if (rowsError) throw new Error(rowsError.message);
  const read = eventsAfter(rows ?? [], after);
  return {
    id: turn.id as string,
    status,
    message: (turn.message as string) ?? "",
    createdAt: turn.created_at as string,
    events: read.events,
    lastSeq: read.lastSeq,
    more: read.more || (rows?.length ?? 0) >= TURN_POLL_MAX_ROWS,
  };
}
