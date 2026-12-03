import { extractClozeOrdinals, occlusionCardGroups, parseImageOcclusionData } from "@deephaus/shared";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { clozeStepCount } from "@/lib/study/one-by-one";
import { StudyCardContent } from "@/components/study/study-card-content";
import { Button } from "@/components/ui/button";
import { NativeSheet } from "@/components/ui/native-sheet";

type PreviewCard = {
  type: string;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  /** Cloze cards: the preview reveals the first number's blanks one at a time, as study does. */
  one_by_one?: boolean;
};

/**
 * The card as study shows it, from the card page's Preview: the question
 * first, then Show answer reveals the back, as in a study session.
 */
export function CardPreviewSheet({
  visible,
  onClose,
  card,
}: {
  visible: boolean;
  onClose: () => void;
  card: PreviewCard;
}) {
  const { fontScale } = useWindowDimensions();
  const [revealed, setRevealed] = useState(false);
  /** One-by-one cards: blanks shown so far. */
  const [shown, setShown] = useState(0);
  // An image occlusion card previews as its first card, with that label asked;
  // a one-by-one cloze card as its first number, whose blanks it steps through.
  const previewCard = useMemo(() => {
    if (card.type === "cloze" && card.one_by_one) {
      return { ...card, cloze_ord: extractClozeOrdinals(card.cloze_text)[0] ?? null };
    }
    if (card.type !== "image-occlusion") return card;
    const data = parseImageOcclusionData(card.occlusion_data);
    const first = data ? occlusionCardGroups(data)[0]?.ord : undefined;
    return { ...card, cloze_ord: first ?? null };
  }, [card]);
  const stepTotal = useMemo(
    () =>
      card.type === "cloze" && card.one_by_one
        ? clozeStepCount(card.cloze_text, (previewCard as { cloze_ord?: number | null }).cloze_ord)
        : 0,
    [card.type, card.one_by_one, card.cloze_text, previewCard],
  );
  const stepping = stepTotal > 1 && !revealed;
  const shownBlanks = Math.min(shown, Math.max(0, stepTotal - 1));
  // Each opening, or a change to the card, starts on the question.
  useEffect(() => {
    if (visible) {
      setRevealed(false);
      setShown(0);
    }
  }, [visible, card.cloze_text, card.one_by_one]);

  const revealNext = () => {
    if (shownBlanks + 1 >= stepTotal) setRevealed(true);
    else setShown(shownBlanks + 1);
  };

  return (
    <NativeSheet visible={visible} onClose={onClose} title="Preview">
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          {visible ? (
            <Pressable onPress={stepping ? revealNext : undefined} disabled={!stepping} accessible={false}>
              <StudyCardContent
                card={previewCard}
                revealed={revealed}
                fontScale={fontScale}
                clozeRevealed={stepping ? shownBlanks : undefined}
              />
            </Pressable>
          ) : null}
        </ScrollView>
        <View style={styles.dock}>
          {stepping ? (
            <View style={styles.stepRow}>
              <View style={styles.stepMain}>
                <Button
                  variant="primary"
                  size="xl"
                  label={`Reveal next  ${shownBlanks + 1} of ${stepTotal}`}
                  fullWidth
                  onPress={revealNext}
                />
              </View>
              <Button variant="secondary" size="xl" label="Show all" onPress={() => setRevealed(true)} />
            </View>
          ) : revealed ? (
            <Button
              variant="secondary"
              size="xl"
              label="Show question only"
              fullWidth
              onPress={() => {
                setRevealed(false);
                setShown(0);
              }}
            />
          ) : (
            <Button
              variant="primary"
              size="xl"
              label="Show answer"
              fullWidth
              onPress={() => setRevealed(true)}
            />
          )}
        </View>
      </View>
    </NativeSheet>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: { paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 },
  dock: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  stepRow: { flexDirection: "row", gap: 8 },
  stepMain: { flex: 1 },
});
