import type { SharedAiCheck, SharedSuggestion } from "@deephaus/api-client";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { OfflineNotice } from "@/components/offline-notice";
import { CardDiff, cardQuestion } from "@/components/shared-deck/card-diff";
import { Button } from "@/components/ui/button";
import { KeyboardScreen } from "@/components/ui/keyboard-screen";
import type { NativeMenuEntry } from "@/components/ui/menu-sheet";
import { ScreenHeader } from "@/components/ui/screen-header";
import { FormFieldsSkeleton } from "@/components/ui/skeleton-patterns";
import { api } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

const KIND_LABELS: Record<string, string> = {
  content_error: "Content error",
  adds_detail: "Adds detail",
  clearer_wording: "Clearer wording",
  typo: "Typo",
  duplicate: "Duplicate",
  other: "Change",
};

function title(suggestion: SharedSuggestion): string {
  if (suggestion.note) return suggestion.note;
  const first = suggestion.items[0];
  const what = first ? cardQuestion(first.proposed ?? first.base) : "";
  if (first?.op === "add") return `New card: ${what}`;
  if (first?.op === "remove") return `Remove "${what}"`;
  return suggestion.items.length > 1 ? `${suggestion.items.length} cards` : `Change "${what}"`;
}

/**
 * Review a shared deck's open suggestions one at a time: what each changes,
 * why, and Accept, Reject or Ask for changes. For the deck's maintainers.
 */
