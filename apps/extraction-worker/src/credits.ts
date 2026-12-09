import type { SupabaseClient } from "@supabase/supabase-js";

export class CreditsExhaustedError extends Error {
  constructor(message = "You've reached your usage limit. It resets at the start of next month.") {
    super(message);
    this.name = "CreditsExhaustedError";
  }
}

function isCreditsExhausted(message: string): boolean {
  return message.includes("AI_CREDITS_EXHAUSTED");
}

/** What is left of the limit, from the database's AI_CREDITS_EXHAUSTED:allowance:used:asked error. */
export function remainingFromExhausted(message: string): number {
  const match = message.match(/AI_CREDITS_EXHAUSTED:(\d+):(\d+):(\d+)/);
  if (!match) return 0;
  return Math.max(0, Number(match[1]) - Number(match[2]));
}

export async function reserveWorkerCredits(
  supabase: SupabaseClient,
  input: {
    userId: string;
    idempotencyKey: string;
    action: string;
    credits: number;
    resourceType: string;
    resourceId: string;
    metadata?: Record<string, unknown>;
    /**
     * Hold whatever is left of the limit when less than `credits` is, instead
     * of refusing; the charge is then capped at that hold. Still refused when
     * nothing is left.
     */
    allowPartial?: boolean;
  },
): Promise<string> {
  const credits = Math.max(1, Math.ceil(input.credits));
  const insert = (reserved: number) =>
    supabase
      .from("ai_credit_transactions")
      .insert({
        user_id: input.userId,
        idempotency_key: input.idempotencyKey,
        action: input.action,
        reserved_credits: reserved,
        resource_type: input.resourceType,
        resource_id: input.resourceId,
        metadata: input.metadata ?? {},
      })
      .select("id")
      .single();

  let { data, error } = await insert(credits);
  if (error && input.allowPartial && isCreditsExhausted(error.message)) {
    // The refused insert wrote nothing, so the same key takes the smaller hold.
    const remaining = remainingFromExhausted(error.message);
    if (remaining >= 1 && remaining < credits) ({ data, error } = await insert(remaining));
  }

  if (!error && data?.id) return data.id as string;

  if (error?.code === "23505") {
    const { data: existing, error: existingError } = await supabase
      .from("ai_credit_transactions")
      .select("id,status,action,reserved_credits,resource_type,resource_id")
      .eq("user_id", input.userId)
      .eq("idempotency_key", input.idempotencyKey)
      .single();
    if (!existingError && existing?.id) {
      if (
        existing.action !== input.action ||
        (input.allowPartial
          ? existing.reserved_credits > credits
          : existing.reserved_credits !== credits) ||
        existing.resource_type !== input.resourceType ||
        existing.resource_id !== input.resourceId ||
        existing.status === "released"
      ) {
        throw new Error(
          "OCR usage key does not match the original request.",
        );
      }
      return existing.id as string;
    }
  }

  if (error && isCreditsExhausted(error.message)) {
    throw new CreditsExhaustedError();
  }
  throw new Error(error?.message ?? "Could not start this AI request.");
}

export async function settleWorkerCredits(
  supabase: SupabaseClient,
  transactionId: string,
  chargedCredits: number,
): Promise<void> {
  // A hold can be smaller than the work (it took what was left of the limit);
  // the database refuses a charge above it, so the charge stops at the hold.
  const { data: hold, error: holdError } = await supabase
    .from("ai_credit_transactions")
    .select("reserved_credits")
    .eq("id", transactionId)
    .maybeSingle();
  if (holdError) throw new Error(holdError.message);
  const reserved = Number(hold?.reserved_credits);
  const wanted = Math.max(0, Math.ceil(chargedCredits));
  const charged = Number.isFinite(reserved) ? Math.min(wanted, reserved) : wanted;
  const { error } = await supabase
    .from("ai_credit_transactions")
    .update({
      status: charged > 0 ? "settled" : "released",
      charged_credits: charged,
    })
    .eq("id", transactionId)
    .eq("status", "reserved");
  if (error) throw new Error(error.message);
}

export async function releaseWorkerCredits(
  supabase: SupabaseClient,
  transactionId: string,
): Promise<void> {
  const { error } = await supabase
    .from("ai_credit_transactions")
    .update({ status: "released", charged_credits: 0 })
    .eq("id", transactionId)
    .eq("status", "reserved");
  if (error) throw new Error(error.message);
}

export async function releaseWorkerCreditsForJob(
  supabase: SupabaseClient,
  jobId: string,
): Promise<void> {
  const { error } = await supabase
    .from("ai_credit_transactions")
    .update({ status: "released", charged_credits: 0 })
    .eq("resource_type", "source_extraction_job")
    .eq("resource_id", jobId)
    .eq("status", "reserved");
  if (error) throw new Error(error.message);
}
