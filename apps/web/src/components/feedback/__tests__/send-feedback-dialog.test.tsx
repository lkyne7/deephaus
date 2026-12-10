// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sendFeedback = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => "/decks" }));
vi.mock("@/lib/feedback/client", () => ({
  feedbackKeys: { mine: "mine" },
  SCREENSHOT_MAX_BYTES: 1_000_000,
  sendFeedback,
}));
vi.mock("@/components/motion/animated-modal", () => ({
  AnimatedModal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { SendFeedbackDialog } from "@/components/feedback/send-feedback-dialog";

let root: Root;
let host: HTMLDivElement;

async function type(text: string) {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sendFeedback.mockReset().mockRejectedValue(new Error("Timed out"));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<SendFeedbackDialog open onClose={() => undefined} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const sentId = (call: number) => sendFeedback.mock.calls[call]![0].id as string;

it("keeps one id when the same report is sent again, and takes a new one once it is changed", async () => {
  await type("The deck list is empty");
  await submit();
  await submit();
  expect(sentId(1)).toBe(sentId(0));

  // The first send may have been filed; under its id the added words would be dropped.
  await type("The deck list is empty after an import");
  await submit();
  expect(sentId(2)).not.toBe(sentId(0));
});
