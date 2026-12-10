import {
  isNewCardMove,
  MAX_NEW_CARD_MOVE,
  NEW_CARD_MOVE_LABELS,
  newCardMoveNotice,
  type NewCardMove,
} from "@deephaus/shared";
import { router } from "expo-router";
import { useMemo } from "react";
import { Alert, Platform, StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import type { ScreenHeaderAction, ScreenHeaderMenu } from "@/components/ui/screen-header";
import { haptics } from "@/lib/haptics";
import { offlineData } from "@/lib/offline-data";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

export type CardBatchAction = "suspend" | "unsuspend" | "delete" | NewCardMove;

/** Study first or Study last, then what it did, with Undo and a study session. */
async function moveInLine(move: NewCardMove, cardIds: string[], onUndone?: () => void): Promise<boolean> {
  if (cardIds.length > MAX_NEW_CARD_MOVE) {
    Alert.alert("Too many cards", `Choose up to ${MAX_NEW_CARD_MOVE.toLocaleString("en-US")} cards to move at once.`);
    return false;
  }
  haptics.medium();
  try {
    const result = await offlineData.moveNewCards(move, cardIds);
    const { message, study } = newCardMoveNotice(move, result);
    const undo = () => {
      offlineData
        .restoreCardOrder(result.previous)
        .then(() => onUndone?.())
        .catch((e: unknown) =>
          Alert.alert("Could not undo", e instanceof Error ? e.message : "Unknown error"),
        );
    };
    Alert.alert(NEW_CARD_MOVE_LABELS[move], message, [
      ...(study
        ? [
            {
              text: study.label,
              onPress: () =>
                router.push({
                  pathname: "/study/[deckId]",
                  params: {
                    deckId: study.deckId,
                    ...(study.newLimit != null ? { newLimit: String(study.newLimit) } : {}),
                  },
                }),
            },
          ]
        : []),
      ...(result.moved > 0 ? [{ text: "Undo", onPress: undo }] : []),
      { text: "OK", style: "cancel" as const },
    ]);
    return result.moved > 0;
  } catch (e) {
    Alert.alert("Could not change the order", e instanceof Error ? e.message : "Unknown error");
    return false;
  }
}

/**
 * Confirm deletes, then apply the action. Resolves true when cards changed;
 * `onUndone` runs if the person then takes a Study first or Study last back.
 */
export async function runCardBatchAction(
  action: CardBatchAction,
  cardIds: string[],
  onUndone?: () => void,
): Promise<boolean> {
  if (cardIds.length === 0) return false;
  if (isNewCardMove(action)) return moveInLine(action, cardIds, onUndone);
  if (action === "delete") {
    haptics.warning();
    const count = cardIds.length;
    const confirmed = await new Promise<boolean>((resolve) => {
      Alert.alert(
        count === 1 ? "Delete card?" : `Delete ${count} cards?`,
        "This can't be undone.",
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Delete", style: "destructive", onPress: () => resolve(true) },
        ],
      );
    });
    if (!confirmed) return false;
  }
  haptics.medium();
  try {
    await offlineData.browseBatch({ action, card_ids: cardIds });
    return true;
  } catch (e) {
    Alert.alert("Could not update cards", e instanceof Error ? e.message : "Unknown error");
    return false;
  }
}

/**
 * Header actions while cards are selected. On iOS the bulk actions live in a
 * header menu: anything pinned to the bottom of a screen (including a native
 * bottom toolbar) renders underneath the floating tab bar. Android shows them
 * in the inline CardBatchToolbar instead, so only the clear button is added.
 */
export function cardSelectionHeaderActions(
  count: number,
  onAction: (action: CardBatchAction) => void,
  onClear: () => void,
): Array<ScreenHeaderAction | ScreenHeaderMenu> {
  const clear: ScreenHeaderAction = {
    icon: "close",
    sfIcon: "xmark",
    label: "Clear selection",
    onPress: onClear,
  };
  if (Platform.OS !== "ios") return [clear];
  const cards = `${count} card${count === 1 ? "" : "s"}`;
  return [
    {
      type: "menu",
      icon: "more",
      sfIcon: "ellipsis",
      label: `Actions for ${cards}`,
      items: [
        {
          label: NEW_CARD_MOVE_LABELS.study_first,
          sfIcon: "arrow.up.to.line",
          onPress: () => onAction("study_first"),
        },
        {
          label: NEW_CARD_MOVE_LABELS.study_last,
          sfIcon: "arrow.down.to.line",
          onPress: () => onAction("study_last"),
        },
        { label: `Suspend ${cards}`, sfIcon: "pause.circle", onPress: () => onAction("suspend") },
        { label: `Unsuspend ${cards}`, sfIcon: "play.circle", onPress: () => onAction("unsuspend") },
        {
          label: `Delete ${cards}`,
          sfIcon: "trash",
          destructive: true,
          onPress: () => onAction("delete"),
        },
      ],
    },
    clear,
  ];
}

/** Inline bulk-action bar for Android; iOS uses cardSelectionHeaderActions. */
export function CardBatchToolbar({
  count,
  onAction,
}: {
  count: number;
  onAction: (action: CardBatchAction) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  if (count === 0 || Platform.OS === "ios") return null;

  return (
    <View style={styles.batchBar}>
      <Text style={styles.batchCount}>{count} selected</Text>
      <View style={styles.batchActions}>
        {(["study_first", "study_last"] as const).map((move) => (
          <Button
            key={move}
            variant="tertiary"
            size="sm"
            label={NEW_CARD_MOVE_LABELS[move]}
            onPress={() => onAction(move)}
          />
        ))}
        <Button variant="tertiary" size="sm" label="Suspend" onPress={() => onAction("suspend")} />
        <Button variant="tertiary" size="sm" label="Unsuspend" onPress={() => onAction("unsuspend")} />
        <Button
          variant="tertiary"
          size="sm"
          label="Delete"
          textStyle={styles.batchDelete}
          onPress={() => onAction("delete")}
        />
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    batchBar: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      marginHorizontal: 16,
      marginTop: 12,
      paddingLeft: 14,
      paddingRight: 4,
      paddingVertical: 4,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radius.xl3,
      backgroundColor: colors.bgSurface,
    },
    batchCount: {
      flexShrink: 1,
      fontSize: 13,
      fontWeight: "500",
      color: colors.fgPrimary,
    },
    batchActions: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "flex-end",
    },
    batchDelete: { color: colors.danger },
  });
}
