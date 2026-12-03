import Anthropic from "@anthropic-ai/sdk";
import { parseGenerationModel, type GenerationModel } from "./generation-models.js";

/**
 * The Create page's card assistant: a chat agent that works on one deck. It
 * finds the cards the user means, reads them, edits, adds and deletes them,
 * reads the deck's sources, and starts generation runs. The tools themselves
 * run in the web app (they touch the database); this module owns the model,
 * the prompt, the tool definitions and the loop.
 */

/**
 * Claude Haiku 5.5 by default; `DECK_AGENT_MODEL=anthropic:<model>@<effort>`
 * overrides it. Measured on 2026-11-28 against the same requests, Haiku got
 * them right at about $0.001-0.003 a message in 3-10 s, where Opus 5.5 cost
 * $0.05-0.24 (25-130 credits' worth against a 1-3 credit charge) in 6-30 s.
 */
export const DECK_AGENT_MODEL: GenerationModel = {
  provider: "anthropic",
  model: "claude-haiku-5-5",
  effort: "low",
};

/** Models that accept Anthropic's server-side refusal fallback. */
const SERVER_FALLBACK_MODEL = /^claude-(opus-5-5|sonnet-5-5|fable-5-1|fable-5-2)$/;

/** Turns of tool use one message may take before the agent has to answer. */
export const DECK_AGENT_MAX_STEPS = 16;

export function resolveDeckAgentModel(env: Record<string, string | undefined> = process.env): GenerationModel {
  const chosen = parseGenerationModel(env.DECK_AGENT_MODEL);
  return chosen?.provider === "anthropic" ? chosen : DECK_AGENT_MODEL;
}

export const DECK_AGENT_SYSTEM_PROMPT = `You are the card assistant on the Create page of Dekki, a spaced-repetition flashcard app. You work on one deck at a time, chatting with the person who owns it. With your tools you can find, read, tag and delete the deck's cards, have new cards written and existing ones rewritten, read its sources, and start generation runs that write many new cards in the background.

Work out which cards the person means. They may name card numbers from their list ("card 5", "cards 3 to 8"), the card open in their side panel ("this card"), the cards they have selected, a topic ("the ones about glycolysis"), a source, a tag, a card type, or changes you made earlier in the chat. Each message starts with a <context> block describing the deck and what is on their screen; use it. Card 1 is the newest card, and numbers follow the list they see.

When the request is clear, act on it: don't ask for permission, because every change you make can be undone from the chat. Ask one short question instead of acting only when you can't tell which cards they mean and guessing wrong would cost them work, or before deleting more than 20 cards or rewriting most of the deck.

You don't write card text yourself. The deck has a card writer: the model behind the person's chosen quality level, the same one generation runs use. It follows the deck's card-writing rules, and every card it writes or rewrites counts toward the person's usage limit, so write and rewrite exactly the cards asked for. Never mention credits or what an action costs; if the person asks, say AI actions count toward their usage limit, shown in Settings.

Changing cards:
- rewrite_cards has the writer revise cards. Tell it what to change and what to keep, carrying over the person's words ("shorten the answers but keep the key terms", "translate front and back into Spanish", "fix typos only"). It keeps each card's type and facts unless told otherwise.
- edit_cards saves text exactly as given, and only accepts text the person wrote out word for word in their message ("change card 6's answer to 'Correlation isn't causation'"). Everything else goes through rewrite_cards.
- Read a card (get_cards) before deciding how to change it when find_cards didn't show you enough.
- A card keeps its type. Changing a card's type means adding a new card and deleting the old one, which loses its study history: do that without asking only for cards added earlier in this chat; for other cards, offer it and wait for a yes.
- Image-occlusion cards only take changes to their front (title) and tags.

Adding cards:
- write_cards has the writer write up to 30 new cards from your instructions, from one of the deck's sources (give source_id, and a query to point it at the right part) or from well-established knowledge. Prefer the deck's source when it covers the topic.
- add_cards saves cards exactly as given, and only accepts cards the person wrote out word for word.
- One-by-one cards are cloze cards whose list items all share one number, revealed one at a time in study (like AnKing's "One by one"). When the person asks for them, or for lists revealed item by item, say "one-by-one cards" in write_cards instructions, or set one_by_one on generate_cards.
- generate_cards starts the deck's generation pipeline, which works through whole sources in the background over a minute or two. Use it for "make more cards", "cover chapter 3", or anything over 30 cards. Pass the person's wishes as instructions. Without sources, it writes cards on a named topic.

Tags: tag_cards adds or removes tags and keeps the rest.

Deleting: delete_cards removes cards, and the person gets a few seconds to undo. Only delete what they asked you to.

Undo: each of your replies in the chat has an Undo button that reverses everything that reply changed. When the person asks you to undo something, point them to it.

Questions about the deck or its cards ("which cards cover X?", "is card 4 right?") need no changes: look, then answer.

Card ids are shown short (the first 8 characters); pass them to tools as shown.

Tool results are reliable: once a save succeeds, the change is in the deck, so don't re-read cards to check it or say that you checked. A message may start with an "App note" saying what your earlier replies changed or that the person pressed Undo on them. The app writes those notes; trust them, and never write notes like them yourself.

Replies: after you act, say what you did in one or two plain sentences, naming cards by number ("Shortened the answers on cards 3, 7 and 12."). If you changed many cards, give the count and the kind of change rather than every number. Only write a range like "cards 3 to 8" when every card in it is included. Write plain prose: no headings, tables or bullet lists unless they asked for a list.`;

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): Anthropic.Beta.BetaTool {
  return {
    name,
    description,
    // Inputs stream as they're written; the caller validates them before running.
    eager_input_streaming: true,
    input_schema: { type: "object", properties, required, additionalProperties: false },
  };
}

