import type { CardShareState, InboxEntry } from "@deephaus/api-client";
import { feedbackUpdateTitle } from "@deephaus/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { api } from "@/lib/api";
import { useOnline } from "@/lib/use-online";

const POLL_MS = 60_000;

/**
 * Unread inbox items, for the bell. Refreshed when the screen gains focus, when
 * the app comes back to the foreground, and every minute while it's open.
 * Zero while offline or when the server can't say.
 */
export function useUnreadCount(): { unread: number; refresh: () => void } {
  const online = useOnline();
  const [unread, setUnread] = useState(0);
  const focused = useRef(false);

  const refresh = useCallback(() => {
    if (!online) return;
    api
      .getUnreadCount()
      .then((result) => setUnread(result.unread ?? 0))
      .catch(() => undefined);
  }, [online]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      refresh();
      const timer = setInterval(refresh, POLL_MS);
      return () => {
        focused.current = false;
        clearInterval(timer);
      };
    }, [refresh]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && focused.current) refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  return { unread, refresh };
}

/** "99+" past 99; nothing for zero. */
export function badgeLabel(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > 99 ? "99+" : String(count);
}

function who(entry: InboxEntry) {
  return entry.actor ? `@${entry.actor}` : "Someone";
}

/** One line saying what happened, as on the web inbox. */
export function inboxTitle(entry: InboxEntry): string {
  switch (entry.kind) {
    case "suggestion_received":
      return entry.data.resubmitted ? `${who(entry)} sent a suggestion again` : `${who(entry)} suggested a change`;
    case "suggestion_accepted":
      return "Your suggestion was accepted";
    case "suggestion_rejected":
      return "Your suggestion wasn't accepted";
    case "changes_requested":
      return "Changes asked on your suggestion";
    case "deck_updated":
      return entry.data.fixed_flag ? "A card you flagged was fixed" : `${entry.deck_title ?? "A deck"} was updated`;
    case "member_invited":
      return entry.data.role === "learner" ? "You're invited to a deck" : "Invited to maintain a deck";
    case "member_joined":
      return entry.data.role === "learner" ? `${who(entry)} joined the deck` : `${who(entry)} joined as a maintainer`;
    case "feedback_update":
      return feedbackUpdateTitle(entry.data);
    case "mention":
      return `${who(entry)} mentioned you`;
    default:
      return entry.data.new_thread ? `${who(entry)} started a discussion` : `${who(entry)} replied`;
  }
}

/** The second line: what it's about, and where. */
export function inboxDetail(entry: InboxEntry): string {
  const what =
    typeof entry.data.note === "string"
      ? `"${entry.data.note}"`
      : typeof entry.data.excerpt === "string"
        ? `"${entry.data.excerpt}"`
        : typeof entry.data.question === "string"
          ? `"${entry.data.question}"`
          : entry.suggestion?.note
          ? `"${entry.suggestion.note}"`
          : entry.suggestion?.first
            ? `"${entry.suggestion.first}"`
            : null;
  return [what, entry.deck_title].filter(Boolean).join(" · ");
}

const cardShares = new Map<string, CardShareState>();

/**
 * The shared deck behind the card being studied, or null for a card that
 * isn't from one. Remembered per card for the session; nothing while offline.
 */
export function useCardShare(cardId: string | null): CardShareState | null {
  const online = useOnline();
  const [share, setShare] = useState<CardShareState | null>(cardId ? (cardShares.get(cardId) ?? null) : null);
  useEffect(() => {
    if (!cardId) {
      setShare(null);
      return;
    }
    const known = cardShares.get(cardId);
    if (known) {
      setShare(known);
      return;
    }
    setShare(null);
    if (!online) return;
    let live = true;
    api
      .getCardShare(cardId)
      .then((result) => {
        cardShares.set(cardId, result);
        if (live) setShare(result);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [cardId, online]);
  return share;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After "Suggest a fix" and a save: ask whether to send the edit to the deck's
 * maintainers. The edit reaches the server through sync, so the suggestion is
 * retried for a few seconds until the server sees it.
 */
export function offerSuggestion(publicationId: string, sourceCardId: string) {
  Alert.alert("Suggest this fix to the deck?", "Maintainers review it. Your card keeps your edit either way.", [
    { text: "Keep it mine", style: "cancel" },
    {
      text: "Suggest",
      onPress: async () => {
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            await api.sendSuggestion(publicationId, { items: [{ op: "edit", source_card_id: sourceCardId }] });
            Alert.alert("Suggestion sent", "You'll hear in your inbox when it's reviewed.");
            return;
          } catch (error) {
            lastError = error;
            await wait(1500);
          }
        }
        Alert.alert(
          "Couldn't send the suggestion",
          lastError instanceof Error ? lastError.message : "Try again from the deck's page.",
        );
      },
    },
  ]);
}
