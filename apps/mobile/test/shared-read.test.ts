import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSharedReads, sharedRead } from "../lib/shared-read";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("sharedRead", () => {
  beforeEach(() => forgetSharedReads());

  it("gives callers at the same moment one request", async () => {
    const answer = deferred<number>();
    const read = vi.fn(() => answer.promise);
    const first = sharedRead("stats", read, 1_000);
    const second = sharedRead("stats", read, 1_010);
    expect(read).toHaveBeenCalledTimes(1);
    answer.resolve(7);
    await expect(Promise.all([first, second])).resolves.toEqual([7, 7]);
  });

  it("asks again once the first request is no longer fresh", async () => {
    const slow = deferred<string>();
    const read = vi.fn<() => Promise<string>>().mockReturnValueOnce(slow.promise).mockResolvedValueOnce("after the change");
    const first = sharedRead("stats", read, 1_000);
    const later = sharedRead("stats", read, 1_400);
    expect(read).toHaveBeenCalledTimes(2);
    slow.resolve("before the change");
    await expect(first).resolves.toBe("before the change");
    await expect(later).resolves.toBe("after the change");
  });

  it("asks again after the request has finished", async () => {
    const read = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    await expect(sharedRead("decks", read, 1_000)).resolves.toBe(1);
    await expect(sharedRead("decks", read, 1_001)).resolves.toBe(2);
  });

  it("keeps different lists apart", () => {
    const read = vi.fn(() => new Promise<number>(() => undefined));
    void sharedRead("stats", read, 1_000);
    void sharedRead("decks", read, 1_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("passes a failure to every caller and then asks again", async () => {
    const failing = deferred<number>();
    const read = vi.fn<() => Promise<number>>().mockReturnValueOnce(failing.promise).mockResolvedValueOnce(3);
    const first = sharedRead("stats", read, 1_000);
    const second = sharedRead("stats", read, 1_005);
    failing.reject(new Error("no network"));
    await expect(first).rejects.toThrow("no network");
    await expect(second).rejects.toThrow("no network");
    await expect(sharedRead("stats", read, 1_010)).resolves.toBe(3);
  });

  it("never hands the next account a request started before sign-out", () => {
    const read = vi.fn(() => new Promise<number>(() => undefined));
    void sharedRead("stats", read, 1_000);
    forgetSharedReads();
    void sharedRead("stats", read, 1_010);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
