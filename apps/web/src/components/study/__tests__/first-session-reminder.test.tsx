// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ saved: true }));

vi.mock("@/lib/api/fetch", () => ({
  apiFetch: vi.fn(async (path: string, init?: RequestInit) => {
    if (path !== "/api/notifications/settings") return new Response("{}", { status: 404 });
    if (init?.method === "PATCH" && !state.saved) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify({ web_push_public_key: "key" }));
  }),
}));
vi.mock("@/lib/notifications/client", () => ({
  thisDeviceState: async () => "off",
  enableThisDevice: async () => "on",
}));
vi.mock("@/lib/analytics/client", () => ({ analytics: { capture: vi.fn() } }));
vi.mock("@/lib/client-cache/user-context", () => ({ useAppShellUser: () => ({ setup: null }) }));
vi.mock("@/components/exams/use-exams", () => ({ useExamDetail: () => ({ data: undefined }) }));
vi.mock("swr", () => ({ default: () => ({ data: undefined }) }));

import { FirstSessionFinish } from "@/components/study/first-session";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function turnRemindersOn() {
  await act(async () => {
    root.render(
      <FirstSessionFinish deckId={null} studiedDeckId={null} reviewed={5} canKeepGoing={false} onKeepGoing={() => {}} />,
    );
  });
  await vi.waitFor(() => expect(container.textContent).toContain("Remind me"));
  const button = [...container.querySelectorAll("button")].find((node) => node.textContent === "Remind me")!;
  await act(async () => button.click());
}

it("says reminders are on once the time is saved", async () => {
  state.saved = true;
  await turnRemindersOn();
  expect(container.textContent).toContain("Reminders are on");
});

it("does not say reminders are on when the time could not be saved", async () => {
  state.saved = false;
  await turnRemindersOn();
  expect(container.textContent).not.toContain("Reminders are on");
  expect(container.textContent).toContain("could not be saved");
  expect(container.textContent).toContain("Remind me");
});
