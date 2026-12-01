import { Mark, markInputRule, markPasteRule, mergeAttributes } from "@tiptap/core";

const INPUT_REGEX = /(^|[^`])`([^`]+)`(?!`)/;
const PASTE_REGEX = /(^|[^`])`([^`]+)`(?!`)/g;

/**
 * Inline code for cards. The stock Tiptap mark excludes every other mark, which
 * dropped a cloze deletion written inside a code span (`git {{c1::rebase}}`);
 * this one excludes the styling marks only, so a deletion can sit in code. The
 * rest matches @tiptap/extension-code, whose command types StarterKit declares.
 */
export const CardCode = Mark.create({
  name: "code",

  addOptions() {
    return {
      HTMLAttributes: {},
    };
  },

  excludes: "bold italic strike underline superscript subscript textStyle link",

  code: true,

  exitable: true,

  parseHTML() {
    return [{ tag: "code" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["code", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setCode:
        () =>
        ({ commands }) =>
          commands.setMark(this.name),
      toggleCode:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
      unsetCode:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-e": () => this.editor.commands.toggleCode(),
    };
  },

  addInputRules() {
    return [markInputRule({ find: INPUT_REGEX, type: this.type })];
  },

  addPasteRules() {
    return [markPasteRule({ find: PASTE_REGEX, type: this.type })];
  },
});
