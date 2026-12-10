import { MAX_FEEDBACK_UPLOAD_BYTES, sortIdeas, withIdeaVote, type FeatureIdea } from "@deephaus/shared";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-application", () => ({ nativeApplicationVersion: "1.0.0", nativeBuildVersion: "23" }));
vi.mock("expo-device", () => ({ modelName: "iPhone 17", osName: "iOS", osVersion: "27.1" }));
vi.mock("react-native", () => ({
  Dimensions: { get: () => ({ width: 402, height: 874 }) },
  Platform: { OS: "ios" },
}));
const sendFeedback = vi.hoisted(() => vi.fn(async () => ({ id: "f" })));
vi.mock("@/lib/api", () => ({ api: { sendFeedback } }));
vi.mock("@/lib/posthog", () => ({ posthog: { capture: vi.fn() } }));

const { addShots, sendFeedback: send } = await import("../lib/feedback");

const shot = (size: number) => ({ blob: { size } });

describe("phone feedback", () => {
  it("sends the app version and device with a report", async () => {
    await send({ id: "f", kind: "bug", message: "It broke", shots: [] });
    expect(sendFeedback).toHaveBeenCalledWith({
      id: "f",
      kind: "bug",
      message: "It broke",
      surface: "ios",
      context: { version: "1.0.0 (23)", device: "iPhone 17 iOS 27.1", screen: "402×874" },
      screenshots: [],
    });
  });

  it("keeps only the pictures that fit in one request", () => {
    const half = MAX_FEEDBACK_UPLOAD_BYTES / 2;
    expect(addShots([shot(half)], [shot(half)])).toEqual({ shots: [shot(half), shot(half)], tooLarge: false });
    expect(addShots([shot(half)], [shot(half + 1), shot(10)])).toEqual({ shots: [shot(half), shot(10)], tooLarge: true });
  });

  it("orders ideas still to build by votes, then finished ones, and votes once", () => {
    const idea = (id: string, status: FeatureIdea["status"], votes: number): FeatureIdea => ({
      id, title: id, description: null, status, votes, voted: false, created_at: "2026-12-01T00:00:00Z",
    });
    const ideas = [idea("closed", "closed", 90), idea("few", "open", 1), idea("done", "done", 50), idea("many", "planned", 9)];
    expect(sortIdeas(ideas).map((row) => row.id)).toEqual(["many", "few", "done", "closed"]);
    const once = withIdeaVote(ideas, "few", true);
    expect(once[1]).toMatchObject({ votes: 2, voted: true });
    expect(withIdeaVote(once, "few", true)[1].votes).toBe(2);
  });
});
