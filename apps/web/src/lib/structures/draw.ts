import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import { Molecule } from "openchemlib";
import { LABEL_FONT_BASE64, LABEL_FONT_FAMILY } from "./label-font";
import { labelRuns, readsAsReagent, type Scheme, type SchemeTerm } from "./scheme";

/**
 * A scheme drawn as a picture: skeletal structures from SMILES (openchemlib
 * lays them out; nothing here needs a browser), reagents as formulas, an arrow
 * with its conditions and a box for what the card asks for.
 *
 * Sizes are in drawing units, where a bond is 24 long and an atom label 14
 * high. The picture is saved at three pixels to the unit so it stays sharp on
 * a phone, and `displayWidth` says how much of a card's width it should take
 * so a single small molecule isn't stretched across the card.
 */

export type DrawnScheme = {
  png: Uint8Array;
  /** Size in drawing units. */
  width: number;
  height: number;
  /** Per cent of the card's width, for the picture's display size. */
  displayWidth: number;
  aspectRatio: number;
};

const PIXELS_PER_UNIT = 3;
/** A card's text column in drawing units: a drawing this wide fills the card. */
const CARD_WIDTH = 440;
const MIN_DISPLAY_WIDTH = 24;
const MAX_WIDTH = 1500;
const MAX_ATOMS = 150;
const PADDING = 12;
const INK = "#1c1b19";
const PAPER = "#ffffff";
const LABEL_SIZE = 14;
const REAGENT_SIZE = 15;
const CONDITION_SIZE = 12;
const GAP = 10;
const BLANK = { width: 64, height: 44 };

let fontReady = false;
function font(size: number): string {
  if (!fontReady) {
    GlobalFonts.register(Buffer.from(LABEL_FONT_BASE64, "base64"), LABEL_FONT_FAMILY);
    fontReady = true;
  }
  return `${size}px "${LABEL_FONT_FAMILY}"`;
}

/** The label font has Latin letters, digits and a few signs; anything else is spelled with those. */
const SPELLED: Record<string, string> = {
  "−": "–", "·": ".", "→": "->", "⇌": "<=>", "×": "x", "≡": "#", "’": "'", "‘": "'", "“": '"', "”": '"',
  α: "alpha", β: "beta", γ: "gamma", δ: "delta", π: "pi", σ: "sigma", µ: "u", μ: "u",
};
const DRAWABLE = /[A-Za-z0-9 +\-–()[\]?,.;:/°'"=#%Δ<>]/;
function drawable(text: string): string {
  return [...text].map((char) => SPELLED[char] ?? (DRAWABLE.test(char) ? char : "")).join("");
}

type Line = { x1: number; y1: number; x2: number; y2: number; width: number };
type Shape = { points: Array<[number, number]> };
type Dot = { x: number; y: number; r: number };
type Label = { x: number; y: number; size: number; text: string };
type Structure = { width: number; height: number; lines: Line[]; shapes: Shape[]; dots: Dot[]; labels: Label[] };

const attribute = (tag: string, name: string): string | undefined => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const number = (tag: string, name: string): number => Number.parseFloat(attribute(tag, name) ?? "0");
const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** A molecule laid out by openchemlib, read back from its SVG as plain strokes and labels. Throws on SMILES it can't read. */
export function layoutStructure(smiles: string): Structure {
  const molecule = Molecule.fromSmiles(smiles);
  if (molecule.getAllAtoms() === 0 || molecule.getAllAtoms() > MAX_ATOMS) throw new Error("no structure to draw");
  const svg = molecule.toSVG(2000, 1500, "s", {
    autoCrop: true,
    autoCropMargin: 3,
    suppressChiralText: true,
    suppressCIPParity: true,
    suppressESR: true,
    noStereoProblem: true,
  });
  const box = (attribute(svg, "viewBox") ?? "0 0 0 0").split(/\s+/).map(Number);
  const [left, top, width, height] = box as [number, number, number, number];
  const structure: Structure = { width, height, lines: [], shapes: [], dots: [], labels: [] };
  for (const [tag] of svg.matchAll(/<(?:line|polygon|circle)\b[^>]*>/g)) {
    // openchemlib adds invisible shapes for its own editor's mouse events.
    if (attribute(tag, "opacity") === "0" || attribute(tag, "class") === "event") continue;
    if (tag.startsWith("<line")) {
      structure.lines.push({ x1: number(tag, "x1") - left, y1: number(tag, "y1") - top, x2: number(tag, "x2") - left, y2: number(tag, "y2") - top, width: number(tag, "stroke-width") || 1.44 });
    } else if (tag.startsWith("<polygon")) {
      const points = (attribute(tag, "points") ?? "").trim().split(/\s+/).map((pair) => pair.split(",").map(Number) as [number, number]);
      if (points.length >= 3) structure.shapes.push({ points: points.map(([x, y]) => [x - left, y - top]) });
    } else {
      structure.dots.push({ x: number(tag, "cx") - left, y: number(tag, "cy") - top, r: number(tag, "r") });
    }
  }
  for (const match of svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)) {
    const tag = `<text${match[1]}>`;
    structure.labels.push({ x: number(tag, "x") - left, y: number(tag, "y") - top, size: number(tag, "font-size") || LABEL_SIZE, text: drawable(unescape(match[2]!)) });
  }
  return structure;
}

