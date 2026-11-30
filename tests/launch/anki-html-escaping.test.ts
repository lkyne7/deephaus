import { describe, expect, it } from "vitest";
import { ankiFieldToText } from "../../packages/apkg/src/anki-html";

describe("ankiFieldToText escaping", () => {
  it("keeps text Anki escaped from reading as markup", () => {
    expect(ankiFieldToText("<div>List&lt;String&gt; holds &lt;b&gt;text&lt;/b&gt;</div>")).toBe(
      "List&lt;String> holds &lt;b>text&lt;/b>",
    );
  });

  it("leaves plain comparisons, ampersands and media markers alone", () => {
    expect(ankiFieldToText("a &lt; b &amp; c")).toBe("a < b & c");
    expect(ankiFieldToText('<img src="heart.png"> x')).toBe('<img src="heart.png"> x');
  });
});
