import { describe, expect, it, vi } from "vitest";
import { parseCardsResponse } from "@deephaus/llm";
import { parseCardContent, parseGenerationSettings } from "@deephaus/shared";
import { drawCardStructures, hasStructureMarker, structureImageHtml } from "../cards";
import { drawScheme, layoutStructure } from "../draw";
import { labelRuns, parseScheme } from "../scheme";

const PNG = [0x89, 0x50, 0x4e, 0x47];
const store = () => vi.fn(async (png: Uint8Array) => `https://example.supabase.co/storage/v1/object/public/card-media/u/structures/${png.length}.png`);
const FIELDS = ["front", "back", "cloze_text", "extra"] as const;

describe("reading a structure marker", () => {
  it("reads one compound and its name", () => {
    expect(parseScheme("CC(Br)C | 2-bromopropane")).toEqual({ left: [{ kind: "structure", smiles: "CC(Br)C" }], right: [], name: "2-bromopropane" });
  });

  it("reads a reaction with quoted reagents, conditions and a blank", () => {
    expect(parseScheme('CC=C + "HBr" ->[room temp.] ? | propene with HBr')).toEqual({
      left: [{ kind: "structure", smiles: "CC=C" }, { kind: "text", text: "HBr" }],
      arrow: { kind: "forward", above: "room temp.", below: undefined },
      right: [{ kind: "blank" }],
      name: "propene with HBr",
    });
    const reversible = parseScheme("CC(=O)O + CCO <=>[conc. H2SO4][heat] CCOC(C)=O");
    expect(reversible?.arrow).toEqual({ kind: "equilibrium", above: "conc. H2SO4", below: "heat" });
  });

  it("keeps charges and brackets that belong to the SMILES", () => {
    expect(parseScheme("CC(C)(C)[O-].[K+]")?.left).toEqual([{ kind: "structure", smiles: "CC(C)(C)[O-].[K+]" }]);
    const text = "Base: [[structure: CC(C)(C)[O-]]] then more.";
    expect(hasStructureMarker(text)).toBe(true);
    expect([...text.matchAll(/\[\[\s*structure\s*:\s*([^\n]*?)\]\](?!\])/gi)][0]?.[1]).toBe("CC(C)(C)[O-]");
  });

  it("refuses what isn't a scheme", () => {
    expect(parseScheme("")).toBeNull();
    expect(parseScheme("two words")).toBeNull();
    expect(parseScheme("->[heat] CCO")).toBeNull();
  });

  it("sets a reagent formula in type", () => {
    expect(labelRuns("conc. H2SO4, heat")).toEqual([
      { text: "conc. H", shift: "none" },
      { text: "2", shift: "sub" },
      { text: "SO", shift: "none" },
      { text: "4", shift: "sub" },
      { text: ", heat", shift: "none" },
    ]);
    expect(labelRuns("H3O+")).toEqual([{ text: "H", shift: "none" }, { text: "3", shift: "sub" }, { text: "O", shift: "none" }, { text: "+", shift: "super" }]);
    expect(labelRuns("60 atm, 300 °C")).toEqual([{ text: "60 atm, 300 °C", shift: "none" }]);
  });
});

describe("drawing", () => {
  it("lays out a molecule with a wedge and a label", () => {
    const structure = layoutStructure("C[C@H](Br)CC");
    expect(structure.lines.length).toBeGreaterThan(3);
    expect(structure.labels.map((label) => label.text)).toContain("Br");
    expect(structure.width).toBeGreaterThan(40);
  });

  it("draws a PNG sized for the card", () => {
    const small = drawScheme(parseScheme("CC(Br)C")!);
    expect([...small.png.slice(0, 4)]).toEqual(PNG);
    expect(small.displayWidth).toBeLessThan(40);
    const wide = drawScheme(parseScheme('CC(=O)Oc1ccccc1C(=O)O ->[H2O, H+, heat] OC(=O)c1ccccc1O + CC(=O)O')!);
    expect(wide.displayWidth).toBe(100);
    expect(wide.aspectRatio).toBeGreaterThan(2);
    expect(wide.png.length).toBeLessThan(400_000);
  });

  it("writes a reagent typed without its quotes instead of failing", () => {
    expect(() => drawScheme(parseScheme("c1ccccc1 + Br2 ->[FeBr3] Brc1ccccc1 + HBr")!)).not.toThrow();
  });

  it("refuses SMILES it can't read, and schemes with nothing to draw", () => {
    expect(() => drawScheme(parseScheme("C1CC(=O")!)).toThrow();
    expect(() => drawScheme(parseScheme('"HBr" -> "NaBr"')!)).toThrow();
  });
});

