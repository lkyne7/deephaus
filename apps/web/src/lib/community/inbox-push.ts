import "server-only";

import { feedbackUpdateTitle } from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { vapidConfig } from "@/lib/notifications/config";
import { loadDevices } from "@/lib/notifications/prefs";
import { deliverReminder } from "@/lib/notifications/send";
import { loadUsernames } from "./members";
import type { NewNotification, NotificationKind } from "./notifications";

/** Kinds worth interrupting someone for; the rest wait in the inbox. */
const PUSHED: ReadonlySet<NotificationKind> = new Set([
  "suggestion_received",
  "suggestion_accepted",
  "suggestion_rejected",
  "changes_requested",
  "member_invited",
  "mention",
  "feedback_update",
]);

/** Everyone who voted for a finished idea hears about it in the inbox only; the people who asked are pushed. */
function isPushed(row: NewNotification): boolean {
  return PUSHED.has(row.kind) && (row.kind !== "feedback_update" || !!row.data?.feedback_id);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value.slice(0, 180) : null;
}

function message(row: NewNotification, deck: string, actor: string | null): { title: string; body: string } {
  const who = actor ? `@${actor}` : "Someone";
  switch (row.kind) {
    case "suggestion_received":
      return { title: `New suggestion for ${deck}`, body: `${who} suggested a change. Open your inbox to review it.` };
    case "suggestion_accepted":
      return { title: "Your suggestion was accepted", body: `It's now in ${deck}, for everyone who studies it.` };
    case "suggestion_rejected":
      return { title: "Your suggestion wasn't accepted", body: `${deck}: see the maintainer's note in your inbox.` };
    case "changes_requested":
      return { title: "Changes asked on your suggestion", body: `${who} asked for a change before accepting it in ${deck}.` };
    case "member_invited":
      return { title: `You're invited to ${deck}`, body: `${who} invited you. Accept or decline in your inbox.` };
    case "feedback_update":
      return {
        title: feedbackUpdateTitle(row.data ?? {}),
        body: text(row.data?.note) ?? text(row.data?.excerpt) ?? "Open your inbox to see it.",
      };
    default:
      return {
        title: `${who} mentioned you`,
        body: typeof row.data?.excerpt === "string" ? String(row.data.excerpt) : `In a discussion on ${deck}.`,
      };
  }
}

/**
 * Push inbox items to the browsers and desktop apps people turned reminders on
 * for, when their notification settings allow. Best effort: the inbox has
 * the item whatever happens here. The phone app registers no push token yet.
 */
export async function pushInboxItems(service: SupabaseClient, rows: NewNotification[]): Promise<void> {
  const wanted = rows.filter(isPushed);
  if (wanted.length === 0) return;
  const vapid = vapidConfig();

  const deckIds = [...new Set(wanted.map((row) => row.publication_id).filter((id): id is string => !!id))];
  const titles = new Map<string, string>();
  if (deckIds.length > 0) {
    const { data } = await service.from("deck_publications").select("id, title").in("id", deckIds);
    for (const deck of data ?? []) titles.set(deck.id as string, deck.title as string);
  }
  const names = await loadUsernames(service, wanted.map((row) => row.actor_id ?? ""));

  await Promise.all(
    wanted.map(async (row) => {
      try {
        const { data: prefs } = await service
          .from("notification_prefs")
          .select("enabled")
          .eq("user_id", row.user_id)
          .maybeSingle();
        if (prefs && prefs.enabled === false) return;
        const devices = (await loadDevices(service, row.user_id)).filter((device) => device.enabled);
        if (devices.length === 0) return;
        const deck = (row.publication_id && titles.get(row.publication_id)) || "a shared deck";
        const words = message(row, deck, row.actor_id ? (names.get(row.actor_id) ?? null) : null);
        const payload = { id: `inbox-${row.kind}-${row.suggestion_id ?? row.publication_id ?? row.data?.feedback_id ?? ""}`, ...words, path: "/inbox" };
        await Promise.all(devices.map((device) => deliverReminder(device, payload, vapid)));
      } catch (error) {
        console.warn("[community] could not push an inbox item", error instanceof Error ? error.message : error);
      }
    }),
  );
}