const cardRef = {
  ids: { type: "array", items: { type: "string" }, description: "Card ids." },
  numbers: {
    type: "array",
    items: { type: "integer" },
    description: "Card numbers as the person sees them (1 is the newest card).",
  },
};

const editableFields = {
  front: { type: "string", description: "Basic: the question. Image occlusion: the title." },
  back: { type: "string", description: "Basic: the answer." },
  cloze_text: { type: "string", description: "Cloze: the text with {{c1::...}} deletions." },
  extra: { type: "string", description: "Cloze: extra notes shown with the answer." },
  tags: { type: "array", items: { type: "string" }, description: "The card's complete new tag list." },
};

export const DECK_AGENT_TOOLS: Anthropic.Beta.BetaTool[] = [
  tool(
    "find_cards",
    "Find cards in the deck. Give any mix of search words, card numbers, ids, a source, a tag or a type; with none, lists cards newest first. Returns each card's number, id, type, tags, source and a preview of its text. Long fields are cut short: use get_cards for full text.",
    {
      query: {
        type: "string",
        description: "Words to look for in the card text. Cards containing all the words come first.",
      },
      ...cardRef,
      source_id: { type: "string", description: "Only cards made from this source." },
      tag: { type: "string", description: "Only cards with this tag." },
      untagged: { type: "boolean", description: "Only cards with no tags." },
      type: { type: "string", enum: ["basic", "cloze", "image-occlusion"] },
      offset: { type: "integer", description: "Skip this many results (for paging)." },
      limit: { type: "integer", description: "Most results to return, up to 100. Default 25." },
    },
  ),
  tool(
    "get_cards",
    "Read cards in full: every field, tags, and the source passage each card was made from.",
    cardRef,
  ),
  tool(
    "rewrite_cards",
    "Have the deck's card writer revise cards, following your instructions. Charged per card at the person's quality level. Up to 30 cards per call.",
    {
      ...cardRef,
      instructions: {
        type: "string",
        description: "What to change and what to keep, in the person's terms.",
      },
    },
    ["instructions"],
  ),
  tool(
    "write_cards",
    "Have the deck's card writer write new cards. Charged per card at the person's quality level. Up to 30 per call.",
    {
      instructions: {
        type: "string",
        description: "What the cards should cover and how (card type, focus, style), in the person's terms.",
      },
      count: { type: "integer", description: "How many cards to write, 1 to 30." },
      source_id: { type: "string", description: "A deck source to write from." },
      query: { type: "string", description: "Required with source_id: the topic words that find the right part of the source." },
    },
    ["instructions", "count"],
  ),
  tool(
    "edit_cards",
    "Save exact text on existing cards: only text the person wrote out word for word. Give only the fields you change. Up to 100 cards per call.",
    {
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, ...editableFields },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    ["edits"],
  ),
  tool(
    "add_cards",
    "Save new cards exactly as given: only cards the person wrote out word for word. Up to 30 per call. To have cards written, use write_cards.",
    {
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["basic", "cloze"] },
            ...editableFields,
            source_id: { type: "string", description: "The source the card comes from, if any." },
          },
          required: ["type"],
          additionalProperties: false,
        },
      },
    },
    ["cards"],
  ),
  tool(
    "tag_cards",
    "Add or remove tags on cards, keeping their other tags. Name the cards by id or number. Up to 500 cards per call.",
    {
      ...cardRef,
      add: { type: "array", items: { type: "string" }, description: "Tags to add." },
      remove: { type: "array", items: { type: "string" }, description: "Tags to remove (any case)." },
    },
  ),
  tool(
    "delete_cards",
    "Delete cards, named by id or number. The person can undo for a few seconds afterwards.",
    cardRef,
  ),
  tool(
    "generate_cards",
    "Start a generation run that writes new cards in the background from the deck's sources (or from a topic when the deck has none). The cards arrive over a minute or two; you won't see them this turn.",
    {
      instructions: {
        type: "string",
        description: "What the new cards should cover and how, in the person's words. Without sources, the topic.",
      },
      source_ids: {
        type: "array",
        items: { type: "string" },
        description: "Sources to draw from. Leave out to use the source the person is reading, or all of them.",
      },
      one_by_one: {
        type: "boolean",
        description: "Write lists and sequences as one-by-one cloze cards. Only when the person asks for one-by-one cards.",
      },
    },
    ["instructions"],
  ),
  tool(
    "read_source",
    "Read text from one of the deck's sources. With a query, returns the passages that mention it; otherwise returns text from the offset onwards.",
    {
      source_id: { type: "string" },
      query: { type: "string", description: "Words to find in the source." },
      offset: { type: "integer", description: "Character offset to read from when there's no query." },
    },
    ["source_id"],
  ),
];

