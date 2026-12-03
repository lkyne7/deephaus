import { describe, expect, it } from "vitest";
import { pastTenseStep, summarizeSteps } from "@/lib/create-agent/steps";
import { outlineSections } from "@/lib/create-agent/outline";
import { describeSection, isBlockRef, sectionLabel, sectionSnippet } from "@/lib/sources/section-names";

describe("summarizeSteps", () => {
  it("folds web searches and writing into one past-tense line", () => {
    expect(
      summarizeSteps([
        "Searching the web for “IDH mutation TCA cycle”",
        "Searching the web for “succinate dehydrogenase tumors”",
        "Writing 4 cards from what I found",
      ]),
    ).toBe("Searched the web 2 times, wrote 4 cards");
  });

  it("past-tenses other steps and drops repeats", () => {
    expect(summarizeSteps(["Reading Krebs cycle notes", "Reading Krebs cycle notes", "Editing 3 cards"])).toBe(
      "Read Krebs cycle notes, edited 3 cards",
    );
    expect(summarizeSteps(["Searching the web for “x”"])).toBe("Searched the web");
    expect(pastTenseStep("Looking for cards about “ATP”")).toBe("Looked for cards about “ATP”");
  });

  it("sums cards across writing batches", () => {
    expect(summarizeSteps(["Writing 30 cards", "Writing 1 card from your selection"])).toBe("Wrote 31 cards");
  });
});

describe("section names", () => {
  const block = "## Overview of the citric acid cycle\n\nThe citric acid cycle oxidises acetyl-CoA to carbon dioxide.";

  it("names a block by its heading and finds its first passage", () => {
    expect(describeSection("Website::Chunk3", block)).toEqual({
      name: "Overview of the citric acid cycle",
      snippet: "Overview of the citric acid cycle",
    });
  });

  it("falls back to opening words, and skips short lines for the snippet", () => {
    const section = describeSection("Notes::Chunk2", "Short\n\nPyruvate enters the mitochondria and is decarboxylated by PDH.");
    expect(section.name).toBe("Pyruvate enters the mitochondria and is…");
    expect(section.snippet).toBe("Pyruvate enters the mitochondria and is decarboxylated by PDH.");
  });

  it("leaves pages, slides and web refs as they are", () => {
    expect(describeSection("PDF::Page3", "--- Page 3 ---\n\n## Glycolysis").name).toBeNull();
    expect(isBlockRef("Web::https://example.com")).toBe(false);
    expect(sectionLabel("PDF::Page3", { name: "x", snippet: "" })).toBe("Page 3");
    expect(sectionLabel("Website::Chunk3", undefined)).toBe("Section 3");
    expect(sectionLabel("Sheet Drugs::Chunk1", { name: "Beta blockers", snippet: "" })).toBe("Sheet Drugs · Beta blockers");
  });

  it("strips markdown, links and markers from the snippet", () => {
    expect(sectionSnippet("--- Page 2 ---\n\n**Bold** text with a [link](https://a.b) inside the sentence")).toBe(
      "Bold text with a link inside the sentence",
    );
  });

  it("gives outline sections a snippet to jump to", () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
    const chunks = [0, 1, 2, 3].map((index) => ({
      index,
      sourceRef: `Website::Chunk${index + 1}`,
      text: `Opening line number ${index + 1} of this block\n\n${words(400)}`,
    }));
    const sections = outlineSections(chunks, "medium");
    expect(sections[0]!.snippet).toBe("Opening line number 1 of this block");
  });
});

describe("opening words", () => {
  it("drops list markers and links", () => {
    expect(describeSection("Website::Chunk2", "- In addition, electrons from the [FADH2](https://x.y) go on").name).toBe(
      "In addition, electrons from the FADH2…",
    );
  });
});
