import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const {
  createClient,
  transcribeImage,
  requireUser,
  reserveAiCredits,
  settleAiCredits,
  releaseAiCredits,
  insert,
  projectLookup,
} = vi.hoisted(() => ({
  createClient: vi.fn(),
  transcribeImage: vi.fn(),
  requireUser: vi.fn(),
  reserveAiCredits: vi.fn(),
  settleAiCredits: vi.fn(),
  releaseAiCredits: vi.fn(),
  insert: vi.fn(),
  projectLookup: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@deephaus/llm", () => ({ transcribeImage }));
vi.mock("@/lib/credits/service", () => ({
  creditIdempotencyKey: (userId: string, operation: string, requestKey: string | null) =>
    `${operation}:${userId}:${requestKey}`,
  reserveAiCredits,
  settleAiCredits,
  releaseAiCredits,
  isAiCreditsExhaustedError: (error: unknown) => error instanceof Error && error.message === "exhausted",
  aiCreditsExhaustedResponse: () => new Response(JSON.stringify({ error: "exhausted" }), { status: 402 }),
}));

import { POST } from "@/app/api/sources/image/route";

const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const CREDIT_KEY = "source-image:user-1:image-request-1";

function picture(signature: number[], name: string, type: string, size = 64) {
  const bytes = new Uint8Array(size);
  bytes.set(signature);
  return new File([bytes], name, { type });
}

function upload(file: File | null, projectId: string | null = PROJECT_ID) {
  const form = new FormData();
  if (file) form.append("file", file);
  if (projectId) form.append("project_id", projectId);
  return POST(
    new Request("https://app.test/api/sources/image", {
      method: "POST",
      headers: { "Idempotency-Key": "image-request-1" },
      body: form,
    }),
  );
}

const png = () => picture(PNG, "whiteboard.png", "image/png");
const TRANSCRIPT = "## Enzyme kinetics\nVmax is the rate when every active site is occupied.";

describe("POST /api/sources/image", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.OPENAI_API_KEY = "test-key";
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.DEEPHAUS_USE_MOCK_LLM;
    requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });

    projectLookup.mockResolvedValue({ data: { id: PROJECT_ID }, error: null });
    const projects: Record<string, unknown> = {};
    projects.select = vi.fn(() => projects);
    projects.eq = vi.fn(() => projects);
    projects.single = projectLookup;
    insert.mockImplementation((row: Record<string, unknown>) => ({
      select: () => ({ single: async () => ({ data: { id: "source-1", ...row }, error: null }) }),
    }));
    createClient.mockResolvedValue({
      from: vi.fn((table: string) => (table === "projects" ? projects : { insert })),
    });

    reserveAiCredits.mockResolvedValue({ id: "credit-1" });
    settleAiCredits.mockResolvedValue({ id: "credit-1", status: "settled" });
    releaseAiCredits.mockResolvedValue({ id: "credit-1", status: "released" });
    transcribeImage.mockResolvedValue({
      title: "Whiteboard: enzyme kinetics",
      text: TRANSCRIPT,
      legible: true,
      tokenUsage: 900,
      model: "openai:test",
    });
  });

  it("reads the image, stores it as a text source and charges three credits", async () => {
    const response = await upload(png());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: "source-1",
      project_id: PROJECT_ID,
      type: "text",
      title: "Whiteboard: enzyme kinetics",
      raw_text: TRANSCRIPT,
    });

    expect(requireUser).toHaveBeenCalledWith({ rateLimit: "costly" });
    const [image, options] = transcribeImage.mock.calls[0];
    expect(image.mediaType).toBe("image/png");
    expect(Buffer.from(image.data, "base64").subarray(0, 8)).toEqual(Buffer.from(PNG));
    expect(options).toMatchObject({ keys: { openaiApiKey: "test-key" }, mock: false });

    expect(reserveAiCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        idempotencyKey: CREDIT_KEY,
        action: "source-image",
        reservedCredits: 3,
      }),
    );
    // Reserved before the model is asked.
    expect(reserveAiCredits.mock.invocationCallOrder[0]).toBeLessThan(
      transcribeImage.mock.invocationCallOrder[0],
    );
    expect(settleAiCredits).toHaveBeenCalledWith({
      userId: "user-1",
      idempotencyKey: CREDIT_KEY,
      chargedCredits: 3,
    });
    expect(releaseAiCredits).not.toHaveBeenCalled();
  });

  it("goes by the bytes, not the name or the reported type", async () => {
    const response = await upload(picture(JPEG, "photo.png", "image/png"));
    expect(response.status).toBe(201);
    expect(transcribeImage.mock.calls[0][0].mediaType).toBe("image/jpeg");
  });

  it("falls back to a title from the text when the model gives none", async () => {
    transcribeImage.mockResolvedValueOnce({ title: "", text: TRANSCRIPT, legible: true, tokenUsage: 1, model: "m" });
    const response = await upload(png());
    expect((await response.json()).title).toBe("## Enzyme kinetics");
  });

  it("stops when the user isn't signed in", async () => {
    requireUser.mockResolvedValue({ user: null, response: new Response(null, { status: 401 }) });
    expect((await upload(png())).status).toBe(401);
    expect(transcribeImage).not.toHaveBeenCalled();
  });

  it("rejects a missing, empty, oversized or non-image upload before any model call", async () => {
    expect((await upload(null)).status).toBe(400);
    expect((await upload(png(), null)).status).toBe(400);
    expect((await upload(new File([], "empty.png", { type: "image/png" }))).status).toBe(400);

    const big = await upload(picture(PNG, "huge.png", "image/png", 10 * 1024 * 1024 + 1));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "That image is too large. Photos must be under 10 MB." });

    const pdf = await upload(new File([new TextEncoder().encode("%PDF-1.7 not an image")], "notes.png", { type: "image/png" }));
    expect(pdf.status).toBe(415);
    const heic = await upload(
      new File([new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], "IMG.heic", { type: "image/heic" }),
    );
    expect(heic.status).toBe(415);

    expect(reserveAiCredits).not.toHaveBeenCalled();
    expect(transcribeImage).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("answers 404 for a deck that isn't the user's", async () => {
    projectLookup.mockResolvedValueOnce({ data: null, error: null });
    const response = await upload(png());
    expect(response.status).toBe(404);
    expect(reserveAiCredits).not.toHaveBeenCalled();
    expect(transcribeImage).not.toHaveBeenCalled();
  });

  it("answers 422 and charges nothing when the image can't be read", async () => {
    transcribeImage.mockResolvedValueOnce({ title: "", text: "", legible: false, tokenUsage: 5, model: "m" });
    const unreadable = await upload(png());
    expect(unreadable.status).toBe(422);
    expect(await unreadable.json()).toEqual({ error: "I couldn't read any text in that image." });

    transcribeImage.mockResolvedValueOnce({ title: "Note", text: "Too short", legible: true, tokenUsage: 5, model: "m" });
    const short = await upload(png());
    expect(short.status).toBe(422);
    expect(await short.json()).toEqual({ error: "I couldn't read any text in that image." });

    expect(insert).not.toHaveBeenCalled();
    expect(settleAiCredits).not.toHaveBeenCalled();
    expect(releaseAiCredits).toHaveBeenCalledTimes(2);
    expect(releaseAiCredits).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: CREDIT_KEY });
  });

  it("releases the reservation when the model fails, without leaking its error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    transcribeImage.mockRejectedValueOnce(new Error("sk-secret upstream failure"));
    const response = await upload(png());
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("sk-secret");
    expect(releaseAiCredits).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: CREDIT_KEY });
    expect(settleAiCredits).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("releases the reservation when the source can't be saved", async () => {
    insert.mockImplementationOnce(() => ({
      select: () => ({ single: async () => ({ data: null, error: { message: "insert failed" } }) }),
    }));
    const response = await upload(png());
    expect(response.status).toBe(500);
    expect(releaseAiCredits).toHaveBeenCalledTimes(1);
    expect(settleAiCredits).not.toHaveBeenCalled();
  });

  it("reports a reached usage limit without calling the model", async () => {
    reserveAiCredits.mockRejectedValueOnce(new Error("exhausted"));
    const response = await upload(png());
    expect(response.status).toBe(402);
    expect(transcribeImage).not.toHaveBeenCalled();
    expect(releaseAiCredits).not.toHaveBeenCalled();
  });

  it("uses the mock transcription and charges nothing without a model key", async () => {
    delete process.env.OPENAI_API_KEY;
    const response = await upload(png());
    expect(response.status).toBe(201);
    expect(transcribeImage.mock.calls[0][1]).toMatchObject({ mock: true });
    expect(reserveAiCredits).not.toHaveBeenCalled();
    expect(settleAiCredits).not.toHaveBeenCalled();
  });
});
