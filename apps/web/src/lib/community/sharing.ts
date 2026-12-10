import type { SupabaseClient } from "@supabase/supabase-js";
import { UNIVERSITY_REQUIRED_MESSAGE } from "@/lib/community/types";

export const VISIBILITIES = ["public", "unlisted", "university", "private"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export type ShareSettings = {
  visibility: Visibility;
  require_review: boolean;
  university_domain: string | null;
  /** The deck's link token, for its maintainers only. */
  link_token: string | null;
};

/**
 * Whether someone may see a deck, as the database's `can_read_publication`
 * decides, plus an unlisted deck reached by its link. Runs with the service
 * role, which reads past row security.
 */
export async function canReadDeck(
  service: SupabaseClient,
  publicationId: string,
  userId: string,
  linkToken?: string | null,
): Promise<boolean> {
  const { data: publication } = await service
    .from("deck_publications")
    .select("id, publisher_id, visibility, university_domain")
    .eq("id", publicationId)
    .maybeSingle();
  if (!publication) return false;
  const visibility = (publication.visibility as Visibility | undefined) ?? "public";
  if (visibility === "public" || publication.publisher_id === userId) return true;

  const [{ data: member }, { data: subscription }] = await Promise.all([
    service.from("deck_members").select("user_id").eq("publication_id", publicationId).eq("user_id", userId).maybeSingle(),
    service
      .from("deck_subscriptions")
      .select("id")
      .eq("publication_id", publicationId)
      .eq("subscriber_id", userId)
      .maybeSingle(),
  ]);
  if (member || subscription) return true;

  if (visibility === "unlisted" && linkToken) {
    const { data: link } = await service
      .from("deck_links")
      .select("token")
      .eq("publication_id", publicationId)
      .maybeSingle();
    if (link && link.token === linkToken) return true;
  }

  if (visibility === "university" && publication.university_domain) {
    const { data: profile } = await service
      .from("user_profiles")
      .select("university_domain, university_email_verified_at")
      .eq("user_id", userId)
      .maybeSingle();
    return Boolean(
      profile?.university_email_verified_at &&
        String(profile.university_domain ?? "").toLowerCase() === String(publication.university_domain).toLowerCase(),
    );
  }
  return false;
}

export const SECOND_MAINTAINER_MESSAGE =
  "This deck asks a second maintainer to review maintainers' changes.";

/**
 * True when a change this person makes directly would skip the deck's second
 * review. The owner is not held to it: they can always publish from their own deck.
 */
export async function needsSecondMaintainer(
  service: SupabaseClient,
  publicationId: string,
  actorId: string,
): Promise<boolean> {
  const { data: deck } = await service
    .from("deck_publications")
    .select("publisher_id, require_review")
    .eq("id", publicationId)
    .maybeSingle();
  return Boolean(deck?.require_review) && deck?.publisher_id !== actorId;
}

export async function loadShareSettings(
  service: SupabaseClient,
  publicationId: string,
  withLink: boolean,
): Promise<ShareSettings> {
  const [{ data: publication }, link] = await Promise.all([
    service
      .from("deck_publications")
      .select("visibility, require_review, university_domain")
      .eq("id", publicationId)
      .single(),
    withLink
      ? service.from("deck_links").select("token").eq("publication_id", publicationId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  return {
    visibility: ((publication?.visibility as Visibility | undefined) ?? "public") as Visibility,
    require_review: Boolean(publication?.require_review),
    university_domain: (publication?.university_domain as string | null) ?? null,
    link_token: (link.data?.token as string | undefined) ?? null,
  };
}

/**
 * Change who can find the deck, or whether maintainers' own changes need a
 * second maintainer. A university deck is for the publisher's own verified
 * university, so they must have verified a university email first.
 */
export async function updateShareSettings(
  service: SupabaseClient,
  input: { publicationId: string; publisherId: string; visibility?: Visibility; requireReview?: boolean },
): Promise<ShareSettings> {
  const values: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.visibility) {
    values.visibility = input.visibility;
    if (input.visibility === "university") {
      const { data: profile } = await service
        .from("user_profiles")
        .select("university_domain, university_email_verified_at")
        .eq("user_id", input.publisherId)
        .maybeSingle();
      if (!profile?.university_email_verified_at || !profile.university_domain) {
        throw new Error(UNIVERSITY_REQUIRED_MESSAGE);
      }
      values.university_domain = profile.university_domain;
    }
  }
  if (input.requireReview !== undefined) values.require_review = input.requireReview;
  const { error } = await service.from("deck_publications").update(values).eq("id", input.publicationId);
  if (error) throw new Error(error.message);
  return loadShareSettings(service, input.publicationId, true);
}

function newToken(): string {
  return `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
}

/** Give the deck a new link; the old one stops working. */
export async function resetDeckLink(service: SupabaseClient, publicationId: string): Promise<string> {
  const token = newToken();
  const { error } = await service
    .from("deck_links")
    .upsert({ publication_id: publicationId, token, created_at: new Date().toISOString() }, { onConflict: "publication_id" });
  if (error) throw new Error(error.message);
  return token;
}
