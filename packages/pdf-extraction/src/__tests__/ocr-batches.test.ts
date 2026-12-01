import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractPdfHybrid } from "../hybrid.js";
import { inspectPageSignals } from "../inspect.js";
import { extractMistralPages } from "../mistral.js";
import { loadPdfForSubsets, pdfSubsetDataUrl } from "../subset.js";

/** A PDF of `count` scanned pages: one raster image each, no text layer. */
async function scannedPdf(count: number): Promise<Uint8Array> {
  const canvas = createCanvas(200, 100);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 200, 100);
  context.fillStyle = "#111827";
  context.fillText("Scanned text", 20, 50);
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(canvas.toBuffer("image/png"));
  for (let index = 0; index < count; index += 1) {
    pdf.addPage([612, 792]).drawImage(image, { x: 48, y: 300, width: 400, height: 200 });
  }
  return pdf.save();
}

function ocrResponse(pageIndexes: number[]): Response {
  return new Response(
    JSON.stringify({ pages: pageIndexes.map((index) => ({ index, markdown: `OCR text ${index}` })) }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function requestBody(call: unknown[]): { pages: number[]; document: { document_url: string } } {
  return JSON.parse(String((call[1] as RequestInit).body));
}

afterEach(() => vi.unstubAllGlobals());

describe("page subsets", () => {
  it("cuts a PDF down to the requested pages, in order", async () => {
    const source = await loadPdfForSubsets(await scannedPdf(5));
    const url = await pdfSubsetDataUrl(source!, [4, 2]);
    expect(url.startsWith("data:application/pdf;base64,")).toBe(true);
    const subset = await PDFDocument.load(Buffer.from(url.split(",")[1]!, "base64"));
    expect(subset.getPageCount()).toBe(2);
  });

  it("does not cut subsets out of an encrypted PDF", async () => {
    // Opens without a password (owner password only); pdf-lib can't decrypt it.
    const secured = new Uint8Array(await readFile(new URL("./fixtures/owner-password-scan.pdf", import.meta.url)));
    expect(await loadPdfForSubsets(secured)).toBeNull();
    expect(await loadPdfForSubsets(await scannedPdf(1))).not.toBeNull();
  });

  it("sends a subset with local indexes and maps the pages back", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ocrResponse([0, 1]));
    vi.stubGlobal("fetch", fetchMock);
    const pages = await extractMistralPages({
      documentUrl: "",
      subsetDocument: "data:application/pdf;base64,AAAA",
      pageNumbers: [1500, 1712],
      inspections: [],
      apiKey: "test-key",
    });
    expect(pages.map((page) => page.pageNumber)).toEqual([1500, 1712]);
    const body = requestBody(fetchMock.mock.calls[0]!);
    expect(body.pages).toEqual([0, 1]);
    expect(body.document.document_url).toBe("data:application/pdf;base64,AAAA");
  });
});

describe("OCR batches", () => {
  it("sends each batch as its own small PDF instead of the whole document", async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) =>
      ocrResponse(JSON.parse(String(init.body)).pages),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await extractPdfHybrid({
      data: await scannedPdf(3),
      documentUrl: "https://storage.example/book.pdf",
      mistralApiKey: "test-key",
      batchSize: 2,
    });
    expect(result.pages.map((page) => page.provider)).toEqual(["mistral-ocr", "mistral-ocr", "mistral-ocr"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect(requestBody(call).document.document_url.startsWith("data:application/pdf;base64,")).toBe(true);
    }
  });

  it("sends an encrypted PDF's own URL and real page indexes", async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) =>
      ocrResponse(JSON.parse(String(init.body)).pages),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await extractPdfHybrid({
      data: new Uint8Array(await readFile(new URL("./fixtures/owner-password-scan.pdf", import.meta.url))),
      documentUrl: "https://storage.example/secured.pdf",
      mistralApiKey: "test-key",
    });
    expect(result.pages.map((page) => [page.pageNumber, page.provider])).toEqual([[1, "mistral-ocr"], [2, "mistral-ocr"]]);
    const body = requestBody(fetchMock.mock.calls[0]!);
    expect(body.document.document_url).toBe("https://storage.example/secured.pdf");
    expect(body.pages).toEqual([0, 1]);
  });

  it("does not run a batch again, or repeat its pages, when a progress update fails", async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) =>
      ocrResponse(JSON.parse(String(init.body)).pages),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onOcrError = vi.fn();
    let ocrUpdates = 0;
    const result = await extractPdfHybrid({
      data: await scannedPdf(4),
      mistralApiKey: "test-key",
      batchSize: 2,
      ocrConcurrency: 1,
      onOcrError,
      onProgress: async ({ phase }) => {
        if (phase === "ocr" && (ocrUpdates += 1) === 1) throw new Error("fetch failed");
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onOcrError).not.toHaveBeenCalled();
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2, 3, 4]);
  });

  it("keeps going after a failed batch and retries it", async () => {
    let calls = 0;
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return new Response('{"message":"bad request"}', { status: 400 });
      }
      return ocrResponse(JSON.parse(String(init.body)).pages);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onOcrError = vi.fn();
    const result = await extractPdfHybrid({
      data: await scannedPdf(4),
      mistralApiKey: "test-key",
      batchSize: 1,
      ocrConcurrency: 1,
      onOcrError,
    });
    expect(onOcrError).toHaveBeenCalledOnce();
    expect(result.pages.every((page) => page.provider === "mistral-ocr")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("names the OCR service's reason when pages stay unreadable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        new Response('{"message":"This document has 1713 pages, which is more than the maximum allowed of 1000."}', { status: 400 }),
      ),
    );
    await expect(
      extractPdfHybrid({ data: await scannedPdf(1), mistralApiKey: "test-key" }),
    ).rejects.toThrow(/OCR could not read page 1 of this PDF because the OCR service failed \(Mistral OCR failed \(400\)/);
  });
});

describe("routing", () => {
  const prose = Array.from({ length: 12 }, (_, line) => ({
    str: "Blockage prevents passage of luminal contents and results in dilatation of the bowel.",
    transform: [1, 0, 0, 1, 60, 700 - line * 14],
    width: 480,
    height: 12,
  }));

  it("keeps clean text pages with lots of vector drawing on local extraction", () => {
    const result = inspectPageSignals({ pageNumber: 1, width: 612, height: 792, items: prose, imageOps: 0, vectorOps: 4000 });
    expect(result.reasons).toEqual(["dense-vector-content"]);
    expect(result.route).toBe("local");
  });

  it("still sends a mostly drawn diagram page to OCR", () => {
    const labels = prose.slice(0, 4);
    const result = inspectPageSignals({ pageNumber: 1, width: 612, height: 792, items: labels, imageOps: 0, vectorOps: 2400 });
    expect(result.route).toBe("ocr");
  });

  it("still sends vector-heavy pages with images to OCR", () => {
    const result = inspectPageSignals({ pageNumber: 1, width: 612, height: 792, items: prose, imageOps: 1, vectorOps: 4000 });
    expect(result.route).toBe("ocr");
  });
});
