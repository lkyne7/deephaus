import type { SupabaseClient } from "@supabase/supabase-js";

/** What someone may do with a shared deck. Learners are everyone who added it. */
export type DeckRole = "owner" | "maintainer" | "learner";

export type DeckAccess = {
  role: DeckRole | null;
  /** The person's own copy of the deck, when they added it. */
  subscription: { id: string; local_project_id: string; sync_mode: "follow" | "fork" } | null;
  /** True for an invitation to the deck that hasn't been answered. */
  invited: boolean;
  /** What that invitation is for: to maintain the deck, or (a private deck) to learn from it. */
  invitedRole: "maintainer" | "learner" | null;
};

export function canMaintain(role: DeckRole | null): role is "owner" | "maintainer" {
  return role === "owner" || role === "maintainer";
}

/** Anyone who added the deck can suggest; maintainers can too. */
export function canSuggest(access: DeckAccess): boolean {
  return canMaintain(access.role) || access.subscription !== null;
}

/** A person's role in a deck. Runs with the service role, so it reads every row it needs. */
export async function deckAccess(
  service: SupabaseClient,
  publicationId: string,
  userId: string,
): Promise<DeckAccess> {
  const [{ data: member }, { data: subscription }] = await Promise.all([
    service
      .from("deck_members")
      .select("role, status")
      .eq("publication_id", publicationId)
      .eq("user_id", userId)
      .maybeSingle(),
    service
      .from("deck_subscriptions")
      .select("id, local_project_id, sync_mode")
      .eq("publication_id", publicationId)
      .eq("subscriber_id", userId)
      .maybeSingle(),
  ]);

  const active = member && member.status === "active";
  const role: DeckRole | null = active
    ? (member.role as DeckRole)
    : subscription
      ? "learner"
      : null;
  return {
    role,
    subscription: (subscription as DeckAccess["subscription"]) ?? null,
    invited: !!member && member.status === "invited",
    invitedRole:
      member && member.status === "invited" ? (member.role === "learner" ? "learner" : "maintainer") : null,
  };
}
