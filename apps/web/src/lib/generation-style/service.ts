import {
  MAX_STYLE_GUIDANCE,
  MIN_DECK_STYLE_CARDS,
  MIN_STYLE_SIGNALS,
  cleanStyleGuidance,
  deckStyleNotes,
  hasGenerationStyle,
  measureDeckStyle,
  selectStyleExamples,
  usableStyleSignals,
  type GenerationStyle,
  type StyleCard,
  type StyleSignal,
} from "@deephaus/shared";
import { distillStylePreferences } from "@deephaus/llm";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Adaptive generation on the server: reads what a person did to earlier cards,
 * keeps the learned preferences up to date, and hands generation a
 * `GenerationStyle` for the deck it is writing into.
 *
 * Nothing here may break a generation run. Every read tolerates a database
 * from before the adaptive-generation migration, and any failure means the
 * run goes ahead without a learned style.
 */

/** Newest signals read per person; older ones have already shaped the profile. */
const SIGNALS_READ = 240;
/** Signals kept per person. The rest are pruned after a learning pass. */
const SIGNALS_KEPT = 400;
/** New signals in a deck before its preferences are learned again. */
const DECK_RELEARN_AFTER = 3;
/** New signals anywhere before the person's own preferences are learned again. */
const LEARNER_RELEARN_AFTER = 5;
/** Cards read from the deck to describe its style. */
const DECK_STYLE_CARDS_READ = 300;
/** The learning pass must not hold up a run for longer than this. */
const LEARN_TIMEOUT_MS = 12_000;

const CARD_FIELDS = "type, front, back, cloze_text, extra";

interface SignalRow {
  kind: string;
  project_id: string | null;
  before: unknown;
  after: unknown;
  note: string | null;
  updated_at: string;
}

interface ProfileRow {
  id: string;
  project_id: string | null;
  guidance: string[] | null;
  signals_through: string | null;
}

function llmConfig() {
  return {
    apiKey: process.env.OPENAI_API_KEY ?? "",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  };
}

function styleCard(value: unknown): StyleCard | null {
  if (!value || typeof value !== "object") return null;
  const card = value as Record<string, unknown>;
  if (typeof card.type !== "string") return null;
  const text = (field: unknown) => (typeof field === "string" ? field : null);
  return {
    type: card.type,
    front: text(card.front),
    back: text(card.back),
    cloze_text: text(card.cloze_text),
    extra: text(card.extra),
  };
}

function toSignal(row: SignalRow): StyleSignal | null {
  if (row.kind !== "edited" && row.kind !== "deleted") return null;
  const before = styleCard(row.before);
  if (!before) return null;
  return {
    kind: row.kind,
    projectId: row.project_id,
    before,
    after: row.kind === "edited" ? styleCard(row.after) : null,
    at: row.updated_at,
  };
}

/** Whether the person has adaptive generation on. It is on unless they turned it off. */
export async function isAdaptiveGenerationEnabled(
  supabase: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("user_study_settings")
    .select("adaptive_generation")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return true;
  return (data as { adaptive_generation?: boolean | null }).adaptive_generation !== false;
}

export async function setAdaptiveGenerationEnabled(
  supabase: SupabaseClient,
  userId: string,
  enabled: boolean,
): Promise<void> {
  const { error } = await supabase
    .from("user_study_settings")
    .upsert({ user_id: userId, adaptive_generation: enabled }, { onConflict: "user_id" });
  if (error) throw new Error(error.message);
}

/** Forget everything learned about the person: the evidence and the preferences drawn from it. */
export async function resetLearnedStyle(supabase: SupabaseClient, userId: string): Promise<void> {
  const signals = await supabase.from("card_style_signals").delete().eq("user_id", userId);
  if (signals.error) throw new Error(signals.error.message);
  const profiles = await supabase.from("generation_style_profiles").delete().eq("user_id", userId);
  if (profiles.error) throw new Error(profiles.error.message);
}

