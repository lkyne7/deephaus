import { MAX_CUSTOM_INSTRUCTIONS_CHARS } from "@deephaus/shared";
import { useCallback, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { useBackgroundTasks } from "@/lib/background-tasks-context";
import {
  classifyCreateInput,
  deckTitleFromFile,
  deckTitleFromInput,
  normalizeUrl,
} from "@/lib/create-input";
import { generationSettings, type CreateOptions } from "@/lib/create-options";

export type PickedFile = { uri: string; name: string; size?: number; mimeType?: string };
export type CreateDeck = { id: string; title: string };

/**
 * One message on the Create page: what was sent, to which deck, and the
 * background task making its cards. The task itself carries progress and the
 * result; `result` keeps the outcome once the task has left the task list.
 */
export type CreateRun = {
  id: string;
  taskId: string;
  deckId: string;
  deckTitle: string;
  text: string;
  file: PickedFile | null;
  sentAt: number;
  result?: { status: "ready" | "failed"; cardsAdded: number; jobId?: string; error?: string | null };
};

/** What Home's composer hands to Create when it sends. */
export type CreateHandoff = {
  text: string;
  file: PickedFile | null;
  deck: CreateDeck | null;
  options: CreateOptions;
};

type State = { runs: CreateRun[]; handoff: CreateHandoff | null };

let state: State = { runs: [], handoff: null };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every run sent from Create (or handed to it by Home) since the app opened. */
export function useCreateRuns(): CreateRun[] {
  return useSyncExternalStore(subscribe, () => state.runs);
}

export function addCreateRun(run: CreateRun) {
  set({ runs: [...state.runs, run] });
}

export function updateCreateRun(id: string, patch: Partial<CreateRun>) {
  set({ runs: state.runs.map((run) => (run.id === id ? { ...run, ...patch } : run)) });
}

export function removeCreateRun(id: string) {
  set({ runs: state.runs.filter((run) => run.id !== id) });
}

export function findRunByTask(taskId: string): CreateRun | undefined {
  return state.runs.find((run) => run.taskId === taskId);
}

/**
 * Home's send: leaves the message here for Create to start as it opens. Kept
 * out of navigation params so a file and long notes travel intact.
 */
export function handOffToCreate(handoff: CreateHandoff) {
  set({ handoff });
}

/** The waiting handoff, once; later calls get null. */
export function takeCreateHandoff(): CreateHandoff | null {
  const handoff = state.handoff;
  if (handoff) set({ handoff: null });
  return handoff;
}

export function useCreateHandoffPending(): boolean {
  return useSyncExternalStore(subscribe, () => state.handoff != null);
}

/**
 * Starts making cards from a message: creates the deck first when there isn't
 * one, then the background run, and records it as a Create run. Returns the
 * run, or null when a short topic isn't a message yet.
 */
export function useStartCreateRun() {
  const {
    startGenerationFromText,
    startGenerationFromFile,
    startGenerationFromYoutube,
    startGenerationFromWebsite,
    startGenerationFromTopic,
  } = useBackgroundTasks();

  return useCallback(
    async ({ text, file, deck, options }: CreateHandoff): Promise<CreateRun | null> => {
      const trimmed = text.trim();
      const kind = file ? null : classifyCreateInput(trimmed);
      if (!file && !kind) return null;
      const title = file ? deckTitleFromFile(file.name) : deckTitleFromInput(kind ?? "topic", trimmed);
      let target = deck;
      if (!target) {
        const project = await api.createProject({ name: title, deck_name: title });
        target = { id: project.id, title };
      }
      const meta = { deckName: target.title };
      const instructions = file ? trimmed.slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS) : undefined;
      const settings = generationSettings(options, instructions);

      let taskId: string;
      if (file) {
        taskId = startGenerationFromFile(
          target.id,
          file.uri,
          file.name,
          /\.pdf$/i.test(file.name) ? "pdf" : "any",
          settings,
          file.size,
          file.mimeType,
          meta,
        );
      } else if (kind === "youtube") {
        taskId = startGenerationFromYoutube(target.id, normalizeUrl(trimmed), settings, meta);
      } else if (kind === "website") {
        taskId = startGenerationFromWebsite(target.id, normalizeUrl(trimmed), settings, meta);
      } else if (kind === "notes") {
        taskId = startGenerationFromText(target.id, trimmed, settings, meta);
      } else {
        taskId = startGenerationFromTopic(target.id, trimmed, settings, meta);
      }

      const run: CreateRun = {
        id: `${taskId}-run`,
        taskId,
        deckId: target.id,
        deckTitle: target.title,
        text: trimmed,
        file,
        sentAt: Date.now(),
      };
      addCreateRun(run);
      return run;
    },
    [
      startGenerationFromFile,
      startGenerationFromText,
      startGenerationFromTopic,
      startGenerationFromWebsite,
      startGenerationFromYoutube,
    ],
  );
}
