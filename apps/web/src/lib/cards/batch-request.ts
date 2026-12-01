/**
 * Cards sent to `POST /api/browse/batch` in one request. The route takes up to
 * 500; a selection can be any size, so it goes out in requests of this many.
 */
export const BATCH_REQUEST_SIZE = 200;

/** What the route answers, summed over the requests of one action. */
export type CardBatchResult = {
  updated?: number;
  moved?: number;
  kept_for_images?: number;
  tag?: string;
};

/** A bulk action that stopped part-way: the first `done` cards were already acted on. */
export class CardBatchRequestError extends Error {
  done: number;
  constructor(message: string, done: number) {
    super(message);
    this.name = "CardBatchRequestError";
    this.done = done;
  }
}

/**
 * Run one bulk action over `ids`, a request at a time and in order, and add up
 * the answers. `send` makes one request and rejects when it fails.
 */
export async function sendCardBatch(
  ids: string[],
  send: (ids: string[]) => Promise<CardBatchResult>,
  /** Called after each request with how many cards are done so far. */
  onProgress?: (done: number, total: number) => void,
): Promise<CardBatchResult> {
  const total: CardBatchResult = {};
  for (let start = 0; start < ids.length; start += BATCH_REQUEST_SIZE) {
    let part: CardBatchResult;
    try {
      part = await send(ids.slice(start, start + BATCH_REQUEST_SIZE));
    } catch (e) {
      throw new CardBatchRequestError(e instanceof Error ? e.message : "Batch action failed", start);
    }
    for (const key of ["updated", "moved", "kept_for_images"] as const) {
      const count = part[key];
      if (count != null) total[key] = (total[key] ?? 0) + count;
    }
    if (part.tag != null) total.tag = part.tag;
    onProgress?.(Math.min(start + BATCH_REQUEST_SIZE, ids.length), ids.length);
  }
  return total;
}
