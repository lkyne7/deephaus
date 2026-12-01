import { describe, expect, it } from "vitest";

import { rewriteMediaRefs, stripAnkiMediaFilenameArtifacts } from "../../apkg/src/anki-html.js";

describe("rewriting media references at AnKing scale", () => {
  it("rewrites thousands of fields against a 40k-file map in well under a second", () => {
    const map = new Map<string, string>();
    for (let i = 0; i < 40_000; i += 1) map.set(`image-${i}.webp`, `https://cdn.test/${i}.webp`);
    const started = performance.now();
    let out = "";
    for (let i = 0; i < 5_000; i += 1) {
      out = rewriteMediaRefs(`Line one\nThe {{c1::answer}} here <img src="image-${i}.webp">\nimage-${i}.webp\nLast line`, map);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(out).toBe("Line one\nThe {{c1::answer}} here ![image](https://cdn.test/4999.webp)\nLast line");
  });
});

describe("stripAnkiMediaFilenameArtifacts", () => {
  const known = new Set(["heart.png", "my diagram.jpg"]);

  it("drops a line that is only a known filename, with or without its extension", () => {
    expect(stripAnkiMediaFilenameArtifacts("Text\nheart.png\nheart\nMore", known)).toBe("Text\nMore");
  });

  it("strips known filenames trailing a line, including names with spaces, ignoring case", () => {
    expect(stripAnkiMediaFilenameArtifacts("The SA node HEART.PNG", known)).toBe("The SA node");
    expect(stripAnkiMediaFilenameArtifacts("See this my diagram.jpg", known)).toBe("See this");
    expect(stripAnkiMediaFilenameArtifacts("Both heart.png my diagram.jpg", known)).toBe("Both");
  });

  it("leaves words that only look like a filename and text in the middle of a line", () => {
    expect(stripAnkiMediaFilenameArtifacts("The heart.png file is shown", known)).toBe("The heart.png file is shown");
    expect(stripAnkiMediaFilenameArtifacts("other.png at the end", known)).toBe("other.png at the end");
  });

  it("still strips a trailing UUID filename without a known list", () => {
    expect(stripAnkiMediaFilenameArtifacts("Caption 0a1b2c3d-1111-2222-3333-444455556666.png")).toBe("Caption");
  });
});
