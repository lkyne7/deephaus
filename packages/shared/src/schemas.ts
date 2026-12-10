import { z } from "zod";

export const cardTypeSchema = z.enum(["basic", "cloze", "image-occlusion"]);
export type CardType = z.infer<typeof cardTypeSchema>;

// OpenAI's strict json_schema returns `null` for fields the model doesn't fill
// (e.g. `clozeText: null` on a basic card), so accept nullable strings here.
export const generatedCardSchema = z.object({
  type: cardTypeSchema,
  front: z.string().nullish(),
  back: z.string().nullish(),
  clozeText: z.string().nullish(),
  extra: z.string().nullish(),
  /**
   * Short verbatim excerpt of the source text this card tests. Used to
   * highlight the exact passage in the source document ("evidence span").
   */
  sourceQuote: z.string().nullish(),
  tags: z.array(z.string()).default([]),
  /**
   * Cloze cards: a list or sequence whose items share one number, revealed one
   * at a time in study (cards.one_by_one). Only kept when the run asks for it.
   */
  oneByOne: z.boolean().nullish(),
});

export type GeneratedCard = z.infer<typeof generatedCardSchema> & {
  /**
   * Source provenance attached programmatically after generation (never produced
   * by the model). Lets the processor link each card to the chunk it came from.
   */
  sourceRef?: string;
  chunkIndex?: number;
};

export const generatedCardsResponseSchema = z.object({
  cards: z.array(generatedCardSchema),
});

export type GeneratedCardsResponse = z.infer<typeof generatedCardsResponseSchema>;

export const cardMixSchema = z.enum(["basic", "cloze"]);
export type CardMix = z.infer<typeof cardMixSchema>;

export const detailLevelSchema = z.enum(["low", "medium", "high"]);
export type DetailLevel = z.infer<typeof detailLevelSchema>;

/**
 * How capable a model writes the cards. Higher levels write better cards and
 * use more of the person's usage limit per card (priced on the server); which
 * model serves each level stays on the server.
 */
export const qualityLevelSchema = z.enum(["low", "medium", "high"]);
export type QualityLevel = z.infer<typeof qualityLevelSchema>;

/**
 * Preset that steers what the generator emphasizes. Replaces the older
 * free-text focus prompt with a fixed set of high-signal options.
 */
export const focusPresetSchema = z.enum([
  "balanced",
  "exam",
  "concepts",
  "definitions",
  "application",
]);
export type FocusPreset = z.infer<typeof focusPresetSchema>;

export const DEFAULT_FOCUS_PRESET: FocusPreset = "balanced";

/** Upper bound for free-text generation instructions typed in the Create composer. */
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 2000;
/** Longest deck style guide (lasting card-writing instructions). */
export const MAX_STYLE_GUIDE_CHARS = 1500;

export interface FocusPresetOption {
  value: FocusPreset;
  label: string;
  description: string;
  /**
   * Instruction injected into the generation prompt. Empty for "balanced",
   * which uses the model's default high-yield behavior.
   */
  prompt: string;
}

export const FOCUS_PRESET_OPTIONS: FocusPresetOption[] = [
  {
    value: "balanced",
    label: "Balanced",
    description: "Balanced cards from the most useful content",
    prompt: "",
  },
  {
    value: "exam",
    label: "Exam",
    description: "High-yield cards for tests and assessments",
    prompt:
      "Prioritize high-yield, testable material most likely to appear on exams and assessments: facts, distinctions, and commonly tested details. Skip trivia unlikely to be assessed.",
  },
  {
    value: "concepts",
    label: "Concepts",
    description: "Main ideas, frameworks, and principles",
    prompt:
      "Prioritize the main ideas, frameworks, models, and underlying principles. Emphasize conceptual understanding and how ideas relate over isolated facts or vocabulary.",
  },
  {
    value: "definitions",
    label: "Definitions",
    description: "Key vocabulary, terminology, and meanings",
    prompt:
      "Prioritize key vocabulary, terminology, and precise definitions. Each card should test the meaning of an important term or the term for a given definition.",
  },
  {
    value: "application",
    label: "Application",
    description: "Case-based or problem-solving cards",
    prompt:
      "Prioritize application over recall: write case-based, scenario, and problem-solving cards that require applying concepts to new situations, working through examples, or reasoning to an answer.",
  },
];

