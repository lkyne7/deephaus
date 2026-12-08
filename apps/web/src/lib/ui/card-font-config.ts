/**
 * Card font settings shared by the client store (card-font.ts) and the root
 * layout's pre-paint script. Deliberately not "use client": a server component
 * that imports a value from a client module gets a client reference instead of
 * the value, and the root layout's <head> then waited on that module's chunks
 * while hydrating (see app/layout.tsx).
 */
export type CardFont = "serif" | "sans" | "system" | "dyslexia";

export const CARD_FONTS: Array<{ id: CardFont; label: string }> = [
  { id: "serif", label: "Serif" },
  { id: "sans", label: "Sans" },
  { id: "system", label: "System" },
  { id: "dyslexia", label: "Dyslexia friendly" },
];

export const DEFAULT_CARD_FONT: CardFont = "serif";
export const CARD_FONT_STORAGE_KEY = "deephaus.cardFont";

export const CARD_FONT_VAR = "--font-card";
export const DYSLEXIA_LINK_ID = "deephaus-dyslexia-font";
export const DYSLEXIA_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400;1,700&display=swap";

/** Serif has no entry: it is the `--font-card` default in globals.css. */
export const CARD_FONT_STACKS: Partial<Record<CardFont, string>> = {
  sans: "var(--font-sans)",
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  dyslexia: '"Atkinson Hyperlegible", var(--font-sans)',
};

export function isCardFont(value: string | null): value is CardFont {
  return CARD_FONTS.some((font) => font.id === value);
}

/** Runs before paint, like the theme script. Keep it self-contained. */
export const cardFontInitScript = `(() => {
  try {
    var stacks = ${JSON.stringify(CARD_FONT_STACKS)};
    var font = localStorage.getItem("${CARD_FONT_STORAGE_KEY}");
    if (!font || !stacks[font]) return;
    document.documentElement.style.setProperty("${CARD_FONT_VAR}", stacks[font]);
    if (font === "dyslexia") {
      var link = document.createElement("link");
      link.id = "${DYSLEXIA_LINK_ID}";
      link.rel = "stylesheet";
      link.href = "${DYSLEXIA_FONT_URL}";
      document.head.appendChild(link);
    }
  } catch (_) {}
})();`;
