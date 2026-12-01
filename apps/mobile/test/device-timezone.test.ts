import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  stored: new Map<string, string>(),
  getFsrsSettings: vi.fn(),
  updateFsrsSettings: vi.fn(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => state.stored.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      state.stored.set(key, value);
    },
  },
}));
vi.mock("@/lib/api", () => ({
  api: {
    getFsrsSettings: state.getFsrsSettings,
    updateFsrsSettings: state.updateFsrsSettings,
  },
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));

import { saveDeviceTimezoneIfMissing } from "@/lib/study/device-timezone";

const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const savedKey = (userId: string) => `deephaus:study-timezone-saved:${userId}`;

beforeEach(() => {
  state.stored.clear();
  state.getFsrsSettings.mockReset();
  state.updateFsrsSettings.mockReset();
});

it("saves the phone's timezone for a student with none, and only fills the gap", async () => {
  state.getFsrsSettings.mockResolvedValue({ timezone: null });
  state.updateFsrsSettings.mockResolvedValue({ timezone: deviceZone });
  await saveDeviceTimezoneIfMissing("no-timezone");
  expect(state.updateFsrsSettings).toHaveBeenCalledWith({
    timezone: deviceZone,
    onlyIfUnset: true,
  });
  expect(state.stored.get(savedKey("no-timezone"))).toBe("1");
});

it("leaves a saved timezone alone and stops asking", async () => {
  state.getFsrsSettings.mockResolvedValue({ timezone: "Europe/Paris" });
  await saveDeviceTimezoneIfMissing("has-timezone");
  expect(state.updateFsrsSettings).not.toHaveBeenCalled();
  expect(state.stored.get(savedKey("has-timezone"))).toBe("1");
});

it("asks nothing once this phone knows a timezone is saved", async () => {
  state.stored.set(savedKey("known"), "1");
  await saveDeviceTimezoneIfMissing("known");
  expect(state.getFsrsSettings).not.toHaveBeenCalled();
});

it("asks once per launch, and again after a failed attempt", async () => {
  state.getFsrsSettings.mockRejectedValueOnce(new TypeError("Network request failed"));
  await saveDeviceTimezoneIfMissing("flaky");
  expect(state.stored.has(savedKey("flaky"))).toBe(false);

  state.getFsrsSettings.mockResolvedValue({ timezone: null });
  // A server from before timezone-only saves answers without one: not marked saved.
  state.updateFsrsSettings.mockResolvedValue({ timezone: null });
  await saveDeviceTimezoneIfMissing("flaky");
  await saveDeviceTimezoneIfMissing("flaky");
  expect(state.getFsrsSettings).toHaveBeenCalledTimes(2);
  expect(state.updateFsrsSettings).toHaveBeenCalledTimes(1);
  expect(state.stored.has(savedKey("flaky"))).toBe(false);
});
