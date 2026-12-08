import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractMistralPages, inlineMathDollars, isOcrCommentary } from "../mistral.js";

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

describe("Mistral OCR structure", () => {
  const read = async (page: Record<string, unknown>) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      pages: [{ index: 0, ...page }],
    }), { status: 200 })));
    const [result] = await extractMistralPages({ documentUrl: "https://example.test/book.pdf",
      pageNumbers: [1], inspections: [], apiKey: "test-key" });
    return result!;
  };

  it("takes a heading's level from its markdown marker", async () => {
    const page = await read({
      markdown: "# Cardiology\n\n## Heart failure\n\n#### Staging",
      blocks: [
        { type: "heading", content: "# Cardiology" },
        { type: "heading", content: "## Heart failure" },
        { type: "heading", content: "#### Staging" },
        { type: "heading", content: "No marker" },
      ],
    });
    expect(page.blocks.map((block) => block.level)).toEqual([1, 2, 3, 2]);
  });

  it("keeps the text of a page whose only blocks are pictures, with each picture in place", async () => {
    const page = await read({
      markdown: "## Anatomy\n\nThe heart has four chambers.\n\n![img-0.jpeg](img-0.jpeg)\n\nBlood leaves by the aorta.",
      images: [{ id: "img-0.jpeg", image_base64: "AAAA", mime_type: "image/jpeg" }],
    });
    expect(page.blocks.map((block) => block.kind)).toEqual(["heading", "paragraph", "image", "paragraph"]);
    expect(page.blocks[3]?.text).toContain("aorta");
  });

  it("records where each picture sits on its page, as fractions of the page", async () => {
    const page = await read({
      markdown: "![img-0.jpeg](img-0.jpeg)",
      dimensions: { dpi: 94, width: 800, height: 1000 },
      images: [{ id: "img-0.jpeg", image_base64: "AAAA", top_left_x: 80, top_left_y: 100, bottom_right_x: 400, bottom_right_y: 350 }],
    });
    expect(page.blocks[0]?.image?.region).toEqual({ x: 0.1, y: 0.1, width: 0.4, height: 0.25 });
  });

  it("writes inline maths with dollar signs, as documents and cards read it", async () => {
    expect(inlineMathDollars("Fig. 1.7 Na \\( ^{+} \\) -glucose and \\( [Ca^{2+}] \\).")).toBe(
      "Fig. 1.7 Na $^{+}$ -glucose and $[Ca^{2+}]$.",
    );
    const page = await read({
      markdown: "## \\( Na^{+}-K^{+} \\) ATPase",
      blocks: [{ type: "heading", content: "## \\( Na^{+}-K^{+} \\) ATPase" }],
    });
    expect(page.blocks[0]?.text).toBe("## $Na^{+}-K^{+}$ ATPase");
    expect(page.markdown).toBe("## $Na^{+}-K^{+}$ ATPase");
  });

  it("writes the maths in a table cell with dollar signs too", async () => {
    const page = await read({
      markdown: "[tbl-0.html](tbl-0.html)",
      tables: [
        {
          id: "tbl-0.html",
          content: "<table><tr><td>\\( \\alpha_{1} \\)</td><td>Norepinephrine</td></tr></table>",
        },
      ],
    });
    const table = page.blocks.find((block) => block.kind === "table");
    expect(table?.html).toBe("<table><tr><td>$\\alpha_{1}$</td><td>Norepinephrine</td></tr></table>");
  });

  it("leaves out a page's running head and page number", async () => {
    const page = await read({
      markdown: "Synaptic input is summed.",
      header: "1-Cellular Physiology\n29",
      blocks: [
        { type: "header", content: "1-Cellular Physiology" },
        { type: "header", content: "29" },
        { type: "text", content: "Synaptic input is summed." },
        { type: "footer", content: "Downloaded for a student" },
      ],
    });
    expect(page.blocks.map((block) => block.text)).toEqual(["Synaptic input is summed."]);
  });

  it("recognises the model's remarks about a page it could not read", () => {
    expect(isOcrCommentary("The image is too blurry to recognize any text content.")).toBe(true);
    expect(isOcrCommentary("The image contains no text.")).toBe(true);
    expect(isOcrCommentary("The image shows a normal sinus rhythm.")).toBe(false);
  });
});
