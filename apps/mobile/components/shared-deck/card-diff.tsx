import type { SharedCardFields } from "@deephaus/api-client";
import { diffWords, plainText } from "@deephaus/shared";
import { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { serifFont } from "@/lib/fonts";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

const FIELDS = [
  { key: "front", label: "Front" },
  { key: "cloze_text", label: "Text" },
  { key: "back", label: "Back" },
  { key: "extra", label: "Extra" },
] as const;

/** A card's question, for titles. */
export function cardQuestion(card: SharedCardFields | null | undefined): string {
  if (!card) return "";
  return plainText(card.front) || plainText(card.cloze_text) || plainText(card.back) || "Untitled card";
}

/**
 * One card's change, field by field: removed words struck through, added
 * words tinted. An added card shows its fields; a removed one, its question.
 */
export function CardDiff({
  before,
  after,
  head,
}: {
  before: SharedCardFields | null;
  after: SharedCardFields | null;
  head?: ReactNode;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const rows: ReactNode[] = [];

  if (!after && before) {
    rows.push(
      <Text key="gone" style={[styles.text, styles.question, styles.del]}>
        {cardQuestion(before)}
      </Text>,
    );
  } else if (after) {
    for (const { key, label } of FIELDS) {
      const was = plainText(before?.[key]);
      const now = plainText(after[key]);
      if (!was && !now) continue;
      const changed = was !== now;
      const question = key === "front" || key === "cloze_text";
      if (!changed && !question) continue;
      rows.push(
        <View key={key} style={styles.field}>
          <Text style={styles.label}>
            {label.toUpperCase()}
            {!changed && before ? " · UNCHANGED" : ""}
          </Text>
          <Text style={[styles.text, question && styles.question]}>
            {before && changed
              ? diffWords(was, now).map((part, index) => (
                  <Text key={index} style={part.kind === "ins" ? styles.ins : part.kind === "del" ? styles.del : undefined}>
                    {part.text}
                  </Text>
                ))
              : now}
          </Text>
        </View>,
      );
    }
  }

  return (
    <View style={styles.card}>
      {head}
      {rows}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      gap: 12,
      padding: 16,
      borderRadius: 16,
      backgroundColor: colors.bgSurface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    field: { gap: 3 },
    label: { fontSize: 12, lineHeight: 16, color: colors.fgTertiary, letterSpacing: 0.2 },
    // Card text is the one place the phone uses the serif.
    text: { ...serifFont(), fontSize: 17, lineHeight: 25, color: colors.fgPrimary },
    question: { fontWeight: "500" },
    ins: { backgroundColor: colors.accentSoft, color: colors.accentInk },
    del: { color: colors.danger, textDecorationLine: "line-through" },
  });
}
