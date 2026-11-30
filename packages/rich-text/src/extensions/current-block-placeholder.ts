import { Extension, isNodeEmpty } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface CurrentBlockPlaceholderOptions {
  placeholder: string;
}

/**
 * The placeholder for long documents: the empty top-level block holding the
 * cursor gets `is-empty` (and `is-editor-empty` when it's the whole document)
 * plus `data-placeholder`, the same markup as Tiptap's Placeholder with
 * `showOnlyCurrent`. Tiptap's version walks every block on each keystroke to
 * find that one, which cost a whole-textbook source several milliseconds per
 * key; this looks only at the block under the cursor.
 */
export const CurrentBlockPlaceholder = Extension.create<CurrentBlockPlaceholderOptions>({
  name: "currentBlockPlaceholder",

  addOptions() {
    return { placeholder: "" };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const placeholder = this.options.placeholder;
    return [
      new Plugin({
        key: new PluginKey("currentBlockPlaceholder"),
        props: {
          decorations: ({ doc, selection }) => {
            if (!editor.isEditable) return null;
            const $anchor = selection.$anchor;
            if ($anchor.depth < 1) return null;
            const node = doc.child($anchor.index(0));
            if (node.isLeaf || !isNodeEmpty(node)) return null;
            const from = $anchor.before(1);
            const editorEmpty = doc.childCount === 1;
            return DecorationSet.create(doc, [
              Decoration.node(from, from + node.nodeSize, {
                class: editorEmpty ? "is-empty is-editor-empty" : "is-empty",
                "data-placeholder": placeholder,
              }),
            ]);
          },
        },
      }),
    ];
  },
});
