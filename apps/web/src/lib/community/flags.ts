import type { SupabaseClient } from "@supabase/supabase-js";
import { cardFields } from "./card-fields";
import { chunk, fetchAllRows, isMissingSchema } from "./db";
import { PUBLICATION_CARD_COLUMNS, type PublicationCardContent } from "./types";

export const FLAG_REASONS = ["wrong", "unclear", "duplicate", "outdated", "other"] as const;
export type FlagReason = (typeof FLAG_REASONS)[number];

/**
 * The shared card behind one of someone's own cards: through their copy's
 * link, or, for the deck's owner, their card itself. Null when the card isn't
 * from a shared deck.
 */
export async function sharedCardFor(
  service: SupabaseClient,
  userId: string,
  localCardId: string,
): Promise<{ publicationId: string; sourceCardId: string; title: string } | null> {
  const { data: link } = await service
    .from("deck_subscription_cards")
    .select("source_card_id, subscription_id")
    .eq("local_card_id", localCardId)
    .maybeSingle();
  if (link) {
    const { data: subscription } = await service
      .from("deck_subscriptions")
      .select("publication_id, subscriber_id")
      .eq("id", link.subscription_id)
      .maybeSingle();
    if (subscription && subscription.subscriber_id === userId) {
      const { data: publication } = await service
        .from("deck_publications")
        .select("title")
        .eq("id", subscription.publication_id)
        .maybeSingle();
      return {
        publicationId: subscription.publication_id as string,
        sourceCardId: link.source_card_id as string,
        title: (publication?.title as string) ?? "",
      };
    }
  }
  const { data: published } = await service
    .from("publication_cards")
    .select("publication_id")
    .eq("source_card_id", localCardId)
    .maybeSingle();
  if (published) {
    const { data: publication } = await service
      .from("deck_publications")
      .select("title, publisher_id")
      .eq("id", published.publication_id)
      .maybeSingle();
    if (publication?.publisher_id === userId) {
      return {
        publicationId: published.publication_id as string,
        sourceCardId: localCardId,
        title: publication.title as string,
      };
    }
  }
  return null;
}

/** Flag a card. Flagging it again replaces the person's open flag. */
export async function flagCard(
  service: SupabaseClient,
  input: { publicationId: string; sourceCardId: string; userId: string; reason: FlagReason; note?: string | null },
): Promise<{ id: string; openFlags: number }> {
  const note = input.note?.trim().slice(0, 1000) || null;
  const { data: open } = await service
    .from("deck_flags")
    .select("id")
    .eq("publication_id", input.publicationId)
    .eq("source_card_id", input.sourceCardId)
    .eq("user_id", input.userId)
    .eq("status", "open")
    .maybeSingle();
  let id: string;
  if (open) {
    const { error } = await service.from("deck_flags").update({ reason: input.reason, note }).eq("id", open.id);
    if (error) throw new Error(error.message);
    id = open.id as string;
  } else {
    const { data, error } = await service
      .from("deck_flags")
      .insert({
        publication_id: input.publicationId,
        source_card_id: input.sourceCardId,
        user_id: input.userId,
        reason: input.reason,
        note,
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(error?.message ?? "Could not flag the card");
    id = data.id as string;
  }
  const { count } = await service
    .from("deck_flags")
    .select("id", { count: "exact", head: true })
    .eq("publication_id", input.publicationId)
    .eq("source_card_id", input.sourceCardId)
    .eq("status", "open");
  return { id, openFlags: count ?? 1 };
}

export type FlagGroup = {
  source_card_id: string;
  card: PublicationCardContent | null;
  count: number;
  reasons: Partial<Record<FlagReason, number>>;
  notes: string[];
  latest: string;
};

/** Open flags, one group per card, most flagged first. For maintainers. */
export async function listFlagGroups(service: SupabaseClient, publicationId: string): Promise<FlagGroup[]> {
  // A page at a time: one read stops at the response cap, and the counts would be short.
  let data: Array<{ source_card_id: string; reason: string; note: string | null; created_at: string }>;
  try {
    data = await fetchAllRows((from, to) =>
      service
        .from("deck_flags")
        .select("source_card_id, reason, note, created_at")
        .eq("publication_id", publicationId)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    );
  } catch (error) {
    if (isMissingSchema({ message: error instanceof Error ? error.message : "" })) return [];
    throw error;
  }
  const groups = new Map<string, FlagGroup>();
  for (const flag of data) {
    const id = flag.source_card_id as string;
    const group = groups.get(id) ?? { source_card_id: id, card: null, count: 0, reasons: {}, notes: [], latest: flag.created_at as string };
    group.count += 1;
    const reason = flag.reason as FlagReason;
    group.reasons[reason] = (group.reasons[reason] ?? 0) + 1;
    if (flag.note && group.notes.length < 5) group.notes.push(flag.note as string);
    groups.set(id, group);
  }
  const ids = [...groups.keys()];
  for (const batch of chunk(ids, 200)) {
    const { data: cards } = await service
      .from("publication_cards")
      .select(`source_card_id, ${PUBLICATION_CARD_COLUMNS}`)
      .eq("publication_id", publicationId)
      .in("source_card_id", batch);
    for (const row of (cards ?? []) as Array<Record<string, unknown>>) {
      const group = groups.get(row.source_card_id as string);
      if (group) group.card = cardFields(row as unknown as PublicationCardContent);
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || (a.latest < b.latest ? 1 : -1));
}

/** Close the open flags on some cards: fixed, or looked at and fine. */
export async function resolveFlags(
  service: SupabaseClient,
  input: { publicationId: string; sourceCardIds: string[]; actorId: string },
): Promise<void> {
  for (const batch of chunk(input.sourceCardIds, 200)) {
    const { error } = await service
      .from("deck_flags")
      .update({ status: "resolved", resolved_by: input.actorId, resolved_at: new Date().toISOString() })
      .eq("publication_id", input.publicationId)
      .eq("status", "open")
      .in("source_card_id", batch);
    if (error && !isMissingSchema(error)) throw new Error(error.message);
  }
}