/** Resolve a focus preset value to its full option (falls back to the default). */
export function focusPresetOption(preset?: FocusPreset | null): FocusPresetOption {
  return (
    FOCUS_PRESET_OPTIONS.find((option) => option.value === preset) ??
    FOCUS_PRESET_OPTIONS[0]!
  );
}

/**
 * The focus instruction to inject into a generation prompt, resolved from the
 * new preset first and falling back to any legacy free-text focus prompt.
 * Returns `undefined` when no specific steering applies (default behavior).
 */
export function resolveFocusInstruction(settings: {
  focusPreset?: FocusPreset | null;
  focusPrompt?: string | null;
}): string | undefined {
  if (settings.focusPreset) {
    const prompt = focusPresetOption(settings.focusPreset).prompt.trim();
    return prompt || undefined;
  }
  const legacy = settings.focusPrompt?.trim();
  return legacy || undefined;
}

const generationSettingsBaseSchema = z.object({
  cardMix: z.union([cardMixSchema, z.literal("both")]).default("basic"),
  /**
   * Text card types to generate (front/back and/or fill-in-the-blank). When
   * present this supersedes cardMix; cardMix is kept as the primary type for
   * backward compatibility with older clients and stored project settings.
   */
  cardTypes: z.array(cardMixSchema).optional(),
  /**
   * Make image-occlusion cards from the labelled diagrams in a source, on top
   * of the text cards ("Image Occlusion" under Card types). Off by default.
   */
  autoImageOcclusion: z.boolean().optional(),
  /**
   * Let the model add short hints to cloze deletions when helpful
   * (Anki `{{c1::answer::hint}}` syntax). Ignored for non-cloze cards.
   */
  clozeHints: z.boolean().optional(),
  /**
   * Let the model write a list or sequence as one cloze card whose items share
   * one number, revealed one at a time in study (AnKing's "One by one").
   */
  clozeOneByOne: z.boolean().optional(),
  /** Auto-generate flat topic/source tags on new cards. Defaults to true. */
  autoTags: z.boolean().optional(),
  detailLevel: detailLevelSchema.default("medium"),
  /** Model strength for generation; defaults to medium. */
  qualityLevel: qualityLevelSchema.optional(),
  /** @deprecated Use detailLevel. Kept for legacy project settings. */
  density: z.number().min(1).max(20).optional(),
  /** Preset that steers what the generator emphasizes. */
  focusPreset: focusPresetSchema.optional(),
  /** @deprecated Use focusPreset. Legacy free-text focus steering. */
  focusPrompt: z.string().optional(),
  /**
   * Free-text instructions for a single generation run (Create composer).
   * Applied on top of the focus preset; never inherited by later runs.
   */
  customInstructions: z.string().max(MAX_CUSTOM_INSTRUCTIONS_CHARS).optional(),
  /**
   * The deck's lasting card-writing instructions ("always cloze, British
   * spelling"), set from the Create chat or its settings. Unlike
   * customInstructions, every later run and chat write follows it.
   */
  styleGuide: z.string().max(MAX_STYLE_GUIDE_CHARS).optional(),
  desiredRetention: z.number().min(0.7).max(0.97).default(0.9),
  newCardsPerDay: z.number().int().min(0).max(200).default(10),
  /** Deck-level FSRS weights (e.g. imported from an Anki preset). */
  fsrsParams: z.array(z.number()).optional(),
  /** When true, desiredRetention and newCardsPerDay follow the user's global profile settings. */
  useGlobalFsrsSettings: z.boolean().optional(),
  /**
   * A paused deck stays in the library but is left out of today's totals and
   * the combined review. It can still be studied from its own page.
   */
  paused: z.boolean().optional(),
  /**
   * Review order and limits (see review-order.ts). Each is optional: a deck
   * that hasn't set one, or that follows the study defaults, uses the default.
   */
  spaceOutSiblings: z.boolean().optional(),
  newCardPosition: z.enum(["after", "mixed", "before"]).optional(),
  reviewSortOrder: z.enum(["due", "retrievability", "random"]).optional(),
  maxReviewsPerDay: z.number().int().min(0).max(9999).nullable().optional(),
});

