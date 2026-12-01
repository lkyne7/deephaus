import { describe, expect, it } from "vitest";
import { BROWSE_PAGE_MAX, browseFirstRows } from "../lib/card-pages";

/** A list of `count` cards served the way the browse API does, recording each request. */
function list(count: number) {
  const all = Array.from({ length: count }, (_, index) => ({ id: `c${index}` }));
  const requests: Array<{ limit: number; offset: number }> = [];
  const fetchPage = async (limit: number, offset: number) => {
    requests.push({ limit, offset });
    return { cards: all.slice(offset, offset + Math.min(limit, BROWSE_PAGE_MAX)), total: count, filters: offset === 0 ? "first" : undefined };
  };
  return { requests, fetchPage };
}

describe("browseFirstRows", () => {
  it("reads one page when that covers what is listed", async () => {
    const { requests, fetchPage } = list(381);
    const result = await browseFirstRows(50, fetchPage);
    expect(result.cards).toHaveLength(50);
    expect(result.total).toBe(381);
    expect(requests).toEqual([{ limit: 50, offset: 0 }]);
  });

  it("reads past the page limit, so a long list keeps every row it had", async () => {
    const { requests, fetchPage } = list(381);
    const result = await browseFirstRows(350, fetchPage);
    expect(result.cards.map((card) => card.id)).toEqual(Array.from({ length: 350 }, (_, i) => `c${i}`));
    expect(requests).toEqual([
      { limit: 200, offset: 0 },
      { limit: 150, offset: 200 },
    ]);
    // What only the first page carries (the filter lists) is kept.
    expect(result.filters).toBe("first");
  });

  it("stops at the end of a list that got shorter", async () => {
    const { requests, fetchPage } = list(120);
    const result = await browseFirstRows(300, fetchPage);
    expect(result.cards).toHaveLength(120);
    expect(requests).toHaveLength(1);
  });

  it("drops a row repeated across pages when the list shifted between requests", async () => {
    const pages = [
      { cards: Array.from({ length: 200 }, (_, i) => ({ id: `c${i}` })), total: 260 },
      { cards: [{ id: "c199" }, { id: "c200" }, { id: "c201" }], total: 260 },
    ];
    let call = 0;
    const result = await browseFirstRows(203, async () => pages[call++]!);
    expect(result.cards).toHaveLength(202);
    expect(new Set(result.cards.map((card) => card.id)).size).toBe(202);
  });
});
