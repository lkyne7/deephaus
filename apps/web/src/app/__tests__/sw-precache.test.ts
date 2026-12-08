import { PrecacheRoute, type Serwist } from "serwist";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { precacheIgnoredQueryParameters } from "../sw-precache";

const origin = "https://www.deephaus.ai";
const chunk = `${origin}/_next/static/chunks/app/~offline/page-33ed00b647b9cc7c.js`;

/** Serwist's own precache lookup, against a precache holding one chunk. */
function lookup(url: string, ignoreURLParametersMatching?: RegExp[]) {
  const serwist = {
    getUrlsToPrecacheKeys: () => new Map([[chunk, chunk]]),
    getIntegrityForPrecacheKey: () => undefined,
    precacheStrategy: { handle: () => undefined },
  } as unknown as Serwist;
  const route = new PrecacheRoute(serwist, { ignoreURLParametersMatching });
  return route.match({ url: new URL(url), request: new Request(url), event: {} as ExtendableEvent, sameOrigin: true });
}

beforeEach(() => {
  // Serwist resolves request URLs against the worker's location.
  vi.stubGlobal("location", new URL(`${origin}/sw.js`));
  // As built: a miss is then not sent to Serwist's development logger.
  vi.stubEnv("NODE_ENV", "production");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const hosted = `${chunk}?dpl=dpl_GXfsgcLq2zrXJyLn4CPWe5X8bXUP`;

it("misses a Vercel chunk request with Serwist's default ignored parameters", () => {
  expect(lookup(hosted)).toBeFalsy();
});

it("finds a Vercel chunk request in the precache despite its ?dpl= query", () => {
  expect(lookup(hosted, precacheIgnoredQueryParameters)).toMatchObject({ cacheKey: chunk });
});

it("still ignores the default tracking parameters", () => {
  expect(lookup(`${chunk}?utm_source=x&fbclid=y`, precacheIgnoredQueryParameters)).toMatchObject({ cacheKey: chunk });
});

it("does not ignore other parameters", () => {
  expect(lookup(`${chunk}?v=2`, precacheIgnoredQueryParameters)).toBeFalsy();
});