export type GenerationSettings = {
  cardMix: CardMix;
  /** Resolved set of text card types to generate (always at least one entry). */
  cardTypes: CardMix[];
  autoImageOcclusion: boolean;
  clozeHints: boolean;
  clozeOneByOne: boolean;
  autoTags: boolean;
  detailLevel: DetailLevel;
  qualityLevel: QualityLevel;
  density?: number;
  focusPreset?: FocusPreset;
  focusPrompt?: string;
  customInstructions?: string;
  styleGuide?: string;
  desiredRetention: number;
  newCardsPerDay: number;
  fsrsParams?: number[];
  useGlobalFsrsSettings?: boolean;
  paused?: boolean;
  spaceOutSiblings?: boolean;
  newCardPosition?: "after" | "mixed" | "before";
  reviewSortOrder?: "due" | "retrievability" | "random";
  maxReviewsPerDay?: number | null;
};

/** Stored/raw project settings (may include legacy cardMix "both"). */
export const generationSettingsSchema = generationSettingsBaseSchema;

export const generationSettingsPartialSchema = generationSettingsBaseSchema.partial();

/** Dedupe + preserve order, keeping only valid text card types. */
function dedupeCardTypes(types: CardMix[]): CardMix[] {
  const seen = new Set<CardMix>();
  const out: CardMix[] = [];
  for (const t of types) {
    if (t !== "basic" && t !== "cloze") continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/**
 * Resolve which text card types should be generated, reconciling the new
 * `cardTypes` array with the legacy `cardMix` ("both" → basic + cloze).
 */
export function resolveTextCardTypes(raw: {
  cardTypes?: CardMix[] | null;
  cardMix?: CardMix | "both" | null;
}): CardMix[] {
  // An explicit array — even an empty one — is an intentional choice. An empty
  // array means "no text cards" (including legacy image-occlusion-only settings).
  if (Array.isArray(raw.cardTypes)) {
    return dedupeCardTypes(raw.cardTypes);
  }
  // Legacy settings without cardTypes: derive from the older cardMix field.
  if (raw.cardMix === "both") return ["basic", "cloze"];
  if (raw.cardMix === "cloze") return ["cloze"];
  return ["basic"];
}

export function parseGenerationSettings(raw: unknown): GenerationSettings {
  const data = generationSettingsBaseSchema.parse(raw ?? {});
  const detailLevel =
    data.detailLevel ??
    (data.density != null
      ? data.density <= 3
        ? "low"
        : data.density <= 7
          ? "medium"
          : "high"
      : "medium");
  const cardTypes = resolveTextCardTypes(data);
  return {
    ...data,
    cardMix: cardTypes[0] ?? "basic",
    cardTypes,
    autoImageOcclusion: data.autoImageOcclusion ?? false,
    clozeHints: data.clozeHints ?? false,
    clozeOneByOne: data.clozeOneByOne ?? false,
    autoTags: data.autoTags ?? true,
    detailLevel,
    qualityLevel: data.qualityLevel ?? "medium",
    customInstructions: data.customInstructions?.trim() || undefined,
    styleGuide: data.styleGuide?.trim() || undefined,
  };
}

export function mergeGenerationSettingsPatch(
  patch?: z.infer<typeof generationSettingsPartialSchema>,
): GenerationSettings | undefined {
  if (!patch) return undefined;
  return parseGenerationSettings({
    cardMix: "basic",
    detailLevel: "medium",
    desiredRetention: DEFAULT_DESIRED_RETENTION,
    newCardsPerDay: DEFAULT_NEW_CARDS_PER_DAY,
    ...patch,
  });
}

export const DEFAULT_DESIRED_RETENTION = 0.9;
export const DEFAULT_NEW_CARDS_PER_DAY = 10;

export const jobStatusSchema = z.enum([
  "pending",
  "uploaded",
  "extracting",
  "chunking",
  "generating",
  "ready",
  "failed",
]);

export type JobStatus = z.infer<typeof jobStatusSchema>;

export const sourceTypeSchema = z.enum([
  "text",
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "video",
  "youtube",
  "topic",
  "notion",
  "website",
]);
export type SourceType = z.infer<typeof sourceTypeSchema>;

export const MAX_SOURCE_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
/** Hybrid extraction uploads PDFs directly to private storage. */
export const MAX_PDF_BYTES = 1024 * 1024 * 1024;
/** Anki .apkg packages are media-heavy and can be far larger than other sources. */
export const MAX_APKG_BYTES = 10 * 1024 * 1024 * 1024;

export interface Project {
  id: string;
  user_id: string;
  name: string;
  deck_name: string;
  settings: GenerationSettings;
  created_at: string;
  updated_at: string;
}

export interface Source {
  id: string;
  user_id: string;
  /** Owning deck; null for standalone notes. */
  project_id: string | null;
  type: SourceType;
  title?: string | null;
  raw_text: string | null;
  storage_path: string | null;
  external_url?: string | null;
  page_count: number | null;
  /** Parent note for Notion-style nesting; null at the root. */
  parent_id?: string | null;
  position?: number;
  icon?: string | null;
  is_favorite?: boolean;
  edited_content?: unknown;
  content_edited_at?: string | null;
  created_at: string;
}

export interface GenerationJob {
  id: string;
  source_id: string;
  credit_transaction_id?: string | null;
  plan_priority?: number;
  status: JobStatus;
  error: string | null;
  token_usage: number | null;
  progress: number;
  created_at: string;
  updated_at: string;
  /** Stop was asked for. */
  cancel_requested_at?: string | null;
  /** A run over several sources: the sources still to run after this job (the server starts them in turn). */
  queued_source_ids?: string[] | null;
  /** The job the server started for the next source once this one finished. */
  next_job_id?: string | null;
  /** Why the next source didn't start. */
  chain_error?: string | null;
  /**
   * Sections the run ended without writing (it was stopped, reached the usage
   * limit, was cut off, or the model failed on them). A run with any can be
   * continued over exactly those; null once it was, or when none were left.
   */
  unfinished_chunks?: number[] | null;
  /** Source sections the run set out to write, and how many are written; null when not counted. */
  sections_total?: number | null;
  sections_done?: number | null;
}

/** What a finished job of a run over several sources leads to. */
export type GenerationRunStep =
  /** The next source is starting on the server. */
  | { kind: "wait" }
  /** Follow this job next. */
  | { kind: "next"; jobId: string }
  /** The run is over: this was the last source, it was stopped, or the next couldn't start. */
  | { kind: "end"; note?: string };

/** How long a finished job may wait for the server to start the next source before the run counts as over. */
export const GENERATION_RUN_NEXT_WAIT_MS = 120_000;

/**
 * Where a run goes after one of its jobs finished (`status: "ready"`), given
 * how long the client has seen it finished. Shared by every app that follows runs.
 */
export function nextInGenerationRun(
  job: Pick<GenerationJob, "status" | "queued_source_ids" | "next_job_id" | "chain_error" | "cancel_requested_at">,
  waitedMs: number,
): GenerationRunStep {
  const queued = job.queued_source_ids ?? [];
  if (job.status !== "ready" || queued.length === 0 || job.cancel_requested_at) return { kind: "end" };
  if (job.next_job_id) return { kind: "next", jobId: job.next_job_id };
  const left = `${queued.length} more ${queued.length === 1 ? "source" : "sources"}`;
  if (job.chain_error) return { kind: "end", note: `${left} didn't start: ${job.chain_error}` };
  if (waitedMs > GENERATION_RUN_NEXT_WAIT_MS) return { kind: "end", note: `${left} didn't start. Ask again to make their cards.` };
  return { kind: "wait" };
}

export interface DraftCard {
  id: string;
  job_id: string;
  type: CardType;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  /** Cloze cards: in study, the asked blanks are revealed one at a time (AnKing "One by one"). */
  one_by_one?: boolean;
  tags: string[];
  sort_order: number;
  user_edited: boolean;
  /** Structured link to the source segment this card was generated from. */
  source_chunk_id?: string | null;
  /** Denormalized human label of the source segment (e.g. "PDF::Page3"). */
  source_ref?: string | null;
  /** Verbatim excerpt of the source passage this card was generated from. */
  source_quote?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TextChunk {
  text: string;
  sourceRef: string;
  index: number;
}

/** A persisted source segment (mirrors the `source_chunks` table). */
export interface SourceChunkRecord {
  id: string;
  source_id: string;
  chunk_index: number;
  source_ref: string;
  label: string | null;
  content: string;
  page_start: number | null;
  page_end: number | null;
  char_count: number | null;
  token_count: number | null;
  created_at: string;
}

/** Resolved "View source" payload for a single card. */
export interface CardSourceLocation {
  sourceId: string;
  sourceType: SourceType;
  sourceRef: string | null;
  label: string | null;
  content: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  /** Rendered page/slide image (data URL) for PDF/PPTX sources, when available. */
  pageImageUrl: string | null;
  /** Deep link to the original (e.g. a timestamped YouTube URL), when available. */
  externalUrl: string | null;
}

/**
 * The highest cloze number a card may use ({{c1::}} … {{c99::}}); each number is
 * its own study card. Image-occlusion groups share the limit. The database's
 * study functions hold gaps 0–99 as a bit(100) mask, so raising this needs a
 * migration there too.
 */
export const MAX_CLOZE_DELETIONS = 99;
export const MAX_CARD_IMAGE_BYTES = 5 * 1024 * 1024;
export const CARD_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;
/** Audio clips on cards: mp3 (also TTS output), m4a/aac (mobile recordings), ogg, wav, webm (web recordings). */
// Uploads pass through a Vercel function, whose request body cap is 4.5 MB; 4 MiB
// leaves room for the multipart envelope.
export const MAX_CARD_AUDIO_BYTES = 4 * 1024 * 1024;
/** Recorders stop here, which keeps a clip well under MAX_CARD_AUDIO_BYTES at 128 kbps. */
export const MAX_AUDIO_RECORDING_SECONDS = 3 * 60;
/** Voice prompts are spoken instructions, not lectures; recorders stop here. */
export const MAX_VOICE_PROMPT_SECONDS = 2 * 60;

/** Why an audio clip of this size can't be uploaded, or null when it fits. */
export function cardAudioSizeError(bytes: number): string | null {
  if (bytes <= MAX_CARD_AUDIO_BYTES) return null;
  const limit = MAX_CARD_AUDIO_BYTES / (1024 * 1024);
  return `Audio clips can be up to ${limit} MB (this one is ${(bytes / (1024 * 1024)).toFixed(1)} MB). Trim or compress it and try again.`;
}
export const CARD_AUDIO_MIME_TYPES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
] as const;
/** Longest text sent to text-to-speech in one request. */
export const MAX_TTS_CHARS = 4096;
/**
 * Read-aloud voices (ElevenLabs premade voices). `id` is what clients send and
 * store; the server maps it to the provider's voice ID.
 */
export const TTS_VOICES = [
  { id: "sarah", label: "Sarah (American)" },
  { id: "matilda", label: "Matilda (American)" },
  { id: "alice", label: "Alice (British)" },
  { id: "lily", label: "Lily (British)" },
  { id: "brian", label: "Brian (American)" },
  { id: "eric", label: "Eric (American)" },
  { id: "george", label: "George (British)" },
  { id: "daniel", label: "Daniel (British)" },
] as const;
export type TtsVoice = (typeof TTS_VOICES)[number]["id"];
export const DEFAULT_TTS_VOICE: TtsVoice = "sarah";
/**
 * The OpenAI voice names older phone builds and saved preferences still send,
 * mapped to the closest current voice.
 */
const LEGACY_TTS_VOICES: Record<string, TtsVoice> = {
  alloy: "sarah",
  ash: "brian",
  coral: "matilda",
  echo: "eric",
  fable: "george",
  nova: "lily",
  onyx: "daniel",
  sage: "alice",
  shimmer: "sarah",
};
/** A current voice for any stored or submitted voice name, defaulting when unknown. */
export function resolveTtsVoice(id: unknown): TtsVoice {
  if (typeof id !== "string") return DEFAULT_TTS_VOICE;
  if (TTS_VOICES.some((voice) => voice.id === id)) return id as TtsVoice;
  return LEGACY_TTS_VOICES[id] ?? DEFAULT_TTS_VOICE;
}
/** Server-side pricing: characters of spoken text per internal AI credit (ElevenLabs bills per character). Never shown. */
export const TTS_CHARS_PER_CREDIT = 40;
/** Credits for a clip: one per started 40 characters, at least one. */
export function speechCredits(text: string): number {
  return Math.max(1, Math.ceil(text.length / TTS_CHARS_PER_CREDIT));
}
/**
 * The most cards one source run keeps. Every section of a longer source still
 * gets cards: each section's target is scaled down so the run fits.
 */
export const MAX_CARDS_PER_JOB = 5000;
/** Max PDF pages or PPTX slides processed for notes, image extraction, and occlusion. */
export const MAX_SOURCE_DOCUMENT_PAGES = 2000;
export const CHUNK_TARGET_CHARS = 6000;
export const CHUNK_OVERLAP_CHARS = 400;
