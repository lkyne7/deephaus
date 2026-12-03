import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import {
  SkeletonBar,
  SkeletonCircle,
  SkeletonGroup,
  SkeletonLine,
  SkeletonSurface,
} from "@/components/ui/skeleton";
import { radius } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * Page-shaped loading placeholders, each drawn to the measurements of the
 * screen it stands in for (padding, row heights, type sizes), so nothing
 * shifts when the real content replaces it. The web's twins live in
 * apps/web/src/components/ui/skeleton-patterns.tsx and the per-page
 * `*-skeleton.tsx` files.
 */

/** Widths that vary row to row, so a list of placeholders doesn't look stamped. */
const TITLE_WIDTHS = ["62%", "48%", "71%", "55%", "40%", "66%", "52%", "58%"] as const;
const META_WIDTHS = ["38%", "30%", "44%", "26%", "34%", "41%", "28%", "36%"] as const;

function pick<T>(list: readonly T[], index: number): T {
  return list[index % list.length];
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

type SurfaceTrailing = "study" | "more" | "rating" | "none";

/**
 * Rounded surface rows with a title and a muted line or two: the Decks,
 * Exams and Community lists.
 */
export function SurfaceRowsSkeleton({
  rows = 6,
  lines = 2,
  trailing = "none",
  label = "Loading",
  style,
}: {
  rows?: number;
  /** Lines under the title. */
  lines?: number;
  trailing?: SurfaceTrailing;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SkeletonGroup label={label} style={[styles.surfaceList, style]}>
      {Array.from({ length: rows }, (_, row) => (
        <SkeletonSurface key={row} hairline style={styles.surfaceRow}>
          <View style={styles.surfaceRowMain}>
            <SkeletonLine width={pick(TITLE_WIDTHS, row)} fontSize={16} lineHeight={22} />
            {Array.from({ length: lines }, (_, line) => (
              <SkeletonLine
                key={line}
                width={line === 0 ? pick(META_WIDTHS, row) : pick(META_WIDTHS, row + 3)}
                fontSize={13}
                lineHeight={18}
              />
            ))}
          </View>
          {trailing === "study" ? <SkeletonCircle size={38} /> : null}
          {/* The menu button's room, left empty: an icon placeholder reads as noise. */}
          {trailing === "more" ? <View style={styles.more} /> : null}
          {trailing === "rating" ? <SkeletonBar width={26} height={10} style={styles.rating} /> : null}
        </SkeletonSurface>
      ))}
    </SkeletonGroup>
  );
}

/**
 * Flat card rows divided by hairlines (question, answer, meta): Cards and the
 * deck page's sample cards.
 */
export function CardRowsSkeleton({
  rows = 6,
  label = "Loading cards",
  style,
}: {
  rows?: number;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <SkeletonGroup label={label} style={style}>
      {Array.from({ length: rows }, (_, row) => (
        <View key={row}>
          {row > 0 ? <View style={[styles.rule, { backgroundColor: colors.line }]} /> : null}
          <View style={styles.cardRow}>
            <SkeletonLine width={pick(TITLE_WIDTHS, row + 2)} fontSize={16} lineHeight={22} />
            <SkeletonLine
              width={pick(META_WIDTHS, row + 1)}
              fontSize={16}
              lineHeight={22}
              style={styles.cardAnswer}
            />
            <SkeletonLine width={64} fontSize={12} lineHeight={16} style={styles.cardMeta} />
          </View>
        </View>
      ))}
    </SkeletonGroup>
  );
}

/** Grouped rows with a small avatar: the inbox. */
export function InboxRowsSkeleton({ rows = 5 }: { rows?: number }) {
  const { colors } = useTheme();
  return (
    <SkeletonGroup label="Loading your inbox" style={styles.inbox}>
      <SkeletonLine width={64} fontSize={13} lineHeight={18} style={styles.inboxHeading} />
      {Array.from({ length: rows }, (_, row) => (
        <View
          key={row}
          style={[
            styles.inboxRow,
            { backgroundColor: colors.bgSurface },
            row === 0 && styles.inboxFirst,
            row === rows - 1 && styles.inboxLast,
            row > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
          ]}
        >
          <SkeletonCircle size={30} />
          <View style={styles.flex}>
            <SkeletonLine width={pick(TITLE_WIDTHS, row)} fontSize={15} lineHeight={20} />
            <SkeletonLine width={pick(META_WIDTHS, row + 2)} fontSize={14} lineHeight={19} />
            <SkeletonLine width={44} fontSize={13} lineHeight={17} />
          </View>
        </View>
      ))}
    </SkeletonGroup>
  );
}

/** Plain list rows with an icon and a title, for pickers and search results. */
export function PlainRowsSkeleton({
  rows = 5,
  label = "Loading",
  icon = true,
  style,
}: {
  rows?: number;
  label?: string;
  icon?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SkeletonGroup label={label} style={style}>
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={styles.plainRow}>
          {icon ? <SkeletonBar width={22} height={22} radius={6} /> : null}
          <View style={styles.flex}>
            <SkeletonLine width={pick(TITLE_WIDTHS, row + 1)} fontSize={15} lineHeight={20} />
            <SkeletonLine width={pick(META_WIDTHS, row)} fontSize={12} lineHeight={16} />
          </View>
        </View>
      ))}
    </SkeletonGroup>
  );
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