/**
 * Remember an instruction typed for a generation run. What a person keeps
 * asking for is a preference, so it becomes evidence for later runs.
 */
export async function recordRunInstruction(
  supabase: SupabaseClient,
  input: { userId: string; projectId: string; instruction: string | undefined },
): Promise<void> {
  const note = input.instruction?.replace(/\s+/g, " ").trim().slice(0, 2000);
  if (!note) return;
  try {
    if (!(await isAdaptiveGenerationEnabled(supabase, input.userId))) return;
    await supabase.from("card_style_signals").insert({
      user_id: input.userId,
      project_id: input.projectId,
      kind: "instruction",
      note,
    });
  } catch {
    // Learning is best effort; the run itself already has the instruction.
  }
}

export interface LearnedStyleSummary {
  enabled: boolean;
  /** What generation has learned about the person, most important first. */
  learner: string[];
  /** Decks with preferences of their own. */
  decks: Array<{ projectId: string; name: string; guidance: string[] }>;
  /** Edits, deletions and instructions on file. */
  signalCount: number;
}

/** What the Settings page shows: the switch and what has been learned so far. */
export async function loadLearnedStyleSummary(
  supabase: SupabaseClient,
  userId: string,
): Promise<LearnedStyleSummary> {
  const enabled = await isAdaptiveGenerationEnabled(supabase, userId);
  const [profiles, signals] = await Promise.all([
    supabase
      .from("generation_style_profiles")
      .select("project_id, guidance, projects(name)")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false }),
    supabase
      .from("card_style_signals")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId),
  ]);
  const rows = (profiles.error ? [] : (profiles.data ?? [])) as unknown as Array<{
    project_id: string | null;
    guidance: string[] | null;
    projects: { name: string } | Array<{ name: string }> | null;
  }>;
  const learner = cleanStyleGuidance(rows.find((row) => !row.project_id)?.guidance);
  const decks = rows.flatMap((row) => {
    const guidance = cleanStyleGuidance(row.guidance);
    if (!row.project_id || !guidance.length) return [];
    const project = Array.isArray(row.projects) ? row.projects[0] : row.projects;
    return [{ projectId: row.project_id, name: project?.name ?? "Deck", guidance }];
  });
  return { enabled, learner, decks, signalCount: signals.error ? 0 : (signals.count ?? 0) };
}

/**
 * The cards in a deck that the person shaped: written by hand, edited, or
 * brought in from Anki, Quizlet or Community. Cards generation wrote and the
 * person never touched are left out, so the deck's "style" is never just the
 * model reading its own output back.
 */
async function loadShapedCards(
  supabase: SupabaseClient,
  projectId: string,
): Promise<{ shaped: StyleCard[]; handWritten: StyleCard[] }> {
  const { data: sources } = await supabase
    .from("sources")
    .select("id, type, raw_text")
    .eq("project_id", projectId);
  const sourceRows = (sources ?? []) as Array<{ id: string; type: string; raw_text: string | null }>;
  const importedSourceIds = sourceRows
    .filter((source) => source.type === "apkg" || (source.raw_text ?? "").startsWith("Imported from "))
    .map((source) => source.id);
  // Hand-made cards live under the deck's empty text source.
  const handSourceIds = new Set(
    sourceRows.filter((source) => source.type === "text" && !source.raw_text).map((source) => source.id),
  );

  const edited = supabase
    .from("cards")
    .select(`${CARD_FIELDS}, generation_jobs!inner(source_id, sources!inner(project_id))`)
    .eq("generation_jobs.sources.project_id", projectId)
    .eq("user_edited", true)
    .neq("type", "image-occlusion")
    .order("updated_at", { ascending: false })
    .limit(DECK_STYLE_CARDS_READ);
  const imported = importedSourceIds.length
    ? supabase
        .from("cards")
        .select(`${CARD_FIELDS}, generation_jobs!inner(source_id)`)
        .in("generation_jobs.source_id", importedSourceIds)
        .eq("user_edited", false)
        .neq("type", "image-occlusion")
        .order("sort_order", { ascending: true })
        .limit(DECK_STYLE_CARDS_READ)
    : null;

  const [editedResult, importedResult] = await Promise.all([edited, imported]);
  type Row = StyleCard & { generation_jobs: { source_id: string } | Array<{ source_id: string }> | null };
  const editedRows = ((editedResult.error ? [] : editedResult.data) ?? []) as unknown as Row[];
  const importedRows = ((importedResult?.error ? [] : importedResult?.data) ?? []) as unknown as Row[];
  const sourceOf = (row: Row) =>
    (Array.isArray(row.generation_jobs) ? row.generation_jobs[0] : row.generation_jobs)?.source_id;

  return {
    shaped: [...editedRows, ...importedRows],
    handWritten: editedRows.filter((row) => {
      const sourceId = sourceOf(row);
      return Boolean(sourceId && handSourceIds.has(sourceId));
    }),
  };
}

