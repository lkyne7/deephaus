import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAccountCaches, isAccountCache } from "@/lib/auth/sign-out-cleanup";

afterEach(() => vi.unstubAllGlobals());

describe("clearAccountCaches", () => {
  it("knows which caches hold one account's pages, data and media", () => {
    for (const name of ["pages", "pages-rsc", "pages-rsc-prefetch", "next-data", "others", "cross-origin", "deephaus-media-user-1"]) {
      expect(isAccountCache(name), name).toBe(true);
    }
    // App code, fonts and the precache are the same for everyone.
    for (const name of ["next-static-js-assets", "static-font-assets", "google-fonts-webfonts", "serwist-precache-v2-https://app.test/"]) {
      expect(isAccountCache(name), name).toBe(false);
    }
  });

  it("deletes those caches and leaves the rest", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => ["pages", "pages-rsc", "next-static-js-assets", "deephaus-media-user-1", "serwist-precache-v2"],
      delete: async (name: string) => (deleted.push(name), true),
    });
    await clearAccountCaches();
    expect(deleted.sort()).toEqual(["deephaus-media-user-1", "pages", "pages-rsc"]);
  });

  it("clears the desktop app's due count", async () => {
    const setBadgeCount = vi.fn();
    vi.stubGlobal("deephausDesktop", { setBadgeCount });
    await clearAccountCaches();
    expect(setBadgeCount).toHaveBeenCalledWith(0);
  });

  it("does nothing, quietly, where Cache Storage is missing or refuses", async () => {
    await expect(clearAccountCaches()).resolves.toBeUndefined();
    vi.stubGlobal("caches", { keys: async () => { throw new Error("SecurityError"); } });
    await expect(clearAccountCaches()).resolves.toBeUndefined();
  });
});
