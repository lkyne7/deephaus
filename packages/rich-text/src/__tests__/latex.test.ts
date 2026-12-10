import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCardEditorExtensions,
  markdownToRichTextJson,
  richTextToHtml,
  richTextToHtmlWithClozeMode,
} from "../index.js";

function typeThroughInputRules(editor: Editor, text: string): void {
  for (const character of text) {
    const { from, to } = editor.state.selection;
    const handled =
      editor.view.someProp("handleTextInput", (handler) =>
        handler(
          editor.view,
          from,
          to,
          character,
          () => editor.state.tr.insertText(character, from, to),
        ),
      ) ?? false;
    if (!handled) {
      editor.view.dispatch(editor.state.tr.insertText(character, from, to));
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LaTeX HTML rendering", () => {
  it("renders KaTeX markup in html output", () => {
    const json = markdownToRichTextJson("Energy $E=mc^2$ here");
    const html = richTextToHtml(json);
    expect(html).toContain("katex");
    expect(html).not.toContain("&lt;span class=\"katex");
  });

  it("renders block KaTeX", () => {
    const json = markdownToRichTextJson("$$\n\\frac{a}{b}\n$$");
    const html = richTextToHtml(json);
    expect(html).toContain("katex");
  });

  it("keeps a block equation when typing continues after it", () => {
    const editor = new Editor({
      extensions: getCardEditorExtensions(),
      content: "<p></p>",
    });

    typeThroughInputRules(editor, "$$x^2$$ after");

    const json = editor.getJSON();
    expect(json.content?.some((node) => node.type === "latexBlock")).toBe(true);
    expect(json.content?.at(-1)?.type).toBe("paragraph");
    expect(json.content?.at(-1)?.content?.[0]?.text).toBe(" after");
    editor.destroy();
  });

  it("decodes escaped operators in the server-side renderer", () => {
    vi.stubGlobal("DOMParser", undefined);
    const html = richTextToHtml({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "latexInline",
              attrs: { formula: "x < y \\& y > 0" },
            },
          ],
        },
      ],
    });

    expect(html).toContain("katex");
    expect(html).not.toContain("katex-error");
  });
});

describe("drawn parts of a formula", () => {
  it.each([
    ["\\ce{CH3CHO + HCN -> CH3CH(OH)CN}", "a reaction arrow"],
    ["\\ce{N2 + 3H2 <=> 2NH3}", "an equilibrium arrow"],
    ["\\ce{A ->[H2SO4][heat] B}", "an arrow with conditions"],
    ["\\sqrt{2}", "a square-root sign"],
    ["\\vec{F}", "a vector arrow"],
    ["\\overbrace{a+b}", "a brace"],
  ])("keeps the strokes of %s (%s) on a read-only card", (formula) => {
    const html = richTextToHtml(markdownToRichTextJson("$" + formula + "$"));
    expect(html).toMatch(/<svg [^>]*viewBox=/);
    expect(html).toMatch(/<path d="[^"]+"><\/path>/);
  });
});

describe("chemistry notation (mhchem)", () => {
  const formulas = [
    "\\ce{H2SO4}",
    "\\ce{Fe^3+}",
    "\\ce{SO4^2-}",
    "\\ce{N2(g) + 3H2(g) <=> 2NH3(g)}",
    "\\ce{CH3CH2Br + NaCN ->[DMSO] CH3CH2CN + NaBr}",
    "\\ce{^{14}_{6}C}",
    "\\ce{Zn(s) + Cu^2+(aq) -> Zn^2+(aq) + Cu(s)}",
    "\\ce{CaCO3 v}",
    "\\Delta H^\\circ = \\pu{-92 kJ mol-1}",
    "K_c = \\frac{[\\ce{NH3}]^2}{[\\ce{N2}][\\ce{H2}]^3}",
  ];

  it.each(formulas)("draws %s", (formula) => {
    const html = richTextToHtml(markdownToRichTextJson("A $" + formula + "$ B"));
    expect(html).toContain("katex");
    expect(html).not.toContain("katex-error");
    // An unknown macro is drawn as its own name in red.
    expect(html).not.toMatch(/color:\s*#cc0000/i);
  });

  it("draws upright element symbols with subscripts", () => {
    const html = richTextToHtml(markdownToRichTextJson("$\\ce{H2O}$"));
    expect(html).toContain("mathrm");
    expect(html).toContain("vlist");
  });

  it.each([
    "$\\ce{CH3CH2Br ->[{{c1::NaCN}}] CH3CH2CN}$",
    "$\\ce{CH3CHO + HCN -> {{c1::CH3CH(OH)CN}}}$",
    "$\\Delta G = \\Delta H - {{c1::T\\Delta S}}$",
    "The catalyst is {{c1::$\\ce{AlCl3}$}}.",
  ])("draws a blank for the deletion in %s while it is asked", (card) => {
    const hidden = richTextToHtmlWithClozeMode(markdownToRichTextJson(card), "hidden", 1);
    expect(hidden).not.toContain("katex-error");
    expect(hidden).not.toMatch(/color:\s*#cc0000/i);
    const drawn = hidden.replace(/data-[a-z-]+="[^"]*"/g, "");
    expect(drawn).not.toContain("c1::");
    expect(drawn).not.toMatch(/NaCN|CH\(OH\)CN|AlCl/);
    const revealed = richTextToHtmlWithClozeMode(markdownToRichTextJson(card), "revealed", 1);
    expect(revealed).not.toContain("katex-error");
  });

  it("shows the answer of a deletion written inside a chemical equation", () => {
    const html = richTextToHtml(markdownToRichTextJson("$\\ce{N2 + 3H2 <=> 2{{c1::NH3}}}$"));
    expect(html).not.toContain("katex-error");
    // The formula's source stays in the attribute; the drawing has no markup in it.
    const drawn = html.slice(html.indexOf('class="katex"'));
    expect(drawn).not.toContain("c1::");
    expect(drawn).toContain("NH");
  });
});
