import type { DeckShareState, SharedPendingEdit } from "@deephaus/api-client";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { CardDiff, cardQuestion } from "@/components/shared-deck/card-diff";
import { Button } from "@/components/ui/button";
import { NativeSheet } from "@/components/ui/native-sheet";
import { api } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

/**
 * On a shared deck's page: the edits only in the user's copy, with Suggest
 * (or Publish, for a maintainer), and the maintainers' Review entry.
 */
export function SharedDeckActions({ publicationId, deckId }: { publicationId: string; deckId: string | null }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const online = useOnline();
  const [share, setShare] = useState<DeckShareState | null>(null);
  const [open, setOpen] = useState(0);
  const [sheet, setSheet] = useState(false);

  const load = useCallback(async () => {
    if (!online || !deckId) return;
    try {
      const next = await api.getDeckShare(deckId);
      setShare(next);
      if (next.canPublish) {
        const { suggestions } = await api.listSuggestions(publicationId, "open");
        setOpen(suggestions.filter((s) => !s.mine).length);
      }
    } catch {
      setShare(null);
    }
  }, [online, deckId, publicationId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  if (!share?.publicationId) return null;
  const pending = share.pending ?? 0;
  return (
    <View style={styles.wrap}>
      {pending > 0 ? (
        <View style={styles.row}>
          <View style={styles.dot} />
          <Text style={styles.rowText}>
            <Text style={styles.strong}>{pending} {pending === 1 ? "edit is" : "edits are"}</Text> only in your copy
          </Text>
          <Button
            variant="primary"
            size="sm"
            pill
            label={share.canPublish ? "Publish" : "Suggest"}
            onPress={() => setSheet(true)}
          />
        </View>
      ) : null}
      {share.canPublish ? (
        <View style={styles.row}>
          <Text style={styles.rowText}>
            {open > 0 ? (
              <>
                <Text style={styles.strong}>{open}</Text> {open === 1 ? "suggestion" : "suggestions"} to review
              </>
            ) : (
              "No suggestions waiting"
            )}
          </Text>
          <Button
            variant="secondary"
            size="sm"
            pill
            label="Review"
            disabled={open === 0}
            onPress={() => router.push({ pathname: "/community/review/[publicationId]", params: { publicationId } })}
          />
        </View>
      ) : null}
      {sheet ? (
        <SuggestSheet
          publicationId={publicationId}
          publish={Boolean(share.canPublish)}
          onClose={() => setSheet(false)}
          onSent={() => {
            setSheet(false);
            void load();
          }}
        />
      ) : null}
    </View>
  );
}

function SuggestSheet({
  publicationId,
  publish,
  onClose,
  onSent,
}: {
  publicationId: string;
  publish: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [edits, setEdits] = useState<SharedPendingEdit[] | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      api
        .getPendingEdits(publicationId)
        .then((result) => setEdits(result.edits))
        .catch(() => setEdits([]));
    }, [publicationId]),
  );

  const chosen = (edits ?? []).filter((edit) => !skip.has(edit.source_card_id));
  const verb = publish ? "Publish" : "Suggest";

  const send = async () => {
    setBusy(true);
    try {
      const result = await api.sendSuggestion(publicationId, {
        publish,
        note: note.trim() || null,
        items: chosen.map((edit) => ({ op: "edit" as const, source_card_id: edit.source_card_id })),
      });
      haptics.success();
      onSent();
      Alert.alert(
        result.status === "accepted" ? "Published" : "Suggestion sent",
        result.status === "accepted"
          ? "Every copy gets your changes in a moment."
          : publish
            ? "This deck asks a second maintainer to review maintainers' changes."
            : "You'll hear in your inbox when it's reviewed.",
      );
    } catch (error) {
      Alert.alert(`Couldn't ${verb.toLowerCase()}`, error instanceof Error ? error.message : "Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <NativeSheet visible onClose={onClose} title={publish ? "Publish your changes" : "Suggest changes"} detents={["large"]}>
      <ScrollView contentContainerStyle={styles.sheet} keyboardDismissMode="interactive">
        <Text style={styles.hint}>
          {publish
            ? "Every copy of the deck gets these. You can undo them from the deck's history on the web."
            : "Maintainers review each change. Cards you switch off stay your own version."}
        </Text>
        {edits === null ? null : edits.length === 0 ? (
          <Text style={styles.hint}>None of your cards differ from the deck any more.</Text>
        ) : (
          edits.map((edit) => {
            const on = !skip.has(edit.source_card_id);
            return (
              <View key={edit.source_card_id} style={[styles.change, !on && styles.changeOff]}>
                <View style={styles.changeHead}>
                  <Text style={styles.changeTitle} numberOfLines={2}>
                    {cardQuestion(edit.local)}
                  </Text>
                  <Switch
                    value={on}
                    onValueChange={(value) =>
                      setSkip((current) => {
                        const next = new Set(current);
                        if (value) next.delete(edit.source_card_id);
                        else next.add(edit.source_card_id);
                        return next;
                      })
                    }
                    accessibilityLabel={`Include "${cardQuestion(edit.local)}"`}
                  />
                </View>
                <CardDiff before={edit.base} after={edit.local} />
              </View>
            );
          })
        )}
        {edits && edits.length > 0 ? (
          <>
            <TextInput
              style={styles.note}
              value={note}
              onChangeText={setNote}
              placeholder={publish ? "What changed (optional)" : "Note for the maintainers (optional)"}
              placeholderTextColor={colors.fgPlaceholder}
              multiline
              maxLength={1000}
            />
            <Button
              variant="primary"
              size="lg"
              pill
              fullWidth
              loading={busy}
              disabled={busy || chosen.length === 0}
              label={`${verb} ${chosen.length} ${chosen.length === 1 ? "change" : "changes"}`}
              onPress={() => void send()}
            />
          </>
        ) : null}
      </ScrollView>
    </NativeSheet>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrap: { gap: 10 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      minHeight: 52,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: 14,
      backgroundColor: colors.bgSurface,
    },
    dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.dueDot },
    rowText: { flex: 1, fontSize: 15, lineHeight: 20, color: colors.fgSecondary },
    strong: { fontWeight: "600", color: colors.fgPrimary },
    sheet: { gap: 14, padding: 16, paddingBottom: 40 },
    hint: { fontSize: 14, lineHeight: 19, color: colors.fgTertiary },
    change: { gap: 8 },
    changeOff: { opacity: 0.55 },
    changeHead: { flexDirection: "row", alignItems: "center", gap: 10 },
    changeTitle: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.fgPrimary },
    note: {
      minHeight: 72,
      padding: 12,
      borderRadius: 12,
      backgroundColor: colors.bgSurface,
      fontSize: 16,
      lineHeight: 21,
      color: colors.fgPrimary,
      textAlignVertical: "top",
    },
  });
}
