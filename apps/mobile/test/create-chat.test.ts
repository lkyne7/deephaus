import { describe, expect, it, vi } from "vitest";

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ getAccessToken: vi.fn(async () => null) }));
vi.mock("@/lib/config", () => ({ API_BASE_URL: "http://localhost:3000" }));
vi.mock("react-native", () => ({ AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) } }));

import { utf8StreamDecoder } from "@/lib/create-agent-stream";
import {
  agentHistory,
  classifyChatInput,
  formatElapsed,
  latestAgentMessage,
  pickResumeDeck,
  restoreChat,
  serializeChat,
  taskLine,
  type ChatMessage,
  type ChatTask,
} from "@/lib/create-chat";

describe("classifyChatInput", () => {
  it("sends ordinary text to the assistant, however long, up to the instruction limit", () => {
    expect(classifyChatInput("the Krebs cycle")).toBe("message");
    expect(classifyChatInput("shorten cards 3 to 8\nand add tags")).toBe("message");
    expect(classifyChatInput("x".repeat(2000))).toBe("message");
  });

  it("treats links and very long notes as sources", () => {
    expect(classifyChatInput("https://youtu.be/abc123")).toBe("youtube");
    expect(classifyChatInput("www.example.com/article")).toBe("website");
    expect(classifyChatInput("x".repeat(2001))).toBe("notes");
  });

  it("has nothing to send for blank text", () => {
    expect(classifyChatInput("   ")).toBeNull();
  });
});

describe("formatElapsed", () => {
  it("reads like Claude's timers", () => {
    expect(formatElapsed(0)).toBe("0s");
    expect(formatElapsed(42_400)).toBe("42s");
    expect(formatElapsed(65_000)).toBe("1m 05s");
  });
});

describe("taskLine", () => {
  const base: ChatTask = { id: "t1", kind: "generation", title: "Cardiology.pdf", status: "ready", cardsAdded: 12 };

  it("says what a finished run made", () => {
    expect(taskLine(base).text).toBe("Added 12 cards from Cardiology.pdf");
    expect(taskLine({ ...base, cardsAdded: 1 }, "the Krebs cycle", true).text).toBe("Added 1 card on the Krebs cycle");
  });

  it("says a stopped run kept its cards", () => {
    expect(taskLine({ ...base, stopped: true }).text).toBe("Stopped. Kept 12 cards");
    expect(taskLine({ ...base, stopped: true, cardsAdded: 0 }).text).toBe("Stopped. No cards were added");
  });

  it("shows progress while running and the error when failed", () => {
    expect(taskLine({ ...base, status: "running", cardsAdded: 3 })).toEqual({
      text: "Writing cards · 3 so far",
      working: true,
      error: false,
    });
    expect(taskLine({ ...base, status: "failed", error: "Out of credits" }).text).toBe("Out of credits");
  });
});

const conversation: ChatMessage[] = [
  { id: "u1", role: "user", text: "Make cards on the heart", sources: [] },
  {
    id: "a1",
    role: "assistant",
    kind: "agent",
    status: "done",
    text: "Done: 5 cards.",
    steps: ["Writing 5 cards"],
    changes: { edited: 0, added: 5, deleted: 0 },
    canUndo: true,
    feedback: { id: "f1", rating: "down", reasons: ["too_easy"] },
  },
  { id: "k1", role: "assistant", kind: "tasks", taskIds: ["t1"] },
];
const tasks = new Map<string, ChatTask>([["t1", { id: "t1", kind: "generation", title: "heart.pdf", status: "ready", cardsAdded: 4 }]]);

describe("agentHistory", () => {
  it("gives the assistant the turns, what changed and the rating", () => {
    const history = agentHistory(conversation, tasks);
    expect(history[0]).toEqual({ role: "user", text: "Make cards on the heart" });
    expect(history[1]!.text).toBe("Done: 5 cards.");
    expect(history[1]!.note).toContain("Added 5 cards.");
    expect(history[1]!.note).toContain("thumbs down (Too easy or obvious)");
    expect(history[2]).toEqual({ role: "assistant", text: "Added 4 cards from heart.pdf" });
  });
});

