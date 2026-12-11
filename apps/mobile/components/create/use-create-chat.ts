import {
  tallyAgentChange,
  type AgentRequest,
  type AgentStartedRun,
  type AgentView,
  type CreateAgentChanges,
  type CreateThreadSourceRef,
  type FollowedTurn,
  type ReplyRating,
  type SequencedAgentEvent,
} from "@deephaus/shared";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { api } from "@/lib/api";
import { useBackgroundTasks, type BackgroundTask } from "@/lib/background-tasks-context";
import { cancelAgentTurn, recentAgentTurns, resumeAgentTurn, sendAgentTurn } from "@/lib/create-agent-stream";
import {
  agentHistory,
  blankReply,
  keepSavedMessages,
  messageId,
  restoreChat,
  serializeChat,
  unshownTurns,
  withReplyCard,
  type AgentMessage,
  type ChatMessage,
  type ChatTask,
} from "@/lib/create-chat";
import { deckWorkedOn } from "@/lib/deck-activity";
import { generationSettings, type CreateOptions } from "@/lib/create-options";
import { friendlyError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import { offlineData } from "@/lib/offline-data";
import { useOnline } from "@/lib/use-online";

/** Saves wait this long after the last change, so a streaming reply saves once. */
const SAVE_DELAY_MS = 1200;
/** Cards moved back per request (the route takes up to 500). */
const MOVE_BATCH_SIZE = 200;
/** How often a reply waiting to be picked back up looks whether the current one has ended. */
const TURN_WAIT_MS = 300;

/** For dates given in a message ("my exam is on 15 January"); the server reads them in UTC without it. */
function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

type CardSnapshot = { front: string | null; back: string | null; cloze_text: string | null; extra: string | null; tags: string[] };

type FollowTurnArgs = {
  replyId: string;
  deckId: string;
  turnId: string;
  /** The message to send; without it the turn is already running and is replayed. */
  send?: AgentRequest;
};

/** What the latest reply changed, so Undo can put it back. Held for this session only. */
type UndoRecord = {
  messageId: string;
  before: Map<string, CardSnapshot>;
  created: string[];
  suspended: string[];
  moved: string[];
};

function liveTask(task: BackgroundTask): ChatTask {
  return {
    id: task.id,
    kind: task.kind,
    title: task.title,
    status: task.status === "running" || task.status === "ready" || task.status === "failed" ? task.status : "running",
    cardsAdded: task.cardsAdded,
    error: task.error ?? null,
    stopped: task.stopped,
    ...(task.note ? { note: task.note } : {}),
    ...(task.continueJobId ? { continueJobId: task.continueJobId } : {}),
    progress: task.progress,
    phase: task.phase,
    jobId: task.jobId,
    createdAt: task.createdAt,
    projectId: task.projectId,
  };
}

/**
 * The Create chat for one deck, as on the web: the conversation (loaded from
 * and saved to the server, so the web shows the same one), the assistant's
 * streamed replies, Stop, Undo, ratings, and the runs it reports on.
 */
export function useCreateChat({
  deckId,
  deckTitle,
  options,
  onRenamed,
}: {
  deckId: string | null;
  deckTitle: string;
  options: CreateOptions;
  /** The assistant named or renamed the deck. */
  onRenamed: (deckId: string, name: string) => void;
}) {
  const background = useBackgroundTasks();
  const { tasks: liveTasks, startGenerationFromSource, stopGeneration, continueGeneration, followGenerationRun } =
    background;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [savedTasks, setSavedTasks] = useState<Map<string, ChatTask>>(new Map());
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [replying, setReplying] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const deckRef = useRef(deckId);
  deckRef.current = deckId;
  const turnRef = useRef<AbortController | null>(null);
  /** The saved turn being followed, so Stop reaches the server whichever device sent it. */
  const turnIdRef = useRef<{ deckId: string; turnId: string } | null>(null);
  /** Follows a turn; read through a ref by the conversation load, which runs before it is defined. */
  const followTurnRef = useRef<(args: FollowTurnArgs) => Promise<void>>(async () => undefined);
  const stoppedTurnRef = useRef<AbortController | null>(null);
  const undoRef = useRef<UndoRecord | null>(null);
  const dirtyRef = useRef(false);
  const loadedRef = useRef<string | null>(null);
  /** The open deck's saved conversation couldn't be read, so it must not be saved over. */
  const unreadRef = useRef(false);
  const online = useOnline();
  /** Work waiting for a deck's conversation to open (a message sent as the deck was made). */
  const queuedRef = useRef<{ deckId: string; action: () => void }[]>([]);

  // Live runs win over what was saved, so progress and results stay current.
  const tasks = useMemo(() => {
    const merged = new Map(savedTasks);
    for (const task of liveTasks) {
      if (merged.has(task.id)) merged.set(task.id, liveTask(task));
    }
    return merged;
  }, [liveTasks, savedTasks]);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  // Keep each run's latest state, so its result outlives the app's task list
  // and the saved conversation records how it ended.
  useEffect(() => {
    setSavedTasks((prev) => {
      let next: Map<string, ChatTask> | null = null;
      for (const task of liveTasks) {
        const old = prev.get(task.id);
        if (!old) continue;
        const current = liveTask(task);
        if (
          old.status !== current.status ||
          old.cardsAdded !== current.cardsAdded ||
          old.title !== current.title ||
          old.stopped !== current.stopped ||
          old.note !== current.note ||
          old.continueJobId !== current.continueJobId
        ) {
          next ??= new Map(prev);
          next.set(task.id, current);
          if (current.status !== "running") dirtyRef.current = true;
        }
      }
      return next ?? prev;
    });
  }, [liveTasks]);

  /** Save a deck's chat as it stands now. A failed save stays due while the deck is open. */
  const saveChat = useCallback((deck: string) => {
    const chat = serializeChat(messagesRef.current, tasksRef.current);
    dirtyRef.current = false;
    const saving = unreadRef.current
      ? api.getDeckConversation(deck).then(({ conversation }) => api.saveDeckConversation(deck, keepSavedMessages(conversation, chat)))
      : api.saveDeckConversation(deck, chat);
    void saving.catch(() => {
      if (deckRef.current === deck) dirtyRef.current = true;
    });
  }, []);

  // Open the deck's saved conversation; a new deck starts empty.
  useEffect(() => {
    // The deck being left: its last changes may still be waiting to be saved.
    const leaving = loadedRef.current;
    if (leaving && leaving !== deckId && dirtyRef.current && messagesRef.current.length > 0) saveChat(leaving);
    unreadRef.current = false;
    turnRef.current?.abort();
    turnRef.current = null;
    turnIdRef.current = null;
    setReplying(false);
    undoRef.current = null;
    dirtyRef.current = false;
    setMessages([]);
    setSavedTasks(new Map());
    loadedRef.current = null;
    // Cleared even for another deck, so coming straight back to this one counts as opening it again.
    setLoadedFor(null);
    if (!deckId) return;
    let live = true;
    setLoading(true);
    void (async () => {
      let restored: ReturnType<typeof restoreChat> = null;
      try {
        const { conversation } = await api.getDeckConversation(deckId);
        if (!live) return;
        const liveById = new Map(background.tasks.map((task) => [task.id, liveTask(task)]));
        restored = restoreChat(conversation, liveById);
        if (restored) {
          setMessages(restored.messages);
          setSavedTasks(restored.tasks);
          // Card runs that kept going on the server while the app was closed.
          for (const job of restored.resumeJobs) {
            followGenerationRun({
              projectId: deckId,
              deckName: deckTitle,
              jobId: job.jobId,
              taskId: job.taskId,
              title: job.title,
              cardsAdded: job.cardsAdded,
            });
          }
        }
      } catch {
        // Offline: an empty chat until it can be read (below).
        if (live) unreadRef.current = true;
      }
      if (!live) return;
      setLoading(false);
      setLoadedFor(deckId);

      // Replies still being written when the app was left carry on from their
      // saved turns. So does one from the last few minutes the saved chat never
      // recorded: the app closed straight after sending, or it was sent on another device.
      const resume = [...(restored?.resumeTurns ?? [])];
      const recent = await recentAgentTurns(deckId);
      if (!live) return;
      const missing = unshownTurns(recent, messagesRef.current);
      if (missing.length > 0) {
        const added: ChatMessage[] = [];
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
        setMessages((prev) => [...prev, ...added]);
      }
      for (const turn of resume) {
        // A message sent as this opened is being answered; following another turn would cut it off.
        while (live && turnRef.current) await new Promise((resolve) => setTimeout(resolve, TURN_WAIT_MS));
        if (!live || deckRef.current !== deckId) return;
        await followTurnRef.current({ replyId: turn.messageId, deckId, turnId: turn.turnId });
      }
    })();
    return () => {
      live = false;
    };
    // Only when the deck changes; live tasks are read once at load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId]);

  // Back online after opening without the saved conversation: it goes above what's here.
  useEffect(() => {
    if (!online || !deckId || loadedFor !== deckId || !unreadRef.current) return;
    let live = true;
    void api
      .getDeckConversation(deckId)
      .then(({ conversation }) => {
        if (!live || !unreadRef.current) return;
        unreadRef.current = false;
        const restored = restoreChat(conversation, tasksRef.current);
        if (!restored) return;
        const shown = new Set(messagesRef.current.map((message) => message.id));
        setMessages((prev) => [...restored.messages.filter((message) => !shown.has(message.id)), ...prev]);
        setSavedTasks((prev) => new Map([...restored.tasks, ...prev]));
        for (const job of restored.resumeJobs) {
          followGenerationRun({ projectId: deckId, deckName: deckTitle, jobId: job.jobId, taskId: job.taskId, title: job.title, cardsAdded: job.cardsAdded });
        }
        void (async () => {
          for (const turn of restored.resumeTurns) {
            if (shown.has(turn.messageId)) continue;
            while (live && turnRef.current) await new Promise((resolve) => setTimeout(resolve, TURN_WAIT_MS));
            if (!live || deckRef.current !== deckId) return;
            await followTurnRef.current({ replyId: turn.messageId, deckId, turnId: turn.turnId });
          }
        })();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // The deck's title is only a label for runs picked up again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, deckId, loadedFor]);

  // Run what was waiting for this deck; anything aimed at another deck is dropped.
  useEffect(() => {
    loadedRef.current = loadedFor;
    if (!loadedFor) return;
    const queued = queuedRef.current;
    queuedRef.current = [];
    for (const item of queued) if (item.deckId === loadedFor) item.action();
  }, [loadedFor]);

  /** Do something once `deckId`'s conversation is open, so it isn't wiped by the load. */
  const whenLoaded = useCallback((targetDeck: string, action: () => void) => {
    if (loadedRef.current === targetDeck && deckRef.current === targetDeck) action();
    else queuedRef.current.push({ deckId: targetDeck, action });
  }, []);

  // Save after changes, once things settle. Only conversations this page changed.
  useEffect(() => {
    if (!deckId || loadedFor !== deckId || !dirtyRef.current || messages.length === 0) return;
    const timer = setTimeout(() => saveChat(deckId), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [deckId, loadedFor, messages, saveChat, tasks]);

  // Leaving the app saves straight away, so a reply still running there can be
  // found again from the saved chat (the server keeps working on it).
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      const deck = deckRef.current;
      if (state === "active" || !deck || loadedRef.current !== deck || !dirtyRef.current || messagesRef.current.length === 0) return;
      saveChat(deck);
    });
    return () => subscription.remove();
  }, [saveChat]);

  const change = useCallback((update: (prev: ChatMessage[]) => ChatMessage[]) => {
    dirtyRef.current = true;
    setMessages(update);
  }, []);

  const append = useCallback(
    (...items: ChatMessage[]) => change((prev) => [...prev, ...items]),
    [change],
  );

  const patchAgent = useCallback(
    (id: string, patch: (message: AgentMessage) => AgentMessage) =>
      change((prev) =>
        prev.map((message) =>
          message.id === id && message.role === "assistant" && message.kind === "agent" ? patch(message) : message,
        ),
      ),
    [change],
  );

  /** Follow runs started here: remember them so the saved chat can show their result. */
  const trackTasks = useCallback((taskIds: string[]) => {
    setSavedTasks((prev) => {
      const next = new Map(prev);
      for (const id of taskIds) {
        if (!next.has(id)) next.set(id, { id, kind: "generation", title: "", status: "running" });
      }
      return next;
    });
  }, []);

  /** Report runs started outside the assistant (a file, link or notes sent here). */
  const addRun = useCallback(
    (user: { text: string; sources: CreateThreadSourceRef[] } | null, taskId: string, label?: string, topic?: boolean) => {
      trackTasks([taskId]);
      append(
        ...(user ? [{ id: messageId(), role: "user" as const, text: user.text, sources: user.sources }] : []),
        {
          id: messageId(),
          role: "assistant",
          kind: "tasks",
          taskIds: [taskId],
          ...(label ? { labels: { [taskId]: label } } : {}),
          ...(topic ? { topic: true } : {}),
        },
      );
    },
    [append, trackTasks],
  );

  /** Follow card runs the server started for a reply, each reported under it. */
  const followStartedRuns = useCallback(
    (targetDeck: string, runs: AgentStartedRun[], failed: Array<{ label: string; error: string }>) => {
      const shown = new Set(
        messagesRef.current.flatMap((entry) => (entry.role === "assistant" && entry.kind === "tasks" ? entry.taskIds : [])),
      );
      const items: ChatMessage[] = [];
      for (const run of runs) {
        const taskId = followGenerationRun({ projectId: targetDeck, deckName: deckTitle, jobId: run.jobId, title: run.label });
        trackTasks([taskId]);
        if (shown.has(taskId)) continue;
        items.push({
          id: messageId(),
          role: "assistant",
          kind: "tasks",
          taskIds: [taskId],
          labels: { [taskId]: run.topic ? "" : run.label },
          ...(run.topic ? { topic: true } : {}),
        });
      }
      for (const item of failed) {
        items.push({ id: messageId(), role: "assistant", kind: "note", text: `The cards from ${item.label} didn't start: ${item.error}` });
      }
      if (items.length > 0) append(...items);
    },
    [append, deckTitle, followGenerationRun, trackTasks],
  );

  /**
   * Follow an assistant turn to its end: one sent from here (live, and from the
   * saved turn once the connection goes: the app sent to the background, the
   * phone locked, the network dropped), or one picked back up after the app
   * was closed, or sent from another device.
   */
  const followTurn = useCallback(
    async ({ replyId, deckId: targetDeck, turnId, send: request }: FollowTurnArgs) => {
      const resuming = !request;
      turnRef.current?.abort();
      const turn = new AbortController();
      turnRef.current = turn;
      turnIdRef.current = { deckId: targetDeck, turnId };
      setReplying(true);
      const stopped = () => stoppedTurnRef.current === turn;
      // Switching decks aborts the turn; nothing after that is this chat's.
      const stale = () => (turn.signal.aborted && !stopped()) || deckRef.current !== targetDeck;

      const before = new Map<string, CardSnapshot>();
      const created: string[] = [];
      const editedIds = new Set<string>();
      const suspended = new Set<string>();
      const moved = new Set<string>();
      const changes: CreateAgentChanges = { edited: 0, added: 0, deleted: 0 };
      // A replay starts from the reply's first event, whatever was already saved of it.
      let replaying = resuming;
      let failure: string | null = null;
      let ended: FollowedTurn["status"] | null = null;

      const onEvent = (event: SequencedAgentEvent) => {
        if (stale() || stopped()) return;
        if (replaying) {
          replaying = false;
          patchAgent(replyId, blankReply);
        }
        switch (event.type) {
          case "step":
            patchAgent(replyId, (m) => ({ ...m, steps: [...m.steps, event.label] }));
            break;
          case "text":
            patchAgent(replyId, (m) => ({ ...m, text: m.text + event.delta }));
            break;
          case "sources":
            patchAgent(replyId, (m) => ({ ...m, sources: event.sources }));
            break;
          case "suggestions":
            patchAgent(replyId, (m) => ({ ...m, suggestions: event.replies }));
            break;
          case "outline":
            patchAgent(replyId, (m) => ({ ...m, outline: event.outline, outlineGenerated: [] }));
            break;
          case "renamed":
            onRenamed(targetDeck, event.name);
            break;
          case "edited":
          case "added":
          case "deleted":
          case "suspended":
          case "moved":
            if (resuming) {
              // Already in the deck (synced down): the sender or the server made these changes.
              tallyAgentChange(event, changes, editedIds);
              patchAgent(replyId, (m) => ({ ...m, changes: { ...changes } }));
              break;
            }
            if (event.type === "edited") {
              for (const card of event.before) {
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
              for (const card of event.cards) editedIds.add(card.id);
              changes.edited = editedIds.size;
            } else if (event.type === "added") {
              created.push(...event.cards.map((card) => card.id));
              changes.added += event.cards.length;
            } else if (event.type === "suspended") {
              for (const id of event.ids) {
                if (event.suspended) suspended.add(id);
                else suspended.delete(id);
              }
              tallyAgentChange(event, changes, editedIds);
            } else if (event.type === "moved") {
              for (const id of event.ids) {
                moved.add(id);
                before.delete(id);
              }
              tallyAgentChange(event, changes, editedIds);
            } else {
              // The web holds these in an undo window; here they go straight away.
              // A connection lost before this arrived leaves them to the server.
              for (const id of event.ids) {
                void offlineData.deleteCard(id).catch(() => undefined);
                before.delete(id);
                const at = created.indexOf(id);
                if (at >= 0) created.splice(at, 1);
              }
              changes.deleted += event.ids.length;
            }
            patchAgent(replyId, (m) => ({ ...m, changes: { ...changes } }));
            break;
          case "generate":
            // The server starts the run itself and says so with `generation_started`.
            break;
          case "generation_started":
            if (event.runs.length > 0) changes.generated = true;
            followStartedRuns(targetDeck, event.runs, event.failed ?? []);
            break;
          case "error":
            failure = event.message;
            break;
          default:
            patchAgent(replyId, (m) => withReplyCard(m, event) ?? m);
            break;
        }
      };

      try {
        ended = request
          ? (await sendAgentTurn(targetDeck, { ...request, turnId }, onEvent, turn.signal)).status
          : await resumeAgentTurn(targetDeck, turnId, onEvent, turn.signal);
      } catch (error) {
        if (!stopped()) failure = friendlyError(error);
      }
      if (turnRef.current === turn) {
        turnRef.current = null;
        turnIdRef.current = null;
      }
      if (stale()) return;
      const wasStopped = stopped() || ended === "stopped";
      if (stopped()) stoppedTurnRef.current = null;
      if (wasStopped) failure = null;
      else if (ended === "lost" && !failure) {
        failure = "This reply was cut off before it finished. Anything it changed is in the deck; ask it to carry on.";
      }

      const canUndo = !resuming && (before.size > 0 || created.length > 0 || suspended.size > 0 || moved.size > 0);
      if (!resuming) {
        undoRef.current = canUndo
          ? { messageId: replyId, before, created, suspended: [...suspended], moved: [...moved] }
          : null;
      }
      const touched = [...new Set([...created, ...editedIds])].slice(0, 200);
      patchAgent(replyId, (m) => ({
        ...m,
        status: failure ? "error" : "done",
        error: failure ?? undefined,
        changes: { ...changes },
        canUndo,
        ...(touched.length ? { cardIds: touched } : {}),
        // A finished reply has finished its plan; a stopped or failed one shows where it got to.
        ...(m.tasks && !failure && !wasStopped
          ? { tasks: m.tasks.map((task) => (task.status === "active" ? { ...task, status: "done" as const } : task)) }
          : {}),
        ...(wasStopped ? { stopped: true, suggestions: undefined, question: undefined } : {}),
      }));
      setReplying(false);
      if (!resuming && !failure && !wasStopped && (changes.added > 0 || changes.edited > 0)) haptics.success();
    },
    [followStartedRuns, onRenamed, patchAgent],
  );
  followTurnRef.current = followTurn;

  /** Send a message to the assistant and show its reply as it streams in. */
  const send = useCallback(
    async (text: string, targetDeck: string, view: AgentView = {}) => {
      const message = text.trim();
      if (!message || turnRef.current) return;
      deckWorkedOn(targetDeck);
      const replyId = messageId();
      // The turn's id comes from here, so an app closed straight after sending can still find the reply.
      const turnId = Crypto.randomUUID();
      const history = agentHistory(messagesRef.current, tasksRef.current);
      change((prev) => [
        // Only the newest change can be undone from the chat.
        ...prev.map((entry) =>
          entry.role === "assistant" && (entry.kind === "edit" || entry.kind === "agent") && entry.canUndo
            ? { ...entry, canUndo: false }
            : entry,
        ),
        { id: messageId(), role: "user", text: message, sources: [] },
        { id: replyId, role: "assistant", kind: "agent", status: "running", text: "", steps: [], startedAt: Date.now(), turnId },
      ]);
      await followTurn({
        replyId,
        deckId: targetDeck,
        turnId,
        send: {
          message,
          history,
          view,
          timezone: deviceTimeZone(),
          qualityLevel: options.qualityLevel,
          // A card run the reply asks for goes with the composer's settings; the server adds its instructions.
          runSettings: generationSettings(options) as Record<string, unknown>,
        },
      });
    },
    [change, followTurn, options],
  );

  /** Stop the running reply, like Claude's stop button. */
  const stopReply = useCallback(() => {
    const turn = turnRef.current;
    if (!turn) return;
    haptics.light();
    // The server stops too, so it starts no card run and the reply reads as stopped everywhere.
    const saved = turnIdRef.current;
    if (saved) void cancelAgentTurn(saved.deckId, saved.turnId);
    stoppedTurnRef.current = turn;
    turn.abort();
  }, []);

  /** Runs this chat reports on that are still going and can be stopped. */
  const runningTaskIds = useMemo(
    () => [...tasks.values()].filter((task) => task.status === "running" && task.jobId).map((task) => task.id),
    [tasks],
  );

  const stopRuns = useCallback(async () => {
    haptics.light();
    await Promise.all(runningTaskIds.map((id) => stopGeneration(id).catch(() => undefined)));
  }, [runningTaskIds, stopGeneration]);

  const stopTask = useCallback(
    (taskId: string) => {
      haptics.light();
      void stopGeneration(taskId).catch(() => undefined);
    },
    [stopGeneration],
  );

  /** Carry on a run that ended short (stopped, at the usage limit, cut off) over the sections it left. */
  const continueTask = useCallback(
    (fromTaskId: string) => {
      const from = tasksRef.current.get(fromTaskId);
      const continueJobId = from?.continueJobId;
      if (!from || !continueJobId || !deckId) return;
      // A run restored from the saved conversation is not in the app's task
      // list, so its offer is taken, and put back if the new run can't start, here.
      const setOffer = (value: string | undefined) =>
        setSavedTasks((prev) => {
          const current = prev.get(fromTaskId);
          if (!current || current.continueJobId === value) return prev;
          dirtyRef.current = true;
          return new Map(prev).set(fromTaskId, { ...current, continueJobId: value });
        });
      const taskId = continueGeneration(
        { id: from.id, title: from.title, continueJobId, projectId: from.projectId ?? deckId, deckName: deckTitle },
        () => setOffer(continueJobId),
      );
      if (!taskId) return;
      haptics.light();
      setOffer(undefined);
      const label = messagesRef.current
        .flatMap((entry) => (entry.role === "assistant" && entry.kind === "tasks" ? [entry.labels?.[fromTaskId]] : []))
        .find(Boolean);
      addRun(null, taskId, label);
    },
    [addRun, continueGeneration, deckId, deckTitle],
  );

  /** Put back what the latest reply changed. */
  const undo = useCallback(
    async (replyId: string) => {
      const record = undoRef.current;
      if (!record || record.messageId !== replyId || undoing) return;
      setUndoing(true);
      const home = deckRef.current;
      deckWorkedOn(home);
      let failed = 0;
      for (const [id, snap] of record.before) {
        try {
          await offlineData.updateCard(id, snap);
        } catch {
          failed++;
        }
      }
      for (const id of record.created) {
        try {
          await offlineData.deleteCard(id);
        } catch {
          failed++;
        }
      }
      if (record.suspended.length > 0) {
        await offlineData.browseBatch({ action: "unsuspend", card_ids: record.suspended }).catch(() => {
          failed += record.suspended.length;
        });
      }
      for (let i = 0; home && i < record.moved.length; i += MOVE_BATCH_SIZE) {
        const ids = record.moved.slice(i, i + MOVE_BATCH_SIZE);
        await api.browseBatch({ action: "move", deck_id: home, card_ids: ids }).catch(() => {
          failed += ids.length;
        });
      }
      undoRef.current = null;
      setUndoing(false);
      patchAgent(replyId, (m) => ({ ...m, canUndo: false, undone: failed === 0 ? true : m.undone }));
      if (failed === 0) haptics.success();
      return failed;
    },
    [patchAgent, undoing],
  );

  /** Thumbs up or down; the same thumb again takes it back. Down asks why (the caller opens the sheet). */
  const rate = useCallback(
    (replyId: string, rating: ReplyRating) => {
      const deck = deckRef.current;
      const message = messagesRef.current.find(
        (item): item is AgentMessage => item.id === replyId && item.role === "assistant" && item.kind === "agent",
      );
      if (!deck || !message) return null;
      const previous = message.feedback;
      const id = previous?.id ?? Crypto.randomUUID();
      const next = previous?.rating === rating ? null : rating;
      haptics.selection();
      patchAgent(replyId, (m) => ({ ...m, feedback: next ? { id, rating: next } : undefined }));
      void sendFeedback(deck, message, { id, rating: next }).catch(() => {
        patchAgent(replyId, (m) => ({ ...m, feedback: previous }));
      });
      return next;
    },
    [patchAgent],
  );

  const explainRating = useCallback(
    async (replyId: string, reasons: string[], comment: string) => {
      const deck = deckRef.current;
      const message = messagesRef.current.find(
        (item): item is AgentMessage => item.id === replyId && item.role === "assistant" && item.kind === "agent",
      );
      if (!deck || !message) return;
      const feedback = {
        id: message.feedback?.id ?? Crypto.randomUUID(),
        rating: "down" as const,
        reasons,
        comment: comment.trim() || undefined,
      };
      await sendFeedback(deck, message, feedback);
      patchAgent(replyId, (m) => ({ ...m, feedback }));
    },
    [patchAgent],
  );

  function sendFeedback(
    deck: string,
    message: AgentMessage,
    feedback: { id: string; rating: ReplyRating | null; reasons?: string[]; comment?: string },
  ) {
    const all = messagesRef.current;
    const index = all.findIndex((item) => item.id === message.id);
    const asked = all
      .slice(0, Math.max(0, index))
      .reverse()
      .find((item): item is Extract<ChatMessage, { role: "user" }> => item.role === "user");
    return api.rateAgentReply(deck, {
      feedbackId: feedback.id,
      rating: feedback.rating,
      ...(feedback.reasons ? { reasons: feedback.reasons } : {}),
      ...(feedback.comment ? { comment: feedback.comment } : {}),
      ...(asked?.text ? { request: asked.text.slice(0, 4000) } : {}),
      reply: message.text.slice(0, 8000),
      cardIds: message.cardIds ?? [],
    });
  }

  /** Make cards from the sections picked in an outline the assistant showed. */
  const generateFromOutline = useCallback(
    (replyId: string, picked: number[]) => {
      const deck = deckRef.current;
      const reply = messagesRef.current.find(
        (item): item is AgentMessage => item.id === replyId && item.role === "assistant" && item.kind === "agent",
      );
      const outline = reply?.outline;
      if (!deck || !outline || picked.length === 0) return;
      const sections = picked.map((index) => outline.sections[index]).filter((section) => section != null);
      const chunkIndices = sections.flatMap((section) => section.chunkIndices);
      if (chunkIndices.length === 0) return;
      haptics.medium();
      const label = sections.length === 1 ? sections[0]!.title : `${sections.length} sections of ${outline.sourceTitle}`;
      const taskId = startGenerationFromSource(deck, outline.sourceId, label, generationSettings(options), {
        deckName: deckTitle,
        chunkIndices,
      });
      patchAgent(replyId, (m) => ({
        ...m,
        outlineGenerated: [...new Set([...(m.outlineGenerated ?? []), ...picked])],
      }));
      addRun({ text: `Generate cards from ${label}.`, sources: [{ icon: "ri-list-check-2", label: outline.sourceTitle }] }, taskId, label);
    },
    [addRun, deckTitle, options, patchAgent, startGenerationFromSource],
  );

  const clearChat = useCallback(() => {
    const deck = deckRef.current;
    turnRef.current?.abort();
    turnRef.current = null;
    turnIdRef.current = null;
    setReplying(false);
    undoRef.current = null;
    setMessages([]);
    setSavedTasks(new Map());
    dirtyRef.current = false;
    if (deck) void api.saveDeckConversation(deck, { version: 1, messages: [], tasks: [] }).catch(() => undefined);
  }, []);

  const working = replying || runningTaskIds.length > 0;

  return {
    messages,
    tasks,
    loading: loading || (deckId != null && loadedFor !== deckId),
    replying,
    working,
    undoing,
    send,
    addRun,
    whenLoaded,
    stopTask,
    continueTask,
    stop: replying ? stopReply : runningTaskIds.length > 0 ? () => void stopRuns() : undefined,
    undo,
    rate,
    explainRating,
    generateFromOutline,
    clearChat,
  };
}
