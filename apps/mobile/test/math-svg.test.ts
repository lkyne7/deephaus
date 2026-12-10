import { describe, expect, it } from "vitest";
import { formulaInClozeMode } from "../lib/cloze-segments";
import { splitMathBlocks, texToSvg } from "../lib/math-svg";

describe("texToSvg", () => {
  it("renders a fraction as SVG sized in em with depth below the baseline", () => {
    const svg = texToSvg("\\frac{a}{b}");
    expect(svg).not.toBeNull();
    expect(svg!.xml.startsWith("<svg")).toBe(true);
    expect(svg!.xml).toContain("currentColor");
    const root = svg!.xml.slice(0, svg!.xml.indexOf(">") + 1);
    expect(root).not.toMatch(/ width=| height=| style=/);
    expect(svg!.width).toBeGreaterThan(0.5);
    expect(svg!.height).toBeGreaterThan(svg!.depth);
    expect(svg!.depth).toBeGreaterThan(0);
  });

  it("draws chemical formulas and equations", () => {
    for (const formula of ["\\ce{H2SO4}", "\\ce{N2(g) + 3H2(g) <=> 2NH3(g)}", "\\ce{Fe^3+}", "\\pu{92 kJ mol-1}"]) {
      const svg = texToSvg(formula);
      expect(svg, formula).not.toBeNull();
      // An unknown macro is drawn as its own name in red.
      expect(svg!.xml, formula).not.toContain("red");
    }
    // H2O is three glyphs, not the eight of "\ce{H2O}" spelled out.
    expect(texToSvg("\\ce{H2O}")!.width).toBeLessThan(3);
  });

  it("draws a blank set inside a chemical equation", () => {
    // What formulaInClozeMode hands over for a hidden reagent, product or term.
    for (const formula of [
      "\\ce{CH3CH2Br ->[\\text{[...]}] CH3CH2CN}",
      "\\ce{CH3CHO + HCN -> \\text{[...]}}",
      "\\ce{N2 + 3H2 <=> 2\\text{[product]}}",
      "\\Delta G = \\Delta H - \\text{[...]}",
    ]) {
      const svg = texToSvg(formula);
      expect(svg, formula).not.toBeNull();
      expect(svg!.xml, formula).not.toContain("red");
      expect(svg!.xml, formula).not.toContain("merror");
    }
  });

  it("draws a blank's hint as it is written, with no backslashes added", () => {
    const glyphs = (formula: string) =>
      [...texToSvg(formula)!.xml.matchAll(/data-c="([0-9A-F]+)"/g)]
        .map((match) => String.fromCodePoint(Number.parseInt(match[1]!, 16)))
        .join("");
    for (const hint of ["5% yield", "a_b & #1", "x^2 ~ y", "$5 {set}", "a\\b"]) {
      const formula = formulaInClozeMode(`k = {{c1::7::${hint}}}`, { mode: "hidden", activeClozeOrd: 1 });
      expect(glyphs(formula), hint).toContain(`[${hint}]`);
    }
  });

  it("caches by formula and display mode", () => {
    expect(texToSvg("x^2")).toBe(texToSvg("x^2"));
    expect(texToSvg("x^2", true)).not.toBe(texToSvg("x^2", false));
  });
});

describe("splitMathBlocks", () => {
  it("lifts display formulas out of surrounding text", () => {
    expect(splitMathBlocks("Before\n$$\nE = mc^2\n$$\n\nAfter $x$")).toEqual([
      { type: "text", value: "Before\n" },
      { type: "math", formula: "E = mc^2" },
      { type: "text", value: "\n\nAfter $x$" },
    ]);
  });

  it("leaves text without display formulas alone", () => {
    expect(splitMathBlocks("Costs $5 and $x$")).toEqual([{ type: "text", value: "Costs $5 and $x$" }]);
  });
});
