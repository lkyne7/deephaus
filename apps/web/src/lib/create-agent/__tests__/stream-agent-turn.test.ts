import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@/lib/create-agent/events";

const { apiStream } = vi.hoisted(() => ({ apiStream: vi.fn() }));
vi.mock("@/lib/api/fetch", () => ({ apiStream, apiFetch: vi.fn() }));

const { streamAgentTurn } = await import("@/lib/create-agent/client");

/** A streamed response delivering `chunks` one read at a time. */
function streamed(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

const request = { message: "Shorten card 2", history: [], view: {} };

describe("streamAgentTurn", () => {
  beforeEach(() => apiStream.mockReset());

  it("hands over each event, across chunk boundaries, and ends on done", async () => {
    apiStream.mockResolvedValue(
      streamed(['{"type":"step","label":"Reading 1 card"}\n{"type":"te', 'xt","delta":"Done."}\n', '{"type":"done","credits":1}\n']),
    );
    const events: AgentEvent[] = [];
    await streamAgentTurn("deck-1", request, (event) => events.push(event));
    expect(events.map((event) => event.type)).toEqual(["step", "text", "done"]);
  });

  it("does not throw when the server reports its own error", async () => {
    apiStream.mockResolvedValue(streamed(['{"type":"error","message":"The assistant ran into a problem."}\n']));
    const events: AgentEvent[] = [];
    await streamAgentTurn("deck-1", request, (event) => events.push(event));
    expect(events).toEqual([{ type: "error", message: "The assistant ran into a problem." }]);
  });

  it("fails a reply whose stream ends without done or error, after delivering what arrived", async () => {
    apiStream.mockResolvedValue(
      streamed(['{"type":"step","label":"Rewriting 30 cards"}\n', '{"type":"text","delta":"Rewrote the fi']),
    );
    const events: AgentEvent[] = [];
    await expect(streamAgentTurn("deck-1", request, (event) => events.push(event))).rejects.toThrow(/cut off/);
    expect(events).toEqual([{ type: "step", label: "Rewriting 30 cards" }]);
  });
});
