import { describe, expect, it } from "vitest";
import { savedBackgroundTasks, type BackgroundTask } from "@/lib/background-tasks/context";

const base: BackgroundTask = {
  id: "t1",
  kind: "generation",
  title: "Heart",
  phase: "generating",
  status: "running",
  progress: 30,
  projectId: "p1",
  jobId: "job-1",
  createdAt: Date.parse("2026-12-08T11:00:00Z"),
};

describe("savedBackgroundTasks", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");

  it("keeps a running run with its job and where the run had got to", () => {
    const [saved] = savedBackgroundTasks([{ ...base, runCardsBefore: 12, runJobsBefore: 1 }], now);
    expect(saved).toMatchObject({ id: "t1", jobId: "job-1", runCardsBefore: 12, runJobsBefore: 1 });
  });

  it("drops a running task with no job to pick back up, and other kinds of task", () => {
    expect(savedBackgroundTasks([{ ...base, jobId: undefined }], now)).toEqual([]);
    expect(savedBackgroundTasks([{ ...base, kind: "anki-import" } as BackgroundTask], now)).toEqual([]);
  });

  it("keeps the offer to continue a run that ended short", () => {
    const [saved] = savedBackgroundTasks([{ ...base, status: "ready", continueJobId: "job-1" }], now);
    expect(saved?.continueJobId).toBe("job-1");
  });

  it("forgets runs that are long over", () => {
    const old = { ...base, status: "ready" as const, createdAt: now - 7 * 60 * 60 * 1000 };
    expect(savedBackgroundTasks([old], now)).toEqual([]);
  });
});
