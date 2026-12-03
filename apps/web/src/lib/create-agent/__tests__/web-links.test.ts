import { describe, expect, it } from "vitest";
import { cleanVideoTitle, isKnownLink, linkHost, linkKey, linksInText } from "@/lib/create-agent/web-links";

describe("linkKey", () => {
  it("treats the same page as the same link whatever its scheme, www or closing slash", () => {
    const key = linkKey("https://www.khanacademy.org/science/krebs-cycle/");
    expect(key).toBe("khanacademy.org/science/krebs-cycle");
    expect(linkKey("http://khanacademy.org/science/krebs-cycle")).toBe(key);
    expect(linkKey("KhanAcademy.org/science/krebs-cycle")).toBe(key);
  });

  it("keeps the query, which can be the page itself", () => {
    expect(linkKey("https://www.youtube.com/watch?v=abc123")).toBe("youtube.com/watch?v=abc123");
    expect(linkKey("https://www.youtube.com/watch?v=abc123")).not.toBe(linkKey("https://www.youtube.com/watch?v=zzz999"));
  });

  it("refuses anything that isn't a web address", () => {
    expect(linkKey("file:///etc/passwd")).toBeNull();
    expect(linkKey("javascript:alert(1)")).toBeNull();
    expect(linkKey("http://localhost/admin")).toBeNull();
    expect(linkKey("not a link")).toBeNull();
  });
});

describe("linksInText", () => {
  it("finds full and www links, without the sentence's punctuation or brackets", () => {
    expect(
      linksInText("Use https://example.org/a/b. Or (see www.example.com/page), and https://en.wikipedia.org/wiki/Cell_(biology)!"),
    ).toEqual(["https://example.org/a/b", "www.example.com/page", "https://en.wikipedia.org/wiki/Cell_(biology)"]);
  });

  it("finds nothing in text without links", () => {
    expect(linksInText("Make cards on the Krebs cycle.")).toEqual([]);
  });
});

describe("isKnownLink", () => {
  const results = ["https://www.ncbi.nlm.nih.gov/books/NBK556032/"];

  it("accepts a search result and a link the person wrote", () => {
    expect(isKnownLink("https://ncbi.nlm.nih.gov/books/NBK556032", results, "")).toBe(true);
    expect(isKnownLink("https://example.org/notes", results, "add https://example.org/notes please")).toBe(true);
  });

  it("refuses a link from anywhere else, including another page on a known site", () => {
    expect(isKnownLink("https://evil.example/steal", results, "add https://example.org/notes")).toBe(false);
    expect(isKnownLink("https://www.ncbi.nlm.nih.gov/books/OTHER/", results, "")).toBe(false);
    expect(isKnownLink("file:///etc/passwd", results, "file:///etc/passwd")).toBe(false);
  });
});

describe("labels", () => {
  it("names a page's site and drops the site's name from a video title", () => {
    expect(linkHost("https://www.khanacademy.org/science")).toBe("khanacademy.org");
    expect(linkHost("nonsense")).toBe("the web");
    expect(cleanVideoTitle("Krebs cycle made simple - YouTube")).toBe("Krebs cycle made simple");
    expect(cleanVideoTitle("Krebs cycle")).toBe("Krebs cycle");
  });
});
