import type { SupabaseClient } from "@supabase/supabase-js";
import { notify } from "./notifications";
import type { DeckRole } from "./roles";

export type DeckMember = {
  user_id: string;
  role: "owner" | "maintainer" | "learner";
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

const ROLE_ORDER: Record<DeckMember["role"], number> = { owner: 0, maintainer: 1, learner: 2 };

export async function listMembers(service: SupabaseClient, publicationId: string, viewerRole: DeckRole | null) {
  const { data, error } = await service
    .from("deck_members")
    .select("user_id, role, status, created_at")
    .eq("publication_id", publicationId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  const maintainerView = viewerRole === "owner" || viewerRole === "maintainer";
  const rows = ((data ?? []) as Array<Omit<DeckMember, "username">>).filter(
    // Invitations and invited learners are the maintainers' business.
    (row) => maintainerView || (row.status === "active" && row.role !== "learner"),
  );
  const names = await loadUsernames(service, rows.map((row) => row.user_id));
  return rows
    .map((row) => ({ ...row, username: names.get(row.user_id) ?? null }))
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
}

/**
 * Invite someone, by username, to maintain the deck, or to learn from it (for
 * a private deck). They take the role when they accept.
 */
export async function inviteMaintainer(
  service: SupabaseClient,
  input: { publicationId: string; actorId: string; username: string; role?: "maintainer" | "learner" },
): Promise<{ user_id: string; username: string }> {
  const role = input.role ?? "maintainer";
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
  if (existing?.role === "owner") throw new Error("That's the deck's owner");
  if (existing?.status === "active" && (existing.role === "maintainer" || role === "learner")) {
    throw new Error(`@${profile.username} already has access`);
  }
  if (existing) {
    // A learner invited to maintain, or a pending invitation for another role.
    const { error } = await service
      .from("deck_members")
      .update({ role, status: "invited", invited_by: input.actorId })
      .eq("publication_id", input.publicationId)
      .eq("user_id", profile.user_id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await service.from("deck_members").insert({
      publication_id: input.publicationId,
      user_id: profile.user_id,
      role,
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
      data: { role },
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
    .select("status, role, invited_by")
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
        // So the inbox says what they joined as.
        data: { role: invite.role },
      },
    ]);
  }
}

/**
 * Take someone off the deck. The owner can remove anyone but themself;
 * maintainers can remove invited learners and step down themselves.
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
  const self = input.actorId === input.userId;
  const maintainerRemovesLearner = input.actorRole === "maintainer" && member.role === "learner";
  if (input.actorRole !== "owner" && !self && !maintainerRemovesLearner) {
    throw new Error("Only the owner can remove a maintainer");
  }
  const { error } = await service
    .from("deck_members")
    .delete()
    .eq("publication_id", input.publicationId)
    .eq("user_id", input.userId);
  if (error) throw new Error(error.message);
}
