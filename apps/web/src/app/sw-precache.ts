/**
 * Query parameters the precache ignores when it looks a request up.
 *
 * Vercel's skew protection adds `?dpl=<deployment id>` to every `/_next/static`
 * request, but the build lists those files without it. Serwist only ignores
 * `utm_*` and `fbclid` by default, so on hosted builds no script was ever found
 * in the precache: a page never opened online (the offline fallback's own
 * chunk, above all) failed to load offline and showed "This screen could not
 * load" instead of "You're offline". The files are content-hashed, so the
 * deployment id never changes what they hold.
 */
export const precacheIgnoredQueryParameters: RegExp[] = [/^utm_/, /^fbclid$/, /^dpl$/];
