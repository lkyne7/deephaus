// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { GenerationProgress } from "@/components/create/generation-progress";
import type { BackgroundTask } from "@/lib/background-tasks/context";

const task: BackgroundTask = {
  id: "task-1",
  kind: "generation",
  title: "Ch1.pdf",
  phase: "generating",
  status: "running",
  progress: 40,
  jobId: "job-1",
  createdAt: Date.now(),
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

it("lets Stop be pressed again when the request to stop failed", async () => {
  let answer!: () => void;
  const onStop = () => new Promise<void>((resolve) => (answer = resolve));
  await act(async () => root.render(<GenerationProgress task={task} title="Ch1.pdf" onStop={onStop} />));
  const stop = () => container.querySelector<HTMLButtonElement>(".dhc-gen__stop")!;

  await act(async () => stop().click());
  expect(stop().disabled).toBe(true);
  expect(stop().textContent).toContain("Stopping");

  // Still running after the answer: the request didn't go through.
  await act(async () => answer());
  expect(stop().disabled).toBe(false);
  expect(stop().textContent).toBe("Stop");
});
