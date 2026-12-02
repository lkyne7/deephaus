import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = {
  getSession: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth }) }));

const assign = vi.fn();

async function load() {
  vi.resetModules();
  return import("../session-ended");
}

async function settle() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

beforeEach(() => {
  auth.getSession.mockReset();
  auth.getUser.mockReset();
  auth.signOut.mockReset().mockResolvedValue({ error: null });
  assign.mockReset();
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("window", { location: { pathname: "/dashboard", search: "?tab=1", assign } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("noteUnauthorizedResponse", () => {
  it("sends to sign-in, back to the same page, when the session cookies are gone", async () => {
    const { enableSessionEndedRedirect, noteUnauthorizedResponse } = await load();
    enableSessionEndedRedirect();
    auth.getSession.mockResolvedValue({ data: { session: null } });

    noteUnauthorizedResponse();
    await settle();

    expect(assign).toHaveBeenCalledWith("/login?next=%2Fdashboard%3Ftab%3D1");
  });

  it("signs out on this device first when the server rejects the session", async () => {
    const { enableSessionEndedRedirect, noteUnauthorizedResponse } = await load();
    enableSessionEndedRedirect();
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "t" } } });
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { status: 403, code: "session_not_found", message: "Session not found" } });

    noteUnauthorizedResponse();
    await settle();

    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("stays put when the session is still good (the 401 was about something else)", async () => {
    const { enableSessionEndedRedirect, noteUnauthorizedResponse } = await load();
    enableSessionEndedRedirect();
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "t" } } });
    auth.getUser.mockResolvedValue({ data: { user: { id: "u" } }, error: null });

    noteUnauthorizedResponse();
    await settle();

    expect(auth.signOut).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("stays put when auth can't be reached", async () => {
    const { enableSessionEndedRedirect, noteUnauthorizedResponse } = await load();
    enableSessionEndedRedirect();
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "t" } } });
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: "Failed to fetch", name: "AuthRetryableFetchError" } });

    noteUnauthorizedResponse();
    await settle();

    expect(assign).not.toHaveBeenCalled();
  });

  it("does nothing outside the signed-in app, or offline", async () => {
    const { enableSessionEndedRedirect, noteUnauthorizedResponse } = await load();
    auth.getSession.mockResolvedValue({ data: { session: null } });

    noteUnauthorizedResponse();
    await settle();
    expect(assign).not.toHaveBeenCalled();

    const off = enableSessionEndedRedirect();
    vi.stubGlobal("navigator", { onLine: false });
    noteUnauthorizedResponse();
    await settle();
    expect(assign).not.toHaveBeenCalled();
    off();
  });

  it("redirects once however many requests fail together", async () => {
    const { enableSessionEndedRedirect, noteUnauthorizedResponse } = await load();
    enableSessionEndedRedirect();
    auth.getSession.mockResolvedValue({ data: { session: null } });

    for (let i = 0; i < 5; i += 1) noteUnauthorizedResponse();
    await settle();
    noteUnauthorizedResponse();
    await settle();

    expect(auth.getSession).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledTimes(1);
  });
});