describe("serializeChat and restoreChat", () => {
  it("round-trips the conversation in the web's shape, without Undo", () => {
    const saved = serializeChat(conversation, tasks);
    expect(saved.version).toBe(1);
    expect(saved.tasks).toEqual([{ id: "t1", kind: "generation", title: "heart.pdf", status: "ready", cardsAdded: 4 }]);
    const agent = saved.messages[1] as Extract<ChatMessage, { kind: "agent" }>;
    expect(agent.canUndo).toBe(false);
    const restored = restoreChat(JSON.parse(JSON.stringify(saved)));
    expect(restored?.messages).toHaveLength(3);
    expect(restored?.tasks.get("t1")?.cardsAdded).toBe(4);
  });

  it("turns work nobody is following any more into notes", () => {
    const saved = serializeChat(
      [
        ...conversation.slice(0, 1),
        { id: "a2", role: "assistant", kind: "agent", status: "running", text: "", steps: [] },
        { id: "k2", role: "assistant", kind: "tasks", taskIds: ["t2"] },
      ],
      new Map([["t2", { id: "t2", kind: "generation", title: "x", status: "running" } as ChatTask]]),
    );
    const restored = restoreChat(saved)!;
    const reply = restored.messages[1] as Extract<ChatMessage, { kind: "agent" }>;
    expect(reply.status).toBe("error");
    expect(reply.error).toMatch(/still running when you left/);
    expect(restored.messages[2]).toMatchObject({ kind: "note" });
  });

  it("keeps a run the app is still following live", () => {
    const saved = serializeChat(
      [{ id: "k2", role: "assistant", kind: "tasks", taskIds: ["t2"] }],
      new Map([["t2", { id: "t2", kind: "generation", title: "x", status: "running" } as ChatTask]]),
    );
    const live = new Map([["t2", { id: "t2", kind: "generation", title: "x", status: "running", progress: 40 } as ChatTask]]);
    const restored = restoreChat(saved, live)!;
    expect(restored.messages).toHaveLength(1);
    expect(restored.tasks.get("t2")?.progress).toBe(40);
  });

  it("hands back a reply and a run that kept going on the server after the app closed", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const saved = JSON.parse(
      JSON.stringify(
        serializeChat(
          [
            ...conversation.slice(0, 1),
            { id: "a2", role: "assistant", kind: "agent", status: "running", text: "Working", steps: [], startedAt: now - 60_000, turnId: "turn-1" },
            { id: "k2", role: "assistant", kind: "tasks", taskIds: ["t2"] },
          ],
          new Map([["t2", { id: "t2", kind: "generation", title: "x", status: "running", jobId: "job-2", projectId: "p1", cardsAdded: 3 } as ChatTask]]),
        ),
      ),
    );
    expect(saved.tasks[0]).toMatchObject({ jobId: "job-2", projectId: "p1" });
    const restored = restoreChat(saved, new Map(), now)!;
    expect(restored.resumeTurns).toEqual([{ messageId: "a2", turnId: "turn-1" }]);
    expect(restored.resumeJobs).toEqual([{ taskId: "t2", jobId: "job-2", title: "x", cardsAdded: 3 }]);
    expect(restored.messages[1]).toMatchObject({ status: "running" });
    expect(restored.messages).toHaveLength(3);
    expect(restored.tasks.get("t2")?.status).toBe("running");
  });

  it("lets a turn saved more than a day ago read as interrupted", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const saved = serializeChat(
      [{ id: "a2", role: "assistant", kind: "agent", status: "running", text: "", steps: [], startedAt: now - 2 * 86_400_000, turnId: "turn-1" }],
      new Map(),
    );
    const restored = restoreChat(saved, new Map(), now)!;
    expect(restored.resumeTurns).toEqual([]);
    expect(restored.messages[0]).toMatchObject({ status: "error" });
  });

  it("ignores anything that isn't a saved conversation", () => {
    expect(restoreChat(null)).toBeNull();
    expect(restoreChat({ version: 2, messages: [], tasks: [] })).toBeNull();
  });
});

describe("pickResumeDeck", () => {
  const decks = new Set(["a", "b", "c"]);
  it("reopens the last deck while it exists, else the newest chat", () => {
    expect(pickResumeDeck("b", decks, ["c"])).toBe("b");
    expect(pickResumeDeck("gone", decks, ["gone", "c", "a"])).toBe("c");
    expect(pickResumeDeck(null, decks, [])).toBeNull();
  });
});

describe("latestAgentMessage", () => {
  it("finds the newest reply", () => {
    expect(latestAgentMessage(conversation)?.id).toBe("a1");
    expect(latestAgentMessage(conversation.slice(0, 1))).toBeNull();
  });
});

describe("utf8StreamDecoder", () => {
  it("keeps a character split across chunks whole", () => {
    const bytes = new TextEncoder().encode('{"type":"text","delta":"Krebs – é ✓"}\n');
    const decode = utf8StreamDecoder();
    const cut = bytes.indexOf(0xe2) + 1; // inside the en dash
    expect(decode(bytes.slice(0, cut)) + decode(bytes.slice(cut)) + decode()).toBe(new TextDecoder().decode(bytes));
  });

  it("decodes without TextDecoder too", () => {
    const original = globalThis.TextDecoder;
    // @ts-expect-error simulate a runtime without TextDecoder
    delete globalThis.TextDecoder;
    try {
      const bytes = new TextEncoder().encode("Zellweger – Ü 😀");
      const decode = utf8StreamDecoder();
      let out = "";
      for (const byte of bytes) out += decode(new Uint8Array([byte]));
      out += decode();
      expect(out).toBe("Zellweger – Ü 😀");
    } finally {
      globalThis.TextDecoder = original;
    }
  });
});
