import { describe, expect, it } from "vitest";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import type { ThreadMessage } from "@/components/create/create-thread";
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
