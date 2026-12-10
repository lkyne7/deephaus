import { describe, expect, it } from "vitest";
import { blankReply, restoreConversation, serializeConversation, unshownTurns } from "@/components/create/thread-storage";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import type { ThreadMessage } from "@/components/create/create-thread";
import { formatElapsed, generationPhaseText } from "@/components/create/generation-progress";

const running: BackgroundTask = {
  id: "t1",
  kind: "generation",
  title: "Citric acid cycle",
  phase: "generating",
  status: "running",
  progress: 40,
  projectId: "p1",
  createdAt: 1,
};

const messages: ThreadMessage[] = [
  { id: "m1", role: "assistant", kind: "tasks", taskIds: ["t1"] } as unknown as ThreadMessage,
];

describe("restoreConversation with live tasks", () => {
  const saved = JSON.parse(JSON.stringify(serializeConversation(messages, new Map([["t1", running]]))));

  it("notes a run the app no longer follows", () => {
    const restored = restoreConversation(saved)!;
    expect(restored.messages.some((m) => m.role === "assistant" && m.kind === "note")).toBe(true);
  });

  it("shows a run that finished while the page was closed", () => {
    const done = { ...running, status: "ready" as const, progress: 100, cardsAdded: 10 };
    const restored = restoreConversation(saved, new Map([["t1", done]]))!;
    expect(restored.messages).toHaveLength(1);
    expect(restored.tasks.get("t1")?.cardsAdded).toBe(10);
  });

  it("keeps following a run that is still going", () => {
    const restored = restoreConversation(saved, new Map([["t1", running]]))!;
    expect(restored.tasks.get("t1")?.status).toBe("running");
  });
});

describe("generation progress copy", () => {
  it("formats the timer and the phase", () => {
    expect(formatElapsed(42_000)).toBe("42s");
    expect(formatElapsed(65_000)).toBe("1m 05s");
    expect(generationPhaseText(running)).toBe("Planning cards");
    expect(generationPhaseText({ ...running, cardsAdded: 3 })).toBe("Writing cards");
  });
});

describe("restoreConversation picks up work that kept going on the server", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");

  it("hands back a card run by its job", () => {
    const withJob = { ...running, jobId: "job-1", cardsAdded: 2 };
    const saved = JSON.parse(JSON.stringify(serializeConversation(messages, new Map([["t1", withJob]]))));
    expect(saved.tasks[0]).toMatchObject({ jobId: "job-1", projectId: "p1" });
    const restored = restoreConversation(saved, new Map(), now)!;
    expect(restored.resumeJobs).toEqual([{ taskId: "t1", jobId: "job-1", title: "Citric acid cycle", cardsAdded: 2 }]);
    expect(restored.messages).toHaveLength(1);
    expect(restored.tasks.get("t1")?.status).toBe("running");
  });

  it("follows a reply with a saved turn again, for a day", () => {
    const reply = (startedAt: number) =>
      [
        { id: "a1", role: "assistant", kind: "agent", status: "running", text: "", steps: [], startedAt, turnId: "turn-1" },
      ] as unknown as ThreadMessage[];
    const fresh = restoreConversation(JSON.parse(JSON.stringify(serializeConversation(reply(now - 60_000), new Map()))), new Map(), now)!;
    expect(fresh.resumeTurns).toEqual([{ messageId: "a1", turnId: "turn-1" }]);
    expect(fresh.messages[0]).toMatchObject({ status: "running" });
    const old = restoreConversation(JSON.parse(JSON.stringify(serializeConversation(reply(now - 2 * 86_400_000), new Map()))), new Map(), now)!;
    expect(old.resumeTurns).toEqual([]);
    expect(old.messages[0]).toMatchObject({ status: "error" });
  });
});

describe("picking replies back up", () => {
  const reply = (turnId: string) =>
    ({ id: "a1", role: "assistant", kind: "agent", status: "running", text: "Half a rep", steps: ["Reading"], startedAt: 5, turnId }) as Extract<
      ThreadMessage,
      { kind: "agent" }
    >;

  it("clears what was saved of a reply before it is replayed, keeping which turn it is", () => {
    expect(blankReply({ ...reply("turn-1"), review: { title: "Check", proposals: [] } })).toEqual({
      id: "a1",
      role: "assistant",
      kind: "agent",
      status: "running",
      text: "",
      steps: [],
      startedAt: 5,
      turnId: "turn-1",
    });
  });

  it("adds only running turns the conversation doesn't show, oldest first", () => {
    const recent = [
      { id: "turn-4", status: "running" },
      { id: "turn-3", status: "done" },
      { id: "turn-2", status: "running" },
      { id: "turn-1", status: "running" },
    ];
    expect(unshownTurns(recent, [reply("turn-1")]).map((turn) => turn.id)).toEqual(["turn-2", "turn-4"]);
  });
});
