/**
 * The cloze deletion the cursor is in, if any, and the numbers the field uses
 * (each its own study card), lowest first, so the toolbar can offer them.
 */
export type RichFieldCloze = { id: string; hint: string | null; numbers: number[] };

/** Caret box relative to the top of the field's web view, in CSS pixels (points). */
export type RichFieldCaret = { top: number; bottom: number };

/** Formatting under the cursor, reported by the editor after every change. */
export type RichFieldState = {
  focused: boolean;
  empty: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  bulletList: boolean;
  orderedList: boolean;
  cloze: RichFieldCloze | null;
  /** The address of the link under the cursor, if any. */
  link: string | null;
  canUndo: boolean;
  canRedo: boolean;
  caret: RichFieldCaret | null;
};

export const EMPTY_RICH_FIELD_STATE: RichFieldState = {
  focused: false,
  empty: true,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  bulletList: false,
  orderedList: false,
  cloze: null,
  link: null,
  canUndo: false,
  canRedo: false,
  caret: null,
};

/** A tap on an existing LaTeX node; `pos` identifies the node for `setLatexFormula`. */
export type RichFieldLatexTap = { pos: number; formula: string; display: boolean };

/** Which part of the card a field is; each is set as study sets it. */
export type CardFieldRole = "face" | "note";

/** Type the web view sets its text in, mirroring the study card. */
export type RichFieldType = {
  family: "serif" | "sans" | "system";
  fontSize: number;
  lineHeight: number;
  color: string;
};

/** Colours and type scale the web view mirrors from the native theme. */
export type RichFieldTheme = {
  scheme: "light" | "dark";
  fontScale: number;
  text: string;
  placeholder: string;
  muted: string;
  link: string;
  border: string;
  codeBg: string;
  surface: string;
  selection: string;
  /** Cloze tint, as in study (components/cloze-text.tsx). */
  accent: string;
  accentInk: string;
  accentSoft: string;
  type: RichFieldType;
};

/**
 * Commands the native toolbar sends into the editor. Arguments must be JSON
 * values: the call is serialised into the web view. (Not declared as a
 * DOMImperativeFactory: its index signature would widen every argument.)
 */
export interface RichFieldHandle {
  focus(): void;
  blur(): void;
  toggleBold(): void;
  toggleItalic(): void;
  toggleUnderline(): void;
  toggleStrike(): void;
  toggleCode(): void;
  toggleBulletList(): void;
  toggleOrderedList(): void;
  /** Wrap the selection (or the word at the cursor) in a new cloze deletion. */
  addCloze(): void;
  setClozeId(id: string): void;
  setClozeHint(hint: string | null): void;
  removeCloze(): void;
  /**
   * Link the selection (or the word at the cursor, or the whole link the
   * cursor is in) to `href`; with nothing to link, the address is inserted as
   * linked text. The address is checked again in the editor: only http(s) and
   * mailto links are kept.
   */
  setLink(href: string): void;
  /** Remove the link the cursor is in. */
  removeLink(): void;
  insertLatex(formula: string, display: boolean): void;
  setLatexFormula(pos: number, formula: string): void;
  insertImage(src: string, alt: string): void;
  insertAudio(src: string, title: string): void;
  undo(): void;
  redo(): void;
}
