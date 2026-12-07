import { NextResponse } from "next/server";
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
import { parseGenerationSettings, resolveTtsVoice } from "@deephaus/shared";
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

/**
 * POST /api/projects/:id/agent
 * ---------------------------------------------------------------------
 * One message to the Create page's card assistant. The agent reads and
 * changes the deck through tools while the response streams back as
 * newline-delimited JSON events (see lib/create-agent/events.ts): steps,
 * reply text, and each change, so the page can show it and offer Undo.
 */

export const maxDuration = 300;
/**
 * A turn stops itself this long before the function is cut off. A function
 * killed mid-turn never reaches the code that settles or releases its credit
 * holds, and nothing else frees them before the monthly reset.
 */
const TURN_DEADLINE_MS = (maxDuration - 30) * 1000;

const bodySchema = z.object({
  message: z.string().trim().min(1).max(4000),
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

  let settings: ReturnType<typeof parseGenerationSettings>;
  let snapshot;
  try {
    settings = parseGenerationSettings(deck.settings ?? {});
    snapshot = await loadDeckSnapshot(
      supabase,
      {
        id: deck.id,
        name: deck.deck_name || deck.name || "Untitled deck",
        styleGuide: settings.styleGuide,
        detailLevel: settings.detailLevel,
        cardTypes: settings.cardTypes,
      },
      body.view.hiddenIds,
    );
  } catch (err) {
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
    if (isAiCreditsExhaustedError(err)) return aiCreditsExhaustedResponse(err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not start the assistant" }, { status: 500 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (event: AgentEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      // Each writer call holds and settles its own credits, priced per card.
      const keys = { openaiApiKey: process.env.OPENAI_API_KEY, anthropicApiKey };
      // Ends the agent's model calls and the card writer's when the person leaves or time runs out.
      const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
      const signal = AbortSignal.any([request.signal, deadline]);
      const writerRequest = randomUUID();
      let learnedStyle: ReturnType<typeof loadStyle> | undefined;
      const loadStyle = () =>
        loadGenerationStyle(supabase, { userId, projectId: deckId, deckName: snapshot.deckName });
      let writerCall = 0;
      const writer: AgentWriter = {
        level: body.qualityLevel,
        // Cards written in chat follow the learned style too; it is looked up once, on first use.
        write: async (input) =>
          writeCards({
            // The deck's chosen card types, unless the agent's request names one.
            cardTypes: settings.cardTypes,
            ...input,
            level: body.qualityLevel,
            keys,
            signal,
            style: await (learnedStyle ??= loadStyle()),
          }),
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
        if (deadline.aborted && !request.signal.aborted) {
          // Out of time: what it finished stays, and the reply says it stopped.
          console.warn(`[deck-agent] turn stopped at its ${TURN_DEADLINE_MS / 1000}s deadline`);
          emit({ type: "text", delta: "\n\nI ran out of time before finishing. Ask me to carry on if there's more to do." });
          emit({ type: "done" });
        } else if (!request.signal.aborted) {
          console.error("[deck-agent] turn failed", err);
          emit({ type: "error", message: "The assistant ran into a problem. Please try again." });
        }
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed by the client going away.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}, "POST /api/projects/[id]/agent");
