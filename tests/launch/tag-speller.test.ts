import { describe, expect, it } from "vitest";
import { createTagSpeller } from "../../packages/shared/src/card-tags";

describe("createTagSpeller", () => {
  it("writes a tag the way the deck mostly does", () => {
    const spell = createTagSpeller(["Ion channels", "Ion Channels", "Ion Channels", "Bio::Cells"]);
    expect(spell(["ion channels", "bio::cells"])).toEqual(["Ion Channels", "Bio::Cells"]);
  });

  it("keeps the first spelling of a new tag for the rest of the run", () => {
    const spell = createTagSpeller([]);
    expect(spell(["Glial Cells"])).toEqual(["Glial Cells"]);
    expect(spell(["Glial cells", "glial cells", "Myelin"])).toEqual(["Glial Cells", "Myelin"]);
  });
});
