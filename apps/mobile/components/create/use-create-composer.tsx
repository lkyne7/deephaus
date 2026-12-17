import type { DashboardStats } from "@deephaus/api-client";
import type { Project, TargetExam } from "@deephaus/shared";
import * as DocumentPicker from "expo-document-picker";
import { router, useFocusEffect, type Href } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { CardOptionsSheet } from "@/components/create/card-options-sheet";
import type { ComposerHandle, ComposerProps } from "@/components/create/composer-types";
import type { NativeMenuEntry } from "@/components/ui/menu-sheet";
import { TextPromptModal } from "@/components/ui/text-prompt-modal";
import { api } from "@/lib/api";
import { useBackgroundTasks } from "@/lib/background-tasks-context";
import { classifyChatInput } from "@/lib/create-chat";
import { createInputLabel, truncateTitle } from "@/lib/create-input";
import {
  DEFAULT_CREATE_OPTIONS,
  createOptionsFromNewDeckSettings,
  loadCreateOptions,
  saveCreateOptions,
  type CreateOptions,
} from "@/lib/create-options";
import type { CreateDeck, PickedFile } from "@/lib/create-runs";
import { offlineData } from "@/lib/offline-data";
import { useRefreshOnResume } from "@/hooks/use-refresh-on-resume";
import { useRequireConnection } from "@/hooks/use-require-connection";
import { deckDisplayName } from "@/lib/deck-name";
import { friendlyError } from "@/lib/friendly-error";
import { recentDecks } from "@/lib/recent-decks";
import { useOnline } from "@/lib/use-online";

/** About one line of the deck menu on a phone. */
export const MENU_DECK_NAME_CHARS = 22;
const MAX_MENU_DECKS = 8;
/** Lets a pop-up menu finish closing before something else is presented. */
const MENU_CLOSE_MS = 300;

/**
 * The composer's state, shared by Home and Create so it behaves the same in
 * both: the text, a picked file, the deck it adds to, card options, and what
 * + and the deck menu offer. `base` is the area whose stack opens the card
 * editor and the importer, so Back returns to the screen that opened them.
 */
