/**
 * A small flashcard drawn as an outline, shown with the count on the badges
 * that link a source passage to its cards. It is not a number or a bracket,
 * so it doesn't read as cloze numbering ({{c1::…}}).
 */
export const CARD_ICON_VIEWBOX = "0 0 14 11";
/** The card's edge. */
export const CARD_ICON_FRAME = { x: 1, y: 1, width: 12, height: 9, rx: 2 } as const;
/** Two lines of writing on it. */
export const CARD_ICON_LINES = ["M4 4.25h6", "M4 6.75h3.5"] as const;

/** The icon as an element, for ProseMirror widgets that are built without React. */
export function cardIconElement(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", CARD_ICON_VIEWBOX);
  svg.setAttribute("class", "dh-card-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const frame = document.createElementNS(ns, "rect");
  for (const [key, value] of Object.entries(CARD_ICON_FRAME)) frame.setAttribute(key, String(value));
  svg.append(frame);
  for (const d of CARD_ICON_LINES) {
    const line = document.createElementNS(ns, "path");
    line.setAttribute("d", d);
    svg.append(line);
  }
  return svg;
}
