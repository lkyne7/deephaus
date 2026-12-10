import { describe, expect, it, vi } from "vitest";

import { remainingFromExhausted, reserveWorkerCredits, settleWorkerCredits } from "../credits.js";

/** Answers inserts and reads in turn, and records what was written. */
function fakeClient(results: Array<{ data: unknown; error: unknown }>) {
  const inserts: Array<Record<string, unknown>> = [];
  const updates: Array<Record<string, unknown>> = [];
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn(() => chain);
  chain.eq = vi.fn(() => {
    // An update ends at its second filter.
    if (updates.length && (chain as { pendingUpdate?: boolean }).pendingUpdate) {
      return Object.assign(Promise.resolve({ error: null }), chain);
    }
    return chain;
  });
  chain.insert = vi.fn((row: Record<string, unknown>) => {
    inserts.push(row);
    return chain;
  });
  chain.update = vi.fn((row: Record<string, unknown>) => {
    updates.push(row);
    (chain as { pendingUpdate?: boolean }).pendingUpdate = true;
    return chain;
  });
  chain.single = vi.fn(async () => results.shift());
  chain.maybeSingle = vi.fn(async () => results.shift());
  return { client: { from: () => chain } as never, inserts, updates };
}

const input = {
  userId: "user-1",
  idempotencyKey: "pdf-ocr:job-1",
  action: "pdf_ocr",
  credits: 1824,
  resourceType: "source_extraction_job",
  resourceId: "job-1",
};

describe("OCR usage holds", () => {
  it("reads what is left from the limit error", () => {
    expect(remainingFromExhausted("AI_CREDITS_EXHAUSTED:5000:3502:1824")).toBe(1498);
    expect(remainingFromExhausted("AI_CREDITS_EXHAUSTED:100:120:4")).toBe(0);
    expect(remainingFromExhausted("something else")).toBe(0);
  });

  it("holds what is left when the book costs more", async () => {
    const { client, inserts } = fakeClient([
      { data: null, error: { message: "AI_CREDITS_EXHAUSTED:5000:3502:1824" } },
      { data: { id: "tx-1" }, error: null },
    ]);
    await expect(reserveWorkerCredits(client, { ...input, allowPartial: true })).resolves.toBe("tx-1");
    expect(inserts.map((row) => row.reserved_credits)).toEqual([1824, 1498]);
  });

  it("still refuses when nothing is left", async () => {
    const { client, inserts } = fakeClient([
      { data: null, error: { message: "AI_CREDITS_EXHAUSTED:5000:5000:1824" } },
    ]);
    await expect(reserveWorkerCredits(client, { ...input, allowPartial: true })).rejects.toThrow(
      /usage limit/,
    );
    expect(inserts).toHaveLength(1);
  });

  it("caps the charge at the hold", async () => {
    const { client, updates } = fakeClient([{ data: { reserved_credits: 1498 }, error: null }]);
    await settleWorkerCredits(client, "tx-1", 1824);
    expect(updates).toEqual([{ status: "settled", charged_credits: 1498 }]);
  });
});