describe("structures on cards", () => {
  it("swaps a marker for a stored picture the apps can read", async () => {
    const save = store();
    const [card] = await drawCardStructures(
      [{ front: 'What is the major product?\n\n[[structure: CC=C + "HBr" -> ? | propene with HBr]]', back: "2-Bromopropane.\n\n[[structure: CC(Br)C | 2-bromopropane]]", cloze_text: null, extra: null }],
      FIELDS,
      save,
    );
    expect(save).toHaveBeenCalledTimes(2);
    expect(card!.front).not.toContain("[[");
    const segments = parseCardContent(card!.back!);
    expect(segments[0]!.type).toBe("text");
    expect(JSON.stringify(segments[0])).toContain("2-Bromopropane.");
    const image = segments.find((segment) => segment.type === "image");
    expect(image).toMatchObject({ type: "image", alt: "2-bromopropane" });
    expect((image as { displayWidth: number }).displayWidth).toBeLessThan(40);
    expect((image as { aspectRatio?: number }).aspectRatio).toBeGreaterThan(0.5);
  });

  it("drops the line break a writer left beside the marker", async () => {
    const [card] = await drawCardStructures([{ front: "Q?", back: "2-Bromopropane.<br>\n\n[[structure: CC(Br)C | 2-bromopropane]]<br>Made by addition.", cloze_text: null, extra: null }], FIELDS, store());
    expect(card!.back).toMatch(/^2-Bromopropane\.\n\n<img [^>]+>\n\nMade by addition\.$/);
  });

  it("stores a structure once however many cards show it", async () => {
    const save = store();
    await drawCardStructures(
      [
        { front: "[[structure: CC(Br)C | 2-bromopropane]] A?", back: "x", cloze_text: null, extra: null },
        { front: "[[structure:  CC(Br)C | 2-bromopropane]] B?", back: "[[structure: CC(Br)C | 2-bromopropane]]", cloze_text: null, extra: null },
      ],
      FIELDS,
      save,
    );
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps the name when the marker sits in a cloze blank or can't be drawn", async () => {
    const save = store();
    const [cloze, broken, unnamed] = await drawCardStructures(
      [
        { front: null, back: null, cloze_text: "Propene and HBr give {{c1::[[structure: CC(Br)C | 2-bromopropane]]}}.", extra: "[[structure: CC(Br)C | 2-bromopropane]]" },
        { front: "Name [[structure: C1CC(=O | cyclopropanone]].", back: "x", cloze_text: null, extra: null },
        { front: "Draw it. [[structure: C1CC(=O]]", back: "x", cloze_text: null, extra: null },
      ],
      FIELDS,
      save,
    );
    expect(cloze!.cloze_text).toBe("Propene and HBr give {{c1::2-bromopropane}}.");
    expect(cloze!.extra).toContain("<img ");
    expect(broken!.front).toBe("Name cyclopropanone.");
    expect(unnamed!.front).toBe("Draw it.");
  });

  it("keeps the card when storage fails", async () => {
    const [card] = await drawCardStructures(
      [{ front: "Q [[structure: CCO | ethanol]]", back: "A", cloze_text: null, extra: null }],
      FIELDS,
      async () => {
        throw new Error("storage is down");
      },
    );
    expect(card!.front).toBe("Q ethanol");
  });

  it("leaves cards without markers untouched", async () => {
    const save = store();
    const cards = [{ front: "What is $\\ce{H2O}$? [[not a marker]]", back: "Water", cloze_text: null, extra: null }];
    expect((await drawCardStructures(cards, FIELDS, save))[0]).toBe(cards[0]);
    expect(save).not.toHaveBeenCalled();
  });

  it("writes picture markup the card reader accepts", () => {
    const html = structureImageHtml("https://x.supabase.co/storage/v1/object/public/card-media/u/structures/a.png", 'the "product"', { displayWidth: 67, aspectRatio: 4.2 });
    expect(parseCardContent(html)).toEqual([expect.objectContaining({ type: "image", alt: 'the "product"', displayWidth: 67, aspectRatio: 4.2 })]);
  });
});

describe("markers through card clean-up", () => {
  it("survives the checks a generated card goes through", () => {
    const settings = parseGenerationSettings({ cardTypes: ["basic", "cloze"] });
    const raw = JSON.stringify({
      cards: [
        { type: "basic", front: 'What is the major product?\n\n[[structure: CC=C + "HBr" ->[room temp.] ? | propene with HBr]]', back: "2-Bromopropane.\n\n[[structure: CC(Br)C | 2-bromopropane]]", clozeText: null, extra: null, tags: [], sourceQuote: null, oneByOne: null },
        { type: "cloze", front: null, back: null, clozeText: "SN2 at a stereocentre gives {{c1::inversion}}.\n\n[[structure: C[C@H](Br)CC + \"NaI\" -> ? | (S)-2-bromobutane with iodide]]", extra: "[[structure: C[C@@H](I)CC | (R)-2-iodobutane]]", tags: [], sourceQuote: null, oneByOne: null },
      ],
    });
    const { cards } = parseCardsResponse(raw, settings);
    expect(cards).toHaveLength(2);
    expect(cards[0]!.front).toContain('[[structure: CC=C + "HBr" ->[room temp.] ? | propene with HBr]]');
    expect(cards[1]!.clozeText).toContain("[[structure: C[C@H](Br)CC");
    expect(cards[1]!.extra).toBe("[[structure: C[C@@H](I)CC | (R)-2-iodobutane]]");
  });
});
