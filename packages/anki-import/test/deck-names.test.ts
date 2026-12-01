import { describe, expect, it } from "vitest";

import { ankiDeckName } from "../../apkg/src/importer.js";

describe("ankiDeckName", () => {
  it("shows a child deck from Anki's newer schema as Parent::Child", () => {
    expect(ankiDeckName("AnKing\u001fInstructions")).toBe("AnKing::Instructions");
    expect(ankiDeckName("A\u001fB\u001fC")).toBe("A::B::C");
  });

  it("leaves a top-level name alone", () => {
    expect(ankiDeckName("AnKing")).toBe("AnKing");
  });
});
