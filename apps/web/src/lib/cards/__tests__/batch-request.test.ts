import { describe, expect, it } from "vitest";
import { BATCH_REQUEST_SIZE, CardBatchRequestError, sendCardBatch } from "@/lib/cards/batch-request";

const ids = (count: number) => Array.from({ length: count }, (_, i) => `card-${i}`);

describe("sendCardBatch", () => {
  it("sends a large selection a few hundred cards at a time, in order, and adds up the answers", async () => {
    const requests: string[][] = [];
    const result = await sendCardBatch(ids(550), async (part) => {
      requests.push(part);
      return { updated: part.length, moved: part.length - 1, kept_for_images: 1 };
    });

    expect(requests.map((part) => part.length)).toEqual([200, 200, 150]);
    expect(Math.max(...requests.map((part) => part.length))).toBeLessThanOrEqual(BATCH_REQUEST_SIZE);
    expect(requests.flat()).toEqual(ids(550));
    expect(result).toEqual({ updated: 550, moved: 547, kept_for_images: 3 });
  });

  it("makes one request for a selection that fits, and keeps what the route did not answer unset", async () => {
    let calls = 0;
    const result = await sendCardBatch(ids(3), async () => {
      calls += 1;
      return { updated: 2, tag: "exam" };
    });
    expect(calls).toBe(1);
    expect(result).toEqual({ updated: 2, tag: "exam" });
  });

  it("says how many cards were already done when a later request fails", async () => {
    let calls = 0;
    const attempt = sendCardBatch(ids(450), async () => {
      calls += 1;
      if (calls === 3) throw new Error("Rate limited");
      return { updated: 200 };
    });
    await expect(attempt).rejects.toBeInstanceOf(CardBatchRequestError);
    await expect(attempt).rejects.toMatchObject({ message: "Rate limited", done: 400 });
  });
});
