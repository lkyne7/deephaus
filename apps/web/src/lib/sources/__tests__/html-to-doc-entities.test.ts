import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decodeEntities, htmlToSourceDoc } from "@/lib/sources/html-to-doc";

describe("decodeEntities", () => {
  it("decodes numeric and named entities", () => {
    expect(decodeEntities("PMC&#160;22 · PMID&nbsp;17")).toBe("PMC 22 · PMID 17");
    expect(decodeEntities("2009&#8211;2010 &mdash; &#x3B1;-ketoglutarate")).toBe("2009–2010 — α-ketoglutarate");
  });

  it("decodes once, and leaves unknown entities alone", () => {
    expect(decodeEntities("&amp;lt;b&amp;gt;")).toBe("&lt;b&gt;");
    expect(decodeEntities("&notanentity; & a")).toBe("&notanentity; & a");
  });

  it("shows no raw entities in an imported reference list", () => {
    const doc = htmlToSourceDoc('<ol><li><a href="https://x.y">PMC</a>&#160;22 and PMID&#160;17</li></ol>');
    expect(JSON.stringify(doc)).not.toContain("&#160;");
    expect(JSON.stringify(doc)).toContain(" 22 and PMID 17");
  });
});