type Run = { text: string; size: number; dy: number; width: number };
type Item =
  | { kind: "structure"; width: number; height: number; structure: Structure }
  | { kind: "text"; width: number; height: number; runs: Run[] }
  | { kind: "blank"; width: number; height: number }
  | { kind: "plus"; width: number; height: number }
  | { kind: "arrow"; width: number; height: number; equilibrium: boolean; above?: Run[]; below?: Run[] };

const runsWidth = (runs: Run[]) => runs.reduce((sum, run) => sum + run.width, 0);

function measure(ctx: SKRSContext2D, text: string, size: number): Run[] {
  return labelRuns(drawable(text)).map((run) => {
    const runSize = run.shift === "none" ? size : size * 0.68;
    ctx.font = font(runSize);
    return { text: run.text, size: runSize, dy: run.shift === "sub" ? size * 0.22 : run.shift === "super" ? -size * 0.42 : 0, width: ctx.measureText(run.text).width };
  });
}

function item(ctx: SKRSContext2D, term: SchemeTerm): Item {
  if (term.kind === "blank") return { kind: "blank", ...BLANK };
  if (term.kind === "structure") {
    try {
      const structure = layoutStructure(term.smiles);
      return { kind: "structure", width: structure.width, height: structure.height, structure };
    } catch (error) {
      // HBr, NaOH, Br2: a reagent typed without its quotes.
      if (!readsAsReagent(term.smiles)) throw error;
      term = { kind: "text", text: term.smiles };
    }
  }
  const runs = measure(ctx, term.text, REAGENT_SIZE);
  if (runsWidth(runs) === 0) throw new Error("nothing to write");
  return { kind: "text", width: runsWidth(runs), height: REAGENT_SIZE * 1.5, runs };
}

function paintRuns(ctx: SKRSContext2D, runs: Run[], x: number, baseline: number) {
  let cursor = x;
  for (const run of runs) {
    ctx.font = font(run.size);
    ctx.fillText(run.text, cursor, baseline + run.dy);
    cursor += run.width;
  }
}

