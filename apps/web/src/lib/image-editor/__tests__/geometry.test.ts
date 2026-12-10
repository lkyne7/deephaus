import { describe, expect, it } from "vitest";
import {
  changesPicture,
  cropEdit,
  cropPixels,
  drawCrop,
  drawTransform,
  flipEdit,
  moveCrop,
  resizeCrop,
  shapeEdit,
  shapeRatio,
  shownSize,
  turnEdit,
  UNEDITED,
  type CropBox,
  type ImageEdit,
} from "../geometry";

const NATURAL = { width: 400, height: 200 };
const MIN = { width: 0.04, height: 0.08 };

function expectBox(box: CropBox, [x, y, width, height]: [number, number, number, number]) {
  expect(box.x).toBeCloseTo(x, 6);
  expect(box.y).toBeCloseTo(y, 6);
  expect(box.width).toBeCloseTo(width, 6);
  expect(box.height).toBeCloseTo(height, 6);
}

/** Where a pixel of the untouched picture lands on the saved canvas. */
function land(edit: ImageEdit, x: number, y: number) {
  const [a, b, c, d, e, f] = drawTransform(edit, NATURAL);
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

describe("turning and flipping", () => {
  const cropped = cropEdit(UNEDITED, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });

  it("carries the crop round with the picture", () => {
    expectBox(turnEdit(cropped, 1).crop, [0.4, 0.1, 0.4, 0.3]);
    expectBox(turnEdit(turnEdit(cropped, 1), -1).crop, [0.1, 0.2, 0.3, 0.4]);
    expectBox(flipEdit(cropped, "horizontal").crop, [0.6, 0.2, 0.3, 0.4]);
    expectBox(flipEdit(cropped, "vertical").crop, [0.1, 0.4, 0.3, 0.4]);
  });

  it("comes back to the untouched picture", () => {
    const steps: ((edit: ImageEdit) => ImageEdit)[] = [(e) => turnEdit(e, 1), (e) => flipEdit(e, "horizontal"), (e) => flipEdit(e, "vertical")];
    for (const [index, step] of steps.entries()) {
      let edit = UNEDITED;
      for (let i = 0; i < (index === 0 ? 4 : 2); i += 1) {
        edit = step(edit);
        if (i === 0) expect(changesPicture(edit)).toBe(true);
      }
      expect(changesPicture(edit)).toBe(false);
    }
  });

  it("saves exactly the part that is shown, whichever way up it is", () => {
    // Follow one corner of the crop through every order of turns and flips.
    const operations: ((edit: ImageEdit) => ImageEdit)[] = [
      (e) => turnEdit(e, 1),
      (e) => turnEdit(e, -1),
      (e) => flipEdit(e, "horizontal"),
      (e) => flipEdit(e, "vertical"),
    ];
    let edits = [cropped];
    for (let depth = 0; depth < 3; depth += 1) edits = edits.flatMap((edit) => operations.map((operation) => operation(edit)));
    for (const edit of edits) {
      const out = cropPixels(edit.crop, shownSize(NATURAL, edit.turns));
      const a = land(edit, 40, 40);
      const b = land(edit, 160, 120);
      expect([Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)].map((v) => v + 0)).toEqual([0, 0, out.width, out.height]);
    }
  });

  it("turns clockwise and flips what is shown", () => {
    // The picture's top left corner goes to the top right on a right turn.
    expect(land(turnEdit(UNEDITED, 1), 0, 0)).toEqual({ x: 200, y: 0 });
    // Flipping left to right afterwards brings it to the top left.
    const flipped = land(flipEdit(turnEdit(UNEDITED, 1), "horizontal"), 0, 0);
    expect(flipped.x).toBeCloseTo(0);
    expect(flipped.y).toBeCloseTo(0);
  });
});

describe("shapes", () => {
  it("cuts the largest crop of the shape from the middle", () => {
    expectBox(shapeEdit(UNEDITED, "1:1", NATURAL).crop, [0.25, 0, 0.5, 1]);
  });

  it("doesn't shrink the crop as shapes are tried", () => {
    const square = shapeEdit(UNEDITED, "1:1", NATURAL);
    const wide = shapeEdit(square, "16:9", NATURAL);
    expect(wide.crop).toEqual(shapeEdit(UNEDITED, "16:9", NATURAL).crop);
    expectBox(shapeEdit(wide, "original", NATURAL).crop, [0, 0, 1, 1]);
  });

  it("stands a shape on its end for a tall crop, and when turned", () => {
    const tall = cropEdit(UNEDITED, { x: 0, y: 0, width: 0.2, height: 1 });
    const edit = shapeEdit(tall, "4:3", NATURAL);
    expect((edit.crop.width * 400) / (edit.crop.height * 200)).toBeCloseTo(3 / 4);
    const turned = turnEdit(edit, 1);
    const shown = shownSize(NATURAL, turned.turns);
    expect(turned.crop.width / turned.crop.height).toBeCloseTo(shapeRatio("4:3", turned.upright, shown)!);
  });
});

describe("dragging", () => {
  const box = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };

  it("draws in any direction and stays in the picture", () => {
    expectBox(drawCrop({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.3 }, null), [0.2, 0.3, 0.4, 0.4]);
    expectBox(drawCrop({ x: 0.8, y: 0.1 }, { x: 1, y: 0.9 }, 1), [0.8, 0.1, 0.2, 0.2]);
  });

  it("stops a moved crop at the edges", () => {
    expectBox(moveCrop(box, 0.9, -0.9), [0.6, 0, 0.4, 0.4]);
  });

  it("resizes one side, or a corner, and never past the opposite side", () => {
    expectBox(resizeCrop(box, "e", { x: 0.9, y: 0 }, null, MIN), [0.2, 0.2, 0.7, 0.4]);
    expectBox(resizeCrop(box, "nw", { x: 0.1, y: 0 }, null, MIN), [0.1, 0, 0.5, 0.6]);
    expectBox(resizeCrop(box, "w", { x: 0.95, y: 0 }, null, MIN), [0.56, 0.2, 0.04, 0.4]);
  });

  it("keeps a fixed shape from every handle, inside the picture", () => {
    for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const) {
      for (const point of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.4, y: 0.5 }, { x: 1, y: 0 }]) {
        const next = resizeCrop(box, handle, point, 0.5, MIN);
        expect(next.width / next.height).toBeCloseTo(0.5);
        expect(Math.min(next.x, next.y)).toBeGreaterThanOrEqual(-1e-9);
        expect(Math.max(next.x + next.width, next.y + next.height)).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });
});
