/**
 * The marker a card writer leaves where a drawn structure belongs, and how it
 * is read. Organic chemistry is learned from skeletal drawings, which no card
 * text can show, so the writer describes the drawing and the server makes it
 * (see draw.ts) before the card is saved:
 *
 *   [[structure: CC(Br)C | 2-bromopropane]]
 *   [[structure: CC=C + "HBr" ->[room temp.] ? | propene with HBr]]
 *
 * Each term is a SMILES string (drawn as a skeletal structure), text in double
 * quotes (a reagent written as a formula) or ? (a blank box for what the card
 * asks for). An arrow takes conditions the way mhchem writes them: ->[above][below].
 * The part after the last | names the drawing for screen readers and stands
 * in for it if it can't be drawn.
 */

export type SchemeTerm =
  | { kind: "structure"; smiles: string }
  | { kind: "text"; text: string }
  | { kind: "blank" };

export type SchemeArrow = { kind: "forward" | "equilibrium"; above?: string; below?: string };

export type Scheme = {
  left: SchemeTerm[];
  arrow?: SchemeArrow;
  right: SchemeTerm[];
  /** What the drawing shows, in words. */
  name?: string;
};

/** A marker in card text. A SMILES string can end in "]", so the marker ends at the last "]]" of a run. */
export const STRUCTURE_MARKER = /\[\[\s*structure\s*:\s*([^\n]*?)\]\](?!\])/gi;

/** Terms on one side of an arrow, and characters in one term: enough for any course reaction. */
const MAX_TERMS = 5;
const MAX_SMILES = 240;
const MAX_TEXT = 40;

const ARROW = /\s*(<=>|<->|->|→|⇌)(\[[^\]\n]*\])?(\[[^\]\n]*\])?\s*/;
const QUOTED = /^["“”'‘’](.*)["“”'‘’]$/;
/** What a model writes for a reagent when it forgets the quotes: HBr, NaOH, H2SO4 (conc.), Br2. */
const PLAIN_REAGENT = /^[A-Za-z0-9()+\-–−.,°/ ]{1,24}$/;

function term(raw: string): SchemeTerm | null {
  const value = raw.trim();
  if (!value) return null;
  if (value === "?") return { kind: "blank" };
  const quoted = value.match(QUOTED);
  if (quoted) {
    const text = quoted[1]!.trim();
    return text && text.length <= MAX_TEXT ? { kind: "text", text } : null;
  }
  return value.length <= MAX_SMILES && !/\s/.test(value) ? { kind: "structure", smiles: value } : null;
}

function side(raw: string): SchemeTerm[] | null {
  if (!raw.trim()) return [];
  const terms = raw.split(/\s+\+\s+/).map(term);
  if (terms.length > MAX_TERMS || terms.some((entry) => !entry)) return null;
  return terms as SchemeTerm[];
}

const label = (bracketed: string | undefined): string | undefined => {
  const text = bracketed?.slice(1, -1).replace(/^["“”]|["“”]$/g, "").trim();
  return text ? text.slice(0, MAX_TEXT) : undefined;
};

/** The marker's contents as a scheme, or null when they don't describe one. */
export function parseScheme(body: string): Scheme | null {
  const bar = body.lastIndexOf("|");
  const name = bar >= 0 ? body.slice(bar + 1).trim().slice(0, 120) || undefined : undefined;
  const drawing = (bar >= 0 ? body.slice(0, bar) : body).trim();
  if (!drawing) return null;
  const arrow = drawing.match(ARROW);
  if (!arrow) {
    const left = side(drawing);
    return left && left.length > 0 ? { left, right: [], name } : null;
  }
  const left = side(drawing.slice(0, arrow.index));
  const right = side(drawing.slice(arrow.index! + arrow[0].length));
  if (!left || !right || left.length === 0) return null;
  return {
    left,
    right,
    arrow: {
      kind: arrow[1] === "<=>" || arrow[1] === "<->" || arrow[1] === "⇌" ? "equilibrium" : "forward",
      above: label(arrow[2]),
      below: label(arrow[3]),
    },
    name,
  };
}

/** True when an unquoted term that isn't a readable structure is plainly a reagent formula, to be written as text. */
export function readsAsReagent(value: string): boolean {
  return PLAIN_REAGENT.test(value) && /[A-Z]/.test(value);
}

/** Runs of a reagent formula as it is set in type: H2SO4 has its digits lowered, NH4+ its charge raised. */
export type LabelRun = { text: string; shift: "none" | "sub" | "super" };

export function labelRuns(text: string): LabelRun[] {
  const runs: LabelRun[] = [];
  const push = (value: string, shift: LabelRun["shift"]) => {
    const last = runs[runs.length - 1];
    if (last && last.shift === shift) last.text += value;
    else runs.push({ text: value, shift });
  };
  for (const [index, word] of text.split(/(\s+)/).entries()) {
    if (index % 2 === 1) {
      push(" ", "none");
      continue;
    }
    // A formula is capitals, optional lower-case letters, counts and brackets, with an optional charge.
    const formula = word.match(/^((?:[A-Z][a-z]?\d*|[()[\]]\d*)+)(\^?(\d*)([+\-–−]))?((?:\((?:aq|s|l|g)\))?[,.;:]?)$/);
    if (!formula || !/[A-Z]/.test(word)) {
      push(word, "none");
      continue;
    }
    for (const piece of formula[1]!.match(/[A-Za-z()[\]]+|\d+/g) ?? []) push(piece, /^\d/.test(piece) ? "sub" : "none");
    if (formula[2]) push(`${formula[2].startsWith("^") ? formula[3] : ""}${formula[4] === "+" ? "+" : "–"}`, "super");
    if (formula[5]) push(formula[5], "none");
  }
  return runs;
}
