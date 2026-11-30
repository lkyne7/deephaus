import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** What the source reader shows on a picture that looks like a labelled diagram. */
export type FigureBadge = {
  /** Label-like text regions found on the picture. */
  labels: number;
  /** A few of the label texts, for the tooltip. */
  sample?: string[];
};

/** Decoration spec key the image node view reads its badge from. */
export const FIGURE_BADGE_SPEC = "figureBadge";

type BadgeState = { badges: ReadonlyMap<string, FigureBadge>; decorations: DecorationSet };

const figureBadgesKey = new PluginKey<BadgeState>("figureBadges");

function buildDecorations(doc: ProseMirrorNode, badges: ReadonlyMap<string, FigureBadge>): DecorationSet {
  if (badges.size === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "image") {
      const badge = badges.get(String(node.attrs.src ?? ""));
      if (badge) decorations.push(Decoration.node(pos, pos + node.nodeSize, {}, { [FIGURE_BADGE_SPEC]: badge }));
      return false;
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * Marks pictures the figure finder thinks are labelled diagrams. The page sets
 * the badges (keyed by image src) with `setFigureBadges`; the image node view
 * draws them. Badges are view-only and never saved in the document.
 */
export const FigureBadges = Extension.create({
  name: "figureBadges",

  addProseMirrorPlugins() {
    return [
      new Plugin<BadgeState>({
        key: figureBadgesKey,
        state: {
          init: () => ({ badges: new Map(), decorations: DecorationSet.empty }),
          apply(tr, value, _old, newState) {
            const next = tr.getMeta(figureBadgesKey) as ReadonlyMap<string, FigureBadge> | undefined;
            if (next) return { badges: next, decorations: buildDecorations(newState.doc, next) };
            if (!tr.docChanged || value.badges.size === 0) return value;
            // Mapping keeps typing cheap on a book-length document; a picture
            // added since gets its badge at the next `setFigureBadges`.
            return { badges: value.badges, decorations: value.decorations.map(tr.mapping, tr.doc) };
          },
        },
        props: {
          decorations: (state) => figureBadgesKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});

/** Replace the editor's figure badges. Does nothing on an editor without `FigureBadges`. */
export function setFigureBadges(editor: Editor, badges: ReadonlyMap<string, FigureBadge>): void {
  if (editor.isDestroyed || !figureBadgesKey.getState(editor.state)) return;
  editor.view.dispatch(editor.state.tr.setMeta(figureBadgesKey, badges).setMeta("addToHistory", false));
}
