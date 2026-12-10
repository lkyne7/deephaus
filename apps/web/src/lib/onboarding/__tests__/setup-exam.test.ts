import { expect, it } from "vitest";
import { currentSetupAnswers } from "@/lib/onboarding/metadata";
import { newExamHref, parseDateParam, setupExamDate } from "@/lib/onboarding/setup-exam";

const now = new Date(2026, 11, 9, 12);

it("uses the date from setup only while the exam is still to come", () => {
  const setup = { goal: "exam" as const, daily_minutes: 20, exam_date: "2027-05-01" };
  expect(setupExamDate(setup, now)).toBe("2027-05-01");
  expect(setupExamDate({ ...setup, exam_date: "2026-12-09" }, now)).toBeNull();
  expect(setupExamDate({ ...setup, goal: "hobby" }, now)).toBeNull();
  expect(setupExamDate(null, now)).toBeNull();
});

it("builds and reads the new-exam address", () => {
  expect(newExamHref({})).toBe("/exams/new");
  expect(newExamHref({ deckId: "d", date: "2027-05-01" })).toBe("/exams/new?deck=d&date=2027-05-01");
  expect(parseDateParam("2027-05-01")).toBe("2027-05-01");
  expect(parseDateParam("2027-02-31")).toBeUndefined();
  expect(parseDateParam(["2027-05-01"])).toBeUndefined();
});

it("reads answers only from the current setup", () => {
  expect(currentSetupAnswers({ user_metadata: { onboarding: { goal: "lang", daily_minutes: 30 } } })).toMatchObject({
    goal: "lang",
    daily_minutes: 30,
  });
  expect(currentSetupAnswers({ user_metadata: { onboarding: { goal: "lang", daily: 20 } } })).toBeNull();
});
