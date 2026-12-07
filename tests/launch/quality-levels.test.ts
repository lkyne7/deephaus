import { beforeEach, describe, expect, it, vi } from "vitest";
const { openaiCreate, anthropicStream } = vi.hoisted(() => ({ openaiCreate: vi.fn(), anthropicStream: vi.fn() }));
vi.mock("../../packages/llm/node_modules/openai/index.mjs", () => ({ default: class { chat = { completions: { create: openaiCreate } }; } }));
vi.mock("../../packages/llm/node_modules/@anthropic-ai/sdk/index.mjs", () => ({ default: class { beta = { messages: { stream: anthropicStream } }; } }));
import { generateCardsFromChunks } from "../../packages/llm/src/generate";
import { BACKUP_MODELS, GENERATION_MODELS, resolveGenerationModel } from "../../packages/llm/src/generation-models";
import { creditsForCards, parseGenerationSettings } from "../../packages/shared/src/index";

const card = { type: "basic", front: "What does the amygdala process?", back: "Fear", clozeText: null, extra: null, sourceQuote: null, tags: [] };
const chunk = { index: 0, sourceRef: "Notes::Chunk1", text: "The amygdala processes fear. ".repeat(40) };

describe("quality levels", () => {
  beforeEach(() => {
    openaiCreate.mockReset();
    anthropicStream.mockReset();
    openaiCreate.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ cards: [card] }) } }], usage: { total_tokens: 10 } });
    anthropicStream.mockReturnValue({
      finalMessage: async () => ({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({ cards: [card] }) }],
        usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      }),
    });
  });

  it("defaults existing decks to medium and charges whole credits", () => {
    expect(parseGenerationSettings({}).qualityLevel).toBe("medium");
    expect(creditsForCards(7, "low")).toBe(4);
    expect(creditsForCards(7, "medium")).toBe(7);
    expect(creditsForCards(7, "high")).toBe(7 * 10);
    expect(creditsForCards(0, "high")).toBe(0);
  });

  it("runs Low on Haiku, Medium on Terra and High on Sol, each with a backup from the other provider", () => {
    expect(GENERATION_MODELS.low).toEqual({ provider: "anthropic", model: "claude-haiku-5-5", effort: "low" });
    expect(GENERATION_MODELS.medium).toEqual({ provider: "openai", model: "gpt-6.1-terra", effort: "medium" });
    expect(GENERATION_MODELS.high).toEqual({ provider: "openai", model: "gpt-6.2-sol", effort: "medium" });
    expect(BACKUP_MODELS["claude-haiku-5-5"]!.model).toBe("gpt-6-luna");
    expect(BACKUP_MODELS["gpt-6.1-terra"]!.model).toBe("claude-sonnet-5-5");
    expect(BACKUP_MODELS["gpt-6.2-sol"]!.model).toBe("claude-opus-5-5");
    for (const model of Object.values(GENERATION_MODELS)) {
      expect(BACKUP_MODELS[model.model]!.provider).not.toBe(model.provider);
    }
  });

  it("falls back to the other provider when a level's provider has no key", () => {
    for (const level of ["low", "medium", "high"] as const) {
      const model = GENERATION_MODELS[level];
      const backup = BACKUP_MODELS[model.model]!;
      const onlyOther = backup.provider === "openai" ? { openaiApiKey: "k" } : { anthropicApiKey: "a" };
      expect(resolveGenerationModel(level, onlyOther, {})).toEqual(backup);
      expect(resolveGenerationModel(level, { openaiApiKey: "k", anthropicApiKey: "a" }, {})).toEqual(model);
    }
  });

  it("lets the server override a level's model", () => {
    expect(resolveGenerationModel("high", { anthropicApiKey: "a" }, { GENERATION_MODEL_HIGH: "anthropic:claude-sonnet-5-5@medium" }))
      .toEqual({ provider: "anthropic", model: "claude-sonnet-5-5", effort: "medium" });
    expect(resolveGenerationModel("low", { anthropicApiKey: "a" }, { GENERATION_MODEL_LOW: "nonsense" })).toEqual(GENERATION_MODELS.low);
  });

  it("sends a Claude level to Anthropic with structured output and its effort", async () => {
    const level = (["low", "medium", "high"] as const).find((l) => GENERATION_MODELS[l].provider === "anthropic")!;
    const result = await generateCardsFromChunks(
      [chunk],
      parseGenerationSettings({ qualityLevel: level }),
      { apiKey: "openai-key", anthropicApiKey: "anthropic-key" },
    );
    expect(openaiCreate).not.toHaveBeenCalled();
    const request = anthropicStream.mock.calls[0]![0];
    expect(request.model).toBe(GENERATION_MODELS[level].model);
    expect(request.output_config.format.type).toBe("json_schema");
    expect(request.output_config.effort).toBe(GENERATION_MODELS[level].effort);
    expect(request).not.toHaveProperty("temperature");
    expect(result.cards).toHaveLength(1);
  });

  it.each([
    ["medium", "gpt-6.1-terra"],
    ["high", "gpt-6.2-sol"],
  ] as const)("sends %s to %s without temperature, even with an Anthropic key", async (level, model) => {
    await generateCardsFromChunks(
      [chunk],
      parseGenerationSettings({ qualityLevel: level }),
      { apiKey: "openai-key", anthropicApiKey: "anthropic-key" },
    );
    expect(anthropicStream).not.toHaveBeenCalled();
    const request = openaiCreate.mock.calls[0]![0];
    expect(request.model).toBe(model);
    expect(request.reasoning_effort).toBe("medium");
    expect(request).not.toHaveProperty("temperature");
  });

  it("sends a Claude level to its OpenAI backup without an Anthropic key", async () => {
    await generateCardsFromChunks([chunk], parseGenerationSettings({ qualityLevel: "low" }), { apiKey: "openai-key" });
    const request = openaiCreate.mock.calls[0]![0];
    expect(request.model).toBe("gpt-6-luna");
    expect(request.reasoning_effort).toBe("high");
  });

  it("retries a failed Claude request on its OpenAI backup", async () => {
    anthropicStream.mockReturnValue({ finalMessage: async () => { throw new Error("overloaded_error"); } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await generateCardsFromChunks(
      [chunk],
      parseGenerationSettings({ qualityLevel: "low" }),
      { apiKey: "openai-key", anthropicApiKey: "anthropic-key" },
    );
    warn.mockRestore();
    expect(anthropicStream).toHaveBeenCalled();
    expect(openaiCreate.mock.calls[0]![0].model).toBe("gpt-6-luna");
    expect(result.cards).toHaveLength(1);
  });

  it("retries a failed High request on Opus", async () => {
    openaiCreate.mockRejectedValue(new Error("503 Service Unavailable"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await generateCardsFromChunks(
      [chunk],
      parseGenerationSettings({ qualityLevel: "high" }),
      { apiKey: "openai-key", anthropicApiKey: "anthropic-key" },
    );
    warn.mockRestore();
    expect(openaiCreate.mock.calls[0]![0].model).toBe("gpt-6.2-sol");
    const request = anthropicStream.mock.calls[0]![0];
    expect(request.model).toBe("claude-opus-5-5");
    expect(request.output_config.effort).toBe("low");
    expect(result.cards).toHaveLength(1);
  });

  it("does not retry High on Claude without an Anthropic key", async () => {
    openaiCreate.mockRejectedValue(new Error("503 Service Unavailable"));
    await generateCardsFromChunks([chunk], parseGenerationSettings({ qualityLevel: "high" }), { apiKey: "openai-key" })
      .catch(() => undefined);
    expect(anthropicStream).not.toHaveBeenCalled();
  });

  it("does not retry a Claude refusal on OpenAI", async () => {
    anthropicStream.mockReturnValue({
      finalMessage: async () => ({
        stop_reason: "refusal",
        content: [],
        usage: { input_tokens: 5, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      }),
    });
    await generateCardsFromChunks(
      [chunk],
      parseGenerationSettings({ qualityLevel: "low" }),
      { apiKey: "openai-key", anthropicApiKey: "anthropic-key" },
    );
    expect(openaiCreate).not.toHaveBeenCalled();
  });
});
