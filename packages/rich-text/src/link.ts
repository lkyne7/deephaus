import type { Editor } from "@tiptap/core";
import { normalizeUserLinkInput, safeLinkHref } from "@deephaus/shared";

/** Dispatched on the editor DOM when Mod+K requests a new hyperlink. */
export const RICH_TEXT_REQUEST_LINK_EVENT = "dh-rich-text-request-link";

/**
 * Normalize a user-entered URL: a bare domain gets `https://`, an email
 * address becomes `mailto:`. Returns null when empty or when the address is
 * not an http(s) or mailto link (`javascript:`, `data:`, relative paths, …).
 */
export function normalizeLinkHref(raw: string): string | null {
  return normalizeUserLinkInput(raw);
}

/** The href a stored link may keep, or null when it is not http(s) or mailto. */
export function safeCardLinkHref(raw: unknown): string | null {
  return safeLinkHref(raw);
}

/**
 * Apply a link mark to a range. Uses chainable `setMark` instead of TipTap's
 * `setLink`, which calls `chain().run()` internally and can drop a pending
 * `setTextSelection` after the editor blurs (e.g. for a URL prompt).
 */
export function applyLinkMark(
  editor: Editor,
  href: string,
  range?: { from: number; to: number },
): boolean {
  const normalized = normalizeLinkHref(href);
  if (!normalized || editor.isDestroyed) return false;

  const from = range?.from ?? editor.state.selection.from;
  const to = range?.to ?? editor.state.selection.to;
  if (from >= to) {
    // Nothing selected: put the address itself in as linked text.
    return editor
      .chain()
      .focus()
      .setTextSelection(from)
      .insertContent({ type: "text", text: normalized.replace(/^mailto:/i, ""), marks: [{ type: "link", attrs: { href: normalized } }] })
      .unsetMark("link")
      .run();
  }

  return editor
    .chain()
    .focus()
    .setTextSelection({ from, to })
    .setMark("link", { href: normalized })
    .run();
}

export function unsetLinkMark(editor: Editor): boolean {
  if (editor.isDestroyed) return false;
  return editor.chain().focus().extendMarkRange("link").unsetMark("link").run();
}
