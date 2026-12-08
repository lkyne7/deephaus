import { describe, expect, it } from "vitest";
import {
  markdownToRichTextJson,
  richTextToHtmlWithClozeMode,
  richTextToMarkdown,
  richTextToPlainTextWithClozeMode,
} from "../index.js";

/** Stored text after it is loaded into the editor and saved again, `saves` times. */
function resave(markdown: string, saves = 3): string {
  let text = markdown;
  for (let i = 0; i < saves; i += 1) text = richTextToMarkdown(markdownToRichTextJson(text));
  return text;
}

function rendered(markdown: string, mode: "hidden" | "revealed" | "none", ord?: number): string {
  return richTextToHtmlWithClozeMode(markdownToRichTextJson(markdown), mode, ord);
}

describe("cloze deletions and LaTeX together", () => {
  // A loop, not it.each: a `$5` in a title would be read as a placeholder.
  [
    "The $E = {{c1::mc^2}}$ rule",
    "$$\nx = {{c1::5}}\n$$",
    "{{c1::$x^2$}} is a square",
    "{{c1::$\\frac{1}{x^{2}}$}} falls off",
    "{{c1::$a_1 + b_1$}} and {{c2::$c_2$::a sum}}",
    "{{c1::about $x^2$ wide}} and $y = {{c2::2}}x$",
    "{{c1::\\frac{a}{b}}} outside math",
    "{{c1::outer {{c2::inner}} tail}}",
    "costs $5 and {{c1::$10}}",
    "{{c1::$5}} or {{c2::$10}}",
    "{{c1::std::vector}} keeps its hint",
  ].forEach((stored, index) => {
    it(`saves back exactly what was stored (${index + 1})`, () => {
      expect(resave(stored)).toBe(stored);
    });
  });

  it("never lets a placeholder reach the editor, the page or stored text", () => {
    for (const stored of [
      "The $E = {{c1::mc^2}}$ rule",
      "$$\nx = {{c1::5}}\n$$",
      "{{c1::$x^2$}}",
      "`{{c1::$x$}}` and ![alt $x$](https://cdn.example.com/a.png)",
      "```\n$x$ {{c1::y}}\n```",
    ]) {
      const json = markdownToRichTextJson(stored);
      expect(JSON.stringify(json)).not.toContain("DHPROTECTEDTOKEN");
      expect(richTextToMarkdown(json)).not.toContain("DHPROTECTEDTOKEN");
      expect(richTextToHtmlWithClozeMode(json, "hidden", 1)).not.toContain("DHPROTECTEDTOKEN");
    }
  });

  it("blanks a deletion written inside a formula, and shows it on the answer side", () => {
    const stored = "The $E = {{c1::mc^2}}$ rule";
    const json = markdownToRichTextJson(stored);
    expect(json.content?.[0]?.content?.[1]).toMatchObject({
      type: "latexInline",
      attrs: { formula: "E = {{c1::mc^2}}" },
    });

    const hidden = rendered(stored, "hidden", 1);
    expect(hidden).toContain('data-latex-formula="E = \\text{[...]}"');
    expect(hidden).toContain("katex");
    expect(richTextToPlainTextWithClozeMode(json, "hidden", 1)).toBe("The $E = [...]$ rule");

    // Another card of the same note, and the answer side, show the formula whole.
    expect(richTextToPlainTextWithClozeMode(json, "hidden", 2)).toBe("The $E = mc^2$ rule");
    expect(richTextToPlainTextWithClozeMode(json, "revealed", 1)).toBe("The $E = mc^2$ rule");
    // The markup stays in the formula's source attribute only; what is drawn has none.
    const drawn = (html: string) => html.replace(/data-latex-formula="[^"]*"/g, "");
    expect(drawn(rendered(stored, "revealed", 1))).not.toContain("c1");
    expect(drawn(rendered(stored, "none"))).not.toContain("c1");
    expect(rendered(stored, "none")).toContain("katex");
  });

  it("uses a deletion's hint for its blank inside a formula", () => {
    const json = markdownToRichTextJson("$x = {{c1::5::a_number}}$");
    expect(richTextToPlainTextWithClozeMode(json, "hidden")).toBe("$x = [a_number]$");
    expect(richTextToHtmlWithClozeMode(json, "hidden")).toContain("\\text{[a\\_number]}");
  });

  it("renders a formula inside a deletion, and hides it with the deletion", () => {
    const stored = "{{c1::$x^2$}} is a square";
    const json = markdownToRichTextJson(stored);
    expect(json.content?.[0]?.content?.[0]).toMatchObject({
      type: "latexInline",
      attrs: { formula: "x^2" },
      marks: [{ type: "cloze", attrs: { id: "c1" } }],
    });

    const revealed = rendered(stored, "revealed", 1);
    expect(revealed).toContain("katex");
    expect(revealed).not.toContain("$x^2$");

    const hidden = rendered(stored, "hidden", 1);
    expect(hidden).toContain("[...]");
    expect(hidden).not.toContain("katex");
    expect(hidden).not.toContain("x^2");
    expect(richTextToPlainTextWithClozeMode(json, "hidden", 1)).toBe("[...] is a square");
    // Text and a formula in one deletion make one blank.
    expect(
      richTextToPlainTextWithClozeMode(markdownToRichTextJson("{{c1::about $x^2$ wide}}"), "hidden", 1),
    ).toBe("[...]");
  });

  it("ends a deletion at its own braces, not at a formula's", () => {
    const stored = "{{c1::$\\frac{1}{x^{2}}$}} falls off";
    const hidden = rendered(stored, "hidden", 1);
    expect(hidden).toContain("[...]</span> falls off");
    expect(hidden).not.toContain("}}");
    expect(richTextToPlainTextWithClozeMode(markdownToRichTextJson("{{c1::set {1,2}}} done"), "revealed")).toBe(
      "set {1,2} done",
    );
  });

  it("still reads two prices as text, not as a formula", () => {
    const json = markdownToRichTextJson("costs $5 and {{c1::$10}}");
    expect(JSON.stringify(json)).not.toContain("latexInline");
    expect(richTextToPlainTextWithClozeMode(json, "hidden", 1)).toBe("costs $5 and [...]");
  });
});

