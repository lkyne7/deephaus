import { describe, expect, it } from "vitest";
import { feedbackMailto, isAppleRelay } from "@/lib/feedback/email";

describe("emailing the sender of a report", () => {
  it("addresses the draft to them and quotes what they wrote", () => {
    const link = feedbackMailto("a+b@example.test", { kind: "bug", message: "It broke & stopped\n?bcc=x@y.z" }, "Dec 10, 2026");
    const url = new URL(link);
    expect(decodeURIComponent(url.pathname)).toBe("a+b@example.test");
    // Nothing in the message or address can add a recipient.
    expect([...url.searchParams.keys()]).toEqual(["subject", "body"]);
    expect(url.searchParams.get("subject")).toBe("Your Dekki bug report");
    expect(url.searchParams.get("body")).toContain("On Dec 10, 2026, you wrote:\r\n> It broke & stopped\r\n> ?bcc=x@y.z");
  });

  it("shortens a long message without splitting an emoji", () => {
    const link = feedbackMailto("a@example.test", { kind: "feature", message: "🐞".repeat(4000) }, "today");
    expect(new URL(link).searchParams.get("body")).toMatch(/🐞…$/u);
    expect(link.length).toBeLessThan(8000);
  });

  it("spots addresses Apple hides", () => {
    expect(isAppleRelay("x@PrivateRelay.appleid.com")).toBe(true);
    expect(isAppleRelay("x@icloud.com")).toBe(false);
  });
});
