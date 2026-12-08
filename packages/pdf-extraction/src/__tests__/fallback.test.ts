import { describe, expect, it, vi } from "vitest";
import { extractPdfHybrid, pagesNeedingWholePagePicture, unreadablePagesMessage } from "../hybrid.js";
import type { ExtractedBlock, ExtractedPage } from "../types.js";

function minimalPdf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

describe("hybrid fallback", () => {
  it("uses the best local result when an OCR route has no provider available", async () => {
    const result = await extractPdfHybrid({ data: minimalPdf("Scanned fallback") });
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]?.inspection?.route).toBe("ocr");
    expect(result.pages[0]?.provider).toBe("local-fallback");
    expect(result.pages[0]?.markdown).toContain("Scanned fallback");
  });

  it("does not silently flatten equations when math-aware OCR is unavailable", async () => {
    const pdf = minimalPdf(
      "The attention equation is softmax(QK) and must preserve mathematical structure.",
    );
    await expect(extractPdfHybrid({ data: pdf })).rejects.toThrow(
      "Math-aware OCR could not preserve equations on page 1",
    );
  });

  it("accepts a maths page OCR read, even when it wrote the maths as plain text", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          pages: [
            {
              index: 0,
              markdown: "Body surface area is the square root of height times weight over 3600.",
              blocks: [
                { type: "text", content: "Body surface area is the square root of height times weight over 3600." },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const result = await extractPdfHybrid({
      data: minimalPdf("The attention equation is softmax(QK) and must preserve mathematical structure."),
      documentUrl: "https://storage.example/document.pdf",
      mistralApiKey: "test-key",
    });
    expect(result.pages[0]?.provider).toBe("mistral-ocr");
    expect(result.pages[0]?.markdown).toContain("Body surface area");
    fetchMock.mockRestore();
  });

  it("runs paid OCR preflight with exactly the routed pages", async () => {
    const onOcrPlan = vi.fn();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            pages: [
              {
                index: 0,
                markdown: "OCR text",
                blocks: [{ type: "text", content: "OCR text" }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const result = await extractPdfHybrid({
      data: minimalPdf("Scanned fallback"),
      documentUrl: "https://storage.example/document.pdf",
      mistralApiKey: "test-key",
      onOcrPlan,
    });

    expect(onOcrPlan).toHaveBeenCalledOnce();
    expect(onOcrPlan).toHaveBeenCalledWith([1]);
    expect(result.pages[0]?.provider).toBe("mistral-ocr");
    fetchMock.mockRestore();
  });
});

describe("unreadablePagesMessage", () => {
  it("names a few pages and counts the rest", () => {
    expect(unreadablePagesMessage([2])).toBe(
      "OCR could not read page 2 of this PDF. Try a clearer scan, or a PDF with selectable text.",
    );
    expect(unreadablePagesMessage([1, 4, 36])).toContain("pages 1, 4, 36 of this PDF");
    const many = Array.from({ length: 160 }, (_, index) => index * 3 + 1);
    expect(unreadablePagesMessage(many)).toBe(
      "OCR could not read 160 pages (1, 4, 7, 10, 13, 16 and 154 more) of this PDF. Try a clearer scan, or a PDF with selectable text.",
    );
  });
});

describe("pages shown as one whole-page picture", () => {
  const page = (pageNumber: number, blocks: ExtractedBlock[], imageOps = 1): ExtractedPage => ({
    pageNumber,
    width: 612,
    height: 792,
    provider: "mistral-ocr",
    qualityScore: 0.9,
    markdown: "",
    blocks,
    inspection: {
      pageNumber,
      route: "ocr",
      qualityScore: 0.9,
      reasons: [],
      textChars: 0,
      replacementRate: 0,
      columnCount: 1,
      imageOps,
      vectorOps: 0,
      mathSignals: 0,
      tableSignals: 0,
    },
  });
  const picture = (order: number): ExtractedBlock => ({
    id: `i${order}`,
    kind: "image",
    order,
    image: { id: `i${order}`, mime: "image/png" },
  });
  const prose: ExtractedBlock = {
    id: "p",
    kind: "paragraph",
    order: 0,
    text: "A paragraph long enough to count as the page having real text on it.",
  };

  it("picks a page cut into tiles and a picture page that came back empty", () => {
    const pages = [
      page(1, [prose, picture(1), picture(2)]),
      page(2, Array.from({ length: 30 }, (_, order) => picture(order))),
      page(3, []),
      page(4, [prose]),
      page(5, [], 0),
    ];
    expect(pagesNeedingWholePagePicture(pages)).toEqual([2, 3]);
  });
});