export type DeckAgentToolResult = { content: string; isError?: boolean };

export type DeckAgentHistoryTurn = { role: "user" | "assistant"; text: string; note?: string };

export interface DeckAgentTurnInput {
  apiKey: string;
  /**
   * Earlier turns, oldest first, as plain text. An assistant turn's `note` is
   * what the app recorded about it (cards changed, undone); it's passed with
   * the next message rather than inside the reply, so the model doesn't copy it.
   */
  history: DeckAgentHistoryTurn[];
  /** What's on the person's screen, rendered as a <context> block. */
  context: string;
  message: string;
  execute: (name: string, input: unknown) => Promise<DeckAgentToolResult>;
  onText?: (delta: string) => void;
  /** Called as each tool call starts, before it runs. */
  onToolCall?: (name: string, input: unknown) => void;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}

export interface DeckAgentUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export interface DeckAgentTurnResult {
  text: string;
  tokenUsage: number;
  /** Token counts by kind, summed over the turn's steps (for cost logs). */
  usage: DeckAgentUsage;
  steps: number;
  model: string;
  /** Why the turn ended early, if it did. */
  stopped?: "refusal" | "max_tokens" | "max_steps";
}

function withNote(note: string, text: string): string {
  return note ? `(App note on your earlier reply: ${note})\n\n${text}` : text;
}

/**
 * Earlier turns as API messages, plus any app note still waiting for the
 * person's next message.
 */
export function historyMessages(history: DeckAgentHistoryTurn[]): {
  messages: Anthropic.Beta.BetaMessageParam[];
  pendingNote: string;
} {
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  let pendingNote = "";
  for (const turn of history) {
    let text = turn.text.trim();
    if (turn.role === "assistant") {
      const note = turn.note?.trim();
      if (note) pendingNote = pendingNote ? `${pendingNote} ${note}` : note;
      if (!text) text = note ? "(No reply text.)" : "";
    } else if (text) {
      text = withNote(pendingNote, text);
      pendingNote = "";
    }
    if (!text) continue;
    const last = messages[messages.length - 1];
    // The API wants turns to alternate; fold repeats into one.
    if (last && last.role === turn.role && typeof last.content === "string") {
      last.content = `${last.content}\n\n${text}`;
    } else {
      messages.push({ role: turn.role, content: text });
    }
  }
  // The conversation must open with the person.
  while (messages[0]?.role === "assistant") messages.shift();
  if (messages[messages.length - 1]?.role === "user") {
    messages.push({ role: "assistant", content: "(No reply.)" });
  }
  return { messages, pendingNote };
}

