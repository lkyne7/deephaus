import type { ExamDetailDto } from "@deephaus/api-client";
import { describe, expect, it } from "vitest";
import { seedExamDetail, seededExamDetail } from "@/lib/exam-seed";

const detail = (id: string) => ({ exam: { id } }) as unknown as ExamDetailDto;

describe("the exam just made", () => {
  it("is handed to its own page", () => {
    const made = detail("exam-1");
    seedExamDetail(made, 1_000);
    expect(seededExamDetail("exam-1", 2_000)).toBe(made);
    // Read again by a later load of the same page.
    expect(seededExamDetail("exam-1", 3_000)).toBe(made);
  });

  it("is not shown on another exam's page", () => {
    seedExamDetail(detail("exam-1"), 1_000);
    expect(seededExamDetail("exam-2", 2_000)).toBeNull();
  });

  it("is dropped once the page has had time to load", () => {
    seedExamDetail(detail("exam-1"), 1_000);
    expect(seededExamDetail("exam-1", 62_000)).toBeNull();
    expect(seededExamDetail("exam-1", 2_000)).toBeNull();
  });
});
