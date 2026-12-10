import type { ExamDetailDto } from "@deephaus/api-client";
import {
  cardCount,
  finishDuration,
  finishEstimate,
  newCardsForMinutes,
  readOnboardingAnswers,
} from "@deephaus/shared";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/button";
import { SkeletonGroup, SkeletonLine } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth-context";
import { formatExamDate, formatRecall } from "@/lib/exams";
import { serifFont } from "@/lib/fonts";
import { goBackOrReplace } from "@/lib/navigation";
import { onboardingExamFor } from "@/lib/onboarding-store";
import { offlineData } from "@/lib/offline-data";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type Grades = { again: number; hard: number; good: number; easy: number };

type PlanData = {
  /** Cards expected tomorrow in this deck; null when the finish data didn't load. */
  tomorrow: number | null;
  exam: ExamDetailDto | null;
};

/** The finish data and the exam can each be slow; the page shows what it has by then. */
const LOAD_TIMEOUT_MS = 6_000;

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), LOAD_TIMEOUT_MS)),
  ]);
}

async function loadPlan(deckId: string): Promise<PlanData> {
  const [finish, exam] = await Promise.all([
    withTimeout(offlineData.getStudyFinish(), null),
    withTimeout(
      onboardingExamFor(deckId).then((examId) => (examId ? offlineData.getExam(examId) : null)),
      null,
    ),
  ]);
  const deck = finish?.decks.find((candidate) => candidate.id === deckId);
  return { tomorrow: deck ? deck.tomorrow : null, exam };
}

/**
 * The end of the first session after setup: what was done, then the plan it
 * leads to (tomorrow, each day, and the exam's forecast when setup made one).
 * Keep going carries on past the first five. Only what is known is shown.
 */
export function FirstSessionPlan({
  deckId,
  grades,
  startedAt,
  remaining,
  onKeepGoing,
}: {
  deckId: string;
  grades: Grades;
  startedAt: number | null;
  /** Cards still ready today in this deck. */
  remaining: number;
  onKeepGoing: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { session } = useAuth();
  const answers = readOnboardingAnswers(session?.user);
  const [data, setData] = useState<PlanData | null>(null);
  const [endedAt] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    void loadPlan(deckId).then((next) => {
      if (!cancelled) setData(next);
    });
    return () => {
      cancelled = true;
    };
  }, [deckId]);

  const reviewed = grades.again + grades.hard + grades.good + grades.easy;
  const knew = grades.hard + grades.good + grades.easy;
  const took = startedAt ? finishDuration(endedAt - startedAt) : null;
  const summary = [
    took ? `${cardCount(reviewed)} in ${took}.` : `${cardCount(reviewed)} done.`,
    reviewed > 0 ? ` You knew ${knew} of them.` : "",
  ].join("");

  const exam = data?.exam ?? null;
  const rows: Array<{ key: string; title: string; detail: string; end: string; strong?: boolean }> = [];
  if (data && data.tomorrow != null) {
    rows.push({
      key: "tomorrow",
      title: "Tomorrow",
      detail: data.tomorrow > 0 ? "Reviews and new cards" : "Nothing due in this deck",
      end: data.tomorrow > 0 ? `${data.tomorrow} · ~${finishEstimate(data.tomorrow)}` : "0",
    });
  }
  if (answers) {
    rows.push({
      key: "daily",
      title: "Each day",
      detail: `Up to ${newCardsForMinutes(answers.daily_minutes)} new cards a day`,
      end: `${answers.daily_minutes} min`,
    });
  }
  if (exam) {
    rows.push({
      key: "exam",
      title: exam.exam.name,
      detail: `${formatExamDate(exam.exam)} · target ${formatRecall(exam.exam.target_recall)}`,
      end: `${formatRecall(exam.plan.projected.recall_at_exam)} expected`,
      strong: true,
    });
  }

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.hero}>
          <Text style={styles.badge}>First session done</Text>
          <Text style={styles.title}>Here's your plan</Text>
          <Text style={styles.summary}>{summary}</Text>
        </View>
        {data ? (
          rows.length > 0 ? (
            <View style={styles.group}>
              {rows.map((row, index) => (
                <View key={row.key} style={[styles.row, index > 0 && styles.rowDivider]}>
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {row.title}
                    </Text>
                    <Text style={styles.rowDetail}>{row.detail}</Text>
                  </View>
                  <Text style={[styles.rowEnd, row.strong && styles.rowEndStrong]}>{row.end}</Text>
                </View>
              ))}
            </View>
          ) : null
        ) : (
          <View style={[styles.group, styles.loading]}>
            <SkeletonGroup>
              <SkeletonLine width="60%" />
              <SkeletonLine width="45%" />
              <SkeletonLine width="55%" />
            </SkeletonGroup>
          </View>
        )}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <Button
          variant="primary"
          size="xl"
          pill
          fullWidth
          label="Go to Home"
          onPress={() => goBackOrReplace("/home")}
        />
        {remaining > 0 ? (
          <Button
            variant="tertiary"
            size="lg"
            fullWidth
            label={`Keep going: ${remaining.toLocaleString("en-US")} more`}
            onPress={onKeepGoing}
          />
        ) : null}
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1 },
    scroll: { paddingHorizontal: 16, paddingTop: 36, paddingBottom: 24, gap: 26 },
    hero: { alignItems: "center", gap: 8, paddingHorizontal: 8 },
    badge: {
      fontSize: 13,
      fontWeight: "600",
      color: colors.success,
      backgroundColor: colors.gradeGoodBg,
      borderRadius: 999,
      overflow: "hidden",
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    title: {
      ...serifFont(),
      fontSize: 34,
      lineHeight: 40,
      color: colors.fgPrimary,
      textAlign: "center",
    },
    summary: { fontSize: 15, lineHeight: 21, color: colors.fgSecondary, textAlign: "center" },
    group: { backgroundColor: colors.bgSurface, borderRadius: radius.xl2, overflow: "hidden" },
    loading: { padding: 16 },
    row: {
      minHeight: 56,
      paddingHorizontal: 16,
      paddingVertical: 8,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
    },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    rowText: { flex: 1 },
    rowTitle: { fontSize: 17, lineHeight: 22, color: colors.fgPrimary },
    rowDetail: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    rowEnd: { fontSize: 17, color: colors.fgSecondary, fontVariant: ["tabular-nums"] },
    rowEndStrong: { fontWeight: "600", color: colors.fgBrand },
    footer: { paddingHorizontal: 20, paddingTop: 8, gap: 8 },
  });
}
