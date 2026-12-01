import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("undici", () => ({
  Agent: class {
    async close() {}
  },
  fetch: fetchMock,
}));

import {
  WebsiteFetchError,
  fetchAndExtractWebsite,
  isUnsafeAddress,
  normalizeWebsiteUrl,
} from "@/lib/websites/fetch-and-extract";

describe("website URL safety", () => {
  it("rejects private, loopback, link-local, and documentation addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "192.0.2.4",
      "::1",
      "fd00::1",
      "fe80::1",
      "2001:db8::1",
    ]) {
      expect(isUnsafeAddress(address), address).toBe(true);
    }
    expect(isUnsafeAddress("8.8.8.8")).toBe(false);
    expect(isUnsafeAddress("2606:4700:4700::1111")).toBe(false);
  });

  it("rejects private IPv4 addresses wrapped in IPv6, in dotted or hex form", () => {
    for (const address of [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "::ffff:c0a8:101",
      "::7f00:1",
      "64:ff9b::7f00:1",
      "64:ff9b::169.254.169.254",
      "0:0:0:0:0:0:0:1",
      "::",
    ]) {
      expect(isUnsafeAddress(address), address).toBe(true);
    }
    expect(isUnsafeAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isUnsafeAddress("::ffff:808:808")).toBe(false);
    expect(isUnsafeAddress("64:ff9b::808:808")).toBe(false);
  });

  it("normalizes fragments and rejects credentials or nonstandard ports", () => {
    expect(normalizeWebsiteUrl("https://example.com/a#section").toString()).toBe(
      "https://example.com/a",
    );
    expect(() => normalizeWebsiteUrl("https://user:pass@example.com")).toThrow(
      WebsiteFetchError,
    );
    expect(() => normalizeWebsiteUrl("https://example.com:8443")).toThrow(
      WebsiteFetchError,
    );
  });
});

describe("fetchAndExtractWebsite", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("extracts the readable article and canonical URL", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        `<!doctype html>
        <html>
          <head>
            <title>Ignored shell title</title>
            <link rel="canonical" href="/canonical-article">
          </head>
          <body>
            <nav>Navigation noise</nav>
            <article>
              <h1>Understanding spaced repetition</h1>
              <p>${"Spaced repetition improves durable memory by scheduling reviews near the point of forgetting. ".repeat(8)}</p>
              <script>window.bad = true</script>
            </article>
          </body>
        </html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      ),
    );

    const result = await fetchAndExtractWebsite("https://example.com/article");
    expect(result.title).toBe("Ignored shell title");
    expect(result.canonicalUrl).toBe("https://example.com/canonical-article");
    expect(result.rawText).toContain("durable memory");
    expect(result.rawText).not.toContain("Navigation noise");
    expect(JSON.stringify(result.doc)).not.toContain("window.bad");
  });

  it("revalidates redirect targets and blocks redirects to private hosts", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1/admin" },
      }),
    );

    await expect(fetchAndExtractWebsite("https://example.com/start")).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks IPv6 literal hosts, directly and as a redirect target", async () => {
    for (const url of [
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/latest/meta-data",
      "http://[fd00::1]/",
    ]) {
      await expect(fetchAndExtractWebsite(url), url).rejects.toMatchObject({ status: 400 });
    }
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: "http://[::ffff:7f00:1]/admin" } }),
    );
    await expect(fetchAndExtractWebsite("https://example.com/start")).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("decodes a page with the charset its header or meta tag declares", async () => {
    const sentence = "Le café de la gare était déjà fermé à l’heure où nous sommes arrivés. ";
    const page = (meta: string) =>
      `<!doctype html><html><head>${meta}<title>Café</title></head><body><article><h1>Café</h1><p>${sentence.repeat(6)}</p></article></body></html>`;
    // windows-1252 bytes: é is 0xE9, ’ is 0x92 — neither is valid UTF-8.
    const windows1252 = (html: string) =>
      Buffer.from(
        [...html].map((char) => (char === "’" ? 0x92 : char.charCodeAt(0))),
      );

    fetchMock.mockResolvedValueOnce(
      new Response(windows1252(page("")), { headers: { "Content-Type": "text/html; charset=windows-1252" } }),
    );
    const fromHeader = await fetchAndExtractWebsite("https://example.com/header");
    expect(fromHeader.rawText).toContain("café de la gare était déjà fermé à l’heure");
    expect(fromHeader.rawText).not.toContain("\uFFFD");

    fetchMock.mockResolvedValueOnce(
      new Response(windows1252(page('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">')), {
        headers: { "Content-Type": "text/html" },
      }),
    );
    const fromMeta = await fetchAndExtractWebsite("https://example.com/meta");
    expect(fromMeta.rawText).toContain("était déjà fermé");
    expect(fromMeta.title).toBe("Café");

    fetchMock.mockResolvedValueOnce(
      new Response(page('<meta charset="utf-8">'), { headers: { "Content-Type": "text/html; charset=not-a-charset" } }),
    );
    const unknownLabel = await fetchAndExtractWebsite("https://example.com/unknown");
    expect(unknownLabel.rawText).toContain("était déjà fermé");
  });

  it("rejects non-HTML responses", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("not html", { headers: { "Content-Type": "application/json" } }),
    );
    await expect(fetchAndExtractWebsite("https://example.com/data")).rejects.toThrow(
      "does not point to an HTML webpage",
    );
  });
});
