import type { AgentView, CreateAgentChanges, CreateThreadSourceRef, ReplyRating } from "@deephaus/shared";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useBackgroundTasks, type BackgroundTask } from "@/lib/background-tasks-context";
import { streamAgentTurn } from "@/lib/create-agent-stream";
import {
  agentHistory,
  messageId,
  restoreChat,
  serializeChat,
  type AgentMessage,
  type ChatMessage,
  type ChatTask,
} from "@/lib/create-chat";
import { generationSettings, type CreateOptions } from "@/lib/create-options";
import { friendlyError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import { offlineData } from "@/lib/offline-data";

/** Saves wait this long after the last change, so a streaming reply saves once. */
const SAVE_DELAY_MS = 1200;

type CardSnapshot = { front: string | null; back: string | null; cloze_text: string | null; extra: string | null; tags: string[] };

/** What the latest reply changed, so Undo can put it back. Held for this session only. */
type UndoRecord = { messageId: string; before: Map<string, CardSnapshot>; created: string[] };

function liveTask(task: BackgroundTask): ChatTask {
  return {
    id: task.id,
    kind: task.kind,
    title: task.title,
    status: task.status === "running" || task.status === "ready" || task.status === "failed" ? task.status : "running",
    cardsAdded: task.cardsAdded,
    error: task.error ?? null,
    stopped: task.stopped,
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
  const { tasks: liveTasks, startGenerationFromTopic, startGenerationFromSource, stopGeneration } = background;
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
  const stoppedTurnRef = useRef<AbortController | null>(null);
  const undoRef = useRef<UndoRecord | null>(null);
  const dirtyRef = useRef(false);
  const loadedRef = useRef<string | null>(null);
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
          old.stopped !== current.stopped
        ) {
          next ??= new Map(prev);
          next.set(task.id, current);
          if (current.status !== "running") dirtyRef.current = true;
        }
      }
      return next ?? prev;
    });
  }, [liveTasks]);

  // Open the deck's saved conversation; a new deck starts empty.
  useEffect(() => {
    turnRef.current?.abort();
    turnRef.current = null;
    setReplying(false);
    undoRef.current = null;
    dirtyRef.current = false;
    setMessages([]);
    setSavedTasks(new Map());
    loadedRef.current = null;
    if (!deckId) {
      setLoadedFor(null);
      return;
    }
    let live = true;
    setLoading(true);
    void api
      .getDeckConversation(deckId)
      .then(({ conversation }) => {
        if (!live) return;
        const liveById = new Map(background.tasks.map((task) => [task.id, liveTask(task)]));
        const restored = restoreChat(conversation, liveById);
        if (restored) {
          setMessages(restored.messages);
          setSavedTasks(restored.tasks);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!live) return;
        setLoading(false);
        setLoadedFor(deckId);
      });
    return () => {
      live = false;
    };
    // Only when the deck changes; live tasks are read once at load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId]);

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
    const timer = setTimeout(() => {
      dirtyRef.current = false;
      void api.saveDeckConversation(deckId, serializeChat(messagesRef.current, tasksRef.current)).catch(() => {
        dirtyRef.current = true;
      });
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [deckId, loadedFor, messages, tasks]);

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

  /** Send a message to the assistant and show its reply as it streams in. */
  const send = useCallback(
    async (text: string, targetDeck: string, view: AgentView = {}) => {
      const message = text.trim();
      if (!message || turnRef.current) return;
      const replyId = messageId();
      const history = agentHistory(messagesRef.current, tasksRef.current);
      change((prev) => [
        // Only the newest change can be undone from the chat.
        ...prev.map((entry) =>
          entry.role === "assistant" && (entry.kind === "edit" || entry.kind === "agent") && entry.canUndo
            ? { ...entry, canUndo: false }
            : entry,
        ),
        { id: messageId(), role: "user", text: message, sources: [] },
        { id: replyId, role: "assistant", kind: "agent", status: "running", text: "", steps: [] },
      ]);
      setReplying(true);
      const turn = new AbortController();
      turnRef.current = turn;
      const stopped = () => stoppedTurnRef.current === turn;
      // Switching decks aborts the turn; nothing after that is this chat's.
      const stale = () => (turn.signal.aborted && !stopped()) || deckRef.current !== targetDeck;

      const before = new Map<string, CardSnapshot>();
      const created: string[] = [];
      const editedIds = new Set<string>();
      const changes: CreateAgentChanges = { edited: 0, added: 0, deleted: 0 };
      let generate: { instructions: string; sourceIds: string[]; oneByOne?: boolean } | null = null;
      let failure: string | null = null;

      try {
        await streamAgentTurn(
          targetDeck,
          { message, history, view, qualityLevel: options.qualityLevel },
          (event) => {
            if (stale() || stopped()) return;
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
                patchAgent(replyId, (m) => ({ ...m, changes: { ...changes } }));
                break;
              case "added":
                created.push(...event.cards.map((card) => card.id));
                changes.added += event.cards.length;
                patchAgent(replyId, (m) => ({ ...m, changes: { ...changes } }));
                break;
              case "deleted":
                // The web holds these in an undo window; here they go straight away.
                for (const id of event.ids) {
                  void offlineData.deleteCard(id).catch(() => undefined);
                  before.delete(id);
                  const at = created.indexOf(id);
                  if (at >= 0) created.splice(at, 1);
                }
                changes.deleted += event.ids.length;
                patchAgent(replyId, (m) => ({ ...m, changes: { ...changes } }));
                break;
              case "generate":
                generate = { instructions: event.instructions, sourceIds: event.sourceIds, oneByOne: event.oneByOne };
                changes.generated = true;
                break;
              case "error":
                failure = event.message;
                break;
              default:
                break;
            }
          },
          turn.signal,
        );
      } catch (error) {
        if (!stopped()) failure = friendlyError(error);
      }
      if (turnRef.current === turn) turnRef.current = null;
      if (stale()) return;
      const wasStopped = stopped();
      if (wasStopped) {
        stoppedTurnRef.current = null;
        failure = null;
        generate = null;
        changes.generated = false;
      }

      const canUndo = before.size > 0 || created.length > 0;
      undoRef.current = canUndo ? { messageId: replyId, before, created } : null;
      const touched = [...new Set([...created, ...editedIds])].slice(0, 200);
      patchAgent(replyId, (m) => ({
        ...m,
        status: failure ? "error" : "done",
        error: failure ?? undefined,
        changes: { ...changes },
        canUndo,
        ...(touched.length ? { cardIds: touched } : {}),
        ...(wasStopped ? { stopped: true, suggestions: undefined } : {}),
      }));
      setReplying(false);
      if (!failure && !wasStopped && (changes.added > 0 || changes.edited > 0)) haptics.success();

      // The assistant asked for a background run: start it, reported under the reply.
      const run = generate as { instructions: string; sourceIds: string[]; oneByOne?: boolean } | null;
      if (run) {
        const settings = generationSettings(
          run.oneByOne ? { ...options, cardType: options.cardType === "basic" ? "cloze" : options.cardType, clozeOneByOne: true } : options,
          run.instructions,
        );
        const meta = { deckName: deckTitle };
        const taskIds = run.sourceIds.length
          ? run.sourceIds.map((sourceId) => startGenerationFromSource(targetDeck, sourceId, "The deck's source", settings, meta))
          : [startGenerationFromTopic(targetDeck, run.instructions, settings, meta)];
        trackTasks(taskIds);
        append({
          id: messageId(),
          role: "assistant",
          kind: "tasks",
          taskIds,
          ...(run.sourceIds.length ? {} : { topic: true, labels: Object.fromEntries(taskIds.map((id) => [id, ""])) }),
        });
      }
    },
    [append, change, deckTitle, onRenamed, options, patchAgent, startGenerationFromSource, startGenerationFromTopic, trackTasks],
  );

  /** Stop the running reply, like Claude's stop button. */
  const stopReply = useCallback(() => {
    const turn = turnRef.current;
    if (!turn) return;
    haptics.light();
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

  /** Put back what the latest reply changed. */
  const undo = useCallback(
    async (replyId: string) => {
      const record = undoRef.current;
      if (!record || record.messageId !== replyId || undoing) return;
      setUndoing(true);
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
    stop: replying ? stopReply : runningTaskIds.length > 0 ? () => void stopRuns() : undefined,
    undo,
    rate,
    explainRating,
    generateFromOutline,
    clearChat,
  };
}
