import { describe, expect, it } from "vitest";
import { shortTaskError } from "@/lib/background-tasks/task-error";

describe("shortTaskError", () => {
  it("counts the rest of a long number list", () => {
    const pages = Array.from({ length: 160 }, (_, index) => index * 3 + 1).join(", ");
    expect(shortTaskError(`OCR could not read pages ${pages}. Check the OCR configuration and retry the extraction.`)).toBe(
      "OCR could not read pages 1, 4, 7, 10, 13, 16 and 154 more. Check the OCR configuration and retry the extraction.",
    );
  });

  it("leaves short messages and short lists alone", () => {
    expect(shortTaskError("Pages 1, 2, 3 failed.")).toBe("Pages 1, 2, 3 failed.");
  });

  it("cuts very long text at a word", () => {
    const long = `${"word ".repeat(80)}end`;
    const short = shortTaskError(long);
    expect(short.length).toBeLessThanOrEqual(241);
    expect(short.endsWith("word…")).toBe(true);
  });
});

describe("the banner's failure line", () => {
  it("shows the shortened error", async () => {
    const { taskPhaseLabel } = await import("@/lib/background-tasks/context");
    const pages = Array.from({ length: 160 }, (_, index) => index + 1).join(", ");
    const label = taskPhaseLabel({
      id: "t1",
      kind: "source",
      title: "Tintinalli's Just The Facts (2012).pdf",
      phase: "extracting",
      status: "failed",
      progress: 0,
      createdAt: 0,
      error: `OCR could not read pages ${pages}. Check the OCR configuration and retry the extraction.`,
    });
    expect(label).toBe("OCR could not read pages 1, 2, 3, 4, 5, 6 and 154 more. Check the OCR configuration and retry the extraction.");
  });
});
