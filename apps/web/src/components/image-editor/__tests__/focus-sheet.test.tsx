// @vitest-environment jsdom
import type { ImageOcclusionData } from "@deephaus/shared";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OcclusionFocusEditor } from "@/components/image-occlusion/occlusion-focus-editor";
import { useOcclusionEditor } from "@/components/image-occlusion/use-occlusion-editor";

let root: Root;
let host: HTMLDivElement;
const onClose = vi.fn();
const onWindowKey = vi.fn();

const DATA: ImageOcclusionData = {
  imageUrl: "https://x.test/heart.png",
  rects: [{ id: "a", x: 0.1, y: 0.1, width: 0.2, height: 0.1, ord: 1, enabled: true, label: "Aorta" }],
} as ImageOcclusionData;

function Harness() {
  const [data, setData] = useState<ImageOcclusionData>(DATA);
  const editor = useOcclusionEditor(data, setData);
  return (
    <OcclusionFocusEditor editor={editor} title="Heart" subtitle="1 card" onClose={onClose} primaryLabel="Done" onPrimary={() => undefined} />
  );
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const press = (target: Element, key: string) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  onClose.mockClear();
  onWindowKey.mockClear();
  window.addEventListener("keydown", onWindowKey);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  window.removeEventListener("keydown", onWindowKey);
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("lets go of the selected mask on Escape, then closes", async () => {
  await act(async () => $(".io-cards__row")!.click());
  expect($(".io-m.is-selected")).not.toBeNull();

  await press($(".io-focus__sheet")!, "Escape");
  expect($(".io-m.is-selected")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();

  await press($(".io-focus__sheet")!, "Escape");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("closes only an open menu on Escape", async () => {
  await act(async () => $(".untitled-menu-select__trigger")!.click());
  expect($(".untitled-menu-select__menu")).not.toBeNull();
  await press($(".untitled-menu-select__trigger")!, "Escape");
  expect($(".untitled-menu-select__menu")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps its keys from the page underneath, so Space can't grade a card", async () => {
  await press($(".io-focus__sheet")!, " ");
  await press($(".io-focus__sheet")!, "1");
  await press($(".io-focus__sheet")!, "Escape");
  expect(onWindowKey).not.toHaveBeenCalled();
});
