import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { alertSlack, slackMessage } from "@/lib/feedback/slack";

const alert = {
  id: "00000000-0000-4000-8000-0000000000c1",
  kind: "bug" as const,
  message: "<!channel> see <https://evil.example|this>",
  surface: "ios" as const,
  context: { page: "/decks" },
  screenshots: 2,
  email: "maya@example.test",
};
const HOOK = "https://hooks.slack.example/secret";
const env = { FEEDBACK_SLACK_WEBHOOK_URL: HOOK } as unknown as NodeJS.ProcessEnv;

afterEach(() => vi.unstubAllGlobals());

describe("Slack alerts", () => {
  it("keeps what people wrote in plain text and links to the report", () => {
    const message = slackMessage(alert, "https://app.example");
    expect(message.text).not.toContain("channel");
    const withUserText = message.blocks.filter((block) => JSON.stringify(block).includes("<!channel>"));
    expect(withUserText).toEqual([
      { type: "section", text: { type: "plain_text", text: alert.message, emoji: false } },
    ]);
    expect(JSON.stringify(message)).toContain(`https://app.example/admin?tab=feedback&item=${alert.id}`);
    expect(JSON.stringify(message)).toContain("maya@example.test · iPhone app · /decks · 2 screenshots");
  });

  it("leaves the sender out when their account has no email", () => {
    expect(JSON.stringify(slackMessage({ ...alert, email: null }, "https://app.example"))).toContain('"text":"iPhone app');
  });

  it("does nothing without a webhook", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await alertSlack(alert, "https://app.example", {} as NodeJS.ProcessEnv);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws or logs the webhook's address", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError(`failed ${HOOK}`))));
    await alertSlack(alert, "https://app.example", env);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    log.mockRestore();
  });
});