export default function ReviewSuggestionsScreen() {
  const { publicationId } = useLocalSearchParams<{ publicationId: string }>();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const online = useOnline();
  const [suggestions, setSuggestions] = useState<SharedSuggestion[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [checks, setChecks] = useState<Record<string, SharedAiCheck>>({});
  const [checking, setChecking] = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    if (!online || !publicationId) {
      setLoading(false);
      return;
    }
    try {
      const result = await api.listSuggestions(publicationId, "open");
      setSuggestions(result.suggestions.filter((s) => !s.mine));
    } catch (error) {
      Alert.alert("Suggestions aren't available", error instanceof Error ? error.message : "Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }, [online, publicationId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Past the end once the last one in the list has been dealt with.
  const position = Math.max(0, Math.min(index, suggestions.length - 1));
  const current = suggestions[position] ?? null;

  /** A note is for the author of the suggestion it was written under. */
  const show = (next: number) => {
    setNote("");
    setIndex(next);
  };

  const act = async (action: "accept" | "reject" | "request_changes") => {
    if (!current || !publicationId) return;
    setBusy(true);
    try {
      await api.actOnSuggestion(publicationId, current.id, { action, note: note.trim() || null });
      if (action === "accept") haptics.success();
      setNote("");
      setSuggestions((list) => list.filter((s) => s.id !== current.id));
    } catch (error) {
      Alert.alert("Couldn't update the suggestion", error instanceof Error ? error.message : "Try again.");
    } finally {
      setBusy(false);
    }
  };

  const check = current ? (checks[current.id] ?? current.ai_check ?? null) : null;

  const runCheck = async () => {
    if (!current || !publicationId) return;
    setChecking(true);
    try {
      const result = await api.checkSuggestionWithAi(publicationId, current.id);
      setChecks((all) => ({ ...all, [current.id]: result.check }));
    } catch (error) {
      Alert.alert("Couldn't check it", error instanceof Error ? error.message : "Try again in a moment.");
    } finally {
      setChecking(false);
    }
  };

  const menuItems: NativeMenuEntry[] = [
    ...(check
      ? []
      : [{ label: checking ? "Checking…" : "Check with AI", sfIcon: "sparkles" as const, disabled: checking, onPress: () => void runCheck() }]),
    { label: "Ask for changes", sfIcon: "arrow.uturn.backward", disabled: busy, onPress: () => void act("request_changes") },
  ];
  if (position > 0) menuItems.push({ label: "Previous", sfIcon: "chevron.left", onPress: () => show(position - 1) });
  if (position < suggestions.length - 1) {
    menuItems.push({ label: "Next", sfIcon: "chevron.right", onPress: () => show(position + 1) });
  }

  const confirmReject = () =>
    Alert.alert("Reject this suggestion?", "Its author is told, with your note if you wrote one.", [
      { text: "Cancel", style: "cancel" },
      { text: "Reject", style: "destructive", onPress: () => void act("reject") },
    ]);

  return (
    <View style={styles.root}>
      <ScreenHeader
        title={suggestions.length > 0 ? `${position + 1} of ${suggestions.length}` : "Suggestions"}
        backFallback="/community"
        actions={
          current
            ? [
                {
                  type: "menu" as const,
                  icon: "more" as const,
                  sfIcon: "ellipsis" as const,
                  label: "More",
                  items: menuItems,
                },
              ]
            : []
        }
      />
      {!online ? (
        <View style={styles.pad}>
          <OfflineNotice feature="Reviewing suggestions" />
        </View>
      ) : loading ? (
        <View style={styles.pad}>
          <FormFieldsSkeleton fields={2} />
        </View>
      ) : !current ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Nothing to review</Text>
          <Text style={styles.emptyBody}>New suggestions from learners show up here and in your inbox.</Text>
        </View>
      ) : (
        // Makes room for the keyboard, so the note and the buttons stay above it.
        <KeyboardScreen>
          <ScrollView ref={scrollRef} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
            <Text style={styles.kicker}>
              {KIND_LABELS[current.items[0]?.kind ?? "other"]}
              {current.items.length > 1 ? ` · ${current.items.length} cards` : ""}
            </Text>
            <Text style={styles.heading}>{title(current)}</Text>
            <Text style={styles.byline}>
              {current.author ? `@${current.author}` : "Someone"} ·{" "}
              {new Date(current.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
            </Text>
            {check ? (
              <View style={styles.check}>
                <Text style={styles.checkVerdict}>
                  AI check: {check.verdict === "looks_right" ? "looks right" : check.verdict === "likely_wrong" ? "probably wrong" : "worth a closer look"}
                </Text>
                <Text style={styles.checkSummary}>{check.summary}</Text>
              </View>
            ) : null}
            {current.items.map((item, itemIndex) => {
              const stale = item.op === "edit" && item.base_revision != null && item.current_revision !== item.base_revision;
              return (
                <View key={item.id} style={styles.item}>
                  {item.reason ? <Text style={styles.reason}>&ldquo;{item.reason}&rdquo;</Text> : null}
                  <CardDiff
                    before={item.op === "add" ? null : item.base}
                    after={item.op === "remove" ? null : item.proposed}
                    head={
                      stale ? (
                        <Text style={styles.stale}>The deck changed this card since. Accepting applies only what this suggestion changes.</Text>
                      ) : null
                    }
                  />
                  {item.source_url ? <Text style={styles.source}>Source: {item.source_url}</Text> : null}
                  {(check?.items[itemIndex]?.notes ?? []).map((text, noteIndex) => (
                    <Text key={noteIndex} style={styles.source}>
                      • {text}
                    </Text>
                  ))}
                </View>
              );
            })}
            <TextInput
              style={styles.note}
              value={note}
              onChangeText={setNote}
              placeholder="Note for the author (optional)"
              // The note is the last thing in the list: bring it into view
              // once the keyboard has taken its room.
              onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 300)}
              placeholderTextColor={colors.fgPlaceholder}
              multiline
              maxLength={1000}
            />
          </ScrollView>
          <View style={styles.dock}>
            <Text style={styles.dockNote}>Accepting publishes it to every copy.</Text>
            <View style={styles.buttons}>
              <Button label="Reject" variant="secondary" size="lg" pill disabled={busy} onPress={confirmReject} style={styles.grow} />
              <Button label="Accept" variant="primary" size="lg" pill loading={busy} disabled={busy} onPress={() => void act("accept")} style={styles.grow2} />
            </View>
          </View>
        </KeyboardScreen>
      )}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    pad: { padding: 16 },
    content: { padding: 20, gap: 14, paddingBottom: 32 },
    kicker: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    heading: { fontSize: 24, lineHeight: 30, fontWeight: "700", letterSpacing: -0.2, color: colors.fgPrimary },
    byline: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    item: { gap: 8 },
    reason: { fontSize: 16, lineHeight: 22, color: colors.fgSecondary },
    stale: { fontSize: 13, lineHeight: 18, color: colors.fgBrand },
    source: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    check: { gap: 4, padding: 14, borderRadius: 14, backgroundColor: colors.bgSurface },
    checkVerdict: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.fgPrimary },
    checkSummary: { fontSize: 15, lineHeight: 20, color: colors.fgSecondary },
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
    dock: {
      gap: 10,
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 34,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
      backgroundColor: colors.bgCanvas,
    },
    dockNote: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, textAlign: "center" },
    buttons: { flexDirection: "row", gap: 8 },
    grow: { flex: 1 },
    grow2: { flex: 2 },
    empty: { paddingTop: 48, paddingHorizontal: 24, alignItems: "center", gap: 6 },
    emptyTitle: { fontSize: 17, fontWeight: "600", color: colors.fgPrimary },
    emptyBody: { fontSize: 15, lineHeight: 20, color: colors.fgTertiary, textAlign: "center" },
  });
}
