/** Card text as a person reads it: tags gone, entities decoded, spaces collapsed. */
export function plainText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<img[^>]*>/gi, " [image] ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6])>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export type DiffPart = { text: string; kind: "same" | "del" | "ins" };

/** Beyond this many word pairs, show the whole text as replaced. */
const MAX_CELLS = 250_000;

function merge(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  for (const part of parts) {
    const last = out[out.length - 1];
    if (last && last.kind === part.kind) last.text += part.text;
    else if (part.text) out.push({ ...part });
  }
  return out;
}

/**
 * What changed between two texts, word by word (longest common subsequence).
 * Spaces travel with the word before them, so a changed word doesn't drag the
 * spaces around it into the change.
 */
export function diffWords(before: string, after: string): DiffPart[] {
  if (before === after) return before ? [{ text: before, kind: "same" }] : [];
  const a = before.match(/\S+\s*/g) ?? [];
  const b = after.match(/\S+\s*/g) ?? [];
  if (a.length * b.length > MAX_CELLS) {
    return merge([
      { text: before, kind: "del" },
      { text: after, kind: "ins" },
    ]);
  }
  const key = (word: string) => word.trimEnd();
  // lengths[i][j]: common words between a[i..] and b[j..].
  const lengths: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = key(a[i]) === key(b[j]) ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (key(a[i]) === key(b[j])) {
      parts.push({ text: b[j], kind: "same" });
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      parts.push({ text: a[i], kind: "del" });
      i += 1;
    } else {
      parts.push({ text: b[j], kind: "ins" });
      j += 1;
    }
  }
  while (i < a.length) parts.push({ text: a[i++], kind: "del" });
  while (j < b.length) parts.push({ text: b[j++], kind: "ins" });
  return merge(parts);
}
