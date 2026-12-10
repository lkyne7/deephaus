import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as WebBrowser from "expo-web-browser";
import type { CardExplainState, CardFieldFix } from "@deephaus/api-client";
import { FormulaText } from "@/components/formula-text";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { NativeSheet } from "@/components/ui/native-sheet";
import { SkeletonGroup, SkeletonLine } from "@/components/ui/skeleton";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { serifFont } from "@/lib/fonts";
import { haptics } from "@/lib/haptics";
import {
  askAboutCard,
  explainErrorMessage,
  hasExplainContent,
  readSavedExplanation,
  writeExplanation,
  type ExplainCard,
} from "@/lib/study/explain";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

const FOLLOW_UPS = [
  { label: "Simpler", message: "Explain it more simply." },
  { label: "Example", message: "Give me one concrete example." },
  { label: "Quiz me", message: "Ask me one quick question to check I understand this." },
  { label: "Fix card", message: "Is anything wrong or unclear on this card? If so, suggest a fix." },
  { label: "Add a card", message: "Suggest one new card that would help me remember this." },
];

/** Another card's text as one plain line: no tags, Markdown marks or math fences. */
function plainLine(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\$([^$\n]+)\$/g, "$1")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const FIELD_LABELS: Record<keyof CardFieldFix, string> = {
  front: "Front",
  back: "Back",
  cloze_text: "Text",
  extra: "Extra",
};

/**
 * Explain, after the answer is shown: a saved, grounded explanation with
 * follow-up questions. Reopening works offline once synced; a new explanation
 * or a question counts toward the usage limit. Keep it mounted so it animates out.
 */
