import { describe, expect, it } from "vitest";
import { cardEditorKey, mergeRefreshedPage, withBumpedRevisions } from "@/lib/create/card-list";

const cards = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: Array<{ id: string }>) => list.map((card) => card.id);

describe("mergeRefreshedPage", () => {
  it("puts the fresh page first and keeps the pages already loaded below it", () => {
    // Two new cards arrived; the page still reaches into what was loaded.
    const merged = mergeRefreshedPage(cards("o1", "o2", "o3", "o4"), cards("n1", "n2", "o1"));
    expect(ids(merged)).toEqual(["n1", "n2", "o1", "o2", "o3", "o4"]);
  });

  it("starts over from the fresh page when it shares nothing with the loaded cards", () => {
    // More than a page of new cards: n4 and later were never fetched, so
    // keeping o1… below the page would leave them out for good.
    const merged = mergeRefreshedPage(cards("o1", "o2", "o3"), cards("n1", "n2", "n3"));
    expect(ids(merged)).toEqual(["n1", "n2", "n3"]);
  });

  it("takes the page as it is when nothing was loaded", () => {
    expect(ids(mergeRefreshedPage([], cards("n1", "n2")))).toEqual(["n1", "n2"]);
  });

  it("leaves the list alone when the refresh brought no cards", () => {
    expect(ids(mergeRefreshedPage(cards("o1", "o2"), []))).toEqual(["o1", "o2"]);
  });

  it("keeps the fresh copy of a card that is in both", () => {
    const merged = mergeRefreshedPage([{ id: "a", front: "old" }], [{ id: "a", front: "new" }]);
    expect(merged).toEqual([{ id: "a", front: "new" }]);
  });
});

describe("open card editor key", () => {
  it("stays the same until something outside the editor rewrites the card", () => {
    const start = new Map<string, number>();
    expect(cardEditorKey("a", start)).toBe("a:0");

    const afterRewrite = withBumpedRevisions(start, ["a"]);
    expect(cardEditorKey("a", afterRewrite)).toBe("a:1");
    // Other cards' editors are left alone, and the old map is not changed.
    expect(cardEditorKey("b", afterRewrite)).toBe("b:0");
    expect(cardEditorKey("a", start)).toBe("a:0");

    expect(cardEditorKey("a", withBumpedRevisions(afterRewrite, ["a", "b"]))).toBe("a:2");
  });
});
