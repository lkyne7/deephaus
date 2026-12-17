import { after, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  auditCards,
  checkCoverage,
  classifyCardTags,
  proposeTagTree,
  restructureCards,
  rewriteCards,
  runDeckAgentTurn,
  scanSource,
  speechLanguageCode,
  synthesizeSpeech,
  generateCardImage,
  writeCards,
} from "@deephaus/llm";
import { detailChoice, parseGenerationSettings, resolveTtsVoice, withLearner } from "@deephaus/shared";
import { loadGenerationPreferences } from "@/lib/generation-preferences/service";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import {
  aiCreditsExhaustedResponse,
  creditIdempotencyKey,
  isAiCreditsExhaustedError,
  releaseAiCredits,
  reserveAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";
import { createClient } from "@/lib/supabase/server";
import { loadGenerationStyle } from "@/lib/generation-style/service";
import { DeckWorkspace, describeContext, loadDeckSnapshot, type AgentWriter } from "@/lib/create-agent/deck-workspace";
import { agentTurnCredits, AGENT_TURN_CREDIT_HOLD } from "@/lib/create-agent/credits";
import type { AgentEvent } from "@/lib/create-agent/events";
import { addWebSource } from "@/lib/create-agent/add-source";
import { makeOcclusionCards } from "@/lib/create-agent/occlusion-cards";
import type { AgentAnalyst } from "@/lib/create-agent/workspace-tools";
import { isValidTimeZone } from "@/lib/exams/time";
import { createServiceClient } from "@/lib/supabase/server";
import { invalidateUserStudyCaches } from "@/lib/cache/invalidate";
import { markDeckWorkedOn } from "@/lib/create-agent/recent-decks";
import { TURN_KEEP_MS, TURN_PING_MS, TurnRecorder } from "@/lib/create-agent/turns";
import { drawCardStructures, structureStore } from "@/lib/structures/cards";
import {
  parseRunSettings,
  startAgentGeneration,
  type AgentGenerationRequest,
} from "@/lib/create-agent/agent-generation";

/**
 * POST /api/projects/:id/agent
 * ---------------------------------------------------------------------
 * One message to the Create page's card assistant. The agent reads and
 * changes the deck through tools while the response streams back as
 * newline-delimited JSON events (see lib/create-agent/events.ts): steps,
 * reply text, and each change, so the page can show it and offer Undo.
 *
 * Sent with a `turnId`, the turn is saved as it runs (lib/create-agent/turns.ts)
 * and does not depend on the connection: closing the app, the phone going to
 * the background or the network dropping leaves it working, and the client
 * picks it up again from GET .../agent/turns/:turnId. Whatever the reply
 * still has to do once nobody is following it, the server does: it deletes
 * the cards the reply deleted after the page left, and it starts the card run
 * the reply asked for itself, always (`generation_started`).
 */

export const maxDuration = 300;
/**
 * A turn stops itself this long before the function is cut off. A function
 * killed mid-turn never reaches the code that settles or releases its credit
 * holds, and nothing else frees them before the monthly reset.
 */
const TURN_DEADLINE_MS = (maxDuration - 30) * 1000;

/** Rows deleted per request; ids go in the request URL. */
const DELETE_CHUNK = 150;

const bodySchema = z.object({
  message: z.string().trim().min(1).max(4000),
  /** The client's id for the turn: with it the turn is saved and outlives the connection. */
  turnId: z.string().uuid().optional(),
  /** The composer's settings for a card run the reply starts. */
  runSettings: z.record(z.unknown()).optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(6000), note: z.string().max(1000).optional() }))
    .max(40)
    .default([]),
  /** The composer's quality level: which model writes card text, and its per-card rate. */
  qualityLevel: z.enum(["low", "medium", "high"]).default("medium"),
  /** The person's IANA time zone, for dates they give. */
  timezone: z.string().max(100).optional(),
  view: z
    .object({
      openCardId: z.string().uuid().nullish(),
      selectedIds: z.array(z.string().uuid()).max(500).optional(),
      selectedCount: z.number().int().min(0).optional(),
      selectedAll: z.boolean().optional(),
      readingSourceId: z.string().uuid().nullish(),
      filterSourceId: z.string().uuid().nullish(),
      showingNew: z.boolean().optional(),
      search: z.string().max(200).nullish(),
      tag: z.string().max(500).nullish(),
      state: z.enum(["active", "suspended"]).nullish(),
      hiddenIds: z.array(z.string().uuid()).max(5000).optional(),
      newDeck: z.boolean().optional(),
      selection: z
        .object({
          sourceId: z.string().uuid().nullable(),
          sourceTitle: z.string().max(300).nullish(),
          text: z.string().trim().min(1).max(20000),
        })
        .nullish(),
      picked: z
        .object({
          kind: z.enum(["glossary", "objectives", "exam_topics", "tables", "worked_examples"]),
          sourceId: z.string().uuid().nullable(),
          note: z.string().max(600).optional(),
          items: z
            .array(z.object({ label: z.string().trim().min(1).max(300), detail: z.string().max(400).optional() }))
            .min(1)
            .max(100),
        })
        .nullish(),
    })
    .default({}),
});

