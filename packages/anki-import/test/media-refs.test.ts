import { describe, expect, it } from "vitest";

import { rewriteMediaRefs, stripAnkiMediaFilenameArtifacts } from "../../apkg/src/anki-html.js";

const names = (...list: string[]) => new Set(list);

describe("removing leftover Anki media filenames", () => {
  it("drops a line that is only a known filename", () => {
    const known = names("heart.jpg", "Crohn's disease.png");
    expect(stripAnkiMediaFilenameArtifacts("Front\nheart.jpg\nBack", known)).toBe("Front\nBack");
    expect(stripAnkiMediaFilenameArtifacts("Front\n  heart.jpg  \nBack", known)).toBe("Front\nBack");
    expect(stripAnkiMediaFilenameArtifacts("Front\nCrohn's disease.png", known)).toBe("Front");
  });

  it("removes a known filename from the end of a line", () => {
    const known = names("heart.jpg", "Crohn's disease.png");
    expect(stripAnkiMediaFilenameArtifacts("Anatomy heart.jpg", known)).toBe("Anatomy");
    expect(stripAnkiMediaFilenameArtifacts("Anatomy   HEART.JPG  ", known)).toBe("Anatomy");
    expect(stripAnkiMediaFilenameArtifacts("Seen in Crohn's disease.png", known)).toBe("Seen in");
  });

  it("keeps a word that matches an image's name without its extension", () => {
    const known = names("heart.jpg", "Insulin.png", "Crohn's disease.png");
    expect(stripAnkiMediaFilenameArtifacts("Blood returns to the heart", known)).toBe("Blood returns to the heart");
    expect(stripAnkiMediaFilenameArtifacts("Which hormone lowers glucose?\nInsulin", known)).toBe(
      "Which hormone lowers glucose?\nInsulin",
    );
    expect(stripAnkiMediaFilenameArtifacts("Skip lesions are seen in Crohn's disease", known)).toBe(
      "Skip lesions are seen in Crohn's disease",
    );
    // The filename itself still goes, and the word before it stays.
    expect(stripAnkiMediaFilenameArtifacts("The heart heart.jpg", known)).toBe("The heart");
  });

  it("removes several trailing filenames", () => {
    const known = names("a.jpg", "b.jpg");
    expect(stripAnkiMediaFilenameArtifacts("Text a.jpg b.jpg", known)).toBe("Text");
  });

  it("leaves filenames alone in the middle of a line or joined to a word", () => {
    const known = names("heart.jpg");
    expect(stripAnkiMediaFilenameArtifacts("See heart.jpg for the anatomy", known)).toBe(
      "See heart.jpg for the anatomy",
    );
    expect(stripAnkiMediaFilenameArtifacts("See myheart.jpg", known)).toBe("See myheart.jpg");
    expect(stripAnkiMediaFilenameArtifacts("See other.jpg", known)).toBe("See other.jpg");
  });

  it("removes UUID filenames whether or not they are known", () => {
    const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(stripAnkiMediaFilenameArtifacts(`Front\n${uuid}.png\nBack`)).toBe("Front\nBack");
    expect(stripAnkiMediaFilenameArtifacts(`Front ${uuid}.png`)).toBe("Front");
    expect(stripAnkiMediaFilenameArtifacts(`Front ${uuid}`, names("heart.jpg"))).toBe("Front");
  });

  it("picks up names added to the set after an earlier call", () => {
    const known = names("a.jpg");
    expect(stripAnkiMediaFilenameArtifacts("Text b.jpg", known)).toBe("Text b.jpg");
    known.add("b.jpg");
    expect(stripAnkiMediaFilenameArtifacts("Text b.jpg", known)).toBe("Text");
  });
});

describe("rewriting media references", () => {
  const media = new Map([
    ["heart.jpg", "https://cdn.test/heart.jpg"],
    ["lub dub.mp3", "https://cdn.test/lub.mp3"],
  ]);

  it("points images and audio at their hosted files and drops the leftover name", () => {
    expect(rewriteMediaRefs('The heart <img src="heart.jpg"> heart.jpg', media)).toBe(
      "The heart ![image](https://cdn.test/heart.jpg)",
    );
    expect(rewriteMediaRefs('Sound <audio src="lub dub.mp3"></audio>\nlub dub.mp3', media)).toBe(
      'Sound <audio src="https://cdn.test/lub.mp3"></audio>',
    );
  });

  it("keeps the card's own words when they match an image's name", () => {
    expect(rewriteMediaRefs('<img src="heart.jpg">\nDeoxygenated blood returns to the heart', media)).toBe(
      "![image](https://cdn.test/heart.jpg)\nDeoxygenated blood returns to the heart",
    );
  });

  it("drops references to files that were not uploaded", () => {
    expect(rewriteMediaRefs('Gone <img src="missing.png"> here', media)).toBe("Gone here");
  });

  it("stays fast when the package has tens of thousands of files", () => {
    const large = new Map<string, string>();
    for (let i = 0; i < 40_000; i += 1) large.set(`paste-${i}.jpg`, `https://cdn.test/${i}.jpg`);
    const text = Array.from({ length: 12 }, (_, i) => `Line ${i} of the card <img src="paste-${i}.jpg">`).join("\n\n");

    rewriteMediaRefs(text, large); // builds the lookup once
    const started = performance.now();
    for (let i = 0; i < 200; i += 1) rewriteMediaRefs(text, large);
    const perCall = (performance.now() - started) / 200;

    // The old per-filename scan took hundreds of milliseconds per call here.
    expect(perCall).toBeLessThan(5);
  });
});
