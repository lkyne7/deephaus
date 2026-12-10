// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageOcclusionData } from "@deephaus/shared";

const api = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/api/fetch", () => ({ apiFetch: api.fetch }));
import { ImageOcclusionCardSection } from "@/components/image-occlusion/image-occlusion-card-section";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.setPointerCapture = () => {};

const box = (id: string, ord: number, x: number) => ({ id, x, y: 0.1, width: 0.2, height: 0.1, ord, enabled: true });
const DATA: ImageOcclusionData = { imageUrl: "https://cdn.test/a.png", rects: [box("a", 1, 0.1), box("b", 2, 0.6)] };

type Card = { front: string; back: string | null; occlusion_data: ImageOcclusionData };
let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

async function mountCard() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const seen: { card: Card } = { card: { front: "![](https://cdn.test/a.png)", back: null, occlusion_data: DATA } };
  function Parent() {
    const [card, setCard] = useState(seen.card);
    seen.card = card;
    return (
      <ImageOcclusionCardSection
        cardId="card"
        front={card.front}
        back={card.back}
        occlusionData={card.occlusion_data}
        onChange={(patch) => setCard((c) => ({ ...c, front: patch.front, back: patch.back, occlusion_data: patch.occlusion_data }))}
      />
    );
  }
  await act(async () => root.render(<Parent />));
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, seen };
}

const down = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })));
const up = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 })));
const type = (input: HTMLInputElement, text: string) =>
  act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const answer = (host: Element) => host.querySelector<HTMLInputElement>('input[placeholder="Answer under this box"]')!;
const labels = (card: Card) => card.occlusion_data.rects.map((rect) => rect.label);

describe("answers typed under occlusion boxes", () => {
  it.each(["another box", "the picture"])("keeps the answer when the next press is on %s", async (next) => {
    const { host, seen } = await mountCard();
    const boxes = host.querySelectorAll(".io-m__hit");
    await down(boxes[0]!);
    await up(boxes[0]!);
    await type(answer(host), "Aorta");
    await down(next === "another box" ? boxes[1]! : host.querySelector("[data-canvas-image]")!);
    // At once: opening another card right after must not drop it either.
    expect(labels(seen.card)).toEqual(["Aorta", undefined]);
  });

  it("keeps a title typed while labels are being found", async () => {
    const { host, seen } = await mountCard();
    let finish: (value: unknown) => void = () => {};
    api.fetch.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await act(async () => host.querySelector<HTMLButtonElement>(".io-pill-btn--detect")!.click());
    await type(host.querySelector<HTMLInputElement>('input[placeholder^="Shown above"]')!, "Heart");
    const found = { ...DATA, rects: [{ ...box("c", 1, 0.3), label: "Vena cava" }] };
    await act(async () => finish({ ok: true, json: async () => ({ occlusion_data: found, added: 1 }) }));
    expect(labels(seen.card)).toEqual(["Vena cava"]);
    expect(seen.card.front).toContain("Heart");
  });

  it("leaves the card opened next alone when labels are found after moving on", async () => {
    const onChange = vi.fn();
    let finish: (value: unknown) => void = () => {};
    api.fetch.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const host = document.createElement("div");
    const first = createRoot(host);
    await act(async () =>
      first.render(<ImageOcclusionCardSection key="one" cardId="one" front="" back={null} occlusionData={DATA} onChange={onChange} />),
    );
    await act(async () => host.querySelector<HTMLButtonElement>(".io-pill-btn--detect")!.click());
    await act(async () => first.render(<p>Another card</p>));
    await act(async () => finish({ ok: true, json: async () => ({ occlusion_data: DATA, added: 2 }) }));
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => first.unmount());
  });
});
