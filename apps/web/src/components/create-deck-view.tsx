"use client";

import { useRouter } from "next/navigation";
import { analytics } from "@/lib/analytics/client";
import { fitDeckName } from "@/lib/projects/deck-name";
import { consumeAutoSend } from "@/lib/create/auto-send";
import { clearCreateHandoff, peekCreateHandoff } from "@/lib/create/handoff";
import { useGenerationPreferences } from "@/lib/generation-preferences/client";
import {
  choiceFromSettings,
  choiceSettingsPatch,
  DEFAULT_GENERATION_CHOICE,
  readNewDeckChoice,
  writeNewDeckChoice,
  type GenerationChoice,
} from "@/lib/create/generation-choice";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  detailFields,
  parseGenerationSettings,
  DEFAULT_FOCUS_PRESET,
  MAX_CUSTOM_INSTRUCTIONS_CHARS,
  type CardRegion,
  type FocusPreset,
  type TargetExam,
  type DetailChoice,
  type QualityLevel,
  type DraftCard,
  type ImageOcclusionData,
  type GenerationCardType,
  type GenerationSettings,
  GENERATION_CARD_TYPE_OPTIONS,
  cardTypeLabel,
  type CardType,
  type CardSort,
  isCardSort,
  tallyAgentChange,
  type AgentStartedRun,
  type FollowedTurn,
  type SequencedAgentEvent,
  decodeCardEntities,
  stripClozeMarkup,
  unescapeCardText,
} from "@deephaus/shared";
import { AnkiImportOverlay } from "@/components/anki-import-overlay";
import type { DeckImportMode } from "@/components/deck-import-view";
import { CreateLeftSkeleton, CreateWorkspaceSkeleton } from "@/components/create/create-skeleton";
import { LEFT_WIDTH, useLeftPane } from "@/components/create/left-pane";
import { CardPanelEmptyPreview, CreateWelcome } from "@/components/create/create-empty";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { CardEditorContent, type OverlayCard } from "@/components/card-edit-overlay";
import type { CreateComposerParams } from "@/lib/decks/create-link";
import {
  SourceImageOcclusionDialog,
  type SourceImageOcclusionTarget,
} from "@/components/image-occlusion/source-image-occlusion-dialog";
import {
  SourceDocumentEditor,
  type SourceImageSelection,
} from "@/components/source-document-editor";
import { SourceFileViewer } from "@/components/source-file-viewer";
import type { PageCardMark } from "@/components/source-viewer/pdf-document-viewer";
import { SourcePicker } from "@/components/create/source-picker";
import { PaneSplitter, usePaneWidth } from "@/components/create/pane-splitter";
import { createDraftStore, type DraftStore } from "@/components/create/draft-store";
import {
  CreateCardsPane,
  type CardAiAction,
  type CardListFilter,
  type CreateListCard,
} from "@/components/create/create-cards-pane";
import {
  CreateComposer,
  type CreateComposerHandle,
  type GenerationControls,
} from "@/components/create/create-composer";
import {
  CreateThread,
  latestThreadLine,
  type AgentChanges,
  type AgentThreadMessage,
  type ThreadMessage,
  type ThreadSourceRef,
} from "@/components/create/create-thread";
import { DeckMenu } from "@/components/create/deck-menu";
import { StyleGuideDialog } from "@/components/create/style-guide-dialog";
import { ReplyFeedbackDialog } from "@/components/create/reply-feedback-dialog";
import type { ReplyRating } from "@/lib/create-agent/feedback";
import { blankReply, restoreConversation, serializeConversation, unshownTurns } from "@/components/create/thread-storage";
import {
  attachmentIcon,
  attachmentTitle,
  newAttachmentId,
  suggestDeckName,
  type ComposerAttachment,
} from "@/components/create/composer-sources";
import { CREATE_CHAT_SUGGESTIONS } from "@/lib/create/chat-suggestions";
import {
  agentHistory,
  cancelAgentTurn,
  recentAgentTurns,
  resumeAgentTurn,
  sendAgentTurn,
} from "@/lib/create-agent/client";
import { deckWorkedOn } from "@/lib/create-agent/deck-activity";
import { replyEnded, replyStarted } from "@/lib/create-agent/replying-decks";
import type { AgentRequest } from "@/lib/create-agent/events";
import type { AgentAddedSource, AgentEvent, AgentView } from "@/lib/create-agent/events";
import type { AgentApplyResponse, AgentPickItem } from "@deephaus/shared";
import { generateCardMnemonicApi, regenerateCardApi } from "@/lib/cards/card-ai-actions-client";
import { updateCardApi } from "@/lib/cards/update";
import { deleteSourceApi } from "@/lib/sources/delete-source-client";
import { DeckActionsMenu } from "@/components/deck-actions-menu";
import { Hint } from "@/components/ui/hover-hint";
import type { SourceCardLink } from "@/components/source-card-links";
import { PageHeaderSlot } from "@/components/page-header-context";
import type { TopbarMenuItem } from "@/components/topbar-more-menu";
import { cardPreviewText, type BrowseCardRow, type BrowseCardState } from "@/lib/browse/cards";
import {
  fetchDeckSources,
  sourceHasOriginal,
  type DeckSource,
} from "@/lib/sources/deck-sources";
import { deckHref } from "@/lib/decks/deck-link";
import { readJson as readApiJson } from "@/lib/background-tasks/api";
import { useBackgroundTasks, type BackgroundTask } from "@/lib/background-tasks/context";
import { isAiCreditsExhaustedMessage } from "@/lib/credits/exhausted-message";
import { useUsageLimitCopy } from "@/lib/credits/use-usage-limit";
import { useSettings } from "@/components/settings/settings-context";
import { prefetchSourceDocument } from "@/lib/sources/source-document-cache";
import { sourceTypeIconClass, sourceTypeLabel } from "@/lib/sources/file-types";
import { hasBatch, taskJobIds, useNewCardReview } from "@/lib/create/new-card-review";
import { forgetCreateDeck, pickResumeDeck, readLastCreateDeck, rememberCreateDeck } from "@/lib/create/last-deck";
import { cardEditorKey, mergeRefreshedPage, withBumpedRevisions } from "@/lib/create/card-list";
import { apiFetch } from "@/lib/api/fetch";
import { cacheKeys } from "@/lib/client-cache/keys";
import { mutate as mutateSwr } from "swr";
import { isBlockRef, type SourceSection } from "@/lib/sources/section-names";
import { isAuthNetworkError } from "@/lib/auth-errors";
import "@/components/rich-text/rich-text.css";
import "@/components/create/create-chat.css";

type DeckOption = { id: string; name: string };
type SourceViewTab = "notes" | "original";

const NEW_DECK_VALUE = "__new__";

/** Decks worked on in Create, the latest first: where a bare /create resumes without a stored deck. */
async function fetchCreateRecentIds(): Promise<string[]> {
  try {
    const res = await apiFetch(cacheKeys.createRecents, { credentials: "include" });
    const data = await readJson<{ decks?: Array<{ id: string }> }>(res);
    return (data.decks ?? []).map((deck) => deck.id);
  } catch {
    return [];
  }
}
const CARD_PAGE_SIZE = 50;

/** Column widths in px, remembered in this browser. The card list takes what's left. */
const SIDE_WIDTH_KEY = "dh-create-side-width";
const SIDE_WIDTH = { initial: 380, min: 320, max: 820 };
/** At or below this width the page shows one column at a time. */
const NARROW_WIDTH = 720;
/** Narrowest the card list gets before the open card floats over it to make room. */
const CARDS_MIN_WIDTH = 280;
/** How long the card panel takes to slide in or out (matches --motion-panel in globals.css). */
const CARD_PANEL_MOTION_MS = 180;
/** Pause after typing before a card search runs. */
const SEARCH_DELAY_MS = 250;
/** Cards of the New list fetched per page. */
const BATCH_CARD_LIMIT = 200;
/** How long a deletion can be undone before it's final. */
const UNDO_WINDOW_MS = 8000;
/** Most cards the batch delete endpoint takes at once. */
const DELETE_BATCH_SIZE = 500;

/** What one assistant reply (and the suggestions accepted from it) changed, for its Undo. */
type AgentChangeRecord = {
  before: Map<string, AssistantSnapshot>;
  created: string[];
  editedIds: Set<string>;
  suspended: Set<string>;
  moved: Set<string>;
  changes: AgentChanges;
  /** When set, deleted cards are collected here instead of going to the undo toast one event at a time. */
  deferredDeletes?: string[];
};
/** Settle time before a conversation change is saved. */
const CONVERSATION_SAVE_DELAY_MS = 800;
/** A conversation that couldn't be read is tried again after this long, doubling up to the longest wait. */
const CONVERSATION_RETRY_MS = 2000;
const CONVERSATION_RETRY_MAX_MS = 30_000;
/** How often a reply waiting to be picked back up looks whether the current one has ended. */
const TURN_WAIT_MS = 300;
/** Generation control changes settle before they're saved to the deck. */
const CHOICE_SAVE_DELAY_MS = 500;
/** What a new deck starts with before any choice has been remembered. */
const DEFAULT_CHOICE = DEFAULT_GENERATION_CHOICE;
/** Whether linked-card highlights are shown in the Create source document. */
const HIGHLIGHTS_STORAGE_KEY = "dh-create-show-card-highlights";
/** Suggested edits offered above the composer once a deck has cards. */
const EDIT_SUGGESTION_COUNT = 3;
/** Most selected card ids sent with a chat message (the agent route takes 500). */
const MAX_VIEW_SELECTED_IDS = 500;
/** How much of the card list's search the assistant is told. */
const MAX_VIEW_SEARCH_CHARS = 200;
/** The card list's sort, remembered across decks and visits. */
const CARD_SORT_STORAGE_KEY = "dh-create-card-sort";
/** Newest first, so what was just made is at the top of the list. */
const DEFAULT_CREATE_CARD_SORT: CardSort = "newest";

/** What the left pane shows: the source being read, or the conversation. */
type LeftTab = "source" | "chat";
/** The one pane shown at a time on narrow pages. */
type NarrowPane = "left" | "cards" | "card";

/** Which cards the middle column asks the server for. */
type CardQuery = {
  filter: CardListFilter;
  search: string;
  sort: CardSort;
  /** Only cards with this tag or its subtags. */
  tag: string;
  /** Only active or only suspended cards. */
  state: BrowseCardState | "";
  sourceId: string | null;
  jobIds: string[];
  /** Cards the assistant wrote, which the New list shows with the runs' cards. */
  cardIds: string[];
  /**
   * The New list leaves out cards already opened when it was switched to.
   * Cards opened while it's showing stay put, so the list doesn't jump.
   */
  seenIds: string[];
};
const DEFAULT_CARD_QUERY: CardQuery = {
  filter: "all",
  search: "",
  sort: DEFAULT_CREATE_CARD_SORT,
  tag: "",
  state: "",
  sourceId: null,
  jobIds: [],
  cardIds: [],
  seenIds: [],
};

