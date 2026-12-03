import {
  DEFAULT_REVIEW_ORDER,
  parsePartialReviewOrder,
  QUIZLET_EXPORT_NOTE,
  quizletLeftOutSummary,
  quizletReadyLabel,
  resolveReviewOrder,
  type ReviewOrderSettings,
} from "@deephaus/shared";
import type { QuizletExportResponse } from "@deephaus/api-client";
import * as LegacyFileSystem from "expo-file-system/legacy";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { RetentionSlider } from "@/components/retention-slider";
import { ReviewOrderControls } from "@/components/review-order-controls";
import { Button } from "@/components/ui/button";
import { SkeletonBar, SkeletonGroup, SkeletonLine } from "@/components/ui/skeleton";
import { Icon } from "@/components/ui/icon";
import { Field } from "@/components/ui/input";
import type { NativeMenuEntry, NativeMenuItem } from "@/components/ui/menu-sheet";
import { NativeSheet } from "@/components/ui/native-sheet";
import { TextPromptModal } from "@/components/ui/text-prompt-modal";
import { useRequireConnection } from "@/hooks/use-require-connection";
import { api } from "@/lib/api";
import { useBackgroundTasks } from "@/lib/background-tasks-context";
import { serverError } from "@/lib/friendly-error";
import { clampRetentionPct, NEW_CARDS_PER_DAY_MAX, RECOMMENDED_RETENTION_PCT } from "@/lib/study/retention";
import { haptics } from "@/lib/haptics";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { openDeck, openDeckCards, openSection } from "@/lib/sections";

/** FSRS-7 weights have 34 entries; anything else stored on a deck is an older (FSRS-6) preset. */
const FSRS7_WEIGHT_COUNT = 34;

export type DeckActionsDeck = {
  id: string;
  title: string;
  cardCount?: number;
  isPublished?: boolean;
  /** Added from Community: someone else's deck, so it can't be published. */
  isCommunity?: boolean;
  /** Set where the screen knows it; the Pause / Resume action is offered only then. */
  paused?: boolean;
};

export type DeckActionKey =
  | "open"
  | "study"
  | "create"
  | "browse"
  | "exam"
  | "rename"
  | "settings"
  | "pause"
  | "duplicate"
  | "publish"
  | "export"
  | "quizlet"
  | "delete";

type DeckAction = NativeMenuItem & { key: DeckActionKey };

type Options = {
  omit?: DeckActionKey[];
  onRenamed?: (deck: DeckActionsDeck, name: string) => void;
  onDuplicated?: (deck: { id: string; name: string }) => void;
  onDeleted?: (deckId: string) => void;
  onPublishedChange?: (deck: DeckActionsDeck, published: boolean) => void;
  onPausedChange?: (deck: DeckActionsDeck, paused: boolean) => void;
  /** After the settings sheet saves, so a screen showing them can reload. */
  onSettingsSaved?: (deck: DeckActionsDeck) => void;
};

/**
 * Deck lifecycle actions shared across Home, Decks and Create. `entriesFor`
 * feeds a native menu; `sheets` holds the two real forms (rename, settings)
 * and must be rendered by the screen.
 */
