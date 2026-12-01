import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { markReminderCheckDue, registerDevice, removeDevice } from "@/lib/notifications/prefs";

type Call = { table: string; op: string; values?: unknown; filters: Array<[string, unknown]> };

/** A stand-in client that records each statement and answers it from `answer`. */
function fakeClient(answer: (call: Call) => { data?: unknown; error?: { message: string } | null } = () => ({})) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, op: "select", filters: [] };
      const result = async () => {
        calls.push(call);
        return { data: null, error: null, ...answer(call) };
      };
      const builder = {
        select: () => builder,
        upsert: (values: unknown) => ((call.op = "upsert"), (call.values = values), builder),
        update: (values: unknown) => ((call.op = "update"), (call.values = values), builder),
        delete: () => ((call.op = "delete"), builder),
        eq: (column: string, value: unknown) => (call.filters.push([column, value]), builder),
        maybeSingle: result,
        single: result,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          result().then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

const row = (enabled: boolean) => ({
  id: "device-1",
  user_id: "user-1",
  platform: "web",
  token: "https://push.example/endpoint",
  subscription: null,
  label: "Chrome on macOS",
  enabled,
  last_seen_at: "2026-12-01T10:00:00Z",
});

const device = { platform: "web" as const, token: "https://push.example/endpoint", label: "Chrome on macOS" };

describe("registerDevice", () => {
  it("turns a device on when the student asks, even one removed before", async () => {
    const { client, calls } = fakeClient(() => ({ data: row(true) }));
    expect((await registerDevice(client, "user-1", device)).enabled).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ table: "push_devices", op: "upsert" });
    expect(calls[0]!.values).toMatchObject({ user_id: "user-1", enabled: true });
  });

  it("leaves a device that was removed in settings off when it only checks in", async () => {
    const { client, calls } = fakeClient(() => ({ data: row(false) }));
    const result = await registerDevice(client, "user-1", { ...device, refresh: true });
    expect(result.enabled).toBe(false);
    expect(calls.map((call) => call.op)).toEqual(["select"]);
    expect(calls[0]!.filters).toEqual([
      ["platform", "web"],
      ["token", "https://push.example/endpoint"],
    ]);
  });

  it("restores a row the server dropped, and keeps a live one current, on a check-in", async () => {
    const dropped = fakeClient((call) => ({ data: call.op === "select" ? null : row(true) }));
    expect((await registerDevice(dropped.client, "user-1", { ...device, refresh: true })).enabled).toBe(true);
    expect(dropped.calls.map((call) => call.op)).toEqual(["select", "upsert"]);

    const live = fakeClient(() => ({ data: row(true) }));
    await registerDevice(live.client, "user-1", { ...device, refresh: true });
    expect(live.calls.map((call) => call.op)).toEqual(["select", "upsert"]);
  });
});

describe("removeDevice", () => {
  it("switches off a row picked in the settings list, so its device cannot sign itself up again", async () => {
    const { client, calls } = fakeClient();
    await removeDevice(client, "user-1", { id: "device-1" });
    expect(calls).toEqual([
      {
        table: "push_devices",
        op: "update",
        values: { enabled: false },
        filters: [
          ["user_id", "user-1"],
          ["id", "device-1"],
        ],
      },
    ]);
  });

  it("deletes the row when the device itself turns reminders off", async () => {
    const { client, calls } = fakeClient();
    await removeDevice(client, "user-1", { token: "desktop-abc12345" });
    expect(calls).toEqual([
      {
        table: "push_devices",
        op: "delete",
        filters: [
          ["user_id", "user-1"],
          ["token", "desktop-abc12345"],
        ],
      },
    ]);
  });

  it("reports a failed removal", async () => {
    const { client } = fakeClient(() => ({ error: { message: "denied" } }));
    await expect(removeDevice(client, "user-1", { id: "device-1" })).rejects.toThrow("denied");
  });
});

describe("markReminderCheckDue", () => {
  it("brings the student's next check forward to now", async () => {
    const { client, calls } = fakeClient();
    const before = Date.now();
    await markReminderCheckDue(client, "user-1");
    expect(calls[0]).toMatchObject({ table: "notification_state", op: "update", filters: [["user_id", "user-1"]] });
    const next = Date.parse((calls[0]!.values as { next_check_at: string }).next_check_at);
    expect(next).toBeGreaterThanOrEqual(before);
    expect(next).toBeLessThanOrEqual(Date.now());
  });

  it("never fails the save it follows", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { client } = fakeClient(() => ({ error: { message: "down" } }));
    await expect(markReminderCheckDue(client, "user-1")).resolves.toBeUndefined();
    const broken = { from: () => { throw new Error("offline"); } } as unknown as SupabaseClient;
    await expect(markReminderCheckDue(broken, "user-1")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