/** The sort the list was last left on, if one was saved. */
function storedCardSort(): CardSort | null {
  try {
    const stored = window.localStorage.getItem(CARD_SORT_STORAGE_KEY);
    return isCardSort(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Sources sent together that wait to finish processing before one generation run. */
type PendingGeneration = {
  messageId: string;
  projectId: string;
  deckName: string;
  settings: Partial<GenerationSettings>;
  sourceTaskIds: string[];
};

function messageId(): string {
  return `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A selected passage as a short chip label. */
function quotePreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 60 ? `“${flat.slice(0, 59)}…”` : `“${flat}”`;
}

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

async function readJson<T>(res: Response): Promise<T> {
  return readApiJson<T>(res);
}

function friendlyError(err: unknown, fallback: string): string {
  if (isAuthNetworkError(err as { message?: string; name?: string })) {
    return "Could not reach the server. Check your connection and try again.";
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

function draftToOverlayCard(card: DraftCard): OverlayCard {
  return {
    id: card.id,
    type: card.type,
    front: card.front,
    back: card.back,
    cloze_text: card.cloze_text,
    extra: card.extra,
    occlusion_data: card.occlusion_data,
    one_by_one: card.one_by_one === true,
    tags: card.tags ?? [],
    source_ref: card.source_ref ?? null,
    source_quote: card.source_quote ?? null,
    // Known once something rewrote the card here: an unsaved draft on this
    // device from before that is then not restored over the rewrite.
    updated_at: card.updated_at || undefined,
  };
}

function browseRowToDraft(row: BrowseCardRow): CreateListCard {
  return {
    id: row.id,
    job_id: row.job_id ?? "",
    source_id: row.source_id ?? null,
    type: row.type,
    front: row.front,
    back: row.back,
    cloze_text: row.cloze_text,
    extra: row.extra,
    occlusion_data: row.occlusion_data,
    one_by_one: row.one_by_one === true,
    tags: row.tags ?? [],
    sort_order: row.sort_order,
    user_edited: row.user_edited,
    source_ref: row.source_ref ?? null,
    source_quote: row.source_quote ?? null,
    created_at: row.created_at ?? "",
    updated_at: "",
  };
}

/** Map a POST /api/cards row into the Create queue DraftCard shape. */
function apiCardToDraft(card: {
  id: string;
  job_id?: string | null;
  type: DraftCard["type"];
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
  occlusion_data?: unknown;
  one_by_one?: boolean | null;
  tags?: string[] | null;
  sort_order?: number | null;
  user_edited?: boolean | null;
  source_ref?: string | null;
  source_quote?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}): DraftCard {
  return {
    id: card.id,
    job_id: card.job_id ?? "",
    type: card.type,
    front: card.front ?? null,
    back: card.back ?? null,
    cloze_text: card.cloze_text ?? null,
    extra: card.extra ?? null,
    occlusion_data: card.occlusion_data,
    one_by_one: card.one_by_one === true,
    tags: card.tags ?? [],
    sort_order: card.sort_order ?? 0,
    user_edited: card.user_edited ?? true,
    source_ref: card.source_ref ?? null,
    source_quote: card.source_quote ?? null,
    created_at: card.created_at ?? "",
    updated_at: card.updated_at ?? "",
  };
}

/** Editable fields captured before an assistant run so Undo can restore them. */
type AssistantSnapshot = Pick<DraftCard, "front" | "back" | "cloze_text" | "extra" | "tags">;

function snapshotOf(card: DraftCard): AssistantSnapshot {
  return {
    front: card.front,
    back: card.back,
    cloze_text: card.cloze_text,
    extra: card.extra,
    tags: [...card.tags],
  };
}

/** Short plain-text preview used in the assistant scope label. */
function cardScopePreview(card: DraftCard): string {
  const text = unescapeCardText(
    decodeCardEntities(stripClozeMarkup(cardPreviewText(card)).replace(/<[a-z/!][^>]*>/gi, " ")),
  )
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

/** How often the card list refreshes while a reply left mid-turn may still be saving changes. */
const LEFT_TURN_REFRESH_MS = 8000;

type LoadDeckCardsOptions = {
  /** Append the next page (infinite scroll). */
  append?: boolean;
  /** Refresh without swapping the list for a skeleton (keeps scroll + mounted rows). */
  soft?: boolean;
  /**
   * With soft: keep pages already loaded beyond the first page (generation).
   * Without: replace the list entirely (deck switch).
   */
  preserveLoaded?: boolean;
};

type Props = {
  initialDeckId?: string | null;
  initialSourceId?: string | null;
  initialImportMode?: DeckImportMode | null;
  /** Text to start the composer with, from `/create?prompt=`. */
  initialPrompt?: string | null;
  /** Composer choices made on the deck page, from `/create?detail=&focus=&intent=`. */
  initialComposer?: CreateComposerParams;
  /** No longer shown: the empty Create page has a plain title. */
  greetingName?: string | null;
  /** From Explain's "Show in source": focus this card and scroll to its quote. */
  initialCardId?: string | null;
  /** From `/create?new=1`: a "New deck" link, so don't reopen the last deck. */
  initialNew?: boolean;
};

export function CreateDeckView({
  initialDeckId = null,
  initialSourceId = null,
  initialCardId = null,
  initialImportMode = null,
  initialPrompt = null,
  initialComposer,
  initialNew = false,
}: Props) {
  const router = useRouter();
  const {
    tasks,
    dismissTask,
    getTaskForProject,
    setInlineProjectId,
    startDeckGeneration,
    startMultiSourceGeneration,
    stopGeneration,
    continueGeneration,
    followGenerationRun,
  } = useBackgroundTasks();
  const { openSettings } = useSettings();
  const [deckName, setDeckName] = useState("");
  /** The deck's lasting card-writing instructions (its style guide). */
  const [styleGuide, setStyleGuide] = useState("");
  const [styleGuideOpen, setStyleGuideOpen] = useState(false);
  /** The reply whose thumbs-down is being explained, and whether ratings are being learned from. */
  const [feedbackFor, setFeedbackFor] = useState<string | null>(null);
  const [feedbackLearningOff, setFeedbackLearningOff] = useState(false);
  /** A passage selected in a source and attached to the next message. */
  const [quotedPassage, setQuotedPassage] = useState<{
    sourceId: string | null;
    sourceTitle: string | null;
    text: string;
  } | null>(null);
  const [detailLevel, setDetailLevel] = useState<DetailChoice>(initialComposer?.detail ?? "medium");
  const [qualityLevel, setQualityLevel] = useState<QualityLevel>("medium");
  const [selectedTypes, setSelectedTypes] = useState<Set<GenerationCardType>>(
    () => new Set<GenerationCardType>(["basic"]),
  );
  const [focusPreset, setFocusPreset] = useState<FocusPreset>(
    initialComposer?.focus ?? DEFAULT_FOCUS_PRESET,
  );
  const [targetExam, setTargetExam] = useState<TargetExam | null>(null);
  const [region, setRegion] = useState<CardRegion | null>(null);
  const [clozeHints, setClozeHints] = useState(true);
  const [clozeOneByOne, setClozeOneByOne] = useState(false);
  const [imageOcclusion, setImageOcclusion] = useState(false);
  const [autoTags, setAutoTags] = useState(true);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [existingDecks, setExistingDecks] = useState<DeckOption[]>([]);
  /**
   * A bare /create (the sidebar, a back link) reopens the deck last open here.
   * Links that start something (a prompt, an import, a source, "New deck")
   * keep their own start.
   */
  const resumeOnLoadRef = useRef(
    !initialDeckId &&
      !initialNew &&
      !initialPrompt &&
      !initialImportMode &&
      !initialSourceId &&
      !initialComposer?.intent,
  );
  const [resuming, setResuming] = useState(resumeOnLoadRef.current);
  /** Cards matching the list's current filter (paging). */
  const [totalCards, setTotalCards] = useState(0);
  /** Every card in the deck, whatever the list shows. */
  const [deckTotal, setDeckTotal] = useState(0);
  const [cardsLoading, setCardsLoading] = useState(false);
  /** The deck whose card list has loaded at least once (cardsLoading starts false, before any load). */
  const [cardsLoadedFor, setCardsLoadedFor] = useState<string | null>(null);
  const [cardsRefreshing, setCardsRefreshing] = useState(false);
  const [loadingMoreCards, setLoadingMoreCards] = useState(false);
  const [decksLoading, setDecksLoading] = useState(true);
  /** A deck being opened whose sources haven't arrived, so whether it opens on a source or the chat isn't known. */
  const [openingDeckId, setOpeningDeckId] = useState<string | null>(null);
  const [cards, setCards] = useState<CreateListCard[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [overlayOpen, setOverlayOpen] = useState(false);
  /** Brief flash highlight for cards just added (generate / manual). */
  const [flashIds, setFlashIds] = useState<Set<string>>(() => new Set());
  /** Multi-select in the cards pane (checkboxes / shift-click / ⌘A). */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // --- Conversation (composer + thread) ------------------------------------
  const composerRef = useRef<CreateComposerHandle>(null);
  const linkedComposerRef = useRef(initialComposer);
  // The message text lives in a small store the composer subscribes to, so
  // typing doesn't re-render this whole page; the page tracks only whether
  // there is any text (for Send and the suggestions).
  // Sent from Home with sources, or too long for the address.
  const [handoff] = useState(peekCreateHandoff);
  const handoffPendingRef = useRef(handoff);
  useEffect(() => clearCreateHandoff(), []);
  const startText = initialPrompt ?? handoff?.text ?? "";
  const [draftHasText, setDraftHasText] = useState(Boolean(startText.trim()));
  const draftStoreRef = useRef<DraftStore | null>(null);
  if (!draftStoreRef.current) draftStoreRef.current = createDraftStore(startText, setDraftHasText);
  const draft = draftStoreRef.current;
  const setDraftText = draft.set;
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(() => handoff?.attachments ?? []);
  const [thread, setThread] = useState<ThreadMessage[]>([]);
  /** The thread as last rendered, for callbacks that shouldn't re-create on every message. */
  const threadRef = useRef(thread);
  threadRef.current = thread;
  /** Last seen state of every task the thread reports on (outlives toast dismissal). */
  const [threadTasks, setThreadTasks] = useState<Map<string, BackgroundTask>>(() => new Map());
  const pendingGenerationsRef = useRef<PendingGeneration[]>([]);
  /** Left pane tab picked by hand; null shows the source whenever the deck has one. */
  const [leftTabChoice, setLeftTabChoice] = useState<LeftTab | null>(null);
  /** Latest assistant message already seen in the Chat tab. */
  const [chatSeenId, setChatSeenId] = useState<string | null>(null);
  const { pane: leftPane, open: leftOpen, setOpen: setLeftOpenPersisted } = useLeftPane();
  /** Brings the left pane into view (unfolds it, or floats it over the cards). Set after layout. */
  const revealLeftRef = useRef<() => void>(() => {});
  const sidePane = usePaneWidth(SIDE_WIDTH_KEY, SIDE_WIDTH.initial, SIDE_WIDTH.min, SIDE_WIDTH.max);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  /** What the card list asks the server for; the ref is read inside loadDeckCards. */
  const [cardQuery, setCardQuery] = useState<CardQuery>(DEFAULT_CARD_QUERY);
  const cardQueryRef = useRef<CardQuery>(DEFAULT_CARD_QUERY);
  // The saved sort is read before the first load asks for cards; the state
  // (which the pane draws from) catches up after hydration, below.
  const sortRestoredRef = useRef(false);
  if (!sortRestoredRef.current && typeof window !== "undefined") {
    sortRestoredRef.current = true;
    const sort = storedCardSort();
    if (sort) cardQueryRef.current = { ...cardQueryRef.current, sort };
  }
  useEffect(() => {
    if (cardQueryRef.current.sort !== DEFAULT_CREATE_CARD_SORT) {
      setCardQuery((prev) => ({ ...prev, sort: cardQueryRef.current.sort }));
    }
  }, []);
  const [searchInput, setSearchInput] = useState("");
  /** The last card shown in the side panel, kept while a filter hides it from the list. */
  const [panelCard, setPanelCard] = useState<CreateListCard | null>(null);
  /** Ids of the cards in the new batch, in deck order. */
  const [batchCardIds, setBatchCardIds] = useState<string[] | null>(null);
  /** Pane shown on narrow screens, where chat and panel can't sit side by side. */
  const [narrowPane, setNarrowPane] = useState<NarrowPane>("left");
  /** When set, the next message is scoped to this single card (per-card sparkle). */
  const [assistantCardId, setAssistantCardId] = useState<string | null>(null);
  const [editRunning, setEditRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  /** Message for the undo toast; the action it controls is in `undoActionRef`. */
  const [undoMessage, setUndoMessage] = useState<string | null>(null);
  const undoActionRef = useRef<{ undo: () => void; commit: () => void; timer: number; cardIds?: string[] } | null>(null);
  /** Cards removed from view but not yet deleted, so a refresh can't bring them back. */
  const hiddenCardIdsRef = useRef<Set<string>>(new Set());
  /** Deck whose conversation is loaded here and may be saved. */
  const conversationDeckRef = useRef<string | null>(null);
  const conversationSaveRef = useRef<{ timer: number; save: () => void } | null>(null);
  const lastSavedConversationRef = useRef<string | null>(null);
  const [assistantUndoing, setAssistantUndoing] = useState(false);
  /** Mirrors projectId synchronously so a deck reload can tell "same deck" from "switched". */
  const projectIdRef = useRef<string | null>(null);
  /** Bumped by each full card-list load, so an older one (earlier search, other deck) is dropped. */
  const cardLoadSeqRef = useRef(0);
  /** The card assistant's reply in flight, aborted when the conversation is reset. */
  const agentTurnRef = useRef<AbortController | null>(null);
  /** The turn the person stopped: it finishes as "stopped", unlike one cut off by a deck switch. */
  const stoppedTurnRef = useRef<AbortController | null>(null);
  /** The saved turn behind the reply in flight, so Stop reaches the server (the turn outlives the connection). */
  const agentTurnIdRef = useRef<{ deckId: string; turnId: string } | null>(null);
  /** Follows a saved turn; read from code defined before it (opening a deck's conversation). */
  const followAgentTurnRef = useRef<
    (args: { replyId: string; deckId: string; turnId: string; send?: AgentRequest }) => Promise<void>
  >(async () => undefined);
  /** A send in progress, including creating the deck, so a second Enter doesn't repeat it. */
  const sendingRef = useRef(false);
  /** Per-card one-click AI actions in flight (tile lightbulb / refresh buttons). */
  const [cardActionBusy, setCardActionBusy] = useState<Map<string, CardAiAction>>(() => new Map());
  /** Last one-click rewrite (mnemonic / regenerate), kept briefly so it can be undone from the tile. */
  const [regenNotice, setRegenNotice] = useState<{
    id: string;
    action: CardAiAction;
    previous: AssistantSnapshot;
  } | null>(null);
  const regenNoticeTimerRef = useRef<number | null>(null);
  /** Cards being rewritten right now (pulse animation). */
  const [pulseIds, setPulseIds] = useState<Set<string>>(() => new Set());
  /** Previous field values for the last assistant run, keyed by card id (Undo). */
  const assistantSnapshotRef = useRef<Map<string, AssistantSnapshot>>(new Map());
  /**
   * How often each card was rewritten from outside its open editor (the
   * assistant, a one-click rewrite, an undo). The editor holds its own copy of
   * the card and saves every field from it, so it has to start over from the
   * new text or its next save would put the old text back.
   */
  const [cardRevisions, setCardRevisions] = useState<Map<string, number>>(() => new Map());
  const reloadCardEditors = useCallback((ids: Iterable<string>) => {
    setCardRevisions((prev) => withBumpedRevisions(prev, ids));
  }, []);
  /** All sources attached to the deck (NotebookLM-style rail). */
  const [sources, setSources] = useState<DeckSource[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [sourceImageOcclusionTarget, setSourceImageOcclusionTarget] =
    useState<SourceImageOcclusionTarget | null>(null);
  /** Text (editable document) vs Original (uploaded file) in the middle pane. */
  const [viewTab, setViewTab] = useState<SourceViewTab>("notes");
  /** Drives "View in source": opens the card's linked source and scrolls to its snippet. */
  const [sourceScrollTarget, setSourceScrollTarget] = useState<{ text: string; nonce: number } | null>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const cardRowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const flashTimersRef = useRef<Map<string, number>>(new Map());
  const cardsRef = useRef<CreateListCard[]>([]);
  const cardsLengthRef = useRef(0);
  /** Rows of the New list asked for so far: where its next page starts. */
  const newListFetchedRef = useRef(0);
  const loadingMoreCardsRef = useRef(false);
  const activeSourceIdRef = useRef<string | null>(null);
  const pendingSourceSelectRef = useRef<string | null>(initialSourceId);
  /** Show/hide card-linked passage highlights in the source document. */
  const [showCardHighlights, setShowCardHighlights] = useState(true);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const newReview = useNewCardReview(projectId);
  const addBatchJobs = newReview.addJobs;
  const addBatchCards = newReview.addCards;
  const [error, setError] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [deckImportOpen, setDeckImportOpen] = useState(Boolean(initialImportMode));
  const [deckImportMode, setDeckImportMode] = useState<DeckImportMode>(
    initialImportMode ?? "anki",
  );

  // Arriving from another page mounts fresh; this covers `?prompt=` changing in place.
  useEffect(() => {
    if (initialPrompt) setDraftText(initialPrompt);
  }, [initialPrompt, setDraftText]);

  const openDeckImport = useCallback((mode: DeckImportMode) => {
    setDeckImportMode(mode);
    setDeckImportOpen(true);
  }, []);

  const activeTask = useMemo(() => {
    if (activeTaskId) {
      return tasks.find((task) => task.id === activeTaskId);
    }
    if (projectId) {
      return getTaskForProject(projectId);
    }
    return undefined;
  }, [activeTaskId, getTaskForProject, projectId, tasks]);

  const generating = activeTask?.status === "running" && activeTask.kind !== "source";
  /** A source is still uploading/extracting for this deck. */
  const sourceTaskRunning = useMemo(
    () =>
      tasks.some(
        (task) =>
          task.kind === "source" &&
          task.projectId === projectId &&
          task.status === "running",
      ),
    [tasks, projectId],
  );

  const activeSource = useMemo(
    () => sources.find((source) => source.id === activeSourceId) ?? null,
    [sources, activeSourceId],
  );

  useEffect(() => {
    activeSourceIdRef.current = activeSourceId;
  }, [activeSourceId]);

  // Original tab only exists for file-backed sources; fall back to Text.
  useEffect(() => {
    setViewTab("notes");
  }, [activeSourceId]);

  const headerMenuItems = useMemo<TopbarMenuItem[]>(() => {
    const items: TopbarMenuItem[] = [
      {
        id: "import-apkg",
        label: "Import from Anki",
        icon: "ri-folder-download-line",
        onClick: () => openDeckImport("anki"),
      },
      {
        id: "import-quizlet",
        label: "Import from Quizlet",
        icon: "ri-file-copy-2-line",
        onClick: () => openDeckImport("quizlet"),
      },
    ];
    if (projectId) {
      items.push({
        id: "open-deck",
        label: "Show in Decks",
        icon: "ri-folder-3-line",
        href: deckHref(projectId),
      });
    }
    return items;
  }, [projectId, openDeckImport]);

  const listedFocus = useMemo(
    () => cards.find((c) => c.id === focusedId) ?? null,
    [cards, focusedId],
  );
  useEffect(() => {
    if (listedFocus) setPanelCard(listedFocus);
  }, [listedFocus]);
  /** The card in the side panel; it stays open when a filter hides it from the list. */
  const focused = listedFocus ?? (panelCard && panelCard.id === focusedId ? panelCard : null);
  /** The card panel only takes a column while a card is open; closing it gives the list the room. */
  const cardPanelOpen = overlayOpen && focused !== null;
  // The panel slides in and out: while it moves, the grid animates its column and
  // the panel stays mounted until it has slid away.
  const [panelClosing, setPanelClosing] = useState(false);
  const [panelMoving, setPanelMoving] = useState(false);
  const panelWasOpenRef = useRef(cardPanelOpen);
  useEffect(() => {
    if (panelWasOpenRef.current === cardPanelOpen) return;
    panelWasOpenRef.current = cardPanelOpen;
    setPanelMoving(true);
    setPanelClosing(!cardPanelOpen);
    const timer = window.setTimeout(() => {
      setPanelMoving(false);
      setPanelClosing(false);
    }, CARD_PANEL_MOTION_MS + 40);
    return () => window.clearTimeout(timer);
  }, [cardPanelOpen]);
  // The ref still says "open" on the render where it closes (the effect above
  // updates it afterwards), so the panel stays mounted from the first frame of the slide.
  const cardPanelMounted = cardPanelOpen || panelClosing || panelWasOpenRef.current;
  /** On, in the same render as the column change, so the grid animates from its first frame. */
  const cardPanelMoving = panelMoving || panelWasOpenRef.current !== cardPanelOpen;

  /** Evidence quotes to highlight in the source document (source → card links). */
  const cardLinks = useMemo<SourceCardLink[]>(
    () =>
      showCardHighlights
        ? cards
            .filter((c) => (c.source_quote ?? "").trim().length > 0)
            .map((c) => ({ cardId: c.id, quote: c.source_quote as string }))
        : [],
    [cards, showCardHighlights],
  );
  /** The same cards for the original file, which also needs the page each one names. */
  const cardMarks = useMemo<PageCardMark[]>(
    () =>
      showCardHighlights && activeSourceId
        ? cards
            .filter((c) => c.source_id === activeSourceId && (c.source_quote ?? "").trim().length > 0)
            .map((c) => ({ cardId: c.id, quote: c.source_quote as string, ref: c.source_ref ?? null }))
        : [],
    [activeSourceId, cards, showCardHighlights],
  );

  useEffect(() => {
    cardsLengthRef.current = cards.length;
    cardsRef.current = cards;
  }, [cards.length, cards]);

  const flashCardIds = useCallback((ids: string[]) => {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return;
    setFlashIds((prev) => {
      const next = new Set(prev);
      for (const id of unique) next.add(id);
      return next;
    });
    for (const id of unique) {
      const existing = flashTimersRef.current.get(id);
      if (existing) window.clearTimeout(existing);
      const timer = window.setTimeout(() => {
        setFlashIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        flashTimersRef.current.delete(id);
      }, 1800);
      flashTimersRef.current.set(id, timer);
    }
  }, []);

  const scrollCardIntoView = useCallback((id: string) => {
    const tryScroll = (attemptsLeft: number) => {
      const el = cardRowRefs.current.get(id);
      if (el) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      if (attemptsLeft <= 0) return;
      requestAnimationFrame(() => tryScroll(attemptsLeft - 1));
    };
    requestAnimationFrame(() => tryScroll(8));
  }, []);

  useEffect(() => {
    return () => {
      for (const timer of flashTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      flashTimersRef.current.clear();
    };
  }, []);

  /** Tasks the conversation has reported on, and the live task list, for cleanup. */
  const shownTaskIdsRef = useRef<Set<string>>(new Set());
  const tasksRef = useRef(tasks);
  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  /** Outcomes already shown in the conversation shouldn't replay in the global toast. */
  const dismissShownTasks = useCallback(() => {
    for (const task of tasksRef.current) {
      if (shownTaskIdsRef.current.has(task.id) && task.status !== "running") dismissTask(task.id);
    }
    shownTaskIdsRef.current = new Set();
  }, [dismissTask]);

  // While a deck is open here its progress shows in the conversation, so the
  // global toast skips it; leaving hands unfinished tasks back to the toast.
  useEffect(() => {
    setInlineProjectId(projectId);
    return () => setInlineProjectId(null);
  }, [projectId, setInlineProjectId]);
  useEffect(() => dismissShownTasks, [dismissShownTasks]);

  /** Close the undo window, either reversing the action or making it final. */
  const finishUndoWindow = useCallback((outcome: "undo" | "commit") => {
    const action = undoActionRef.current;
    if (!action) return;
    window.clearTimeout(action.timer);
    undoActionRef.current = null;
    setUndoMessage(null);
    action[outcome]();
  }, []);

  /** Show the undo toast; a new action makes any earlier one final. */
  const offerUndo = useCallback(
    (message: string, action: { undo: () => void; commit: () => void; /** The cards it will delete. */ cardIds?: string[] }) => {
      finishUndoWindow("commit");
      undoActionRef.current = {
        ...action,
        timer: window.setTimeout(() => finishUndoWindow("commit"), UNDO_WINDOW_MS),
      };
      setUndoMessage(message);
    },
    [finishUndoWindow],
  );

  /** Cards the server has deleted itself: an undo window still open for them has nothing left to put back. */
  const forgetDeletedCards = useCallback((ids: string[]) => {
    const gone = new Set(ids);
    const action = undoActionRef.current;
    if (action?.cardIds?.every((id) => gone.has(id))) {
      window.clearTimeout(action.timer);
      undoActionRef.current = null;
      setUndoMessage(null);
    }
    for (const id of ids) hiddenCardIdsRef.current.delete(id);
    setCards((prev) => (prev.some((card) => gone.has(card.id)) ? prev.filter((card) => !gone.has(card.id)) : prev));
  }, []);

  /** Save a pending conversation change now rather than after the settle delay. */
  const flushConversationSave = useCallback(() => {
    const pending = conversationSaveRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pending.save();
  }, []);

  // Leaving the page shouldn't lose a save, or leave a deletion half done.
  useEffect(() => {
    const settle = () => {
      finishUndoWindow("commit");
      flushConversationSave();
    };
    // Switching apps or tabs may be the last chance too (a phone browser can
    // drop a hidden tab): save the conversation, so a reply in flight is found again.
    const hidden = () => {
      if (document.visibilityState === "hidden") flushConversationSave();
    };
    window.addEventListener("pagehide", settle);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", settle);
      document.removeEventListener("visibilitychange", hidden);
      settle();
    };
  }, [finishUndoWindow, flushConversationSave]);

  /** Forget the conversation and edit scope (deck switch / new deck). */
  const resetConversation = useCallback(
    (options: { keepDraft?: boolean } = {}) => {
      finishUndoWindow("commit");
      flushConversationSave();
      conversationDeckRef.current = null;
      lastSavedConversationRef.current = null;
      dismissShownTasks();
      setThread([]);
      setThreadTasks(new Map());
      if (!options.keepDraft) {
        setDraftText("");
        setAttachments([]);
      }
      setAssistantCardId(null);
      // The old deck's reply stops here rather than landing in the next deck.
      agentTurnRef.current?.abort();
      agentTurnRef.current = null;
      agentTurnIdRef.current = null;
      setEditRunning(false);
      setPulseIds(new Set());
      setNarrowPane("left");
      pendingGenerationsRef.current = [];
      assistantSnapshotRef.current = new Map();
    },
    [dismissShownTasks, finishUndoWindow, flushConversationSave, setDraftText],
  );

  const loadDeckCards = useCallback(
    async (deckId: string, options: boolean | LoadDeckCardsOptions = false) => {
      const opts: LoadDeckCardsOptions =
        typeof options === "boolean" ? { append: options } : options;
      const append = Boolean(opts.append);
      const soft = Boolean(opts.soft) && !append;
      // A later page belongs to the load it continues; a full load replaces any before it.
      const seq = append ? cardLoadSeqRef.current : ++cardLoadSeqRef.current;
      const stale = () => projectIdRef.current !== deckId || cardLoadSeqRef.current !== seq;

      if (append) {
        if (loadingMoreCardsRef.current) return [] as CreateListCard[];
        loadingMoreCardsRef.current = true;
        setLoadingMoreCards(true);
      } else if (soft) {
        setCardsRefreshing(true);
      } else {
        setCardsLoading(true);
      }
      setError(null);
      try {
        const query = cardQueryRef.current;
        if (query.filter === "new" && query.jobIds.length === 0 && query.cardIds.length === 0) {
          // Nothing waits for review: the New list is empty without asking.
          if (!append) {
            setCards([]);
            setTotalCards(0);
          }
          return [] as CreateListCard[];
        }
        const newList = query.filter === "new";
        const params = new URLSearchParams({
          deck_id: deckId,
          // The New list is fetched in large pages so leaving out opened cards
          // can't leave a page looking empty. Its next page starts after the
          // rows already asked for, not after the cards shown: opened cards are
          // left out of the list, so the two differ.
          limit: String(newList ? BATCH_CARD_LIMIT : CARD_PAGE_SIZE),
          offset: String(append ? (newList ? newListFetchedRef.current : cardsLengthRef.current) : 0),
          origin: "1",
          sort: query.sort,
        });
        if (query.search.trim()) params.set("q", query.search.trim());
        if (query.tag) params.set("tag", query.tag);
        if (query.state) params.set("state", query.state);
        if (query.sourceId) params.set("source_id", query.sourceId);
        if (query.filter === "new" && query.jobIds.length > 0) params.set("job_ids", query.jobIds.join(","));
        if (query.filter === "new" && query.cardIds.length > 0) params.set("card_ids", query.cardIds.join(","));
        const res = await apiFetch(`/api/browse/cards?${params}`, {
          credentials: "include",
        });
        const data = await readJson<{ cards: BrowseCardRow[]; total: number }>(res);
        // Another deck opened, or a newer search or filter, while this was loading.
        if (stale()) return [] as CreateListCard[];
        if (newList) newListFetchedRef.current = (append ? newListFetchedRef.current : 0) + data.cards.length;
        const hidden = hiddenCardIdsRef.current;
        const seenAtStart = newList ? new Set(query.seenIds) : null;
        const fetched = data.cards.map(browseRowToDraft).filter((card) => !hidden.has(card.id));
        const nextCards = seenAtStart ? fetched.filter((card) => !seenAtStart.has(card.id)) : fetched;
        const leftOut = fetched.length - nextCards.length;
        // A next page with nothing new means the list already holds every card
        // it can reach. Without saying so, the list would ask for that page
        // again and again for as long as its end is on screen.
        const loadedIds = append ? new Set(cardsRef.current.map((c) => c.id)) : null;
        // The New list leaves opened cards out, so one of its pages can hold
        // nothing to show while later pages still do: it ends when the server
        // has no more rows.
        const pagingDone = newList
          ? append && data.cards.length === 0
          : loadedIds !== null && !nextCards.some((c) => !loadedIds.has(c.id));
        if (append) {
          setCards((prev) => {
            const existing = new Set(prev.map((c) => c.id));
            return [...prev, ...nextCards.filter((c) => !existing.has(c.id))];
          });
        } else if (soft && opts.preserveLoaded) {
          // Keep later pages that were already loaded; put the refreshed first page
          // first. If the two don't meet, cards in between were never loaded, and
          // the list restarts from the fresh page (see mergeRefreshedPage).
          setCards((prev) => mergeRefreshedPage(prev, nextCards));
        } else {
          setCards(nextCards);
        }
        if (!append) setCardsLoadedFor(deckId);
        setTotalCards(
          pagingDone ? cardsLengthRef.current : Math.max(0, data.total - hidden.size - leftOut),
        );
        if (query.filter === "all" && !query.search.trim() && !query.sourceId && !query.tag && !query.state) {
          setDeckTotal(Math.max(0, data.total - hidden.size));
        }
        return nextCards;
      } catch (err) {
        if (!append && !stale()) {
          setError(friendlyError(err, "Could not load deck cards"));
          if (!soft) {
            setCards([]);
            setTotalCards(0);
          }
        }
        return [] as CreateListCard[];
      } finally {
        if (append) {
          loadingMoreCardsRef.current = false;
          setLoadingMoreCards(false);
        } else if (soft) {
          setCardsRefreshing(false);
        } else {
          setCardsLoading(false);
        }
      }
    },
    [],
  );

  const loadProjectSources = useCallback(
    async (deckId: string, opts?: { selectSourceId?: string | null }) => {
      try {
        const next = await fetchDeckSources(deckId);
        // Another deck opened while this was loading.
        if (projectIdRef.current !== deckId) return [] as DeckSource[];
        setSources(next);
        const preferred = opts?.selectSourceId ?? pendingSourceSelectRef.current;
        pendingSourceSelectRef.current = null;
        const current = activeSourceIdRef.current;
        const resolved =
          preferred && next.some((source) => source.id === preferred)
            ? preferred
            : current && next.some((source) => source.id === current)
              ? current
              : next[0]?.id ?? null;
        setActiveSourceId(resolved);
        // Warm the document cache while cards/settings finish loading.
        if (resolved) void prefetchSourceDocument(resolved);
        return next;
      } catch {
        if (projectIdRef.current === deckId) setSources([]);
        return [] as DeckSource[];
      }
    },
    [],
  );

  const followTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const followLeftTurn = useCallback(
    (deckId: string, until: number) => {
      if (followTimerRef.current) clearInterval(followTimerRef.current);
      const stop = () => {
        if (followTimerRef.current) clearInterval(followTimerRef.current);
        followTimerRef.current = null;
      };
      followTimerRef.current = setInterval(() => {
        if (projectIdRef.current !== deckId) return stop();
        void loadDeckCards(deckId, { soft: true, preserveLoaded: true });
        if (Date.now() > until) stop();
      }, LEFT_TURN_REFRESH_MS);
    },
    [loadDeckCards],
  );
  useEffect(() => () => {
    if (followTimerRef.current) clearInterval(followTimerRef.current);
  }, []);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadConversation = useCallback(async (deckId: string) => {
    const open = () => mountedRef.current && projectIdRef.current === deckId;
    let saved: unknown = null;
    // A deck still opens and works without its history, but nothing is saved
    // until that has been read: the save would replace it with what's new.
    for (let wait = CONVERSATION_RETRY_MS; ; wait = Math.min(wait * 2, CONVERSATION_RETRY_MAX_MS)) {
      try {
        const res = await apiFetch(`/api/projects/${deckId}/conversation`, {
          credentials: "include",
        });
        saved = (await readJson<{ conversation: unknown }>(res)).conversation;
        break;
      } catch {
        if (!open()) return;
        await new Promise((resolve) => window.setTimeout(resolve, wait));
        if (!open()) return;
      }
    }
    if (!open()) return;
    // Runs that kept going after the page was left are still followed by the
    // background tasks: show where they are, not "still running when you left".
    const restored = restoreConversation(saved, new Map(tasksRef.current.map((task) => [task.id, task])));
    if (restored) {
      lastSavedConversationRef.current = JSON.stringify(saved);
      setThreadTasks(restored.tasks);
      // Messages sent while this loaded come after the saved ones.
      setThread((prev) => [...restored.messages, ...prev]);
      // History from an earlier visit isn't news.
      const lastAssistant = [...restored.messages].reverse().find((m) => m.role === "assistant");
      setChatSeenId(lastAssistant?.id ?? null);
      // A reply left mid-turn keeps working on the server (drawing pictures can
      // take a minute): refresh the cards until it must have finished.
      if (restored.followUntil) followLeftTurn(deckId, restored.followUntil);
      // Card runs that kept going on the server but nothing here follows yet.
      for (const job of restored.resumeJobs) {
        followGenerationRun({ projectId: deckId, jobId: job.jobId, taskId: job.taskId, title: job.title, cardsAdded: job.cardsAdded });
      }
    }
    conversationDeckRef.current = deckId;
    // Messages sent before anything could be saved are due a save now.
    if (!restored) setThread((prev) => (prev.length > 0 ? [...prev] : prev));

    // Replies still being written when the page was left carry on from their
    // saved turns. So does one from the last few minutes that the saved
    // conversation never recorded: the page closed straight after sending, or
    // it was sent from another device.
    const resume = [...(restored?.resumeTurns ?? [])];
    const recent = await recentAgentTurns(deckId).catch(() => []);
    if (!open()) return;
    const missing = unshownTurns(recent, [...(restored?.messages ?? []), ...threadRef.current]);
    if (missing.length > 0) {
      const added: ThreadMessage[] = [];
      for (const turn of missing) {
        const replyId = messageId();
        added.push(
          { id: messageId(), role: "user", text: turn.message, sources: [] },
          {
            id: replyId,
            role: "assistant",
            kind: "agent",
            status: "running",
            text: "",
            steps: [],
            startedAt: Date.parse(turn.createdAt) || Date.now(),
            turnId: turn.id,
          },
        );
        resume.push({ messageId: replyId, turnId: turn.id });
      }
      setThread((prev) => [...prev, ...added]);
    }
    for (const turn of resume) {
      // A message sent as this opened is being answered; following another turn would cut it off.
      while (open() && agentTurnRef.current) await new Promise((resolve) => window.setTimeout(resolve, TURN_WAIT_MS));
      if (!open()) return;
      await followAgentTurnRef.current({ replyId: turn.messageId, deckId, turnId: turn.turnId });
    }
  }, [followGenerationRun, followLeftTurn]);

  const applyChoice = useCallback((choice: GenerationChoice) => {
    setDetailLevel(choice.detailLevel);
    setQualityLevel(choice.qualityLevel);
    setSelectedTypes(new Set<GenerationCardType>(choice.cardTypes.length ? choice.cardTypes : ["basic"]));
    setFocusPreset(choice.focusPreset);
    setTargetExam(choice.targetExam);
    setRegion(choice.region);
    setClozeHints(choice.clozeHints);
    setClozeOneByOne(choice.clozeOneByOne);
    setImageOcclusion(choice.imageOcclusion);
    setAutoTags(choice.autoTags);
  }, []);

  // The learner's exam, region and New deck defaults from Settings.
  const { preferences: generationPreferences } = useGenerationPreferences();
  /** Whether the choice was changed by hand since this page opened. */
  const choiceTouchedRef = useRef(false);
  // A new deck left untouched starts from the defaults once they arrive (the first visit
  // in a browser has none cached).
  const newDeckDefaults = generationPreferences?.newDeckSettings;
  useEffect(() => {
    if (!newDeckDefaults || initialDeckId || projectIdRef.current || choiceTouchedRef.current) return;
    const defaults = choiceFromSettings(newDeckDefaults, DEFAULT_FOCUS_PRESET);
    applyChoice({
      ...defaults,
      detailLevel: initialComposer?.detail ?? defaults.detailLevel,
      focusPreset: initialComposer?.focus ?? defaults.focusPreset,
      targetExam: null,
      region: null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newDeckDefaults]);

  /** The saved card settings are in place, so a message sent from Home can run with them. */
  const [choiceReady, setChoiceReady] = useState(false);
  // Storage is read after mount so the server and first client render agree.
  useEffect(() => {
    setChoiceReady(true);
    if (initialDeckId) return;
    const stored = readNewDeckChoice(DEFAULT_FOCUS_PRESET);
    if (!stored) return;
    applyChoice({
      ...stored,
      detailLevel: initialComposer?.detail ?? stored.detailLevel,
      focusPreset: initialComposer?.focus ?? stored.focusPreset,
    });
    // Only on mount: later switches go through startNewDeck / activateExistingDeck.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Back to every card, nothing open in the side panel (deck switch / new deck). */
  const resetCardView = useCallback(() => {
    // Filters belong to a deck; the sort is how the list is read, so it stays.
    const next = { ...DEFAULT_CARD_QUERY, sort: cardQueryRef.current.sort };
    cardQueryRef.current = next;
    setCardQuery(next);
    setSearchInput("");
    setPanelCard(null);
    setLeftTabChoice(null);
    setBatchCardIds(null);
  }, []);

  const activateExistingDeck = useCallback(
    async (deckId: string, decks: DeckOption[]) => {
      setProjectId(deckId);
      const deck = decks.find((d) => d.id === deckId);
      setDeckName(deck?.name ?? "");
      if (projectIdRef.current !== deckId) {
        setStyleGuide("");
        setQuotedPassage(null);
      }
      setFocusedId(null);
      setOverlayOpen(false);
      resetCardView();
      setCards([]);
      setTotalCards(0);
      setDeckTotal(0);
      setSources([]);
      setActiveSourceId(null);
      setError(null);
      setSelectedIds(new Set());
      // A reload of the deck already open (e.g. right after it was created)
      // keeps its conversation; switching decks starts a fresh one.
      const switching = projectIdRef.current !== deckId;
      if (switching) {
        setOpeningDeckId(deckId);
        resetConversation({ keepDraft: true });
      }
      projectIdRef.current = deckId;
      if (switching) void loadConversation(deckId);

      const loadSettings = async () => {
        try {
          const projRes = await apiFetch(`/api/projects/${deckId}`, {
            credentials: "include",
          });
          const project = await readJson<{
            settings?: unknown;
            deck_name?: string | null;
            name?: string | null;
          }>(projRes);
          // Another deck opened while this was loading: its settings aren't this deck's.
          if (projectIdRef.current !== deckId) return;
          setDeckName(project.deck_name ?? project.name ?? "");
          const storedGuide = (project.settings as { styleGuide?: unknown } | null)?.styleGuide;
          setStyleGuide(typeof storedGuide === "string" ? storedGuide : "");
          const saved = choiceFromSettings(project.settings, DEFAULT_FOCUS_PRESET);
          // Choices made on the deck page win over the deck's saved settings, once.
          const fromLink = linkedComposerRef.current;
          linkedComposerRef.current = undefined;
          applyChoice({
            ...saved,
            detailLevel: fromLink?.detail ?? saved.detailLevel,
            focusPreset: fromLink?.focus ?? saved.focusPreset,
          });
        } catch {
          // Keep deck name from list if project fetch fails.
        }
      };

      // Soft card load avoids the full-list skeleton flash when toggling decks.
      // Cards start with the settings fetch, not after it, or the deck reads as
      // empty until they begin.
      await Promise.all([
        loadSettings(),
        loadDeckCards(deckId, { soft: true }),
        loadProjectSources(deckId).finally(() =>
          setOpeningDeckId((current) => (current === deckId ? null : current)),
        ),
      ]);
    },
    [applyChoice, loadConversation, loadDeckCards, loadProjectSources, resetCardView, resetConversation],
  );

  const startNewDeck = useCallback(() => {
    setProjectId(null);
    setDeckName("");
    setStyleGuide("");
    setQuotedPassage(null);
    setCards([]);
    setTotalCards(0);
    setDeckTotal(0);
    setFocusedId(null);
    resetCardView();
    setSelectedIds(new Set());
    resetConversation();
    projectIdRef.current = null;
    setSources([]);
    setActiveSourceId(null);
    // A new deck starts from the last choices made for a new deck.
    applyChoice(readNewDeckChoice(DEFAULT_FOCUS_PRESET) ?? DEFAULT_CHOICE);
    setError(null);
  }, [applyChoice, resetCardView, resetConversation]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setDecksLoading(true);
      try {
        const res = await apiFetch("/api/projects", { credentials: "include" });
        const data = await readJson<
          Array<{ id: string; name: string; deck_name: string | null }>
        >(res);
        if (cancelled) return;
        const decks = data.map((p) => ({
          id: p.id,
          name: p.deck_name ?? p.name ?? "Untitled deck",
        }));
        setExistingDecks(decks);
        // A deck opened or created on this page is already loaded; only the URL caught up.
        if (
          initialDeckId &&
          initialDeckId !== projectIdRef.current &&
          decks.some((d) => d.id === initialDeckId)
        ) {
          await activateExistingDeck(initialDeckId, decks);
        } else if (resumeOnLoadRef.current && !initialDeckId) {
          const last = readLastCreateDeck();
          const deckIds = new Set(decks.map((d) => d.id));
          const needsRecents = !last || !deckIds.has(last);
          const recentIds = needsRecents ? await fetchCreateRecentIds() : [];
          if (cancelled) return;
          resumeOnLoadRef.current = false;
          const target = pickResumeDeck(last, deckIds, recentIds);
          if (target && !projectIdRef.current) {
            const opening = activateExistingDeck(target, decks);
            router.replace(`/create?deck=${target}`);
            setResuming(false);
            await opening;
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(friendlyError(err, "Could not load decks"));
        }
      } finally {
        if (!cancelled) {
          setDecksLoading(false);
          setResuming(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialDeckId, activateExistingDeck, router]);

  // Coming back to Create reopens this deck.
  useEffect(() => {
    if (projectId) rememberCreateDeck(projectId);
  }, [projectId]);

  // The deck left the URL: a "New deck" link starts one; Create in the sidebar
  // (a bare /create) keeps the deck that's open.
  const previousDeckParamRef = useRef(initialDeckId);
  useEffect(() => {
    const previous = previousDeckParamRef.current;
    previousDeckParamRef.current = initialDeckId;
    if (!previous || initialDeckId) return;
    const open = projectIdRef.current;
    if (initialNew || !open) startNewDeck();
    else router.replace(`/create?deck=${open}`);
  }, [initialDeckId, initialNew, startNewDeck, router]);

  async function handleDeckChange(value: string) {
    if (value === NEW_DECK_VALUE) {
      startNewDeck();
      router.replace("/create?new=1");
      return;
    }
    const opening = activateExistingDeck(value, existingDecks);
    router.replace(`/create?deck=${value}`);
    await opening;
  }

  // Drop selections / single-card assistant scope for cards that no longer exist.
  useEffect(() => {
    const ids = new Set(cards.map((c) => c.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (ids.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setAssistantCardId((prev) => (prev && !ids.has(prev) ? null : prev));
  }, [cards]);

  const textCardTypes = useMemo(
    () =>
      GENERATION_CARD_TYPE_OPTIONS.filter((o) => selectedTypes.has(o.value)).map(
        (o) => o.value,
      ),
    [selectedTypes],
  );

  const clozeSelected = selectedTypes.has("cloze");

  const currentChoice: GenerationChoice = {
    detailLevel,
    qualityLevel,
    cardTypes: textCardTypes,
    imageOcclusion,
    focusPreset,
    targetExam,
    region,
    clozeHints,
    clozeOneByOne,
    autoTags,
  };
  const currentChoiceRef = useRef(currentChoice);
  currentChoiceRef.current = currentChoice;
  const choiceSaveRef = useRef<{ deckId: string; timer: number } | null>(null);

  /**
   * Called only from the controls, so loading a deck's settings never counts as a
   * change. An open deck saves the choice to itself; a new deck remembers it for
   * the next new deck.
   */
  const rememberChoice = useCallback((patch: Partial<GenerationChoice>) => {
    choiceTouchedRef.current = true;
    const next = { ...currentChoiceRef.current, ...patch };
    const deckId = projectIdRef.current;
    if (!deckId) {
      writeNewDeckChoice(next);
      return;
    }
    const pending = choiceSaveRef.current;
    if (pending && pending.deckId === deckId) window.clearTimeout(pending.timer);
    const timer = window.setTimeout(() => {
      if (choiceSaveRef.current?.timer === timer) choiceSaveRef.current = null;
      void apiFetch(`/api/projects/${deckId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: choiceSettingsPatch(next) }),
      }).catch(() => {
        // The next generation run saves the deck's settings again.
      });
    }, CHOICE_SAVE_DELAY_MS);
    choiceSaveRef.current = { deckId, timer };
  }, []);

  const toggleCardType = useCallback(
    (value: GenerationCardType) => {
      const next = new Set(selectedTypes);
      if (next.has(value)) {
        if (next.size === 1) return; // always keep at least one type
        next.delete(value);
      } else {
        next.add(value);
      }
      setSelectedTypes(next);
      rememberChoice({
        cardTypes: GENERATION_CARD_TYPE_OPTIONS.filter((o) => next.has(o.value)).map((o) => o.value),
      });
    },
    [selectedTypes, rememberChoice],
  );

  const settings = useMemo(
    () => ({
      cardMix: textCardTypes[0] ?? "basic",
      cardTypes: textCardTypes,
      clozeHints: clozeSelected ? clozeHints : false,
      clozeOneByOne: clozeSelected ? clozeOneByOne : false,
      autoImageOcclusion: imageOcclusion,
      autoTags,
      ...detailFields(detailLevel),
      qualityLevel,
      focusPreset,
      ...(targetExam ? { targetExam } : {}),
      ...(region ? { region } : {}),
    }),
    [textCardTypes, clozeSelected, clozeHints, clozeOneByOne, imageOcclusion, autoTags, detailLevel, qualityLevel, focusPreset, targetExam, region],
  );

  /** Saves the deck's style guide, which every later card in it follows. */
  const saveStyleGuide = useCallback(async (next: string) => {
    const deckId = projectIdRef.current;
    if (!deckId) throw new Error("Open a deck first.");
    const response = await apiFetch(`/api/projects/${deckId}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { styleGuide: next.trim() } }),
    });
    if (!response.ok) throw new Error("Couldn't save the style guide. Try again.");
    if (projectIdRef.current === deckId) setStyleGuide(next.trim());
    deckWorkedOn(deckId);
  }, []);

  const topbarDeckLabel = useMemo(() => {
    const fromList = existingDecks.find((d) => d.id === projectId)?.name;
    return (deckName ?? "").trim() || fromList || (projectId ? "Deck" : "New deck");
  }, [deckName, existingDecks, projectId]);

  /** Generation, a source upload, or an edit is in flight for this deck. */
  const working = generating || sourceTaskRunning || editRunning;

  const appendThread = useCallback((...messages: ThreadMessage[]) => {
    setThread((prev) => [...prev, ...messages]);
  }, []);

  /** Tasks the conversation is already reporting on. */
  const threadTaskIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of thread) {
      if (message.role === "assistant" && message.kind === "tasks") {
        for (const id of message.taskIds) ids.add(id);
      }
    }
    return ids;
  }, [thread]);

  // Remember the latest state of each task in the thread, so its outcome stays
  // visible after the task is dismissed from the global list.
  useEffect(() => {
    if (threadTaskIds.size === 0) return;
    for (const id of threadTaskIds) shownTaskIdsRef.current.add(id);
    setThreadTasks((prev) => {
      let next: Map<string, BackgroundTask> | null = null;
      for (const task of tasks) {
        if (!threadTaskIds.has(task.id) || prev.get(task.id) === task) continue;
        next ??= new Map(prev);
        next.set(task.id, task);
      }
      return next ?? prev;
    });
  }, [tasks, threadTaskIds]);

  // Refresh cards/sources when background tasks for this deck complete.
  const syncedTaskIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!projectId) return;
    const completed = tasks.filter(
      (task) =>
        (task.kind === "generation" || task.kind === "source") &&
        task.projectId === projectId &&
        task.status === "ready" &&
        !syncedTaskIdsRef.current.has(task.id),
    );
    if (completed.length === 0) return;
    for (const task of completed) syncedTaskIdsRef.current.add(task.id);
    // Cards a run wrote show as new until they are opened.
    // A run over several sources has one job per source; all of them count.
    const batchJobs = completed
      .filter((task) => task.kind === "generation" && (task.cardsAdded ?? 0) > 0)
      .flatMap((task) => taskJobIds(task));
    if (batchJobs.length > 0) addBatchJobs(batchJobs);

    const generated = completed.some((task) => task.kind === "generation");
    const addedSource = completed.find((task) => task.kind === "source");
    void loadProjectSources(
      projectId,
      generated ? undefined : { selectSourceId: addedSource?.sourceId ?? null },
    );
    if (!generated) return;

    const previousIds = new Set(cardsRef.current.map((c) => c.id));
    void (async () => {
      const nextCards = await loadDeckCards(projectId, {
        soft: true,
        preserveLoaded: true,
      });
      const newIds = nextCards.filter((c) => !previousIds.has(c.id)).map((c) => c.id);
      if (newIds.length > 0) {
        flashCardIds(newIds);
        scrollCardIntoView(newIds[0]!);
      }
    })();
  }, [
    addBatchJobs,
    flashCardIds,
    loadDeckCards,
    loadProjectSources,
    projectId,
    scrollCardIntoView,
    tasks,
  ]);

  // Failed tasks the conversation isn't showing (started elsewhere or before
  // a reload) surface in the page error banner instead.
  const reportedFailuresRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!projectId) return;
    const failed = tasks.find(
      (task) =>
        (task.kind === "generation" || task.kind === "source") &&
        task.projectId === projectId &&
        task.status === "failed" &&
        !reportedFailuresRef.current.has(task.id),
    );
    if (!failed) return;
    reportedFailuresRef.current.add(failed.id);
    if (threadTaskIds.has(failed.id)) return;
    setError(failed.error?.trim() || `${failed.title} failed. Please try again.`);
  }, [projectId, tasks, threadTaskIds]);

  // Cards are saved section by section during a run: pull them in as the count grows.
  const streamedCountsRef = useRef<Map<string, number>>(new Map());
  const streamRefreshingRef = useRef(false);
  useEffect(() => {
    if (!projectId || streamRefreshingRef.current) return;
    const grown = tasks.find(
      (task) =>
        task.kind === "generation" &&
        task.projectId === projectId &&
        task.status === "running" &&
        (task.cardsAdded ?? 0) > (streamedCountsRef.current.get(task.id) ?? 0),
    );
    if (!grown) return;
    streamedCountsRef.current.set(grown.id, grown.cardsAdded ?? 0);
    streamRefreshingRef.current = true;
    const previousIds = new Set(cardsRef.current.map((c) => c.id));
    void loadDeckCards(projectId, { soft: true, preserveLoaded: true })
      .then((nextCards) => {
        const newIds = nextCards.filter((c) => !previousIds.has(c.id)).map((c) => c.id);
        if (newIds.length > 0) flashCardIds(newIds);
      })
      .finally(() => {
        streamRefreshingRef.current = false;
      });
  }, [flashCardIds, loadDeckCards, projectId, tasks]);

  // Keep this deck's conversation saved as it changes.
  useEffect(() => {
    const deckId = conversationDeckRef.current;
    if (!deckId || deckId !== projectId) return;
    const body = JSON.stringify(serializeConversation(thread, threadTasks));
    if (body === lastSavedConversationRef.current) return;
    if (conversationSaveRef.current) window.clearTimeout(conversationSaveRef.current.timer);
    const save = () => {
      conversationSaveRef.current = null;
      lastSavedConversationRef.current = body;
      void apiFetch(`/api/projects/${deckId}/conversation`, {
        method: "PUT",
        credentials: "include",
        keepalive: body.length < 60_000,
        headers: { "Content-Type": "application/json" },
        body: `{"conversation":${body}}`,
      })
        // Results on screen here count as looked at in the sidebar's Recents.
        .then(() => void mutateSwr(cacheKeys.createRecents))
        .catch(() => {
        // The conversation is a convenience: losing a save never blocks the work.
      });
    };
    conversationSaveRef.current = {
      timer: window.setTimeout(save, CONVERSATION_SAVE_DELAY_MS),
      save,
    };
  }, [projectId, thread, threadTasks]);

  // Sources sent together: once every upload has settled, one generation run
  // covers all the sources that made it.
  useEffect(() => {
    if (pendingGenerationsRef.current.length === 0) return;
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const waiting: PendingGeneration[] = [];
    for (const pending of pendingGenerationsRef.current) {
      const sourceTasks = pending.sourceTaskIds.map((id) => byId.get(id));
      if (sourceTasks.some((task) => task?.status === "running")) {
        waiting.push(pending);
        continue;
      }
      const ready = sourceTasks.filter(
        (task): task is BackgroundTask => task?.status === "ready" && Boolean(task.sourceId),
      );
      const taskId =
        ready.length > 0
          ? startMultiSourceGeneration({
              projectId: pending.projectId,
              deckName: pending.deckName,
              settings: pending.settings,
              sources: ready.map((task) => ({
                id: task.sourceId!,
                title: task.title,
              })),
            })
          : null;
      if (taskId) setActiveTaskId(taskId);
      setThread((prev) =>
        prev.map((message) =>
          message.id === pending.messageId &&
          message.role === "assistant" &&
          message.kind === "tasks"
            ? {
                ...message,
                taskIds: taskId ? [...message.taskIds, taskId] : message.taskIds,
                labels: taskId
                  ? {
                      ...message.labels,
                      [taskId]: plural(ready.length, "source"),
                    }
                  : message.labels,
                pendingGeneration: false,
              }
            : message,
        ),
      );
    }
    pendingGenerationsRef.current = waiting;
  }, [startMultiSourceGeneration, tasks]);

  /** Create the deck row (used by the first message + manual cards). */
  const createProject = useCallback(
    async (suggestedName: string): Promise<string> => {
      const name = fitDeckName(suggestedName, "New deck");
      const res = await apiFetch("/api/projects", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, deck_name: name, settings }),
      });
      const project = await readJson<{ id: string }>(res);
      analytics.capture("deck_created", { deck_id: project.id });
      projectIdRef.current = project.id;
      conversationDeckRef.current = project.id;
      setProjectId(project.id);
      setDeckName(name);
      setExistingDecks((prev) => [
        { id: project.id, name },
        ...prev.filter((deck) => deck.id !== project.id),
      ]);
      router.replace(`/create?deck=${project.id}`);
      return project.id;
    },
    [settings, router],
  );

  /** One run's settings: the deck's settings plus this message's instructions. */
  const runSettings = useCallback(
    (instructions: string, options: { oneByOne?: boolean } = {}): Partial<GenerationSettings> => ({
      ...settings,
      customInstructions: instructions.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS),
      // The assistant asked for one-by-one cards: they are cloze cards, so cloze joins the mix.
      ...(options.oneByOne
        ? {
            clozeOneByOne: true,
            cardTypes: [...new Set([...(settings.cardTypes ?? []), "cloze" as const])],
          }
        : {}),
    }),
    [settings],
  );

  /** Start the upload/import for one composer attachment. */
  const startAttachmentTask = useCallback(
    (
      attachment: ComposerAttachment,
      base: {
        projectId: string;
        deckName: string;
        settings: Partial<GenerationSettings>;
        /** One-shot add + generate; otherwise just persist the source. */
        generate: boolean;
      },
    ): string => {
      switch (attachment.kind) {
        case "text":
          return startDeckGeneration({
            ...base,
            sourceMode: "text",
            text: attachment.text,
            file: null,
          });
        case "document":
          return startDeckGeneration({
            ...base,
            sourceMode: "document",
            file: attachment.file,
            extractImages: attachment.extractImages,
          });
        case "video":
          return startDeckGeneration({
            ...base,
            sourceMode: "video",
            videoInputMode: "upload",
            file: attachment.file,
          });
        case "image":
          return startDeckGeneration({
            ...base,
            sourceMode: "image",
            file: attachment.file,
          });
        case "youtube":
          return startDeckGeneration({
            ...base,
            sourceMode: "video",
            videoInputMode: "youtube",
            youtubeUrl: attachment.url,
            file: null,
          });
        case "website":
          return startDeckGeneration({
            ...base,
            sourceMode: "website",
            websiteUrl: attachment.url,
            file: null,
          });
        case "drive":
          return startDeckGeneration({
            ...base,
            sourceMode: "google-drive",
            googleDriveFileId: attachment.file.id,
            googleDriveFileName: attachment.file.name,
            file: null,
          });
        case "notion":
          return startDeckGeneration({
            ...base,
            sourceMode: "notion",
            notionPageId: attachment.page.id,
            notionPageTitle: attachment.page.title,
            file: null,
          });
      }
    },
    [startDeckGeneration],
  );

  const handedDeckNameRef = useRef(handoff?.deckName);
  /** Add the composer's sources to the deck, optionally writing cards from them. */
  const sendSources = useCallback(
    async (pending: ComposerAttachment[], message: string, generate: boolean) => {
      const instructions = generate ? message : "";
      const fallbackName = handedDeckNameRef.current ?? suggestDeckName(pending, message);
      handedDeckNameRef.current = undefined;
      let pid = projectId;
      try {
        if (!pid) pid = await createProject(fallbackName);
      } catch (err) {
        setError(friendlyError(err, "Could not create the deck"));
        return;
      }
      deckWorkedOn(pid);
      const base = {
        projectId: pid,
        deckName:
          (deckName ?? "").trim() ||
          existingDecks.find((deck) => deck.id === pid)?.name ||
          fallbackName,
        settings: runSettings(instructions),
      };
      // One source generates in a single pass. Several are stored first, so one
      // generation run can cover them all once they have finished processing.
      const oneShot = generate && pending.length === 1;
      const taskIds = pending.map((attachment) =>
        startAttachmentTask(attachment, { ...base, generate: oneShot }),
      );
      const replyId = messageId();
      appendThread(
        {
          id: messageId(),
          role: "user",
          text: instructions,
          sources: pending.map((attachment) => ({
            icon: attachmentIcon(attachment),
            label: attachmentTitle(attachment),
          })),
        },
        {
          id: replyId,
          role: "assistant",
          kind: "tasks",
          taskIds,
          pendingGeneration: generate && !oneShot,
          labels: Object.fromEntries(
            taskIds.map((taskId, index) => [taskId, attachmentTitle(pending[index]!)]),
          ),
        },
      );
      if (oneShot) {
        setActiveTaskId(taskIds[0]!);
      } else if (generate) {
        pendingGenerationsRef.current.push({
          messageId: replyId,
          ...base,
          sourceTaskIds: taskIds,
        });
      }
      setAttachments([]);
      if (generate) setDraftText("");
    },
    [
      appendThread,
      createProject,
      deckName,
      existingDecks,
      projectId,
      runSettings,
      startAttachmentTask,
      setDraftText,
    ],
  );

  /**
   * Generate from sources already in the deck. By default that's the ones that
   * haven't been used yet; an instruction can apply to any of them, so it covers all.
   */
  const generateFromDeckSources = useCallback(
    (
      instructions: string,
      chosen?: DeckSource[],
      /** `deckSources`: the deck's sources when this render's list is behind (one was just added). */
      options: { quiet?: boolean; oneByOne?: boolean; deckSources?: DeckSource[] } = {},
    ) => {
      const all = options.deckSources ?? sources;
      if (!projectId || all.length === 0) return;
      setError(null);
      const unused = all.filter((source) => source.cardCount === 0);
      const targets = chosen ?? (!instructions && unused.length > 0 ? unused : all);
      const label = targets.length === 1 ? targets[0]!.title : plural(targets.length, "source");
      deckWorkedOn(projectId);
      const taskId = startMultiSourceGeneration({
        projectId,
        deckName: topbarDeckLabel,
        settings: runSettings(instructions, { oneByOne: options.oneByOne }),
        sources: targets.map((source) => ({ id: source.id, title: source.title })),
      });
      setActiveTaskId(taskId);
      const progress: ThreadMessage = {
        id: messageId(),
        role: "assistant",
        kind: "tasks",
        taskIds: [taskId],
        labels: { [taskId]: label },
      };
      // Asked for by the assistant: its reply already stands in for the request.
      if (options.quiet) appendThread(progress);
      else {
        appendThread(
          {
            id: messageId(),
            role: "user",
            text: instructions || `Generate cards from ${label}.`,
            sources: [],
          },
          progress,
        );
      }
    },
    [appendThread, projectId, runSettings, sources, startMultiSourceGeneration, topbarDeckLabel],
  );

  /** No source at all: the message itself is the topic. Returns false if nothing started. */
  const generateFromTopic = useCallback(
    async (topic: string, options: { quiet?: boolean; oneByOne?: boolean } = {}): Promise<boolean> => {
      if (topic.length < 3) {
        setError("Describe the topic in at least 3 characters.");
        return false;
      }
      const fallbackName = suggestDeckName([], topic);
      // A deck made earlier in this same send isn't in this render's state yet.
      let pid = projectId ?? projectIdRef.current;
      try {
        if (!pid) pid = await createProject(fallbackName);
      } catch (err) {
        setError(friendlyError(err, "Could not create the deck"));
        return false;
      }
      deckWorkedOn(pid);
      // Topic decks have no stored source; generation starts right away.
      const taskId = startDeckGeneration({
        projectId: pid,
        deckName: (deckName ?? "").trim() || fallbackName,
        settings: runSettings("", { oneByOne: options.oneByOne }),
        sourceMode: "topic",
        topicQuery: topic,
        file: null,
      });
      setActiveTaskId(taskId);
      const progress: ThreadMessage = {
        id: messageId(),
        role: "assistant",
        kind: "tasks",
        taskIds: [taskId],
        topic: true,
      };
      if (options.quiet) appendThread(progress);
      else appendThread({ id: messageId(), role: "user", text: topic, sources: [] }, progress);
      return true;
    },
    [appendThread, createProject, deckName, projectId, runSettings, startDeckGeneration],
  );

  /** The deck each card opened on this page belongs to. */
  const cardDeckRef = useRef(new Map<string, string>());
  useEffect(() => {
    if (focusedId && projectIdRef.current) cardDeckRef.current.set(focusedId, projectIdRef.current);
  }, [focusedId]);

  const handleCardSaved = useCallback((updated: OverlayCard) => {
    // The overlay owns the PUT (auto-save); we just sync the list row in place.
    setCards((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
    setPanelCard((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
    // The last edit can land after another deck was opened; it belongs to the card's own.
    deckWorkedOn(cardDeckRef.current.get(updated.id));
  }, []);

  const handleGenerateFromSelection = useCallback(
    (selectedText: string) => {
      if (!activeSource || !projectId) {
        setError("Open a deck with a source document before generating from a selection.");
        return;
      }
      if (generating) return;
      const trimmed = selectedText.trim();
      if (trimmed.length < 20) {
        setError("Select at least 20 characters to generate flashcards.");
        return;
      }
      if (textCardTypes.length === 0) {
        setError("Select at least one card type (Front/Back or Fill-in-the-Blank) first.");
        return;
      }
      setError(null);
      deckWorkedOn(projectId);
      const taskId = startDeckGeneration({
        projectId,
        deckName: (deckName ?? "").trim() || topbarDeckLabel,
        settings: runSettings(""),
        existingSourceId: activeSource.id,
        scopeText: trimmed,
        sourceMode: "document",
        file: null,
      });
      setActiveTaskId(taskId);
      appendThread(
        {
          id: messageId(),
          role: "user",
          text: "Write cards from the passage I selected.",
          sources: [{ icon: "ri-mark-pen-line", label: activeSource.title }],
        },
        {
          id: messageId(),
          role: "assistant",
          kind: "tasks",
          taskIds: [taskId],
          labels: { [taskId]: `a passage in ${activeSource.title}` },
        },
      );
    },
    [
      activeSource,
      appendThread,
      projectId,
      generating,
      textCardTypes.length,
      startDeckGeneration,
      deckName,
      topbarDeckLabel,
      runSettings,
    ],
  );

  /** Attach a selected passage to the next chat message, like quoting it to Claude. */
  const handleAskAboutSelection = useCallback(
    (selectedText: string) => {
      const text = selectedText.trim();
      if (!text) return;
      setQuotedPassage({
        sourceId: activeSource?.id ?? null,
        sourceTitle: activeSource?.title?.slice(0, 300) ?? null,
        text: text.slice(0, 20000),
      });
      // The composer sits under the source too, so the passage attaches in place.
      window.setTimeout(() => composerRef.current?.focus(), 0);
    },
    [activeSource],
  );

  const removeCardsLocally = useCallback((ids: Set<string>) => {
    setCards((prev) => prev.filter((c) => !ids.has(c.id)));
    setTotalCards((prev) => Math.max(0, prev - ids.size));
    setDeckTotal((prev) => Math.max(0, prev - ids.size));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
    for (const id of ids) assistantSnapshotRef.current.delete(id);
    setRegenNotice((current) => (current && ids.has(current.id) ? null : current));
  }, []);

  /**
   * Delete cards with a short undo window: they leave the list now and the
   * server delete happens when the window closes.
   */
  const requestCardDelete = useCallback(
    (ids: string[], options: { label?: string; onUndo?: () => void } = {}) => {
      if (ids.length === 0) return;
      finishUndoWindow("commit");
      const idSet = new Set(ids);
      const removed = cardsRef.current.flatMap((card, index) =>
        idSet.has(card.id) ? [{ card, index }] : [],
      );
      const deckId = projectIdRef.current;
      for (const id of ids) hiddenCardIdsRef.current.add(id);
      removeCardsLocally(idSet);
      if (focusedId && idSet.has(focusedId)) {
        setOverlayOpen(false);
        setFocusedId(null);
      }

      const reveal = () => {
        for (const id of ids) hiddenCardIdsRef.current.delete(id);
      };
      const restore = () => {
        reveal();
        if (projectIdRef.current !== deckId) return;
        setCards((prev) => {
          const next = [...prev];
          for (const { card, index } of removed) next.splice(Math.min(index, next.length), 0, card);
          return next;
        });
        // Every deleted card comes back, loaded or not (removeCardsLocally counted them all).
        setTotalCards((n) => n + ids.length);
        setDeckTotal((n) => n + ids.length);
        flashCardIds(ids);
      };

      offerUndo(options.label ?? (ids.length === 1 ? "Card deleted" : `${ids.length} cards deleted`), {
        cardIds: ids,
        undo: () => {
          // First, so the cards go back to the places they held before anything replaced them.
          options.onUndo?.();
          restore();
        },
        commit: () => {
          void (async () => {
            try {
              for (let i = 0; i < ids.length; i += DELETE_BATCH_SIZE) {
                const res = await apiFetch("/api/browse/batch", {
                  method: "POST",
                  credentials: "include",
                  keepalive: true,
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "delete",
                    card_ids: ids.slice(i, i + DELETE_BATCH_SIZE),
                  }),
                });
                if (!res.ok) throw new Error(await res.text());
              }
              reveal();
            } catch (err) {
              restore();
              setError(friendlyError(err, "Could not delete those cards."));
            }
          })();
        },
      });
    },
    [finishUndoWindow, flashCardIds, focusedId, offerUndo, removeCardsLocally],
  );

  /** Clear the conversation, with the same undo window as deleting cards. */
  const clearConversation = useCallback(() => {
    const previousThread = thread;
    const previousTasks = threadTasks;
    setThread([]);
    setThreadTasks(new Map());
    offerUndo("Conversation cleared", {
      undo: () => {
        setThread(previousThread);
        setThreadTasks(previousTasks);
      },
      commit: () => undefined,
    });
  }, [offerUndo, thread, threadTasks]);

  // --- Card edits from the conversation ------------------------------------

  /** Cards a text-only edit message applies to: one card, the selection, or all. */
  const editScope = useMemo(() => {
    if (assistantCardId) {
      const card = cards.find((c) => c.id === assistantCardId);
      if (card) {
        return {
          kind: "card" as const,
          ids: [card.id] as string[] | undefined,
          label: `This card: ${cardScopePreview(card)}`,
          noun: "this card",
        };
      }
    }
    if (selectedIds.size > 0) {
      const label = `${selectedIds.size} selected ${selectedIds.size === 1 ? "card" : "cards"}`;
      return {
        kind: "selection" as const,
        ids: [...selectedIds] as string[] | undefined,
        label,
        noun: label,
      };
    }
    if (cardQuery.filter === "new" && batchCardIds && batchCardIds.length > 0) {
      const ids = batchCardIds.filter((id) => !hiddenCardIdsRef.current.has(id));
      const label = `the ${plural(ids.length, "new card")}`;
      return {
        kind: "new" as const,
        ids: ids as string[] | undefined,
        label,
        noun: label,
      };
    }
    const label = `all ${plural(projectId ? deckTotal : cards.length, "card")}`;
    return {
      kind: "all" as const,
      ids: undefined as string[] | undefined,
      label,
      noun: label,
    };
  }, [assistantCardId, batchCardIds, cardQuery.filter, cards, deckTotal, projectId, selectedIds]);

  const patchEditMessage = useCallback(
    (id: string, patch: Partial<Extract<ThreadMessage, { kind: "edit" }>>) => {
      setThread((prev) =>
        prev.map((message) =>
          message.id === id && message.role === "assistant" && message.kind === "edit"
            ? { ...message, ...patch }
            : message,
        ),
      );
    },
    [],
  );

  /** The latest agent message's changes, for its Undo (deletions have their own). */
  const agentUndoRef = useRef<{
    messageId: string;
    before: Map<string, AssistantSnapshot>;
    created: string[];
    /** Cards it suspended (undo puts them back into study). */
    suspended: string[];
    /** Cards it moved to another deck (undo brings them back). */
    moved: string[];
    /** Sources it found and added (undo removes them). */
    sources?: string[];
  } | null>(null);
  /** Suggested changes being applied right now, by proposal id. */
  const [applyingProposals, setApplyingProposals] = useState<ReadonlySet<string>>(() => new Set());

  const patchAgentMessage = useCallback(
    (id: string, update: (message: AgentThreadMessage) => AgentThreadMessage) => {
      setThread((prev) =>
        prev.map((message) =>
          message.id === id && message.role === "assistant" && message.kind === "agent"
            ? update(message)
            : message,
        ),
      );
    },
    [],
  );

  /**
   * Put one change the assistant made into the list on screen, and note it in
   * `record` for Undo. Used by a streamed reply and by accepted suggestions.
   */
  const applyAgentChange = useCallback(
    (event: AgentEvent, record: AgentChangeRecord) => {
      const { before, created, editedIds, changes } = record;
      switch (event.type) {
      case "edited": {
        for (const card of event.before) {
          // Keep the first version seen; cards it added are undone by deleting them.
          if (!before.has(card.id) && !created.includes(card.id)) {
            before.set(card.id, {
              front: card.front,
              back: card.back,
              cloze_text: card.cloze_text,
              extra: card.extra,
              tags: [...card.tags],
            });
          }
        }
        for (const card of event.cards) {
          if (!editedIds.has(card.id)) changes.edited += 1;
          editedIds.add(card.id);
        }
        const byId = new Map(event.cards.map((card) => [card.id, card]));
        const rewritten = (card: CreateListCard): CreateListCard => {
          const row = byId.get(card.id);
          return row
            ? {
                ...card,
                front: row.front,
                back: row.back,
                cloze_text: row.cloze_text,
                extra: row.extra,
                tags: row.tags,
                user_edited: true,
                updated_at: row.updated_at,
              }
            : card;
        };
        setCards((prev) => prev.map(rewritten));
        // The open card may be one a search or filter keeps out of the list.
        setPanelCard((prev) => (prev ? rewritten(prev) : prev));
        reloadCardEditors(byId.keys());
        flashCardIds(event.cards.map((card) => card.id));
        break;
      }
      case "added": {
        const drafts: CreateListCard[] = event.cards.map((card) => ({
          ...apiCardToDraft(card),
          source_id: card.source_id,
        }));
        const ids = new Set(drafts.map((card) => card.id));
        setCards((prev) => [...drafts, ...prev.filter((card) => !ids.has(card.id))]);
        setTotalCards((n) => n + drafts.length);
        setDeckTotal((n) => n + drafts.length);
        created.push(...ids);
        changes.added += drafts.length;
        flashCardIds([...ids]);
        // They stay marked as new, and in the New list, until each is opened.
        addBatchCards([...ids]);
        break;
      }
      case "deleted": {
        // The usual undo window covers these; accepted suggestions delete theirs together.
        if (record.deferredDeletes) record.deferredDeletes.push(...event.ids);
        else requestCardDelete(event.ids);
        for (const id of event.ids) {
          before.delete(id);
          const at = created.indexOf(id);
          if (at >= 0) created.splice(at, 1);
        }
        changes.deleted += event.ids.length;
        break;
      }
        case "suspended": {
          for (const id of event.ids) {
            if (event.suspended) record.suspended.add(id);
            else record.suspended.delete(id);
          }
          if (event.suspended) changes.suspended = (changes.suspended ?? 0) + event.ids.length;
          flashCardIds(event.ids);
          break;
        }
        case "moved": {
          // They live in another deck now.
          removeCardsLocally(new Set(event.ids));
          for (const id of event.ids) {
            record.moved.add(id);
            before.delete(id);
          }
          changes.moved = (changes.moved ?? 0) + event.ids.length;
          break;
        }
        default:
          break;
      }
    },
    [addBatchCards, flashCardIds, reloadCardEditors, removeCardsLocally, requestCardDelete],
  );

  /**
   * One message to the card assistant. It works out what the person means and
   * acts through its tools; each change streams back and lands in the list as
   * it happens. A generation run it asks for starts once the reply is in.
   */
  /** Send a reply's rating; null takes it back. Resolves to whether it will be learned from. */
  const sendReplyFeedback = useCallback(
    async (
      message: AgentThreadMessage,
      feedback: { id: string; rating: ReplyRating | null; reasons?: string[]; comment?: string },
    ): Promise<boolean> => {
      const deckId = projectIdRef.current;
      if (!deckId) return false;
      const messages = threadRef.current;
      const index = messages.findIndex((item) => item.id === message.id);
      const asked = messages
        .slice(0, Math.max(0, index))
        .reverse()
        .find((item): item is Extract<ThreadMessage, { role: "user" }> => item.role === "user");
      const response = await apiFetch(`/api/projects/${deckId}/agent/feedback`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedbackId: feedback.id,
          rating: feedback.rating,
          ...(feedback.reasons ? { reasons: feedback.reasons } : {}),
          ...(feedback.comment ? { comment: feedback.comment } : {}),
          ...(asked?.text ? { request: asked.text.slice(0, 4000) } : {}),
          reply: message.text.slice(0, 8000),
          cardIds: message.cardIds ?? [],
        }),
      });
      if (!response.ok) throw new Error("Couldn't send your feedback. Try again.");
      const json = (await response.json().catch(() => ({}))) as { recorded?: boolean };
      return json.recorded !== false;
    },
    [],
  );

  /** Thumbs up or down on an assistant reply; pressing the same thumb again takes it back. */
  const rateReply = useCallback(
    (messageId: string, rating: ReplyRating) => {
      const message = threadRef.current.find(
        (item): item is AgentThreadMessage => item.id === messageId && item.role === "assistant" && item.kind === "agent",
      );
      if (!message) return;
      const previous = message.feedback;
      const id = previous?.id ?? crypto.randomUUID();
      const next = previous?.rating === rating ? null : rating;
      patchAgentMessage(messageId, (m) => ({ ...m, feedback: next ? { id, rating: next } : undefined }));
      analytics.capture("card_agent_feedback", { rating: next ?? "cleared" });
      if (next === "down") setFeedbackFor(messageId);
      void sendReplyFeedback(message, { id, rating: next })
        .then((recorded) => setFeedbackLearningOff(!recorded && next !== null))
        .catch(() => {
          // Put the thumbs back as they were; the person can press again.
          patchAgentMessage(messageId, (m) => ({ ...m, feedback: previous }));
        });
    },
    [patchAgentMessage, sendReplyFeedback],
  );

  const submitReplyFeedback = useCallback(
    async ({ reasons, comment }: { reasons: string[]; comment: string }) => {
      const message = threadRef.current.find(
        (item): item is AgentThreadMessage => item.id === feedbackFor && item.role === "assistant" && item.kind === "agent",
      );
      if (!message) return;
      // The thumbs down may not have saved; sending the reasons saves it too.
      const feedback = {
        id: message.feedback?.id ?? crypto.randomUUID(),
        rating: "down" as const,
        reasons,
        comment: comment || undefined,
      };
      await sendReplyFeedback(message, feedback);
      patchAgentMessage(message.id, (m) => ({ ...m, feedback }));
    },
    [feedbackFor, patchAgentMessage, sendReplyFeedback],
  );

  /**
   * Show card runs the server started for a reply, followed like any other
   * run (and picked up again after a reload). A run already shown, as when a
   * reply is replayed, isn't added twice.
   */
  const followStartedRuns = useCallback(
    (deckId: string, runs: AgentStartedRun[], failed: Array<{ label: string; error: string }>) => {
      const messages: ThreadMessage[] = [];
      const shown = new Set(
        threadRef.current.flatMap((entry) => (entry.role === "assistant" && entry.kind === "tasks" ? entry.taskIds : [])),
      );
      for (const run of runs) {
        const taskId = followGenerationRun({ projectId: deckId, deckName: topbarDeckLabel, jobId: run.jobId });
        setActiveTaskId(taskId);
        if (shown.has(taskId)) continue;
        messages.push({
          id: messageId(),
          role: "assistant",
          kind: "tasks",
          taskIds: [taskId],
          labels: { [taskId]: run.topic ? "" : run.label },
          ...(run.topic ? { topic: true } : {}),
        });
      }
      for (const item of failed) {
        messages.push({ id: messageId(), role: "assistant", kind: "note", text: `The cards from ${item.label} didn't start: ${item.error}` });
      }
      if (messages.length > 0) appendThread(...messages);
    },
    [appendThread, followGenerationRun, topbarDeckLabel],
  );

  /**
   * Follow an assistant turn to its end: one this page sends (live, and from
   * the saved turn once the connection goes: the tab hidden while the laptop
   * slept, the network dropping), or one it picks back up, replayed from the
   * saved turn after a reload, a closed window, or from another device.
   */
  const followAgentTurn = useCallback(
    async (args: {
      replyId: string;
      deckId: string;
      turnId: string;
      /** The message to send; without it the turn is already running and is replayed. */
      send?: AgentRequest;
    }) => {
      const { replyId, deckId, turnId } = args;
      const resuming = !args.send;
      agentTurnRef.current?.abort();
      const turn = new AbortController();
      agentTurnRef.current = turn;
      agentTurnIdRef.current = { deckId, turnId };
      // A replayed reply may have finished long ago; the server says if it hasn't.
      if (!resuming) replyStarted(turnId, deckId);
      setEditRunning(true);
      // Stop ends the turn here; anything it already changed stays (and can be undone).
      const stopped = () => stoppedTurnRef.current === turn;
      // Switching decks or starting over aborts the turn; nothing after that is this view's.
      const stale = () => (turn.signal.aborted && !stopped()) || projectIdRef.current !== deckId;

      const before = new Map<string, AssistantSnapshot>();
      const created: string[] = [];
      const editedIds = new Set<string>();
      const changes: AgentChanges = { edited: 0, added: 0, deleted: 0 };
      const record: AgentChangeRecord = { before, created, editedIds, suspended: new Set(), moved: new Set(), changes };
      let failure: string | null = null;
      let ended: FollowedTurn["status"] | null = null;
      /** Sources the assistant found and added this turn. */
      const addedSources: AgentAddedSource[] = [];
      /** Card runs the server started for this reply. */
      const startedRuns: AgentStartedRun[] = [];
      // A replayed reply's changes are already in the deck: the list is reloaded rather than patched.
      let reloadTimer: number | null = null;
      const reloadSoon = () => {
        if (reloadTimer !== null) return;
        reloadTimer = window.setTimeout(() => {
          reloadTimer = null;
          if (projectIdRef.current === deckId) void loadDeckCards(deckId, { soft: true, preserveLoaded: true });
        }, 1200);
      };

      // A replay starts from the reply's first event, whatever was already saved of it.
      let replaying = resuming;
      const onEvent = (event: SequencedAgentEvent) => {
        if (stale() || stopped()) return;
        if (replaying) {
          replaying = false;
          patchAgentMessage(replyId, blankReply);
        }
        switch (event.type) {
          case "step":
            patchAgentMessage(replyId, (m) => ({ ...m, steps: [...m.steps, event.label] }));
            break;
          case "text":
            patchAgentMessage(replyId, (m) => ({ ...m, text: m.text + event.delta }));
            break;
          case "sources":
            patchAgentMessage(replyId, (m) => ({ ...m, sources: event.sources }));
            break;
          case "suggestions":
            patchAgentMessage(replyId, (m) => ({ ...m, suggestions: event.replies }));
            break;
          case "outline":
            patchAgentMessage(replyId, (m) => ({ ...m, outline: event.outline, outlineGenerated: [] }));
            break;
          case "renamed":
            setDeckName(event.name);
            setExistingDecks((prev) =>
              prev.some((deck) => deck.id === deckId)
                ? prev.map((deck) => (deck.id === deckId ? { ...deck, name: event.name } : deck))
                : [{ id: deckId, name: event.name }, ...prev],
            );
            break;
          case "style_guide":
            setStyleGuide(event.styleGuide);
            break;
          case "edited":
          case "added":
          case "deleted":
          case "suspended":
          case "moved":
            // A deck made for the move joins the deck menu straight away.
            if (event.type === "moved" && event.deckId !== deckId) {
              const moved = { id: event.deckId, name: event.deckName };
              setExistingDecks((prev) => (prev.some((deck) => deck.id === moved.id) ? prev : [moved, ...prev]));
            }
            if (resuming) {
              // Deletes were made by the page that sent it, or by the server for a page that had gone.
              tallyAgentChange(event, changes, editedIds);
              if (event.type === "deleted" || event.type === "moved") removeCardsLocally(new Set(event.ids));
              else reloadSoon();
            } else {
              applyAgentChange(event, record);
            }
            patchAgentMessage(replyId, (m) => ({ ...m, changes: { ...changes } }));
            break;
          case "deleted_on_server":
            // Already taken off the list and the counts by their `deleted` event.
            forgetDeletedCards(event.ids);
            void loadDeckCards(deckId, { soft: true, preserveLoaded: true });
            break;
          case "refresh":
            // A new study order or picture cards: the list can't be patched in place.
            void loadDeckCards(deckId, { soft: true, preserveLoaded: true });
            patchAgentMessage(replyId, (m) => ({ ...m, lasting: true }));
            break;
          case "picklist":
            patchAgentMessage(replyId, (m) => ({ ...m, picklist: event.list, picklistUsed: false }));
            break;
          case "question":
            patchAgentMessage(replyId, (m) => ({ ...m, question: event.question }));
            break;
          case "review":
            // Several checks in one reply show as one list.
            patchAgentMessage(replyId, (m) => ({
              ...m,
              review: m.review
                ? { title: m.review.title, proposals: [...m.review.proposals, ...event.review.proposals] }
                : event.review,
            }));
            break;
          case "tasks":
            patchAgentMessage(replyId, (m) => ({ ...m, tasks: event.tasks }));
            break;
          case "exam":
            patchAgentMessage(replyId, (m) => ({ ...m, exam: event.exam }));
            break;
          case "source_added":
            addedSources.push(event.source);
            patchAgentMessage(replyId, (m) => ({ ...m, addedSources: [...addedSources] }));
            // It becomes the source the Source tab shows, but the chat stays in
            // front: a deck's first source would otherwise swap the reply for it.
            setLeftTabChoice((choice) => choice ?? "chat");
            void loadProjectSources(deckId, resuming ? {} : { selectSourceId: event.source.id });
            break;
          case "generate":
            // The server starts the run itself and says so with `generation_started`.
            break;
          case "generation_started":
            startedRuns.push(...event.runs);
            if (event.runs.length > 0) changes.generated = true;
            followStartedRuns(deckId, event.runs, event.failed ?? []);
            break;
          case "error":
            failure = event.message;
            break;
          default:
            break;
        }
      };

      try {
        if (args.send) {
          ended = (await sendAgentTurn(deckId, { ...args.send, turnId }, onEvent, turn.signal)).status;
        } else {
          ended = await resumeAgentTurn(deckId, turnId, onEvent, turn.signal);
        }
      } catch (err) {
        if (!stopped()) failure = friendlyError(err, "The assistant couldn't be reached. Please try again.");
      }
      // Switching decks only stops following the reply; the server carries on with it.
      void replyEnded(turnId, turn.signal.aborted && !stopped());
      if (reloadTimer !== null) window.clearTimeout(reloadTimer);
      if (agentTurnRef.current === turn) {
        agentTurnRef.current = null;
        agentTurnIdRef.current = null;
      }
      // The view has moved on (and may be running a newer turn): leave it alone.
      if (stale()) return;
      const wasStopped = stopped() || ended === "stopped";
      if (stopped()) stoppedTurnRef.current = null;
      if (wasStopped) failure = null;
      else if (ended === "lost" && !failure) {
        failure = "This reply was cut off before it finished. Anything it changed is in the deck; ask it to carry on.";
      }
      if (resuming) void loadDeckCards(deckId, { soft: true, preserveLoaded: true });

      // A generation run it started may be reading an added source, so Undo leaves those in place.
      const undoSources = startedRuns.length > 0 ? [] : addedSources.map((source) => source.id);
      const canUndo =
        !resuming &&
        (before.size > 0 || created.length > 0 || record.suspended.size > 0 || record.moved.size > 0 || undoSources.length > 0);
      if (!resuming || canUndo) {
        agentUndoRef.current = canUndo
          ? { messageId: replyId, before, created, suspended: [...record.suspended], moved: [...record.moved], sources: undoSources }
          : null;
      }
      const touched = [...new Set([...created, ...editedIds])].slice(0, 200);
      patchAgentMessage(replyId, (m) => ({
        ...m,
        status: failure ? "error" : "done",
        error: failure ?? undefined,
        changes: { ...changes },
        canUndo,
        // A finished reply has finished its plan; a stopped or failed one shows where it got to.
        ...(m.tasks && !failure && !wasStopped
          ? { tasks: m.tasks.map((task) => (task.status === "active" ? { ...task, status: "done" as const } : task)) }
          : {}),
        ...(wasStopped ? { stopped: true, suggestions: undefined, question: undefined } : {}),
        ...(touched.length ? { cardIds: touched } : {}),
      }));
      setEditRunning(false);
      if (resuming) return;
      // A single-card scope is one-shot; a selection stays for follow-ups.
      setAssistantCardId(null);
      analytics.capture("card_agent_message", {
        deck_id: deckId,
        edited: changes.edited,
        added: changes.added,
        deleted: changes.deleted,
        generated: Boolean(changes.generated),
        failed: Boolean(failure),
        stopped: wasStopped,
      });
      if (addedSources.length > 0 || changes.added > 0 || changes.deleted > 0) {
        // Each source's card count, shown over its cards, was read before this reply's changes.
        void loadProjectSources(deckId);
      }
    },
    [applyAgentChange, followStartedRuns, forgetDeletedCards, loadDeckCards, loadProjectSources, patchAgentMessage, removeCardsLocally],
  );
  followAgentTurnRef.current = followAgentTurn;

  const runAgent = useCallback(
    async (
      message: string,
      view: AgentView,
      scopeLabel?: string,
      options: { deckId?: string; refs?: ThreadSourceRef[]; /** Replace the conversation from this message on (edit and resend, try again). */ restartFrom?: string } = {},
    ) => {
      // A deck made for this message isn't in this render's state yet.
      const deckId = options.deckId ?? projectId;
      if (!deckId || editRunning) return;
      deckWorkedOn(deckId);
      const replyId = messageId();
      // The turn's id comes from here, so a page closed straight after sending can still find the reply.
      const turnId = crypto.randomUUID();
      const restartAt = options.restartFrom ? thread.findIndex((entry) => entry.id === options.restartFrom) : -1;
      const history = agentHistory(restartAt >= 0 ? thread.slice(0, restartAt) : thread, threadTasks);
      setThread((prev) => {
        const cut = options.restartFrom ? prev.findIndex((entry) => entry.id === options.restartFrom) : -1;
        return [
          // Only the most recent change can be undone from the chat.
          ...(cut >= 0 ? prev.slice(0, cut) : prev).map((entry) =>
            entry.role === "assistant" && (entry.kind === "edit" || entry.kind === "agent") && entry.canUndo
              ? { ...entry, canUndo: false }
              : entry,
          ),
          { id: messageId(), role: "user", text: message, sources: options.refs ?? [], scope: scopeLabel },
          { id: replyId, role: "assistant", kind: "agent", status: "running", text: "", steps: [], startedAt: Date.now(), turnId },
        ];
      });
      setError(null);
      let timezone: string | undefined;
      try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      } catch {
        timezone = undefined;
      }
      await followAgentTurn({
        replyId,
        deckId,
        turnId,
        send: {
          message,
          history,
          view,
          qualityLevel,
          ...(timezone ? { timezone } : {}),
          // A card run the reply asks for goes with the composer's settings, as one typed here would.
          runSettings: runSettings("") as Record<string, unknown>,
        },
      });
    },
    [editRunning, followAgentTurn, projectId, qualityLevel, runSettings, thread, threadTasks],
  );

  /** Put back what the latest agent message changed. */
  const undoAgent = useCallback(
    async (replyId: string) => {
      const record = agentUndoRef.current;
      if (!record || record.messageId !== replyId || assistantUndoing) return;
      deckWorkedOn(projectId);
      setAssistantUndoing(true);
      setError(null);
      const restored: string[] = [];
      let failed = 0;
      const entries = [...record.before.entries()];
      for (let i = 0; i < entries.length; i += 8) {
        await Promise.all(
          entries.slice(i, i + 8).map(async ([id, snap]) => {
            try {
              await updateCardApi(id, snap);
              restored.push(id);
            } catch {
              failed++;
            }
          }),
        );
      }
      const restoredSet = new Set(restored);
      setCards((prev) =>
        prev.map((card) => {
          if (!restoredSet.has(card.id)) return card;
          const snap = record.before.get(card.id)!;
          return { ...card, ...snap, tags: [...snap.tags] };
        }),
      );
      reloadCardEditors(restored);
      if (record.created.length > 0) {
        try {
          for (let i = 0; i < record.created.length; i += DELETE_BATCH_SIZE) {
            const res = await apiFetch("/api/browse/batch", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "delete", card_ids: record.created.slice(i, i + DELETE_BATCH_SIZE) }),
            });
            if (!res.ok) throw new Error(await res.text());
          }
          removeCardsLocally(new Set(record.created));
        } catch {
          failed += record.created.length;
        }
      }
      const batch = async (body: Record<string, unknown>, ids: string[]) => {
        for (let i = 0; i < ids.length; i += DELETE_BATCH_SIZE) {
          const res = await apiFetch("/api/browse/batch", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, card_ids: ids.slice(i, i + DELETE_BATCH_SIZE) }),
          });
          if (!res.ok) throw new Error(await res.text());
        }
      };
      if (record.suspended.length > 0) {
        try {
          await batch({ action: "unsuspend" }, record.suspended);
        } catch {
          failed += record.suspended.length;
        }
      }
      if (record.moved.length > 0 && projectId) {
        try {
          await batch({ action: "move", deck_id: projectId }, record.moved);
          void loadDeckCards(projectId, { soft: true, preserveLoaded: true });
        } catch {
          failed += record.moved.length;
        }
      }
      // Sources it added go last, once the cards written from them are gone.
      const undoSources = record.sources ?? [];
      if (undoSources.length > 0 && projectId) {
        const results = await Promise.allSettled(undoSources.map((id) => deleteSourceApi(id)));
        failed += results.filter((result) => result.status === "rejected").length;
        if (undoSources.includes(cardQueryRef.current.sourceId ?? "")) {
          cardQueryRef.current = { ...cardQueryRef.current, sourceId: null };
          setCardQuery(cardQueryRef.current);
        }
        void loadProjectSources(projectId);
      }
      if (restored.length > 0) flashCardIds(restored);
      agentUndoRef.current = null;
      setAssistantUndoing(false);
      if (failed > 0) setError(`${failed} ${failed === 1 ? "change" : "changes"} could not be undone.`);
      patchAgentMessage(replyId, (m) => {
        // Accepted rewrites and suspensions were put back with the rest, so they can be decided again.
        const state = { ...(m.reviewState ?? {}) };
        for (const proposal of m.review?.proposals ?? []) {
          if (state[proposal.id] === "accepted" && (proposal.change.kind === "edit" || proposal.change.kind === "suspend")) {
            delete state[proposal.id];
          }
        }
        return { ...m, canUndo: false, undone: true, ...(m.review ? { reviewState: state } : {}) };
      });
    },
    [assistantUndoing, flashCardIds, loadDeckCards, loadProjectSources, patchAgentMessage, projectId, reloadCardEditors, removeCardsLocally],
  );

  /** Accept changes the assistant suggested under one of its replies. */
  const acceptProposals = useCallback(
    async (replyId: string, ids: string[]) => {
      const reply = thread.find(
        (entry): entry is AgentThreadMessage => entry.id === replyId && entry.role === "assistant" && entry.kind === "agent",
      );
      if (!projectId || !reply?.review) return;
      const wanted = new Set(ids);
      const proposals = reply.review.proposals.filter(
        (proposal) => wanted.has(proposal.id) && reply.reviewState?.[proposal.id] !== "accepted",
      );
      if (proposals.length === 0) return;
      deckWorkedOn(projectId);
      const sent = proposals.map((proposal) => proposal.id);
      setApplyingProposals((prev) => new Set([...prev, ...sent]));
      setError(null);
      const decided: Record<string, "accepted" | "failed"> = {};
      // Accepted changes join the reply's own, so one Undo covers them all.
      const undo = agentUndoRef.current?.messageId === replyId ? agentUndoRef.current : null;
      const record: AgentChangeRecord = {
        before: undo?.before ?? new Map(),
        created: undo?.created ?? [],
        editedIds: new Set(),
        suspended: new Set(undo?.suspended ?? []),
        moved: new Set(undo?.moved ?? []),
        // After an Undo the reply's count starts again.
        changes: { edited: 0, added: 0, deleted: 0, ...(reply.undone ? {} : (reply.changes ?? {})) },
        deferredDeletes: [],
      };
      const createdBefore = record.created.length;
      try {
        const res = await apiFetch(`/api/projects/${projectId}/agent/apply`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ proposals, hiddenIds: [...hiddenCardIdsRef.current] }),
        });
        const result = await readJson<AgentApplyResponse>(res);
        if (projectIdRef.current !== projectId) return;
        for (const event of result.events) applyAgentChange(event, record);
        for (const id of result.applied) decided[id] = "accepted";
        for (const failure of result.failed) decided[failure.id] = "failed";
        if (result.failed.length > 0) setError(result.failed[0]!.reason);
      } catch (err) {
        for (const id of sent) decided[id] = "failed";
        setError(friendlyError(err, "Couldn't apply that change. Please try again."));
      } finally {
        setApplyingProposals((prev) => new Set([...prev].filter((id) => !sent.includes(id))));
      }
      // Cards an accepted suggestion deleted or replaced share one undo window, which also
      // takes back the cards that replaced them. They stay out of the reply's own Undo, which
      // could only remove the new cards and leave the old ones deleted.
      const deleted = record.deferredDeletes ?? [];
      if (deleted.length > 0) {
        const replacements = record.created.splice(createdBefore);
        const removing = new Set(deleted);
        const reopened = proposals
          .filter((proposal) => decided[proposal.id] === "accepted" && proposal.cardIds.some((id) => removing.has(id)))
          .map((proposal) => proposal.id);
        const deckId = projectId;
        requestCardDelete(deleted, {
          label:
            replacements.length > 0
              ? deleted.length === 1
                ? "Card replaced"
                : `${deleted.length} cards replaced`
              : undefined,
          onUndo: () => {
            if (replacements.length > 0) {
              removeCardsLocally(new Set(replacements));
              void (async () => {
                try {
                  for (let i = 0; i < replacements.length; i += DELETE_BATCH_SIZE) {
                    const res = await apiFetch("/api/browse/batch", {
                      method: "POST",
                      credentials: "include",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "delete", card_ids: replacements.slice(i, i + DELETE_BATCH_SIZE) }),
                    });
                    if (!res.ok) throw new Error(await res.text());
                  }
                } catch (err) {
                  setError(friendlyError(err, "Could not remove the replacement cards."));
                  if (projectIdRef.current === deckId) void loadDeckCards(deckId, { soft: true, preserveLoaded: true });
                }
              })();
            }
            // Back to undecided, so the suggestion can be accepted again.
            patchAgentMessage(replyId, (m) => {
              const state = { ...(m.reviewState ?? {}) };
              for (const id of reopened) delete state[id];
              const changes = m.changes
                ? {
                    ...m.changes,
                    added: Math.max(0, m.changes.added - replacements.length),
                    deleted: Math.max(0, m.changes.deleted - deleted.length),
                  }
                : m.changes;
              return { ...m, reviewState: state, ...(changes ? { changes } : {}) };
            });
          },
        });
      }
      const canUndo =
        record.before.size > 0 || record.created.length > 0 || record.suspended.size > 0 || record.moved.size > 0;
      if (canUndo) {
        agentUndoRef.current = {
          messageId: replyId,
          before: record.before,
          created: record.created,
          suspended: [...record.suspended],
          moved: [...record.moved],
          sources: undo?.sources,
        };
      }
      setThread((prev) =>
        prev.map((entry) => {
          if (entry.role !== "assistant" || (entry.kind !== "agent" && entry.kind !== "edit")) return entry;
          if (entry.id !== replyId) return canUndo && entry.canUndo ? { ...entry, canUndo: false } : entry;
          if (entry.kind !== "agent") return entry;
          return {
            ...entry,
            reviewState: { ...(entry.reviewState ?? {}), ...decided },
            changes: { ...record.changes },
            ...(canUndo ? { canUndo: true, undone: false } : {}),
          };
        }),
      );
    },
    [applyAgentChange, loadDeckCards, patchAgentMessage, projectId, removeCardsLocally, requestCardDelete, thread],
  );

  const skipProposals = useCallback(
    (replyId: string, ids: string[]) => {
      patchAgentMessage(replyId, (m) => ({
        ...m,
        reviewState: { ...(m.reviewState ?? {}), ...Object.fromEntries(ids.map((id) => [id, "skipped" as const])) },
      }));
    },
    [patchAgentMessage],
  );

  const undoAssistant = useCallback(
    async (editMessageId: string) => {
      const snapshot = assistantSnapshotRef.current;
      if (snapshot.size === 0 || assistantUndoing) return;
      setAssistantUndoing(true);
      deckWorkedOn(projectIdRef.current);
      setError(null);
      const restored: string[] = [];
      const failed: string[] = [];
      const entries = [...snapshot.entries()];
      const CHUNK = 8;
      for (let i = 0; i < entries.length; i += CHUNK) {
        await Promise.all(
          entries.slice(i, i + CHUNK).map(async ([id, snap]) => {
            try {
              await updateCardApi(id, {
                front: snap.front,
                back: snap.back,
                cloze_text: snap.cloze_text,
                extra: snap.extra,
                tags: snap.tags,
              });
              restored.push(id);
            } catch {
              failed.push(id);
            }
          }),
        );
      }
      const restoredSet = new Set(restored);
      setCards((prev) =>
        prev.map((card) => {
          if (!restoredSet.has(card.id)) return card;
          const snap = snapshot.get(card.id)!;
          return { ...card, ...snap, tags: [...snap.tags] };
        }),
      );
      reloadCardEditors(restored);
      if (restored.length > 0) flashCardIds(restored);
      assistantSnapshotRef.current = new Map();
      setAssistantUndoing(false);
      if (failed.length > 0) {
        setError(
          `Restored ${restored.length} of ${entries.length} cards. ${failed.length} could not be reverted.`,
        );
      }
      patchEditMessage(editMessageId, {
        canUndo: false,
        summary: `Reverted ${plural(restored.length, "card")}.`,
      });
    },
    [assistantUndoing, flashCardIds, patchEditMessage, reloadCardEditors],
  );

  /** Point the composer at the cards to rewrite (selection toolbar / card sparkle). */
  const focusComposerForEdit = useCallback((cardId: string | null) => {
    setAssistantCardId(cardId);
    setNarrowPane("left");
    composerRef.current?.focus();
  }, []);

  const showRegenNotice = useCallback((notice: typeof regenNotice) => {
    if (regenNoticeTimerRef.current) window.clearTimeout(regenNoticeTimerRef.current);
    setRegenNotice(notice);
    if (notice) {
      regenNoticeTimerRef.current = window.setTimeout(() => {
        setRegenNotice((current) => (current?.id === notice.id ? null : current));
        regenNoticeTimerRef.current = null;
      }, 12_000);
    }
  }, []);

  /**
   * Tile-level one-click rewrites: turn the card into an AnKing-style mnemonic
   * card, or regenerate it from its source. Both keep the card type and replace
   * its content fields; the previous content is kept briefly for Undo.
   */
  const runCardAction = useCallback(
    async (id: string, action: CardAiAction) => {
      const card = cardsRef.current.find((c) => c.id === id);
      if (!card || cardActionBusy.has(id)) return;
      deckWorkedOn(projectId);
      setCardActionBusy((prev) => new Map(prev).set(id, action));
      setError(null);
      try {
        const previous = snapshotOf(card);
        const res =
          action === "mnemonic" ? await generateCardMnemonicApi(id) : await regenerateCardApi(id);
        setCards((prev) =>
          prev.map((c) =>
            c.id === id
              ? {
                  ...c,
                  front: res.front,
                  back: res.back,
                  cloze_text: res.cloze_text,
                  extra: res.extra,
                  user_edited: true,
                  updated_at: res.updated_at,
                }
              : c,
          ),
        );
        reloadCardEditors([id]);
        showRegenNotice({ id, action, previous });
        analytics.capture(action === "mnemonic" ? "card_mnemonic_rewritten" : "card_regenerated", {
          deck_id: projectId,
          card_type: card.type,
          surface: "create-tile",
        });
        flashCardIds([id]);
      } catch (err) {
        setError(
          friendlyError(
            err,
            action === "mnemonic"
              ? "Could not turn this card into a mnemonic card."
              : "Could not regenerate the card.",
          ),
        );
      } finally {
        setCardActionBusy((prev) => {
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [cardActionBusy, flashCardIds, projectId, reloadCardEditors, showRegenNotice],
  );

  const undoRegenerate = useCallback(async () => {
    if (!regenNotice) return;
    const { id, previous } = regenNotice;
    showRegenNotice(null);
    deckWorkedOn(projectIdRef.current);
    // Optimistic restore; the PUT confirms it.
    setCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...previous, tags: [...previous.tags] } : c)));
    reloadCardEditors([id]);
    try {
      await updateCardApi(id, {
        front: previous.front,
        back: previous.back,
        cloze_text: previous.cloze_text,
        extra: previous.extra,
      });
      flashCardIds([id]);
    } catch (err) {
      setError(friendlyError(err, "Could not undo the rewrite."));
    }
  }, [flashCardIds, regenNotice, reloadCardEditors, showRegenNotice]);

  /** Ensure a deck exists (creating one if needed) before adding a manual card. */
  const ensureProjectId = useCallback(async (): Promise<string> => {
    if (projectId) return projectId;
    const name = (deckName ?? "").trim() || "New deck";
    return createProject(name);
  }, [projectId, deckName, createProject]);

  const createCardFrom = useCallback(
    async (
      pid: string,
      payload: Record<string, unknown>,
      options: { openEditor?: boolean } = {},
    ) => {
      const res = await apiFetch("/api/cards", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: pid, ...payload }),
      });
      const card = await readJson<Parameters<typeof apiCardToDraft>[0]>(res);
      const draft = apiCardToDraft(card);
      deckWorkedOn(pid);
      // The list runs newest first, so a new card always goes on top.
      setCards((prev) => {
        if (prev.some((c) => c.id === draft.id)) return prev;
        return [draft, ...prev];
      });
      setTotalCards((n) => n + 1);
      setDeckTotal((n) => n + 1);
      flashCardIds([draft.id]);
      setFocusedId(draft.id);
      // Blank cards open straight into the editor; fully composed ones just
      // land in the list.
      if (options.openEditor !== false) {
        setOverlayOpen(true);
        setNarrowPane("card");
      }
      scrollCardIntoView(draft.id);
    },
    [flashCardIds, scrollCardIntoView],
  );

  async function writeManualCard(type: CardType = "basic") {
    setError(null);
    try {
      const pid = await ensureProjectId();
      const payload =
        type === "cloze"
          ? {
              type,
              cloze_text: "",
              extra: "",
              tags: [] as string[],
            }
          : type === "image-occlusion"
            ? { type, front: "", back: "", tags: [] as string[] }
            : {
                type: "basic" as const,
                front: "",
                back: "",
                tags: [] as string[],
              };
      await createCardFrom(pid, payload);
    } catch (err) {
      setError(friendlyError(err, "Could not add a card"));
    }
  }

  const beginSourceImageOcclusion = useCallback(
    (selection: SourceImageSelection) => {
      if (!activeSource) return;
      setError(null);
      setSourceImageOcclusionTarget({
        sourceId: activeSource.id,
        imageUrl: selection.imageUrl,
        sourceRef: selection.sourceRef,
      });
    },
    [activeSource],
  );

  const createSourceImageOcclusionCard = useCallback(
    async ({
      front,
      occlusionData,
      sourceId,
      sourceRef,
    }: {
      front: string;
      occlusionData: ImageOcclusionData;
      sourceId: string;
      sourceRef: string | null;
    }) => {
      const pid = await ensureProjectId();
      await createCardFrom(pid, {
        type: "image-occlusion",
        front,
        back: "",
        occlusion_data: occlusionData,
        source_id: sourceId,
        source_ref: sourceRef,
        tags: [],
      });
    },
    [createCardFrom, ensureProjectId],
  );

  const handleViewSource = useCallback((target: { sourceId: string; snippet: string }) => {
    const sourceId = target.sourceId?.trim();
    if (!sourceId) return;
    setActiveSourceId(sourceId);
    void prefetchSourceDocument(sourceId);
    setViewTab("notes");
    setLeftTabChoice("source");
    setNarrowPane("left");
    revealLeftRef.current();
    const text = (target.snippet ?? "").trim();
    if (text) {
      setSourceScrollTarget({ text, nonce: Date.now() });
    }
  }, []);

  // "Show in source" from the study window: once the deck's cards are loaded,
  // focus the card and scroll its source to the card's evidence quote.
  const pendingCardFocusRef = useRef<string | null>(initialCardId);
  useEffect(() => {
    const cardId = pendingCardFocusRef.current;
    // Wait for this deck's list to load: before its first load the list is
    // empty and not yet loading, and the card would never be found.
    if (!cardId || !projectId || cardsLoading || cardsLoadedFor !== projectId) return;
    pendingCardFocusRef.current = null;
    const loaded = cards.find((c) => c.id === cardId);
    if (loaded) {
      setFocusedId(cardId);
      setOverlayOpen(true);
    }
    void (async () => {
      let quote = loaded?.source_quote ?? null;
      let sourceId = initialSourceId;
      if (!quote || !sourceId) {
        try {
          const res = await apiFetch(`/api/cards/${cardId}/explain?kind=explain`);
          if (res.ok) {
            const state = (await res.json()) as { source?: { id?: string | null; quote?: string | null } | null };
            quote = quote ?? state.source?.quote ?? null;
            sourceId = sourceId ?? state.source?.id ?? null;
          }
        } catch {
          // The source still opens, just without the scroll.
        }
      }
      if (sourceId) handleViewSource({ sourceId, snippet: quote ?? "" });
    })();
  }, [projectId, cardsLoading, cardsLoadedFor, cards, handleViewSource, initialSourceId]);

  const openSourceMenu = useCallback(() => {
    setNarrowPane("left");
    composerRef.current?.openSourceMenu();
  }, []);

  const hasMoreCards = Boolean(projectId) && cards.length < totalCards;

  // --- Selecting every card the list shows ---------------------------------------

  const [selectingAll, setSelectingAll] = useState(false);
  /** Bumped by each Select all and each change to the selection by hand; a stale answer is dropped. */
  const selectAllRunRef = useRef(0);

  /** A selection change from the list (a row, Clear, Esc) stops a Select all on its way. */
  const changeSelection = useCallback((next: Set<string>) => {
    selectAllRunRef.current++;
    setSelectingAll(false);
    setSelectedIds(next);
  }, []);

  /**
   * Select all (and Mod+A): every card the list's search and filters match,
   * not only the pages loaded so far, as on the Cards page. The loaded cards
   * are checked at once; the rest come from the server.
   */
  const selectAllCards = useCallback(async () => {
    const loaded = cardsRef.current.map((card) => card.id);
    const run = ++selectAllRunRef.current;
    setSelectedIds(new Set(loaded));
    const deckId = projectIdRef.current;
    if (!deckId || !hasMoreCards) {
      setSelectingAll(false);
      return;
    }
    const query = cardQueryRef.current;
    setSelectingAll(true);
    try {
      const params = new URLSearchParams({ deck_id: deckId, select_all: "1" });
      if (query.search.trim()) params.set("q", query.search.trim());
      if (query.tag) params.set("tag", query.tag);
      if (query.state) params.set("state", query.state);
      if (query.sourceId) params.set("source_id", query.sourceId);
      if (query.filter === "new" && query.jobIds.length > 0) params.set("job_ids", query.jobIds.join(","));
      if (query.filter === "new" && query.cardIds.length > 0) params.set("card_ids", query.cardIds.join(","));
      const res = await apiFetch(`/api/browse/cards?${params}`, { credentials: "include" });
      const data = await readJson<{ ids?: unknown; truncated?: boolean }>(res);
      // The selection, the list or the deck changed while this was loading.
      if (run !== selectAllRunRef.current || cardQueryRef.current !== query || projectIdRef.current !== deckId) return;
      if (!Array.isArray(data.ids)) throw new Error("the card list didn't come back");
      const hidden = hiddenCardIdsRef.current;
      // The New list leaves out cards opened before it was switched to, as its pages do.
      const seen = query.filter === "new" ? new Set(query.seenIds) : null;
      const ids = data.ids.filter(
        (id): id is string => typeof id === "string" && !hidden.has(id) && !(seen?.has(id) ?? false),
      );
      setSelectedIds(new Set([...loaded, ...ids]));
      if (data.truncated) setError(`Selected the first ${ids.length.toLocaleString()} cards, the most one selection can hold.`);
    } catch (err) {
      if (run === selectAllRunRef.current) setError(friendlyError(err, "Couldn't select every card"));
    } finally {
      if (run === selectAllRunRef.current) setSelectingAll(false);
    }
  }, [hasMoreCards]);

  useEffect(() => {
    const root = listScrollRef.current;
    const target = loadMoreRef.current;
    if (!root || !target || !hasMoreCards || cardsLoading || loadingMoreCards) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && projectId) {
          void loadDeckCards(projectId, true);
        }
      },
      { root, rootMargin: "240px", threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMoreCards, cardsLoading, loadingMoreCards, loadDeckCards, projectId, cards.length]);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(HIGHLIGHTS_STORAGE_KEY);
      if (stored === "0" || stored === "false") setShowCardHighlights(false);
      else if (stored === "1" || stored === "true") setShowCardHighlights(true);
    } catch {
      // Ignore storage access issues (private mode, etc.).
    }
  }, []);

  const setShowCardHighlightsPersisted = useCallback((next: boolean) => {
    setShowCardHighlights(next);
    try {
      window.localStorage.setItem(HIGHLIGHTS_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage access issues.
    }
  }, []);

  // --- Columns ---------------------------------------------------------------

  // Columns give way as the page narrows, so the card list keeps a usable width.
  const workspaceObserverRef = useRef<ResizeObserver | null>(null);
  const attachWorkspace = useCallback((el: HTMLDivElement | null) => {
    workspaceRef.current = el;
    workspaceObserverRef.current?.disconnect();
    workspaceObserverRef.current = null;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setWorkspaceWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    workspaceObserverRef.current = observer;
  }, []);

  /**
   * The source and generator never fold away on their own: the card panel
   * narrows first, then the left pane, and past that the open card floats
   * over the list instead of taking a column.
   */
  const layout = useMemo(() => {
    let leftWidth = leftPane.width;
    let sideWidth = cardPanelOpen ? sidePane.width : 0;
    const leftShown = leftOpen;
    let sideFloats = false;
    if (workspaceWidth > NARROW_WIDTH) {
      // Splitters are 1px each.
      const room = () =>
        workspaceWidth - (leftShown ? leftWidth + 1 : 0) - (cardPanelOpen ? sideWidth + 1 : 0);
      if (room() < CARDS_MIN_WIDTH) sideWidth = Math.max(SIDE_WIDTH.min, sideWidth - (CARDS_MIN_WIDTH - room()));
      if (leftShown && room() < CARDS_MIN_WIDTH) {
        leftWidth = Math.max(LEFT_WIDTH.min, leftWidth - (CARDS_MIN_WIDTH - room()));
      }
      if (room() < CARDS_MIN_WIDTH) sideFloats = true;
    }
    const columns = [
      leftShown ? `${leftWidth}px 1px` : null,
      "minmax(0, 1fr)",
      // The card column keeps its tracks when closed (at zero), so opening and
      // closing animate its width instead of jumping.
      sideFloats ? null : cardPanelOpen ? `1px ${sideWidth}px` : "0px 0px",
    ]
      .filter(Boolean)
      .join(" ");
    return { columns, leftShown, sideFloats, sideWidth };
  }, [cardPanelOpen, leftOpen, leftPane.width, sidePane.width, workspaceWidth]);

  useEffect(() => {
    revealLeftRef.current = () => {
      if (!leftOpen) setLeftOpenPersisted(true);
    };
  }, [leftOpen, setLeftOpenPersisted]);

  /** The deck has something to read: the left pane offers Source | Chat. */
  const hasSources = sources.length > 0;
  const leftTab: LeftTab = hasSources ? (leftTabChoice ?? "source") : "chat";
  const showLeftTab = useCallback((tab: LeftTab) => {
    setLeftTabChoice(tab);
    setNarrowPane("left");
  }, []);

  const lastAssistantId = useMemo(() => {
    for (let i = thread.length - 1; i >= 0; i--) {
      if (thread[i].role === "assistant") return thread[i].id;
    }
    return null;
  }, [thread]);
  // Looking at the chat marks its replies as seen.
  useEffect(() => {
    if (leftTab === "chat" && lastAssistantId) setChatSeenId(lastAssistantId);
  }, [leftTab, lastAssistantId]);
  const chatUnread = leftTab !== "chat" && Boolean(lastAssistantId) && lastAssistantId !== chatSeenId;
  const latestLine = useMemo(() => latestThreadLine(thread, threadTasks), [thread, threadTasks]);

  // --- Which cards the list shows ----------------------------------------------

  const applyCardQuery = useCallback(
    (patch: Partial<CardQuery>) => {
      const next = { ...cardQueryRef.current, ...patch };
      cardQueryRef.current = next;
      setCardQuery(next);
      setSelectedIds(new Set());
      const deckId = projectIdRef.current;
      if (deckId) void loadDeckCards(deckId, { soft: true });
    },
    [loadDeckCards],
  );

  useEffect(() => {
    if (searchInput === cardQueryRef.current.search) return;
    const timer = window.setTimeout(() => applyCardQuery({ search: searchInput }), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, applyCardQuery]);

  // Names for the blocks cards cite ("Website::Chunk3" → its heading or opening
  // words), fetched once per source the first time a loaded card cites a block.
  const [sourceSections, setSourceSections] = useState<ReadonlyMap<string, Readonly<Record<string, SourceSection>>>>(
    () => new Map(),
  );
  const sectionsRequestedRef = useRef(new Set<string>());
  useEffect(() => {
    for (const card of cards) {
      const sourceId = card.source_id;
      if (!sourceId || !isBlockRef(card.source_ref) || sectionsRequestedRef.current.has(sourceId)) continue;
      sectionsRequestedRef.current.add(sourceId);
      void (async () => {
        try {
          const res = await apiFetch(`/api/sources/${sourceId}/sections`);
          if (!res.ok) throw new Error(String(res.status));
          const json = (await res.json()) as { sections?: Record<string, SourceSection> };
          if (json.sections) setSourceSections((prev) => new Map(prev).set(sourceId, json.sections!));
        } catch {
          // Labels stay "Section N"; try again the next time the list changes.
          sectionsRequestedRef.current.delete(sourceId);
        }
      })();
    }
  }, [cards]);

  /** A card row's section label: open its source there (or at the card's quote). */
  const showCardSource = useCallback(
    (cardId: string) => {
      const card = cardsRef.current.find((c) => c.id === cardId);
      const sourceId = card?.source_id;
      if (!card || !sourceId) return;
      const section = card.source_ref ? sourceSections.get(sourceId)?.[card.source_ref] : undefined;
      handleViewSource({ sourceId, snippet: section?.snippet || card.source_quote || "" });
    },
    [handleViewSource, sourceSections],
  );

  /** Sources the list can be narrowed to. */
  const sourceOptions = useMemo(
    () =>
      sources.map((source) => ({
        id: source.id,
        title: source.title,
        icon: sourceTypeIconClass(source.type),
      })),
    [sources],
  );

  const filterSource = cardQuery.sourceId
    ? (sources.find((source) => source.id === cardQuery.sourceId) ?? null)
    : null;

  /** Read a source in the left pane. */
  const openSource = useCallback(
    (sourceId: string) => {
      setActiveSourceId(sourceId);
      void prefetchSourceDocument(sourceId);
      showLeftTab("source");
    },
    [showLeftTab],
  );

  const openCard = useCallback(
    (id: string) => {
      setFocusedId(id);
      setOverlayOpen(true);
      setNarrowPane("card");
      scrollCardIntoView(id);
    },
    [scrollCardIntoView],
  );

  // --- New cards waiting for review --------------------------------------------

  const batchJobsKey = newReview.jobs.join(",");
  const batchCardsKey = newReview.cards.join(",");
  /** Runs and single cards in the batch, as one key the fetched ids are tagged with. */
  const batchKey = `${batchJobsKey}|${batchCardsKey}`;
  const batchOpen = hasBatch(newReview);
  /** Ids of the batch's cards, tagged with the batch they were fetched for. */
  const [batch, setBatch] = useState<{ key: string; ids: string[] } | null>(null);
  useEffect(() => {
    if (!projectId || (!batchJobsKey && !batchCardsKey)) {
      setBatch({ key: batchKey, ids: [] });
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        // Every card of the batch by id, in deck order: a whole book's run is
        // thousands of cards, and all of them are new until they are opened.
        const params = new URLSearchParams({ deck_id: projectId, select_all: "1" });
        if (batchJobsKey) params.set("job_ids", batchJobsKey);
        if (batchCardsKey) params.set("card_ids", batchCardsKey);
        const res = await apiFetch(`/api/browse/cards?${params}`, { credentials: "include" });
        const data = await readJson<{ ids: string[] }>(res);
        if (!cancelled) setBatch({ key: batchKey, ids: data.ids });
      } catch {
        // Counting can wait for the next change; the cards themselves are fine.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, batchJobsKey, batchCardsKey, batchKey]);

  // Read during render, not from the copy below: for one render after the batch
  // grows, that copy still holds the old ids and the batch would look all seen.
  const currentBatchIds = batch && batch.key === batchKey ? batch.ids : null;
  useEffect(() => {
    setBatchCardIds(currentBatchIds);
  }, [currentBatchIds]);

  // New runs finishing, and cards the assistant writes, while the New list is open join it.
  useEffect(() => {
    const query = cardQueryRef.current;
    if (query.filter !== "new") return;
    const jobIds = batchJobsKey ? batchJobsKey.split(",") : [];
    const cardIds = batchCardsKey ? batchCardsKey.split(",") : [];
    if (jobIds.join(",") === query.jobIds.join(",") && cardIds.join(",") === query.cardIds.join(",")) return;
    applyCardQuery({ jobIds, cardIds });
  }, [batchJobsKey, batchCardsKey, applyCardQuery]);

  const seenSet = useMemo(() => new Set(newReview.seen), [newReview.seen]);
  const reviewJobIds = useMemo(() => new Set(batchJobsKey ? batchJobsKey.split(",") : []), [batchJobsKey]);
  /** Cards from the latest runs not opened yet, in deck order. */
  const unseenIds = useMemo(
    () =>
      // A closed batch has nothing new, even before its card ids are cleared.
      batchOpen
        ? (currentBatchIds ?? []).filter((id) => !seenSet.has(id) && !hiddenCardIdsRef.current.has(id))
        : [],
    // `cards` changes when a card is deleted (hidden), which this has to see.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [batchOpen, currentBatchIds, seenSet, cards],
  );
  const unseenSet = useMemo(() => new Set(unseenIds), [unseenIds]);

  const markSeen = newReview.markSeen;
  // Opening a card in the side panel is what makes it no longer new.
  useEffect(() => {
    if (focusedId && unseenSet.has(focusedId)) markSeen([focusedId]);
  }, [focusedId, unseenSet, markSeen]);

  const finishBatch = newReview.finish;
  // Every card in the batch has been seen: close it, once the New list isn't open.
  useEffect(() => {
    if (!batchOpen || currentBatchIds === null || unseenIds.length > 0) return;
    if (cardQuery.filter === "new") return;
    finishBatch();
  }, [batchOpen, currentBatchIds, unseenIds.length, cardQuery.filter, finishBatch]);

  const setCardFilter = useCallback(
    (filter: CardListFilter) => {
      applyCardQuery(
        filter === "new"
          ? { filter, jobIds: newReview.jobs, cardIds: newReview.cards, sourceId: null, seenIds: newReview.seen }
          : { filter, jobIds: [], cardIds: [], seenIds: [] },
      );
    },
    [applyCardQuery, newReview.jobs, newReview.cards, newReview.seen],
  );

  const setCardSort = useCallback(
    (sort: CardSort) => {
      try {
        window.localStorage.setItem(CARD_SORT_STORAGE_KEY, sort);
      } catch {
        // The sort still applies; it just isn't remembered.
      }
      applyCardQuery({ sort });
    },
    [applyCardQuery],
  );

  /** Deleted cards stop counting as new, even if the delete is undone. */
  const deleteCards = useCallback(
    (ids: string[]) => {
      markSeen(ids);
      requestCardDelete(ids);
      deckWorkedOn(projectIdRef.current);
    },
    [markSeen, requestCardDelete],
  );

  /** Step through the list from the side panel. */
  const stepCard = useCallback(
    (delta: number) => {
      const at = cards.findIndex((card) => card.id === focusedId);
      const next = cards[at < 0 ? 0 : at + delta];
      if (next) openCard(next.id);
    },
    [cards, focusedId, openCard],
  );

  const originalAvailable = activeSource ? sourceHasOriginal(activeSource) : false;
  const effectiveTab: SourceViewTab =
    viewTab === "original" && originalAvailable ? "original" : "notes";

  const deleteSource = useCallback(
    async (sourceId: string) => {
      if (!projectId) return;
      await deleteSourceApi(sourceId);
      deckWorkedOn(projectId);
      if (cardQueryRef.current.sourceId === sourceId) cardQueryRef.current = { ...cardQueryRef.current, sourceId: null };
      setCardQuery(cardQueryRef.current);
      await Promise.all([loadProjectSources(projectId), loadDeckCards(projectId, { soft: true })]);
    },
    [loadDeckCards, loadProjectSources, projectId],
  );

  const cardCount = projectId ? deckTotal : cards.length;
  const canEditCards = Boolean(projectId) && cardCount > 0;
  const scoped = editScope.kind !== "all" && attachments.length === 0;
  /** Until the deck's cards arrive, the assistant has nothing to work on. */
  const deckLoading =
    Boolean(projectId) && (cardsLoading || (cardsRefreshing && cards.length === 0));
  const canSend =
    !working &&
    !deckLoading &&
    (attachments.length > 0 || draftHasText);

  /** Running generations for this deck that can be stopped. */
  const stoppableTasks = tasks.filter(
    (task) =>
      task.kind === "generation" &&
      task.projectId === projectId &&
      task.status === "running" &&
      task.jobId,
  );
  const waitingToGenerate = thread.some(
    (message) =>
      message.role === "assistant" && message.kind === "tasks" && message.pendingGeneration,
  );

  /** The newest cards each running generation has saved, for its progress card. */
  const taskPreviews = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const task of tasks) {
      if (task.kind !== "generation" || task.status !== "running" || task.projectId !== projectId) continue;
      const jobs = new Set(taskJobIds(task));
      if (jobs.size === 0) continue;
      const fronts = cards
        .filter((card) => card.job_id && jobs.has(card.job_id))
        .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))
        .slice(0, 3)
        .map((card) => cardScopePreview(card))
        .filter(Boolean);
      if (fronts.length) map.set(task.id, fronts);
    }
    return map;
  }, [cards, projectId, tasks]);

  const stopTask = useCallback(
    async (task: { id: string; jobId?: string }) => {
      if (!task.jobId) return;
      await stopGeneration(task.id, task.jobId).catch((err) =>
        setError(friendlyError(err, "Could not stop generating. Please try again.")),
      );
    },
    [stopGeneration],
  );

  /** Carry on a run that ended short (stopped, at the usage limit, cut off) over the sections it left. */
  function continueTask(task: BackgroundTask) {
    const continueJobId = task.continueJobId;
    // A run restored from the saved conversation is not in the app's task list,
    // so its offer is taken, and put back if the new run can't start, here.
    const setOffer = (value: string | undefined) =>
      setThreadTasks((prev) => {
        const current = prev.get(task.id);
        if (!current || current.continueJobId === value) return prev;
        return new Map(prev).set(task.id, { ...current, continueJobId: value });
      });
    const taskId = continueGeneration(
      { ...task, projectId: task.projectId ?? projectId ?? undefined },
      () => setOffer(continueJobId),
    );
    if (!taskId) return;
    deckWorkedOn(task.projectId ?? projectId);
    setOffer(undefined);
    setError(null);
    setActiveTaskId(taskId);
    // The new run reads as the same source the first one named.
    const label = thread
      .flatMap((message) => (message.role === "assistant" && message.kind === "tasks" ? [message.labels?.[task.id]] : []))
      .find(Boolean);
    appendThread({
      id: messageId(),
      role: "assistant",
      kind: "tasks",
      taskIds: [taskId],
      ...(label ? { labels: { [taskId]: label } } : {}),
    });
  }

  /** Stop the assistant's reply, like Claude's stop button. */
  function stopAgentTurn() {
    const turn = agentTurnRef.current;
    if (!turn) return;
    // The turn keeps working on the server without this page, so it has to be told.
    const saved = agentTurnIdRef.current;
    if (saved) void cancelAgentTurn(saved.deckId, saved.turnId);
    stoppedTurnRef.current = turn;
    turn.abort();
  }

  async function handleStop() {
    setStopping(true);
    setError(null);
    try {
      // Sources still uploading finish and stay in the deck; only their generation is called off.
      pendingGenerationsRef.current = [];
      setThread((prev) =>
        prev.map((message) =>
          message.role === "assistant" && message.kind === "tasks" && message.pendingGeneration
            ? { ...message, pendingGeneration: false }
            : message,
        ),
      );
      await Promise.all(stoppableTasks.map((task) => stopGeneration(task.id, task.jobId!)));
    } catch (err) {
      setError(friendlyError(err, "Could not stop generating. Please try again."));
    } finally {
      setStopping(false);
    }
  }

  async function handleSend() {
    if (working || deckLoading || sendingRef.current) return;
    // `working` only turns on once a run starts; creating the deck comes first.
    sendingRef.current = true;
    try {
      await sendMessage();
    } finally {
      sendingRef.current = false;
    }
  }

  /** What's on screen right now, as the assistant is told it. */
  function currentAgentView(): AgentView {
    return {
      openCardId: assistantCardId ?? (overlayOpen ? focusedId : null),
      // The model reads a few ids; past that, the count and the filters say which cards.
      selectedIds: [...selectedIds].slice(0, MAX_VIEW_SELECTED_IDS),
      selectedCount: selectedIds.size,
      selectedAll: selectedIds.size > 0 && selectedIds.size >= totalCards,
      tag: cardQuery.tag || null,
      state: cardQuery.state || null,
      readingSourceId: leftTab === "source" ? (activeSource?.id ?? null) : null,
      filterSourceId: cardQuery.sourceId,
      showingNew: cardQuery.filter === "new",
      // The route refuses a longer one, and with it the message.
      search: cardQuery.search.trim().slice(0, MAX_VIEW_SEARCH_CHARS) || null,
      hiddenIds: [...hiddenCardIdsRef.current],
    };
  }

  async function sendMessage(typed?: string, extra: { view?: Partial<AgentView>; refs?: ThreadSourceRef[] } = {}) {
    setError(null);
    const message = (typed ?? draft.get()).trim();
    // A message too long to be an instruction is study material in its own right.
    if (message.length > MAX_CUSTOM_INSTRUCTIONS_CHARS) {
      await sendSources(
        [...attachments, { id: newAttachmentId(), kind: "text", text: message }],
        "",
        true,
      );
      return;
    }
    if (attachments.length > 0 && typed === undefined) {
      await sendSources(attachments, message, true);
      return;
    }
    if (!message) return;
    // Every message goes to the card assistant, which works out what was meant:
    // "make 100 cards on the Krebs cycle" as much as "shorten cards 3 to 8".
    // A first message with no deck yet gets one, which the assistant then names.
    let deckId = projectId;
    let newDeck = false;
    if (!deckId) {
      try {
        deckId = await createProject(suggestDeckName([], message));
        newDeck = true;
      } catch (err) {
        setError(friendlyError(err, "Could not create the deck"));
        return;
      }
    }
    const quote = quotedPassage;
    if (typed === undefined) setDraftText("");
    setQuotedPassage(null);
    await runAgent(
      message,
      {
        ...currentAgentView(),
        ...(newDeck ? { newDeck: true } : {}),
        ...(quote ? { selection: quote } : {}),
        ...(extra.view ?? {}),
      },
      editScope.kind === "all" ? undefined : editScope.label,
      {
        deckId,
        refs: [...(quote ? [{ icon: "ri-double-quotes-l", label: quotePreview(quote.text) }] : []), ...(extra.refs ?? [])],
      },
    );
  }

  /** Send the items ticked in a list the assistant showed, as the next message. */
  function sendPicked(replyId: string, items: AgentPickItem[]) {
    const reply = thread.find(
      (message): message is AgentThreadMessage =>
        message.id === replyId && message.role === "assistant" && message.kind === "agent",
    );
    const list = reply?.picklist;
    if (!list || items.length === 0 || working || deckLoading || sendingRef.current) return;
    const [one, many] = (
      {
        glossary: ["term", "terms"],
        objectives: ["objective", "objectives"],
        exam_topics: ["exam topic", "exam topics"],
        tables: ["table", "tables"],
        worked_examples: ["worked example", "worked examples"],
      } as const
    )[list.kind];
    const count = `${items.length} ${items.length === 1 ? one : many}`;
    const text =
      list.kind === "objectives"
        ? `Write cards for ${items.length === 1 ? "this objective" : `these ${count}`}.`
        : `Make cards for ${items.length === 1 ? `this ${one}` : `these ${count}`}.`;
    patchAgentMessage(replyId, (message) => ({ ...message, picklistUsed: true }));
    sendingRef.current = true;
    void sendMessage(text, {
      view: {
        picked: {
          kind: list.kind,
          sourceId: list.sourceId,
          ...(list.note ? { note: list.note } : {}),
          items: items.map((item) => ({ label: item.label, ...(item.detail ? { detail: item.detail } : {}) })),
        },
      },
      refs: [{ icon: "ri-list-check-2", label: count }],
    }).finally(() => {
      sendingRef.current = false;
    });
  }

  /**
   * The message that can be edited and sent again, or its reply tried again:
   * the newest one, when it went to the assistant with nothing attached.
   */
  const resendable = (() => {
    if (working || deckLoading) return null;
    for (let index = thread.length - 1; index >= 0; index--) {
      const entry = thread[index]!;
      if (entry.role !== "user") continue;
      const reply = thread[index + 1];
      const last = index + 2 >= thread.length;
      if (!last || entry.sources.length > 0 || !reply || reply.role !== "assistant" || reply.kind !== "agent") return null;
      // Running it again would repeat what Undo can't put back: an exam, a generation run, deleted or reordered cards.
      const lasting =
        reply.lasting ||
        Boolean(reply.exam) ||
        Boolean(reply.changes?.generated) ||
        (reply.changes?.deleted ?? 0) > 0 ||
        (reply.outlineGenerated?.length ?? 0) > 0;
      if (lasting) return null;
      return { userId: entry.id, replyId: reply.id };
    }
    return null;
  })();

  /** Send the newest message again, as it was or reworded, replacing its reply (whose changes are undone first). */
  async function resendMessage(userMessageId: string, text?: string) {
    if (!resendable || resendable.userId !== userMessageId || sendingRef.current) return;
    const user = thread.find((entry) => entry.id === userMessageId);
    const reply = thread.find((entry) => entry.id === resendable.replyId);
    if (!user || user.role !== "user") return;
    const message = (text ?? user.text).trim();
    if (!message) return;
    sendingRef.current = true;
    try {
      if (reply?.role === "assistant" && reply.kind === "agent" && reply.canUndo) await undoAgent(reply.id);
      await runAgent(message, currentAgentView(), user.scope, { restartFrom: userMessageId });
    } finally {
      sendingRef.current = false;
    }
  }

  /** A suggested reply, sent as if typed. */
  function sendSuggestion(text: string) {
    if (working || deckLoading || sendingRef.current) return;
    sendingRef.current = true;
    void sendMessage(text).finally(() => {
      sendingRef.current = false;
    });
  }

  /** Generate from the sections picked in an outline the assistant showed. */
  function generateFromOutline(replyId: string, picked: number[]) {
    const reply = thread.find(
      (message): message is AgentThreadMessage =>
        message.id === replyId && message.role === "assistant" && message.kind === "agent",
    );
    const outline = reply?.outline;
    if (!projectId || !outline || picked.length === 0 || working) return;
    const sections = picked.map((index) => outline.sections[index]).filter(Boolean);
    const chunkIndices = sections.flatMap((section) => section!.chunkIndices);
    if (chunkIndices.length === 0) return;
    setError(null);
    deckWorkedOn(projectId);
    const taskId = startDeckGeneration({
      projectId,
      deckName: topbarDeckLabel,
      settings: runSettings(""),
      existingSourceId: outline.sourceId,
      chunkIndices,
      sourceMode: "document",
      file: null,
    });
    setActiveTaskId(taskId);
    patchAgentMessage(replyId, (message) => ({
      ...message,
      outlineGenerated: [...new Set([...(message.outlineGenerated ?? []), ...picked])],
    }));
    const label =
      sections.length === 1 ? sections[0]!.title : `${sections.length} sections of ${outline.sourceTitle}`;
    appendThread(
      {
        id: messageId(),
        role: "user",
        text: `Generate cards from ${label}.`,
        sources: [{ icon: "ri-list-check-2", label: outline.sourceTitle }],
      },
      { id: messageId(), role: "assistant", kind: "tasks", taskIds: [taskId], labels: { [taskId]: label } },
    );
  }

  // A message sent from Home or a deck page runs as soon as the deck it is for
  // has opened (until then it would start a new one) with its card settings.
  const openingDeck = Boolean(initialDeckId) && decksLoading;
  useEffect(() => {
    if (working || deckLoading || openingDeck || !choiceReady) return;
    if (handoffPendingRef.current) {
      handoffPendingRef.current = null;
      void handleSend();
    } else if (initialPrompt && consumeAutoSend(initialPrompt)) void handleSend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt, working, deckLoading, openingDeck, choiceReady]);

  const controls: GenerationControls = {
    detailLevel,
    onDetailLevelChange: (value) => {
      setDetailLevel(value);
      rememberChoice({ detailLevel: value });
    },
    qualityLevel,
    onQualityLevelChange: (value) => {
      setQualityLevel(value);
      rememberChoice({ qualityLevel: value });
    },
    selectedTypes,
    onToggleCardType: toggleCardType,
    imageOcclusion,
    onImageOcclusionChange: (value) => {
      setImageOcclusion(value);
      rememberChoice({ imageOcclusion: value });
    },
    focusPreset,
    onFocusPresetChange: (value) => {
      setFocusPreset(value);
      rememberChoice({ focusPreset: value });
    },
    targetExam,
    onTargetExamChange: (value) => {
      setTargetExam(value);
      rememberChoice({ targetExam: value });
    },
    settingsExam: generationPreferences?.targetExam ?? null,
    clozeHints,
    onClozeHintsChange: (value) => {
      setClozeHints(value);
      rememberChoice({ clozeHints: value });
    },
    clozeOneByOne,
    onClozeOneByOneChange: (value) => {
      setClozeOneByOne(value);
      rememberChoice({ clozeOneByOne: value });
    },
    autoTags,
    onAutoTagsChange: (value) => {
      setAutoTags(value);
      rememberChoice({ autoTags: value });
    },
    styleGuide: projectId ? { set: styleGuide.trim().length > 0, onEdit: () => setStyleGuideOpen(true) } : null,
  };

  const workingLabel = editRunning
    ? "Editing cards…"
    : generating
      ? "Generating cards…"
      : "Adding your source…";

  const composerProps = {
    ref: composerRef,
    draft,
    attachments,
    onAttachmentsChange: setAttachments,
    controls,
    canSend,
    working,
    workingLabel,
    onStop: editRunning
      ? stopAgentTurn
      : stoppableTasks.length > 0 || waitingToGenerate
        ? () => void handleStop()
        : undefined,
    stopLabel: editRunning ? "Stop the reply" : "Stop generating and keep the cards so far",
    stopping,
    returnTo: projectId ? `/create?deck=${projectId}` : "/create",
    onSend: () => void handleSend(),
    onAddSourcesOnly: () => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      void sendSources(attachments, draft.get().trim(), false).finally(() => {
        sendingRef.current = false;
      });
    },
    onImport: openDeckImport,
    quote: quotedPassage
      ? {
          label: quotePreview(quotedPassage.text),
          title: quotedPassage.text,
          onClear: () => setQuotedPassage(null),
        }
      : null,
  };

  const errorBanner = error ? (
    <CreateErrorBanner error={error} onOpenBilling={() => openSettings("billing")} onDismiss={() => setError(null)} />
  ) : null;

  const threadIntro =
    thread.length === 0 ? (
      <div className="dhc-intro">
        {deckLoading
          ? <SkeletonBar width="60%" height={14} />
          : cardCount > 0
            ? `${plural(cardCount, "card")}${
                sources.length > 0 ? ` from ${plural(sources.length, "source")}` : ""
              }. Tell me what to change, add another source, or ask for more cards.`
            : sources.length > 0
              ? `${plural(sources.length, "source")} ready. Send a message to generate cards from ${
                  sources.length === 1 ? "it" : "them"
                }, with any instructions you like.`
              : "This deck is empty. Add a source or name a topic to generate cards."}
      </div>
    ) : null;

  /** The assistant's last reply offered its own next steps; those replace the generic ones. */
  const lastMessage = thread[thread.length - 1];
  const replyHasSuggestions = Boolean(
    lastMessage && lastMessage.role === "assistant" && "suggestions" in lastMessage && lastMessage.suggestions?.length,
  );
  const showSuggestions =
    canEditCards && !working && attachments.length === 0 && !draftHasText && !replyHasSuggestions;

  const narrow = workspaceWidth > 0 && workspaceWidth <= NARROW_WIDTH;
  /** Too narrow for a card column: the open card floats over the list. */
  const sideFloats = !narrow && layout.sideFloats;
  /** The panel keeps the width it had open while it slides away. */
  const lastSideWidthRef = useRef(layout.sideWidth);
  if (cardPanelOpen && layout.sideWidth > 0) lastSideWidthRef.current = layout.sideWidth;

  // Esc closes the card panel, unless a menu, a dialog, the card being edited or
  // a half-written field elsewhere (the message box, the source notes) should take it.
  useEffect(() => {
    if (!cardPanelOpen || narrow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      const field = target?.closest<HTMLElement>("input, textarea, select, [contenteditable='true']");
      if (field) {
        if (field.closest(".dhc-side-col")) return;
        const text = "value" in field ? String((field as HTMLInputElement).value) : (field.textContent ?? "");
        if (text.trim()) return;
      }
      if (document.querySelector("[aria-modal='true'], [role='menu']")) return;
      setOverlayOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cardPanelOpen, narrow]);

  const focusedIndex = focused ? cards.findIndex((card) => card.id === focused.id) : -1;
  /**
   * A search, filter or other sort shows the deck differently, where a card's place in the list
   * is not its number in the deck (the one the assistant uses and answers
   * with), so the panel shows no number there.
   */
  const listNarrowed =
    cardQuery.filter !== "all" ||
    cardQuery.search.trim().length > 0 ||
    Boolean(cardQuery.sourceId) ||
    Boolean(cardQuery.tag) ||
    Boolean(cardQuery.state) ||
    cardQuery.sort !== DEFAULT_CREATE_CARD_SORT;

  const cardSide = focused ? (
    <CardEditorContent
      key={cardEditorKey(focused.id, cardRevisions)}
      card={draftToOverlayCard(focused)}
      // The assistant is rewriting cards: edits made here now would save over its changes.
      busy={generating || cardsLoading || editRunning}
      title={focusedIndex >= 0 && !listNarrowed ? `Card ${focusedIndex + 1}` : "Card"}
      subtitle={cardTypeLabel(focused.type, "short")}
      headerStart={
        <div className="dhc-card-nav">
          <button
            type="button"
            className="dh-bench-iconbtn"
            onClick={() => stepCard(-1)}
            disabled={focusedIndex <= 0}
            aria-label="Previous card"
            title="Previous card"
          >
            <i className="ri-arrow-up-s-line" aria-hidden />
          </button>
          <button
            type="button"
            className="dh-bench-iconbtn"
            onClick={() => stepCard(1)}
            disabled={focusedIndex < 0 || focusedIndex >= cards.length - 1}
            aria-label="Next card"
            title="Next card"
          >
            <i className="ri-arrow-down-s-line" aria-hidden />
          </button>
        </div>
      }
      onClose={narrow ? undefined : () => setOverlayOpen(false)}
      onSaved={handleCardSaved}
      onDelete={() => deleteCards([focused.id])}
      onViewSource={handleViewSource}
      allowUnlinkSource
    />
  ) : (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <div className="dh-bench-panel__heading">
          <div className="dh-bench-panel__title">No card open</div>
          <div className="dh-bench-panel__sub">
            {cardCount > 0 ? `${plural(cardCount, "card")} in this deck` : "No cards yet"}
          </div>
        </div>
      </div>
      {cardCount > 0 || deckLoading ? (
        <div className="dhc-side-empty">
          <i className="ri-cursor-line" aria-hidden />
          <p>Pick a card in the list to edit it here. ↑ ↓ moves between cards.</p>
        </div>
      ) : (
        <CardPanelEmptyPreview />
      )}
    </>
  );

  /** Sources still uploading or being read, shown in the source picker. */
  const pendingSources = tasks
    .filter((task) => task.kind === "source" && task.projectId === projectId && task.status === "running")
    .map((task) => ({ id: task.id, title: task.title }));

  /** The open source, as the second step of the left pane's breadcrumb. */
  const sourceCrumb = activeSource ? (
    <>
      <span className="dhc-crumb-sep" aria-hidden>
        /
      </span>
      <Hint label="Switch source, or add one">
        <SourcePicker
          sources={sources}
          pending={pendingSources}
          activeId={activeSource.id}
          disabled={working}
          onOpen={openSource}
          onAdd={openSourceMenu}
          onDelete={deleteSource}
        />
      </Hint>
    </>
  ) : null;

  /** How the open source is shown: linked passages, and the original file or page. */
  const sourceTools = activeSource ? (
    <>
      {effectiveTab === "notes" || activeSource.type === "pdf" || activeSource.type === "docx" || activeSource.type === "pptx" ? (
        <Hint label={showCardHighlights ? "Hide the passages cards came from" : "Highlight the passages cards came from"}>
          <button
            type="button"
            className="dhc-icon-btn"
            aria-pressed={showCardHighlights}
            aria-label="Highlight passages linked to cards"
            onClick={() => setShowCardHighlightsPersisted(!showCardHighlights)}
          >
            <i className="ri-mark-pen-line" aria-hidden />
          </button>
        </Hint>
      ) : null}
      {originalAvailable ? (
        <Hint label={effectiveTab === "original" ? "Back to the text" : "Show the original file"}>
          <button
            type="button"
            className="dhc-icon-btn"
            aria-pressed={effectiveTab === "original"}
            aria-label="Show the original file"
            onClick={() => setViewTab(effectiveTab === "original" ? "notes" : "original")}
          >
            <i className="ri-pages-line" aria-hidden />
          </button>
        </Hint>
      ) : activeSource.externalUrl ? (
        <Hint label="Open the original page in a new tab">
          <a
            href={activeSource.externalUrl}
            target="_blank"
            rel="noreferrer"
            className="dhc-icon-btn"
            aria-label="Open the original page"
          >
            <i className="ri-external-link-line" aria-hidden />
          </a>
        </Hint>
      ) : null}
    </>
  ) : null;

  const sourceView = activeSource ? (
    <>
      <div className="dhc-left-doc">
        <div className="dhc-source-body">
          {effectiveTab === "original" ? (
            <SourceFileViewer
              key={activeSource.id}
              sourceId={activeSource.id}
              sourceType={activeSource.type}
              onGenerateFromSelection={handleGenerateFromSelection}
              onAskAboutSelection={handleAskAboutSelection}
              onCreateOcclusionFromImage={beginSourceImageOcclusion}
              cardMarks={cardMarks}
              activeCardId={focusedId}
              onOpenCard={openCard}
            />
          ) : (
            <SourceDocumentEditor
              key={activeSource.id}
              sourceId={activeSource.id}
              showToolbar={false}
              onSaved={() => deckWorkedOn(projectId)}
              scrollTarget={sourceScrollTarget}
              cardLinks={cardLinks}
              activeCardId={focusedId}
              onCardLinkClick={openCard}
              onGenerateFromSelection={handleGenerateFromSelection}
              generateFromSelectionDisabled={generating}
              onAskAboutSelection={handleAskAboutSelection}
              onCreateOcclusionFromImage={beginSourceImageOcclusion}
              createOcclusionDisabled={generating || sourceTaskRunning}
            />
          )}
        </div>
      </div>
    </>
  ) : (
    <div style={s.sourceEmpty}>
      <div style={s.emptyAnchor}>
        <div style={s.emptyMain}>
          <p style={s.emptyText} className="dh-shimmer-text">
            Opening your source…
          </p>
        </div>
      </div>
    </div>
  );

  /** Opening a deck by URL: hold the start screen back until the deck resolves. */
  const booting = (Boolean(initialDeckId) && decksLoading && !projectId) || (resuming && !projectId);
  /** Nothing in the deck yet: the left pane offers ways to start. */
  const showWelcome =
    thread.length === 0 && !hasSources && cardCount === 0 && !deckLoading && !working;
  const openingLeft = Boolean(projectId) && openingDeckId === projectId && leftTabChoice === null && !working;
  const leftRendered = narrow || layout.leftShown;

  return (
    <div
      className="dhc-shell"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files") || deckImportOpen) return;
        // Leave drops inside an editor (e.g. the source document) to that editor.
        if ((e.target as Element).closest?.("[contenteditable='true']")) return;
        e.preventDefault();
        setNarrowPane("left");
        composerRef.current?.addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <PageHeaderSlot menuItems={headerMenuItems} />

      {booting ? (
        <CreateWorkspaceSkeleton />
      ) : (
        <>
          {narrow ? (
            <div className="dh-seg dhc-pane-switch" role="group" aria-label="Create panes">
              <button
                type="button"
                aria-pressed={narrowPane === "left"}
                onClick={() => setNarrowPane("left")}
              >
                {leftTab === "source" ? "Source" : "Chat"}
              </button>
              <button
                type="button"
                aria-pressed={narrowPane === "cards"}
                onClick={() => setNarrowPane("cards")}
              >
                Cards
              </button>
              <button
                type="button"
                aria-pressed={narrowPane === "card"}
                onClick={() => setNarrowPane("card")}
              >
                Card
              </button>
            </div>
          ) : null}

          <div
            ref={attachWorkspace}
            className="dhc-workspace"
            data-narrow={narrow}
            data-pane={narrowPane}
            data-panel-moving={cardPanelMoving || undefined}
            style={narrow ? undefined : { gridTemplateColumns: layout.columns }}
          >
            {leftRendered ? (
              <section
                className="dhc-chat dhc-left"
                data-tab={leftTab}
                aria-label={leftTab === "source" ? "Source and generator" : "Chat"}
              >
                <div
                  className="dhc-chat__header"
                  data-crumb={leftTab === "source" && activeSource ? true : undefined}
                >
                  <Hint label="Switch deck">
                    <DeckSwitcher
                      decks={existingDecks}
                      currentId={projectId}
                      label={topbarDeckLabel}
                      disabled={decksLoading || generating}
                      onSelect={(value) => void handleDeckChange(value)}
                    />
                  </Hint>
                  {leftTab === "source" ? sourceCrumb : null}
                  <span className="dh-spacer" />
                  {leftTab === "source" ? sourceTools : null}
                  {leftTab === "chat" && !showWelcome && thread.length > 0 && !working ? (
                    <Hint label="Clear the conversation">
                      <button
                        type="button"
                        className="dhc-icon-btn"
                        aria-label="Clear conversation"
                        onClick={clearConversation}
                      >
                        <i className="ri-eraser-line" aria-hidden />
                      </button>
                    </Hint>
                  ) : null}
                  {projectId ? (
                    <Hint label="Deck options: rename, export, share and more">
                      <DeckActionsMenu
                        deck={{
                          id: projectId,
                          title: topbarDeckLabel,
                          cardCount: deckTotal,
                        }}
                        omit={["create"]}
                        variant="create-topbar"
                        align="right"
                        onRenamed={(name) => {
                          setDeckName(name);
                          setExistingDecks((prev) =>
                            prev.map((deck) => (deck.id === projectId ? { ...deck, name } : deck)),
                          );
                        }}
                        onDuplicated={(copy) => {
                          const nextDecks = [
                            { id: copy.id, name: copy.name },
                            ...existingDecks.filter((d) => d.id !== copy.id),
                          ];
                          setExistingDecks(nextDecks);
                          void activateExistingDeck(copy.id, nextDecks);
                        }}
                        onDeleted={(deletedId) => {
                          forgetCreateDeck(deletedId);
                          setExistingDecks((prev) => prev.filter((d) => d.id !== deletedId));
                          startNewDeck();
                          router.replace("/create");
                        }}
                        onPublish={(deckId) => router.push(deckHref(deckId, "sharing"))}
                      />
                    </Hint>
                  ) : null}
                  {hasSources ? (
                    <div className="dh-seg dhc-left-tabs" role="group" aria-label="Left pane shows">
                      <Hint label="Show the source">
                        <button
                          type="button"
                          aria-pressed={leftTab === "source"}
                          aria-label="Source"
                          onClick={() => showLeftTab("source")}
                        >
                          <i className="ri-file-text-line dhc-left-tabs__icon" aria-hidden />
                          <span className="dhc-left-tabs__label">Source</span>
                        </button>
                      </Hint>
                      <Hint label="Show the chat">
                        <button
                          type="button"
                          aria-pressed={leftTab === "chat"}
                          aria-label={chatUnread ? "Chat, new reply" : "Chat"}
                          onClick={() => showLeftTab("chat")}
                        >
                          <i className="ri-chat-3-line dhc-left-tabs__icon" aria-hidden />
                          <span className="dhc-left-tabs__label">Chat</span>
                          {chatUnread ? (
                            <span className="dhc-new-dot" role="img" aria-label="New reply" />
                          ) : null}
                        </button>
                      </Hint>
                    </div>
                  ) : projectId && !showWelcome && !openingLeft ? (
                    <button
                      type="button"
                      className="dhc-add-source"
                      onClick={openSourceMenu}
                      disabled={working}
                    >
                      <i className="ri-add-line" aria-hidden />
                      Add a source
                    </button>
                  ) : null}
                </div>

                {leftTab === "source" ? (
                  sourceView
                ) : openingLeft ? (
                  <CreateLeftSkeleton />
                ) : showWelcome ? (
                  <CreateWelcome
                    disabled={working}
                    onSource={(action) => composerRef.current?.addSource(action)}
                    onImport={() => composerProps.onImport("anki")}
                  />
                ) : (
                  <>
                  <CreateThread
                    messages={thread}
                    tasks={threadTasks}
                    intro={threadIntro}
                    undoing={assistantUndoing}
                    onUndoEdit={(id) => {
                      const target = thread.find((m) => m.id === id);
                      if (target?.role === "assistant" && target.kind === "agent") void undoAgent(id);
                      else void undoAssistant(id);
                    }}
                    onOpenBilling={() => openSettings("billing")}
                    reviewJobIds={reviewJobIds}
                    newCardCount={unseenIds.length}
                    onReviewNew={() => {
                      setCardFilter("new");
                      setNarrowPane("cards");
                    }}
                    busy={working || deckLoading}
                    onSuggestion={sendSuggestion}
                    onGenerateOutline={generateFromOutline}
                    onUsePickList={sendPicked}
                    onAcceptProposals={(id, ids) => void acceptProposals(id, ids)}
                    onSkipProposals={skipProposals}
                    applyingProposals={applyingProposals}
                    resendable={resendable}
                    onResend={(id, text) => void resendMessage(id, text)}
                    qualityLevel={qualityLevel}
                    onRate={rateReply}
                    onShowSource={(sourceId, snippet) => handleViewSource({ sourceId, snippet })}
                    taskPreviews={taskPreviews}
                    onStopTask={stopTask}
                    onContinueTask={continueTask}
                  />
                  </>
                )}

                {leftTab === "source" && latestLine ? (
                  <div className={`dhc-last${latestLine.error ? " is-error" : ""}`} role="status">
                    <span className="dhc-last__mark" aria-hidden>
                      <i
                        className={
                          latestLine.working
                            ? "ri-loader-4-line icon-spin"
                            : latestLine.error
                              ? "ri-error-warning-line"
                              : "ri-sparkling-2-line"
                        }
                      />
                    </span>
                    <span className="dhc-last__text" title={latestLine.text}>
                      {latestLine.text}
                    </span>
                    <button type="button" className="dhc-last__open" onClick={() => showLeftTab("chat")}>
                      Open chat
                    </button>
                  </div>
                ) : null}

                <div className="dhc-dock">
                  {errorBanner}
                  {showSuggestions && leftTab === "chat" && !openingLeft ? (
                    <div className="dhc-suggest">
                      {CREATE_CHAT_SUGGESTIONS.slice(0, EDIT_SUGGESTION_COUNT).map(
                        (suggestion) => (
                          <button
                            key={suggestion.label}
                            type="button"
                            className="dhc-shortcut"
                            onClick={() => {
                              setDraftText(suggestion.prompt);
                              composerRef.current?.focus();
                            }}
                          >
                            {suggestion.label}
                          </button>
                        ),
                      )}
                    </div>
                  ) : null}
                  <CreateComposer
                    {...composerProps}
                    variant="docked"
                    hideSettings={scoped}
                    placeholder={
                      scoped
                        ? `What should I do with ${editScope.kind === "card" ? "this card" : "these cards"}?`
                        : quotedPassage
                          ? "Ask about this passage, or make cards from it…"
                          : showWelcome
                            ? "What do you want to learn?"
                            : !canEditCards
                              ? "Ask for cards on anything, or add a source…"
                              : "Ask for more cards, or to fix, find or check them…"
                    }
                    scope={
                      scoped
                        ? {
                            label: editScope.label,
                            onClear: () => {
                              setAssistantCardId(null);
                              setSelectedIds(new Set());
                              if (editScope.kind === "new") setCardFilter("all");
                            },
                          }
                        : null
                    }
                  />
                </div>
              </section>
            ) : null}

            {!narrow && layout.leftShown ? (
              <PaneSplitter
                pane={leftPane}
                min={LEFT_WIDTH.min}
                max={LEFT_WIDTH.max}
                side="before"
                label="Resize the source and chat pane"
              />
            ) : null}

            <section className="dhc-panel dhc-cards-col" aria-label="Cards">
              {undoMessage ? (
                <div className="dhc-toast" role="status">
                  <span>{undoMessage}</span>
                  <button
                    type="button"
                    className="dhc-toast__undo"
                    onClick={() => finishUndoWindow("undo")}
                  >
                    Undo
                  </button>
                </div>
              ) : null}
              <CreateCardsPane
                cards={cards}
                totalCards={deckTotal}
                projectId={projectId}
                cardsLoading={cardsLoading}
                cardsRefreshing={cardsRefreshing}
                loadingMoreCards={loadingMoreCards}
                hasMoreCards={hasMoreCards}
                busy={generating || editRunning}
                focusedId={focusedId}
                overlayOpen={overlayOpen}
                flashIds={flashIds}
                pulseIds={pulseIds}
                actionBusy={cardActionBusy}
                rewriteNotice={
                  regenNotice ? { id: regenNotice.id, action: regenNotice.action } : null
                }
                selectedIds={selectedIds}
                generating={generating}
                scopedCardId={assistantCardId}
                studyHref={projectId && cardCount > 0 ? `/decks/${projectId}/study` : null}
                filter={cardQuery.filter}
                onFilterChange={setCardFilter}
                newCount={unseenIds.length}
                unseenIds={unseenSet}
                search={searchInput}
                onSearchChange={setSearchInput}
                sourceFilter={
                  filterSource
                    ? {
                        id: filterSource.id,
                        title: filterSource.title,
                        icon: sourceTypeIconClass(filterSource.type),
                      }
                    : null
                }
                sort={cardQuery.sort}
                onSortChange={setCardSort}
                sourceOptions={sourceOptions}
                onSourceFilterChange={(sourceId) => applyCardQuery({ sourceId })}
                tag={cardQuery.tag}
                onTagChange={(tag) => applyCardQuery({ tag })}
                cardState={cardQuery.state}
                onCardStateChange={(state) => applyCardQuery({ state })}
                onClearFilters={() => applyCardQuery({ sourceId: null, tag: "", state: "" })}
                sourceSections={sourceSections}
                onShowCardSource={showCardSource}
                onShowChat={
                  !narrow && !layout.leftShown ? () => setLeftOpenPersisted(true) : undefined
                }
                listScrollRef={listScrollRef}
                loadMoreRef={loadMoreRef}
                cardRowRefs={cardRowRefs}
                onSelectionChange={changeSelection}
                onSelectAll={() => void selectAllCards()}
                selectingAll={selectingAll}
                matchingCount={totalCards}
                onOpenCard={openCard}
                onCreateCard={(type) => void writeManualCard(type)}
                onDeleteCard={(id) => deleteCards([id])}
                onDeleteSelected={() => deleteCards([...selectedIds])}
                onAssistCard={(id) => focusComposerForEdit(id)}
                onGenerateMnemonic={(id) => void runCardAction(id, "mnemonic")}
                onRegenerateCard={(id) => void runCardAction(id, "regenerate")}
                onUndoRewrite={() => void undoRegenerate()}
                onDismissRewriteNotice={() => showRegenNotice(null)}
                onOpenAssistant={() => focusComposerForEdit(null)}
              />
            </section>

            {!narrow && !sideFloats ? (
              <PaneSplitter
                pane={sidePane}
                min={SIDE_WIDTH.min}
                max={SIDE_WIDTH.max}
                side="after"
                label="Resize the card panel"
                className={`dhc-workspace__splitter--quiet${cardPanelOpen ? "" : " is-closed"}`}
              />
            ) : null}

            {narrow || !sideFloats || cardPanelMounted ? (
              <section
                className="dhc-side-col"
                data-float={sideFloats}
                data-open={narrow || cardPanelOpen}
                inert={!narrow && !cardPanelOpen}
                style={
                  sideFloats
                    ? { width: layout.sideWidth }
                    : narrow
                      ? undefined
                      : ({ "--dhc-side-width": `${lastSideWidthRef.current}px` } as React.CSSProperties)
                }
                aria-label="Open card"
              >
                {narrow || cardPanelMounted ? (
                  <div className="dh-panel dh-panel--float dh-cards-panel dhc-side">{cardSide}</div>
                ) : null}
              </section>
            ) : null}
          </div>
        </>
      )}

      {sourceImageOcclusionTarget ? (
        <SourceImageOcclusionDialog
          target={sourceImageOcclusionTarget}
          disabled={generating}
          onClose={() => setSourceImageOcclusionTarget(null)}
          onCreate={createSourceImageOcclusionCard}
        />
      ) : null}

      <AnkiImportOverlay
        open={deckImportOpen}
        initialMode={deckImportMode}
        backLabel="Cancel"
        onClose={() => setDeckImportOpen(false)}
      />

      <ReplyFeedbackDialog
        open={feedbackFor !== null}
        learningOff={feedbackLearningOff}
        onClose={() => setFeedbackFor(null)}
        onSubmit={submitReplyFeedback}
      />

      <StyleGuideDialog
        open={styleGuideOpen}
        deckName={topbarDeckLabel}
        value={styleGuide}
        onClose={() => setStyleGuideOpen(false)}
        onSave={saveStyleGuide}
      />
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  sourceEmpty: {
    flex: 1,
    position: "relative",
    textAlign: "center",
  },
  // Every pane uses the same icon-top anchor. Keeping the action in normal
  // flow below this anchor lets copy wrap without ever being covered.
  emptyAnchor: {
    position: "absolute",
    top: "calc(50% - 44px)",
    left: 0,
    right: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    padding: "0 40px",
    boxSizing: "border-box",
    textAlign: "center",
  },
  emptyMain: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 12,
    width: "100%",
  },
  emptyIcon: {
    fontSize: 36,
    lineHeight: 1,
    color: "var(--fg-quaternary)",
    flexShrink: 0,
  },
  emptyAction: {
    marginTop: 12,
    flexShrink: 0,
  },
  emptyText: {
    margin: 0,
    font: "400 14px/20px var(--font-sans)",
    color: "var(--fg-quaternary)",
    maxWidth: 300,
    minHeight: 40,
  },
};

