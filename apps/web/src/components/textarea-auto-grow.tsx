"use client";

import { useEffect } from "react";

/** Height that shows all of a text box's text, within its CSS min and max height. */
export function fitTextarea(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  const borders = el.offsetHeight - el.clientHeight;
  el.style.height = `${el.scrollHeight + borders}px`;
}

/**
 * Text boxes grow to fit their text through CSS `field-sizing: content` (see
 * globals.css). Browsers without it (Firefox, older Safari) get the same here:
 * every text box is fitted when it appears, when it's focused and as it's typed in.
 */
export function TextareaAutoGrow() {
  useEffect(() => {
    if (typeof CSS !== "undefined" && CSS.supports("field-sizing", "content")) return;

    const fitTarget = (event: Event) => {
      if (event.target instanceof HTMLTextAreaElement) fitTextarea(event.target);
    };
    const fitWithin = (node: Node) => {
      if (node instanceof HTMLTextAreaElement) fitTextarea(node);
      else if (node instanceof Element) node.querySelectorAll("textarea").forEach(fitTextarea);
    };

    document.addEventListener("input", fitTarget, true);
    document.addEventListener("focusin", fitTarget, true);
    // React fills a value in after the element is added, so fit on the next frame.
    let frame = 0;
    const pending = new Set<Node>();
    const observer = new MutationObserver((records) => {
      for (const record of records) record.addedNodes.forEach((node) => pending.add(node));
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        pending.forEach(fitWithin);
        pending.clear();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    fitWithin(document.body);

    return () => {
      document.removeEventListener("input", fitTarget, true);
      document.removeEventListener("focusin", fitTarget, true);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return null;
}
