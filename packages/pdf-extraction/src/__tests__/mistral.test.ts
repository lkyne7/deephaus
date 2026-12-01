import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractMistralPages } from "../mistral.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Mistral OCR retries", () => {
  const request = (retries: number) =>
    extractMistralPages({ documentUrl: "https://example.test/book.pdf",
      pageNumbers: [1], inspections: [], apiKey: "test-key", retries });

  it("backs off between tries when a rate limit carries no Retry-After, and not after the last", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response('{"message":"rate limited"}', { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const failure = request(2).then(() => null, (error: Error) => error);

    await vi.advanceTimersByTimeAsync(749);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1499);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Settles without another timer: no wait after the final attempt.
    expect((await failure)?.message).toBe("Mistral OCR unavailable (429)");
  });

  it("waits as long as Retry-After asks", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ pages: [{ index: 0, markdown: "Text" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const pages = request(3);

    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await pages)[0]?.markdown).toBe("Text");
  });
});

describe("Mistral OCR adapter", () => {
  it("preserves glossary definitions in list blocks without an items array", async () => {
    const definition = "**axon** major extension of the soma";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      pages: [{ index: 0, markdown: definition,
        blocks: [{ type: "list", content: definition }] }],
    }), { status: 200 })));
    const [page] = await extractMistralPages({ documentUrl: "https://example.test/book.pdf",
      pageNumbers: [1], inspections: [], apiKey: "test-key" });
    expect(page?.blocks[0]?.items).toEqual([definition]);
  });
  it("does not duplicate a table returned under two different IDs", async () => {
    const html = "<table><tr><td>≥65 years</td><td>7–8 hours</td></tr></table>";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      pages: [{ index: 0, markdown: "[tbl-0.html](tbl-0.html)",
        blocks: [{ id: "p1-ocr-5", type: "table", content: html }],
        tables: [{ id: "tbl-0.html", content: html }] }],
    }), { status: 200 })));
    const [page] = await extractMistralPages({ documentUrl: "https://example.test/book.pdf",
      pageNumbers: [1], inspections: [], apiKey: "test-key" });
    expect(page?.blocks.filter(block => block.kind === "table")).toHaveLength(1);
    expect(page?.blocks[0]?.html).toContain("≥65 years");
  });
  it("requests selected zero-based pages and normalizes rich blocks", async () => {
    const response = JSON.parse(
      await readFile(
        new URL("./fixtures/mistral-ocr-page.json", import.meta.url),
        "utf8",
      ),
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(response), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pages = await extractMistralPages({
      documentUrl: "https://storage.example/signed-document",
      pageNumbers: [1],
      inspections: [],
      apiKey: "test-key",
    });

    expect(pages).toHaveLength(1);
    expect(pages[0]?.blocks.map((block) => block.kind)).toEqual([
      "heading",
      "paragraph",
      "equation",
      "table",
      "image",
      "caption",
    ]);
    expect(pages[0]?.blocks[2]?.latex).toBe("E = mc^2");
    expect(pages[0]?.blocks[3]?.table).toEqual({
      rowCount: 2,
      columnCount: 2,
    });
    expect(pages[0]?.blocks[4]?.image?.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(pages[0]?.blocks[5]?.text).toBe("Figure 1. Measured curve.");

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(request.body));
    expect(body.model).toBe("mistral-ocr-4-1");
    expect(body.pages).toEqual([0]);
    expect(body.include_blocks).toBe(true);
    expect(body.confidence_scores_granularity).toBe("block");
    expect(body).not.toHaveProperty("include_confidence_scores");
    expect(body.table_format).toBe("html");
    expect(body.include_image_base64).toBe(true);
  });

  it("preserves a numbered Transformer equation as renderable LaTeX", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          pages: [
            {
              index: 3,
              markdown:
                "$$\\operatorname{Attention}(Q,K,V)=\\operatorname{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$ (1)",
              blocks: [
                {
                  id: "attention-equation",
                  type: "equation",
                  content:
                    "$$\\operatorname{Attention}(Q,K,V)=\\operatorname{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$ (1)",
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const [page] = await extractMistralPages({
      documentUrl: "https://arxiv.org/pdf/1706.03762",
      pageNumbers: [4],
      inspections: [],
      apiKey: "test-key",
    });

    expect(page?.pageNumber).toBe(4);
    expect(page?.blocks[0]).toMatchObject({
      kind: "equation",
      latex:
        "\\operatorname{Attention}(Q,K,V)=\\operatorname{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V \\tag{1}",
    });
  });
});
