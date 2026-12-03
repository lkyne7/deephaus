/**
 * Which links the card assistant may fetch. It only adds a source from a page
 * its own web search returned or a link the person gave, so text on a web page
 * can't talk it into fetching an address of that page's choosing.
 */

/** A link reduced to what identifies the page: host (without www), path and query. */
export function linkKey(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!host.includes(".")) return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${host}${path}${url.search}`;
}

/** Links written in a piece of text: full addresses, and bare ones starting with www. */
export function linksInText(text: string): string[] {
  const found = text.match(/(?:https?:\/\/|www\.)[^\s<>"'`]+/gi) ?? [];
  // Punctuation after a link belongs to the sentence, as does a bracket it was wrapped in.
  return found.map((link) => {
    let trimmed = link.replace(/[.,;:!?…]+$/, "");
    while (/[)\]}]$/.test(trimmed)) {
      const close = trimmed.at(-1)!;
      const open = { ")": "(", "]": "[", "}": "{" }[close]!;
      if (trimmed.split(open).length > trimmed.split(close).length - 1) break;
      trimmed = trimmed.slice(0, -1).replace(/[.,;:!?…]+$/, "");
    }
    return trimmed;
  });
}

/** Whether `url` is one of the `known` links, or is written out in `text`. */
export function isKnownLink(url: string, known: readonly string[], text: string): boolean {
  const key = linkKey(url);
  if (!key) return false;
  return [...known, ...linksInText(text)].some((link) => linkKey(link) === key);
}

/** A page's site, for labels: "en.wikipedia.org". */
export function linkHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return "the web";
  }
}

/** A video title as search results give it, without the site's name on the end. */
export function cleanVideoTitle(title: string): string {
  return title.replace(/\s*[-|–]\s*YouTube\s*$/i, "").trim();
}