/** The welcome line, the Up next card and two rows under it. */
export function HomeOverviewSkeleton() {
  const { colors } = useTheme();
  return (
    <SkeletonGroup label="Loading your day" style={styles.home}>
      <View style={styles.homeWelcomeSpace}>
        <View style={styles.homeWelcome}>
          <SkeletonLine width={120} fontSize={14} lineHeight={22} />
          <SkeletonLine width="72%" fontSize={32} lineHeight={38} />
        </View>
      </View>
      <View style={styles.homeUpNext}>
        <View
          style={[
            styles.homeCard,
            { backgroundColor: colors.bgSurface, borderColor: colors.line },
          ]}
        >
          <SkeletonLine width={110} fontSize={13} lineHeight={18} />
          <View style={styles.homeHeading}>
            <SkeletonLine width="78%" fontSize={28} lineHeight={34} />
            <SkeletonLine width="52%" fontSize={15} lineHeight={20} />
          </View>
          <View style={styles.homeButtons}>
            <SkeletonBar height={50} radius={25} style={styles.flex} />
            <SkeletonBar width={128} height={50} radius={25} />
          </View>
        </View>
        <View style={styles.homeRows}>
          {[0, 1].map((row) => (
            <View
              key={row}
              style={[
                styles.homeRow,
                row > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
              ]}
            >
              <SkeletonCircle size={30} />
              <View style={styles.flex}>
                <SkeletonLine width={pick(TITLE_WIDTHS, row + 1)} fontSize={15} lineHeight={20} />
                <SkeletonLine width={pick(META_WIDTHS, row)} fontSize={13} lineHeight={17} />
              </View>
            </View>
          ))}
        </View>
      </View>
    </SkeletonGroup>
  );
}

// ---------------------------------------------------------------------------
// Detail pages
// ---------------------------------------------------------------------------

/** A deck page: name, meta, progress, forecast and a few cards. */
export function DeckPageSkeleton() {
  return (
    <SkeletonGroup label="Loading the deck" style={styles.deckPage}>
      <View style={styles.deckIntro}>
        <SkeletonLine width="64%" fontSize={28} lineHeight={34} />
        <SkeletonLine width="46%" fontSize={15} lineHeight={20} />
      </View>
      <View style={styles.section}>
        <SkeletonLine width={78} fontSize={17} lineHeight={22} style={styles.sectionTitle} />
        <SkeletonSurface hairline style={styles.groupPadded}>
          <SkeletonBar height={10} radius={5} />
          <View style={styles.legend}>
            <SkeletonLine width={84} fontSize={13} lineHeight={18} />
            <SkeletonLine width={56} fontSize={13} lineHeight={18} />
            <SkeletonLine width={92} fontSize={13} lineHeight={18} />
          </View>
        </SkeletonSurface>
      </View>
      <View style={styles.section}>
        <SkeletonLine width={104} fontSize={17} lineHeight={22} style={styles.sectionTitle} />
        <SkeletonSurface hairline style={styles.groupPadded}>
          <ForecastBarsSkeleton />
          <SkeletonLine width="70%" fontSize={13} lineHeight={18} />
        </SkeletonSurface>
      </View>
      <View style={styles.section}>
        <SkeletonLine width={52} fontSize={17} lineHeight={22} style={styles.sectionTitle} />
        <CardRowsSkeleton rows={3} label="Loading cards" style={styles.deckCards} />
      </View>
    </SkeletonGroup>
  );
}

const FORECAST_SHAPE = [
  18, 30, 24, 40, 22, 14, 34, 46, 28, 20, 12, 26, 38, 30, 18, 10, 22, 32, 16, 12, 24, 20, 8, 14,
  28, 18, 10, 16, 12, 8,
];

/** The deck page's 30 small bars, waiting for the forecast. */
export function ForecastBarsSkeleton({ height = 56 }: { height?: number }) {
  return (
    <View style={[styles.forecast, { height }]}>
      {FORECAST_SHAPE.map((bar, index) => (
        <View key={index} style={styles.forecastCol}>
          <SkeletonBar height={Math.round((bar / 46) * height)} radius={2} />
        </View>
      ))}
    </View>
  );
}

