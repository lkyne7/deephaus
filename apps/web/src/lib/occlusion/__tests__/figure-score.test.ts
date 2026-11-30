import { createRequire } from "node:module";
import path from "node:path";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOcrSession, type OcrSession } from "../ocr";
import { scoreFigure } from "../figure-score";

// CI runner images do not reliably ship system fonts; use the one pdfjs-dist bundles.
const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
GlobalFonts.registerFromPath(path.join(pdfjsRoot, "standard_fonts/LiberationSans-Regular.ttf"), "Figure Test Sans");

const LABELS = ["Left atrium", "Right ventricle", "Aorta", "Pulmonary artery", "Mitral valve"];

function picture(draw: (ctx: SKRSContext2D) => void): Buffer {
  const canvas = createCanvas(1000, 700);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 1000, 700);
  ctx.fillStyle = "black";
  ctx.font = '26px "Figure Test Sans"';
  draw(ctx);
  return canvas.toBuffer("image/png");
}

function labelsAround(ctx: SKRSContext2D) {
  LABELS.forEach((label, i) => ctx.fillText(label, i % 2 ? 700 : 40, 120 + i * 110));
}

// Real OCR: requires the English Tesseract model (downloaded on first run).
describe("scoreFigure", () => {
  let session: OcrSession;
  beforeAll(async () => {
    session = await createOcrSession();
  }, 60000);
  afterAll(async () => {
    await session.close();
  });

  it("calls callouts around a drawing a labelled diagram", async () => {
    const image = picture((ctx) => {
      ctx.fillStyle = "#c0392b";
      ctx.beginPath();
      ctx.ellipse(500, 350, 170, 220, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "black";
      ctx.lineWidth = 3;
      LABELS.forEach((_, i) => {
        ctx.beginPath();
        ctx.moveTo(i % 2 ? 690 : 260, 112 + i * 110);
        ctx.lineTo(500, 350);
        ctx.stroke();
      });
      ctx.fillStyle = "black";
      labelsAround(ctx);
    });
    const score = await scoreFigure(session, image);
    expect(score?.isDiagram).toBe(true);
    expect(score?.labels).toBeGreaterThanOrEqual(3);
    expect(score?.sample.length).toBeGreaterThan(0);
  }, 30000);

  it("does not call text with nothing drawn a diagram (an index page)", async () => {
    const score = await scoreFigure(session, picture(labelsAround));
    expect(score?.labels).toBeGreaterThanOrEqual(3);
    expect(score?.drawing).toBeLessThan(0.012);
    expect(score?.isDiagram).toBe(false);
  }, 30000);

  it("does not call a paragraph of text a diagram", async () => {
    const image = picture((ctx) => {
      ctx.fillStyle = "#dfe7f5";
      ctx.fillRect(0, 0, 1000, 90);
      ctx.fillStyle = "black";
      for (let line = 0; line < 9; line += 1) {
        ctx.fillText("The heart pumps blood through the body in two separate circuits every day", 30, 150 + line * 55);
      }
    });
    const score = await scoreFigure(session, image);
    expect(score?.proseWords).toBeGreaterThan(0);
    expect(score?.isDiagram).toBe(false);
  }, 30000);

  it("does not call a blank picture a diagram", async () => {
    const score = await scoreFigure(session, picture(() => undefined));
    expect(score).toMatchObject({ labels: 0, isDiagram: false });
  }, 30000);
});
