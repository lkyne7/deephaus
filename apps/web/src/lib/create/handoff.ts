import type { ComposerAttachment } from "@/components/create/composer-sources";

/**
 * A message sent from Home that can't travel in Create's address: files and
 * other sources, or notes too long for a URL. It is kept in memory, so it
 * survives the move between pages but not a reload.
 */
export type CreateHandoff = {
  text: string;
  attachments: ComposerAttachment[];
  /** A name for the new deck, when the sender knows a better one than the text gives. */
  deckName?: string;
};

let pending: CreateHandoff | null = null;

export function handOffToCreate(handoff: CreateHandoff): void {
  pending = handoff;
}

/** What was handed over. Reading leaves it, so a render can run twice; clear it once mounted. */
export function peekCreateHandoff(): CreateHandoff | null {
  return pending;
}

export function clearCreateHandoff(): void {
  pending = null;
}
