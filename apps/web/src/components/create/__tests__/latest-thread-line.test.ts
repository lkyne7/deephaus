import { describe, expect, it } from "vitest";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import { latestThreadLine, usageShareText, type ThreadMessage } from "@/components/create/create-thread";

const task = (patch: Partial<BackgroundTask> & { id: string }): BackgroundTask => ({
  kind: "generation",
  title: "Ch2-memory.pdf",
  phase: "generating",
  status: "ready",
  progress: 100,
  createdAt: 1,
  ...patch,
});

const tasksOf = (...list: BackgroundTask[]) => new Map(list.map((t) => [t.id, t]));
const user: ThreadMessage = { id: "u1", role: "user", text: "Make cards", sources: [] };

describe("latestThreadLine", () => {
  it("is empty before the assistant says anything", () => {
    expect(latestThreadLine([user], new Map())).toBeNull();
  });

  it("reports a running generation with its progress", () => {
    const messages: ThreadMessage[] = [user, { id: "a1", role: "assistant", kind: "tasks", taskIds: ["t1"] }];
    const line = latestThreadLine(messages, tasksOf(task({ id: "t1", status: "running", cardsAdded: 4 })));
    expect(line).toEqual({ text: "Generating cards… · 4 so far", working: true, error: false });
  });

  it("names the source a finished run added cards from, not the upload before it", () => {
    const messages: ThreadMessage[] = [
      user,
      { id: "a1", role: "assistant", kind: "tasks", taskIds: ["s1", "t1"] },
    ];
    const tasks = tasksOf(
      task({ id: "s1", kind: "source", title: "Ch2-memory.pdf" }),
      task({ id: "t1", cardsAdded: 4 }),
    );
    expect(latestThreadLine(messages, tasks)?.text).toBe("Added 4 cards from Ch2-memory.pdf");
  });

  it("uses the newest assistant message", () => {
    const messages: ThreadMessage[] = [
      { id: "a1", role: "assistant", kind: "tasks", taskIds: ["t1"] },
      user,
      { id: "a2", role: "assistant", kind: "edit", status: "done", scopeLabel: "all cards", updated: 6 },
    ];
    expect(latestThreadLine(messages, tasksOf(task({ id: "t1", cardsAdded: 4 })))?.text).toBe("Updated 6 cards");
  });

  it("flags failures", () => {
    const messages: ThreadMessage[] = [{ id: "a1", role: "assistant", kind: "tasks", taskIds: ["t1"] }];
    const line = latestThreadLine(messages, tasksOf(task({ id: "t1", status: "failed", error: "Timed out." })));
    expect(line).toEqual({ text: "Timed out.", working: false, error: true });
  });
});

describe("usageShareText", () => {
  it("says how much of the month a job takes, in words", () => {
    expect(usageShareText(0, "medium", 3000)).toBe("");
    expect(usageShareText(1, "low", 7500)).toBe("under 1% of your monthly usage");
    expect(usageShareText(100000, "high", 150)).toBe("more than your monthly usage");
    expect(usageShareText(120, "medium", 3000)).toMatch(/^about \d+% of your monthly usage$/);
  });
});
