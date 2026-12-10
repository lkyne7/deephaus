"use client";

import { useCallback, useLayoutEffect, useState } from "react";
import { usePaneWidth } from "@/components/create/pane-splitter";

/** Create's left pane (source and chat): its width in px, and whether it is open, remembered in this browser. */
const WIDTH_KEY = "dh-create-left-width";
const OPEN_KEY = "dh-create-chat-open";
export const LEFT_WIDTH = { initial: 400, min: 340, max: 760 };

/** Shared by the page and its loading skeleton, so the columns don't move when the page arrives. */
export function useLeftPane() {
  const pane = usePaneWidth(WIDTH_KEY, LEFT_WIDTH.initial, LEFT_WIDTH.min, LEFT_WIDTH.max);
  const [open, setOpenState] = useState(true);

  useLayoutEffect(() => {
    try {
      if (window.localStorage.getItem(OPEN_KEY) === "0") setOpenState(false);
    } catch {
      // Ignore storage access issues (private mode, etc.).
    }
  }, []);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    try {
      window.localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage access issues.
    }
  }, []);

  return { pane, open, setOpen };
}
