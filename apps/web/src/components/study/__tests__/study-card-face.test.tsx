// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudyCardFace, type StudyFaceCard } from "@/components/study/study-chrome";

const BASIC: StudyFaceCard = {
  type: "basic",
  front: "Capital of France?",
  back: "Paris",
  cloze_text: null,
  extra: "On the Seine",
  cloze_ord: null,
};

describe("StudyCardFace", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(() => act(() => root.unmount()));
  const show = (card: StudyFaceCard, revealed: boolean) =>
    act(() => root.render(<StudyCardFace card={card} cardKey="1" revealed={revealed} textScaleIndex={0} />));

  it("shows a basic card's notes under its answer, only once revealed", () => {
    show(BASIC, false);
    expect(host.textContent).toBe("Capital of France?");
    show(BASIC, true);
    expect(host.textContent).toBe("Capital of France?ParisOn the Seine");
  });

  it("shows the notes once when there is no answer text", () => {
    show({ ...BASIC, back: null }, true);
    expect(host.textContent).toBe("Capital of France?On the Seine");
  });
});
