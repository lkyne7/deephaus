import type { InboxEntry } from "@deephaus/api-client";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  Alert,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { OfflineNotice } from "@/components/offline-notice";
import { ScreenHeader } from "@/components/ui/screen-header";
import { InboxRowsSkeleton } from "@/components/ui/skeleton-patterns";
import { api } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import {
  invitationAnswer,
  invitationAnswerLabel,
  isInvitationSettled,
  rememberInvitationAnswer,
} from "@/lib/inbox-invitations";
import { inboxDetail, inboxTitle } from "@/lib/shared-decks";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

function shortTime(iso: string): string {
  const then = new Date(iso);
  const minutes = Math.round((Date.now() - then.getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Where an inbox item leads on the phone. */
function openEntry(entry: InboxEntry) {
  if (entry.kind === "feedback_update") {
    const { feedback_id: item, idea_id: idea } = entry.data;
    if (typeof item === "string") router.push({ pathname: "/feedback", params: { item } });
    else router.push({ pathname: "/feedback", params: typeof idea === "string" ? { idea } : {} });
    return;
  }
  if (!entry.publication_id) return;
  if (entry.kind === "suggestion_received") {
    // Anchored on Community's list, so the page has a back button even when
    // Community hasn't been opened yet.
    router.push({ pathname: "/community/review/[publicationId]", params: { publicationId: entry.publication_id } }, { withAnchor: true });
  } else {
    router.push({ pathname: "/community/[publicationId]", params: { publicationId: entry.publication_id } }, { withAnchor: true });
  }
}

/**
 * The inbox, opened from Home's bell: suggestions to review, answers to the
 * user's own suggestions, mentions, deck updates, invitations and replies to
 * feedback.
 */
export default function InboxScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const online = useOnline();
  const [items, setItems] = useState<InboxEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    if (!online) {
      setLoading(false);
      return;
    }
    const id = ++requestId.current;
    try {
      const result = await api.listInbox();
      if (id !== requestId.current) return;
      setItems(result.items);
      setFailed(false);
    } catch {
      if (id === requestId.current) setFailed(true);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [online]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const unread = items.filter((item) => !item.read_at).length;
  const sections = useMemo(() => {
    const today = new Date().toDateString();
    const now = items.filter((item) => new Date(item.created_at).toDateString() === today);
    const earlier = items.filter((item) => new Date(item.created_at).toDateString() !== today);
    return [
      ...(now.length ? [{ title: "Today", data: now }] : []),
      ...(earlier.length ? [{ title: "Earlier", data: earlier }] : []),
    ];
  }, [items]);

  const markRead = (ids: string[] | "all") => {
    setItems((current) =>
      current.map((item) =>
        ids === "all" || ids.includes(item.id) ? { ...item, read_at: item.read_at ?? new Date().toISOString() } : item,
      ),
    );
    void api.markInboxRead(ids).catch(() => undefined);
  };

  const onPress = (entry: InboxEntry) => {
    haptics.selection();
    if (!entry.read_at) markRead([entry.id]);
    if (entry.kind !== "member_invited") openEntry(entry);
  };

  const answer = async (entry: InboxEntry, accept: boolean) => {
    if (!entry.publication_id) return;
    setBusyId(entry.id);
    try {
      await api.answerDeckInvitation(entry.publication_id, accept);
      haptics.success();
      if (!entry.read_at) markRead([entry.id]);
      // Remembered past this list: a reload brings the item back unanswered.
      rememberInvitationAnswer(entry.id, accept ? "accepted" : "declined");
      setItems((current) =>
        current.map((item) => (item.id === entry.id ? { ...item, data: { ...item.data, answered: accept ? "accepted" : "declined" } } : item)),
      );
    } catch (error) {
      if (isInvitationSettled(error)) {
        // Answered already (on the web, or before a reload): stop offering it.
        rememberInvitationAnswer(entry.id, "answered");
        setItems((current) => current.slice());
        return;
      }
      Alert.alert("Couldn't answer", error instanceof Error ? error.message : "Try again in a moment.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.root}>
      <ScreenHeader
        title="Inbox"
        backFallback="/home"
        actions={
          unread > 0
            ? [{ icon: "check", sfIcon: "checkmark.circle", label: "Mark all read", onPress: () => markRead("all") }]
            : []
        }
      />
      {!online ? (
        <View style={styles.pad}>
          <OfflineNotice feature="Your inbox" />
        </View>
      ) : loading ? (
        <View style={styles.skeleton}>
          <InboxRowsSkeleton />
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.id}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
          stickySectionHeadersEnabled={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={colors.accent}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{failed ? "Inbox isn't available" : "Nothing here yet"}</Text>
              <Text style={styles.emptyBody}>
                {failed
                  ? "Pull down to try again."
                  : "Suggestions, reviews and invitations for shared decks arrive here, and replies to feedback you send."}
              </Text>
            </View>
          }
          renderSectionHeader={({ section }) => <Text style={styles.sectionTitle}>{section.title.toUpperCase()}</Text>}
          renderItem={({ item, index, section }) => {
            const first = index === 0;
            const last = index === section.data.length - 1;
            const answered = item.kind === "member_invited" ? invitationAnswer(item) : null;
            return (
              <Pressable
                onPress={() => onPress(item)}
                accessibilityRole="button"
                accessibilityLabel={`${item.read_at ? "" : "Unread. "}${inboxTitle(item)}. ${inboxDetail(item)}`}
                style={({ pressed }) => [
                  styles.row,
                  first && styles.rowFirst,
                  last && styles.rowLast,
                  !first && styles.rowLine,
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.dot, item.read_at ? styles.dotOff : null]} />
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{item.kind === "feedback_update" ? "D" : (item.actor ?? "·").slice(0, 2).toUpperCase()}</Text>
                </View>
                <View style={styles.body}>
                  <Text style={[styles.title, item.read_at ? styles.titleRead : null]} numberOfLines={2}>
                    {inboxTitle(item)}
                  </Text>
                  {inboxDetail(item) ? (
                    <Text style={styles.detail} numberOfLines={2}>
                      {inboxDetail(item)}
                    </Text>
                  ) : null}
                  <Text style={styles.meta}>{shortTime(item.created_at)}</Text>
                  {item.kind === "member_invited" ? (
                    answered ? (
                      <Text style={styles.meta}>{invitationAnswerLabel(answered)}</Text>
                    ) : (
                      <View style={styles.answers}>
                        <Pressable
                          disabled={busyId === item.id}
                          onPress={() => void answer(item, true)}
                          style={({ pressed }) => [styles.answer, styles.answerPrimary, pressed && styles.pressed]}
                        >
                          <Text style={styles.answerPrimaryText}>Accept</Text>
                        </Pressable>
                        <Pressable
                          disabled={busyId === item.id}
                          onPress={() => void answer(item, false)}
                          style={({ pressed }) => [styles.answer, styles.answerQuiet, pressed && styles.pressed]}
                        >
                          <Text style={styles.answerQuietText}>Decline</Text>
                        </Pressable>
                      </View>
                    )
                  ) : null}
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    pad: { padding: 16 },
    // Matches the list's side padding, under the header.
    skeleton: { paddingHorizontal: 16 },
    content: { paddingHorizontal: 16, paddingBottom: 40 },
    sectionTitle: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6, fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
      paddingVertical: 11,
      paddingLeft: 10,
      paddingRight: 16,
      backgroundColor: colors.bgSurface,
    },
    rowFirst: { borderTopLeftRadius: 14, borderTopRightRadius: 14 },
    rowLast: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14 },
    rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    pressed: { opacity: 0.6 },
    dot: { width: 8, height: 8, marginTop: 11, borderRadius: 4, backgroundColor: colors.dueDot },
    dotOff: { backgroundColor: "transparent" },
    avatar: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.bgActive,
    },
    avatarText: { fontSize: 11, fontWeight: "600", color: colors.fgSecondary },
    body: { flex: 1, minWidth: 0, gap: 1 },
    title: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.fgPrimary },
    titleRead: { fontWeight: "400" },
    detail: { fontSize: 14, lineHeight: 19, color: colors.fgSecondary },
    meta: { fontSize: 13, lineHeight: 17, color: colors.fgTertiary },
    answers: { flexDirection: "row", gap: 8, marginTop: 8 },
    answer: { height: 32, paddingHorizontal: 14, borderRadius: 16, alignItems: "center", justifyContent: "center" },
    answerPrimary: { backgroundColor: colors.fgPrimary },
    answerPrimaryText: { fontSize: 14, fontWeight: "600", color: colors.bgCanvas },
    answerQuiet: { backgroundColor: colors.bgActive },
    answerQuietText: { fontSize: 14, fontWeight: "500", color: colors.fgPrimary },
    empty: { paddingTop: 48, paddingHorizontal: 24, alignItems: "center", gap: 6 },
    emptyTitle: { fontSize: 17, fontWeight: "600", color: colors.fgPrimary },
    emptyBody: { fontSize: 15, lineHeight: 20, color: colors.fgTertiary, textAlign: "center" },
  });
}
