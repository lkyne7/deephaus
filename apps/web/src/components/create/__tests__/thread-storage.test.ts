import { describe, expect, it } from "vitest";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import type { ThreadMessage } from "@/components/create/create-thread";
import {
  MAX_SAVED_MESSAGES,
  SAVED_MESSAGES_BUDGET,
  restoreConversation,
  serializeConversation,
} from "@/components/create/thread-storage";

const task = (id: string, status: BackgroundTask["status"]): BackgroundTask => ({
  id,
  kind: "generation",
  title: "Notes",
  phase: "generating",
  status,
  progress: 40,
  cardsAdded: 3,
  createdAt: 1,
});

describe("conversation storage", () => {
  it("round-trips finished work", () => {
    const messages: ThreadMessage[] = [
      { id: "u", role: "user", text: "Skip history", sources: [] },
      { id: "a", role: "assistant", kind: "tasks", taskIds: ["t"] },
    ];
    const saved = serializeConversation(messages, new Map([["t", task("t", "ready")]]));
    const restored = restoreConversation(JSON.parse(JSON.stringify(saved)));
    expect(restored?.messages).toEqual(messages);
    expect(restored?.tasks.get("t")).toMatchObject({ status: "ready", cardsAdded: 3 });
  });

  it("keeps what a finished run said it left out", () => {
    const note = "12 of 40 sections could not be read. Generate again to cover them.";
    const saved = serializeConversation(
      [{ id: "a", role: "assistant", kind: "tasks", taskIds: ["t"] }],
      new Map([["t", { ...task("t", "ready"), note }]]),
    );
    expect(restoreConversation(JSON.parse(JSON.stringify(saved)))?.tasks.get("t")?.note).toBe(note);
  });

  it("never restores an edit as undoable", () => {
    const saved = serializeConversation(
      [
        {
          id: "e",
          role: "assistant",
          kind: "edit",
          status: "done",
          scopeLabel: "all cards",
          canUndo: true,
        },
      ],
      new Map(),
    );
    expect(restoreConversation(saved)?.messages[0]).toMatchObject({ canUndo: false });
  });

  it("keeps following an assistant turn left minutes ago, and not one left long ago", () => {
    const reply = (startedAt: number): ThreadMessage => ({ id: `r${startedAt}`, role: "assistant", kind: "agent", status: "running", text: "", steps: [], startedAt });
    const now = 1_000_000_000;
    const recent = restoreConversation(serializeConversation([reply(now - 60_000)], new Map()), new Map(), now)!;
    expect(recent.followUntil).toBe(now - 60_000 + 300_000);
    expect(recent.messages[0]).toMatchObject({ status: "error", error: expect.stringContaining("Anything it finishes shows up in the deck") });

    const old = restoreConversation(serializeConversation([reply(now - 600_000)], new Map()), new Map(), now)!;
    expect(old.followUntil).toBeUndefined();
    expect(old.messages[0]).toMatchObject({ error: expect.stringContaining("Any changes it finished are in the deck") });
  });

  it("replaces in-flight work with a note", () => {
    const saved = serializeConversation(
      [
        { id: "a", role: "assistant", kind: "tasks", taskIds: ["t"] },
        { id: "e", role: "assistant", kind: "edit", status: "running", scopeLabel: "all cards" },
      ],
      new Map([["t", task("t", "running")]]),
    );
    const restored = restoreConversation(saved);
    expect(restored?.tasks.size).toBe(0);
    expect(restored?.messages.map((m) => (m.role === "assistant" ? m.kind : m.role))).toEqual([
      "note",
      "note",
    ]);
  });

  it("keeps the newest messages when a thread grows past the limit", () => {
    const messages = Array.from(
      { length: MAX_SAVED_MESSAGES + 5 },
      (_, i): ThreadMessage => ({ id: `m${i}`, role: "user", text: "x", sources: [] }),
    );
    const saved = serializeConversation(messages, new Map());
    expect(saved.messages).toHaveLength(MAX_SAVED_MESSAGES);
    expect(saved.messages[0]?.id).toBe("m5");
  });

  it("ignores anything it doesn't recognise", () => {
    expect(restoreConversation(null)).toBeNull();
    expect(restoreConversation({ version: 2, messages: [], tasks: [] })).toBeNull();
  });
});

describe("large conversations", () => {
  const reply = (id: string, used: boolean): ThreadMessage => ({
    id,
    role: "assistant",
    kind: "agent",
    status: "done",
    text: "Found the key terms.",
    steps: [],
    picklist: {
      kind: "glossary",
      title: "Key terms",
      sourceId: null,
      items: Array.from({ length: 80 }, (_, index) => ({ label: `Term ${index}`, detail: "x".repeat(400) })),
      action: "Make cards",
    },
    picklistUsed: used,
  });

  it("keeps every card while the conversation is small", () => {
    const saved = serializeConversation([reply("a", true), reply("b", false)], new Map());
    expect(saved.messages.every((message) => "picklist" in message && message.picklist)).toBe(true);
  });

  it("drops the oldest used tick lists first to stay under the save limit, never the newest replies'", () => {
    const messages = Array.from({ length: 20 }, (_, index) => reply(`m${index}`, index < 16));
    const saved = serializeConversation(messages, new Map());
    expect(JSON.stringify(saved.messages).length).toBeLessThanOrEqual(SAVED_MESSAGES_BUDGET);
    const kept = saved.messages.map((message) => "picklist" in message && Boolean(message.picklist));
    expect(kept[0]).toBe(false);
    expect(kept.slice(-4)).toEqual([true, true, true, true]);
    expect(saved.messages).toHaveLength(20);
  });
});
