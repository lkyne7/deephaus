import { describe, expect, it } from "vitest";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import { agentChangesLine, type ThreadMessage } from "@/components/create/create-thread";
import { historyMessages } from "@deephaus/llm";
import { agentHistory } from "@/lib/create-agent/client";

describe("agentHistory", () => {
  it("turns the chat into plain turns, with what each reply changed", () => {
    const tasks = new Map<string, BackgroundTask>([
      [
        "t1",
        { id: "t1", kind: "generation", title: "Ch4.pdf", phase: "generating", status: "ready", progress: 100, createdAt: 1, cardsAdded: 12 },
      ],
    ]);
    const messages: ThreadMessage[] = [
      { id: "u1", role: "user", text: "Make cards", sources: [{ icon: "", label: "Ch4.pdf" }] },
      { id: "a1", role: "assistant", kind: "tasks", taskIds: ["t1"] },
      { id: "u2", role: "user", text: "Shorten these", sources: [], scope: "3 selected cards" },
      {
        id: "a2",
        role: "assistant",
        kind: "agent",
        status: "done",
        text: "Shortened cards 2, 4 and 9.",
        steps: ["Reading 3 cards", "Editing 3 cards"],
        changes: { edited: 3, added: 0, deleted: 0 },
      },
      { id: "u3", role: "user", text: "Now tag them", sources: [] },
      {
        id: "a3",
        role: "assistant",
        kind: "agent",
        status: "done",
        text: "Tagged cards 2, 4 and 9.",
        steps: [],
        changes: { edited: 3, added: 0, deleted: 0 },
        undone: true,
      },
    ];
    expect(agentHistory(messages, tasks)).toEqual([
      { role: "user", text: "(attached Ch4.pdf) Make cards" },
      { role: "assistant", text: "Added 12 cards from Ch4.pdf" },
      { role: "user", text: "(about 3 selected cards) Shorten these" },
      { role: "assistant", text: "Shortened cards 2, 4 and 9.", note: "Edited 3 cards." },
      { role: "user", text: "Now tag them" },
      {
        role: "assistant",
        text: "Tagged cards 2, 4 and 9.",
        note: "Edited 3 cards. The person pressed Undo, so those changes were reversed.",
      },
    ]);
  });
});

describe("agentHistory with cards under a reply", () => {
  it("tells the assistant what became of its suggestions, tick list and exam", () => {
    const proposal = (id: string) => ({
      id,
      cardIds: ["c"],
      target: "Card 1",
      title: "Rewrite",
      change: { kind: "delete" as const },
    });
    const messages: ThreadMessage[] = [
      { id: "u1", role: "user", text: "Check my cards", sources: [] },
      {
        id: "a1",
        role: "assistant",
        kind: "agent",
        status: "done",
        text: "Three cards need work.",
        steps: [],
        review: { title: "Card check", proposals: [proposal("p1"), proposal("p2"), proposal("p3")] },
        reviewState: { p1: "accepted", p2: "skipped" },
        picklist: { kind: "glossary", title: "Key terms in Ch4.pdf", sourceId: "s1", items: [{ label: "ATP" }], action: "Make cards" },
        exam: { id: "e1", name: "Biochem final", examAt: "2026-12-20T09:00:00Z" },
      },
    ];
    const [, reply] = agentHistory(messages, new Map());
    expect(reply!.note).toContain("3 suggested changes: 1 accepted, 1 skipped, 1 not decided");
    expect(reply!.note).toContain("Only the person can accept them");
    expect(reply!.note).toContain("“Key terms in Ch4.pdf”, 1 items), not used yet");
    expect(reply!.note).toContain("It set up the exam “Biochem final”.");
  });
});

describe("agentHistory and sources from the web", () => {
  const reply = (patch: Partial<Extract<ThreadMessage, { kind: "agent" }>>): ThreadMessage => ({
    id: "a1",
    role: "assistant",
    kind: "agent",
    status: "done",
    text: "Done.",
    steps: [],
    changes: { edited: 0, added: 0, deleted: 0 },
    ...patch,
  });

  it("notes the sources a reply added, unless they were undone", () => {
    const added = [{ id: "s9", title: "Physiology, Krebs Cycle", type: "website" as const, url: "https://example.org/krebs" }];
    const [kept] = agentHistory([reply({ addedSources: added })], new Map());
    expect(kept!.note).toContain("It added the source “Physiology, Krebs Cycle” (s9).");
    const [undone] = agentHistory([reply({ addedSources: added, undone: true })], new Map());
    expect(undone!.note).not.toContain("It added the source");
  });

  it("counts added sources in the line under a reply, ahead of its card changes", () => {
    const one = [{ id: "s9", title: "Krebs", type: "website" as const, url: null }];
    expect(agentChangesLine({ changes: { edited: 0, added: 0, deleted: 0 }, addedSources: one })).toBe("Added 1 source");
    expect(agentChangesLine({ changes: { edited: 0, added: 12, deleted: 0 }, addedSources: [...one, ...one] })).toBe("Added 2 sources · added 12 cards");
    expect(agentChangesLine({ changes: { edited: 2, added: 0, deleted: 0 } })).toBe("Edited 2 cards");
  });

  it("lists the pages a reply cited with their addresses, within the note's limit", () => {
    const sources = Array.from({ length: 40 }, (_, i) => ({ url: `https://example.org/a-long-enough-path/page-${i}`, title: `Page ${i}` }));
    const [turn] = agentHistory([reply({ sources })], new Map());
    expect(turn!.note).toContain("Pages it cited: “Page 0” https://example.org/a-long-enough-path/page-0;");
    expect(turn!.note!.length).toBeLessThanOrEqual(1000);
    expect(turn!.note!.endsWith(".")).toBe(true);
    // Only whole entries: the last one listed is a complete address.
    expect(turn!.note).toMatch(/page-\d+\.$/);
  });
});

describe("historyMessages", () => {
  it("passes each reply's app note with the next message, not inside the reply", () => {
    const { messages, pendingNote } = historyMessages([
      { role: "user", text: "Shorten card 2" },
      { role: "assistant", text: "Shortened card 2.", note: "Edited 1 card." },
      { role: "user", text: "Tag it" },
      { role: "assistant", text: "Tagged card 2.", note: "Edited 1 card. The person pressed Undo." },
    ]);
    expect(messages).toEqual([
      { role: "user", content: "Shorten card 2" },
      { role: "assistant", content: "Shortened card 2." },
      { role: "user", content: "(App note on your earlier reply: Edited 1 card.)\n\nTag it" },
      { role: "assistant", content: "Tagged card 2." },
    ]);
    expect(pendingNote).toBe("Edited 1 card. The person pressed Undo.");
  });
});
