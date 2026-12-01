import { describe, expect, it } from "vitest";
import { createSharedScans } from "@/lib/occlusion/shared-scan";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("createSharedScans", () => {
  it("runs one scan for overlapping requests on the same key", async () => {
    const joinScan = createSharedScans<number>();
    const gate = deferred<number>();
    let starts = 0;
    const start = () => {
      starts += 1;
      return gate.promise;
    };
    const first = joinScan("user:source", start);
    const second = joinScan("user:source", start);
    gate.resolve(7);
    await expect(Promise.all([first, second])).resolves.toEqual([7, 7]);
    expect(starts).toBe(1);
  });

  it("starts a fresh scan once the last one has finished", async () => {
    const joinScan = createSharedScans<number>();
    let starts = 0;
    const start = async () => ++starts;
    await joinScan("k", start);
    await expect(joinScan("k", start)).resolves.toBe(2);
  });

  it("keeps separate keys apart", async () => {
    const joinScan = createSharedScans<string>();
    const results = await Promise.all([
      joinScan("a", async () => "a"),
      joinScan("b", async () => "b"),
    ]);
    expect(results).toEqual(["a", "b"]);
  });

  it("stops the scan only when every waiting request has gone", async () => {
    const joinScan = createSharedScans<boolean>();
    const gate = deferred<void>();
    let scanSignal: AbortSignal | null = null;
    const start = async (signal: AbortSignal) => {
      scanSignal = signal;
      await gate.promise;
      return signal.aborted;
    };
    const one = new AbortController();
    const two = new AbortController();
    const first = joinScan("k", start, one.signal);
    const second = joinScan("k", start, two.signal);

    one.abort();
    expect(scanSignal!.aborted).toBe(false);
    two.abort();
    expect(scanSignal!.aborted).toBe(true);

    gate.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it("does not hand a stopped scan to a new request", async () => {
    const joinScan = createSharedScans<number>();
    const gate = deferred<number>();
    let starts = 0;
    const start = () => {
      starts += 1;
      return starts === 1 ? gate.promise : Promise.resolve(2);
    };
    const gone = new AbortController();
    const first = joinScan("k", start, gone.signal);
    gone.abort();
    await expect(joinScan("k", start)).resolves.toBe(2);
    expect(starts).toBe(2);
    gate.resolve(1);
    await expect(first).resolves.toBe(1);
  });
});
