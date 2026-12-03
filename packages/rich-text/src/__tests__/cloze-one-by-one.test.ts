import { describe, expect, it } from "vitest";
import { markdownToRichText } from "../index.js";
import { countClozeSteps, richTextToHtmlWithClozeMode } from "../serialize/html.js";

const LIST =
  "Causes of pancreatitis: {{c1::gallstones}}, {{c1::ethanol}}, {{c2::trauma}} and {{c1::<u>**S**</u>teroids}}";

function html(text: string, revealed: number, ord = 1) {
  return richTextToHtmlWithClozeMode(markdownToRichText(text).json, "hidden", ord, { revealed });
}

/** The asked deletions as rendered: answer text when shown, "_" for a blank, "_>" for the next one. */
function shape(markup: string): string[] {
  const out: string[] = [];
  const pattern = /<span([^>]*data-cloze-id[^>]*)>([\s\S]*?)<\/span>/g;
  for (const match of markup.matchAll(pattern)) {
    const attrs = match[1]!;
    const text = match[2]!.replace(/<[^>]+>/g, "");
    if (attrs.includes("data-cloze-revealed")) out.push(text);
    else out.push(attrs.includes("data-cloze-next") ? "_>" : "_");
  }
  return out;
}

describe("one-by-one cloze steps", () => {
  it("counts each asked deletion once, in reading order", () => {
    expect(countClozeSteps(markdownToRichText(LIST).json, 1)).toBe(3);
    expect(countClozeSteps(markdownToRichText(LIST).json, 2)).toBe(1);
  });

  it("shows the first deletions and marks the next blank", () => {
    expect(shape(html(LIST, 0))).toEqual(["_>", "_", "_"]);
    expect(shape(html(LIST, 1))).toEqual(["gallstones", "_>", "_"]);
    expect(shape(html(LIST, 2))).toEqual(["gallstones", "ethanol", "_>"]);
  });

  it("keeps a styled deletion as one step, with its styling once shown", () => {
    const shown = html(LIST, 3);
    expect(shape(shown)).toEqual(["gallstones", "ethanol", "Steroids"]);
    expect(shown).toContain("<strong><u>S</u></strong>teroids");
    // The other number reads as plain text.
    expect(shown).toContain("trauma");
    expect(shown).not.toMatch(/data-cloze-id="c2"/);
  });

  it("leaves cards without steps as before", () => {
    const plain = richTextToHtmlWithClozeMode(markdownToRichText(LIST).json, "hidden", 1);
    expect(plain).not.toContain("data-cloze-next");
    expect(plain).not.toContain("data-cloze-revealed");
    expect(shape(plain)).toEqual(["_", "_", "_"]);
  });

  it("continues counting from an offset", () => {
    const part = "{{c1::alpha}} and {{c1::beta}}";
    expect(shape(html(part, 3))).toEqual(["alpha", "beta"]);
    const offset = richTextToHtmlWithClozeMode(markdownToRichText(part).json, "hidden", 1, {
      revealed: 3,
      offset: 2,
    });
    expect(shape(offset)).toEqual(["alpha", "_>"]);
  });

  it("steps through deletions written inside a formula", () => {
    const formula = "$E = {{c1::m}}{{c1::c^2}}$";
    const json = markdownToRichText(formula).json;
    expect(countClozeSteps(json, 1)).toBe(2);
  });
});
