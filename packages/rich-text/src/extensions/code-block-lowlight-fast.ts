import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Code-block syntax highlighting for long documents. Tiptap's lowlight plugin
 * collects every code block in the document twice on each keystroke (before
 * and after) to decide whether to re-highlight; on a whole-textbook source
 * that was most of the time spent per key. This version decides from the
 * ranges the edit actually changed, and only re-highlights when an edit
 * touches a code block (or the cursor is in one). The highlighting itself is
 * the same as Tiptap's.
 */

type Lowlight = {
  highlight: (language: string, value: string) => unknown;
  highlightAuto: (value: string) => unknown;
  listLanguages: () => string[];
  registered?: (language: string) => boolean;
};

type HastNode = { value?: string; children?: HastNode[]; properties?: { className?: string[] } };

function parseNodes(nodes: HastNode[], className: string[] = []): Array<{ text: string; classes: string[] }> {
  return nodes.flatMap((node) => {
    const classes = [...className, ...(node.properties?.className ?? [])];
    if (node.children) return parseNodes(node.children, classes);
    return [{ text: node.value ?? "", classes }];
  });
}

function highlightNodes(result: unknown): HastNode[] {
  // `.value` for lowlight v1, `.children` for lowlight v2.
  const value = result as { value?: HastNode[]; children?: HastNode[] };
  return value.value ?? value.children ?? [];
}

export function codeBlockDecorations(
  doc: ProseMirrorNode,
  name: string,
  lowlight: Lowlight,
  defaultLanguage: string | null | undefined,
): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== name) return true;
    let from = pos + 1;
    const language = (node.attrs.language as string | null) || defaultLanguage;
    const known =
      language && (lowlight.listLanguages().includes(language) || lowlight.registered?.(language));
    const nodes = highlightNodes(
      known ? lowlight.highlight(language!, node.textContent) : lowlight.highlightAuto(node.textContent),
    );
    for (const part of parseNodes(nodes)) {
      const to = from + part.text.length;
      if (part.classes.length) decorations.push(Decoration.inline(from, to, { class: part.classes.join(" ") }));
      from = to;
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

function rangeHasNode(doc: ProseMirrorNode, from: number, to: number, name: string): boolean {
  let found = false;
  const start = Math.max(0, Math.min(from, doc.content.size));
  const end = Math.max(start, Math.min(to, doc.content.size));
  doc.nodesBetween(start, end, (node) => {
    if (found) return false;
    if (node.type.name === name) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/** Whether a transaction changed anything inside, around or as a code block. */
export function touchesCodeBlock(tr: Transaction, name: string): boolean {
  for (let index = 0; index < tr.steps.length; index += 1) {
    const before = tr.docs[index]!;
    const after = index + 1 < tr.docs.length ? tr.docs[index + 1]! : tr.doc;
    let ranges = 0;
    let hit = false;
    tr.steps[index]!.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
      ranges += 1;
      if (hit) return;
      hit = rangeHasNode(before, oldStart, oldEnd, name) || rangeHasNode(after, newStart, newEnd, name);
    });
    if (hit) return true;
    // Attribute steps (a language change) have no ranges; check their node.
    const pos = (tr.steps[index] as { pos?: unknown }).pos;
    if (ranges === 0 && typeof pos === "number" && before.nodeAt(pos)?.type.name === name) return true;
  }
  return false;
}

function fastLowlightPlugin(name: string, lowlight: Lowlight, defaultLanguage: string | null | undefined): Plugin {
  const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
    key: new PluginKey("lowlightFast"),
    state: {
      init: (_, { doc }) => codeBlockDecorations(doc, name, lowlight, defaultLanguage),
      apply: (tr, decorations, oldState, newState) => {
        if (!tr.docChanged) return decorations;
        if (
          oldState.selection.$head.parent.type.name === name ||
          newState.selection.$head.parent.type.name === name ||
          touchesCodeBlock(tr, name)
        ) {
          return codeBlockDecorations(tr.doc, name, lowlight, defaultLanguage);
        }
        return decorations.map(tr.mapping, tr.doc);
      },
    },
    props: {
      decorations: (state) => plugin.getState(state),
    },
  });
  return plugin;
}

export const FastCodeBlockLowlight = CodeBlockLowlight.extend({
  addProseMirrorPlugins() {
    // Keep the base code block's plugins, minus the stock lowlight plugin.
    const inherited = (this.parent?.() ?? []).filter(
      (plugin) => !(plugin as unknown as { key?: string }).key?.startsWith("lowlight$"),
    );
    return [
      ...inherited,
      fastLowlightPlugin(this.name, this.options.lowlight as Lowlight, this.options.defaultLanguage),
    ];
  },
});
