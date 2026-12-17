import {
  DEFAULT_ONBOARDING_MINUTES,
  FIRST_SESSION_CARDS,
  ONBOARDING_EVENTS,
  ONBOARDING_GOALS,
  ONBOARDING_MINUTE_OPTIONS,
  ONBOARDING_SAMPLES,
  TARGET_EXAM_OPTIONS,
  goalHasDate,
  newCardsForMinutes,
  onboardingExamBody,
  workloadRamp,
  type OnboardingGoal,
  type TargetExam,
} from "@deephaus/shared";
import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { gradeColor } from "@/components/study/review-dock";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { Field } from "@/components/ui/input";
import { NativeSheet } from "@/components/ui/native-sheet";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { TextPromptModal } from "@/components/ui/text-prompt-modal";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { useBackgroundTasks } from "@/lib/background-tasks-context";
import { supabase } from "@/lib/config";
import { classifyCreateInput, deckTitleFromFile, deckTitleFromInput, normalizeUrl } from "@/lib/create-input";
import { seedExamDetail } from "@/lib/exam-seed";
import { deviceTimeZone } from "@/lib/exams";
import { friendlyError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import {
  GRADE_LINES,
  GRADING_TIP,
  canStartFirstSession,
  defaultExamDate,
  examInstant,
  firstSessionNewLimit,
  localDateKey,
  onboardingMetadata,
  writingStatus,
} from "@/lib/onboarding";
import { saveOnboardingExam } from "@/lib/onboarding-store";
import { offlineData } from "@/lib/offline-data";
import { posthog } from "@/lib/posthog";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { PICK_IMAGES } from "@/lib/upload-media";
import { useOnline } from "@/lib/use-online";

type Step = "goal" | "minutes" | "source" | "writing";
type SourceKind = "file" | "photos" | "paste" | "link" | "sample" | "anki" | "community";

/** How long setup waits to learn whether an account already has decks. */
const DECK_CHECK_MS = 4_000;

const MINUTE_CHOICES = ONBOARDING_MINUTE_OPTIONS.map((minutes) => ({
  value: String(minutes),
  label: `${minutes} min`,
}));

const PLATFORM = Platform.OS === "android" ? "android" : "ios";

/**
 * A new account's setup, once, before Home: the goal (with the exam date for
 * exams and certifications), the time a day, then what to study. Cards are
 * written while grading is explained, and the first five are studied for
 * real (study/[deckId] with first=1). Every step can be skipped.
 */
export default function OnboardingScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { session } = useAuth();
  const online = useOnline();
  const background = useBackgroundTasks();
  const [checking, setChecking] = useState(true);
  const [step, setStep] = useState<Step>("goal");
  const [goal, setGoal] = useState<OnboardingGoal | null>(null);
  const [examDay, setExamDay] = useState(() => defaultExamDate());
  const [dateUnknown, setDateUnknown] = useState(false);
  // Which exam, for "An exam"; null is "Something else" and saves nothing.
  const [targetExam, setTargetExam] = useState<TargetExam | null>(null);
  const [minutes, setMinutes] = useState(DEFAULT_ONBOARDING_MINUTES);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState<SourceKind | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [deck, setDeck] = useState<{ id: string; title: string } | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  // The answers last saved, so going back to change one saves again.
  const savedAnswers = useRef<string | null>(null);
  // The exam saved to Settings during setup, so changing back to "Something
  // else" clears it rather than leaving it behind.
  const savedExam = useRef<TargetExam | null>(null);

  const chosenGoal = goal ?? "curious";
  const withDate = goal != null && goalHasDate(goal);
  const examDate = withDate && !dateUnknown ? localDateKey(examDay) : null;
  const chosenExam = goal === "exam" ? targetExam : null;
  const sample = ONBOARDING_SAMPLES[chosenGoal];
  const task = background.tasks.find((candidate) => candidate.id === taskId) ?? null;

  // An account that already has decks (made before setup came to the phone,
  // or on another device) skips it, and is marked so it isn't asked again.
  useEffect(() => {
    let done = false;
    const finish = (hasDecks: boolean) => {
      if (done) return;
      done = true;
      if (!hasDecks) {
        setChecking(false);
        return;
      }
      void supabase.auth.updateUser({ data: { onboarding_completed: true } }).catch(() => undefined);
      router.replace("/home");
    };
    const timer = setTimeout(() => finish(false), DECK_CHECK_MS);
    void api
      .listProjects()
      .catch(() => offlineData.listProjects())
      .then((projects) => finish(projects.length > 0))
      .catch(() => finish(false));
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (checking) return;
    posthog.capture(ONBOARDING_EVENTS.stepViewed, { step, platform: PLATFORM });
  }, [checking, step]);

  const goBack = useCallback((): boolean => {
    if (step === "minutes") setStep("goal");
    else if (step === "source") setStep("minutes");
    else return step !== "goal";
    return true;
  }, [step]);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", goBack);
    return () => sub.remove();
  }, [goBack]);

  /**
   * Saves the answers on the account and the new-card limit they work out
   * to. Best effort: a failed save mustn't keep anyone out of the app, and
   * Settings can change the limit later.
   */
  async function saveAnswers(skipped: boolean, minutes: number) {
    const answers = JSON.stringify([chosenGoal, minutes, examDate, chosenExam]);
    if (savedAnswers.current === answers) return;
    const first = savedAnswers.current === null;
    setSaving(true);
    try {
      await Promise.allSettled([
        supabase.auth.updateUser({
          data: onboardingMetadata({ goal: chosenGoal, minutes, examDate, platform: PLATFORM }),
        }),
        api.updateFsrsSettings({ newCardsPerDay: newCardsForMinutes(minutes) }),
        saveExam(chosenExam),
      ]);
      savedAnswers.current = answers;
      if (!first) return;
      posthog.capture(ONBOARDING_EVENTS.completed, {
        goal: chosenGoal,
        minutes,
        has_exam_date: examDate != null,
        skipped_minutes: skipped,
        platform: PLATFORM,
      });
    } finally {
      setSaving(false);
    }
  }

  /**
   * The exam goes to Settings → Card generation, where every deck's medical
   * cards follow it. Best effort, like the rest of setup.
   */
  async function saveExam(exam: TargetExam | null) {
    if (exam === savedExam.current) return;
    await api.updateGenerationPreferences({ targetExam: exam });
    savedExam.current = exam;
  }

  function answerGoal() {
    if (!goal) return;
    posthog.capture(ONBOARDING_EVENTS.answered, {
      step: "goal",
      goal,
      has_exam_date: examDate != null,
      platform: PLATFORM,
    });
    setStep("minutes");
  }

  async function answerMinutes(skipped: boolean) {
    if (skipped) posthog.capture(ONBOARDING_EVENTS.skipped, { step: "minutes", platform: PLATFORM });
    else posthog.capture(ONBOARDING_EVENTS.answered, { step: "minutes", minutes, platform: PLATFORM });
    const chosen = skipped ? DEFAULT_ONBOARDING_MINUTES : minutes;
    setMinutes(chosen);
    await saveAnswers(skipped, chosen);
    setStep("source");
  }

  function skip() {
    haptics.light();
    if (step === "goal") {
      posthog.capture(ONBOARDING_EVENTS.skipped, { step: "goal", platform: PLATFORM });
      setGoal(null);
      setStep("minutes");
    } else if (step === "minutes") {
      void answerMinutes(true);
    } else {
      posthog.capture(ONBOARDING_EVENTS.skipped, { step, platform: PLATFORM });
      void saveAnswers(true, minutes).finally(() => router.replace("/home"));
    }
  }

  function picked(source: SourceKind) {
    posthog.capture(ONBOARDING_EVENTS.sourcePicked, { source, goal: chosenGoal, platform: PLATFORM });
  }

  /**
   * Makes the deck, then its cards in the background, and the exam when the
   * goal came with a date. The exam is best effort: the cards matter more.
   */
  async function startDeck(
    source: SourceKind,
    title: string,
    start: (deckId: string, meta: { deckName: string }) => string,
  ) {
    if (!online) {
      Alert.alert("You're offline", "Making cards needs a connection. Try again once you're back online.");
      return;
    }
    setStarting(source);
    try {
      const project = await api.createProject({ name: title, deck_name: title });
      const id = start(project.id, { deckName: title });
      picked(source);
      setDeck({ id: project.id, title });
      setTaskId(id);
      setStep("writing");
      if (examDate) void createExam(project.id, title, examDate);
    } catch (error) {
      Alert.alert("Couldn't start", friendlyError(error));
    } finally {
      setStarting(null);
    }
  }

  async function createExam(deckId: string, deckName: string, dateKey: string) {
    const examAt = examInstant(dateKey);
    if (!examAt) return;
    try {
      const detail = await api.createExam(
        onboardingExamBody({ deckId, deckName, examAt, timezone: deviceTimeZone(), minutes }),
      );
      seedExamDetail(detail);
      saveOnboardingExam({ deckId, examId: detail.exam.id });
    } catch {
      // Exams can add it later; setup goes on without it.
    }
  }

  async function chooseFile() {
    const result = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true });
    const file = result.canceled ? null : result.assets[0];
    if (!file) return;
    await startDeck("file", deckTitleFromFile(file.name), (deckId, meta) =>
      background.startGenerationFromFile(
        deckId,
        file.uri,
        file.name,
        /\.pdf$/i.test(file.name) ? "pdf" : "any",
        undefined,
        file.size,
        file.mimeType,
        meta,
      ),
    );
  }

  async function choosePhoto() {
    const result = await ImagePicker.launchImageLibraryAsync({ ...PICK_IMAGES, quality: 0.9 });
    const photo = result.canceled ? null : result.assets[0];
    if (!photo) return;
    const name = photo.fileName ?? `Photo-${Date.now()}.jpg`;
    await startDeck("photos", "My notes", (deckId, meta) =>
      background.startGenerationFromFile(
        deckId,
        photo.uri,
        name,
        "any",
        undefined,
        photo.fileSize,
        photo.mimeType ?? "image/jpeg",
        meta,
      ),
    );
  }

  async function sendPaste() {
    const text = pasted.trim();
    if (!text) return;
    setPasteOpen(false);
    await startDeck("paste", deckTitleFromInput("notes", text), (deckId, meta) =>
      background.startGenerationFromText(deckId, text, undefined, meta),
    );
  }

  async function sendLink(value: string) {
    setLinkOpen(false);
    const kind = classifyCreateInput(value);
    if (kind !== "youtube" && kind !== "website") {
      Alert.alert("That isn't a link", "Paste a YouTube or web page address, starting with https://.");
      return;
    }
    const url = normalizeUrl(value);
    await startDeck("link", deckTitleFromInput(kind, url), (deckId, meta) =>
      kind === "youtube"
        ? background.startGenerationFromYoutube(deckId, url, undefined, meta)
        : background.startGenerationFromWebsite(deckId, url, undefined, meta),
    );
  }

  async function trySample() {
    await startDeck("sample", sample.title, (deckId, meta) =>
      background.startGenerationFromText(deckId, sample.text, undefined, meta),
    );
  }

  function leaveFor(source: "anki" | "community") {
    picked(source);
    router.replace("/home");
    if (source === "anki") router.push("/home/import");
    else router.navigate("/community");
  }

  function studyFirst() {
    if (!deck || !canStartFirstSession(task)) return;
    haptics.medium();
    const newLimit = firstSessionNewLimit(minutes);
    router.replace("/home");
    router.push({
      pathname: "/study/[deckId]",
      params: { deckId: deck.id, first: "1", ...(newLimit ? { newLimit: String(newLimit) } : {}) },
    });
  }

  function tryAnother() {
    if (taskId) background.dismissTask(taskId);
    setTaskId(null);
    setDeck(null);
    setStep("source");
  }

  if (checking) return <View style={styles.root} />;

  const header = (
    <View style={styles.nav}>
      {step === "minutes" || step === "source" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={10}
          onPress={goBack}
          style={styles.navButton}
        >
          <Icon name="arrowLeft" size={24} color={colors.fgBrand} />
        </Pressable>
      ) : (
        <View style={styles.navButton} />
      )}
      {step !== "writing" ? (
        <Pressable accessibilityRole="button" hitSlop={10} onPress={skip} disabled={saving}>
          <Text style={styles.skip}>Skip</Text>
        </Pressable>
      ) : null}
    </View>
  );

  if (step === "writing") {
    const cards = task?.cardsAdded ?? 0;
    const ready = canStartFirstSession(task);
    const failed = task?.status === "failed" && cards === 0;
    const empty = task?.status === "ready" && cards === 0;
    const first = Math.min(FIRST_SESSION_CARDS, Math.max(cards, 1));
    return (
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        {header}
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={styles.title}>{deck?.title ?? "Your cards"}</Text>
          <View style={styles.statusPill}>
            {!ready && !failed && !empty ? <Icon name="loader" size={14} color={colors.fgBrand} /> : null}
            <Text style={styles.statusText}>{writingStatus(task)}</Text>
          </View>
          {failed || empty ? (
            <Text style={styles.subtitle}>
              {task?.error ? friendlyError(task.error) : "Try another source, or a sample."}
            </Text>
          ) : (
            <Text style={styles.subtitle}>
              While they're written: after each card you say how it went, and that sets when you see it
              again.
            </Text>
          )}
          <View style={styles.group}>
            {GRADE_LINES.map((grade, index) => (
              <View key={grade.id} style={[styles.gradeRow, index > 0 && styles.rowDivider]}>
                <View style={[styles.gradeDot, { backgroundColor: gradeColor(colors, grade.id) }]} />
                <View style={styles.rowText}>
                  <Text style={styles.rowLabel}>{grade.label}</Text>
                  <Text style={styles.rowHint}>{grade.line}</Text>
                </View>
              </View>
            ))}
          </View>
          <Text style={styles.note}>{GRADING_TIP}</Text>
        </ScrollView>
        <View style={styles.footer}>
          {failed || empty ? (
            <Button variant="brand" size="xl" pill fullWidth label="Try something else" onPress={tryAnother} />
          ) : (
            <Button
              variant="brand"
              size="xl"
              pill
              fullWidth
              label={ready ? `Study the first ${first}` : "Writing cards…"}
              loading={!ready}
              disabled={!ready}
              onPress={studyFirst}
            />
          )}
          <Button variant="tertiary" size="lg" fullWidth label="Go to Home" onPress={() => router.replace("/home")} />
        </View>
      </SafeAreaView>
    );
  }

  if (step === "source") {
    return (
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        {header}
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={styles.title}>Bring in what you're studying</Text>
          <Text style={styles.subtitle}>Your own material makes the cards worth learning.</Text>
          <View style={styles.group}>
            <SourceRow styles={styles} colors={colors} icon="document" label="Choose a file" busy={starting === "file"} onPress={() => void chooseFile()} first />
            <SourceRow styles={styles} colors={colors} icon="image" label="Photos" busy={starting === "photos"} onPress={() => void choosePhoto()} />
            <SourceRow styles={styles} colors={colors} icon="text" label="Paste text" busy={starting === "paste"} onPress={() => setPasteOpen(true)} />
            <SourceRow styles={styles} colors={colors} icon="link" label="A link" hint="YouTube or a web page" busy={starting === "link"} onPress={() => setLinkOpen(true)} />
          </View>
          <View style={styles.group}>
            <SourceRow styles={styles} colors={colors} icon="download" label="Import from Anki or Quizlet" onPress={() => leaveFor("anki")} first />
            <SourceRow styles={styles} colors={colors} icon="community" label="A deck from the community" onPress={() => leaveFor("community")} />
          </View>
          <View style={styles.group}>
            <SourceRow styles={styles} colors={colors} icon="sparkles" label="Try a sample" hint={sample.title} busy={starting === "sample"} onPress={() => void trySample()} first />
          </View>
          <Text style={styles.note}>A long file starts you on its first cards while the rest are written.</Text>
        </ScrollView>
        <NativeSheet
          visible={pasteOpen}
          onClose={() => setPasteOpen(false)}
          title="Paste text"
          detents={["large"]}
          trailing={<Button size="md" variant="brand" label="Make cards" disabled={!pasted.trim()} onPress={() => void sendPaste()} />}
        >
          <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.pasteBody}>
            <Field
              accessibilityLabel="Text to make cards from"
              value={pasted}
              onChangeText={setPasted}
              placeholder="Notes, a chapter, slides as text…"
              multiline
              autoFocus
              inputStyle={styles.pasteInput}
            />
          </KeyboardAvoidingView>
        </NativeSheet>
        <TextPromptModal
          visible={linkOpen}
          title="A link"
          description="A YouTube video or a web page."
          placeholder="https://"
          submitLabel="Make cards"
          autoCapitalize="none"
          keyboardType="url"
          onSubmit={(value) => void sendLink(value)}
          onClose={() => setLinkOpen(false)}
        />
      </SafeAreaView>
    );
  }

  if (step === "minutes") {
    const perDay = newCardsForMinutes(minutes);
    const ramp = workloadRamp(minutes);
    return (
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        {header}
        <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={styles.title}>How much time most days?</Text>
          <Text style={styles.subtitle}>Pick what you can keep up. You can change it any time.</Text>
          <SegmentedControl
            options={MINUTE_CHOICES}
            value={String(minutes)}
            onChange={(value) => setMinutes(Number(value))}
            accessibilityLabel="Minutes a day"
          />
          <Text style={styles.sectionLabel}>
            {perDay} new cards a day means
          </Text>
          <View style={styles.group}>
            {ramp.map((row, index) => (
              <View key={row.id} style={[styles.rampRow, index > 0 && styles.rowDivider]}>
                <Text style={[styles.rowLabel, styles.rampLabel]}>{row.label}</Text>
                <View style={styles.rampTrack}>
                  <View style={[styles.rampFill, { width: `${Math.round(row.share * 100)}%` }]} />
                </View>
                <Text style={styles.rampValue}>{row.minutes} min</Text>
              </View>
            ))}
          </View>
          <Text style={styles.note}>Reviews build up as you learn, then level off.</Text>
        </ScrollView>
        <View style={styles.footer}>
          <Button
            variant="brand"
            size="xl"
            pill
            fullWidth
            label="Continue"
            loading={saving}
            disabled={saving}
            onPress={() => void answerMinutes(false)}
          />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      {header}
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>What are you studying for?</Text>
        <Text style={styles.subtitle}>We'll fit the plan to it.</Text>
        <View style={styles.group}>
          {ONBOARDING_GOALS.map((option, index) => {
            const selected = goal === option.id;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => {
                  haptics.selection();
                  setGoal(option.id);
                }}
                style={({ pressed }) => [styles.row, index > 0 && styles.rowDivider, pressed && styles.pressed]}
              >
                <View style={styles.rowText}>
                  <Text style={styles.rowLabel}>{option.label}</Text>
                  <Text style={styles.rowHint}>{option.hint}</Text>
                </View>
                {selected ? <Icon name="check" size={20} color={colors.fgBrand} /> : null}
              </Pressable>
            );
          })}
        </View>
        {withDate ? (
          <>
            <View style={styles.group}>
              <View style={styles.row}>
                <Text style={[styles.rowLabel, styles.grow, dateUnknown && styles.dimmed]}>
                  Exam date
                </Text>
                {dateUnknown ? null : (
                  <ExamDatePicker value={examDay} onChange={setExamDay} colors={colors} styles={styles} />
                )}
              </View>
              <View style={[styles.row, styles.rowDivider]}>
                <Text style={[styles.rowLabel, styles.grow]}>Not sure yet</Text>
                <Switch
                  value={dateUnknown}
                  onValueChange={setDateUnknown}
                  trackColor={{ true: colors.accent, false: undefined }}
                />
              </View>
            </View>
            <Text style={styles.note}>Dekki plans each day so you peak on the day.</Text>
          </>
        ) : null}
        {goal === "exam" ? (
          <>
            <Text style={styles.question}>Which exam is it?</Text>
            <Text style={styles.questionHelper}>
              Dekki writes medical and health-sciences cards the way your exam asks them.
            </Text>
            <View style={styles.group}>
              {[
                ...TARGET_EXAM_OPTIONS.map((option) => ({
                  value: option.value as TargetExam | null,
                  label: option.label,
                  hint: option.description,
                })),
                { value: null, label: "Something else", hint: undefined },
              ].map((option, index) => {
                const selected = targetExam === option.value;
                return (
                  <Pressable
                    key={option.value ?? "other"}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      haptics.selection();
                      setTargetExam(option.value);
                    }}
                    style={({ pressed }) => [styles.row, index > 0 && styles.rowDivider, pressed && styles.pressed]}
                  >
                    <View style={styles.rowText}>
                      <Text style={styles.rowLabel}>{option.label}</Text>
                      {option.hint ? <Text style={styles.rowHint}>{option.hint}</Text> : null}
                    </View>
                    {selected ? <Icon name="check" size={20} color={colors.fgBrand} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </>
        ) : null}
      </ScrollView>
      <View style={styles.footer}>
        <Button
          variant="brand"
          size="xl"
          pill
          fullWidth
          label="Continue"
          disabled={!goal}
          onPress={answerGoal}
        />
      </View>
    </SafeAreaView>
  );
}

function ExamDatePicker({
  value,
  onChange,
  colors,
  styles,
}: {
  value: Date;
  onChange: (date: Date) => void;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}) {
  const tomorrow = useMemo(() => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    return date;
  }, []);
  if (Platform.OS === "ios") {
    return (
      <DateTimePicker
        value={value}
        mode="date"
        display="compact"
        accentColor={colors.accent}
        minimumDate={tomorrow}
        onChange={(_event, date) => {
          if (date) onChange(date);
        }}
      />
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() =>
        DateTimePickerAndroid.open({
          value,
          mode: "date",
          minimumDate: tomorrow,
          onChange: (event, date) => {
            if (event.type === "set" && date) onChange(date);
          },
        })
      }
      style={styles.dateChip}
    >
      <Text style={styles.dateChipText}>
        {value.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
      </Text>
    </Pressable>
  );
}

function SourceRow({
  styles,
  colors,
  icon,
  label,
  hint,
  busy,
  first,
  onPress,
}: {
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
  icon: IconName;
  label: string;
  hint?: string;
  busy?: boolean;
  first?: boolean;
  onPress: () => void;
}): ReactNode {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}, ${hint}` : label}
      onPress={onPress}
      disabled={busy}
      style={({ pressed }) => [styles.row, !first && styles.rowDivider, pressed && styles.pressed]}
    >
      <Icon name={icon} size={20} color={colors.fgBrand} />
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {hint ? <Text style={styles.rowHint}>{hint}</Text> : null}
      </View>
      {busy ? (
        <Icon name="loader" size={16} color={colors.fgTertiary} />
      ) : (
        <Icon name="arrowRightSmall" size={16} color={colors.fgTertiary} />
      )}
    </Pressable>
  );
}

function createStyles(colors: ThemeColors) {
  const hairline = StyleSheet.hairlineWidth;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    nav: {
      height: 44,
      paddingHorizontal: 16,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    navButton: { width: 32, height: 32, justifyContent: "center" },
    skip: { fontSize: 17, color: colors.fgBrand },
    scroll: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24, gap: 14 },
    title: {
      fontSize: 28,
      lineHeight: 34,
      fontWeight: "700",
      letterSpacing: -0.3,
      color: colors.fgPrimary,
      paddingHorizontal: 4,
    },
    subtitle: { fontSize: 16, lineHeight: 22, color: colors.fgSecondary, paddingHorizontal: 4, marginTop: -6 },
    sectionLabel: {
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
      textTransform: "uppercase",
      letterSpacing: 0.3,
      paddingHorizontal: 16,
      marginTop: 8,
      marginBottom: -6,
    },
    group: { backgroundColor: colors.bgSurface, borderRadius: radius.xl2, overflow: "hidden" },
    row: {
      minHeight: 52,
      paddingHorizontal: 16,
      paddingVertical: 10,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
    },
    rowDivider: { borderTopWidth: hairline, borderTopColor: colors.line },
    rowText: { flex: 1, gap: 1 },
    rowLabel: { fontSize: 17, lineHeight: 22, color: colors.fgPrimary },
    rowHint: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    grow: { flex: 1 },
    dimmed: { color: colors.fgTertiary },
    pressed: { backgroundColor: colors.bgActive },
    note: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, paddingHorizontal: 16, marginTop: -6 },
    question: {
      fontSize: 20,
      lineHeight: 25,
      fontWeight: "600",
      color: colors.fgPrimary,
      paddingHorizontal: 4,
      marginTop: 12,
    },
    questionHelper: { fontSize: 15, lineHeight: 20, color: colors.fgSecondary, paddingHorizontal: 4, marginTop: -8 },
    footer: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8, gap: 6 },
    rampRow: { minHeight: 48, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 12 },
    rampLabel: { width: 128 },
    rampTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.bgSunken, overflow: "hidden" },
    rampFill: { height: 6, borderRadius: 3, backgroundColor: colors.accent },
    rampValue: {
      width: 56,
      textAlign: "right",
      fontSize: 17,
      color: colors.fgSecondary,
      fontVariant: ["tabular-nums"],
    },
    dateChip: { borderRadius: 8, paddingHorizontal: 11, paddingVertical: 6, backgroundColor: colors.bgSunken },
    dateChipText: { fontSize: 17, color: colors.fgPrimary },
    statusPill: {
      alignSelf: "flex-start",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
      marginHorizontal: 4,
      backgroundColor: colors.accentSoft,
    },
    statusText: { fontSize: 13, fontWeight: "600", color: colors.fgBrand },
    gradeRow: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: "row", alignItems: "flex-start", gap: 12 },
    gradeDot: { width: 10, height: 10, borderRadius: 5, marginTop: 6 },
    pasteBody: { flex: 1, paddingHorizontal: 16, paddingTop: 8 },
    pasteInput: { minHeight: 220, textAlignVertical: "top" },
  });
}
