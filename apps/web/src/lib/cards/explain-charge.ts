import "server-only";
import { NextResponse } from "next/server";
import { TutorError } from "@deephaus/llm";
import {
  aiCreditsExhaustedResponse,
  creditIdempotencyKey,
  isAiCreditsExhaustedError,
  releaseAiCredits,
  reserveAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";

/**
 * A follow-up question costs 1 credit, plus 1 for each web search its answer
 * ran (each search is billed to us on top of the tokens), settled once the
 * answer is in.
 */
export function followUpCredits(searches: number): number {
  return 1 + Math.max(0, Math.floor(searches));
}

/**
 * Runs one paid tutor call: reserve `hold` credits (1 unless given), do the
 * work, settle at `settle(result)` (capped at the hold; the hold when not
 * given); release on any failure. `charge: false` (mock mode) skips credits entirely. Returns the
 * work's result, or a Response to send instead (402 when out of credits, 502
 * when the tutor failed, 500 otherwise).
 */
export async function runChargedTutorCall<T>(options: {
  request: Request;
  userId: string;
  action: "card-explain" | "card-hint" | "card-explain-ask";
  operation: string;
  cardId: string;
  charge: boolean;
  hold?: number;
  settle?: (result: T) => number;
  work: () => Promise<T>;
}): Promise<{ result: T } | { response: Response }> {
  const hold = options.hold ?? 1;
  const idempotencyKey = creditIdempotencyKey(
    options.userId,
    options.operation,
    options.request.headers.get("idempotency-key"),
  );
  let reserved = false;
  try {
    if (options.charge) {
      await reserveAiCredits({
        userId: options.userId,
        idempotencyKey,
        action: options.action,
        reservedCredits: hold,
        resourceType: "card",
        resourceId: options.cardId,
      });
      reserved = true;
    }
    const result = await options.work();
    if (reserved) {
      const charged = options.settle ? Math.min(hold, Math.max(0, Math.ceil(options.settle(result)))) : hold;
      await settleAiCredits({ userId: options.userId, idempotencyKey, chargedCredits: charged });
    }
    return { result };
  } catch (err) {
    if (reserved) {
      try {
        await releaseAiCredits({ userId: options.userId, idempotencyKey });
      } catch (releaseError) {
        console.error(`[${options.action}] failed to release credit reservation`, releaseError);
      }
    }
    if (isAiCreditsExhaustedError(err)) return { response: aiCreditsExhaustedResponse(err) };
    const message = err instanceof Error ? err.message : "Something went wrong.";
    if (err instanceof TutorError) {
      return { response: NextResponse.json({ error: message }, { status: 502 }) };
    }
    console.error(`[${options.action}]`, err);
    return { response: NextResponse.json({ error: message }, { status: 500 }) };
  }
}
