// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ resolve: null as null | ((value: unknown) => void) }));
vi.mock("@/lib/cards/card-ai-actions-client", () => ({
  generateCardMnemonicApi: vi.fn(() => new Promise((resolve) => (api.resolve = resolve))),
  regenerateCardApi: vi.fn(),
}));

import { useCardRewrite, type CardContentFields } from "../card-rewrite";

const fieldsOf = (front: string): CardContentFields => ({ front, back: "b", cloze_text: null, extra: null });
let root: Root;
let rewrite: ReturnType<typeof useCardRewrite>;
type Props = {
  cardId: string;
  apply: (fields: CardContentFields, source: "rewrite" | "undo") => void;
  applyElsewhere: (cardId: string, fields: CardContentFields) => void;
};
function Harness({ cardId, apply, applyElsewhere }: Props) {
  rewrite = useCardRewrite({
    cardId,
    cardType: "basic",
    current: fieldsOf(`${cardId} text`),
    flush: async () => {},
    apply,
    applyElsewhere,
  });
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("keeps a rewrite of card A off card B when it finishes after the switch", async () => {
  const apply = vi.fn();
  const applyElsewhere = vi.fn();
  await act(async () => root.render(createElement(Harness, { cardId: "A", apply, applyElsewhere })));
  let running!: Promise<void>;
  await act(async () => {
    running = rewrite.run("mnemonic");
  });
  await act(async () => root.render(createElement(Harness, { cardId: "B", apply, applyElsewhere })));
  await act(async () => {
    api.resolve!({ front: "rewritten A", back: "b", cloze_text: null, extra: null });
    await running;
  });

  expect(apply).not.toHaveBeenCalled();
  expect(applyElsewhere).toHaveBeenCalledWith("A", fieldsOf("rewritten A"));
});

it("applies a rewrite to the card it started on", async () => {
  const apply = vi.fn();
  const applyElsewhere = vi.fn();
  await act(async () => root.render(createElement(Harness, { cardId: "A", apply, applyElsewhere })));
  let running!: Promise<void>;
  await act(async () => {
    running = rewrite.run("mnemonic");
  });
  await act(async () => {
    api.resolve!({ front: "rewritten A", back: "b", cloze_text: null, extra: null });
    await running;
  });

  expect(apply).toHaveBeenCalledWith(fieldsOf("rewritten A"), "rewrite");
  expect(applyElsewhere).not.toHaveBeenCalled();
});
