import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CARD_ISSUE_LABELS, sanitizeEditedCard, type CardAudit, type WrittenCard } from "@deephaus/llm";
import type {
  AgentCardText,
  AgentNewCard,
  AgentProposal,
  AgentReview,
} from "@deephaus/shared";
import { suspendCards } from "@/lib/cards/batch";
import type { DeckWorkspace, WorkspaceCard } from "@/lib/create-agent/deck-workspace";

/**
 * Changes the card assistant suggests instead of making: each is a proposal
 * the person accepts or skips under the reply. This file builds them (from a
 * card check, a split, a merge, a duplicate search) and applies the accepted
 * ones through the same workspace the assistant's own tools use, so the page
 * gets the same change events and the same Undo.
 */

/** Most proposals one review shows; the rest are reported as a count. */
export const REVIEW_MAX_PROPOSALS = 60;

function hasDeletion(text: string | null | undefined): boolean {
  return /\{\{c\d+::[\s\S]+?\}\}/.test(text ?? "");
}

export function proposalId(): string {
  return randomUUID().slice(0, 12);
}

/** "Card 12", "Cards 4 and 9", "Cards 4, 9 and 12". */
export function targetLabel(cards: Array<{ number: number }>): string {
  const numbers = cards.map((card) => card.number).sort((a, b) => a - b);
  if (numbers.length === 0) return "Cards";
  if (numbers.length === 1) return `Card ${numbers[0]}`;
  if (numbers.length > 4) return `Cards ${numbers.slice(0, 3).join(", ")} and ${numbers.length - 3} more`;
  return `Cards ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
}

export function cardText(card: Pick<WorkspaceCard, "type" | "front" | "back" | "cloze_text" | "extra">): AgentCardText {
  return { type: card.type, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra };
}

/** Written cards that can be saved as they are: a basic card with both sides, a cloze card with a deletion. */
export function usableNewCards(cards: WrittenCard[], fallbackTags: string[] = []): AgentNewCard[] {
  return cards.flatMap((card): AgentNewCard[] => {
    const ok = card.type === "cloze" ? hasDeletion(card.cloze_text) : Boolean(card.front?.trim() && card.back?.trim());
    if (!ok) return [];
    return [
      {
        type: card.type,
        front: card.type === "basic" ? card.front : null,
        back: card.type === "basic" ? card.back : null,
        cloze_text: card.type === "cloze" ? card.cloze_text : null,
        extra: card.type === "cloze" ? card.extra : null,
        tags: card.tags?.length ? card.tags : fallbackTags,
      },
    ];
  });
}

/** A rewrite of one card, or null when it changes nothing or would break the card. */
export function editProposal(
  card: WorkspaceCard,
  revised: { front: string | null; back: string | null; cloze_text: string | null; extra: string | null },
  details: { title?: string; reason?: string; labels?: string[]; evidence?: string } = {},
): AgentProposal | null {
  const update = sanitizeEditedCard(
    { id: card.id, type: card.type, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra, tags: card.tags },
    { id: card.id, front: revised.front, back: revised.back, cloze_text: revised.cloze_text, extra: revised.extra, tags: null },
  );
  if (update === null) return null;
  const next = update as Partial<Record<"front" | "back" | "cloze_text" | "extra", string | null>>;
  // A field the rewrite leaves alone is sent as it stands, so the page shows it unchanged, not removed.
  const after = {
    front: next.front !== undefined ? next.front : card.front,
    back: next.back !== undefined ? next.back : card.back,
    cloze_text: next.cloze_text !== undefined ? next.cloze_text : card.cloze_text,
    extra: next.extra !== undefined ? next.extra : card.extra,
  };
  return {
    id: proposalId(),
    cardIds: [card.id],
    target: targetLabel([card]),
    title: details.title ?? "Rewrite",
    ...(details.reason ? { reason: details.reason } : {}),
    ...(details.labels?.length ? { labels: details.labels } : {}),
    before: cardText(card),
    ...(details.evidence ? { evidence: details.evidence } : {}),
    change: { kind: "edit", after },
  };
}

/** Replace some cards with new ones (a split, a merge, a change of type). */
export function replaceProposal(
  cards: WorkspaceCard[],
  written: WrittenCard[],
  details: { title: string; reason?: string; labels?: string[]; evidence?: string },
): AgentProposal | null {
  if (cards.length === 0) return null;
  // New cards keep the tags of the cards they replace.
  const tags = [...new Set(cards.flatMap((card) => card.tags))];
  const next = usableNewCards(written, tags).map((card) => ({ ...card, tags }));
  if (next.length === 0) return null;
  return {
    id: proposalId(),
    cardIds: cards.map((card) => card.id),
    target: targetLabel(cards),
    title: details.title,
    ...(details.reason ? { reason: details.reason } : {}),
    ...(details.labels?.length ? { labels: details.labels } : {}),
    before: cardText(cards[0]!),
    ...(details.evidence ? { evidence: details.evidence } : {}),
    change: { kind: "replace", cards: next },
  };
}

export function removalProposal(
  kind: "delete" | "suspend",
  cards: WorkspaceCard[],
  details: { title: string; reason?: string; labels?: string[] },
): AgentProposal {
  return {
    id: proposalId(),
    cardIds: cards.map((card) => card.id),
    target: targetLabel(cards),
    title: details.title,
    ...(details.reason ? { reason: details.reason } : {}),
    ...(details.labels?.length ? { labels: details.labels } : {}),
    before: cardText(cards[0]!),
    change: { kind },
  };
}

/** The fixes a card check came back with, one proposal per flagged card that has one. */
export function auditProposals(
  verdicts: CardAudit[],
  byRef: ReadonlyMap<string, WorkspaceCard>,
  title: string,
): AgentReview {
  const proposals: AgentProposal[] = [];
  const flagged = verdicts
    .filter((verdict) => verdict.issues.length > 0 && byRef.has(verdict.ref))
    .sort((a, b) => byRef.get(a.ref)!.number - byRef.get(b.ref)!.number);
  for (const verdict of flagged) {
    if (proposals.length >= REVIEW_MAX_PROPOSALS) break;
    const card = byRef.get(verdict.ref)!;
    const labels = [...new Set(verdict.issues.map((issue) => CARD_ISSUE_LABELS[issue.kind] ?? issue.kind))];
    const reason = verdict.fix ?? verdict.issues[0]?.note ?? undefined;
    const evidence = verdict.evidence?.trim() || undefined;
    const split = verdict.split?.length
      ? replaceProposal([card], verdict.split, {
          title: `Split into ${verdict.split.length} cards`,
          reason,
          labels,
          evidence,
        })
      : null;
    const proposal =
      split ?? (verdict.revised ? editProposal(card, verdict.revised, { title: "Rewrite", reason, labels, evidence }) : null);
    if (proposal) proposals.push(proposal);
  }
  return { title, proposals };
}

// --- Applying accepted proposals ------------------------------------------------

const text = z.string().max(20000).nullable();
const cardTextSchema = z.object({
  type: z.enum(["basic", "cloze", "image-occlusion"]),
  front: text,
  back: text,
  cloze_text: text,
  extra: text,
});

export const proposalSchema = z.object({
  id: z.string().min(1).max(40),
  cardIds: z.array(z.string().uuid()).min(1).max(50),
  target: z.string().max(200),
  title: z.string().max(200),
  reason: z.string().max(2000).optional(),
  labels: z.array(z.string().max(60)).max(12).optional(),
  before: cardTextSchema.optional(),
  evidence: z.string().max(4000).optional(),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("edit"), after: z.object({ front: text, back: text, cloze_text: text, extra: text }) }),
    z.object({
      kind: z.literal("replace"),
      cards: z
        .array(
          z.object({
            type: z.enum(["basic", "cloze"]),
            front: text,
            back: text,
            cloze_text: text,
            extra: text,
            tags: z.array(z.string().max(500)).max(50),
          }),
        )
        .min(1)
        .max(12),
    }),
    z.object({ kind: z.literal("delete") }),
    z.object({ kind: z.literal("suspend") }),
  ]),
});

export const applyRequestSchema = z.object({
  proposals: z.array(proposalSchema).min(1).max(REVIEW_MAX_PROPOSALS * 2),
  hiddenIds: z.array(z.string().uuid()).max(5000).optional(),
});

export type ApplyOutcome = { applied: string[]; failed: Array<{ id: string; reason: string }> };

/**
 * Apply accepted proposals to the deck. Changes go out through the
 * workspace's `emit`, in the shape a reply streams them. A proposal whose
 * cards have gone (deleted since, or changed type) fails on its own without
 * stopping the rest.
 */
export async function applyProposals(workspace: DeckWorkspace, proposals: AgentProposal[]): Promise<ApplyOutcome> {
  const outcome: ApplyOutcome = { applied: [], failed: [] };
  const byId = () => new Map(workspace.deck.cards.map((card) => [card.id, card]));
  const fail = (proposal: AgentProposal, reason: string) => outcome.failed.push({ id: proposal.id, reason });

  for (const proposal of proposals) {
    const cards = proposal.cardIds.map((id) => byId().get(id)).filter((card): card is WorkspaceCard => Boolean(card));
    if (cards.length !== proposal.cardIds.length) {
      fail(proposal, cards.length === 0 ? "That card isn't in the deck any more." : "One of those cards isn't in the deck any more.");
      continue;
    }
    const change = proposal.change;
    try {
      if (change.kind === "edit") {
        const card = cards[0]!;
        const update = sanitizeEditedCard(
          { id: card.id, type: card.type, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra, tags: card.tags },
          { id: card.id, front: change.after.front, back: change.after.back, cloze_text: change.after.cloze_text, extra: change.after.extra, tags: null },
        );
        if (update === null) {
          // Already reads that way (accepted twice, or edited by hand to the same text).
          outcome.applied.push(proposal.id);
          continue;
        }
        const problems: string[] = [];
        const saved = await workspace.save([{ card, update: { ...update } }], problems);
        if (saved.length) outcome.applied.push(proposal.id);
        else fail(proposal, "Couldn't save the change.");
      } else if (change.kind === "replace") {
        const first = cards[0]!;
        const next = change.cards.filter((card) =>
          card.type === "cloze" ? hasDeletion(card.cloze_text) : Boolean(card.front?.trim() && card.back?.trim()),
        );
        if (next.length === 0) {
          fail(proposal, "The new cards weren't usable.");
          continue;
        }
        // The new cards keep the first card's place in its source.
        const inserted = await workspace.insert(
          next.map((card) => ({
            ...card,
            source_id: first.source_id,
            source_ref: first.source_ref,
            source_quote: first.source_quote,
          })),
          { aiWritten: true },
        );
        if ("error" in inserted) {
          fail(proposal, "Couldn't save the new cards.");
          continue;
        }
        workspace.removeFromDeck(cards.map((card) => card.id));
        outcome.applied.push(proposal.id);
      } else if (change.kind === "delete") {
        workspace.removeFromDeck(cards.map((card) => card.id));
        outcome.applied.push(proposal.id);
      } else {
        if (!workspace.userId) {
          fail(proposal, "Couldn't suspend the card.");
          continue;
        }
        const ids = cards.map((card) => card.id);
        await suspendCards(workspace.supabase, workspace.userId, ids, true);
        for (const id of ids) workspace.otherChangedIds.add(id);
        workspace.emit({ type: "suspended", ids, suspended: true });
        outcome.applied.push(proposal.id);
      }
    } catch (error) {
      console.error("[deck-agent apply] proposal failed", error);
      fail(proposal, "Something went wrong applying this one.");
    }
  }
  return outcome;
}