describe("cloze deletions and code", () => {
  it("keeps a deletion written inside a code span", () => {
    const stored = "Use `git {{c1::rebase}}` now";
    const json = markdownToRichTextJson(stored);
    const marks = (json.content?.[0]?.content ?? []).map((node) =>
      (node.marks ?? []).map((mark) => mark.type).sort().join("+"),
    );
    expect(marks).toEqual(["", "code", "cloze+code", ""]);
    expect(resave(stored)).toBe(stored);

    const hidden = rendered(stored, "hidden", 1);
    expect(hidden).toContain("[...]");
    expect(hidden).not.toContain("rebase");
    expect(rendered(stored, "revealed", 1)).toContain("rebase");
  });

  it("keeps a deletion that is code throughout", () => {
    const stored = "{{c1::`code`}} runs";
    expect(resave(stored)).toBe(stored);
    expect(rendered(stored, "hidden", 1)).not.toContain("code");
    // The same card written the other way round settles on that form.
    expect(resave("`{{c1::code}}` runs")).toBe(stored);
  });

  it("keeps the answer of a deletion in code as written", () => {
    const stored = "`a {{c1::*b* & $c$}} d`";
    expect(resave(stored)).toBe(stored);
    expect(richTextToPlainTextWithClozeMode(markdownToRichTextJson(stored), "revealed")).toBe("a *b* & $c$ d");
  });

  it("leaves a formula in a code span as text", () => {
    const stored = "`echo $HOME and $PATH`";
    expect(resave(stored)).toBe(stored);
    expect(JSON.stringify(markdownToRichTextJson(stored))).not.toContain("latexInline");
  });

  it("leaves a deletion in a fenced block as the text that was written", () => {
    const json = markdownToRichTextJson("```js\nconst x = {{c1::5}};\n```");
    const block = json.content?.[0];
    expect(block?.type).toBe("codeBlock");
    expect(block?.content?.[0]?.text).toContain("const x = {{c1::5}};");
    expect(richTextToMarkdown(json)).toContain("const x = {{c1::5}};");
  });
});

describe("dollar amounts beside formulas", () => {
  const formulas = (markdown: string) =>
    JSON.stringify(markdownToRichTextJson(markdown)).match(/"latexInline"/g)?.length ?? 0;
  const text = (markdown: string) => richTextToPlainTextWithClozeMode(markdownToRichTextJson(markdown), "none");

  it("reads two prices in one sentence as prices", () => {
    const stored = "Rent is $12,000 a year and insurance $5,000.";
    expect(formulas(stored)).toBe(0);
    expect(text(stored)).toBe(stored);
    expect(resave(stored)).toBe(stored);
  });

  it("keeps a formula that follows prices", () => {
    const stored = "The price rose from $10 to $15, so $\\Delta P = 5$.";
    expect(formulas(stored)).toBe(1);
    expect(JSON.stringify(markdownToRichTextJson(stored))).toContain('"formula":"\\\\Delta P = 5"');
    expect(resave(stored)).toBe(stored);
  });

  it("still reads formulas that start with a digit", () => {
    for (const stored of ["$5$ apples", "$3 \\times 10^8$ m/s", "$2x + 3 = 7$", "$10^{-3}$ and $10^{-6}$"]) {
      expect(formulas(stored)).toBeGreaterThan(0);
      expect(resave(stored)).toBe(stored);
    }
  });

  it("treats \\$ as a dollar sign, also inside a deletion", () => {
    expect(formulas("Rent is \\$12,000 and insurance \\$5,000.")).toBe(0);
    expect(text("Rent is \\$12,000 and insurance \\$5,000.")).toBe("Rent is $12,000 and insurance $5,000.");
    expect(rendered("NPV is {{c1::\\$2,276.48}}", "revealed", 1)).toContain(">$2,276.48<");
    expect(rendered("NPV is {{c1::\\$2,276.48}}", "revealed", 1)).not.toContain("\\$");
  });
});
