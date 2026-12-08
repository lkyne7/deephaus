import { describe, expect, it } from "vitest";
import { decodeEntitiesInMath, normalizeClozeText, parseCardsResponse } from "../../packages/llm/src/generate";
import { ensureClozeHints, stripClozeHints, stripClozeMarkup } from "../../packages/shared/src/cloze-hint";
import { parseGenerationSettings } from "../../packages/shared/src/index";

// Cards from the 2026-12-08 multi-subject test whose formulas were broken by
// cloze clean-up: the "missing brace" repair doubled the first `}` inside a
// deletion, so `\frac{dy}{dx}` became `\frac{dy}}{dx}`.
const FORMULA_CLOZES = [
  "Differentiating $y^2$ gives $2y$ times {{c1::$\\frac{dy}{dx}$}}.",
  "The quotient rule gives $\\left(\\frac{f}{g}\\right)'={{c1::\\frac{f'g-fg'}{g^2}}}$.",
  "Maximum power transfer needs $R_L = $ {{c1::$R_{th}$}}.",
  "Doubling the sample size cuts the standard error by a factor of {{c1::$\\sqrt{2}$}}.",
  "The E1 rate law is {{c1::$k[\\mathrm{RX}]$}}.",
  "The radius is ${{c1::r=\\frac{mv}{qB}}}$ and the angular frequency ${{c2::\\omega=\\frac{qB}{m}}}$.",
];

const clozeCard = (clozeText: string) =>
  JSON.stringify({
    cards: [{ type: "cloze", front: null, back: null, clozeText, extra: null, sourceQuote: null, tags: [], oneByOne: false }],
  });

describe("formulas inside cloze deletions", () => {
  it("keeps every formula deletion as the model wrote it", () => {
    for (const text of FORMULA_CLOZES) expect(normalizeClozeText(text)).toBe(text);
  });

  it("still repairs a simple deletion missing a brace", () => {
    expect(normalizeClozeText("The {{c1:mitochondria} makes ATP")).toBe("The {{c1::mitochondria}} makes ATP");
  });

  it("passes formula clozes through generation unchanged, with or without hints", () => {
    const settings = parseGenerationSettings({ cardTypes: ["cloze"] });
    for (const text of FORMULA_CLOZES) {
      expect(parseCardsResponse(clozeCard(text), settings).cards[0]?.clozeText).toBe(text);
    }
    const hinted = parseGenerationSettings({ cardTypes: ["cloze"], clozeHints: true });
    expect(parseCardsResponse(clozeCard(FORMULA_CLOZES[0]!), hinted).cards[0]?.clozeText).toBe(
      "Differentiating $y^2$ gives $2y$ times {{c1::$\\frac{dy}{dx}$::...}}.",
    );
  });

  it("adds, strips and unwraps hints around the whole formula", () => {
    expect(ensureClozeHints("$I = {{c1::\\frac{bh^3}{12}}}$")).toBe("$I = {{c1::\\frac{bh^3}{12}::...}}$");
    expect(stripClozeHints("$I = {{c1::\\frac{bh^3}{12}::area}}$")).toBe("$I = {{c1::\\frac{bh^3}{12}}}$");
    expect(stripClozeMarkup("$I = {{c1::\\frac{bh^3}{12}::area}}$ and {{c2::E}}")).toBe("$I = \\frac{bh^3}{12}$ and E");
    // Plain deletions behave as before.
    expect(stripClozeHints("{{c1::Paris::city}} and {{c2::Rome}}")).toBe("{{c1::Paris}} and {{c2::Rome}}");
    expect(ensureClozeHints("{{c1::Paris}} and {{c2::Rome::city}}")).toBe("{{c1::Paris::...}} and {{c2::Rome::city}}");
  });

  it("unescapes comparison signs inside maths only", () => {
    expect(decodeEntitiesInMath("If $f''(c)&gt;0$ and $Q &lt; K$, use AT&amp;T")).toBe("If $f''(c)>0$ and $Q < K$, use AT&amp;T");
    const settings = parseGenerationSettings({ cardTypes: ["basic"] });
    const parsed = parseCardsResponse(
      JSON.stringify({
        cards: [{ type: "basic", front: "Which way does it shift when $Q &lt; K$?", back: "Forward", clozeText: null, extra: null, sourceQuote: null, tags: [], oneByOne: false }],
      }),
      settings,
    );
    expect(parsed.cards[0]?.front).toBe("Which way does it shift when $Q < K$?");
  });

  it("drops a card with garbled control characters", () => {
    const settings = parseGenerationSettings({ cardTypes: ["basic"] });
    const card = (back: string) => ({ type: "basic", front: "What is the RC time constant?", back, clozeText: null, extra: null, sourceQuote: null, tags: [], oneByOne: false });
    const parsed = parseCardsResponse(JSON.stringify({ cards: [card("$\u001b[?]$"), card("$\\tau = RC$")] }), settings);
    expect(parsed.cards.map((c) => c.back)).toEqual(["$\\tau = RC$"]);
    expect(parsed.rejected).toBe(1);
  });
});
