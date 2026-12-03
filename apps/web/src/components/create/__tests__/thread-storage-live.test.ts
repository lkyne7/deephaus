import { describe, expect, it } from "vitest";
import { restoreConversation, serializeConversation } from "@/components/create/thread-storage";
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