/** An exam page: the status card with its two big numbers, then the plan. */
export function ExamDetailSkeleton() {
  return (
    <SkeletonGroup label="Loading the exam" style={styles.exam}>
      <SkeletonSurface style={styles.examCard}>
        <View style={styles.examStatus}>
          <SkeletonBar width={72} height={22} radius={radius.pill} />
          <SkeletonLine width="48%" fontSize={13} lineHeight={18} />
        </View>
        <View style={styles.examHeadline}>
          {[0, 1].map((item) => (
            <View key={item} style={styles.flex}>
              <SkeletonLine width="62%" fontSize={34} lineHeight={40} />
              <SkeletonLine width="80%" fontSize={13} lineHeight={18} />
            </View>
          ))}
        </View>
        <SkeletonLine width={84} fontSize={13} lineHeight={18} />
      </SkeletonSurface>
      <SkeletonSurface style={styles.examCard}>
        <SkeletonLine width={120} fontSize={17} lineHeight={22} />
        {[0, 1, 2, 3].map((row) => (
          <View key={row} style={styles.examPlanRow}>
            <SkeletonLine width={pick(TITLE_WIDTHS, row + 4)} fontSize={15} lineHeight={20} style={styles.flex} />
            <SkeletonLine width={48} fontSize={13} lineHeight={18} />
          </View>
        ))}
      </SkeletonSurface>
    </SkeletonGroup>
  );
}

/** A Community deck: subject, title, description, byline, stats and samples. */
export function CommunityDeckSkeleton() {
  const { colors } = useTheme();
  return (
    <SkeletonGroup label="Loading the deck" style={styles.community}>
      <View style={styles.communityIntro}>
        <SkeletonLine width={80} fontSize={13} lineHeight={18} />
        <SkeletonLine width="74%" fontSize={28} lineHeight={34} />
        <View>
          <SkeletonLine width="100%" fontSize={16} lineHeight={23} />
          <SkeletonLine width="86%" fontSize={16} lineHeight={23} />
        </View>
        <View style={styles.byline}>
          <SkeletonCircle size={22} />
          <SkeletonLine width={130} fontSize={13} lineHeight={18} />
        </View>
      </View>
      <View style={[styles.communityStats, { borderColor: colors.lineStrong }]}>
        {[0, 1, 2].map((stat) => (
          <View key={stat} style={styles.flex}>
            <SkeletonLine width={44} fontSize={17} lineHeight={22} />
            <SkeletonLine width={60} fontSize={13} lineHeight={18} />
          </View>
        ))}
      </View>
      <View style={styles.communitySection}>
        <SkeletonLine width={96} fontSize={13} lineHeight={18} />
        <CardRowsSkeleton rows={3} label="Loading sample cards" />
      </View>
    </SkeletonGroup>
  );
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

/** Insights' stat tiles and the two distribution cards. */
export function AdvancedStatsSkeleton() {
  const { colors } = useTheme();
  return (
    <SkeletonGroup label="Loading your stats" style={styles.stats}>
      <SkeletonSurface style={styles.tileGrid}>
        {Array.from({ length: 8 }, (_, index) => (
          <View
            key={index}
            style={[
              styles.tile,
              index % 2 === 0 && { borderRightWidth: 1, borderRightColor: colors.line },
              index < 6 && { borderBottomWidth: 1, borderBottomColor: colors.line },
            ]}
          >
            <SkeletonLine width={pick(["48%", "60%", "40%", "54%"], index)} fontSize={24} lineHeight={30} />
            <SkeletonLine width={pick(["62%", "70%", "56%", "66%"], index + 1)} fontSize={12} lineHeight={16} />
          </View>
        ))}
      </SkeletonSurface>
      {[0, 1].map((block) => (
        <SkeletonSurface key={block} style={styles.statBlock}>
          <SkeletonLine width={block === 0 ? 132 : 116} fontSize={17} lineHeight={22} />
          <SkeletonLine width={150} fontSize={12} lineHeight={16} />
          <View style={styles.barList}>
            {[0, 1, 2, 3].map((bar) => (
              <View key={bar} style={styles.barRow}>
                <SkeletonLine width={40} fontSize={12} lineHeight={16} style={styles.barLabel} />
                <SkeletonBar height={8} radius={radius.pill} style={styles.flex} />
                <SkeletonLine width={48} fontSize={12} lineHeight={16} style={styles.barValue} />
              </View>
            ))}
          </View>
        </SkeletonSurface>
      ))}
    </SkeletonGroup>
  );
}

/** Leaderboard rows: rank, name, score. */
export function LeaderboardRowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <SkeletonGroup label="Loading the leaderboard" style={styles.leaderboard}>
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={styles.leaderRow}>
          <SkeletonLine width={12} fontSize={13} lineHeight={18} style={styles.leaderRank} />
          <SkeletonLine width={pick(TITLE_WIDTHS, row + 3)} fontSize={14} lineHeight={20} style={styles.flex} />
          <SkeletonLine width={36} fontSize={14} lineHeight={20} />
        </View>
      ))}
    </SkeletonGroup>
  );
}

