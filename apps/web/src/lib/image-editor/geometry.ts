/**
 * The image editor's edit, kept apart from the canvas and the DOM: which way
 * up the picture is, and the part of it that is kept. Boxes are fractions of
 * the picture as it is shown (after turning and flipping).
 */

export type CropBox = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type CropShape = "free" | "original" | "1:1" | "4:3" | "3:2" | "16:9";

export type ImageEdit = {
  /** Quarter turns clockwise, applied after the mirror. */
  turns: 0 | 1 | 2 | 3;
  /** Mirrored left to right before turning. */
  mirrored: boolean;
  crop: CropBox;
  /** The last crop made by hand. Shapes are cut from this, so trying a few doesn't shrink the crop each time. */
  drawn: CropBox;
  shape: CropShape;
  /** A fixed shape stood on its end: 4:3 becomes 3:4. */
  upright: boolean;
};

export const FULL_CROP: CropBox = { x: 0, y: 0, width: 1, height: 1 };
export const UNEDITED: ImageEdit = {
  turns: 0,
  mirrored: false,
  crop: FULL_CROP,
  drawn: FULL_CROP,
  shape: "free",
  upright: false,
};
export const CROP_HANDLES: readonly CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The smallest crop, in picture pixels, so a slip of the hand can't leave a sliver. */
const MIN_CROP_PIXELS = 16;
const EPSILON = 1e-6;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

/** The picture's size as shown: a quarter turn swaps its sides. */
export function shownSize(natural: Size, turns: ImageEdit["turns"]): Size {
  return turns % 2 === 1 ? { width: natural.height, height: natural.width } : natural;
}

export function isFullCrop(crop: CropBox): boolean {
  return crop.x < EPSILON && crop.y < EPSILON && crop.width > 1 - EPSILON && crop.height > 1 - EPSILON;
}

/** Whether saving would give a different picture. A shape alone changes nothing. */
export function changesPicture(edit: ImageEdit): boolean {
  return edit.turns !== 0 || edit.mirrored || !isFullCrop(edit.crop);
}

/** The crop in whole picture pixels, always inside the picture. */
export function cropPixels(crop: CropBox, size: Size): CropBox {
  const x = clamp(Math.round(crop.x * size.width), 0, size.width - 1);
  const y = clamp(Math.round(crop.y * size.height), 0, size.height - 1);
  return {
    x,
    y,
    width: clamp(Math.round(crop.width * size.width), 1, size.width - x),
    height: clamp(Math.round(crop.height * size.height), 1, size.height - y),
  };
}

export function minCrop(size: Size): Size {
  return {
    width: Math.min(1, MIN_CROP_PIXELS / Math.max(size.width, 1)),
    height: Math.min(1, MIN_CROP_PIXELS / Math.max(size.height, 1)),
  };
}

/** A crop drawn, moved or resized by hand. */
export function cropEdit(edit: ImageEdit, crop: CropBox): ImageEdit {
  return { ...edit, crop, drawn: crop };
}

/** Turn the picture a quarter, taking the crop with it. */
export function turnEdit(edit: ImageEdit, direction: 1 | -1): ImageEdit {
  const turn = ({ x, y, width, height }: CropBox): CropBox =>
    direction === 1
      ? { x: 1 - y - height, y: x, width: height, height: width }
      : { x: y, y: 1 - x - width, width: height, height: width };
  return {
    ...edit,
    turns: ((edit.turns + direction + 4) % 4) as ImageEdit["turns"],
    crop: turn(edit.crop),
    drawn: turn(edit.drawn),
    upright: !edit.upright,
  };
}

/** Flip the picture as shown, taking the crop with it. */
export function flipEdit(edit: ImageEdit, axis: "horizontal" | "vertical"): ImageEdit {
  const flip = (box: CropBox): CropBox =>
    axis === "horizontal" ? { ...box, x: 1 - box.x - box.width } : { ...box, y: 1 - box.y - box.height };
  // Mirroring after a turn is the same as mirroring first and turning the other way.
  const turns = (4 - edit.turns + (axis === "vertical" ? 2 : 0)) % 4;
  return {
    ...edit,
    turns: turns as ImageEdit["turns"],
    mirrored: !edit.mirrored,
    crop: flip(edit.crop),
    drawn: flip(edit.drawn),
  };
}

/**
 * The shape's width over height in crop fractions, or null when free.
 * `size` is the picture as shown.
 */