export function useCreateComposer({ base }: { base: "/home" | "/create" }) {
  const online = useOnline();
  const { getTaskForProject } = useBackgroundTasks();
  const composerRef = useRef<ComposerHandle>(null);
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [deck, setDeck] = useState<CreateDeck | null>(null);
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const [projects, setProjects] = useState<Project[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [options, setOptions] = useState<CreateOptions>(DEFAULT_CREATE_OPTIONS);
  // The exam in Settings, for the Exam menu's "From Settings"; undefined
  // until it loads (or offline).
  const [accountExam, setAccountExam] = useState<TargetExam | null | undefined>(undefined);
  const optionsTouched = useRef(false);
  const [namingDeck, setNamingDeck] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [focused, setFocused] = useState(false);

  // Start from this device's last choice, then the account's new deck
  // defaults once they first load, if it has some. Offline (or with none)
  // the device's choice stays. A change made meanwhile wins.
  const storedOptions = useRef<Promise<CreateOptions> | null>(null);
  const defaultsApplied = useRef(false);
  useEffect(() => {
    storedOptions.current = loadCreateOptions().then((value) => {
      if (!optionsTouched.current) setOptions(value);
      return value;
    });
  }, []);
  // Each visit also refreshes the exam in Settings, which the Exam menu
  // names, in case it was just changed there.
  const loadPreferences = useCallback(
    () =>
      api
        .getGenerationPreferences()
        .then(async (preferences) => {
          setAccountExam(preferences.targetExam);
          if (defaultsApplied.current) return;
          defaultsApplied.current = true;
          const base = (await storedOptions.current) ?? DEFAULT_CREATE_OPTIONS;
          if (optionsTouched.current || !preferences.newDeckSettings) return;
          setOptions(createOptionsFromNewDeckSettings(preferences.newDeckSettings, base));
        })
        .catch(() => undefined),
    [],
  );
  useFocusEffect(
    useCallback(() => {
      void loadPreferences();
    }, [loadPreferences]),
  );

  // The deck menu follows decks made, renamed or studied elsewhere, on this
  // device or another while the page stays open. A failed load keeps the
  // list it had.
  const loadDecks = useCallback(
    () =>
      Promise.all([offlineData.listProjects(), offlineData.getDashboardStats().catch(() => null)])
        .then(([nextProjects, nextStats]) => {
          setProjects(nextProjects);
          setStats(nextStats);
          // The chosen deck was deleted on its page or another device: nothing
          // can be added to it. One only missing from the list (made a moment
          // ago) is found by asking.
          const chosen = deckRef.current;
          if (!chosen || nextProjects.some((project) => project.id === chosen.id)) return;
          return offlineData.findDeck(chosen.id).then((found) => {
            if (found.state === "gone" && deckRef.current?.id === chosen.id) setDeck(null);
          });
        })
        .catch(() => undefined),
    [],
  );
  useFocusEffect(
    useCallback(() => {
      void loadDecks();
    }, [loadDecks]),
  );
  useRefreshOnResume(loadDecks);
  // A new deck is made on the server, so writing a card into one needs it.
  const requireConnection = useRequireConnection("Making a new deck needs a connection.");

  const updateOptions = useCallback((next: CreateOptions) => {
    optionsTouched.current = true;
    setOptions(next);
    saveCreateOptions(next);
  }, []);

  const clear = useCallback(() => {
    setDraft("");
    setFile(null);
  }, []);

  async function pickFile() {
    const picked = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets[0]) return;
    const asset = picked.assets[0];
    setFile({ uri: asset.uri, name: asset.name, size: asset.size, mimeType: asset.mimeType });
  }

  function afterMenuCloses(action: () => void) {
    setTimeout(action, MENU_CLOSE_MS);
  }

  async function writeCard(newDeckName?: string) {
    setNamingDeck(false);
    try {
      let deckId = deck?.id;
      if (!deckId) {
        if (!requireConnection()) return;
        const name = newDeckName ?? "New deck";
        const project = await api.createProject({ name, deck_name: name });
        deckId = project.id;
        setDeck({ id: project.id, title: name });
      }
      const card = await offlineData.createCard({ project_id: deckId, type: "basic" });
      router.push(`${base}/card/${card.id}?blank=1` as Href);
    } catch (error) {
      Alert.alert("Could not create card", friendlyError(error));
    }
  }

  /** Starts a card by hand: in the chosen deck, or after naming a new one. */
  function startHandwritten() {
    if (deck) void writeCard();
    else
      afterMenuCloses(() => {
        if (requireConnection()) setNamingDeck(true);
      });
  }

  // Everything the composer's + can add. It means the same thing everywhere.
  const addEntries: NativeMenuEntry[] = [
    {
      items: [
        {
          label: "Choose a file",
          sfIcon: "doc",
          onPress: () => afterMenuCloses(() => void pickFile()),
        },
      ],
    },
    {
      items: [
        { label: "Write a card by hand", sfIcon: "pencil", onPress: startHandwritten },
        {
          label: "Import from Anki or Quizlet",
          sfIcon: "square.and.arrow.down",
          onPress: () => router.push(`${base}/import` as Href),
        },
      ],
    },
  ];

  // Most recent decks first (the sidebar's order), then the rest, so a deck
  // with no cards yet can still be picked; the chosen deck is always there,
  // ticked.
  const menuDecks = useMemo(() => {
    const recent = recentDecks(projects, stats).map(({ id, title }) => ({ id, title }));
    const listed = new Set(recent.map((item) => item.id));
    const rest = projects
      .filter((item) => !listed.has(item.id))
      .map((item) => ({ id: item.id, title: deckDisplayName(item.deck_name || item.name) }));
    const top = [...recent, ...rest].slice(0, MAX_MENU_DECKS);
    if (deck && !top.some((item) => item.id === deck.id)) top.unshift(deck);
    return top;
  }, [deck, projects, stats]);

  const deckEntries: NativeMenuEntry[] = [
    {
      items: [{ label: "New deck", sfIcon: "plus", selected: !deck, onPress: () => setDeck(null) }],
    },
    {
      title: "Your decks",
      items: menuDecks.map((item) => ({
        // iOS menus wrap long titles onto several lines; keep each deck to one.
        label: truncateTitle(item.title, MENU_DECK_NAME_CHARS),
        selected: deck?.id === item.id,
        onPress: () => setDeck(item),
      })),
    },
  ];

  // As on the web: a link or very long notes become a source; anything else
  // goes to the assistant, which works out what was meant.
  const route = file ? null : classifyChatInput(draft);
  // Create shows Stop while a deck is busy; Home, which only hands off, waits.
  const deckBusy = base === "/home" && deck ? Boolean(getTaskForProject(deck.id)) : false;
  // Send is ready from the first letter, as in Claude's composer.
  const canSend = online && !deckBusy && Boolean(file || draft.trim());
  const hint = file
    ? null
    : deckBusy
      ? "Already making cards for this deck"
      : route && route !== "message"
        ? createInputLabel(route)
        : null;
  /** Whether there is something to send yet. */
  const ready = Boolean(file || route);
  const writing = focused || draft.trim().length > 0 || file != null;

  /** The composer's props, apart from the placeholder and send. */
  const composerProps: Omit<ComposerProps, "placeholder" | "onSend" | "sending"> = {
    value: draft,
    onChangeText: setDraft,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    hint,
    attachmentName: file?.name,
    onRemoveAttachment: () => setFile(null),
    addEntries,
    deckLabel: deck?.title ?? "New deck",
    deckEntries,
    onOptions: () => setOptionsOpen(true),
    cardOptions: { value: options, onChange: updateOptions, accountExam },
    canSend,
  };

  const sheets = (
    <>
      <TextPromptModal
        visible={namingDeck}
        title="Name your deck"
        placeholder="e.g. Cardiology"
        submitLabel="Write a card"
        accessibilityLabel="Deck name"
        autoCapitalize="words"
        onSubmit={(name) => {
          if (name.trim()) void writeCard(name.trim());
        }}
        onClose={() => setNamingDeck(false)}
      />
      <CardOptionsSheet
        visible={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        options={options}
        onChange={updateOptions}
        accountExam={accountExam}
      />
    </>
  );

  return {
    composerRef,
    composerProps,
    sheets,
    draft,
    setDraft,
    file,
    setFile,
    deck,
    setDeck,
    options,
    online,
    canSend,
    ready,
    writing,
    clear,
    startHandwritten,
  };
}
