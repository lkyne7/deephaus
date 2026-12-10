"use dom";

import {
  applyLinkMark,
  getCardEditorExtensions,
  markdownToRichTextJson,
  richTextToMarkdown,
  safeCardLinkHref,
  usedClozeNumbers,
} from "@deephaus/rich-text";
import { Editor, getMarkRange, type Extensions } from "@tiptap/core";
import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from "expo/dom";
import { Newsreader_400Regular } from "@expo-google-fonts/newsreader/400Regular";
import { Newsreader_400Regular_Italic } from "@expo-google-fonts/newsreader/400Regular_Italic";
import { Newsreader_600SemiBold } from "@expo-google-fonts/newsreader/600SemiBold";
import { Newsreader_600SemiBold_Italic } from "@expo-google-fonts/newsreader/600SemiBold_Italic";
import { forwardRef, useEffect, useRef, type Ref } from "react";
import { addKatexFonts } from "@/components/katex-fonts";
import "katex/dist/katex.min.css";
import "./rich-field.css";
import type {
  RichFieldHandle,
  RichFieldLatexTap,
  RichFieldState,
  RichFieldTheme,
} from "./rich-field-types";

type Props = {
  label: string;
  /** Markdown. Applied on mount and whenever it is not an echo of `onChange`. */
  value: string;
  placeholder: string;
  clozeEnabled: boolean;
  disabled: boolean;
  theme: RichFieldTheme;
  onChange: (markdown: string) => void | Promise<void>;
  onState: (state: RichFieldState) => void | Promise<void>;
  onLatexTap: (detail: RichFieldLatexTap) => void | Promise<void>;
  dom?: DOMProps;
};

/** Markdown strings this editor emitted recently; the native side echoes them back as `value`. */
const ECHO_HISTORY = 50;

function snapshot(editor: Editor): RichFieldState {
  let caret: RichFieldState["caret"] = null;
  try {
    const coords = editor.view.coordsAtPos(editor.state.selection.head);
    caret = { top: coords.top + window.scrollY, bottom: coords.bottom + window.scrollY };
  } catch {
    caret = null;
  }
  const clozeAttrs = editor.isActive("cloze") ? editor.getAttributes("cloze") : null;
  const linkHref = editor.isActive("link") ? safeCardLinkHref(editor.getAttributes("link").href) : null;
  return {
    focused: editor.isFocused,
    empty: editor.isEmpty,
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    underline: editor.isActive("underline"),
    strike: editor.isActive("strike"),
    code: editor.isActive("code"),
    bulletList: editor.isActive("bulletList"),
    orderedList: editor.isActive("orderedList"),
    cloze: clozeAttrs
      ? {
          id: String(clozeAttrs.id ?? "c1"),
          hint: clozeAttrs.hint ? String(clozeAttrs.hint) : null,
          numbers: usedClozeNumbers(editor),
        }
      : null,
    link: linkHref,
    canUndo: (editor.can() as unknown as Record<string, () => boolean>).undo(),
    canRedo: (editor.can() as unknown as Record<string, () => boolean>).redo(),
    caret,
  };
}

/**
 * StarterKit's command typings are declared by packages the app doesn't import
 * directly; the chain is typed loosely for those (the custom card commands are
 * typed by @deephaus/rich-text).
 */
type LooseChain = { run(): boolean } & Record<string, (...args: unknown[]) => LooseChain>;

function chain(editor: Editor): LooseChain {
  return editor.chain().focus() as unknown as LooseChain;
}

