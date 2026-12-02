/**
 * Hyperlinks in card text. Only web pages and email addresses may be linked:
 * `http:`, `https:` and `mailto:`. Anything else (`javascript:`, `data:`,
 * `file:`, `vbscript:`, app schemes, relative paths) is refused everywhere a
 * link is written, stored or opened.
 *
 * The scheme has to be spelled out literally at the start of the address. A
 * browser decodes character references and drops control characters before it
 * reads a scheme, so `&#106;avascript:` or `java\tscript:` could still run
 * script; requiring the plain prefix refuses every such spelling outright.
 */
const SAFE_LINK_PREFIX = /^(?:https?:\/\/[^\s/?#\\]+|mailto:[^\s])/i;

/** The address as it may be linked, or null when it is not a safe http(s) or mailto link. */
export function safeLinkHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const href = raw.trim();
  if (!href || !SAFE_LINK_PREFIX.test(href)) return null;
  // Whitespace or control characters inside an address only come from pasted junk
  // (or an attempt to hide a scheme); a real address percent-encodes them.
  if (/[\u0000-\u001f\u007f\s]/.test(href)) return null;
  return href;
}

export function isSafeLinkHref(raw: unknown): boolean {
  return safeLinkHref(raw) != null;
}

const EMAIL_ADDRESS = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

/**
 * Turn what someone typed into a link prompt into an address: `example.com`
 * becomes `https://example.com`, `name@example.com` becomes a mailto link, and
 * spaces are percent-encoded. Returns null for an empty or unsafe address.
 */
export function normalizeUserLinkInput(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const typed = raw.trim().replace(/\s+/g, "%20");
  if (!typed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(typed)) return safeLinkHref(typed);
  if (EMAIL_ADDRESS.test(typed)) return safeLinkHref(`mailto:${typed}`);
  // A path or anchor without a site has nowhere to go outside the app.
  if (/^[/#?\\.]/.test(typed)) return null;
  return safeLinkHref(`https://${typed.replace(/^\/\//, "")}`);
}

function percentEncode(ch: string): string {
  return `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
}

/**
 * The address written as a Markdown link destination. `(`, `)`, `<`, `>` and
 * spaces are percent-encoded so `[text](url)` always ends where it should, and
 * `$`, `{`, `}` and a doubled `:` too, so the address can never be read as a
 * formula or end (or add a hint to) a cloze deletion it sits in.
 */
export function markdownLinkDestination(href: string): string {
  return href
    .replace(/[()<>\s${}]/g, percentEncode)
    .replace(/::/g, "%3A%3A");
}

/**
 * Text a link shows, as Markdown link text: brackets and backslashes are
 * escaped so the text cannot end the link early.
 */
export function escapeMarkdownLinkText(text: string): string {
  return text.replace(/([\\[\]])/g, "\\$1");
}

/**
 * Card text with each Markdown link replaced by the words it shows, for
 * one-line previews and word counts. Images (`![…](…)`) are left alone.
 */
export function stripMarkdownLinks(text: string): string {
  return text.replace(
    /(?<!!)\[((?:\\.|[^\]\\\n])+)\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)/g,
    (_match, label: string) => label.replace(/\\([\\[\]])/g, "$1"),
  );
}
