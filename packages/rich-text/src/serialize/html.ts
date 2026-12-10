import { clozeHintPlaceholder } from "@deephaus/shared";
import type { JSONContent } from "@tiptap/core";
import { generateHTML, generateJSON } from "@tiptap/core";
import { getCardEditorExtensions } from "../extensions/index.js";
import { replaceClozeSpans, unwrapClozeSyntax } from "./cloze-syntax.js";
import { injectKatexIntoHtml } from "./inject-katex.js";
import { sanitizeCardHtml } from "./sanitize.js";

// Built on first use, so importing this file costs nothing until something is
// actually rendered or parsed.
let builtExtensions: ReturnType<typeof getCardEditorExtensions> | undefined;
function cardExtensions() {
  return (builtExtensions ??= getCardEditorExtensions());
}

/** `text` made safe to sit inside a formula's `\text{…}`. */
function texText(text: string): string {
  return text
    .replace(/\\/g, "\\textbackslash ")
    .replace(/[{}_%&#$]/g, (ch) => `\\${ch}`)
    .replace(/[\^~]/g, (ch) => `\\${ch}{}`);
}

/**
 * A formula with deletions written inside it (`E = {{c1::mc^2}}`) as a reader
 * should see it: the hidden ones as a blank, the rest as their answers.
 */
function formulaInClozeMode(
  formula: string,
  hidden: boolean,
  activeClozeOrd: number | undefined,
  blank: (placeholder: string) => string,
  /** One-by-one: called once per asked deletion, true when it is shown already. */
  shownStep?: () => boolean,
): string {
  if (!formula.includes("{{c")) return formula;
  if (!hidden) return unwrapClozeSyntax(formula);
  return replaceClozeSpans(formula, (span) => {
    const asked = activeClozeOrd == null || (span.number > 0 ? span.number : 1) === activeClozeOrd;
    if (!asked) return span.answer;
    if (shownStep?.()) return span.answer;
    return blank(clozeHintPlaceholder(span.hint));
  });
}

export { sanitizeCardHtml } from "./sanitize.js";

export function richTextToHtml(json: JSONContent): string {
  const raw = generateHTML(json, cardExtensions());
  const withLatex = injectKatexIntoHtml(raw);
  return sanitizeCardHtml(withLatex);
}

export function htmlToRichTextJson(html: string): JSONContent {
  return generateJSON(html, cardExtensions());
}

export function emptyRichTextDoc(): JSONContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

export function isEmptyRichTextDoc(json: JSONContent | null | undefined): boolean {
  if (!json) return true;
  return richTextToPlainTextWithClozeMode(json, "none").trim().length === 0;
}

export function richTextToPlainText(json: JSONContent): string {
  return richTextToPlainTextWithClozeMode(json, "none");
}

export function richTextToPlainTextWithClozeMode(
  json: JSONContent,
  clozeMode: "hidden" | "revealed" | "none",
  activeClozeOrd?: number,
): string {
  const hideAll = clozeMode === "hidden" && activeClozeOrd == null;
  const parts: string[] = [];
  /** Cloze id of the blank just emitted, so a styled deletion split across
   *  several text nodes (e.g. a bold cue letter) collapses into one blank. */
  let openBlank: string | null = null;

  function clozeOrdFromMark(mark: { attrs?: Record<string, unknown> }): number {
    const id = String(mark.attrs?.id ?? "c1");
    const n = Number.parseInt(id.replace(/^c/i, ""), 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function blankPlaceholder(mark: { attrs?: Record<string, unknown> }): string {
    const hint = mark.attrs?.hint;
    return clozeHintPlaceholder(hint == null ? null : String(hint));
  }

  const formulaText = (node: JSONContent) =>
    formulaInClozeMode(
      String(node.attrs?.formula ?? ""),
      clozeMode === "hidden",
      activeClozeOrd,
      (placeholder) => placeholder,
    );

  function walk(node: JSONContent) {
    // A formula can carry the mark too: `{{c1::$x^2$}}`.
    if (node.type === "text" || node.type === "latexInline") {
      const cloze = node.marks?.find((mark) => mark.type === "cloze");
      if (cloze && clozeMode === "hidden") {
        const ord = clozeOrdFromMark(cloze);
        if (hideAll || ord === activeClozeOrd) {
          const key = `${String(cloze.attrs?.id ?? "c1")}::${String(cloze.attrs?.hint ?? "")}`;
          if (openBlank !== key) parts.push(blankPlaceholder(cloze));
          openBlank = key;
          return;
        }
      }
      openBlank = null;
      parts.push(node.type === "text" ? (node.text ?? "") : `$${formulaText(node)}$`);
      return;
    }
    openBlank = null;
    if (node.type === "latexBlock") {
      parts.push(`\n$$${formulaText(node)}$$\n`);
      return;
    }
    if (node.type === "hardBreak") {
      parts.push("\n");
      return;
    }
    if (node.type === "image") {
      const alt = String(node.attrs?.alt ?? "").trim();
      if (alt) parts.push(`[${alt}]`);
      return;
    }
    if (node.type === "paragraph" || node.type === "heading") {
      node.content?.forEach(walk);
      parts.push("\n");
      return;
    }
    node.content?.forEach(walk);
  }

  json.content?.forEach(walk);
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * One-by-one reveal (AnKing's "One by one" field): the asked deletions, in
 * reading order, come back one at a time instead of all at once.
 */
export type ClozeSteps = {
  /** How many asked deletions are shown, counted from the first on the card. */
  revealed: number;
  /** Asked deletions in earlier parts of the card (text split around images). */
  offset?: number;
};

function clozeModeJson(
  json: JSONContent,
  mode: "hidden" | "revealed" | "none",
  activeClozeOrd: number | undefined,
  steps: ClozeSteps | undefined,
): { json: JSONContent; steps: number } {
  if (mode === "none") return { json, steps: 0 };
  if (mode === "revealed" && activeClozeOrd == null) return { json, steps: 0 };

  const clone = structuredClone(json);
  // Steps only apply while one deletion number is asked.
  const stepping = mode === "hidden" && activeClozeOrd != null && steps != null;
  const firstStep = steps?.offset ?? 0;
  let step = firstStep;
  /** The asked deletion just passed, so a styled deletion split over several
   *  text nodes (a bold cue letter) stays one step. */
  let lastAsked: { attrs?: Record<string, unknown> } | null = null;

  function clozeOrdFromMark(mark: { attrs?: Record<string, unknown> }): number {
    const id = String(mark.attrs?.id ?? "c1");
    const n = Number.parseInt(id.replace(/^c/i, ""), 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function blankPlaceholder(mark: { attrs?: Record<string, unknown> }): string {
    const hint = mark.attrs?.hint;
    return clozeHintPlaceholder(hint == null ? null : String(hint));
  }

  function stripClozeMark(node: JSONContent, clozeIndex: number) {
    if (!node.marks) return;
    node.marks = node.marks.filter((_, index) => index !== clozeIndex);
    if (node.marks.length === 0) delete node.marks;
  }

  function hideNode(node: JSONContent, clozeIndex: number, next = false) {
    const cloze = node.marks![clozeIndex]!;
    // A hidden formula becomes a blank like any other hidden text.
    node.type = "text";
    delete node.attrs;
    // The blank draws as a box (rich-text.css); a hint sits in it without brackets.
    const hint = cloze.attrs?.hint;
    node.text = hint ? String(hint) : blankPlaceholder(cloze);
    // A blank carries no inline styling of the hidden text (bold cue letters etc).
    node.marks = [next ? { ...cloze, attrs: { ...cloze.attrs, next: true } } : cloze];
  }

  function sameCloze(
    a: { attrs?: Record<string, unknown> } | undefined,
    b: { attrs?: Record<string, unknown> } | undefined,
  ): boolean {
    if (!a || !b) return false;
    return (
      String(a.attrs?.id ?? "c1") === String(b.attrs?.id ?? "c1") &&
      String(a.attrs?.hint ?? "") === String(b.attrs?.hint ?? "")
    );
  }

  function walk(node: JSONContent) {
    // Deletions written inside a formula: blank the hidden ones within it.
    if (mode === "hidden" && (node.type === "latexInline" || node.type === "latexBlock") && node.attrs) {
      node.attrs = {
        ...node.attrs,
        formula: formulaInClozeMode(
          String(node.attrs.formula ?? ""),
          true,
          activeClozeOrd,
          (placeholder) => `\\text{${texText(placeholder)}}`,
          // Each asked deletion in a formula is a step of its own.
          stepping ? () => step++ < steps!.revealed : undefined,
        ),
      };
    }
    const cloze =
      (node.type === "text" || node.type === "latexInline") && node.marks
        ? node.marks.find((mark) => mark.type === "cloze")
        : undefined;
    if (!cloze) {
      lastAsked = null;
    } else {
      const clozeIndex = node.marks!.indexOf(cloze);
      const ord = clozeOrdFromMark(cloze);

      if (activeClozeOrd != null) {
        if (mode === "hidden") {
          if (ord !== activeClozeOrd) {
            lastAsked = null;
            stripClozeMark(node, clozeIndex);
          } else if (stepping) {
            const index = sameCloze(lastAsked ?? undefined, cloze) ? step - 1 : step++;
            lastAsked = cloze;
            if (index < steps!.revealed) {
              // Shown already: the answer, drawn as a revealed deletion.
              node.marks![clozeIndex] = { ...cloze, attrs: { ...cloze.attrs, revealed: true } };
            } else {
              hideNode(node, clozeIndex, index === steps!.revealed);
            }
          } else {
            hideNode(node, clozeIndex);
          }
        } else if (ord !== activeClozeOrd) {
          // Answer side: non-active clozes read as normal body text.
          stripClozeMark(node, clozeIndex);
        }
      } else if (mode === "hidden") {
        hideNode(node, clozeIndex);
      }
    }
    if (!node.content) return;
    node.content.forEach(walk);
    if (mode !== "hidden") return;
    // A deletion with inline styling arrives as several text nodes sharing one
    // cloze mark; after hiding, collapse the run into a single blank.
    node.content = node.content.filter((child, index, all) => {
      if (index === 0 || child.type !== "text") return true;
      const prev = all[index - 1]!;
      const isBlank = (n: JSONContent) =>
        n.type === "text" &&
        n.marks?.length === 1 &&
        n.marks[0]!.type === "cloze" &&
        !n.marks[0]!.attrs?.revealed;
      return !(isBlank(child) && isBlank(prev) && sameCloze(child.marks?.[0], prev.marks?.[0]));
    });
  }
  walk(clone);
  return { json: clone, steps: step - firstStep };
}

export function applyClozeModeToJson(
  json: JSONContent,
  mode: "hidden" | "revealed" | "none",
  activeClozeOrd?: number,
  steps?: ClozeSteps,
): JSONContent {
  return clozeModeJson(json, mode, activeClozeOrd, steps).json;
}

/**
 * How many steps a one-by-one card takes to reveal deletion `activeClozeOrd`:
 * one per asked deletion, in reading order, counted as the renderer does.
 */
export function countClozeSteps(json: JSONContent, activeClozeOrd: number): number {
  return clozeModeJson(json, "hidden", activeClozeOrd, { revealed: 0 }).steps;
}

export function richTextToHtmlWithClozeMode(
  json: JSONContent,
  mode: "hidden" | "revealed" | "none",
  activeClozeOrd?: number,
  steps?: ClozeSteps,
): string {
  return richTextToHtml(applyClozeModeToJson(json, mode, activeClozeOrd, steps));
}
