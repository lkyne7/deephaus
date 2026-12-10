import { afterEach, expect, it, vi } from "vitest";

const { init, register, capture } = vi.hoisted(() => ({
  init: vi.fn(),
  register: vi.fn(),
  capture: vi.fn(),
}));

vi.mock("posthog-js", () => ({ default: { init, register, capture } }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});

it("keeps rendered text out of session replays and autocapture", async () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.stubGlobal("window", {});
  const { loadAnalytics } = await import("@/lib/analytics/client");
  await loadAnalytics();
  expect(init).toHaveBeenCalledWith(
    "phc_test",
    expect.objectContaining({
      mask_all_text: true,
      session_recording: { maskAllInputs: true, maskTextSelector: "*" },
    }),
  );
});

it("holds events sent before PostHog has loaded and sends them, in order, once it has", async () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.stubGlobal("window", {});
  const { analytics, loadAnalytics } = await import("@/lib/analytics/client");
  analytics.capture("first", { n: 1 });
  analytics.capture("second");
  expect(capture).not.toHaveBeenCalled();

  await loadAnalytics();
  // Each keeps the time it happened at, not the time the library arrived.
  expect(capture.mock.calls).toEqual([
    ["first", { n: 1 }, { timestamp: expect.any(Date) }],
    ["second", undefined, { timestamp: expect.any(Date) }],
  ]);
  // The queue is started after the client is set up, never before.
  expect(init.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[0]);

  analytics.capture("third");
  expect(capture).toHaveBeenLastCalledWith("third", undefined, undefined);
});

it("does nothing when analytics aren't configured", async () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
  vi.stubGlobal("window", {});
  const { analytics, loadAnalytics } = await import("@/lib/analytics/client");
  analytics.capture("ignored");
  expect(await loadAnalytics()).toBeNull();
  expect(init).not.toHaveBeenCalled();
});
