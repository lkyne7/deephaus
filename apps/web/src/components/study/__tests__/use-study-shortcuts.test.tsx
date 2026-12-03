// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStudyShortcuts } from "@/components/study/use-study-session-controls";

type Props = Parameters<typeof useStudyShortcuts>[0];

function Harness(props: Props) {
  useStudyShortcuts(props);
  return null;
}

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

function render(overrides: Partial<Props>) {
  const props: Props = {
    panelMode: null,
    setPanelMode: vi.fn(),
    revealed: false,
    onReveal: vi.fn(),
    onGrade: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onSuspend: vi.fn(),
    textScaleIndex: 2,
    onTextScaleChange: vi.fn(),
    ...overrides,
  };
  act(() => root.render(<Harness {...props} />));
  return props;
}

function press(key: string, repeat = false) {
  const event = new KeyboardEvent("keydown", { key, repeat, cancelable: true, bubbles: true });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

it("reveals and grades on a fresh press", () => {
  const hidden = render({ revealed: false });
  press(" ");
  expect(hidden.onReveal).toHaveBeenCalledTimes(1);

  const shown = render({ revealed: true });
  press(" ");
  press("2");
  expect(shown.onGrade).toHaveBeenNthCalledWith(1, "good");
  expect(shown.onGrade).toHaveBeenNthCalledWith(2, "hard");
});

it("ignores a held key, so holding Space cannot grade cards unseen", () => {
  const hidden = render({ revealed: false });
  const space = press(" ", true);
  expect(hidden.onReveal).not.toHaveBeenCalled();
  // Space still mustn't scroll the page.
  expect(space.defaultPrevented).toBe(true);

  const shown = render({ revealed: true });
  press(" ", true);
  press("Enter", true);
  press("3", true);
  press("@", true);
  press("ArrowLeft", true);
  expect(shown.onGrade).not.toHaveBeenCalled();
  expect(shown.onSuspend).not.toHaveBeenCalled();
  expect(shown.onUndo).not.toHaveBeenCalled();
});

it("lets the text size keys repeat", () => {
  const props = render({});
  press("]", true);
  expect(props.onTextScaleChange).toHaveBeenCalledWith(3);
});

it("does not grade while grading is blocked", () => {
  const props = render({ revealed: true, gradingBlocked: true });
  press(" ");
  press("1");
  expect(props.onGrade).not.toHaveBeenCalled();
});

it("lets Enter on a focused card link open the link instead of grading", () => {
  const link = document.createElement("a");
  link.href = "https://example.com";
  document.body.appendChild(link);
  const shown = render({ revealed: true });
  const event = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true });
  act(() => {
    link.dispatchEvent(event);
  });
  expect(shown.onGrade).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
  // Space still reveals or grades from a focused link, as from anywhere on the card.
  act(() => {
    link.dispatchEvent(new KeyboardEvent("keydown", { key: " ", cancelable: true, bubbles: true }));
  });
  expect(shown.onGrade).toHaveBeenCalledWith("good");
  link.remove();
});

it("shows a one-by-one card's blanks all at once with a comma, before the answer only", () => {
  const props = render({ onRevealAll: vi.fn() });
  press(",");
  expect(props.onRevealAll).toHaveBeenCalledTimes(1);
  expect(props.onReveal).not.toHaveBeenCalled();

  const revealed = render({ revealed: true, onRevealAll: vi.fn() });
  press(",");
  expect(revealed.onRevealAll).not.toHaveBeenCalled();
});
