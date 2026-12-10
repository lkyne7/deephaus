const PROBE_ORIGIN = "https://same-origin.invalid";

/**
 * Same-origin path guard for redirects that take a path from the URL (login
 * `next`, OAuth `returnTo`). Browsers drop tabs and newlines and read `\` as
 * `/`, so `/\evil.com` and `/%09/evil.com` both become `//evil.com`; those are
 * refused along with anything that resolves to another origin.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(next)) return null;
  try {
    if (new URL(next, PROBE_ORIGIN).origin !== PROBE_ORIGIN) return null;
  } catch {
    return null;
  }
  return next;
}

/** Set by the middleware on every page request: the path and query asked for. */
export const REQUEST_PATH_HEADER = "x-dekki-request-path";

/** The sign-in page, returning to `path` afterwards. Home is where sign-in goes anyway. */
export function signInPath(path: string | null | undefined): string {
  const next = safeNextPath(path);
  return next && next !== "/dashboard" ? `/login?next=${encodeURIComponent(next)}` : "/login";
}
