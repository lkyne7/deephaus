import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { tryLocalApi, markPowerSyncServerWrite, getSession } = vi.hoisted(() => ({
  tryLocalApi: vi.fn(),
  markPowerSyncServerWrite: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/lib/offline/local-api", () => ({ tryLocalApi }));
vi.mock("@/lib/offline/db", () => ({ markPowerSyncServerWrite }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession } }),
}));

import { apiFetch } from "@/lib/api/fetch";

const originalFetch = global.fetch;

describe("apiFetch offline routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ data: { session: null } });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("falls back to local data for transient server failures on reads", async () => {
    const local = new Response(JSON.stringify({ source: "local" }), {
      status: 200,
    });
    tryLocalApi.mockResolvedValueOnce(null).mockResolvedValueOnce(local);
    global.fetch = vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 }));

    const response = await apiFetch("/api/stats/dashboard");

    expect(response).toBe(local);
    expect(tryLocalApi).toHaveBeenLastCalledWith(
      "/api/stats/dashboard",
      undefined,
      true,
    );
  });

  it("marks successful server mutations until PowerSync catches up", async () => {
    tryLocalApi.mockResolvedValue(null);
    global.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));

    await apiFetch("/api/cards/card-1", { method: "PUT" });

    expect(markPowerSyncServerWrite).toHaveBeenCalledOnce();
  });
});

describe("apiFetch online reads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ data: { session: null } });
    vi.stubGlobal("navigator", { onLine: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllGlobals();
  });

  it("asks the server without waiting for the local database to open", async () => {
    let finishLocalCheck: (value: null) => void = () => {};
    tryLocalApi.mockReturnValueOnce(new Promise((resolve) => (finishLocalCheck = resolve)));
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ source: "server" }), { status: 200 }));
    global.fetch = fetchMock;

    const pending = apiFetch("/api/stats/dashboard");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    // The local check is still running; the request is already on its way.
    finishLocalCheck(null);

    expect(await (await pending).json()).toEqual({ source: "server" });
  });

  it("uses the local answer when changes made here haven't uploaded yet", async () => {
    const local = new Response(JSON.stringify({ source: "local" }), { status: 200 });
    tryLocalApi.mockResolvedValueOnce(local);
    global.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));

    expect(await apiFetch("/api/stats/dashboard")).toBe(local);
  });

  it("still answers from the server when the local check itself fails", async () => {
    tryLocalApi.mockRejectedValueOnce(new Error("database is locked"));
    global.fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ source: "server" }), { status: 200 }));

    expect(await (await apiFetch("/api/stats/dashboard")).json()).toEqual({ source: "server" });
  });

  it("keeps writes on the old path: local first, then the server", async () => {
    tryLocalApi.mockResolvedValue(null);
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    global.fetch = fetchMock;

    await apiFetch("/api/cards/card-1", { method: "PUT" });

    expect(tryLocalApi).toHaveBeenCalledBefore(fetchMock);
  });
});
