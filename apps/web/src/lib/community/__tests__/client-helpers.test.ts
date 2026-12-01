import { describe, expect, it } from "vitest";
import { withLinkKey } from "@/lib/community/shared-client";
import { currentAiCheck } from "@/lib/community/suggestions";

const deck = "30000000-0000-4000-8000-000000000011";

describe("an unlisted deck opened from its link", () => {
  const page = { pathname: `/shared/${deck}`, search: "?tab=history&key=secret%20link" };

  it("sends the link's key with every request about that deck", () => {
    expect(withLinkKey(`/api/shared/${deck}/changes`, page)).toBe(`/api/shared/${deck}/changes?key=secret%20link`);
    expect(withLinkKey(`/api/shared/${deck}/threads?status=open`, page)).toBe(
      `/api/shared/${deck}/threads?status=open&key=secret%20link`,
    );
  });

  it("leaves other requests, and pages without a key, alone", () => {
    expect(withLinkKey(`/api/shared/${deck}?key=already`, page)).toBe(`/api/shared/${deck}?key=already`);
    expect(withLinkKey("/api/notifications", page)).toBe("/api/notifications");
    expect(withLinkKey("/api/shared/40000000-0000-4000-8000-000000000011/changes", page)).toBe(
      "/api/shared/40000000-0000-4000-8000-000000000011/changes",
    );
    expect(withLinkKey(`/api/shared/${deck}/changes`, { pathname: `/shared/${deck}`, search: "" })).toBe(
      `/api/shared/${deck}/changes`,
    );
    expect(withLinkKey(`/api/shared/${deck}/changes`, { pathname: "/inbox", search: "?key=x" })).toBe(
      `/api/shared/${deck}/changes`,
    );
    expect(withLinkKey(`/api/shared/${deck}/changes`, null)).toBe(`/api/shared/${deck}/changes`);
  });
});

describe("a suggestion's AI check", () => {
  const check = { verdict: "likely_wrong", summary: "Tricuspid is wrong here", items: [] };

  it("is shown while the suggestion says what was checked", () => {
    expect(currentAiCheck(check, "2026-11-30T10:05:00Z", "2026-11-30T10:00:00Z")).toEqual({
      ai_check: check,
      ai_checked_at: "2026-11-30T10:05:00Z",
    });
  });

  it("is left out once the suggestion changed after it, so it can be asked for again", () => {
    expect(currentAiCheck(check, "2026-11-30T10:05:00Z", "2026-11-30T11:00:00Z")).toEqual({ ai_check: null, ai_checked_at: null });
    expect(currentAiCheck(null, null, "2026-11-30T11:00:00Z")).toEqual({ ai_check: null, ai_checked_at: null });
  });
});
