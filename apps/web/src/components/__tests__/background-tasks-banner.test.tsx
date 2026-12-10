// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ tasks: [] as Array<Record<string, unknown>>, recents: true }));
vi.mock("@/lib/background-tasks/context", () => ({
  estimateTaskEtaMs: () => null,
  formatTaskEta: () => "",
  taskPhaseLabel: (task: { status: string }) => (task.status === "ready" ? "3 cards ready" : "Writing cards"),
  useBackgroundTasks: () => ({ tasks: state.tasks, dismissTask: vi.fn(), inlineProjectId: null }),
}));
vi.mock("@/lib/credits/use-usage-limit", () => ({ useUsageLimitCopy: () => ({ actionLabel: "Upgrade" }) }));
vi.mock("@/components/settings/settings-context", () => ({ useSettings: () => ({ openSettings: vi.fn() }) }));
vi.mock("@/lib/use-auto-dismiss", () => ({ useAutoDismiss: () => undefined }));
vi.mock("@/lib/sidebar-recents-visibility", () => ({ useSidebarRecentsVisible: () => state.recents }));

import { BackgroundTasksBanner } from "@/components/background-tasks-banner";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

function show(status: string, recents: boolean) {
  state.recents = recents;
  state.tasks = [{ id: "run", kind: "generation", projectId: "deck", title: "Neurons", status, progress: 50 }];
  act(() => root.render(<BackgroundTasksBanner />));
  return host.textContent ?? "";
}

it("announces cards that finish with the sidebar folded away", () => {
  expect(show("running", false)).toContain("Writing cards");
  expect(show("ready", false)).toContain("3 cards ready");
});

it("stays quiet about a run the sidebar already showed finishing", () => {
  show("running", true);
  expect(show("ready", true)).toBe("");
  expect(show("ready", false)).toBe("");
});

it("stays quiet about a run that had finished before the page loaded", () => {
  expect(show("ready", false)).toBe("");
});
