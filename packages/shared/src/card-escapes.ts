const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** `&lt;`, `&#58;`, `&#xe9;` and the like as the characters they stand for. */
export function decodeCardEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key: string) => {
    const lower = key.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower]!;
    if (!lower.startsWith("#")) return entity;
    const code = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/**
 * Characters the card editor writes with a backslash when typed text would
 * otherwise read as formatting. `\{`, `\|`, `\!` and the like belong to formulas.
 */
const ESCAPED_CHAR = /\\([*_`~#+\-.)[\]$])/g;

/**
 * Card text with its escaped characters (`2\*3`, `\$5`) set aside, so markup
 * can be stripped without touching them, and a function that puts them back.
 */
export function holdEscapedChars(text: string): { text: string; restore: (value: string) => string } {
  const held: string[] = [];
  return {
    text: text.replace(ESCAPED_CHAR, (_match, ch: string) => `\ue000${held.push(ch) - 1}\ue001`),
    restore: (value) => value.replace(/\ue000(\d+)\ue001/g, (_match, index: string) => held[Number(index)] ?? ""),
  };
}

/** Card text with the backslash dropped from each escaped character. */
export function unescapeCardText(text: string): string {
  return text.replace(ESCAPED_CHAR, "$1");
}
