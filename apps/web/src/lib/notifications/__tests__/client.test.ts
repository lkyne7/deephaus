import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));

import { refreshThisDevice, releaseThisDeviceBeforeSignOut, thisDeviceState } from "@/lib/notifications/client";

const DEVICE_KEY = "deephaus-reminder-device";

function requests() {
  return apiFetch.mock.calls.map(([path, init]) => ({
    path,
    method: (init as RequestInit).method,
    body: JSON.parse((init as RequestInit).body as string),
  }));
}

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

/** The desktop shell: a bridge on window and this device's id in local storage. */
function stubDesktop(token: string | null) {
  const localStorage = storage(token ? { [DEVICE_KEY]: token } : {});
  vi.stubGlobal("window", { deephausDesktop: {}, localStorage });
  vi.stubGlobal("navigator", { userAgent: "Macintosh" });
  return localStorage;
}

/** A browser with notifications allowed and, optionally, a push subscription. */
function stubBrowser(subscribed: boolean) {
  const subscription = {
    endpoint: "https://push.example/endpoint",
    toJSON: () => ({ endpoint: "https://push.example/endpoint", keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: vi.fn(async () => true),
  };
  let current: typeof subscription | null = subscribed ? subscription : null;
  subscription.unsubscribe.mockImplementation(async () => ((current = null), true));
  const registration = { pushManager: { getSubscription: async () => current } };
  vi.stubGlobal("window", { PushManager: {}, Notification: {} });
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("navigator", {
    userAgent: "Chrome/130 Macintosh",
    serviceWorker: { getRegistration: async () => registration },
  });
  return subscription;
}

function answer(device: { enabled: boolean } | null, ok = true) {
  apiFetch.mockImplementation(async (_path: string, init: RequestInit) =>
    init.method === "POST"
      ? new Response(JSON.stringify(device ? { device } : {}), { status: ok ? 201 : 500 })
      : new Response(JSON.stringify({ ok: true })),
  );
}

// Braces matter: a function returned from beforeEach is run as its cleanup.
beforeEach(() => {
  apiFetch.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("refreshThisDevice", () => {
  it("checks a browser in as a refresh, so the server can tell it from being turned on", async () => {
    const subscription = stubBrowser(true);
    answer({ enabled: true });
    await refreshThisDevice();
    expect(requests()).toEqual([
      {
        path: "/api/notifications/devices",
        method: "POST",
        body: expect.objectContaining({ platform: "web", token: subscription.endpoint, refresh: true }),
      },
    ]);
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(await thisDeviceState("public-key")).toBe("on");
  });

  it("turns a browser off when it finds it was removed in settings", async () => {
    const subscription = stubBrowser(true);
    answer({ enabled: false });
    await refreshThisDevice();
    expect(requests().map((request) => request.method)).toEqual(["POST", "DELETE"]);
    expect(requests()[1]!.body).toEqual({ token: subscription.endpoint });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(await thisDeviceState("public-key")).toBe("off");
  });

  it("forgets the desktop app's id when it was removed in settings", async () => {
    const localStorage = stubDesktop("desktop-12345678");
    answer({ enabled: false });
    await refreshThisDevice();
    expect(requests().map((request) => request.method)).toEqual(["POST", "DELETE"]);
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull();
    expect(await thisDeviceState(null)).toBe("off");
  });

  it("does nothing where reminders were never turned on", async () => {
    stubBrowser(false);
    await refreshThisDevice();
    stubDesktop(null);
    await refreshThisDevice();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe("releaseThisDeviceBeforeSignOut", () => {
  it("removes a browser's registration and ends its push subscription", async () => {
    const subscription = stubBrowser(true);
    answer(null);
    await releaseThisDeviceBeforeSignOut();
    expect(requests()).toEqual([
      { path: "/api/notifications/devices", method: "DELETE", body: { token: subscription.endpoint } },
    ]);
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("still ends the push subscription when the server cannot be reached", async () => {
    const subscription = stubBrowser(true);
    apiFetch.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(releaseThisDeviceBeforeSignOut()).resolves.toBeUndefined();
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("drops only the desktop app's server row, keeping its id for the next sign-in", async () => {
    const localStorage = stubDesktop("desktop-12345678");
    answer(null);
    await releaseThisDeviceBeforeSignOut();
    expect(requests()).toEqual([
      { path: "/api/notifications/devices", method: "DELETE", body: { token: "desktop-12345678" } },
    ]);
    expect(localStorage.getItem(DEVICE_KEY)).toBe("desktop-12345678");
  });

  it("does not hold sign-out up when the request hangs", async () => {
    stubDesktop("desktop-12345678");
    apiFetch.mockImplementation(() => new Promise(() => undefined));
    const started = Date.now();
    await releaseThisDeviceBeforeSignOut(20);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
