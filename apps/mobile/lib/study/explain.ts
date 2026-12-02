import { generateUuid } from "@deephaus/local-db";
import type { CardExplainKind, CardExplainState } from "@deephaus/api-client";
import { usageLimitReachedMessage } from "@deephaus/shared";
import { api } from "@/lib/api";
import { getCachedNetworkState } from "@/lib/network-state";
import { offlineData } from "@/lib/offline-data";

/** Card fields Hint and Explain need on the phone. */
export type ExplainCard = {
  id: string;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  cloze_ord?: number | null;
};

export function hasExplainContent(state: CardExplainState | null, kind: CardExplainKind): boolean {
  if (!state) return false;
  return kind === "explain" ? !!state.explanation : state.hints.length > 0;
}

/** A message for a failed Hint/Explain request, in the app's voice. */
export async function explainErrorMessage(error: unknown, action: "write" | "ask"): Promise<string> {
  const status = (error as { status?: number } | null)?.status;
  if (status === 402) {
    const body = (error as { body?: { resetsAt?: unknown } } | null)?.body;
    return usageLimitReachedMessage({ resetsAt: typeof body?.resetsAt === "string" ? body.resetsAt : null });
  }
  const network = await getCachedNetworkState();
  if (network.isConnected === false || network.isInternetReachable === false) {
    return action === "ask" ? "Questions need a connection." : "Writing a new one needs a connection.";
  }
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}

/** The saved result, readable offline once synced. Null when nothing could be read. */
export async function readSavedExplanation(
  card: ExplainCard,
  kind: CardExplainKind,
): Promise<CardExplainState | null> {
  try {
    return await offlineData.getCardExplanation(card.id, { kind, clozeOrd: card.cloze_ord ?? null });
  } catch {
    return null;
  }
}

/** Writes a new Hint/Explain result, counting toward the usage limit (or returns the saved one). */
export function writeExplanation(card: ExplainCard, kind: CardExplainKind, rewrite = false) {
  return api.explainCard(card.id, { kind, clozeOrd: card.cloze_ord ?? null, rewrite }, generateUuid());
}

export function askAboutCard(card: ExplainCard, message: string) {
  return api.askAboutCard(card.id, message, generateUuid());
}
