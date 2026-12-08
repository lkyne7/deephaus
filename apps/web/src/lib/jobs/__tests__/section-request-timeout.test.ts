import { describe, expect, it, vi } from "vitest";
import { requestWithStallRetry, selectForCoverage } from "@deephaus/llm";

/** A request that never answers until its signal ends it, as a stalled one does. */
function stalled(signal: AbortSignal) {
  return new Promise<{ tokenUsage: number; error: string }>((resolve) => {
    signal.addEventListener("abort", () => resolve({ tokenUsage: 0, error: "Request was aborted." }));
  });
}

describe("requestWithStallRetry", () => {
  it("returns an answer that arrives in time without asking again", async () => {
    const send = vi.fn(async () => ({ content: "{}", tokenUsage: 12 }));
    await expect(requestWithStallRetry(send, 1000)).resolves.toEqual({ content: "{}", tokenUsage: 12 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("asks once more when the first request stalls", async () => {
    const send = vi
      .fn<(signal: AbortSignal) => Promise<{ content?: string; tokenUsage: number; error?: string }>>()
      .mockImplementationOnce(stalled)
      .mockImplementationOnce(async () => ({ content: "{}", tokenUsage: 7 }));
    await expect(requestWithStallRetry(send, 20)).resolves.toEqual({ content: "{}", tokenUsage: 7 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("gives up after two stalls and says why", async () => {
    const send = vi.fn(stalled);
    await expect(requestWithStallRetry(send, 20)).resolves.toEqual({
      tokenUsage: 0,
      error: "The model took too long on this section.",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not repeat a request that failed for another reason", async () => {
    const send = vi.fn(async () => ({ tokenUsage: 0, error: "Rate limit reached." }));
    await expect(requestWithStallRetry(send, 1000)).resolves.toEqual({ tokenUsage: 0, error: "Rate limit reached." });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the run's step ends, and says the section is not written yet", async () => {
    const step = new AbortController();
    const send = vi.fn(stalled);
    const result = requestWithStallRetry(send, 60_000, step.signal);
    step.abort();
    await expect(result).resolves.toMatchObject({ paused: true, tokenUsage: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not ask at all once the step has ended", async () => {
    const send = vi.fn(async () => ({ content: "{}", tokenUsage: 3 }));
    await expect(requestWithStallRetry(send, 1000, AbortSignal.abort())).resolves.toMatchObject({ paused: true });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("selectForCoverage", () => {
  it("keeps everything when it fits", () => {
    expect([...selectForCoverage([["a", "b"], ["c"]], 5)].sort()).toEqual(["a", "b", "c"]);
  });

  it("takes a card from every section before a second from any", () => {
    const kept = selectForCoverage([["a1", "a2", "a3"], ["b1", "b2"], ["c1"]], 4);
    expect([...kept].sort()).toEqual(["a1", "a2", "b1", "c1"]);
  });

  it("spreads its picks through the source when there are more sections than cards", () => {
    const sections = Array.from({ length: 10 }, (_, index) => [`s${index}`]);
    const kept = [...selectForCoverage(sections, 4)];
    expect(kept).toHaveLength(4);
    expect(kept).toContain("s0");
    expect(kept).toContain("s9");
  });
});