const WORD_CHAR = /[\p{L}\p{N}_'’-]/u;

/** Select the word around a collapsed cursor so a cloze can wrap it. */
function selectWordAtCursor(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  const parent = $from.parent;
  if (!parent.isTextblock) return false;
  // Inline atoms (formulas) occupy one position but no text; stand in a placeholder of length 1.
  const text = parent.textBetween(0, parent.content.size, undefined, "\u0000");
  const offset = $from.parentOffset;
  let start = offset;
  let end = offset;
  while (start > 0 && WORD_CHAR.test(text[start - 1] ?? "")) start -= 1;
  while (end < text.length && WORD_CHAR.test(text[end] ?? "")) end += 1;
  if (start === end) return false;
  const base = $from.start();
  return editor.commands.setTextSelection({ from: base + start, to: base + end });
}

/** The whole link around a collapsed cursor, or null. */
function linkRangeAtCursor(editor: Editor): { from: number; to: number } | null {
  const linkType = editor.schema.marks.link;
  if (!linkType || !editor.isActive("link")) return null;
  return getMarkRange(editor.state.selection.$from, linkType) ?? null;
}

/** Stacks for the card font setting; mirrors lib/study/card-font.ts. */
const FONT_STACKS: Record<RichFieldTheme["type"]["family"], string> = {
  serif: '"Newsreader", ui-serif, Georgia, serif',
  sans: '"Helvetica Neue", Helvetica, sans-serif',
  system: "var(--dh-sans)",
};

/** The cuts study uses, so bold and italic aren't synthesised. */
const NEWSREADER_CUTS = [
  { asset: Newsreader_400Regular, weight: "400", style: "normal" },
  { asset: Newsreader_400Regular_Italic, weight: "400", style: "italic" },
  { asset: Newsreader_600SemiBold, weight: "600 700", style: "normal" },
  { asset: Newsreader_600SemiBold_Italic, weight: "600 700", style: "italic" },
];

let newsreaderRequested = false;

/** Loads the serif study uses; until it arrives (or if it can't) the system serif shows. */
function loadNewsreader() {
  if (newsreaderRequested) return;
  newsreaderRequested = true;
  for (const cut of NEWSREADER_CUTS) {
    const asset = cut.asset as unknown as string | { uri?: string; default?: string };
    const uri = typeof asset === "string" ? asset : (asset?.uri ?? asset?.default);
    if (!uri) continue;
    const face = new FontFace("Newsreader", `url("${uri}")`, {
      weight: cut.weight,
      style: cut.style,
    });
    face.load().then(
      (loaded) => document.fonts.add(loaded),
      (error: unknown) => console.warn("Newsreader failed to load in the card editor", error),
    );
  }
}

function applyTheme(theme: RichFieldTheme) {
  const root = document.documentElement;
  root.style.colorScheme = theme.scheme;
  root.style.setProperty("--dh-font-scale", String(theme.fontScale));
  root.style.setProperty("--dh-text", theme.text);
  root.style.setProperty("--dh-placeholder", theme.placeholder);
  root.style.setProperty("--dh-muted", theme.muted);
  root.style.setProperty("--dh-link", theme.link);
  root.style.setProperty("--dh-border", theme.border);
  root.style.setProperty("--dh-code-bg", theme.codeBg);
  root.style.setProperty("--dh-surface", theme.surface);
  root.style.setProperty("--dh-selection", theme.selection);
  root.style.setProperty("--dh-accent", theme.accent);
  root.style.setProperty("--dh-accent-ink", theme.accentInk);
  root.style.setProperty("--dh-accent-soft", theme.accentSoft);
  root.style.setProperty("--dh-type-family", FONT_STACKS[theme.type.family]);
  root.style.setProperty("--dh-type-size", `${theme.type.fontSize}px`);
  root.style.setProperty("--dh-type-line", `${theme.type.lineHeight}px`);
  root.style.setProperty("--dh-type-color", theme.type.color);
  if (theme.type.family === "serif") loadNewsreader();
  addKatexFonts();
}

function buildExtensions(placeholder: string, clozeEnabled: boolean): Extensions {
  return getCardEditorExtensions({ placeholder, clozeEnabled }).map((extension) =>
    // Crop/download buttons dispatch web-only events; the native editor has no handlers for them.
    extension.name === "image"
      ? (extension as unknown as { configure: (o: object) => typeof extension }).configure({
          imageActions: [],
        })
      : extension,
  );
}

const RichField = forwardRef<RichFieldHandle, Props>(function RichField(props, ref) {
  const { value, placeholder, clozeEnabled, disabled, theme } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const emittedRef = useRef<string[]>([]);
  const appliedRef = useRef<string | null>(null);
  // The text as the editor itself last wrote it. Tiptap also reports an update
  // when typing is switched on or off, and the editor can spell a card
  // differently from how it is stored, so comparing with the stored text would
  // save an edit nobody made.
  const writtenRef = useRef<string | null>(null);
  const frameRef = useRef<number | null>(null);

  function scheduleState() {
    if (frameRef.current != null) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const editor = editorRef.current;
      if (!editor || editor.isDestroyed) return;
      void propsRef.current.onState(snapshot(editor));
    });
  }

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const editor = new Editor({
      element: host,
      extensions: buildExtensions(placeholder, clozeEnabled),
      content: markdownToRichTextJson(propsRef.current.value),
      editable: !propsRef.current.disabled,
      editorProps: {
        attributes: {
          class: "dh-field__content",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": propsRef.current.label,
          autocapitalize: "sentences",
          autocorrect: "on",
          spellcheck: "true",
        },
      },
      onUpdate: ({ editor: current }) => {
        const markdown = richTextToMarkdown(current.getJSON());
        if (markdown !== writtenRef.current) {
          writtenRef.current = markdown;
          emittedRef.current.push(markdown);
          if (emittedRef.current.length > ECHO_HISTORY) emittedRef.current.shift();
          void propsRef.current.onChange(markdown);
        }
        scheduleState();
      },
      onSelectionUpdate: scheduleState,
      onFocus: scheduleState,
      onBlur: scheduleState,
    });
    appliedRef.current = propsRef.current.value;
    writtenRef.current = richTextToMarkdown(editor.getJSON());
    editorRef.current = editor;

    // Tapping a formula opens the native prompt; the node itself is not editable.
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      // A link in the editor is edited, never followed: following it would load
      // the page inside the editor's web view.
      if (target?.closest("a")) event.preventDefault();
      const element = target?.closest<HTMLElement>(
        '[data-type="latex-inline"], [data-type="latex-block"]',
      );
      if (!element) return;
      let found: RichFieldLatexTap | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (found) return false;
        if (node.type.name !== "latexInline" && node.type.name !== "latexBlock") return true;
        if (editor.view.nodeDOM(pos) === element) {
          found = {
            pos,
            formula: String(node.attrs.formula ?? ""),
            display: node.type.name === "latexBlock",
          };
          return false;
        }
        return true;
      });
      if (found) void propsRef.current.onLatexTap(found);
    };
    host.addEventListener("click", handleClick);
    scheduleState();

    return () => {
      host.removeEventListener("click", handleClick);
      if (frameRef.current != null) cancelAnimationFrame(frameRef.current);
      editor.destroy();
      editorRef.current = null;
    };
    // Extensions are fixed when the editor is created.
  }, [placeholder, clozeEnabled]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    if (value === appliedRef.current || emittedRef.current.includes(value)) return;
    appliedRef.current = value;
    editor.commands.setContent(markdownToRichTextJson(value), false);
    writtenRef.current = richTextToMarkdown(editor.getJSON());
    scheduleState();
  }, [value]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!disabled);
  }, [disabled]);

  useDOMImperativeHandle(
    ref as Ref<DOMImperativeFactory>,
    () => {
      const run = (fn: (editor: Editor) => unknown) => {
        const editor = editorRef.current;
        if (!editor || editor.isDestroyed) return;
        fn(editor);
      };
      return ({
        focus: () => run((e) => e.commands.focus()),
        blur: () => {
          run((e) => e.commands.blur());
          (document.activeElement as HTMLElement | null)?.blur();
        },
        toggleBold: () => run((e) => chain(e).toggleBold().run()),
        toggleItalic: () => run((e) => chain(e).toggleItalic().run()),
        toggleUnderline: () => run((e) => chain(e).toggleUnderline().run()),
        toggleStrike: () => run((e) => chain(e).toggleStrike().run()),
        toggleCode: () => run((e) => chain(e).toggleCode().run()),
        toggleBulletList: () => run((e) => chain(e).toggleBulletList().run()),
        toggleOrderedList: () => run((e) => chain(e).toggleOrderedList().run()),
        addCloze: () =>
          run((e) => {
            if (e.isActive("cloze")) return;
            if (e.state.selection.empty && !selectWordAtCursor(e)) return;
            e.chain().focus().addClozeNew().run();
          }),
        setClozeId: (id) => run((e) => e.chain().updateCloze({ id: String(id) }).run()),
        setClozeHint: (hint) =>
          run((e) => e.chain().updateCloze({ hint: hint ? String(hint) : null }).run()),
        removeCloze: () => run((e) => e.chain().removeCloze().run()),
        setLink: (href) =>
          run((e) => {
            const { from, to } = e.state.selection;
            let range: { from: number; to: number } | null = from < to ? { from, to } : linkRangeAtCursor(e);
            if (!range && selectWordAtCursor(e)) range = { from: e.state.selection.from, to: e.state.selection.to };
            applyLinkMark(e, String(href), range ?? { from, to: from });
          }),
        removeLink: () =>
          run((e) => {
            const range = e.state.selection.empty ? linkRangeAtCursor(e) : null;
            const chained = e.chain().focus();
            if (range) chained.setTextSelection(range);
            chained.unsetMark("link").run();
          }),
        insertLatex: (formula, display) =>
          run((e) =>
            display
              ? e.chain().insertLatexBlock(String(formula)).run()
              : e.chain().insertLatexInline(String(formula)).run(),
          ),
        setLatexFormula: (pos, formula) =>
          run((e) =>
            e
              .chain()
              .command(({ tr }) => {
                const node = tr.doc.nodeAt(Number(pos));
                if (!node || (node.type.name !== "latexInline" && node.type.name !== "latexBlock")) {
                  return false;
                }
                tr.setNodeMarkup(Number(pos), undefined, { ...node.attrs, formula: String(formula) });
                return true;
              })
              .run(),
          ),
        insertImage: (src, alt) =>
          run((e) => e.chain().focus().setImage({ src: String(src), alt: String(alt) }).run()),
        insertAudio: (src, title) =>
          run((e) => e.chain().focus().setAudioClip({ src: String(src), title: String(title) }).run()),
        undo: () => run((e) => chain(e).undo().run()),
        redo: () => run((e) => chain(e).redo().run()),
      } satisfies RichFieldHandle) as unknown as DOMImperativeFactory;
    },
    [],
  );

  return <div className="dh-field" ref={hostRef} />;
});

export default RichField;
