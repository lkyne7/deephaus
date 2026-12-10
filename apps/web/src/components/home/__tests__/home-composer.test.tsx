// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/offline/use-online", () => ({ useOnline: () => true }));
vi.mock("@/lib/create/use-generation-choice", () => ({
  useGenerationChoice: () => ({ controls: {}, flush: () => Promise.resolve() }),
}));
vi.mock("@/components/create/card-settings-menu", () => ({
  CardSettingsMenu: () => null,
  cardSettingsSummary: () => ({ label: "Basic", ariaLabel: "Card settings", title: "" }),
}));
vi.mock("@/components/create/composer-source-dialog", () => ({ ComposerSourceDialog: () => null }));
vi.mock("@/lib/voice/use-voice-prompt", () => ({
  appendTranscript: (a: string, b: string) => a + b,
  useVoicePrompt: () => ({ supported: false, clearError: () => undefined, error: null }),
}));

import { HomeComposer, type HomeComposerHandle } from "@/components/home/home-composer";
import { clearCreateHandoff, peekCreateHandoff } from "@/lib/create/handoff";

let root: Root;
let host: HTMLDivElement;

const input = () => host.querySelector("textarea")!;
const sendButton = () => host.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function paste(text: string, files: File[] = []) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.assign(event, {
    clipboardData: { files, types: files.length ? ["Files"] : ["text/plain"], getData: () => text },
  });
  await act(async () => void input().dispatchEvent(event));
  return event;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  push.mockReset();
  clearCreateHandoff();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("sends a topic to Create in the address", async () => {
  await act(async () => root.render(<HomeComposer placeholder="" />));
  expect(sendButton().disabled).toBe(true);
  await type("The Krebs cycle");
  await act(async () => sendButton().click());
  expect(push).toHaveBeenCalledWith("/create?prompt=The+Krebs+cycle");
  expect(peekCreateHandoff()).toBeNull();
});

it("hands over files with the message, and says which can't be used", async () => {
  await act(async () => root.render(<HomeComposer placeholder="" />));
  await paste("", [new File(["x"], "lecture.pdf", { type: "application/pdf" }), new File(["x"], "app.exe")]);
  expect(host.textContent).toContain("lecture.pdf");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("app.exe");
  await type("Only the definitions");
  await act(async () => sendButton().click());
  expect(push).toHaveBeenCalledWith("/create?new=1");
  expect(peekCreateHandoff()).toMatchObject({ text: "Only the definitions", attachments: [{ kind: "document" }] });
});

it("takes links and long notes as sources, and leaves short text in the message", async () => {
  await act(async () => root.render(<HomeComposer placeholder="" />));
  expect((await paste("mitosis")).defaultPrevented).toBe(false);
  await paste("https://example.com/article");
  await paste("A long chapter. ".repeat(1000));
  await act(async () => sendButton().click());
  expect(peekCreateHandoff()?.attachments.map((item) => item.kind)).toEqual(["website", "text"]);
});

it("hands over a typed message too long for the address", async () => {
  await act(async () => root.render(<HomeComposer placeholder="" />));
  const text = "word ".repeat(2000).trim();
  await type(text);
  await act(async () => sendButton().click());
  expect(push).toHaveBeenCalledWith("/create?new=1");
  expect(peekCreateHandoff()).toEqual({ text, attachments: [] });
});

it("sends something ready-made with its own deck name", async () => {
  const ref = createRef<HomeComposerHandle>();
  await act(async () => root.render(<HomeComposer ref={ref} placeholder="" />));
  await act(async () =>
    ref.current!.send({ text: "", attachments: [{ id: "s", kind: "text", text: "Notes" }], deckName: "Photosynthesis" }),
  );
  expect(peekCreateHandoff()?.deckName).toBe("Photosynthesis");
  expect(push).toHaveBeenCalledWith("/create?new=1");
});
