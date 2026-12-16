/** Canonical public origin for metadata, sitemap and robots. */
export const SITE_URL = "https://www.deephaus.ai";

/**
 * Only the real domain may be indexed. Staging, previews and local builds stay
 * out of search results. The request host decides, so a missing build variable
 * or a reused build can't hide the production site.
 */
export function hostIsIndexable(host: string | null): boolean {
  const name = host?.trim().toLowerCase().replace(/:\d+$/, "");
  return name === "www.deephaus.ai" || name === "deephaus.ai";
}

/**
 * Other public hosts that serve this same production app (the Dekki beta).
 * Sign-in and OAuth state cookies belong to one host, so an integration
 * (Notion, Google Drive) started on one of these must come back to it rather
 * than to the canonical deephaus.ai callback.
 */
const ALTERNATE_APP_HOSTS: ReadonlySet<string> = new Set(["beta.dekki.ai"]);

/** The request's own https origin when it is an alternate app host, else null. */
export function alternateAppOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.port) return null;
    return ALTERNATE_APP_HOSTS.has(url.hostname.toLowerCase()) ? url.origin : null;
  } catch {
    return null;
  }
}

/** Public marketing pages that belong in the sitemap. */
export const PUBLIC_PAGES: ReadonlyArray<{ path: string; priority: number }> = [
  { path: "/", priority: 1 },
  { path: "/pricing", priority: 0.8 },
  { path: "/download", priority: 0.8 },
  { path: "/spaced-repetition", priority: 0.8 },
  { path: "/ai-flashcard-maker", priority: 0.7 },
  { path: "/pdf-to-flashcards", priority: 0.7 },
  { path: "/anki-alternative", priority: 0.7 },
  { path: "/quizlet-alternative", priority: 0.7 },
  { path: "/integrations", priority: 0.7 },
  { path: "/support", priority: 0.4 },
  { path: "/privacy", priority: 0.2 },
  { path: "/terms", priority: 0.2 },
];
