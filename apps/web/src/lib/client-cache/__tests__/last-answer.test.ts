import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLastAnswers, readLastAnswer, saveLastAnswer } from "@/lib/client-cache/last-answer";

function fakeStorage(limitChars = Infinity) {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      let used = v.length;
      for (const [name, value] of map) if (name !== k) used += value.length;
      if (used > limitChars) throw new DOMException("full", "QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("last answers", () => {
  let store: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    store = fakeStorage();
    vi.stubGlobal("window", { localStorage: store });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("gives back what was saved, to the same account only", () => {
    saveLastAnswer("user-1", "/api/stats/dashboard", { due_now: 4 });
    expect(readLastAnswer("user-1", "/api/stats/dashboard")).toEqual({ due_now: 4 });
    expect(readLastAnswer("user-2", "/api/stats/dashboard")).toBeUndefined();
    expect(readLastAnswer("user-1", "/api/decks")).toBeUndefined();
  });

  it("drops an answer that is too old to be worth showing", () => {
    const day = 24 * 60 * 60 * 1000;
    saveLastAnswer("user-1", "/api/exams", { exams: [] }, 0);
    expect(readLastAnswer("user-1", "/api/exams", 13 * day)).toEqual({ exams: [] });
    expect(readLastAnswer("user-1", "/api/exams", 15 * day)).toBeUndefined();
    expect(store.map.size).toBe(0);
  });

  it("does not keep an answer too large for the browser's storage", () => {
    saveLastAnswer("user-1", "/api/decks", { decks: [] });
    saveLastAnswer("user-1", "/api/decks", { blob: "x".repeat(700_000) });
    expect(readLastAnswer("user-1", "/api/decks")).toBeUndefined();
  });

  it("clears every account's answers and nothing else", () => {
    store.map.set("deephaus:offline-owner", "user-1");
    saveLastAnswer("user-1", "/api/decks", { decks: [] });
    saveLastAnswer("user-2", "/api/decks", { decks: [] });
    clearLastAnswers();
    expect([...store.map.keys()]).toEqual(["deephaus:offline-owner"]);
  });

  it("makes room once when storage is full, and never throws", () => {
    store = fakeStorage(200);
    vi.stubGlobal("window", { localStorage: store });
    saveLastAnswer("user-1", "/api/a", { text: "a".repeat(120) });
    saveLastAnswer("user-1", "/api/b", { text: "b".repeat(120) });
    expect(readLastAnswer("user-1", "/api/a")).toBeUndefined();
    expect(readLastAnswer("user-1", "/api/b")).toEqual({ text: "b".repeat(120) });
    expect(() => saveLastAnswer("user-1", "/api/c", { text: "c".repeat(500) })).not.toThrow();
  });

  it("is a no-op where storage is blocked or the data cannot be written down", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => saveLastAnswer("user-1", "/api/a", circular)).not.toThrow();
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    expect(() => saveLastAnswer("user-1", "/api/a", { a: 1 })).not.toThrow();
    expect(readLastAnswer("user-1", "/api/a")).toBeUndefined();
    expect(() => clearLastAnswers()).not.toThrow();
  });
});
