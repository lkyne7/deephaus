import { describe, expect, it } from "vitest";
import {
  dropCardAfter,
  dropLaterCopies,
  insertBySeq,
  keysAfter,
  withCardContent,
} from "@/lib/study/session-queue";

const entry = (id: string, ord: number | null, extra: Record<string, unknown> = {}) => ({
  id,
  queue_key: `${id}:${ord ?? 0}`,
  cloze_ord: ord,
  type: "cloze",
  cloze_text: "{{c1::a}} and {{c2::b}}",
  state: 2,
  due: "2026-12-01T00:00:00Z",
  lapses: 0,
  ...extra,
});

describe("withCardContent", () => {
  it("gives a card's other gaps the new text and nothing else", () => {
    const first = entry("x", 1, { state: 3, due: "2026-12-01T09:00:00Z", lapses: 2 });
    const second = entry("x", 2);
    // Explain's fix and the editor's rewrite hand back the whole entry they were opened on.
    const updated = { ...first, cloze_text: "{{c1::a}} and then {{c2::b}}" };

    expect(withCardContent(second, updated)).toEqual({
      ...second,
      cloze_text: "{{c1::a}} and then {{c2::b}}",
    });
  });

  it("leaves fields the edit didn't send as they were", () => {
    const card = entry("x", 1, { tags: ["kept"] });
    expect(withCardContent(card, { id: "x", cloze_text: "{{c1::new}}" })).toEqual({
      ...card,
      cloze_text: "{{c1::new}}",
    });
  });
});

describe("insertBySeq", () => {
  it("keeps the undo stack in the order answers were given", () => {
    const a = { seq: 1, card: "A" };
    const b = { seq: 2, card: "B" };
    // B's save finished first.
    const stack = insertBySeq(insertBySeq([], b), a);
    expect(stack.map((item) => item.card)).toEqual(["A", "B"]);
    expect(insertBySeq(stack, { seq: 3, card: "C" }).map((item) => item.card)).toEqual(["A", "B", "C"]);
  });
});

describe("dropLaterCopies", () => {
  it("takes back the copy that was queued again, and only that", () => {
    const queue = [entry("a", null), entry("b", null), entry("a", null, { state: 3 }), entry("c", null)];
    expect(dropLaterCopies(queue, 0, "a:0")).toEqual([queue[0], queue[1], queue[3]]);
    // A copy at or before the answer is the answer itself.
    expect(dropLaterCopies(queue, 2, "a:0")).toEqual(queue);
  });
});

describe("dropCardAfter", () => {
  it("removes every gap of a deleted card still to come, keeping what was passed", () => {
    const queue = [entry("x", 1), entry("y", null), entry("x", 2), entry("x", 3), entry("z", null)];
    expect(dropCardAfter(queue, 1, "x")).toEqual([queue[0], queue[1], queue[4]]);
  });
});

describe("keysAfter", () => {
  it("lists the cards still ahead, so a refill can leave them out", () => {
    const queue = [entry("a", null), entry("b", null), entry("c", 2)];
    expect(keysAfter(queue, 0)).toEqual(["b:0", "c:2"]);
    expect(keysAfter(queue, 2)).toEqual([]);
  });
});