export function shapeRatio(shape: CropShape, upright: boolean, size: Size): number | null {
  if (shape === "free") return null;
  if (shape === "original") return 1;
  const [a, b] = shape.split(":").map(Number) as [number, number];
  return ((upright ? b / a : a / b) * size.height) / size.width;
}

/** Choose a shape: the largest crop of that shape inside the one last made by hand, about its middle. */
export function shapeEdit(edit: ImageEdit, shape: CropShape, size: Size): ImageEdit {
  const crop = edit.drawn;
  const upright = crop.height * size.height > crop.width * size.width;
  const ratio = shapeRatio(shape, upright, size);
  if (ratio === null) return { ...edit, shape, upright, drawn: edit.crop };
  const width = Math.min(crop.width, crop.height * ratio);
  const height = width / ratio;
  return {
    ...edit,
    shape,
    upright,
    crop: {
      x: crop.x + (crop.width - width) / 2,
      y: crop.y + (crop.height - height) / 2,
      width,
      height,
    },
  };
}

export function moveCrop(crop: CropBox, dx: number, dy: number): CropBox {
  return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) };
}

/** A new crop dragged from one point to another, kept to the shape. */
export function drawCrop(start: Point, end: Point, ratio: number | null): CropBox {
  const left = end.x < start.x;
  const up = end.y < start.y;
  let width = Math.abs(end.x - start.x);
  let height = Math.abs(end.y - start.y);
  if (ratio !== null) {
    width = Math.min(Math.max(width, height * ratio), left ? start.x : 1 - start.x, (up ? start.y : 1 - start.y) * ratio);
    height = width / ratio;
  }
  return { x: left ? start.x - width : start.x, y: up ? start.y - height : start.y, width, height };
}

/**
 * Drag an edge or a corner to a point. The opposite side stays put; with a
 * fixed shape, an edge grows the crop evenly about its middle.
 */
export function resizeCrop(origin: CropBox, handle: CropHandle, point: Point, ratio: number | null, min: Size): CropBox {
  const right = origin.x + origin.width;
  const bottom = origin.y + origin.height;
  const west = handle.includes("w");
  const east = handle.includes("e");
  const north = handle.includes("n");
  const south = handle.includes("s");

  let width = west ? right - point.x : east ? point.x - origin.x : origin.width;
  let height = north ? bottom - point.y : south ? point.y - origin.y : origin.height;
  const centreX = origin.x + origin.width / 2;
  const centreY = origin.y + origin.height / 2;
  const roomX = west ? right : east ? 1 - origin.x : ratio === null ? origin.width : 2 * Math.min(centreX, 1 - centreX);
  const roomY = north ? bottom : south ? 1 - origin.y : ratio === null ? origin.height : 2 * Math.min(centreY, 1 - centreY);

  if (ratio === null) {
    if (west || east) width = clamp(width, Math.min(min.width, roomX), roomX);
    if (north || south) height = clamp(height, Math.min(min.height, roomY), roomY);
  } else {
    const wanted = !(west || east) ? height * ratio : !(north || south) ? width : Math.max(width, height * ratio);
    const most = Math.min(roomX, roomY * ratio);
    width = clamp(wanted, Math.min(Math.max(min.width, min.height * ratio), most), most);
    height = width / ratio;
  }

  return {
    x: west ? right - width : east ? origin.x : centreX - width / 2,
    y: north ? bottom - height : south ? origin.y : centreY - height / 2,
    width,
    height,
  };
}

/**
 * The canvas transform that draws the untouched picture (at 0,0, its natural
 * size) so that the crop's top left corner lands on the canvas origin.
 */
export function drawTransform(edit: ImageEdit, natural: Size): [number, number, number, number, number, number] {
  const { width: w, height: h } = natural;
  // Mirror first: x becomes w - x.
  const mirror = edit.mirrored ? -1 : 1;
  const shift = edit.mirrored ? w : 0;
  const crop = cropPixels(edit.crop, shownSize(natural, edit.turns));
  switch (edit.turns) {
    case 1:
      return [0, mirror, -1, 0, h - crop.x, shift - crop.y];
    case 2:
      return [-mirror, 0, 0, -1, w - shift - crop.x, h - crop.y];
    case 3:
      return [0, -mirror, 1, 0, -crop.x, w - shift - crop.y];
    default:
      return [mirror, 0, 0, 1, shift - crop.x, -crop.y];
  }
}
