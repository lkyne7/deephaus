import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  registerDevice: vi.fn(),
  removeDevice: vi.fn(),
  loadDevices: vi.fn(),
  loadNotificationPrefs: vi.fn(),
  saveNotificationPrefs: vi.fn(),
  markReminderCheckDue: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => "service-client" }));
vi.mock("@/lib/notifications/config", () => ({ vapidConfig: () => ({ publicKey: "public-key" }) }));
vi.mock("@/lib/notifications/prefs", () => ({
  deviceDto: (device: { id: string; enabled: boolean }) => ({ id: device.id, enabled: device.enabled }),
  registerDevice: mocks.registerDevice,
  removeDevice: mocks.removeDevice,
  loadDevices: mocks.loadDevices,
  loadNotificationPrefs: mocks.loadNotificationPrefs,
  saveNotificationPrefs: mocks.saveNotificationPrefs,
  markReminderCheckDue: mocks.markReminderCheckDue,
}));

import { POST as registerRoute } from "@/app/api/notifications/devices/route";
import { GET as settingsRoute, PATCH as patchSettingsRoute } from "@/app/api/notifications/settings/route";

function json(url: string, method: string, body: unknown) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const desktop = { platform: "desktop", token: "desktop-12345678", timezone: "America/Toronto" };
const prefs = { enabled: true, exam_reminders: true, daily_reviews: true, quiet_start: 1320, quiet_end: 480, daily_time: 1140 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ user: { id: "user-1" }, supabase: "user-client", response: null });
  mocks.registerDevice.mockResolvedValue({ id: "device-1", enabled: true });
  mocks.loadNotificationPrefs.mockResolvedValue({ prefs, timezone: "America/Toronto" });
  mocks.saveNotificationPrefs.mockResolvedValue({ prefs, timezone: "America/Toronto" });
  mocks.loadDevices.mockResolvedValue([]);
});

describe("POST /api/notifications/devices", () => {
  it("has the dispatcher look again when a student turns a device on", async () => {
    const response = await registerRoute(json("https://app.test/api/notifications/devices", "POST", desktop));
    expect(response.status).toBe(201);
    expect(mocks.registerDevice).toHaveBeenCalledWith("service-client", "user-1", expect.objectContaining(desktop));
    expect(mocks.markReminderCheckDue).toHaveBeenCalledWith("service-client", "user-1");
  });

  it("leaves the schedule alone for a check-in that changes nothing", async () => {
    const response = await registerRoute(
      json("https://app.test/api/notifications/devices", "POST", { ...desktop, refresh: true }),
    );
    expect(response.status).toBe(201);
    expect(mocks.registerDevice).toHaveBeenCalledWith(
      "service-client",
      "user-1",
      expect.objectContaining({ refresh: true }),
    );
    expect(mocks.markReminderCheckDue).not.toHaveBeenCalled();
  });

  it("looks again when a check-in reports a new time zone", async () => {
    mocks.loadNotificationPrefs.mockResolvedValue({ prefs, timezone: "Europe/London" });
    await registerRoute(json("https://app.test/api/notifications/devices", "POST", { ...desktop, refresh: true }));
    expect(mocks.saveNotificationPrefs).toHaveBeenCalledWith("user-client", "user-1", { timezone: "America/Toronto" });
    expect(mocks.markReminderCheckDue).toHaveBeenCalledTimes(1);
  });

  it("tells a device removed in settings that it is off, and changes nothing for it", async () => {
    mocks.registerDevice.mockResolvedValue({ id: "device-1", enabled: false });
    const response = await registerRoute(
      json("https://app.test/api/notifications/devices", "POST", { ...desktop, refresh: true }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ device: { id: "device-1", enabled: false } });
    expect(mocks.saveNotificationPrefs).not.toHaveBeenCalled();
    expect(mocks.markReminderCheckDue).not.toHaveBeenCalled();
  });
});

describe("/api/notifications/settings", () => {
  it("re-evaluates the student as soon as times or quiet hours change", async () => {
    const response = await patchSettingsRoute(
      json("https://app.test/api/notifications/settings", "PATCH", { quiet_end: 360, daily_time: 390 }),
    );
    expect(response.status).toBe(200);
    expect(mocks.saveNotificationPrefs).toHaveBeenCalledWith("user-client", "user-1", { quiet_end: 360, daily_time: 390 });
    expect(mocks.markReminderCheckDue).toHaveBeenCalledWith("service-client", "user-1");
  });

  it("does not touch the schedule for a rejected change", async () => {
    const response = await patchSettingsRoute(
      json("https://app.test/api/notifications/settings", "PATCH", { daily_time: 2000 }),
    );
    expect(response.status).toBe(400);
    expect(mocks.markReminderCheckDue).not.toHaveBeenCalled();
  });

  it("lists only devices that are on, not ones removed and waiting to check in", async () => {
    mocks.loadDevices.mockResolvedValue([
      { id: "device-1", enabled: true },
      { id: "device-2", enabled: false },
    ]);
    const body = await (await settingsRoute()).json();
    expect(body.devices).toEqual([{ id: "device-1", enabled: true }]);
  });
});
