"use client";

import { useCallback, useSyncExternalStore } from "react";

import {
  CARD_FONT_STACKS,
  CARD_FONT_STORAGE_KEY,
  CARD_FONT_VAR,
  DEFAULT_CARD_FONT,
  DYSLEXIA_FONT_URL,
  DYSLEXIA_LINK_ID,
  isCardFont,
  type CardFont,
} from "@/lib/ui/card-font-config";

// The settings live in card-font-config.ts so the server root layout can read
// them; import the pre-paint script from there, never through this module.
export { CARD_FONTS, CARD_FONT_STORAGE_KEY, DEFAULT_CARD_FONT, isCardFont, type CardFont } from "@/lib/ui/card-font-config";

function readStoredCardFont(): CardFont {
  if (typeof window === "undefined") return DEFAULT_CARD_FONT;
  try {
    const raw = window.localStorage.getItem(CARD_FONT_STORAGE_KEY);
    return isCardFont(raw) ? raw : DEFAULT_CARD_FONT;
  } catch {
    return DEFAULT_CARD_FONT;
  }
}

function writeStoredCardFont(font: CardFont): void {
  try {
    if (font === DEFAULT_CARD_FONT) window.localStorage.removeItem(CARD_FONT_STORAGE_KEY);
    else window.localStorage.setItem(CARD_FONT_STORAGE_KEY, font);
  } catch {
    // Ignore quota / private mode errors.
  }
}

function loadDyslexiaFont(): void {
  if (document.getElementById(DYSLEXIA_LINK_ID)) return;
  const link = document.createElement("link");
  link.id = DYSLEXIA_LINK_ID;
  link.rel = "stylesheet";
  link.href = DYSLEXIA_FONT_URL;
  document.head.appendChild(link);
}

function applyCardFont(font: CardFont): void {
  const stack = CARD_FONT_STACKS[font];
  const root = document.documentElement;
  if (stack) root.style.setProperty(CARD_FONT_VAR, stack);
  else root.style.removeProperty(CARD_FONT_VAR);
  if (font === "dyslexia") loadDyslexiaFont();
}

const listeners = new Set<() => void>();
let initialized = false;
let current: CardFont = DEFAULT_CARD_FONT;

function ensureInitialized() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  current = readStoredCardFont();
}

function setCurrent(next: CardFont) {
  ensureInitialized();
  if (current === next) return;
  current = next;
  writeStoredCardFont(next);
  applyCardFont(next);
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  ensureInitialized();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): CardFont {
  ensureInitialized();
  return current;
}

function getServerSnapshot(): CardFont {
  return DEFAULT_CARD_FONT;
}

export function useCardFont(): { cardFont: CardFont; setCardFont: (font: CardFont) => void } {
  const cardFont = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setCardFont = useCallback((next: CardFont) => setCurrent(next), []);
  return { cardFont, setCardFont };
}
