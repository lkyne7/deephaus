import { describe, expect, it } from "vitest";
import { clozeAnswers, parseInlineSegments, plainInlineText } from "@/lib/card-inline-markup";

describe("phone card inline markup: links", () => {
  it("reads a Markdown link", () => {
    expect(parseInlineSegments("See [the guide](https://example.com/a?b=1) now")).toEqual([
      { kind: "text", value: "See " },
      { kind: "link", text: "the guide", href: "https://example.com/a?b=1" },
      { kind: "text", value: " now" },
    ]);
  });

  it("unescapes link text the editor escaped", () => {
    expect(parseInlineSegments("[set \\[1\\]](https://x.org/Set_%28m%29)")).toEqual([
      { kind: "link", text: "set [1]", href: "https://x.org/Set_%28m%29" },
    ]);
  });

  it("reads an address with parentheses, as older cards stored it", () => {
    expect(parseInlineSegments("[set](https://en.wikipedia.org/wiki/Set_(mathematics)) x")).toEqual([
      { kind: "link", text: "set", href: "https://en.wikipedia.org/wiki/Set_(mathematics)" },
      { kind: "text", value: " x" },
    ]);
  });

  it("keeps mailto links", () => {
    expect(parseInlineSegments("[mail](mailto:a@example.com)")[0]).toEqual({
      kind: "link",
      text: "mail",
      href: "mailto:a@example.com",
    });
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "file:///x", "/relative"])(
    "shows an unsafe link as plain text: %s",
    (href) => {
      expect(parseInlineSegments(`[x](${href})`)).toEqual([{ kind: "link", text: "x", href: null }]);
    },
  );

  it("does not read an image as a link", () => {
    expect(parseInlineSegments("![alt](https://cdn.example.com/a.png)").some((s) => s.kind === "link")).toBe(false);
  });

  it("reads a link inside a deletion, keeping the hint", () => {
    const [text, cloze] = parseInlineSegments("By {{c1::[Ada](https://example.com/ada)::who}}");
    expect(text).toEqual({ kind: "text", value: "By " });
    expect(cloze).toEqual({
      kind: "cloze",
      ord: 1,
      answer: "Ada",
      hint: "who",
      parts: [{ kind: "link", text: "Ada", href: "https://example.com/ada" }],
    });
  });

  it("lists a linked answer by its text, never its address", () => {
    expect(clozeAnswers("{{c1::[Ada](https://example.com/ada)}} and {{c2::Babbage}}")).toEqual([
      { ord: 1, answer: "Ada" },
      { ord: 2, answer: "Babbage" },
    ]);
  });

  it("reads links inside bold", () => {
    expect(parseInlineSegments("**[a](https://example.com)**")).toEqual([
      { kind: "bold", parts: [{ kind: "link", text: "a", href: "https://example.com" }] },
    ]);
  });

  it("still reads clozes, bold and formulas as before", () => {
    const segments = parseInlineSegments("{{c2::ATP::energy}} is **key** at $x^2$");
    expect(segments.map((s) => s.kind)).toEqual(["cloze", "text", "bold", "text", "math"]);
    expect(plainInlineText(segments)).toBe("ATP is key at $x^2$");
  });
});
