import {
  feedbackKindLabel,
  feedbackStatusLabel,
  ideaStatusLabel,
  ideaTakesVotes,
  withIdeaVote,
  type FeatureIdea,
  type FeedbackItem,
  type FeedbackStatus,
} from "@deephaus/shared";
import { Image } from "expo-image";
import { Redirect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SendFeedbackSheet } from "@/components/feedback/send-feedback-sheet";
import { OfflineNotice } from "@/components/offline-notice";
import { BadgePill, type BadgeTone } from "@/components/ui/badge-pill";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { NativeSheet } from "@/components/ui/native-sheet";
import { ScreenHeader } from "@/components/ui/screen-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SurfaceRowsSkeleton } from "@/components/ui/skeleton-patterns";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { serverError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import { goBackOrReplace } from "@/lib/navigation";
import { posthog } from "@/lib/posthog";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

type Tab = "ideas" | "yours";
type Row = { type: "idea"; id: string; idea: FeatureIdea } | { type: "item"; id: string; item: FeedbackItem };

const TABS = [
  { value: "ideas", label: "Ideas" },
  { value: "yours", label: "Yours" },
] as const;

const STATUS_TONES: Record<FeedbackStatus, BadgeTone> = {
  open: "gray",
  planned: "orange",
  in_progress: "orange",
  done: "brand",
  closed: "gray",
};

function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function votesLabel(votes: number): string {
  return `${votes.toLocaleString()} ${votes === 1 ? "vote" : "votes"}`;
}

/**
 * Feedback: the ideas the team has made public, to vote on, and what this
 * person has sent with the team's replies. `item` and `idea` open on one row,
 * from the inbox.
 */
export default function FeedbackScreen() {
  const { user } = useAuth();
  // This screen lives outside the (app) group, so it needs its own auth guard.
  if (!user) return <Redirect href="/" />;
  return <Feedback />;
}

