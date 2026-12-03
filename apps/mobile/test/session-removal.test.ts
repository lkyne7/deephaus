import {
  reconcileSessionQueue,
  type LocalSessionCardState,
  type SessionCardBaseline,
} from "@deephaus/local-db";
import { describe, expect, it } from "vitest";
import {
  CARD_GONE_NOTICE,
  CHANGED_ELSEWHERE_NOTICE,
  dropCardFrom,
  removedOnPage,
  undoneKeysToSkip,
  type UndoneAnswer,
} from "@/lib/study/session-removal";

const card = (id: string, gap = 0) => ({ id, queue_key: `${id}:${gap}` });
const keys = (cards: { queue_key: string }[]) => cards.map((c) => c.queue_key);

describe("dropCardFrom", () => {
  it("takes out the card and its gaps still to come", () => {
    const queue = [card("a"), card("b", 1), card("c"), card("b", 2)];
    const result = dropCardFrom(queue, 1, "b");
    expect(keys(result.queue)).toEqual(["a:0", "c:0"]);
    expect(keys(result.removed)).toEqual(["b:1", "b:2"]);
  });

  it("leaves gaps already answered where they are, so undo's positions hold", () => {
    const queue = [card("b", 1), card("a"), card("b", 2), card("c")];
    const result = dropCardFrom(queue, 2, "b");
    expect(keys(result.queue)).toEqual(["b:1", "a:0", "c:0"]);
    expect(keys(result.removed)).toEqual(["b:2"]);
  });

  it("can empty the rest of the page", () => {
    const queue = [card("a"), card("b")];
    const result = dropCardFrom(queue, 1, "b");
    expect(keys(result.queue)).toEqual(["a:0"]);
    expect(result.queue.length).toBe(1);
  });

  it("changes nothing for a card that isn't ahead", () => {
    const queue = [card("a"), card("b")];
    const result = dropCardFrom(queue, 1, "a");
    expect(result.queue).toEqual(queue);
    expect(result.removed).toEqual([]);
  });
});

describe("undoneKeysToSkip", () => {
  const undone = (reps: number): Map<string, UndoneAnswer> =>
    new Map([["a:0", { id: "a", ord: 0, reps }]]);

  it("skips a card whose taken-back answer the replica still counts", () => {
    const answers = undone(4);
    expect([...undoneKeysToSkip(answers, () => 4)]).toEqual(["a:0"]);
    expect(answers.size).toBe(1);
  });

  it("forgets the undo once the replica has caught up with it", () => {
    const answers = undone(4);
    expect(undoneKeysToSkip(answers, () => 3).size).toBe(0);
    expect(answers.size).toBe(0);
  });

  it("doesn't skip a card answered again on another device", () => {
    const answers = undone(4);
    expect(undoneKeysToSkip(answers, () => 5).size).toBe(0);
  });

  it("reads each gap's own count", () => {
    const answers = new Map<string, UndoneAnswer>([
      ["a:1", { id: "a", ord: 1, reps: 2 }],
      ["a:2", { id: "a", ord: 2, reps: 2 }],
    ]);
    const reps: Record<number, number> = { 1: 2, 2: 1 };
    expect([...undoneKeysToSkip(answers, (answer) => reps[answer.ord])]).toEqual(["a:1"]);
    expect([...answers.keys()]).toEqual(["a:1"]);
  });
});

describe("removedOnPage", () => {
  it("counts only the positions on the page", () => {
    expect(removedOnPage([3, 50, 51], 50)).toBe(2);
    expect(removedOnPage([], 0)).toBe(0);
  });
});

describe("notices", () => {
  it("say the same thing for a card deleted here or elsewhere", () => {
    expect(CHANGED_ELSEWHERE_NOTICE.deleted).toBe(CARD_GONE_NOTICE);
  });
});

describe("the replica check after an undo made here", () => {
  // The card on screen again after its answer was taken back: the queue has
  // it at 3 reviews, and the replica still counts the answer (4) until it syncs.
  const queued = { id: "a", queue_key: "a", cloze_ord: null, reps: 3 };
  const content = {
    type: "basic",
    front: "Q",
    back: "A",
    cloze_text: null,
    extra: null,
    occlusion_data: null,
    tags: [],
  };
  const replica = (reps: number) =>
    new Map<string, LocalSessionCardState>([
      ["a", { content, suspended: false, reps: { 0: reps } }],
    ]);
  const check = (reps: number, undone: Map<string, UndoneAnswer>) => {
    const states = replica(reps);
    const skip = undoneKeysToSkip(undone, (answer) => states.get(answer.id)?.reps[answer.ord] ?? 0);
    return reconcileSessionQueue(
      [queued],
      0,
      states,
      new Map<string, SessionCardBaseline>(),
      skip,
    ).removed.map((entry) => entry.reason);
  };

  it("would take the card for one answered on another device", () => {
    expect(check(4, new Map())).toEqual(["answered"]);
  });

  it("keeps the card while the replica catches up with the undo", () => {
    const undone = new Map<string, UndoneAnswer>([["a", { id: "a", ord: 0, reps: 4 }]]);
    expect(check(4, undone)).toEqual([]);
    expect(check(3, undone)).toEqual([]);
  });

  it("still drops it when another device answered it after that", () => {
    const undone = new Map<string, UndoneAnswer>([["a", { id: "a", ord: 0, reps: 4 }]]);
    expect(check(5, undone)).toEqual(["answered"]);
  });
});