export function useDeckActions({
  omit = [],
  onRenamed,
  onDuplicated,
  onDeleted,
  onPublishedChange,
  onPausedChange,
  onSettingsSaved,
}: Options = {}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { startAnkiExport } = useBackgroundTasks();
  // These all change the deck on the server; offline, say so up front.
  const requireConnection = useRequireConnection("Changing a deck needs a connection.");
  const [busy, setBusy] = useState<DeckActionKey | null>(null);
  const [renaming, setRenaming] = useState<DeckActionsDeck | null>(null);
  const [deckReviewOrder, setDeckReviewOrder] = useState<ReviewOrderSettings>(DEFAULT_REVIEW_ORDER);
  const [settingsDeck, setSettingsDeck] = useState<DeckActionsDeck | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [useGlobalFsrs, setUseGlobalFsrs] = useState(true);
  const [deckRetentionPct, setDeckRetentionPct] = useState(RECOMMENDED_RETENTION_PCT);
  const [deckNewPerDay, setDeckNewPerDay] = useState("10");
  const [globalFsrs, setGlobalFsrs] = useState<{ retentionPct: number; newPerDay: number } | null>(
    null,
  );
  /** Which FSRS weights schedule the deck, as the web Study settings panel shows it. */
  const [fsrsWeights, setFsrsWeights] = useState<{
    /** Weights stored on the deck at all (FSRS-7 or an older FSRS-6 preset). */
    presetLength: number;
    hasOptimized: boolean;
  }>({ presetLength: 0, hasOptimized: false });
  const [clearingPreset, setClearingPreset] = useState(false);

  async function runRename(deck: DeckActionsDeck, nextName: string) {
    const next = nextName.trim();
    if (!next || next === deck.title || !requireConnection()) return;
    setBusy("rename");
    try {
      const updated = await api.updateDeck(deck.id, { deck_name: next, name: next });
      onRenamed?.(deck, updated.deck_name || updated.name);
    } catch (e) {
      Alert.alert("Rename failed", serverError(e));
    } finally {
      setBusy(null);
    }
  }

  async function shareQuizletExport(result: QuizletExportResponse) {
    try {
      // A plain local name: the file URL must not need escaping.
      const slug = result.deckName.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "deck";
      const uri = `${LegacyFileSystem.cacheDirectory}${slug}-quizlet.txt`;
      await LegacyFileSystem.writeAsStringAsync(uri, result.text);
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert("Can't share", "Sharing isn't available on this device.");
        return;
      }
      await Sharing.shareAsync(uri, {
        mimeType: "text/plain",
        UTI: "public.plain-text",
        dialogTitle: "Export for Quizlet",
      });
    } catch (e) {
      Alert.alert("Export failed", e instanceof Error ? e.message : "Unknown error");
    }
  }

  /**
   * Quizlet imports pasted text on its website, so the phone hands the cards
   * over as a .txt file (Copy, AirDrop, Files…) to paste there.
   */
  async function exportQuizlet(deck: DeckActionsDeck) {
    setBusy("quizlet");
    try {
      const result = await api.getQuizletExport(deck.id);
      if (result.rows === 0) {
        Alert.alert("Nothing to export", `${quizletReadyLabel(result)} ${QUIZLET_EXPORT_NOTE}`);
        return;
      }
      const leftOut = quizletLeftOutSummary(result);
      Alert.alert(
        "Export for Quizlet",
        [
          `${quizletReadyLabel(result)} On quizlet.com, create a set, choose Import and paste them in, keeping Tab and New line.`,
          leftOut,
          QUIZLET_EXPORT_NOTE,
        ]
          .filter(Boolean)
          .join("\n\n"),
        [
          { text: "Cancel", style: "cancel" },
          { text: "Share", onPress: () => void shareQuizletExport(result) },
        ],
      );
    } catch (e) {
      Alert.alert("Export failed", e instanceof Error ? e.message : "Unknown error");
    } finally {
      setBusy(null);
    }
  }

  function openSettings(deck: DeckActionsDeck) {
    if (!requireConnection()) return;
    setSettingsDeck(deck);
    setSettingsLoading(true);
    setSettingsError(null);
    void (async () => {
      try {
        const [project, globals] = await Promise.all([
          api.getDeck(deck.id),
          api.getFsrsSettings(),
        ]);
        const settings = (project.settings ?? {}) as {
          desiredRetention?: number;
          newCardsPerDay?: number;
          useGlobalFsrsSettings?: boolean;
          fsrsParams?: unknown;
        };
        // The deck's own review options over the study defaults.
        setDeckReviewOrder(
          resolveReviewOrder(
            parsePartialReviewOrder(project.settings),
            { ...DEFAULT_REVIEW_ORDER, ...parsePartialReviewOrder(globals.reviewOrder) },
            false,
          ),
        );
        setGlobalFsrs({
          retentionPct: Math.round(globals.desiredRetention * 100),
          newPerDay: globals.newCardsPerDay,
        });
        setFsrsWeights({
          presetLength: Array.isArray(settings.fsrsParams) ? settings.fsrsParams.length : 0,
          hasOptimized: Boolean(globals.hasOptimizedParams),
        });
        setUseGlobalFsrs(Boolean(settings.useGlobalFsrsSettings));
        setDeckRetentionPct(
          clampRetentionPct((settings.desiredRetention ?? globals.desiredRetention) * 100),
        );
        setDeckNewPerDay(String(settings.newCardsPerDay ?? globals.newCardsPerDay));
      } catch (e) {
        setSettingsError(serverError(e));
      } finally {
        setSettingsLoading(false);
      }
    })();
  }

  async function saveSettings() {
    if (!settingsDeck || !requireConnection()) return;
    const retention = clampRetentionPct(deckRetentionPct);
    const newPerDay = Math.max(0, Math.min(NEW_CARDS_PER_DAY_MAX, Number(deckNewPerDay) || 0));
    setBusy("settings");
    try {
      await api.updateDeck(settingsDeck.id, {
        settings: useGlobalFsrs
          ? { useGlobalFsrsSettings: true }
          : {
              useGlobalFsrsSettings: false,
              desiredRetention: retention / 100,
              newCardsPerDay: newPerDay,
              ...deckReviewOrder,
            },
      });
      haptics.success();
      onSettingsSaved?.(settingsDeck);
      setSettingsDeck(null);
    } catch (e) {
      Alert.alert("Save failed", serverError(e));
    } finally {
      setBusy(null);
    }
  }

  /** Drops weights an Anki import stored on the deck; saved straight away, as on the web. */
  function confirmClearPreset() {
    const deck = settingsDeck;
    if (!deck || !requireConnection()) return;
    Alert.alert(
      "Clear deck preset?",
      "This deck will be scheduled with your own FSRS weights instead of the ones it was imported with.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: () => {
            setClearingPreset(true);
            void api
              .updateDeck(deck.id, { settings: { clearFsrsParams: true } })
              .then(() => {
                haptics.success();
                setFsrsWeights((current) => ({ ...current, presetLength: 0 }));
                onSettingsSaved?.(deck);
              })
              .catch((e: unknown) =>
                Alert.alert("Couldn’t clear the preset", serverError(e)),
              )
              .finally(() => setClearingPreset(false));
          },
        },
      ],
    );
  }

  async function duplicate(deck: DeckActionsDeck) {
    if (!requireConnection()) return;
    setBusy("duplicate");
    try {
      const copy = await api.duplicateDeck(deck.id);
      const name = copy.deck_name || copy.name;
      onDuplicated?.({ id: copy.id, name });
      Alert.alert("Duplicated", `Created “${name}”.`);
    } catch (e) {
      Alert.alert("Duplicate failed", serverError(e));
    } finally {
      setBusy(null);
    }
  }

  /** A paused deck keeps its cards but drops out of today's totals and the combined review. */
  async function togglePaused(deck: DeckActionsDeck) {
    if (!requireConnection()) return;
    const next = !deck.paused;
    setBusy("pause");
    try {
      await api.updateDeck(deck.id, { settings: { paused: next } });
      haptics.selection();
      onPausedChange?.(deck, next);
    } catch (e) {
      Alert.alert(
        next ? "Could not pause deck" : "Could not resume deck",
        serverError(e),
      );
    } finally {
      setBusy(null);
    }
  }

  async function togglePublished(deck: DeckActionsDeck) {
    if (!requireConnection()) return;
    setBusy("publish");
    try {
      if (deck.isPublished) {
        await api.unpublishDeck(deck.id);
        onPublishedChange?.(deck, false);
        Alert.alert("Unpublished", "Deck is no longer on the community.");
      } else {
        await api.publishDeck({ project_id: deck.id });
        onPublishedChange?.(deck, true);
        Alert.alert("Published", "Deck is now on the community.");
      }
    } catch (e) {
      Alert.alert("Publish failed", serverError(e));
    } finally {
      setBusy(null);
    }
  }

  function confirmDelete(deck: DeckActionsDeck) {
    if (!requireConnection()) return;
    haptics.warning();
    Alert.alert(
      "Delete deck?",
      deck.isPublished
        ? `“${deck.title}” will be permanently deleted, including its Community listing. This cannot be undone.`
        : `“${deck.title}” and all of its cards will be permanently deleted. This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusy("delete");
              try {
                await api.deleteDeck(deck.id);
                onDeleted?.(deck.id);
              } catch (e) {
                Alert.alert("Delete failed", serverError(e));
              } finally {
                setBusy(null);
              }
            })();
          },
        },
      ],
    );
  }

  function entriesFor(deck: DeckActionsDeck): NativeMenuEntry[] {
    const hidden = new Set(omit);
    // Leaving out "export" leaves out both exports.
    if (hidden.has("export")) hidden.add("quizlet");
    const empty = (deck.cardCount ?? 0) <= 0;
    const locked = busy != null;
    const group = (items: DeckAction[]) => ({
      items: items.filter((item) => !hidden.has(item.key)),
    });

    const groups = [
      group([
        {
          key: "open",
          label: "Open deck",
          sfIcon: "folder",
          onPress: () => openDeck(deck.id),
        },
        {
          key: "study",
          label: "Study",
          sfIcon: "book",
          disabled: empty,
          onPress: () => router.push(`/study/${deck.id}`),
        },
        {
          key: "create",
          label: "Add cards",
          sfIcon: "plus.circle",
          onPress: () =>
            openSection("create", { deck: deck.id, deckName: deck.title }),
        },
        {
          key: "browse",
          label: "Browse cards",
          sfIcon: "square.stack.3d.up",
          onPress: () => openDeckCards(deck.id),
        },
        {
          key: "exam",
          label: "Add exam",
          sfIcon: "calendar.badge.plus",
          disabled: empty,
          // The new exam opens with this deck already chosen.
          // Anchored on the Exams list, so there is a back button from any area.
          onPress: () =>
            router.push({ pathname: "/exams/create", params: { deck: deck.id } }, { withAnchor: true }),
        },
      ]),
      group([
        {
          key: "rename",
          label: "Rename",
          sfIcon: "pencil",
          disabled: locked,
          onPress: () => {
            if (requireConnection()) setRenaming(deck);
          },
        },
        {
          key: "settings",
          label: "Study settings",
          sfIcon: "slider.horizontal.3",
          disabled: locked,
          onPress: () => openSettings(deck),
        },
        ...(deck.paused == null
          ? []
          : [
              {
                key: "pause" as const,
                label: deck.paused ? "Resume deck" : "Pause deck",
                sfIcon: (deck.paused ? "play.circle" : "pause.circle") as NativeMenuItem["sfIcon"],
                disabled: locked,
                onPress: () => void togglePaused(deck),
              },
            ]),
        {
          key: "duplicate",
          label: "Duplicate",
          sfIcon: "doc.on.doc",
          disabled: locked,
          onPress: () => void duplicate(deck),
        },
      ]),
      group([
        ...(deck.isCommunity
          ? []
          : [
              {
                key: "publish" as const,
                label: deck.isPublished ? "Unpublish from Community" : "Publish to Community",
                sfIcon: "globe" as NativeMenuItem["sfIcon"],
                disabled: locked || (empty && !deck.isPublished),
                onPress: () => void togglePublished(deck),
              },
            ]),
        {
          key: "export",
          label: "Export .apkg",
          sfIcon: "square.and.arrow.down",
          disabled: empty,
          // Packaged in the background (streamed for large decks); the share
          // sheet opens once the file has downloaded.
          onPress: () => startAnkiExport(deck.id, deck.title),
        },
        {
          key: "quizlet",
          label: "Export for Quizlet",
          sfIcon: "doc.plaintext",
          disabled: empty || locked,
          onPress: () => void exportQuizlet(deck),
        },
      ]),
      group([
        {
          key: "delete",
          label: "Delete deck",
          sfIcon: "trash",
          destructive: true,
          disabled: locked,
          onPress: () => confirmDelete(deck),
        },
      ]),
    ];
    return groups.filter((entry) => entry.items.length > 0);
  }

  const saving = busy === "settings";
  const sheets = (
    <>
      <TextPromptModal
        visible={renaming != null}
        title="Rename deck"
        placeholder="Deck name"
        initialValue={renaming?.title ?? ""}
        onSubmit={(value) => {
          if (renaming) void runRename(renaming, value);
        }}
        onClose={() => setRenaming(null)}
      />
      <NativeSheet
        visible={settingsDeck != null}
        onClose={() => setSettingsDeck(null)}
        title="Study settings"
        detents={[{ height: 420 }, "large"]}
        dismissDisabled={saving}
        trailing={
          <Button
            size="md"
            variant="brand"
            label="Save"
            loading={saving}
            disabled={settingsLoading || settingsError != null}
            onPress={() => void saveSettings()}
          />
        }
        leading={
          <Button
            variant="secondary"
            size="md"
            iconOnly
            leadingIcon="close"
            label="Cancel"
            disabled={saving}
            onPress={() => setSettingsDeck(null)}
          />
        }
      >
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <Text style={styles.deckName} numberOfLines={1}>
            {settingsDeck?.title}
          </Text>
          {settingsLoading ? (
            <SkeletonGroup label="Loading deck settings" style={{ gap: 10 }}>
              {[3, 2].map((rows, group) => (
                <View key={group} style={styles.group}>
                  {Array.from({ length: rows }, (_, row) => (
                    <View key={row} style={[styles.row, row > 0 && styles.rowLine]}>
                      <SkeletonLine
                        width={(["46%", "38%", "52%"] as const)[row]}
                        fontSize={15}
                        lineHeight={20}
                        style={{ flex: 1 }}
                      />
                      <SkeletonBar width={row === 0 ? 51 : 64} height={row === 0 ? 31 : 12} radius={row === 0 ? 16 : 6} />
                    </View>
                  ))}
                </View>
              ))}
            </SkeletonGroup>
          ) : settingsError ? (
            <Text style={styles.error}>{settingsError}</Text>
          ) : (
            <>
            <View style={styles.group}>
              <View style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text style={styles.rowTitle}>Use global defaults</Text>
                  {globalFsrs ? (
                    <Text style={styles.rowHint}>
                      {globalFsrs.retentionPct}% retention · {globalFsrs.newPerDay} new/day
                    </Text>
                  ) : null}
                </View>
                <Switch
                  value={useGlobalFsrs}
                  onValueChange={(next) => {
                    haptics.selection();
                    setUseGlobalFsrs(next);
                  }}
                  trackColor={{ true: colors.accent }}
                />
              </View>
              {useGlobalFsrs ? null : (
                <>
                  <RetentionSlider
                    value={deckRetentionPct}
                    onChange={setDeckRetentionPct}
                    style={styles.rowLine}
                  />
                  <View style={[styles.row, styles.rowLine]}>
                    <Text style={[styles.rowTitle, styles.rowCopy]}>New cards per day</Text>
                    <Field
                      value={deckNewPerDay}
                      onChangeText={(t) => setDeckNewPerDay(t.replace(/[^\d]/g, "").slice(0, 3))}
                      keyboardType="number-pad"
                      returnKeyType="done"
                      placeholder="10"
                      containerStyle={styles.numberField}
                    />
                  </View>
                  <ReviewOrderControls value={deckReviewOrder} onChange={setDeckReviewOrder} />
                </>
              )}
              <Pressable
                onPress={() => {
                  setSettingsDeck(null);
                  router.push("/profile");
                }}
                disabled={saving}
                accessibilityRole="link"
                accessibilityHint="Opens your Study settings for every deck."
                style={({ pressed }) => [styles.row, styles.rowLine, pressed && styles.rowPressed]}
              >
                <Text style={[styles.rowTitle, styles.rowCopy]}>Global Study settings</Text>
                <Icon name="arrowRightSmall" size={16} color={colors.fgQuaternary} />
              </Pressable>
            </View>

            <Text style={styles.groupTitle}>FSRS parameters</Text>
            <View style={styles.group}>
              <View style={styles.row}>
                <Text style={[styles.rowTitle, styles.rowCopy]}>Scheduling with</Text>
                <Text style={styles.rowValue}>
                  {fsrsWeights.presetLength === FSRS7_WEIGHT_COUNT
                    ? "Deck preset"
                    : fsrsWeights.hasOptimized
                      ? "Personalized"
                      : "Default"}
                </Text>
              </View>
              {fsrsWeights.presetLength > 0 ? (
                <Pressable
                  onPress={confirmClearPreset}
                  disabled={clearingPreset || saving}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.row, styles.rowLine, pressed && styles.rowPressed]}
                >
                  <Text style={[styles.rowTitle, styles.rowDanger, styles.rowCopy]}>Clear deck preset</Text>
                  {clearingPreset ? <ActivityIndicator color={colors.fgTertiary} /> : null}
                </Pressable>
              ) : null}
            </View>
            <Text style={styles.groupFoot}>
              {fsrsWeights.presetLength === FSRS7_WEIGHT_COUNT
                ? "This deck has its own FSRS-7 weights, usually from an Anki import, and they schedule its cards. Clear the preset to use your own weights."
                : fsrsWeights.presetLength > 0
                  ? "This deck has FSRS-6 weights from an Anki import. Every card is now scheduled with FSRS-7, so they no longer apply, and you can clear them."
                  : fsrsWeights.hasOptimized
                    ? "Scheduling uses your optimized FSRS weights from Study settings."
                    : "Scheduling uses FSRS-7 defaults until you optimize in Study settings."}
            </Text>
            </>
          )}
        </ScrollView>
      </NativeSheet>
    </>
  );

  return { entriesFor, sheets, openSettings, togglePaused, busy };
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24, gap: 10 },
    deckName: {
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
      textAlign: "center",
    },
    group: {
      backgroundColor: colors.bgSurface,
      borderRadius: radius.xl3,
      overflow: "hidden",
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 52,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    rowLine: {
      borderTopColor: colors.line,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    rowCopy: { flex: 1, minWidth: 0 },
    rowTitle: { fontSize: 16, lineHeight: 22, color: colors.fgPrimary },
    rowHint: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, marginTop: 1 },
    rowValue: { fontSize: 16, lineHeight: 22, color: colors.fgTertiary },
    rowDanger: { color: colors.danger },
    rowPressed: { backgroundColor: colors.bgHover },
    groupTitle: {
      marginTop: 8,
      paddingHorizontal: 16,
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
    },
    groupFoot: {
      paddingHorizontal: 16,
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
    },
    numberField: { width: 84 },
    error: { fontSize: 14, lineHeight: 20, color: colors.danger, textAlign: "center" },
  });
}
