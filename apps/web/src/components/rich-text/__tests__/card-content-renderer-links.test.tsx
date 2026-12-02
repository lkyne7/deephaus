// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CardContentRenderer } from "@/components/rich-text/card-content-renderer";

vi.mock("@/components/card-audio-player", () => ({ CardAudioPlayer: () => null }));
vi.mock("@/components/managed-card-image", () => ({ ManagedCardImage: () => null }));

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

it("renders card links to open in a new tab with no opener", () => {
  act(() => root.render(<CardContentRenderer content="See [the guide](https://example.com/a)" />));
  const link = container.querySelector("a")!;
  expect(link.getAttribute("href")).toBe("https://example.com/a");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
});

it("keeps a link click from reaching the row or card around it", () => {
  const onRowClick = vi.fn();
  act(() =>
    root.render(
      <div onClick={onRowClick}>
        <CardContentRenderer content="See [the guide](https://example.com/a) and more" />
      </div>,
    ),
  );
  const link = container.querySelector("a")!;
  link.addEventListener("click", (event) => event.preventDefault());
  act(() => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  expect(onRowClick).not.toHaveBeenCalled();
  act(() => container.querySelector("p")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(onRowClick).toHaveBeenCalledTimes(1);
});

it("never shows an unsafe address", () => {
  act(() => root.render(<CardContentRenderer content='[x](javascript:alert(1)) <a href="data:text/html,x">y</a>' />));
  expect(container.querySelector("a[href]")).toBeNull();
  expect(container.innerHTML).not.toMatch(/javascript|data:/);
});

it("hides a linked cloze answer until it is revealed", () => {
  const content = "By {{c1::[Ada](https://example.com/ada)}}";
  act(() => root.render(<CardContentRenderer content={content} clozeMode="hidden" activeClozeOrd={1} studyView />));
  expect(container.textContent).not.toContain("Ada");
  expect(container.innerHTML).not.toContain("example.com");
  act(() => root.render(<CardContentRenderer content={content} clozeMode="revealed" activeClozeOrd={1} studyView />));
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/ada");
});