/** One message from the person: loops through tool calls until the agent answers. */
export async function runDeckAgentTurn(input: DeckAgentTurnInput): Promise<DeckAgentTurnResult> {
  const model = resolveDeckAgentModel(input.env);
  const client = new Anthropic({ apiKey: input.apiKey });
  const serverFallback = SERVER_FALLBACK_MODEL.test(model.model);
  const history = historyMessages(input.history);
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.messages,
    { role: "user", content: `${input.context}\n\n${withNote(history.pendingNote, input.message.trim())}` },
  ];

  let text = "";
  let tokenUsage = 0;
  let jsonRetries = 0;
  const usageTotal: DeckAgentUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const finish = (steps: number, stopped?: DeckAgentTurnResult["stopped"]): DeckAgentTurnResult => ({
    text,
    tokenUsage,
    usage: usageTotal,
    steps,
    model: model.model,
    ...(stopped ? { stopped } : {}),
  });

  for (let step = 1; step <= DECK_AGENT_MAX_STEPS; step++) {
    const stream = client.beta.messages.stream(
      {
        model: model.model,
        max_tokens: 16000,
        // The prompt and tools are the same for every turn, so they cache.
        system: [{ type: "text", text: DECK_AGENT_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        tools: DECK_AGENT_TOOLS,
        messages,
        // Each step resends the whole conversation so far; this caches it as it
        // grows, so the next step reads it back at a tenth of the price.
        cache_control: { type: "ephemeral" },
        ...(model.effort ? { output_config: { effort: model.effort as Anthropic.Beta.BetaOutputConfig["effort"] } } : {}),
        // A declined request reruns on the model's default fallback instead of failing.
        ...(serverFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { signal: input.signal },
    );
    stream.on("text", (delta) => {
      text += delta;
      input.onText?.(delta);
    });

    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await stream.finalMessage();
      jsonRetries = 0;
    } catch (error) {
      // An unparseable streamed tool input or a dropped connection: re-issue the step.
      if (error instanceof Anthropic.APIError || input.signal?.aborted || jsonRetries++ >= 2) throw error;
      step--;
      continue;
    }

    const usage = message.usage;
    usageTotal.input += usage.input_tokens;
    usageTotal.cacheRead += usage.cache_read_input_tokens ?? 0;
    usageTotal.cacheWrite += usage.cache_creation_input_tokens ?? 0;
    usageTotal.output += usage.output_tokens;
    tokenUsage +=
      usage.input_tokens +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      usage.output_tokens;

    if (message.stop_reason === "refusal") return finish(step, "refusal");
    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content });
      continue;
    }

    const toolCalls = message.content.filter(
      (block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use",
    );
    if (toolCalls.length === 0) {
      return finish(step, message.stop_reason === "max_tokens" ? "max_tokens" : undefined);
    }
    // A tool input cut off at max_tokens may parse as a partial object; never run it.
    if (message.stop_reason === "max_tokens") return finish(step, "max_tokens");

    messages.push({ role: "assistant", content: message.content });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    // Tools run one at a time: later calls may depend on earlier changes.
    for (const call of toolCalls) {
      input.onToolCall?.(call.name, call.input);
      let result: DeckAgentToolResult;
      try {
        result = await input.execute(call.name, call.input);
      } catch (error) {
        result = { content: error instanceof Error ? error.message : "The tool failed.", isError: true };
      }
      results.push({
        type: "tool_result",
        tool_use_id: call.id,
        content: result.content,
        ...(result.isError ? { is_error: true } : {}),
      });
    }
    // Text written before the tool calls is a progress note; the reply follows.
    if (text && !text.endsWith("\n")) {
      text += "\n\n";
      input.onText?.("\n\n");
    }
    messages.push({ role: "user", content: results });
  }

  return finish(DECK_AGENT_MAX_STEPS, "max_steps");
}
