import { expect, it } from "vitest";
import {
  decodeDraft,
  draftDecision,
  encodeDraft,
  restoredTagsInput,
  sameCardContent,
} from "../lib/card-draft";

const panel = (front: string) =>
  JSON.stringify({ type: "basic", front, back: "b", cloze_text: null, extra: null, occlusion_data: null });
const editor = (front: string, tags: string[]) =>
  JSON.stringify({ type: "basic", front, back: "b", cloze_text: null, extra: null, occlusion_data: null, tags });

it("reads back what it stored, and a draft from before bases were kept", () => {
  expect(decodeDraft(encodeDraft(panel("x"), panel("a")))).toEqual({ snapshot: panel("x"), base: panel("a") });
  expect(decodeDraft(panel("x"))).toEqual({ snapshot: panel("x"), base: null });
  expect(decodeDraft("not json")).toEqual({ snapshot: "not json", base: null });
  expect(decodeDraft(null)).toBeNull();
});

it("compares a study-panel snapshot with the full editor's by the fields both have", () => {
  expect(sameCardContent(panel("a"), editor("a", ["cardio"]))).toBe(true);
  expect(sameCardContent(panel("a"), editor("changed", ["cardio"]))).toBe(false);
  expect(sameCardContent(editor("a", ["one"]), editor("a", ["two"]))).toBe(false);
  expect(sameCardContent("plain", "other")).toBe(false);
});

it("restores a draft over the card it was written against", () => {
  expect(draftDecision(encodeDraft(panel("mine"), panel("a")), editor("a", ["cardio"]))).toEqual({
    action: "restore",
    snapshot: panel("mine"),
  });
});

it("skips a draft older than the card: the card changed after it was written", () => {
  // Edited on another device since the study-panel draft was left behind.
  expect(draftDecision(encodeDraft(panel("mine"), panel("a")), editor("newer", ["cardio"]))).toEqual({
    action: "discard",
  });
});

it("does nothing without a draft, or when the draft is what the card holds", () => {
  expect(draftDecision(null, editor("a", []))).toEqual({ action: "none" });
  expect(draftDecision(encodeDraft(editor("a", []), editor("a", [])), editor("a", []))).toEqual({ action: "none" });
  // Same text, just no tags of its own: nothing to bring back.
  expect(draftDecision(encodeDraft(panel("a"), panel("old")), editor("a", ["cardio"]))).toEqual({ action: "discard" });
});

it("still restores a draft stored before bases were kept", () => {
  expect(draftDecision(panel("mine"), editor("a", ["cardio"]))).toEqual({
    action: "restore",
    snapshot: panel("mine"),
  });
});

it("keeps the card's tags when the restored draft has none", () => {
  expect(restoredTagsInput(undefined, "cardio, renal")).toBe("cardio, renal");
  expect(restoredTagsInput(["a", "b"], "cardio")).toBe("a, b");
  // An editor draft that really removed every tag.
  expect(restoredTagsInput([], "cardio")).toBe("");
});
