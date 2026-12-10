import type { BrowseCardRow } from "@deephaus/api-client";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeInDown } from "react-native-reanimated";
import { CardPreviewText } from "@/components/create/card-preview-text";
import { MakingRing } from "@/components/home/up-next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { taskPhaseLabel, type BackgroundTask } from "@/lib/background-tasks-context";
import type { CreateRun } from "@/lib/create-runs";
import { haptics } from "@/lib/haptics";
import { loadJobCards } from "@/lib/job-cards";
import { openDeck } from "@/lib/sections";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

const PREVIEW_CARDS = 3;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** A Create message as the page draws it. `caption` labels a run sent elsewhere. */
export type CreateThreadItem = CreateRun & { caption?: string };

/**
 * One message on Create, like a turn in Claude's chat: what you sent on the
 * right, and under it, on the page, the cards being made, then what they came
 * to, with the first few cards and a way to check or study them.
 */
export function CreateRunView({
  item,
  task,
  animate,
  onRetry,
  onDismiss,
}: {
  item: CreateThreadItem;
  /** The live background task, while it's still in the task list. */
  task: BackgroundTask | undefined;
  /** A message just sent rises from the composer; older ones are already here. */
  animate: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const status = task?.status ?? item.result?.status;
  const cardsAdded = task?.cardsAdded ?? item.result?.cardsAdded ?? 0;
  const jobId = task?.jobId ?? item.result?.jobId;
  const error = task?.error ?? item.result?.error;
  const canRetry = Boolean(item.text || item.file);

  return (
    <View style={styles.turn}>
      {item.text || item.file ? (
        <Animated.View
          entering={animate ? FadeInDown.duration(320).springify().damping(20) : undefined}
          style={styles.sent}
        >
          {item.file ? (
            <View style={styles.file}>
              <Icon name="document" size={16} color={colors.fgSecondary} />
              <Text style={styles.fileName} numberOfLines={1}>
                {item.file.name}
              </Text>
            </View>
          ) : null}
          {item.text ? (
            <Text style={styles.sentText} numberOfLines={12}>
              {item.text}
            </Text>
          ) : null}
        </Animated.View>
      ) : item.caption ? (
        <Text style={styles.caption}>{item.caption}</Text>
      ) : null}

      <Animated.View entering={animate ? FadeIn.duration(260).delay(180) : undefined}>
        {status === "running" && task ? (
          <View
            style={styles.status}
            accessible
            accessibilityLabel={`Making cards. ${taskPhaseLabel(task)}`}
            accessibilityLiveRegion="polite"
          >
            <MakingRing progress={task.progress} />
            <View style={styles.statusText}>
              <Text style={styles.statusTitle}>Making cards</Text>
              <Text style={styles.statusDetail} numberOfLines={1}>
                {taskPhaseLabel(task)}
              </Text>
            </View>
          </View>
        ) : status === "failed" ? (
          <View style={styles.block}>
            <View style={styles.status}>
              <View style={[styles.mark, { backgroundColor: colors.dangerSoft }]}>
                <Icon name="warning" size={15} color={colors.danger} />
              </View>
              <View style={styles.statusText}>
                <Text style={styles.statusTitle}>Couldn't make cards</Text>
                <Text style={styles.statusDetail} numberOfLines={3}>
                  {error ?? "Something went wrong"}
                </Text>
              </View>
            </View>
            <View style={styles.actions}>
              {canRetry ? (
                <Button size="sm" variant="secondary" label="Try again" onPress={onRetry} />
              ) : null}
              <Button size="sm" variant="tertiary" label="Dismiss" onPress={onDismiss} />
            </View>
          </View>
        ) : status === "ready" ? (
          <ReadyBlock
            deckId={item.deckId}
            deckTitle={item.deckTitle}
            jobId={jobId}
            cardsAdded={cardsAdded}
          />
        ) : !status && (item.text || item.file) ? (
          // Sent, and the deck or upload is still being set up.
          <View style={styles.status}>
            <ActivityIndicator color={colors.accent} />
            <ShimmerText style={styles.statusDetail}>Starting…</ShimmerText>
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

/** What a finished run made: a line, its first cards, and what to do next. */
export function ReadyBlock({
  deckId,
  deckTitle,
  jobId,
  cardsAdded,
}: {
  deckId: string;
  deckTitle: string;
  jobId: string | undefined;
  cardsAdded: number;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [cards, setCards] = useState<BrowseCardRow[] | null>(null);

  useEffect(() => {
    if (!jobId || cardsAdded <= 0) return;
    let live = true;
    // The cards sync down a moment after the run ends; look again once.
    const load = (again: boolean) =>
      loadJobCards(deckId, jobId, PREVIEW_CARDS)
        .then(({ cards: found }) => {
          if (!live) return;
          if (found.length === 0 && again) setTimeout(() => load(false), 1500);
          else setCards(found);
        })
        .catch(() => live && setCards([]));
    void load(true);
    return () => {
      live = false;
    };
  }, [deckId, jobId, cardsAdded]);

  if (cardsAdded <= 0) {
    return (
      <View style={styles.block}>
        <Text style={styles.reply}>
          No new cards this time. Everything in it may already be in {deckTitle}, or there wasn't
          enough to make cards from. Try more text, or a narrower topic.
        </Text>
      </View>
    );
  }

  const openReview = () => {
    haptics.light();
    // A run from a chat saved without its job: the deck shows its newest cards first.
    if (!jobId) {
      openDeck(deckId);
      return;
    }
    router.push({
      pathname: "/create/review",
      params: { deck: deckId, job: jobId, name: deckTitle },
    });
  };

  return (
    <View style={styles.block}>
      <Text style={styles.reply}>
        Made {plural(cardsAdded, "card")} in <Text style={styles.replyStrong}>{deckTitle}</Text>.
      </Text>
      {cards && cards.length > 0 ? (
        <Animated.View entering={FadeIn.duration(220)} style={styles.previews}>
          {cards.map((card, index) => (
            <Pressable
              key={card.id}
              onPress={() => router.push(`/create/card/${card.id}`)}
              accessibilityRole="button"
              accessibilityHint="Opens the card"
              style={({ pressed }) => [
                styles.preview,
                index > 0 && styles.previewDivider,
                pressed && styles.pressed,
              ]}
            >
              <CardPreviewText
                text={card.type === "basic" ? card.front : card.cloze_text}
                lines={2}
                style={styles.previewFront}
              />
              {card.type === "basic" && card.back ? (
                <CardPreviewText text={card.back} lines={1} style={styles.previewBack} />
              ) : null}
            </Pressable>
          ))}
          {cardsAdded > cards.length ? (
            <Pressable
              onPress={openReview}
              accessibilityRole="button"
              style={({ pressed }) => [styles.preview, styles.previewDivider, pressed && styles.pressed]}
            >
              <Text style={styles.more}>See all {cardsAdded}</Text>
            </Pressable>
          ) : null}
        </Animated.View>
      ) : null}
      <View style={styles.actions}>
        <Button
          size="sm"
          label="Study now"
          leadingIcon="play"
          onPress={() => router.push({ pathname: "/study/[deckId]", params: { deckId } })}
        />
        <Button size="sm" variant="secondary" label="Check cards" onPress={openReview} />
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    turn: { gap: 14 },
    sent: {
      alignSelf: "flex-end",
      maxWidth: "84%",
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 20,
      backgroundColor: colors.bgSunken,
    },
    sentText: { fontSize: 16, lineHeight: 22, color: colors.fgPrimary },
    file: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingVertical: 2,
    },
    fileName: { flexShrink: 1, fontSize: 14, lineHeight: 19, color: colors.fgSecondary },
    caption: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    block: { gap: 12 },
    status: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 36 },
    statusText: { flex: 1, minWidth: 0 },
    statusTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.fgPrimary },
    statusDetail: { fontSize: 14, lineHeight: 19, color: colors.fgTertiary },
    mark: {
      width: 30,
      height: 30,
      borderRadius: radius.pill,
      alignItems: "center",
      justifyContent: "center",
    },
    reply: { fontSize: 16, lineHeight: 23, color: colors.fgPrimary },
    replyStrong: { fontWeight: "600" },
    previews: {
      borderRadius: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      backgroundColor: colors.bgSurface,
      overflow: "hidden",
    },
    preview: { gap: 3, paddingHorizontal: 14, paddingVertical: 11 },
    previewDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    previewFront: { fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    previewBack: { fontSize: 14, lineHeight: 19, color: colors.fgTertiary },
    more: { fontSize: 14, lineHeight: 19, color: colors.accentInk, fontWeight: "500" },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    pressed: { opacity: 0.6 },
  });
}
