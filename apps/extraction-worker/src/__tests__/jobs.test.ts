import { describe, expect, it, vi } from "vitest";
import { isTransient, releaseJobForShutdown } from "../jobs.js";

describe("isTransient", () => {
  it("retries rate limits, outages and network failures", () => {
    for (const message of [
      "Mistral OCR unavailable (429)",
      "Mistral OCR unavailable (503)",
      "Could not start generation (500).",
      "Source download failed (502).",
      "Could not download the Drive file (HTTP 503).",
      "Mistral OCR timed out after 120s",
      "fetch failed (ECONNRESET)",
      "OCR could not read page 3 of this PDF because the OCR service failed (Mistral OCR unavailable (429)). Retry the upload later.",
    ]) {
      expect(isTransient(message), message).toBe(true);
    }
  });

  it("does not take a page number for a status code", () => {
    for (const message of [
      "OCR could not read page 512 of this PDF. Try a clearer scan, or a PDF with selectable text.",
      "Math-aware OCR could not preserve equations on pages 1500, 1501. Please retry the extraction.",
      "OCR could not read 520 pages (1, 2, 3, 4, 5, 6 and 514 more) of this PDF. Try a clearer scan, or a PDF with selectable text.",
      "Mistral OCR failed (400): bad request",
      "The stored file for this source could not be read.",
    ]) {
      expect(isTransient(message), message).toBe(false);
    }
  });
});

describe("releaseJobForShutdown", () => {
  it("requeues a job still processing without counting the interrupted attempt", async () => {
    const filters: Array<[string, unknown]> = [];
    const query = {
      update: vi.fn(() => query),
      eq: vi.fn((column: string, value: unknown) => {
        filters.push([column, value]);
        return filters.length === 2 ? Promise.resolve({ error: null }) : query;
      }),
    };
    const supabase = { from: vi.fn(() => query) };

    await releaseJobForShutdown(supabase as never, { id: "job-1", attempts: 2 });

    expect(supabase.from).toHaveBeenCalledWith("source_extraction_jobs");
    expect(query.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending", phase: "queued", attempts: 1, progress: 0 }),
    );
    expect(filters).toEqual([
      ["id", "job-1"],
      ["status", "processing"],
    ]);
  });
});