function paintStructure(ctx: SKRSContext2D, structure: Structure, x: number, y: number) {
  ctx.lineCap = "round";
  for (const line of structure.lines) {
    ctx.lineWidth = line.width;
    ctx.beginPath();
    ctx.moveTo(x + line.x1, y + line.y1);
    ctx.lineTo(x + line.x2, y + line.y2);
    ctx.stroke();
  }
  for (const shape of structure.shapes) {
    ctx.beginPath();
    shape.points.forEach(([px, py], index) => (index ? ctx.lineTo(x + px, y + py) : ctx.moveTo(x + px, y + py)));
    ctx.closePath();
    ctx.fill();
  }
  for (const dot of structure.dots) {
    ctx.beginPath();
    ctx.arc(x + dot.x, y + dot.y, dot.r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const label of structure.labels) {
    ctx.font = font(label.size);
    ctx.fillText(label.text, x + label.x, y + label.y);
  }
}

function paintArrow(ctx: SKRSContext2D, arrow: Extract<Item, { kind: "arrow" }>, x: number, middle: number) {
  const end = x + arrow.width;
  ctx.lineWidth = 1.3;
  ctx.lineCap = "butt";
  const head = (tipX: number, y: number, direction: 1 | -1, half: "up" | "down" | "both") => {
    ctx.beginPath();
    ctx.moveTo(tipX, y);
    if (half !== "down") ctx.lineTo(tipX - direction * 8, y - 3.6);
    ctx.lineTo(tipX - direction * 6.5, y);
    if (half !== "up") ctx.lineTo(tipX - direction * 8, y + 3.6);
    ctx.closePath();
    ctx.fill();
  };
  const shaft = (y: number, from: number, to: number) => {
    ctx.beginPath();
    ctx.moveTo(from, y);
    ctx.lineTo(to, y);
    ctx.stroke();
  };
  if (arrow.equilibrium) {
    shaft(middle - 2.2, x, end - 5);
    head(end, middle - 2.2, 1, "up");
    shaft(middle + 2.2, x + 5, end);
    head(x, middle + 2.2, -1, "down");
  } else {
    shaft(middle, x, end - 6);
    head(end, middle, 1, "both");
  }
  if (arrow.above) paintRuns(ctx, arrow.above, x + (arrow.width - runsWidth(arrow.above)) / 2, middle - 7);
  if (arrow.below) paintRuns(ctx, arrow.below, x + (arrow.width - runsWidth(arrow.below)) / 2, middle + 7 + CONDITION_SIZE * 0.8);
}

/** The scheme as a PNG. Throws when a structure can't be read or the drawing would be unreasonably large. */
export function drawScheme(scheme: Scheme): DrawnScheme {
  const ctx = createCanvas(8, 8).getContext("2d");
  const items: Item[] = [];
  const addSide = (terms: SchemeTerm[]) =>
    terms.forEach((term, index) => {
      if (index) items.push({ kind: "plus", width: REAGENT_SIZE * 0.6, height: REAGENT_SIZE });
      items.push(item(ctx, term));
    });
  addSide(scheme.left);
  if (scheme.arrow) {
    const above = scheme.arrow.above ? measure(ctx, scheme.arrow.above, CONDITION_SIZE) : undefined;
    const below = scheme.arrow.below ? measure(ctx, scheme.arrow.below, CONDITION_SIZE) : undefined;
    const labels = Math.max(above ? runsWidth(above) : 0, below ? runsWidth(below) : 0);
    const reach = CONDITION_SIZE * 1.9;
    items.push({ kind: "arrow", width: Math.max(52, labels + 22), height: 2 * (above || below ? reach : 6), equilibrium: scheme.arrow.kind === "equilibrium", above, below });
    addSide(scheme.right);
  }
  if (!items.some((entry) => entry.kind === "structure")) throw new Error("no structure in the scheme");

  const inner = items.reduce((sum, entry) => sum + entry.width, 0) + GAP * (items.length - 1);
  const width = inner + PADDING * 2;
  const height = Math.max(...items.map((entry) => entry.height)) + PADDING * 2;
  if (width > MAX_WIDTH || height > MAX_WIDTH) throw new Error("the drawing is too large");

  const canvas = createCanvas(Math.ceil(width * PIXELS_PER_UNIT), Math.ceil(height * PIXELS_PER_UNIT));
  const paint = canvas.getContext("2d");
  paint.scale(PIXELS_PER_UNIT, PIXELS_PER_UNIT);
  paint.fillStyle = PAPER;
  paint.fillRect(0, 0, width, height);
  paint.fillStyle = INK;
  paint.strokeStyle = INK;
  paint.textBaseline = "alphabetic";
  const middle = height / 2;
  let x = PADDING;
  for (const entry of items) {
    if (entry.kind === "structure") paintStructure(paint, entry.structure, x, middle - entry.height / 2);
    else if (entry.kind === "text") paintRuns(paint, entry.runs, x, middle + REAGENT_SIZE * 0.36);
    else if (entry.kind === "plus") {
      paint.font = font(REAGENT_SIZE);
      paint.fillText("+", x, middle + REAGENT_SIZE * 0.36);
    } else if (entry.kind === "arrow") paintArrow(paint, entry, x, middle);
    else {
      paint.fillStyle = "#eef2f1";
      paint.strokeStyle = "#b4c2be";
      paint.lineWidth = 1;
      paint.beginPath();
      paint.roundRect(x + 0.5, middle - entry.height / 2 + 0.5, entry.width - 1, entry.height - 1, 7);
      paint.fill();
      paint.stroke();
      paint.fillStyle = "#566a65";
      paint.font = font(18);
      paint.fillText("?", x + entry.width / 2 - paint.measureText("?").width / 2, middle + 6.5);
      paint.fillStyle = INK;
      paint.strokeStyle = INK;
    }
    x += entry.width + GAP;
  }
  return {
    png: new Uint8Array(canvas.toBuffer("image/png")),
    width,
    height,
    displayWidth: Math.min(100, Math.max(MIN_DISPLAY_WIDTH, Math.round((width / CARD_WIDTH) * 100))),
    aspectRatio: Math.round((width / height) * 1000) / 1000,
  };
}
