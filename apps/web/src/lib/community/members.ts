import type { SupabaseClient } from "@supabase/supabase-js";
import { notify } from "./notifications";
import type { DeckRole } from "./roles";

export type DeckMember = {
  user_id: string;
  role: "owner" | "maintainer";
  status: "invited" | "active";
  username: string | null;
  created_at: string;
};

/**
 * Usernames by user id. Profiles are readable by their owner only, so this
 * goes through the service-role function that returns the username and
 * nothing else. Any failure just means no name is shown.
 */
export async function loadUsernames(service: SupabaseClient, userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0 || typeof (service as { rpc?: unknown }).rpc !== "function") return new Map();
  try {
    const { data, error } = await service.rpc("get_publication_authors", { p_publisher_ids: ids });
    if (error || !Array.isArray(data)) return new Map();
    return new Map(
      (data as Array<{ user_id: string; username: string | null }>)
        .filter((row) => row.username)
        .map((row) => [row.user_id, row.username!]),
    );
  } catch {
    return new Map();
  }
}

export async function listMembers(service: SupabaseClient, publicationId: string, viewerRole: DeckRole | null) {
  const { data, error } = await service
    .from("deck_members")
    .select("user_id, role, status, created_at")
    .eq("publication_id", publicationId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as Array<Omit<DeckMember, "username">>).filter(
    // Pending invitations are the maintainers' business.
    (row) => row.status === "active" || viewerRole === "owner" || viewerRole === "maintainer",
  );
  const names = await loadUsernames(service, rows.map((row) => row.user_id));
  return rows
    .map((row) => ({ ...row, username: names.get(row.user_id) ?? null }))
    .sort((a, b) => (a.role === b.role ? 0 : a.role === "owner" ? -1 : 1));
}

/** Invite someone, by username, to maintain the deck. They become one when they accept. */
export async function inviteMaintainer(
  service: SupabaseClient,
  input: { publicationId: string; actorId: string; username: string },
): Promise<{ user_id: string; username: string }> {
  const username = input.username.trim().replace(/^@/, "");
  if (!username) throw new Error("Enter a username");
  const { data: profile } = await service
    .from("user_profiles")
    .select("user_id, username")
    // Case doesn't matter; `_` and `%` in a username are letters here, not wildcards.
    .ilike("username", username.replace(/[\\%_]/g, (ch) => `\\${ch}`))
    .maybeSingle();
  if (!profile) throw new Error(`Nobody is called @${username}`);

  const { data: existing } = await service
    .from("deck_members")
    .select("role, status")
    .eq("publication_id", input.publicationId)
    .eq("user_id", profile.user_id)
    .maybeSingle();
  if (existing?.status === "active") throw new Error(`@${profile.username} already helps keep this deck up`);
  if (!existing) {
    const { error } = await service.from("deck_members").insert({
      publication_id: input.publicationId,
      user_id: profile.user_id,
      role: "maintainer",
      status: "invited",
      invited_by: input.actorId,
    });
    if (error) throw new Error(error.message);
  }
  await notify(service, [
    {
      user_id: profile.user_id as string,
      kind: "member_invited",
      publication_id: input.publicationId,
      actor_id: input.actorId,
    },
  ]);
  return { user_id: profile.user_id as string, username: profile.username as string };
}

/** Accept or decline an invitation to maintain a deck. */
export async function answerInvitation(
  service: SupabaseClient,
  input: { publicationId: string; userId: string; accept: boolean },
): Promise<void> {
  const { data: invite } = await service
    .from("deck_members")
    .select("status, invited_by")
    .eq("publication_id", input.publicationId)
    .eq("user_id", input.userId)
    .maybeSingle();
  if (!invite || invite.status !== "invited") throw new Error("There is no invitation to answer");
  const match = service.from("deck_members");
  const { error } = input.accept
    ? await match.update({ status: "active" }).eq("publication_id", input.publicationId).eq("user_id", input.userId)
    : await match.delete().eq("publication_id", input.publicationId).eq("user_id", input.userId);
  if (error) throw new Error(error.message);
  if (input.accept && invite.invited_by) {
    await notify(service, [
      {
        user_id: invite.invited_by as string,
        kind: "member_joined",
        publication_id: input.publicationId,
        actor_id: input.userId,
      },
    ]);
  }
}

/**
 * Take someone off the deck's maintainers. The owner can remove anyone but
 * themself; a maintainer can only step down.
 */
export async function removeMember(
  service: SupabaseClient,
  input: { publicationId: string; actorId: string; actorRole: DeckRole | null; userId: string },
): Promise<void> {
  const { data: member } = await service
    .from("deck_members")
    .select("role")
    .eq("publication_id", input.publicationId)
    .eq("user_id", input.userId)
    .maybeSingle();
  if (!member) throw new Error("They don't maintain this deck");
  if (member.role === "owner") throw new Error("The owner can't be removed");
  if (input.actorRole !== "owner" && input.actorId !== input.userId) {
    throw new Error("Only the owner can remove a maintainer");
  }
  const { error } = await service
    .from("deck_members")
    .delete()
    .eq("publication_id", input.publicationId)
    .eq("user_id", input.userId);
  if (error) throw new Error(error.message);
}
