import { expect, it, vi } from "vitest";
import { OfflineMediaLibrary, type MediaEntry } from "../../packages/shared/src/offline-media";

it("preserves the persisted download manifest while storage cannot be read", async () => {
  const url = "https://fixture.test/retained.png";
  let manifest: MediaEntry[] = [{ url, localUri: "file:retained", bytes: 42, attempts: 1 }];
  let unavailable = true;
  const save = vi.fn(async (entries: MediaEntry[]) => { manifest = structuredClone(entries); });
  const download = vi.fn(async () => { throw new Error("offline"); });
  const library = new OfflineMediaLibrary({
    load: async () => {
      if (unavailable) throw new Error("storage temporarily locked");
      return structuredClone(manifest);
    },
    save, exists: async () => true, remove: async () => {}, download,
  }, () => {});
  await library.initialize();
  await library.reconcile([url], true);
  await library.run();
  expect(save).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  unavailable = false;
  await library.reconcile([url], true);
  await library.run(true);
  expect(manifest[0].localUri).toBe("file:retained");
  expect(download).not.toHaveBeenCalled();
});

function memoryStorage(download: (url: string) => Promise<{ localUri: string; bytes: number }>) {
  let manifest: MediaEntry[] = [];
  return {
    manifest: () => manifest,
    storage: {
      load: async () => structuredClone(manifest),
      save: async (entries: MediaEntry[]) => { manifest = structuredClone(entries); },
      exists: async () => true,
      remove: async () => {},
      download,
    },
  };
}
const urls = (count: number) => Array.from({ length: count }, (_, index) => `https://fixture.test/${index}.png`);

it("downloads several files at once when asked to, and one at a time otherwise", async () => {
  for (const [concurrency, expected] of [[4, 4], [undefined, 1]] as const) {
    let inFlight = 0, most = 0;
    const { storage, manifest } = memoryStorage(async (url) => {
      most = Math.max(most, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return { localUri: `file:${url}`, bytes: 10 };
    });
    let state: { state: string; downloaded: number } | undefined;
    const library = new OfflineMediaLibrary(storage, (next) => { state = next; }, { concurrency });
    await library.reconcile(urls(12), true);
    await library.run();
    expect(most).toBe(expected);
    expect(state).toMatchObject({ state: "Ready offline", downloaded: 12 });
    expect(manifest().every((entry) => entry.localUri && entry.attempts === 1)).toBe(true);
  }
});

it("tries a failed file again on a later pass, without being asked", async () => {
  let failing = true;
  const download = vi.fn(async (url: string) => {
    if (failing) throw new Error("429");
    return { localUri: `file:${url}`, bytes: 10 };
  });
  const { storage } = memoryStorage(download);
  let state: { state: string; downloaded: number } | undefined;
  const library = new OfflineMediaLibrary(storage, (next) => { state = next; }, { retryWaitMs: 0 });
  await library.reconcile(urls(2), true);
  await library.run();
  expect(state).toMatchObject({ state: "Needs attention", downloaded: 0 });
  failing = false;
  await library.run();
  expect(state).toMatchObject({ state: "Ready offline", downloaded: 2 });
  expect(download).toHaveBeenCalledTimes(4);
});

it("waits before retrying, and stops asking for a file that keeps failing", async () => {
  const download = vi.fn(async () => { throw new Error("404"); });
  const waiting = new OfflineMediaLibrary(memoryStorage(download).storage, () => {}, { retryWaitMs: 60_000 });
  await waiting.reconcile(urls(1), true);
  await waiting.run();
  await waiting.run();
  expect(download).toHaveBeenCalledTimes(1);

  download.mockClear();
  const eager = new OfflineMediaLibrary(memoryStorage(download).storage, () => {}, { retryWaitMs: 0 });
  await eager.reconcile(urls(1), true);
  for (let pass = 0; pass < 8; pass++) await eager.run();
  expect(download).toHaveBeenCalledTimes(4);
  // Asking for a retry starts the count again.
  await eager.run(true);
  expect(download).toHaveBeenCalledTimes(5);
});

it("ends the pass after a run of failures instead of failing the whole library", async () => {
  const download = vi.fn(async () => { throw new Error("offline"); });
  const { storage, manifest } = memoryStorage(download);
  const library = new OfflineMediaLibrary(storage, () => {}, { concurrency: 4, retryWaitMs: 0 });
  await library.reconcile(urls(200), true);
  await library.run();
  expect(download.mock.calls.length).toBeLessThan(16);
  expect(manifest().filter((entry) => entry.attempts === 0).length).toBeGreaterThan(180);
});
