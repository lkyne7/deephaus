import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { detectOcclusionRegions, detectOcclusionRectsByOcr, reserveAiCredits, settleAiCredits, releaseAiCredits } = vi.hoisted(() => ({
  detectOcclusionRegions: vi.fn(),
  detectOcclusionRectsByOcr: vi.fn(),
  reserveAiCredits: vi.fn(),
  settleAiCredits: vi.fn(),
  releaseAiCredits: vi.fn(),
}));
vi.mock("@/lib/occlusion/detect", () => ({ detectOcclusionRegions }));
vi.mock("@/lib/occlusion/ocr", () => ({ detectOcclusionRectsByOcr }));
vi.mock("@/lib/credits/service", () => ({
  creditIdempotencyKey: (user: string, action: string, header: string | null) => `${user}:${action}:${header ?? "x"}`,
  reserveAiCredits,
  settleAiCredits,
  releaseAiCredits,
}));

import { detectOcclusionForUser } from "../detect-for-user";

const rect = { id: "r", x: 0.1, y: 0.1, width: 0.2, height: 0.05, enabled: true };
const options = { userId: "user-1", idempotencyHeader: "req-1" };

describe("detectOcclusionForUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("DEEPHAUS_USE_MOCK_LLM", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    releaseAiCredits.mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("charges four credits when the model picked the labels", async () => {
    detectOcclusionRegions.mockResolvedValue({ rects: [rect], engine: "model", tokenUsage: 900 });
    const result = await detectOcclusionForUser(Buffer.from("img"), options);
    expect(result.engine).toBe("model");
    expect(reserveAiCredits).toHaveBeenCalledWith(expect.objectContaining({ action: "cards:auto-occlusion", reservedCredits: 4 }));
    expect(settleAiCredits).toHaveBeenCalledWith(expect.objectContaining({ chargedCredits: 4 }));
    expect(releaseAiCredits).not.toHaveBeenCalled();
  });

  it("releases the credit when detection fell back to OCR heuristics", async () => {
    detectOcclusionRegions.mockResolvedValue({ rects: [rect], engine: "ocr", tokenUsage: 0 });
    await detectOcclusionForUser(Buffer.from("img"), options);
    expect(settleAiCredits).not.toHaveBeenCalled();
    expect(releaseAiCredits).toHaveBeenCalledOnce();
  });

  it("releases the credit and rethrows when detection throws", async () => {
    detectOcclusionRegions.mockRejectedValue(new Error("boom"));
    await expect(detectOcclusionForUser(Buffer.from("img"), options)).rejects.toThrow("boom");
    expect(releaseAiCredits).toHaveBeenCalledOnce();
  });

  it("runs free OCR heuristics without model keys", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    detectOcclusionRectsByOcr.mockResolvedValue([rect]);
    const result = await detectOcclusionForUser(Buffer.from("img"), options);
    expect(result).toEqual({ rects: [rect], engine: "ocr", tokenUsage: 0 });
    expect(reserveAiCredits).not.toHaveBeenCalled();
    expect(detectOcclusionRegions).not.toHaveBeenCalled();
  });

  it("lets an out-of-credits error through before detecting", async () => {
    reserveAiCredits.mockRejectedValue(new Error("AI_CREDITS_EXHAUSTED"));
    await expect(detectOcclusionForUser(Buffer.from("img"), options)).rejects.toThrow("AI_CREDITS_EXHAUSTED");
    expect(detectOcclusionRegions).not.toHaveBeenCalled();
  });
});
