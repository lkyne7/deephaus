import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { usageLimitReachedMessage } from "@deephaus/shared";
import { currentUsageWindow } from "@/lib/billing/server";
import { createServiceClient } from "@/lib/supabase/server";

export const AI_CREDITS_EXHAUSTED = "AI_CREDITS_EXHAUSTED";

export function creditIdempotencyKey(
  userId: string,
  operation: string,
  suppliedKey?: string | null,
): string {
  const requestKey = suppliedKey?.trim() || randomUUID();
  const digest = createHash("sha256")
    .update(`${userId}\0${operation}\0${requestKey}`, "utf8")
    .digest("hex");
  return `${operation}:${digest}`;
}

export type AiCreditTransactionStatus = "reserved" | "settled" | "released";

export type AiCreditTransaction = {
  id: string;
  user_id: string;
  period_id: string | null;
  idempotency_key: string;
  action: string;
  status: AiCreditTransactionStatus;
  reserved_credits: number;
  charged_credits: number;
  resource_type: string | null;
  resource_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

export class AiCreditsExhaustedError extends Error {
  readonly code = AI_CREDITS_EXHAUSTED;

  constructor(
    readonly allowance: number,
    readonly consumed: number,
    readonly required: number,
  ) {
    // People see a usage limit, never credit amounts; the numbers stay on the
    // error for server logs only.
    super(usageLimitReachedMessage({ resetsAt: currentUsageWindow().resetsAt, timeZone: "UTC" }));
    this.name = "AiCreditsExhaustedError";
  }
}

export class AiCreditIdempotencyError extends Error {
  constructor(message = "This request key was already used for a different request.") {
    super(message);
    this.name = "AiCreditIdempotencyError";
  }
}

type DatabaseError = {
  code?: string | null;
  message?: string | null;
};

const EXHAUSTED_PATTERN = /AI_CREDITS_EXHAUSTED:(\d+):(\d+):(\d+)/;

export function parseAiCreditError(error: unknown): Error {
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : String(error);
  const match = message.match(EXHAUSTED_PATTERN);
  if (match) {
    return new AiCreditsExhaustedError(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
    );
  }
  return error instanceof Error ? error : new Error(message);
}

export function isAiCreditsExhaustedError(
  error: unknown,
): error is AiCreditsExhaustedError {
  return error instanceof AiCreditsExhaustedError;
}

/**
 * 402 for a reached usage limit. The body names when the limit resets and
 * keeps the `AI_CREDITS_EXHAUSTED` code older clients match on, but carries no
 * credit amounts.
 */
export function aiCreditsExhaustedResponse(error: AiCreditsExhaustedError) {
  return NextResponse.json(
    {
      error: error.message,
      code: error.code,
      usageLimitReached: true,
      resetsAt: currentUsageWindow().resetsAt,
    },
    { status: 402 },
  );
}

type ReserveAiCreditsInput = {
  userId: string;
  idempotencyKey: string;
  action: string;
  reservedCredits: number;
  resourceType?: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  /**
   * Hold whatever is left of the limit when less than `reservedCredits` is,
   * instead of refusing. The work must then stop once it has used the hold
   * (a long card run does). Still refused when nothing is left.
   */
  allowPartial?: boolean;
};

type ReconcileAiCreditsInput = {
  userId: string;
  idempotencyKey: string;
};

type SettleAiCreditsInput = ReconcileAiCreditsInput & {
  chargedCredits: number;
};

function serviceClient(): SupabaseClient {
  return createServiceClient();
}

async function loadTransaction(
  client: SupabaseClient,
  userId: string,
  idempotencyKey: string,
): Promise<AiCreditTransaction | null> {
  const { data, error } = await client
    .from("ai_credit_transactions")
    .select("*")
    .eq("user_id", userId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (error) throw parseAiCreditError(error);
  return (data as AiCreditTransaction | null) ?? null;
}

function assertMatchingReservation(
  transaction: AiCreditTransaction,
  input: ReserveAiCreditsInput,
) {
  const reservedMatches = input.allowPartial
    ? transaction.reserved_credits >= 1 && transaction.reserved_credits <= input.reservedCredits
    : transaction.reserved_credits === input.reservedCredits;
  if (
    transaction.action !== input.action ||
    !reservedMatches ||
    transaction.resource_type !== (input.resourceType ?? null) ||
    transaction.resource_id !== (input.resourceId ?? null)
  ) {
    throw new AiCreditIdempotencyError();
  }
  // A key pays for one run of the work. Handing back a settled or released
  // transaction would let the caller run the AI call again for free (the
  // insert is the only place the allowance is enforced), so a reused key is
  // refused once its transaction is final. An in-flight reservation is still
  // returned so a retry of an interrupted request can finish it.
  if (transaction.status !== "reserved") {
    throw new AiCreditIdempotencyError(
      "This request was already completed. Try again.",
    );
  }
}

export async function reserveAiCredits(
  input: ReserveAiCreditsInput,
): Promise<AiCreditTransaction> {
  if (!Number.isInteger(input.reservedCredits) || input.reservedCredits <= 0) {
    throw new RangeError("reservedCredits must be a positive integer.");
  }

  const client = serviceClient();
  const existing = await loadTransaction(client, input.userId, input.idempotencyKey);
  if (existing) {
    assertMatchingReservation(existing, input);
    return existing;
  }

  try {
    return await insertReservation(client, input, input.reservedCredits);
  } catch (error) {
    // Less than the whole hold is left: take what is, as Claude finishes the
    // work it can and stops at the limit. The refused insert wrote nothing,
    // so the same key is free for the smaller hold.
    if (!input.allowPartial || !isAiCreditsExhaustedError(error)) throw error;
    const remaining = error.allowance - error.consumed;
    if (remaining < 1 || remaining >= input.reservedCredits) throw error;
    return insertReservation(client, input, remaining);
  }
}

async function insertReservation(
  client: SupabaseClient,
  input: ReserveAiCreditsInput,
  reservedCredits: number,
): Promise<AiCreditTransaction> {
  const { data, error } = await client
    .from("ai_credit_transactions")
    .insert({
      user_id: input.userId,
      idempotency_key: input.idempotencyKey,
      action: input.action,
      status: "reserved",
      reserved_credits: reservedCredits,
      charged_credits: 0,
      resource_type: input.resourceType ?? null,
      resource_id: input.resourceId ?? null,
      metadata: input.metadata ?? {},
    })
    .select("*")
    .single();

  if (!error && data) return data as AiCreditTransaction;

  const databaseError = error as DatabaseError | null;
  if (databaseError?.code === "23505") {
    const concurrent = await loadTransaction(client, input.userId, input.idempotencyKey);
    if (concurrent) {
      assertMatchingReservation(concurrent, input);
      return concurrent;
    }
  }

  throw parseAiCreditError(error ?? new Error("Could not start this AI request."));
}

async function reconcileAiCredits(
  input: ReconcileAiCreditsInput,
  status: "settled" | "released",
  requestedCharge: number,
): Promise<AiCreditTransaction> {
  const client = serviceClient();
  const existing = await loadTransaction(client, input.userId, input.idempotencyKey);
  if (!existing) {
    throw new Error("AI usage record not found.");
  }

  // A reservation is a hold: the database rejects settling above it
  // (AI_CREDIT_CHARGE_EXCEEDS_RESERVATION). Actual usage can exceed the
  // estimate that was reserved (e.g. generation yields more cards than the
  // word-count estimate), so cap the charge at the quoted hold instead of
  // failing and forcing callers to roll back completed work.
  const chargedCredits =
    status === "settled"
      ? Math.min(requestedCharge, existing.reserved_credits)
      : requestedCharge;

  // A terminal transaction is immutable. Cleanup release calls are safe no-ops,
  // while settle retries must match the charge that won the race.
  if (existing.status !== "reserved") {
    if (status === "released") return existing;
    if (
      existing.status === "settled" &&
      existing.charged_credits === chargedCredits
    ) {
      return existing;
    }
    throw new AiCreditIdempotencyError(
      existing.status === "released"
        ? "AI usage record was already released."
        : "AI usage record was already settled differently.",
    );
  }

  const { data, error } = await client
    .from("ai_credit_transactions")
    .update({
      status,
      charged_credits: status === "settled" ? chargedCredits : 0,
    })
    .eq("id", existing.id)
    .eq("user_id", input.userId)
    .eq("status", "reserved")
    .select("*")
    .maybeSingle();

  if (error) throw parseAiCreditError(error);
  if (data) return data as AiCreditTransaction;

  const concurrent = await loadTransaction(client, input.userId, input.idempotencyKey);
  if (concurrent) {
    if (status === "released") return concurrent;
    if (
      concurrent.status === "settled" &&
      concurrent.charged_credits === chargedCredits
    ) {
      return concurrent;
    }
    throw new AiCreditIdempotencyError(
      "AI usage record was finalized concurrently.",
    );
  }
  throw new Error("AI usage record disappeared while being finalized.");
}

export async function settleAiCredits(
  input: SettleAiCreditsInput,
): Promise<AiCreditTransaction> {
  if (!Number.isInteger(input.chargedCredits) || input.chargedCredits < 0) {
    throw new RangeError("chargedCredits must be a non-negative integer.");
  }
  return reconcileAiCredits(input, "settled", input.chargedCredits);
}

export async function releaseAiCredits(
  input: ReconcileAiCreditsInput,
): Promise<AiCreditTransaction> {
  return reconcileAiCredits(input, "released", 0);
}
