// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clozeStepCount, useOneByOneReveal, type OneByOneReveal } from "@/lib/study/one-by-one";

const LIST = "Causes: {{c1::gallstones}}, {{c1::ethanol}}, {{c2::trauma}} and {{c1::steroids}}";

describe("clozeStepCount", () => {
  it("counts the asked deletions across text split by an image", () => {
    expect(clozeStepCount(LIST, 1)).toBe(3);
    expect(clozeStepCount(LIST, 2)).toBe(1);
    expect(clozeStepCount(`{{c1::a}}\n\n![](https://example.com/x.png)\n\n{{c1::b}}`, 1)).toBe(2);
    expect(clozeStepCount(null, 1)).toBe(0);
  });
});

type Card = { queue_key: string; type: string; cloze_text: string; cloze_ord: number; one_by_one?: boolean };

let container: HTMLDivElement;
let root: Root;
let latest: { reveal: OneByOneReveal; revealed: boolean };

function Harness({ card }: { card: Card }) {
  const [revealed, setRevealed] = useState(false);
  latest = { reveal: useOneByOneReveal(card, revealed, setRevealed), revealed };
  return null;
}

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

const card = (overrides: Partial<Card> = {}): Card => ({
  queue_key: "a:1",
  type: "cloze",
  cloze_text: LIST,
  cloze_ord: 1,
  one_by_one: true,
  ...overrides,
});

describe("useOneByOneReveal", () => {
  it("shows one blank per step, then the answer", () => {
    act(() => root.render(<Harness card={card()} />));
    expect(latest.reveal).toMatchObject({ stepping: true, shown: 0, total: 3 });
    act(() => latest.reveal.revealNext());
    expect(latest.reveal.shown).toBe(1);
    act(() => latest.reveal.revealNext());
    expect(latest.reveal.shown).toBe(2);
    expect(latest.revealed).toBe(false);
    act(() => latest.reveal.revealNext());
    expect(latest.revealed).toBe(true);
    expect(latest.reveal.stepping).toBe(false);
  });

  it("starts the next card from its first blank", () => {
    act(() => root.render(<Harness card={card()} />));
    act(() => latest.reveal.revealNext());
    act(() => root.render(<Harness card={card({ queue_key: "b:1" })} />));
    expect(latest.reveal.shown).toBe(0);
  });

  it("reveals as usual when the switch is off or only one blank is asked", () => {
    act(() => root.render(<Harness card={card({ one_by_one: false })} />));
    expect(latest.reveal.stepping).toBe(false);
    act(() => latest.reveal.revealNext());
    expect(latest.revealed).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Harness card={card({ cloze_ord: 2 })} />));
    expect(latest.reveal.stepping).toBe(false);
  });
});