export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser({ rateLimit: "costly" });
  if (response) return response;
  const userId = user!.id;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const anthropicApiKey = process.env.ANTHROPIC_API_KEY;
  if (!anthropicApiKey) {
    return NextResponse.json(
      { error: "The card assistant isn't set up on this server (it needs an Anthropic API key)." },
      { status: 503 },
    );
  }

  const { id: deckId } = await params;
  const supabase = await createClient();
  const { data: deck } = await supabase
    .from("projects")
    .select("id, name, deck_name, settings")
    .eq("id", deckId)
    .eq("user_id", userId)
    .single();
  if (!deck) return NextResponse.json({ error: "Deck not found" }, { status: 404 });

  // Saved before the deck is read, which takes a while for a large one: a client whose
  // connection goes meanwhile looks for its turn, and would be told there is none.
  const turnId = body.turnId;
  const service = turnId ? createServiceClient() : null;
  if (turnId && service) {
    const { error } = await service
      .from("agent_turns")
      .insert({ id: turnId, user_id: userId, project_id: deckId, message: body.message });
    if (error) {
      // The same message sent twice (a retry after a dropped connection): the first one is still answering it.
      if (error.code === "23505") {
        return NextResponse.json({ error: "This message is already being answered.", turnId }, { status: 409 });
      }
      return NextResponse.json({ error: "Could not start the assistant" }, { status: 500 });
    }
    // Old turns are cleared out as the same person starts new ones.
    void service
      .from("agent_turns")
      .delete()
      .eq("user_id", userId)
      .lt("created_at", new Date(Date.now() - TURN_KEEP_MS).toISOString())
      .then(
        () => undefined,
        () => undefined,
      );
  }
  await markDeckWorkedOn(supabase, userId, deckId);
  /** A turn that never got going is closed, so nobody waits on it. */
  const abandonTurn = async () => {
    if (turnId && service) await service.from("agent_turns").update({ status: "error" }).eq("id", turnId);
  };

  let settings: ReturnType<typeof parseGenerationSettings>;
  let snapshot;
  try {
    // The learner's exam and region from Settings, unless the deck names its own exam.
    settings = withLearner(parseGenerationSettings(deck.settings ?? {}), await loadGenerationPreferences(supabase, userId));
    snapshot = await loadDeckSnapshot(
      supabase,
      {
        id: deck.id,
        name: deck.deck_name || deck.name || "Untitled deck",
        styleGuide: settings.styleGuide,
        detailLevel: detailChoice(settings),
        cardTypes: settings.cardTypes,
      },
      body.view.hiddenIds,
    );
  } catch (err) {
    await abandonTurn();
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not load the deck" }, { status: 500 });
  }

  const idempotencyKey = creditIdempotencyKey(userId, "assistant:deck-agent", request.headers.get("idempotency-key"));
  try {
    await reserveAiCredits({
      userId,
      idempotencyKey,
      action: "assistant:deck-agent",
      reservedCredits: AGENT_TURN_CREDIT_HOLD,
      resourceId: deckId,
      metadata: { assistant_action: "deck-agent", card_count: snapshot.cards.length },
    });
  } catch (err) {
    await abandonTurn();
    if (isAiCreditsExhaustedError(err)) return aiCreditsExhaustedResponse(err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not start the assistant" }, { status: 500 });
  }

  const encoder = new TextEncoder();
  const recorder = turnId && service ? new TurnRecorder(service, turnId) : null;
  /** The live response, while the client that sent the message is still reading it. */
  let live: ReadableStreamDefaultController<Uint8Array> | null = null;
  let liveOpen = true;
  let lastLiveAt = Date.now();
  /**
   * The last event the client could have seen before its connection went. A
   * saved turn does what the reply still needs done after that (deletes,
   * the card run) on the server.
   */
  let detachedSeq: number | null = null;
  const detach = () => {
    liveOpen = false;
    if (detachedSeq === null) detachedSeq = recorder?.seq ?? 0;
  };
  if (request.signal.aborted) detach();
  else request.signal.addEventListener("abort", detach, { once: true });
  const send = (line: string) => {
    if (!liveOpen || !live) return;
    try {
      live.enqueue(encoder.encode(line));
      lastLiveAt = Date.now();
    } catch {
      detach();
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      live = controller;
    },
    cancel() {
      detach();
    },
  });

  /** Ids each `deleted` event took out, by its place in the turn. */
  const deletions: Array<{ seq: number; ids: string[] }> = [];
  let generationRequest: AgentGenerationRequest | null = null;
  const emit = (event: AgentEvent) => {
    const seq = recorder ? recorder.record(event) : undefined;
    if (recorder && seq !== undefined) {
      if (event.type === "deleted") deletions.push({ seq, ids: event.ids });
      if (event.type === "generate") {
        generationRequest = { instructions: event.instructions, sourceIds: event.sourceIds, oneByOne: event.oneByOne };
      }
    }
    send(`${JSON.stringify(seq === undefined ? event : { ...event, seq })}\n`);
  };
  // A quiet live stream says it is still there, so a client can tell a dead connection apart.
  const ping = recorder
    ? setInterval(() => {
        if (Date.now() - lastLiveAt >= TURN_PING_MS) send(`${JSON.stringify({ type: "ping" })}\n`);
      }, TURN_PING_MS / 2)
    : null;
  /** Stop asked for on any device (POST .../agent/turns/:turnId/cancel). */
  const stop = new AbortController();
  recorder?.watch(() => stop.abort());
  /** Card runs handed to calls of their own; the turn's work waits for the handover. */
  const handedOff: Promise<void>[] = [];

  /**
   * What a saved turn still owes once its reply is written: deleting the
   * cards it deleted after the page left (the page deletes the ones it saw,
   * with its undo window), and starting the card run it asked for.
   */
  const finishOnServer = async (startRun: boolean) => {
    if (!recorder) return;
    const seenUpTo = detachedSeq;
    const unseen =
      seenUpTo === null ? [] : [...new Set(deletions.filter((item) => item.seq > seenUpTo).flatMap((item) => item.ids))];
    if (unseen.length > 0) {
      const deleted: string[] = [];
      for (let index = 0; index < unseen.length; index += DELETE_CHUNK) {
        const ids = unseen.slice(index, index + DELETE_CHUNK);
        const { error } = await supabase.from("cards").delete().in("id", ids);
        if (error) console.error("[deck-agent] failed to delete cards for a turn nobody was following", error.message);
        else deleted.push(...ids);
      }
      if (deleted.length > 0) {
        invalidateUserStudyCaches(userId);
        emit({ type: "deleted_on_server", ids: deleted });
      }
    }
    const requested = generationRequest as AgentGenerationRequest | null;
    if (startRun && requested) {
      const started = await startAgentGeneration({
        supabase,
        userId,
        deckId,
        request: requested,
        runSettings: parseRunSettings(body.runSettings),
        qualityLevel: body.qualityLevel,
      });
      handedOff.push(...started.launched);
      emit({
        type: "generation_started",
        runs: started.runs,
        ...(started.failed.length ? { failed: started.failed } : {}),
      });
    }
  };

  const work = (async () => {
    {
      // Each writer call holds and settles its own credits, priced per card.
      const keys = { openaiApiKey: process.env.OPENAI_API_KEY, anthropicApiKey };
      // Ends the agent's model calls and the card writer's when time runs out, when Stop is
      // pressed, and (for a turn that isn't saved) when the person leaves.
      const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
      const signal = recorder
        ? AbortSignal.any([stop.signal, deadline])
        : AbortSignal.any([request.signal, deadline]);
      let outcome: "done" | "error" | "stopped" = "done";
      const writerRequest = randomUUID();
      let learnedStyle: ReturnType<typeof loadStyle> | undefined;
      const loadStyle = () =>
        loadGenerationStyle(supabase, { userId, projectId: deckId, deckName: snapshot.deckName });
      let writerCall = 0;
      const writer: AgentWriter = {
        level: body.qualityLevel,
        // Cards written in chat follow the learned style too; it is looked up once, on first use.
        write: async (input) => {
          const written = await writeCards({
            // The deck's chosen card types, unless the agent's request names one.
            cardTypes: settings.cardTypes,
            learner: { targetExam: settings.targetExam, region: settings.region },
            ...input,
            level: body.qualityLevel,
            keys,
            signal,
            style: await (learnedStyle ??= loadStyle()),
            structures: true,
          });
          // Organic chemistry: structure markers become stored pictures before the cards are shown or saved.
          return { ...written, cards: await drawCardStructures(written.cards, ["front", "back", "cloze_text", "extra"], structureStore(supabase, userId)) };
        },
        rewrite: (input) => rewriteCards({ ...input, level: body.qualityLevel, keys, signal }),
        audit: (input) => auditCards({ ...input, level: body.qualityLevel, keys, signal }),
        reserve: async (credits, kind) => {
          const key = creditIdempotencyKey(userId, "assistant:deck-writer", `${writerRequest}:${++writerCall}`);
          await reserveAiCredits({
            userId,
            idempotencyKey: key,
            action: `assistant:deck-${kind}`,
            reservedCredits: credits,
            resourceId: deckId,
            metadata: { assistant_action: `deck-${kind}`, quality_level: body.qualityLevel },
          });
          return {
            settle: async (charged) => {
              await settleAiCredits({ userId, idempotencyKey: key, chargedCredits: charged });
            },
            release: async () => {
              await releaseAiCredits({ userId, idempotencyKey: key });
            },
          };
        },
      };
      // The reading jobs run on the same level's model (High reads at Medium); the tools hold their credits.
      const base = { level: body.qualityLevel, keys, signal };
      const useMockSpeech = process.env.DEEPHAUS_USE_MOCK_LLM === "true" || !process.env.ELEVENLABS_API_KEY;
      const useMockImages = process.env.DEEPHAUS_USE_MOCK_LLM === "true" || !process.env.OPENAI_API_KEY;
      const analyst: AgentAnalyst = {
        scan: (input) => scanSource({ ...input, ...base }),
        coverage: (input) => checkCoverage({ ...input, ...base }),
        restructure: (input) => restructureCards({ ...input, ...base }),
        tagTree: (input) => proposeTagTree({ ...input, ...base }),
        classify: (input) => classifyCardTags({ ...input, ...base }),
        speak: async (input) => {
          const speech = await synthesizeSpeech({
            text: input.text,
            voice: resolveTtsVoice(undefined),
            languageCode: speechLanguageCode(input.language),
            apiKey: process.env.ELEVENLABS_API_KEY,
            mock: useMockSpeech,
          });
          return { bytes: speech.bytes, mimeType: speech.mimeType, free: useMockSpeech };
        },
        occlusionCards: (sourceId, max) =>
          makeOcclusionCards(supabase, { userId, deckId, sourceId, max, requestId: `${writerRequest}:occlusion:${++writerCall}`, signal }),
        addSource: (url, title) => addWebSource(supabase, { deckId, url, title }),
        drawImage: async (prompt) => {
          const image = await generateCardImage({
            prompt,
            apiKey: process.env.OPENAI_API_KEY,
            model: process.env.OPENAI_IMAGE_MODEL,
            mock: useMockImages,
            signal,
          });
          return { bytes: image.bytes, mimeType: image.mimeType, free: useMockImages };
        },
      };
      // Links the person gave, in this message or earlier, and pages earlier replies cited (in the app's notes).
      const linkText = [body.message, ...body.history.map((turn) => (turn.role === "user" ? turn.text : (turn.note ?? "")))].join("\n");
      const timezone = body.timezone && isValidTimeZone(body.timezone) ? body.timezone : "UTC";
      const workspace = new DeckWorkspace(supabase, snapshot, emit, body.view, { message: body.message, writer, analyst, userId, timezone, linkText });

      try {
        const result = await runDeckAgentTurn({
          apiKey: anthropicApiKey,
          history: body.history,
          context: describeContext(snapshot, body.view, { timezone }),
          message: body.message,
          execute: (name, input, state) => workspace.execute(name, input, state),
          onToolCall: (name, input) => {
            const label = workspace.stepLabel(name, input);
            if (label) emit({ type: "step", label });
          },
          onWebSearch: (query) => emit({ type: "step", label: `Searching the web for “${query}”` }),
          onText: (delta) => emit({ type: "text", delta }),
          signal,
        });

        if (result.stopped === "refusal") {
          emit({ type: "text", delta: result.text ? "\n\nI can't help with that part." : "I can't help with that one." });
        } else if (result.stopped === "max_steps" || result.stopped === "max_tokens") {
          emit({
            type: "text",
            delta: `${result.text ? "\n\n" : ""}I stopped before finishing. Ask me to carry on if there's more to do.`,
          });
        } else if (!result.text.trim()) {
          emit({ type: "text", delta: "Done." });
        }

        if (result.sources.length > 0) emit({ type: "sources", sources: result.sources });
        await finishOnServer(true).catch((error) => console.error("[deck-agent] failed to finish on the server", error));

        const fee = agentTurnCredits(workspace.feeChangedCount());
        // One line per message, for tracking what the assistant costs to run.
        console.info(
          `[deck-agent] ${JSON.stringify({ model: result.model, steps: result.steps, searches: result.searches, ...result.usage, changed: workspace.changedCount(), fee, writerCredits: workspace.writerCredits, level: body.qualityLevel })}`,
        );
        await settleAiCredits({ userId, idempotencyKey, chargedCredits: fee }).catch((error) => {
          console.error("[deck-agent credits] failed to settle", error);
        });
        emit({ type: "done" });
      } catch (err) {
        // Charge only when the agent already changed something; otherwise release the hold.
        const changed = workspace.changedCount();
        const settle = changed > 0
          ? settleAiCredits({ userId, idempotencyKey, chargedCredits: agentTurnCredits(workspace.feeChangedCount()) })
          : releaseAiCredits({ userId, idempotencyKey });
        await settle.catch((error) => console.error("[deck-agent credits] failed to reconcile", error));
        const stopped = stop.signal.aborted && !deadline.aborted;
        const left = !recorder && request.signal.aborted;
        // Whatever happened, a saved turn still deletes what it deleted unseen; a stopped one starts no run.
        if (!left) {
          await finishOnServer(!stopped).catch((error) => console.error("[deck-agent] failed to finish on the server", error));
        }
        if (stopped) {
          outcome = "stopped";
        } else if (deadline.aborted && !left) {
          // Out of time: what it finished stays, and the reply says it stopped.
          console.warn(`[deck-agent] turn stopped at its ${TURN_DEADLINE_MS / 1000}s deadline`);
          emit({ type: "text", delta: "\n\nI ran out of time before finishing. Ask me to carry on if there's more to do." });
          emit({ type: "done" });
        } else if (!left) {
          console.error("[deck-agent] turn failed", err);
          outcome = "error";
          emit({ type: "error", message: "The assistant ran into a problem. Please try again." });
        }
      } finally {
        if (ping) clearInterval(ping);
        liveOpen = false;
        try {
          (live as ReadableStreamDefaultController<Uint8Array> | null)?.close();
        } catch {
          // Already closed by the client going away.
        }
        await recorder?.finish(outcome);
        await Promise.allSettled(handedOff);
      }
    }
  })().catch(async (err) => {
    // Setting the turn up failed before it could report anything itself.
    console.error("[deck-agent] turn failed to start", err);
    if (ping) clearInterval(ping);
    emit({ type: "error", message: "The assistant ran into a problem. Please try again." });
    liveOpen = false;
    try {
      (live as ReadableStreamDefaultController<Uint8Array> | null)?.close();
    } catch {
      // Already closed.
    }
    await releaseAiCredits({ userId, idempotencyKey }).catch(() => undefined);
    await recorder?.finish("error");
  });
  // The turn keeps working after the response closes, however it closes.
  after(work);

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}, "POST /api/projects/[id]/agent");
