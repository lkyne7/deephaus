import { describe, expect, it } from "vitest";
import { sharedWorkersBlocked } from "../worker-mode";

const CLAUDE_PANE =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/18.19841.1 Chrome/156.0.8078.100 Safari/537.36";
const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";
const DESKTOP_APP = `${CHROME} DeepHausDesktop/1.0.3`;

describe("sharedWorkersBlocked", () => {
  it("uses per-tab workers in the Claude browser pane during development", () => {
    expect(sharedWorkersBlocked(CLAUDE_PANE, "development")).toBe(true);
  });

  it("keeps the shared worker in production, even in the Claude pane", () => {
    expect(sharedWorkersBlocked(CLAUDE_PANE, "production")).toBe(false);
  });

  it("keeps the shared worker in ordinary browsers and the desktop app", () => {
    expect(sharedWorkersBlocked(CHROME, "development")).toBe(false);
    expect(sharedWorkersBlocked(DESKTOP_APP, "development")).toBe(false);
  });
});