function Feedback() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const online = useOnline();
  const params = useLocalSearchParams<{ item?: string; idea?: string }>();
  const [tab, setTab] = useState<Tab>(params.item ? "yours" : "ideas");
  const [ideas, setIdeas] = useState<FeatureIdea[] | null>(null);
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [failed, setFailed] = useState({ ideas: false, yours: false });
  const [refreshing, setRefreshing] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  // Ideas whose vote is being saved: a second tap waits for the first.
  const saving = useRef(new Set<string>());
  const linked = useRef(params.item ?? params.idea ?? null);

  const loadIdeas = useCallback(async () => {
    try {
      const result = await api.listIdeas();
      setIdeas(result.ideas);
      setFailed((current) => ({ ...current, ideas: false }));
    } catch {
      setFailed((current) => ({ ...current, ideas: true }));
    }
  }, []);
  const loadItems = useCallback(async () => {
    try {
      const result = await api.listFeedback();
      setItems(result.items);
      setFailed((current) => ({ ...current, yours: false }));
    } catch {
      setFailed((current) => ({ ...current, yours: true }));
    }
  }, []);

  useEffect(() => {
    if (!online) return;
    void loadIdeas();
    void loadItems();
  }, [online, loadIdeas, loadItems]);

  const rows = useMemo<Row[] | null>(
    () =>
      tab === "ideas"
        ? (ideas?.map((idea) => ({ type: "idea", id: idea.id, idea })) ?? null)
        : (items?.map((item) => ({ type: "item", id: item.id, item })) ?? null),
    [tab, ideas, items],
  );

  // The row an inbox item asked for, once its list is here.
  useEffect(() => {
    if (!linked.current || !rows) return;
    if (rows.some((row) => row.id === linked.current)) setOpenId(linked.current);
    linked.current = null;
  }, [rows]);

  async function vote(idea: FeatureIdea) {
    if (saving.current.has(idea.id)) return;
    saving.current.add(idea.id);
    const next = !idea.voted;
    haptics.selection();
    // Rows keep their places while voting; the next load sorts them again.
    const apply = (voted: boolean) => setIdeas((current) => current && withIdeaVote(current, idea.id, voted));
    apply(next);
    try {
      await api.setIdeaVote(idea.id, next);
      posthog.capture("idea_vote_changed", { voted: next });
    } catch (error) {
      apply(!next);
      Alert.alert("Couldn't save your vote", serverError(error));
    } finally {
      saving.current.delete(idea.id);
    }
  }

  const open = rows?.find((row) => row.id === openId) ?? null;
  // Kept while the sheet slides away, so it doesn't empty first.
  const lastOpen = useRef<Row | null>(null);
  if (open) lastOpen.current = open;
  const shown = open ?? lastOpen.current;

  return (
    <View style={styles.root}>
      <ScreenHeader
        title="Feedback"
        backFallback="/home"
        actions={
          // A sheet on iOS, so it closes rather than going back.
          Platform.OS === "ios"
            ? [
                {
                  icon: "close",
                  sfIcon: "xmark",
                  label: "Close",
                  placement: "left",
                  onPress: () => goBackOrReplace("/home"),
                },
              ]
            : []
        }
      />
      <FlatList
        data={rows ?? []}
        keyExtractor={(row) => row.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.accent}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([loadIdeas(), loadItems()]);
              setRefreshing(false);
            }}
          />
        }
        ListHeaderComponent={
          <View style={styles.head}>
            <SegmentedControl options={TABS} value={tab} onChange={setTab} accessibilityLabel="Feedback sections" />
            <Button
              variant="primary"
              size="lg"
              pill
              fullWidth
              label="Send feedback"
              disabled={!online}
              onPress={() => setWriting(true)}
            />
          </View>
        }
        ListEmptyComponent={
          !online ? (
            <OfflineNotice feature="Feedback" />
          ) : failed[tab] ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>Couldn&apos;t load this</Text>
              <Text style={styles.emptyBody}>Pull down to try again.</Text>
            </View>
          ) : !rows ? (
            <SurfaceRowsSkeleton rows={4} lines={1} label="Loading feedback" />
          ) : tab === "ideas" ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>No ideas to vote on yet</Text>
              <Text style={styles.emptyBody}>
                Tell us what you&apos;d like Dekki to do. Ideas we&apos;re considering are listed here for everyone to
                vote on.
              </Text>
            </View>
          ) : (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>You haven&apos;t sent anything yet</Text>
              <Text style={styles.emptyBody}>
                Bug reports, requests and feedback you send are listed here with our replies.
              </Text>
            </View>
          )
        }
        renderItem={({ item: row, index }) => (
          <View
            style={[
              styles.row,
              index === 0 && styles.rowFirst,
              index === (rows?.length ?? 0) - 1 && styles.rowLast,
              index > 0 && styles.rowLine,
            ]}
          >
            {row.type === "idea" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${row.idea.voted ? "Remove your vote for" : "Vote for"} ${row.idea.title}. ${votesLabel(row.idea.votes)}`}
                accessibilityState={{ selected: row.idea.voted, disabled: !ideaTakesVotes(row.idea.status) }}
                disabled={!ideaTakesVotes(row.idea.status)}
                hitSlop={6}
                onPress={() => void vote(row.idea)}
                style={({ pressed }) => [
                  styles.vote,
                  row.idea.voted && styles.voteOn,
                  !ideaTakesVotes(row.idea.status) && styles.voteEnded,
                  pressed && styles.pressed,
                ]}
              >
                <Icon name="arrowUp" size={13} color={row.idea.voted ? colors.accentInk : colors.fgSecondary} />
                <Text style={[styles.voteText, row.idea.voted && styles.voteTextOn]}>
                  {row.idea.votes.toLocaleString()}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => setOpenId(row.id)}
              style={({ pressed }) => [styles.main, pressed && styles.pressed]}
            >
              <Text style={styles.title} numberOfLines={2}>
                {row.type === "idea" ? row.idea.title : row.item.message}
              </Text>
              <Text style={styles.meta}>
                {row.type === "idea"
                  ? ideaStatusLabel(row.idea.status)
                  : [
                      feedbackKindLabel(row.item.kind),
                      feedbackStatusLabel(row.item.status, row.item.kind),
                      row.item.reply ? "Replied" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
              </Text>
            </Pressable>
            <Icon name="arrowRightSmall" size={14} color={colors.fgQuaternary} />
          </View>
        )}
      />

      <NativeSheet
        visible={open !== null}
        onClose={() => setOpenId(null)}
        title={shown?.type === "item" ? feedbackKindLabel(shown.item.kind) : "Idea"}
      >
        <ScrollView contentContainerStyle={styles.detail}>
          {shown?.type === "idea" ? (
            <IdeaDetail idea={shown.idea} onVote={() => void vote(shown.idea)} />
          ) : shown ? (
            <ItemDetail item={shown.item} />
          ) : null}
        </ScrollView>
      </NativeSheet>

      <SendFeedbackSheet
        visible={writing}
        onClose={() => setWriting(false)}
        onSent={() => {
          setWriting(false);
          setTab("yours");
          void loadItems();
        }}
      />
    </View>
  );
}

function IdeaDetail({ idea, onVote }: { idea: FeatureIdea; onVote: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const open = ideaTakesVotes(idea.status);
  return (
    <>
      <Text style={styles.detailTitle}>{idea.title}</Text>
      <View style={styles.facts}>
        <BadgePill label={ideaStatusLabel(idea.status)} tone={STATUS_TONES[idea.status]} />
        <Text style={styles.meta}>{votesLabel(idea.votes)}</Text>
      </View>
      {idea.description ? (
        <Text style={styles.text} selectable>
          {idea.description}
        </Text>
      ) : null}
      {open ? (
        <Button
          variant={idea.voted ? "secondary" : "primary"}
          size="lg"
          pill
          fullWidth
          label={idea.voted ? "Remove vote" : "Vote"}
          onPress={onVote}
        />
      ) : null}
      <Text style={styles.note}>
        {!open
          ? "Voting has ended for this idea."
          : idea.voted
            ? "We'll tell you in your inbox when it's ready."
            : "Votes help us decide what to build next."}
      </Text>
    </>
  );
}

function ItemDetail({ item }: { item: FeedbackItem }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <>
      <View style={styles.facts}>
        <BadgePill label={feedbackStatusLabel(item.status, item.kind)} tone={STATUS_TONES[item.status]} />
        <Text style={styles.meta}>Sent {dateLabel(item.created_at)}</Text>
      </View>
      <Text style={styles.text} selectable>
        {item.message}
      </Text>
      {item.screenshots.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shots}>
          {item.screenshots.map((url, index) => (
            <Image
              key={url}
              source={{ uri: url }}
              style={styles.shot}
              contentFit="contain"
              accessibilityLabel={`Screenshot ${index + 1}`}
            />
          ))}
        </ScrollView>
      ) : null}
      {item.reply ? (
        <View style={styles.reply}>
          <Text style={styles.replyFrom}>
            Dekki team{item.replied_at ? ` · ${dateLabel(item.replied_at)}` : ""}
          </Text>
          <Text style={styles.text} selectable>
            {item.reply}
          </Text>
        </View>
      ) : null}
      {item.idea ? <Text style={styles.meta}>Part of the idea “{item.idea.title}”</Text> : null}
    </>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    content: { paddingHorizontal: 16, paddingBottom: 40 },
    head: { gap: 14, paddingTop: 8, paddingBottom: 18 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingLeft: 14,
      paddingRight: 14,
      backgroundColor: colors.bgSurface,
    },
    rowFirst: { borderTopLeftRadius: 14, borderTopRightRadius: 14 },
    rowLast: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14 },
    rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    pressed: { opacity: 0.6 },
    vote: {
      minWidth: 44,
      minHeight: 44,
      paddingHorizontal: 6,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.bgActive,
    },
    voteOn: { backgroundColor: colors.accentSoft },
    voteEnded: { opacity: 0.5 },
    voteText: { fontSize: 13, lineHeight: 17, fontWeight: "600", color: colors.fgSecondary },
    voteTextOn: { color: colors.accentInk },
    main: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 12 },
    title: { fontSize: 16, lineHeight: 21, color: colors.fgPrimary },
    meta: { fontSize: 14, lineHeight: 19, color: colors.fgTertiary },
    empty: { paddingTop: 32, paddingHorizontal: 24, alignItems: "center", gap: 6 },
    emptyTitle: { fontSize: 17, fontWeight: "600", color: colors.fgPrimary, textAlign: "center" },
    emptyBody: { fontSize: 15, lineHeight: 20, color: colors.fgTertiary, textAlign: "center" },
    detail: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 32, gap: 14 },
    detailTitle: { fontSize: 20, lineHeight: 26, fontWeight: "600", color: colors.fgPrimary },
    facts: { flexDirection: "row", alignItems: "center", gap: 10 },
    text: { fontSize: 16, lineHeight: 23, color: colors.fgPrimary },
    note: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, textAlign: "center" },
    shots: { gap: 10 },
    shot: { width: 150, height: 220, borderRadius: 12, backgroundColor: colors.bgActive },
    reply: { gap: 4, padding: 14, borderRadius: 14, backgroundColor: colors.bgSurface },
    replyFrom: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: colors.fgSecondary },
  });
}
