import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";

/**
 * Fetching media for an export follows URLs that users typed into their own
 * cards, so a plain fetch would let a card read internal hosts (cloud metadata,
 * private services) into a downloadable .apkg. Every connection, redirects
 * included, resolves through a lookup that refuses non-public addresses.
 */

function isUnsafeIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** True for loopback, private, link-local, reserved and multicast addresses. */
export function isNonPublicAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(normalized);
  if (version === 4) return isUnsafeIpv4(normalized);
  if (version !== 6) return true;
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isUnsafeIpv4(mapped[1]!);
  return (
    normalized === "::" ||
    normalized === "::1" ||
    /^f[cd]/.test(normalized) ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith("ff") ||
    normalized.startsWith("2001:db8:")
  );
}

export class NonPublicAddressError extends Error {
  constructor() {
    super("media address is not public");
    this.name = "NonPublicAddressError";
  }
}

function allowPrivate(): boolean {
  return process.env.ANKI_EXPORT_ALLOW_PRIVATE_MEDIA === "true";
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
    if (error) {
      callback(error, "", 0);
      return;
    }
    const list = addresses as unknown as { address: string; family: number }[];
    if (!list.length || (!allowPrivate() && list.some(({ address }) => isNonPublicAddress(address)))) {
      callback(new NonPublicAddressError(), "", 0);
      return;
    }
    if (options.all) {
      (callback as unknown as (err: null, all: typeof list) => void)(null, list);
      return;
    }
    const selected = list.find((entry) => !options.family || entry.family === options.family) ?? list[0]!;
    callback(null, selected.address, selected.family);
  });
};

export type PublicFetchResponse = {
  status: number;
  contentType: string;
  contentLength: number;
  body: AsyncIterable<Uint8Array>;
  cancel(): void;
};

const MAX_REDIRECTS = 3;

/**
 * Node's http client sends no User-Agent, and some image hosts refuse such
 * requests: Wikimedia (common in medical decks) answers 403, so hotlinked
 * Wikipedia images were dropped from exports.
 */
const REQUEST_HEADERS = {
  "user-agent": "Dekki-Export/1.0 (Anki deck export; https://dekki.ai)",
  accept: "image/*,audio/*;q=0.9,*/*;q=0.5",
};

/**
 * GET a public http(s) URL. Literal IPs are checked directly; hostnames are
 * checked at connect time, so DNS cannot swap in a private address after the
 * check. Redirects are followed (up to three) under the same rules.
 */
export function fetchPublic(
  url: string,
  options: { signal?: AbortSignal } = {},
  redirects = 0,
): Promise<PublicFetchResponse> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      reject(new Error("invalid URL"));
      return;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      reject(new Error("unsupported protocol"));
      return;
    }
    const host = target.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !allowPrivate() && isNonPublicAddress(host)) {
      reject(new NonPublicAddressError());
      return;
    }
    const client = target.protocol === "https:" ? https : http;
    const request = client.get(target, { lookup: publicLookup, signal: options.signal, headers: REQUEST_HEADERS }, (response) => {
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        response.resume();
        if (redirects >= MAX_REDIRECTS) {
          reject(new Error("too many redirects"));
          return;
        }
        let next: string;
        try {
          next = new URL(location, target).toString();
        } catch {
          reject(new Error("invalid redirect"));
          return;
        }
        fetchPublic(next, options, redirects + 1).then(resolve, reject);
        return;
      }
      resolve({
        status,
        contentType: String(response.headers["content-type"] ?? ""),
        contentLength: Number(response.headers["content-length"] ?? Number.NaN),
        body: response,
        cancel: () => response.destroy(),
      });
    });
    request.on("error", reject);
  });
}
