import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import {
  CARD_MODEL_NAME,
  DETAIL_LEVEL_OPTIONS,
  FOCUS_PRESET_OPTIONS,
  QUALITY_LEVEL_OPTIONS,
  TARGET_EXAM_OPTIONS,
  type DetailChoice,
  type QualityLevel,
  type TargetExam,
} from "@deephaus/shared";
import { Icon } from "@/components/ui/icon";
import { NativeSheet } from "@/components/ui/native-sheet";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { accountExamLabel, type CardTypeChoice, type CreateOptions } from "@/lib/create-options";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

const CARD_TYPE_OPTIONS: { value: CardTypeChoice; label: string }[] = [
  { value: "basic", label: "Front/Back" },
  { value: "cloze", label: "Fill-in" },
  { value: "both", label: "Both" },
];

type Props = {
  visible: boolean;
  onClose: () => void;
  options: CreateOptions;
  onChange: (options: CreateOptions) => void;
  /** The exam in Settings: null for none, undefined while unknown. */
  accountExam?: TargetExam | null;
};

/**
 * Card settings in a sheet, for composers without the native menu (Android,
 * iOS before 26). Same settings, names and order as the web's menu: Effort,
 * Detail, Focus, Card types, Exam, then Auto tags and Hints on blanks.
 */
export function CardOptionsSheet({ visible, onClose, options, onChange, accountExam }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <NativeSheet visible={visible} onClose={onClose} title="Card settings" detents={["large"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <CardOptionsFields
          options={options}
          onChange={onChange}
          exam={{ accountExam }}
          footnote="Your choices stay for next time."
        />
      </ScrollView>
    </NativeSheet>
  );
}

/**
 * The card settings themselves, for Create's sheet and Settings' New deck
 * defaults. Exam shows only when `exam` is given: new deck defaults leave it
 * to Settings.
 */
export function CardOptionsFields({
  options,
  onChange,
  exam,
  footnote,
}: {
  options: CreateOptions;
  onChange: (options: CreateOptions) => void;
  exam?: { accountExam?: TargetExam | null };
  footnote?: string;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const quality =
    QUALITY_LEVEL_OPTIONS.find((option) => option.value === options.qualityLevel) ??
    QUALITY_LEVEL_OPTIONS[1];
  const blanks = options.cardType !== "basic";

  return (
    <View style={styles.fields}>
      <View style={styles.section}>
        <Text style={styles.label}>Effort</Text>
        <SegmentedControl<QualityLevel>
          options={QUALITY_LEVEL_OPTIONS}
          value={options.qualityLevel}
          onChange={(qualityLevel) => onChange({ ...options, qualityLevel })}
          accessibilityLabel="Effort"
        />
        <Text style={styles.footnote}>
          {CARD_MODEL_NAME} · {quality.description}
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Detail</Text>
        <SegmentedControl<DetailChoice>
          options={DETAIL_LEVEL_OPTIONS}
          value={options.detailLevel}
          onChange={(detailLevel) => onChange({ ...options, detailLevel })}
          accessibilityLabel="Detail"
        />
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Focus</Text>
        <View style={styles.group}>
          {FOCUS_PRESET_OPTIONS.map((option, index) => {
            const active = option.value === options.focusPreset;
            return (
              <Pressable
                key={option.value}
                onPress={() => onChange({ ...options, focusPreset: option.value })}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.row,
                  index > 0 && styles.rowLine,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.rowText}>
                  <Text style={styles.rowLabel}>{option.label}</Text>
                  <Text style={styles.rowDescription}>{option.description}</Text>
                </View>
                {active ? <Icon name="check" size={17} color={colors.accent} /> : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Card types</Text>
        <SegmentedControl<CardTypeChoice>
          options={CARD_TYPE_OPTIONS}
          value={options.cardType}
          onChange={(cardType) => onChange({ ...options, cardType })}
          accessibilityLabel="Card types"
        />
      </View>

      {exam ? (
        <View style={styles.section}>
          <Text style={styles.label}>Exam</Text>
          <View style={styles.group}>
            {[
              {
                value: null,
                label: "From Settings",
                description: accountExamLabel(exam.accountExam) ?? "The exam chosen in Settings",
              },
              ...TARGET_EXAM_OPTIONS,
            ].map((option, index) => {
              const active = option.value === options.targetExam;
              return (
                <Pressable
                  key={option.value ?? "settings"}
                  onPress={() => onChange({ ...options, targetExam: option.value })}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.row,
                    index > 0 && styles.rowLine,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.rowText}>
                    <Text style={styles.rowLabel}>{option.label}</Text>
                    <Text style={styles.rowDescription}>{option.description}</Text>
                  </View>
                  {active ? <Icon name="check" size={17} color={colors.accent} /> : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View style={styles.group}>
        <View style={styles.row}>
          <Text style={[styles.rowLabel, styles.rowText]}>Auto tags</Text>
          <Switch
            value={options.autoTags}
            onValueChange={(autoTags) => onChange({ ...options, autoTags })}
            trackColor={{ true: colors.accent }}
            accessibilityLabel="Auto tags"
          />
        </View>
        <View style={[styles.row, styles.rowLine]}>
          <View style={styles.rowText}>
            <Text style={[styles.rowLabel, !blanks && styles.rowLabelOff]}>Hints on blanks</Text>
            {blanks ? null : (
              <Text style={styles.rowDescription}>Turn on Fill-in cards to use hints.</Text>
            )}
          </View>
          <Switch
            value={blanks && options.clozeHints}
            disabled={!blanks}
            onValueChange={(clozeHints) => onChange({ ...options, clozeHints })}
            trackColor={{ true: colors.accent }}
            accessibilityLabel="Hints on blanks"
          />
        </View>
        <View style={[styles.row, styles.rowLine]}>
          <View style={styles.rowText}>
            <Text style={[styles.rowLabel, !blanks && styles.rowLabelOff]}>One-by-one lists</Text>
            <Text style={styles.rowDescription}>
              {blanks
                ? "Lists and steps become one card whose blanks are revealed one at a time."
                : "Turn on Fill-in cards to use one-by-one lists."}
            </Text>
          </View>
          <Switch
            value={blanks && options.clozeOneByOne}
            disabled={!blanks}
            onValueChange={(clozeOneByOne) => onChange({ ...options, clozeOneByOne })}
            trackColor={{ true: colors.accent }}
            accessibilityLabel="One-by-one lists"
          />
        </View>
      </View>

      {footnote ? <Text style={styles.footnote}>{footnote}</Text> : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    content: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 32 },
    fields: { gap: 16 },
    section: { gap: 6 },
    label: {
      paddingLeft: 4,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: "500",
      color: colors.fgTertiary,
    },
    group: {
      borderRadius: radius.xl4,
      backgroundColor: colors.bgSurface,
      borderColor: colors.line,
      borderWidth: StyleSheet.hairlineWidth,
      overflow: "hidden",
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 52,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    rowLine: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
    rowText: { flex: 1, minWidth: 0 },
    rowLabel: { fontSize: 16, lineHeight: 21, color: colors.fgPrimary },
    rowLabelOff: { color: colors.fgTertiary },
    rowDescription: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    footnote: { paddingLeft: 4, fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    pressed: { opacity: 0.6 },
  });
}
