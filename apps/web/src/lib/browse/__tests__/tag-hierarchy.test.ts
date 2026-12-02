import { describe, expect, it } from "vitest";
import {
  buildTagTree,
  countCardsByTagPath,
  hasTagHierarchy,
  tagAncestorPaths,
  tagLeafName,
  tagMatchesFilter,
  tagParentPath,
  tagsMatchAnyFilter,
  tagTreeLevel,
} from "@deephaus/shared";

describe("tag paths", () => {
  it("matches a tag and its subtags, not lookalikes", () => {
    expect(tagMatchesFilter("Cardiology", "Cardiology")).toBe(true);
    expect(tagMatchesFilter("Cardiology::Arrhythmia", "Cardiology")).toBe(true);
    expect(tagMatchesFilter("Cardiology::Arrhythmia::AF", "Cardiology")).toBe(true);
    expect(tagMatchesFilter("Cardiology II", "Cardiology")).toBe(false);
    expect(tagMatchesFilter("Cardiology", "Cardiology::Arrhythmia")).toBe(false);
    expect(tagsMatchAnyFilter(["Renal", "Cardiology::AF"], ["Pulm", "Cardiology"])).toBe(true);
    expect(tagsMatchAnyFilter(["Renal"], ["Cardiology"])).toBe(false);
  });

  it("splits a path into its parts", () => {
    expect(tagLeafName("A::B::C")).toBe("C");
    expect(tagLeafName("Flat")).toBe("Flat");
    expect(tagParentPath("A::B::C")).toBe("A::B");
    expect(tagParentPath("Flat")).toBeNull();
    expect(tagAncestorPaths("A::B::C")).toEqual(["A", "A::B", "A::B::C"]);
    expect(tagAncestorPaths("A::::B::")).toEqual(["A", "A::::B"]);
    expect(hasTagHierarchy(["a", "b"])).toBe(false);
    expect(hasTagHierarchy(["a", "b::c"])).toBe(true);
  });

  it("counts each card once per path, subtags included", () => {
    const counts = countCardsByTagPath([
      { tags: ["Cardio::AF", "Cardio::Flutter"] },
      { tags: ["Cardio"] },
      { tags: ["Renal"] },
    ]);
    expect(Object.fromEntries(counts)).toEqual({
      Cardio: 2,
      "Cardio::AF": 1,
      "Cardio::Flutter": 1,
      Renal: 1,
    });
  });

  it("builds a sorted tree with nodes for paths that aren't tags", () => {
    const tree = buildTagTree(["b::y", "B::x", "a", "b::x::deep"], new Map([["b::x", 4]]));
    expect(tree.map((node) => node.path)).toEqual(["a", "B", "b"]);
    const b = tree[2]!;
    expect(b.children.map((node) => [node.path, node.count])).toEqual([
      ["b::x", 4],
      ["b::y", undefined],
    ]);
    expect(b.children[0]!.children.map((node) => node.name)).toEqual(["deep"]);
  });

  it("lists one level like browse_tag_children", () => {
    const cards = [["Cardio::AF::Rate"], ["Cardio::AF", "Cardio::Flutter"], ["Cardio"], ["Renal"]];
    expect(tagTreeLevel(cards, null)).toEqual([
      { tag: "Cardio", name: "Cardio", cards: 3, has_children: true },
      { tag: "Renal", name: "Renal", cards: 1, has_children: false },
    ]);
    expect(tagTreeLevel(cards, "Cardio")).toEqual([
      { tag: "Cardio::AF", name: "AF", cards: 2, has_children: true },
      { tag: "Cardio::Flutter", name: "Flutter", cards: 1, has_children: false },
    ]);
  });
});