export function ExplainSheet({
  card,
  visible,
  onClose,
  onCardFixed,
}: {
  card: ExplainCard;
  visible: boolean;
  onClose: () => void;
  onCardFixed?: (fields: Partial<ExplainCard> & { id: string }) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [state, setState] = useState<CardExplainState | null>(null);
  const [phase, setPhase] = useState<"reading" | "writing" | "asking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [quoteOpen, setQuoteOpen] = useState(false);
  /** The question being answered, shown straight away until the saved thread has it. */
  const [asked, setAsked] = useState<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  // Like Claude: follow new content while at the bottom; scrolling up stops that
  // and offers a jump back down.
  const pinnedRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // Bumped when the sheet opens, closes or moves to another card, so a reply
  // that lands later can't show one card's explanation on the next.
  const sessionRef = useRef(0);

  async function write(rewrite = false) {
    const session = sessionRef.current;
    const current = () => sessionRef.current === session;
    setPhase("writing");
    setError(null);
    try {
      const next = await writeExplanation(card, "explain", rewrite);
      if (current()) setState(next);
    } catch (err) {
      const message = await explainErrorMessage(err, "write");
      if (current()) setError(message);
    } finally {
      if (current()) setPhase(null);
    }
  }

  useEffect(() => {
    sessionRef.current++;
    if (!visible) return;
    let cancelled = false;
    setState(null);
    setError(null);
    setQuoteOpen(false);
    setAsked(null);
    pinnedRef.current = true;
    setAtBottom(true);
    setPhase("reading");
    void (async () => {
      const saved = await readSavedExplanation(card, "explain");
      if (cancelled) return;
      setState(saved);
      setPhase(null);
      // Opening Explain is the request: write one when nothing is saved.
      if (!hasExplainContent(saved, "explain")) void write();
    })();
    return () => {
      cancelled = true;
      sessionRef.current++;
    };
    // Re-read when the sheet opens or the card changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, card.id]);

  async function ask(message: string) {
    const text = message.trim();
    if (!text || phase) return;
    haptics.selection();
    const session = sessionRef.current;
    const current = () => sessionRef.current === session;
    setPhase("asking");
    setError(null);
    // Show the question at once and clear the box; it comes back if asking fails.
    const typed = question;
    if (typed.trim() === text) setQuestion("");
    setAsked(text);
    pinnedRef.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    try {
      const next = await askAboutCard(card, text);
      if (!current()) return;
      setState(next);
    } catch (err) {
      const message = await explainErrorMessage(err, "ask");
      if (!current()) return;
      setError(message);
      if (typed.trim() === text) setQuestion((value) => value || typed);
    } finally {
      if (current()) {
        setAsked(null);
        setPhase(null);
      }
    }
  }

  async function apply(target: { from: "explanation" } | { message_index: number }) {
    const session = sessionRef.current;
    setError(null);
    try {
      const result = await api.applyExplainSuggestion(card.id, target);
      // The fix is saved either way; only this card's sheet shows it.
      if (result.card) onCardFixed?.(result.card);
      if (sessionRef.current !== session) return;
      setState(result.state);
      haptics.success();
    } catch (err) {
      const message = await explainErrorMessage(err, "write");
      if (sessionRef.current === session) setError(message);
    }
  }

  const explanation = state?.explanation ?? null;
  const thread = state?.thread ?? [];
  // A conversation can outlive its explanation: a question about a card that
  // has changed starts a new one with no explanation yet. Keep it on screen.
  const hasContent = explanation != null || thread.length > 0;
  const busy = phase === "reading" || phase === "writing";

  return (
    <NativeSheet
      visible={visible}
      onClose={onClose}
      title="Explain"
      detents={["medium", "large"]}
      leading={
        hasContent ? (
          <Pressable
            onPress={() => void write(true)}
            disabled={!!phase}
            accessibilityRole="button"
            accessibilityLabel="Write a new explanation"
            hitSlop={8}
            style={styles.headerButton}
          >
            <Icon name="refresh" size={16} color={colors.fgSecondary} />
          </Pressable>
        ) : undefined
      }
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 64 : 0}
      >
        <View style={styles.flex}>
          <ScrollView
            ref={scrollRef}
            style={styles.flex}
            contentContainerStyle={styles.body}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={32}
            onScroll={(event) => {
              const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
              const near = contentSize.height - contentOffset.y - layoutMeasurement.height < 48;
              pinnedRef.current = near;
              if (near !== atBottom) setAtBottom(near);
            }}
            onContentSizeChange={() => {
              if (pinnedRef.current && (asked || thread.length > 0)) {
                scrollRef.current?.scrollToEnd({ animated: true });
              }
            }}
          >
            {busy ? (
              <View style={styles.loading}>
                <ShimmerText style={styles.muted}>
                  {phase === "writing" ? "Writing an explanation…" : "Loading…"}
                </ShimmerText>
                <SkeletonGroup label={null} style={styles.loadingLines}>
                  <SkeletonLine width="100%" fontSize={18} lineHeight={26} />
                  <SkeletonLine width="62%" fontSize={18} lineHeight={26} />
                  <SkeletonLine width="92%" fontSize={15} lineHeight={22} style={styles.loadingGap} />
                  <SkeletonLine width="84%" fontSize={15} lineHeight={22} />
                  <SkeletonLine width="48%" fontSize={15} lineHeight={22} />
                </SkeletonGroup>
              </View>
            ) : null}

            {!busy && state?.stale && explanation ? (
              <View style={styles.stale}>
                <Text style={styles.staleText}>This card changed since this was written.</Text>
                <Button label="Write a new one" size="sm" variant="secondary" onPress={() => void write(true)} />
              </View>
            ) : null}

            {!busy && explanation ? (
              <>
                <FormulaText style={styles.gist} text={explanation.gist} />
                {explanation.why.map((line, i) => (
                  <View key={i} style={styles.bulletRow}>
                    <Text style={styles.bullet}>•</Text>
                    <FormulaText style={styles.bodyText} text={line} />
                  </View>
                ))}

                {state?.source?.quote ? (
                  <Pressable
                    style={styles.source}
                    onPress={() => setQuoteOpen((open) => !open)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: quoteOpen }}
                  >
                    <View style={styles.sourceRow}>
                      <Icon name="book" size={16} color={colors.fgTertiary} />
                      <View style={styles.flex}>
                        <Text style={styles.sourceLabel}>From your source</Text>
                        <Text style={styles.sourceTitle} numberOfLines={1}>
                          {state.source.title || "Your source"}
                        </Text>
                      </View>
                      <Text style={styles.link}>{quoteOpen ? "Hide" : "Show"}</Text>
                    </View>
                    {quoteOpen ? <Text style={styles.quote}>{state.source.quote}</Text> : null}
                  </Pressable>
                ) : null}

                {explanation.confusable && state?.confusable ? (
                  <View style={styles.section}>
                    <Text style={styles.sectionLabel}>Don't confuse with</Text>
                    <View style={styles.boxed}>
                      {state.confusable.type !== "cloze" && state.confusable.front ? (
                        <Text style={styles.boxedQuestion} numberOfLines={2}>
                          {plainLine(state.confusable.front)}
                        </Text>
                      ) : null}
                      <Text style={styles.boxedTitle}>
                        {plainLine(
                          state.confusable.type === "cloze"
                            ? state.confusable.cloze_text?.replace(/\{\{c\d+::([\s\S]+?)(?:::[\s\S]+?)?\}\}/g, "$1")
                            : state.confusable.back,
                        )}
                      </Text>
                      <FormulaText style={styles.bodySecondary} text={explanation.confusable.note} />
                    </View>
                  </View>
                ) : null}

                {explanation.hook ? (
                  <View style={styles.section}>
                    <Text style={styles.sectionLabel}>Memory hook</Text>
                    <FormulaText style={styles.bodyText} text={explanation.hook} />
                  </View>
                ) : null}

                {explanation.card_issue && !state?.stale ? (
                  <FixSuggestion
                    styles={styles}
                    problem={explanation.card_issue.problem}
                    fix={explanation.card_issue.fix}
                    card={card}
                    onApply={() => void apply({ from: "explanation" })}
                  />
                ) : null}
              </>
            ) : null}

            {!busy && hasContent ? (
              <>
                {thread.map((message, i) =>
                  message.role === "user" ? (
                    <Text key={i} style={styles.bubble} selectable>
                      {message.text}
                    </Text>
                  ) : (
                    <View key={i} style={styles.reply}>
                      <ReplyText styles={styles} text={message.text} />
                      <ReplySources styles={styles} colors={colors} sources={message.sources} />
                      <ReplyActions styles={styles} colors={colors} text={message.text} />
                      {message.suggestion?.kind === "fix" ? (
                        <FixSuggestion
                          styles={styles}
                          fix={message.suggestion.fix}
                          card={card}
                          applied={message.suggestion.applied}
                          onApply={() => void apply({ message_index: i })}
                        />
                      ) : null}
                      {message.suggestion?.kind === "new_card" ? (
                        <View style={styles.suggestion}>
                          <Text style={styles.suggestionTitle}>New card from this answer</Text>
                          <Text style={styles.bodyText}>{message.suggestion.front}</Text>
                          <Text style={styles.bodySecondary}>{message.suggestion.back}</Text>
                          {message.suggestion.added ? (
                            <Text style={styles.done}>Added to this deck</Text>
                          ) : (
                            <Button label="Add to deck" size="sm" variant="primary" pill onPress={() => void apply({ message_index: i })} />
                          )}
                        </View>
                      ) : null}
                    </View>
                  ),
                )}
                {asked ? (
                  <>
                    <Text style={styles.bubble}>{asked}</Text>
                    <Thinking styles={styles} color={colors.accent} />
                  </>
                ) : null}
              </>
            ) : null}

            {error && !hasContent ? <Text style={styles.error}>{error}</Text> : null}
            {!busy && !hasContent && error ? (
              <Button label="Try again" size="sm" variant="secondary" onPress={() => void write()} />
            ) : null}
          </ScrollView>
          {hasContent && !atBottom ? (
            <Pressable
              style={styles.jump}
              onPress={() => {
                pinnedRef.current = true;
                setAtBottom(true);
                scrollRef.current?.scrollToEnd({ animated: true });
              }}
              accessibilityRole="button"
              accessibilityLabel="Scroll to the newest message"
              hitSlop={8}
            >
              <Icon name="arrowDown" size={18} color={colors.fgSecondary} />
            </Pressable>
          ) : null}
        </View>

        {hasContent ? (
          <View style={styles.composer}>
            {error ? (
              <Text style={styles.error} accessibilityLiveRegion="polite">
                {error}
              </Text>
            ) : null}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.chips}
            >
              {FOLLOW_UPS.map((chip) => (
                <Pressable
                  key={chip.label}
                  style={[styles.chip, phase ? styles.disabled : null]}
                  onPress={() => void ask(chip.message)}
                  disabled={!!phase}
                  accessibilityRole="button"
                >
                  <Text style={styles.chipText}>{chip.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.inputRow}>
              <TextInput
                style={styles.input}
                value={question}
                onChangeText={setQuestion}
                placeholder={thread.length > 0 ? "Ask a follow-up" : "Ask about this card"}
                placeholderTextColor={colors.fgTertiary}
                multiline
                maxLength={1000}
                accessibilityLabel="Ask about this card"
              />
              <Pressable
                style={[styles.send, !question.trim() || phase ? styles.sendDisabled : null]}
                onPress={() => void ask(question)}
                disabled={!question.trim() || !!phase}
                accessibilityRole="button"
                accessibilityLabel="Send"
              >
                <Icon name="arrowUp" size={17} color={!question.trim() || phase ? colors.fgTertiary : colors.actionPrimaryFg} />
              </Pressable>
            </View>
            <Text style={styles.note}>Saved for next time, and opens offline once synced.</Text>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </NativeSheet>
  );
}

/** A reply as paragraphs of plain sans-serif text; long-press selects it. */
function ReplyText({ styles, text }: { styles: ReturnType<typeof createStyles>; text: string }) {
  const paragraphs = text.trim().split(/\n\s*\n/).filter(Boolean);
  return (
    <View style={styles.replyText}>
      {paragraphs.map((paragraph, i) => (
        <FormulaText key={i} style={styles.bodyText} text={paragraph.trim()} selectable />
      ))}
    </View>
  );
}

type ReplySource = { url: string; title: string };

function sourceHost(url: string): string {
  const match = /^https?:\/\/([^/?#:]+)/i.exec(url);
  return match ? match[1]!.replace(/^www\./i, "").toLowerCase() : "";
}

/** Where a site's icon usually lives; iOS can't draw most favicon.ico files, so the PNG goes first. */
const ICON_PATHS = ["/apple-touch-icon.png", "/favicon.ico"];

/** The site's own icon, or its first letter where it has none. */
function SourceIcon({ styles, url }: { styles: ReturnType<typeof createStyles>; url: string }) {
  const host = sourceHost(url);
  const [attempt, setAttempt] = useState(0);
  if (attempt >= ICON_PATHS.length || !host) {
    return (
      <View style={[styles.sourceIcon, styles.sourceIconLetter]}>
        <Text style={styles.sourceIconText}>{(host[0] ?? "?").toUpperCase()}</Text>
      </View>
    );
  }
  return (
    <Image
      key={attempt}
      source={{ uri: `https://${host}${ICON_PATHS[attempt]}` }}
      style={styles.sourceIcon}
      onError={() => setAttempt((n) => n + 1)}
      accessibilityIgnoresInvertColors
    />
  );
}

/**
 * The web pages a reply searched and cited, like Claude's app: a small
 * "N sources" pill that opens a list; a row opens the page in the in-app browser.
 */
function ReplySources({
  styles,
  colors,
  sources,
}: {
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
  sources?: ReplySource[] | null;
}) {
  const [open, setOpen] = useState(false);
  const links = (sources ?? []).filter((source) => sourceHost(source.url));
  if (links.length === 0) return null;
  return (
    <View style={styles.sources}>
      <Pressable
        style={({ pressed }) => [styles.sourcesPill, pressed ? styles.actionPressed : null]}
        onPress={() => {
          haptics.selection();
          setOpen((value) => !value);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${links.length} ${links.length === 1 ? "source" : "sources"}`}
        hitSlop={4}
      >
        <View style={styles.sourcesIcons}>
          {links.slice(0, 3).map((source, i) => (
            <View key={source.url} style={i > 0 ? styles.sourcesIconOverlap : null}>
              <SourceIcon styles={styles} url={source.url} />
            </View>
          ))}
        </View>
        <Text style={styles.sourcesPillText}>
          {links.length} {links.length === 1 ? "source" : "sources"}
        </Text>
        <Icon
          name="arrowDown"
          size={12}
          color={colors.fgTertiary}
          style={open ? { transform: [{ rotate: "180deg" }] } : undefined}
        />
      </Pressable>
      {open ? (
        <View style={styles.sourcesList}>
          {links.map((source, i) => (
            <Pressable
              key={source.url}
              style={({ pressed }) => [
                styles.sourceLink,
                i > 0 ? styles.sourceLinkDivider : null,
                pressed ? styles.actionPressed : null,
              ]}
              onPress={() => void WebBrowser.openBrowserAsync(source.url)}
              accessibilityRole="link"
              accessibilityLabel={`${source.title}, ${sourceHost(source.url)}`}
            >
              <SourceIcon styles={styles} url={source.url} />
              <View style={styles.sourceLinkText}>
                <Text style={styles.sourceLinkTitle} numberOfLines={1}>
                  {source.title}
                </Text>
                <Text style={styles.sourceLinkHost} numberOfLines={1}>
                  {sourceHost(source.url)}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** Copy under a reply, with a check for a moment once it's copied. */
function ReplyActions({
  styles,
  colors,
  text,
}: {
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
  text: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <View style={styles.actions}>
      <Pressable
        style={({ pressed }) => [styles.action, pressed ? styles.actionPressed : null]}
        onPress={() => {
          void copyText(text.trim()).then((result) => {
            if (result !== "copied") return;
            haptics.selection();
            setCopied(true);
          });
        }}
        accessibilityRole="button"
        accessibilityLabel={copied ? "Copied" : "Copy"}
        hitSlop={6}
      >
        <Icon name={copied ? "check" : "copy"} size={16} color={colors.fgTertiary} />
      </Pressable>
    </View>
  );
}

/** A softly pulsing spark while the reply is written. */
function Thinking({ styles, color }: { styles: ReturnType<typeof createStyles>; color: string }) {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <View style={styles.thinking} accessibilityRole="progressbar" accessibilityLabel="Thinking">
      <Animated.View
        style={{
          opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
          transform: [
            { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1.05] }) },
            { rotate: pulse.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "20deg"] }) },
          ],
        }}
      >
        <Icon name="sparkles" size={16} color={color} />
      </Animated.View>
      <Text style={styles.muted}>Thinking…</Text>
    </View>
  );
}

function FixSuggestion({
  styles,
  problem,
  fix,
  card,
  applied,
  onApply,
}: {
  styles: ReturnType<typeof createStyles>;
  problem?: string;
  fix: CardFieldFix;
  card: ExplainCard;
  applied?: boolean;
  onApply: () => void;
}) {
  const fields = (Object.keys(fix) as Array<keyof CardFieldFix>).filter((key) => fix[key] != null);
  return (
    <View style={styles.suggestion}>
      <Text style={styles.suggestionTitle}>Suggested fix to this card</Text>
      {problem ? <FormulaText style={styles.bodySecondary} text={problem} /> : null}
      {fields.map((key) => (
        <View key={key} style={styles.diff}>
          <Text style={styles.diffLabel}>{FIELD_LABELS[key]}</Text>
          {/* Once applied, only the fix is known: the text it replaced isn't stored, and the card now reads as the fix (or as a later one). */}
          {card[key] && !applied ? (
            <Text style={styles.removed}>{card[key]}</Text>
          ) : null}
          <Text style={styles.added}>{fix[key]}</Text>
        </View>
      ))}
      {applied ? (
        <Text style={styles.done}>Applied to the card</Text>
      ) : (
        <Button label="Apply" size="sm" variant="primary" pill onPress={onApply} />
      )}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    flex: { flex: 1 },
    body: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 24, gap: 14 },
    headerButton: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.bgSunken,
    },
    loading: { gap: 12, paddingVertical: 16 },
    loadingLines: { gap: 2 },
    loadingGap: { marginTop: 10 },
    muted: { fontSize: 14, lineHeight: 20, color: colors.fgTertiary },
    error: { fontSize: 13, lineHeight: 18, color: colors.fgError },
    stale: { gap: 10, padding: 12, borderRadius: 14, backgroundColor: colors.bgSunken },
    staleText: { fontSize: 14, lineHeight: 19, color: colors.fgSecondary },
    // Replies read like Claude's: system sans-serif, no bubble.
    gist: { fontSize: 18, lineHeight: 25, fontWeight: "600", color: colors.fgPrimary },
    bulletRow: { flexDirection: "row", gap: 8, paddingRight: 8 },
    bullet: { fontSize: 16, lineHeight: 24, color: colors.fgTertiary },
    bodyText: { flexShrink: 1, fontSize: 16, lineHeight: 24, color: colors.fgPrimary },
    bodySecondary: { fontSize: 15, lineHeight: 22, color: colors.fgSecondary },
    source: { gap: 10, padding: 12, borderRadius: 14, backgroundColor: colors.bgSunken },
    sourceRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    sourceLabel: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    sourceTitle: { fontSize: 14, lineHeight: 19, fontWeight: "500", color: colors.fgPrimary },
    link: { fontSize: 14, fontWeight: "600", color: colors.accentInk },
    quote: { ...serifFont(400, true), fontSize: 15.5, lineHeight: 23, color: colors.fgSecondary },
    section: { gap: 6 },
    sectionLabel: { fontSize: 12, lineHeight: 16, fontWeight: "600", letterSpacing: 0.4, color: colors.fgTertiary, textTransform: "uppercase" },
    boxed: { gap: 2, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.line },
    boxedQuestion: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    boxedTitle: { fontSize: 16, lineHeight: 22, fontWeight: "500", color: colors.fgPrimary },
    bubble: {
      alignSelf: "flex-end",
      maxWidth: "82%",
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 18,
      overflow: "hidden",
      backgroundColor: colors.bgSunken,
      fontSize: 16,
      lineHeight: 21,
      color: colors.fgPrimary,
    },
    reply: { gap: 6 },
    replyText: { gap: 10 },
    sources: { gap: 8, alignItems: "flex-start" },
    sourcesPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      height: 30,
      paddingLeft: 5,
      paddingRight: 10,
      borderRadius: 15,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
    },
    sourcesPillText: { fontSize: 13, fontWeight: "500", color: colors.fgSecondary },
    sourcesIcons: { flexDirection: "row" },
    sourcesIconOverlap: { marginLeft: -6 },
    sourceIcon: {
      width: 20,
      height: 20,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: colors.bgSurface,
      backgroundColor: colors.bgSurface,
    },
    sourceIconLetter: { alignItems: "center", justifyContent: "center", backgroundColor: colors.bgSunken },
    sourceIconText: { fontSize: 10, fontWeight: "700", color: colors.fgTertiary },
    sourcesList: {
      alignSelf: "stretch",
      borderRadius: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      overflow: "hidden",
    },
    sourceLink: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
    sourceLinkDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    sourceLinkText: { flex: 1, gap: 1 },
    sourceLinkTitle: { fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    sourceLinkHost: { fontSize: 13, lineHeight: 17, color: colors.fgTertiary },
    actions: { flexDirection: "row", marginLeft: -6, marginBottom: 2 },
    action: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
    actionPressed: { backgroundColor: colors.bgSunken },
    thinking: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
    jump: {
      position: "absolute",
      bottom: 12,
      alignSelf: "center",
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.bgSurface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      shadowColor: "#000",
      shadowOpacity: 0.12,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
      elevation: 3,
    },
    suggestion: { gap: 8, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: colors.lineStrong },
    suggestionTitle: { fontSize: 14, lineHeight: 19, fontWeight: "600", color: colors.fgPrimary },
    diff: { gap: 4 },
    diffLabel: { fontSize: 12, fontWeight: "500", color: colors.fgTertiary },
    removed: { fontSize: 15, lineHeight: 21, color: colors.fgError, textDecorationLine: "line-through" },
    added: { fontSize: 15, lineHeight: 21, color: colors.accentInk },
    done: { fontSize: 14, fontWeight: "500", color: colors.accentInk },
    composer: {
      gap: 8,
      paddingTop: 10,
      paddingHorizontal: 12,
      paddingBottom: 18,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
      backgroundColor: colors.bgSurface,
    },
    chips: { gap: 8, paddingHorizontal: 4 },
    chip: { height: 34, paddingHorizontal: 14, borderRadius: 17, justifyContent: "center", backgroundColor: colors.bgSunken },
    chipText: { fontSize: 15, fontWeight: "500", color: colors.fgPrimary },
    disabled: { opacity: 0.5 },
    inputRow: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: 8,
      paddingLeft: 16,
      paddingRight: 5,
      paddingVertical: 5,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colors.lineStrong,
      backgroundColor: colors.bgSurface,
    },
    input: { flex: 1, minHeight: 34, maxHeight: 120, paddingTop: 7, paddingBottom: 7, fontSize: 17, lineHeight: 22, color: colors.fgPrimary },
    send: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.actionPrimaryBg,
    },
    sendDisabled: { backgroundColor: colors.bgSunken },
    note: { paddingHorizontal: 4, fontSize: 12, lineHeight: 16, color: colors.fgTertiary },
  });
}