function newest(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

async function saveProfile(
  supabase: SupabaseClient,
  input: { userId: string; projectId: string | null; existing?: ProfileRow; guidance: string[]; through: string | null },
): Promise<void> {
  const fields = {
    guidance: input.guidance.slice(0, MAX_STYLE_GUIDANCE),
    signals_through: input.through,
    updated_at: new Date().toISOString(),
  };
  if (input.existing) {
    await supabase.from("generation_style_profiles").update(fields).eq("id", input.existing.id);
  } else {
    await supabase
      .from("generation_style_profiles")
      .insert({ user_id: input.userId, project_id: input.projectId, ...fields });
  }
}

async function pruneSignals(supabase: SupabaseClient, userId: string): Promise<void> {
  const { data } = await supabase
    .from("card_style_signals")
    .select("updated_at")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .range(SIGNALS_KEPT, SIGNALS_KEPT);
  const cutoff = (data?.[0] as { updated_at?: string } | undefined)?.updated_at;
  if (cutoff) {
    await supabase.from("card_style_signals").delete().eq("user_id", userId).lt("updated_at", cutoff);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

export interface LoadGenerationStyleInput {
  userId: string;
  projectId: string;
  deckName?: string | null;
  /** Skip the model call that updates the learned preferences (mock runs, tests). */
  skipLearning?: boolean;
}

/**
 * The style a run into this deck should follow, or undefined when adaptive
 * generation is off or nothing has been learned yet.
 *
 * Learning happens here, right before it matters: when enough has changed
 * since the preferences were last written (three new edits or deletions in
 * this deck, or five anywhere), the helper model rewrites them from the
 * evidence before the run starts. A run that follows a round of editing
 * therefore already reflects it.
 */
export async function loadGenerationStyle(
  supabase: SupabaseClient,
  input: LoadGenerationStyleInput,
): Promise<GenerationStyle | undefined> {
  try {
    if (!(await isAdaptiveGenerationEnabled(supabase, input.userId))) return undefined;

    const [cards, signalResult, profileResult] = await Promise.all([
      loadShapedCards(supabase, input.projectId),
      supabase
        .from("card_style_signals")
        .select("kind, project_id, before, after, note, updated_at")
        .eq("user_id", input.userId)
        .order("updated_at", { ascending: false })
        .limit(SIGNALS_READ),
      supabase
        .from("generation_style_profiles")
        .select("id, project_id, guidance, signals_through")
        .eq("user_id", input.userId)
        .or(`project_id.is.null,project_id.eq.${input.projectId}`),
    ]);

    const signalRows = (signalResult.error ? [] : (signalResult.data ?? [])) as SignalRow[];
    const profileRows = (profileResult.error ? [] : (profileResult.data ?? [])) as ProfileRow[];
    const learnerProfile = profileRows.find((row) => !row.project_id);
    const deckProfile = profileRows.find((row) => row.project_id === input.projectId);
    let learner = cleanStyleGuidance(learnerProfile?.guidance);
    let deckLearned = cleanStyleGuidance(deckProfile?.guidance);

    const signals = usableStyleSignals(signalRows.flatMap((row) => toSignal(row) ?? []));
    const instructions = signalRows.filter((row) => row.kind === "instruction" && row.note);
    const isNew = (at: string, profile: ProfileRow | undefined) =>
      !profile?.signals_through || at > profile.signals_through;
    const evidenceTimes = [
      ...signals.map((signal) => ({ at: signal.at, projectId: signal.projectId })),
      ...instructions.map((row) => ({ at: row.updated_at, projectId: row.project_id })),
    ];
    const newInDeck = evidenceTimes.filter(
      (item) => item.projectId === input.projectId && isNew(item.at, deckProfile),
    ).length;
    const newAnywhere = evidenceTimes.filter((item) => isNew(item.at, learnerProfile)).length;
    const neverLearned = !learnerProfile && evidenceTimes.length >= MIN_STYLE_SIGNALS;
    const shouldLearn =
      !profileResult.error &&
      !input.skipLearning &&
      (newInDeck >= DECK_RELEARN_AFTER || newAnywhere >= LEARNER_RELEARN_AFTER || neverLearned);

    if (shouldLearn) {
      const otherDeckIds = [
        ...new Set(signals.map((signal) => signal.projectId).filter((id): id is string => Boolean(id) && id !== input.projectId)),
      ];
      const deckNames: Record<string, string> = {};
      if (otherDeckIds.length) {
        const { data: decks } = await supabase.from("projects").select("id, name").in("id", otherDeckIds.slice(0, 50));
        for (const deck of (decks ?? []) as Array<{ id: string; name: string }>) deckNames[deck.id] = deck.name;
      }
      const learned = await withTimeout(
        distillStylePreferences(
          {
            deck: { id: input.projectId, name: input.deckName ?? "This deck" },
            deckNames,
            signals,
            handWritten: cards.handWritten,
            deckInstructions: instructions.filter((row) => row.project_id === input.projectId).map((row) => row.note!),
            otherInstructions: instructions.filter((row) => row.project_id !== input.projectId).map((row) => row.note!),
            previous: { learner, deck: deckLearned },
          },
          llmConfig(),
        ),
        LEARN_TIMEOUT_MS,
      );
      if (learned) {
        learner = learned.learner;
        deckLearned = learned.deck;
        // A pass that fell back to counting keeps its place, so the model gets another go next run.
        if (learned.distilled) {
          const through = evidenceTimes.reduce<string | null>((latest, item) => newest(latest, item.at), null);
          await Promise.all([
            saveProfile(supabase, { userId: input.userId, projectId: null, existing: learnerProfile, guidance: learner, through }),
            saveProfile(supabase, { userId: input.userId, projectId: input.projectId, existing: deckProfile, guidance: deckLearned, through }),
          ]);
          await pruneSignals(supabase, input.userId);
        }
      }
    }

    const stats = measureDeckStyle(cards.shaped);
    const notes = deckStyleNotes(stats);
    const examples = stats.cards >= MIN_DECK_STYLE_CARDS ? selectStyleExamples(cards.shaped) : [];

    const style: GenerationStyle = {};
    if (learner.length) style.learner = learner;
    if (deckLearned.length || notes.length || examples.length) {
      style.deck = {
        ...(input.deckName ? { name: input.deckName } : {}),
        ...(deckLearned.length ? { learned: deckLearned } : {}),
        ...(notes.length ? { notes } : {}),
        ...(examples.length ? { examples } : {}),
      };
    }
    return hasGenerationStyle(style) ? style : undefined;
  } catch (error) {
    console.error("[generation-style] could not load a learned style", error);
    return undefined;
  }
}
