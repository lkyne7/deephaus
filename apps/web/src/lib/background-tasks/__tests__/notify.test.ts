import { describe, expect, it } from "vitest";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import { SLOW_SOURCE_TASK_MS, taskFinishNotification } from "@/lib/background-tasks/notify";

const NOW = 1_800_000_000_000;

function task(fields: Partial<BackgroundTask> = {}): BackgroundTask {
  return {
    id: "task-1",
    kind: "generation",
    title: "Chapter 4.pdf",
    deckName: "Biochemistry",
    phase: "generating",
    status: "ready",
    progress: 100,
    projectId: "deck-1",
    cardsAdded: 42,
    createdAt: NOW - 90_000,
    ...fields,
  };
}

const away = { hidden: true, permission: "granted", now: NOW };

describe("taskFinishNotification", () => {
  it("announces a finished generation in a hidden tab", () => {
    expect(taskFinishNotification("running", task(), away)).toEqual({
      title: "Biochemistry",
      body: "42 cards ready",
      tag: "task-1",
      url: "/create?deck=deck-1",
    });
  });

  it("counts one card as one card, and none as plain cards ready", () => {
    expect(taskFinishNotification("running", task({ cardsAdded: 1 }), away)?.body).toBe("1 card ready");
    expect(taskFinishNotification("running", task({ cardsAdded: 0 }), away)?.body).toBe("Cards ready");
    expect(taskFinishNotification("running", task({ cardsAdded: undefined }), away)?.body).toBe("Cards ready");
  });

  it("falls back to the task title when the deck has no name, and has no link without a deck", () => {
    const shown = taskFinishNotification("running", task({ deckName: undefined, projectId: undefined }), away);
    expect(shown).toMatchObject({ title: "Chapter 4.pdf", url: null });
  });

  it("says why a failed run stopped, in a short line", () => {
    const failed = task({ status: "failed", error: "The model declined this material." });
    expect(taskFinishNotification("running", failed, away)?.body).toBe(
      "Couldn't finish: The model declined this material.",
    );

    const long = task({ status: "failed", error: `Extraction failed ${"on a very long page ".repeat(30)}` });
    const body = taskFinishNotification("running", long, away)!.body;
    expect(body.length).toBeLessThanOrEqual("Couldn't finish: ".length + 121);
    expect(body.endsWith("…")).toBe(true);

    expect(taskFinishNotification("running", task({ status: "failed", error: null }), away)?.body).toBe(
      "Couldn't finish: Something went wrong",
    );
  });

  it("names a reached usage limit as that", () => {
    const limited = task({ status: "failed", error: "You've reached your usage limit. It resets Jan 1." });
    expect(taskFinishNotification("running", limited, away)?.body).toBe("You've reached your usage limit.");
  });

  it("stays quiet while the tab is visible", () => {
    expect(taskFinishNotification("running", task(), { ...away, hidden: false })).toBeNull();
  });

  it("stays quiet unless notifications were allowed", () => {
    for (const permission of ["default", "denied", null]) {
      expect(taskFinishNotification("running", task(), { ...away, permission })).toBeNull();
    }
  });

  it("only speaks when a running task finishes", () => {
    expect(taskFinishNotification("running", task({ status: "running" }), away)).toBeNull();
    expect(taskFinishNotification("ready", task(), away)).toBeNull();
    expect(taskFinishNotification("failed", task({ status: "failed" }), away)).toBeNull();
    expect(taskFinishNotification("failed", task(), away)).toBeNull();
  });

  it("announces an add-source task only when it took over 20 seconds", () => {
    const source = (ms: number, fields: Partial<BackgroundTask> = {}) =>
      task({ kind: "source", cardsAdded: undefined, createdAt: NOW - ms, ...fields });

    expect(taskFinishNotification("running", source(SLOW_SOURCE_TASK_MS), away)).toBeNull();
    expect(taskFinishNotification("running", source(5_000), away)).toBeNull();
    expect(taskFinishNotification("running", source(SLOW_SOURCE_TASK_MS + 1), away)).toMatchObject({
      title: "Biochemistry",
      body: "Source added",
    });
    expect(
      taskFinishNotification("running", source(60_000, { status: "failed", error: "No speech found." }), away)?.body,
    ).toBe("Couldn't finish: No speech found.");
    expect(taskFinishNotification("running", source(5_000, { status: "failed", error: "No" }), away)).toBeNull();
  });

  it("leaves Anki imports and exports alone", () => {
    expect(taskFinishNotification("running", task({ kind: "anki-import" }), away)).toBeNull();
    expect(taskFinishNotification("running", task({ kind: "anki-export" }), away)).toBeNull();
  });
});
