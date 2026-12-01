import type { InboxEntry } from "@deephaus/api-client";

/** "answered" is an invitation the server says is settled, without saying which way. */
export type InvitationAnswer = "accepted" | "declined" | "answered";

/**
 * Invitations answered since the app opened, by inbox item. The server settles
 * the invitation but leaves its inbox item as it was, so a reloaded inbox would
 * offer Accept and Decline again.
 */
const answers = new Map<string, InvitationAnswer>();

export function rememberInvitationAnswer(entryId: string, answer: InvitationAnswer) {
  answers.set(entryId, answer);
}

/** How an invitation was answered, from the item itself or from this session. */
export function invitationAnswer(
  entry: Pick<InboxEntry, "id" | "data" | "invitation_open">,
): InvitationAnswer | null {
  const stored = entry.data.answered;
  if (stored === "accepted" || stored === "declined" || stored === "answered") return stored;
  const remembered = answers.get(entry.id);
  if (remembered) return remembered;
  // The server says the invitation is settled, without saying which way.
  return entry.invitation_open === false ? "answered" : null;
}

/** The server's reply to answering an invitation that is already settled. */
export function isInvitationSettled(error: unknown): boolean {
  return error instanceof Error && /no invitation to answer/i.test(error.message);
}

export function invitationAnswerLabel(answer: InvitationAnswer): string {
  return answer === "accepted" ? "Accepted" : answer === "declined" ? "Declined" : "Already answered";
}
