import "server-only";
import {
  creditIdempotencyKey,
  releaseAiCredits,
  reserveAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";
import { detectOcclusionRegions, type OcclusionDetection } from "./detect";
import { detectOcclusionRectsByOcr } from "./ocr";

/**
 * One image through the occlusion model: about 1¢ on Claude Sonnet 5.5, which
 * at about US$0.0025 a credit (2026-12-08 pricing) is 4 credits.
 */
export const AUTO_OCCLUSION_CREDITS = 4;

/** Model keys for label detection, or null in mock mode or when none is set. */
export function occlusionKeys() {
  if (process.env.DEEPHAUS_USE_MOCK_LLM === "true") return null;
  const keys = {
    openaiApiKey: process.env.OPENAI_API_KEY || undefined,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
  };
  return keys.openaiApiKey || keys.anthropicApiKey ? keys : null;
}

/**
 * Auto-occlusion for a signed-in user. With a model key it reserves one AI
 * credit, runs OCR plus the occlusion model, and settles the credit only when
 * the model answered (a fallback to OCR heuristics is free). Without a key, or
 * in mock mode, it runs OCR heuristics alone. Throws AiCreditsExhaustedError
 * when the user has no credits left.
 */
export async function detectOcclusionForUser(
  image: Buffer,
  options: { userId: string; idempotencyHeader: string | null; metadata?: Record<string, unknown> },
): Promise<OcclusionDetection> {
  const keys = occlusionKeys();
  if (!keys) {
    return { rects: await detectOcclusionRectsByOcr(image), engine: "ocr", tokenUsage: 0 };
  }

  const idempotencyKey = creditIdempotencyKey(options.userId, "cards:auto-occlusion", options.idempotencyHeader);
  await reserveAiCredits({
    userId: options.userId,
    idempotencyKey,
    action: "cards:auto-occlusion",
    reservedCredits: AUTO_OCCLUSION_CREDITS,
    metadata: options.metadata,
  });
  let detection: OcclusionDetection;
  try {
    detection = await detectOcclusionRegions(image, { keys });
  } catch (error) {
    await releaseAiCredits({ userId: options.userId, idempotencyKey }).catch((releaseError) =>
      console.error("[auto-occlusion credits] failed to release reservation", releaseError),
    );
    throw error;
  }
  if (detection.engine === "model") {
    await settleAiCredits({ userId: options.userId, idempotencyKey, chargedCredits: AUTO_OCCLUSION_CREDITS });
  } else {
    await releaseAiCredits({ userId: options.userId, idempotencyKey }).catch((releaseError) =>
      console.error("[auto-occlusion credits] failed to release reservation", releaseError),
    );
  }
  return detection;
}
