/**
 * An unsaved card edit kept on the device, so closing the app mid-edit loses
 * nothing. It is stored with what the card held when the edit was made (its
 * base), so it is only ever put back over the card it was written against,
 * never over newer text from another device or a later save.
 */
export type StoredDraft = {
  /** The edit, as the editor's save snapshot. */
  snapshot: string;
  /** The card's snapshot the edit was made from; null for a draft stored before this was kept. */
  base: string | null;
};

export function encodeDraft(snapshot: string, base: string): string {
  return JSON.stringify({ draft: 1, snapshot, base });
}

export function decodeDraft(stored: string | null | undefined): StoredDraft | null {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as { draft?: unknown; snapshot?: unknown; base?: unknown };
    if (parsed && parsed.draft === 1 && typeof parsed.snapshot === "string") {
      return {
        snapshot: parsed.snapshot,
        base: typeof parsed.base === "string" ? parsed.base : null,
      };
    }
  } catch {
    // Not an envelope: fall through.
  }
  // Stored before drafts kept their base: the snapshot on its own.
  return { snapshot: stored, base: null };
}

function fields(snapshot: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(snapshot) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether two snapshots hold the same card content. The study panel's snapshot
 * has no tags and the full editor's does, so only the fields both have count.
 */
export function sameCardContent(a: string, b: string): boolean {
  if (a === b) return true;
  const left = fields(a);
  const right = fields(b);
  if (!left || !right) return false;
  const shared = Object.keys(left).filter((key) => key in right);
  return (
    shared.length > 0 &&
    shared.every((key) => JSON.stringify(left[key]) === JSON.stringify(right[key]))
  );
}

export type DraftDecision =
  | { action: "none" }
  /** Put the edit back in the editor; it saves like any other edit. */
  | { action: "restore"; snapshot: string }
  /** Left over and no longer wanted: remove it. */
  | { action: "discard" };

/**
 * What to do with a stored draft when an editor opens the card, whose content
 * right now is `current`.
 */
export function draftDecision(stored: string | null | undefined, current: string): DraftDecision {
  const draft = decodeDraft(stored);
  if (!draft || draft.snapshot === current) return { action: "none" };
  // Nothing in it the card doesn't already have.
  if (sameCardContent(draft.snapshot, current)) return { action: "discard" };
  // The card has changed since the edit was made (on another device, or by a
  // save that finished after it): the draft is the older text now.
  if (draft.base != null && !sameCardContent(draft.base, current)) return { action: "discard" };
  return { action: "restore", snapshot: draft.snapshot };
}

/**
 * The tags field after a draft is restored. A draft from the study panel
 * carries no tags of its own, which must not read as "remove every tag".
 */
export function restoredTagsInput(tags: unknown, current: string): string {
  return Array.isArray(tags) ? tags.join(", ") : current;
}