// ---------------------------------------------------------------------------
// Study and editing
// ---------------------------------------------------------------------------

/** A flashcard face waiting for its content: the study screen and card editor. */
export function CardFaceSkeleton({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <SkeletonGroup label="Loading the card" style={[styles.cardFace, style]}>
      <SkeletonBar width="72%" height={26} radius={8} />
      <SkeletonBar width="48%" height={26} radius={8} />
    </SkeletonGroup>
  );
}

/** Labelled fields, for a form waiting for what it edits. */
export function FormFieldsSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <SkeletonGroup label="Loading" style={styles.form}>
      {Array.from({ length: fields }, (_, field) => (
        <View key={field} style={styles.formField}>
          <SkeletonLine width={field === 0 ? 64 : 56} fontSize={13} lineHeight={18} />
          <SkeletonBar height={field === 0 ? 120 : 96} radius={radius.xl3} />
        </View>
      ))}
    </SkeletonGroup>
  );
}

/** Paragraph lines, for a document or an answer on its way. */
export function ParagraphSkeleton({
  lines = 5,
  label = "Loading",
  style,
}: {
  lines?: number;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const widths = ["96%", "100%", "88%", "93%", "62%", "98%", "84%", "72%"] as const;
  return (
    <SkeletonGroup label={label} style={[styles.paragraph, style]}>
      {Array.from({ length: lines }, (_, line) => (
        <SkeletonLine
          key={line}
          width={line === lines - 1 ? "54%" : pick(widths, line)}
          fontSize={15}
          lineHeight={22}
        />
      ))}
    </SkeletonGroup>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },

  surfaceList: { gap: 10 },
  surfaceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
    paddingRight: 14,
  },
  surfaceRowMain: { flex: 1, minWidth: 0, gap: 3, paddingVertical: 13 },
  more: { width: 36 },
  rating: { alignSelf: "flex-start", marginTop: 17 },

  rule: { height: StyleSheet.hairlineWidth },
  cardRow: { paddingVertical: 12 },
  cardAnswer: { marginTop: 2 },
  cardMeta: { marginTop: 4 },

  inbox: { paddingTop: 0 },
  inboxHeading: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6, height: 42 },
  inboxRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 11,
    paddingLeft: 28,
    paddingRight: 16,
  },
  inboxFirst: { borderTopLeftRadius: 14, borderTopRightRadius: 14 },
  inboxLast: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14 },

  plainRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
  },

  home: { flex: 1, gap: 12 },
  homeWelcomeSpace: { flex: 1, justifyContent: "flex-end" },
  homeWelcome: { gap: 4, paddingHorizontal: 10, paddingTop: 16, paddingBottom: 6 },
  homeUpNext: { gap: 12 },
  homeCard: {
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 20,
    gap: 14,
  },
  homeHeading: { gap: 4 },
  homeButtons: { flexDirection: "row", gap: 10 },
  homeRows: { paddingHorizontal: 8 },
  homeRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 8 },

  deckPage: { gap: 12 },
  deckIntro: { gap: 2 },
  section: { gap: 8, marginTop: 12 },
  sectionTitle: { paddingHorizontal: 4 },
  groupPadded: { padding: 16, gap: 12 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 4 },
  deckCards: { paddingHorizontal: 4 },
  forecast: { flexDirection: "row", alignItems: "flex-end", gap: 2 },
  forecastCol: { flex: 1, justifyContent: "flex-end" },

  exam: { padding: 16, gap: 12 },
  examCard: { padding: 16, gap: 14 },
  examStatus: { flexDirection: "row", alignItems: "center", gap: 8 },
  examHeadline: { flexDirection: "row", gap: 16 },
  examPlanRow: { flexDirection: "row", alignItems: "center", gap: 12 },

  community: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24, gap: 18 },
  communityIntro: { gap: 8 },
  byline: { flexDirection: "row", alignItems: "center", gap: 6 },
  communityStats: {
    flexDirection: "row",
    gap: 12,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  communitySection: { gap: 10 },

  stats: { gap: 14 },
  tileGrid: { flexDirection: "row", flexWrap: "wrap", overflow: "hidden" },
  tile: { width: "50%", paddingVertical: 12, paddingHorizontal: 16 },
  statBlock: { padding: 16, gap: 4 },
  barList: { gap: 8, marginTop: 8 },
  barRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  barLabel: { width: 58 },
  barValue: { width: 78, alignItems: "flex-end" },

  leaderboard: { gap: 4 },
  leaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  leaderRank: { width: 22 },

  cardFace: { gap: 10, alignItems: "center", width: "100%" },
  form: { gap: 18 },
  formField: { gap: 8 },
  paragraph: { gap: 2 },
});