function DeckSwitcher({
  decks,
  currentId,
  label,
  disabled,
  onSelect,
}: {
  decks: DeckOption[];
  currentId: string | null;
  label: string;
  disabled?: boolean;
  onSelect: (value: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="dhc-menu-root dhc-menu-root--shrink">
      <button
        type="button"
        className="create-topbar-control create-deck-btn"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <i
          className="ri-folder-3-line create-topbar-control__icon"
          aria-hidden
        />
        <span className="create-topbar-control__label create-topbar-control__label--strong">{label}</span>
        <i
          className={`${open ? "ri-arrow-up-s-line" : "ri-arrow-down-s-line"} create-topbar-control__caret`}
          aria-hidden
        />
      </button>

      {open ? (
        <DeckMenu
          decks={decks}
          currentId={currentId}
          placement="down"
          align="left"
          onNew={() => {
            setOpen(false);
            onSelect(NEW_DECK_VALUE);
          }}
          onSelect={(deckId) => {
            setOpen(false);
            onSelect(deckId);
          }}
        />
      ) : null}
    </div>
  );
}

/** The Create page's error notice; a reached usage limit gets its own wording and action. */
function CreateErrorBanner({
  error,
  onOpenBilling,
  onDismiss,
}: {
  error: string;
  onOpenBilling: () => void;
  onDismiss: () => void;
}) {
  const limit = useUsageLimitCopy();
  const reached = isAiCreditsExhaustedMessage(error);
  return (
    <div className="notice notice-error dhc-notice" role="alert">
      <i className="ri-error-warning-line" aria-hidden />
      <span style={{ flex: 1, minWidth: 0 }}>{reached ? limit.message : error}</span>
      {reached ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenBilling}>
          {limit.actionLabel}
        </button>
      ) : null}
      <button type="button" className="dhc-error__close" onClick={onDismiss} aria-label="Dismiss error">
        <i className="ri-close-line" />
      </button>
    </div>
  );
}
