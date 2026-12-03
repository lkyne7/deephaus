// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useCollapsingHead } from "@/components/workbench/use-collapsing-head";

let root: Root;
let host: HTMLDivElement;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness() {
  const listRef = useRef<HTMLDivElement>(null);
  const collapsed = useCollapsingHead(listRef);
  return (
    <>
      <div data-testid="top" data-collapsed={collapsed ? "" : undefined} />
      <div data-testid="list" ref={listRef} />
    </>
  );
}

function list() {
  return host.querySelector<HTMLDivElement>('[data-testid="list"]')!;
}

function collapsed() {
  return host.querySelector('[data-testid="top"]')!.hasAttribute("data-collapsed");
}

function size(scrollHeight: number, clientHeight = 500) {
  Object.defineProperty(list(), "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(list(), "clientHeight", { configurable: true, value: clientHeight });
}

function scrollTo(top: number) {
  act(() => {
    list().scrollTop = top;
    list().dispatchEvent(new Event("scroll"));
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("collapses once scrolled down a long list and expands back at the top", () => {
  size(3000);
  expect(collapsed()).toBe(false);
  scrollTo(10);
  expect(collapsed()).toBe(false);
  scrollTo(40);
  expect(collapsed()).toBe(true);
  // Between the thresholds it holds its state, so slow scrolling doesn't flicker.
  scrollTo(12);
  expect(collapsed()).toBe(true);
  scrollTo(0);
  expect(collapsed()).toBe(false);
});

it("stays open on a list that barely overflows", () => {
  size(560);
  scrollTo(50);
  expect(collapsed()).toBe(false);
});

it("expands when the list gets too short to scroll", () => {
  size(3000);
  scrollTo(400);
  expect(collapsed()).toBe(true);
  size(510);
  scrollTo(10);
  expect(collapsed()).toBe(false);
});
