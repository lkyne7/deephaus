/* Synthetic labelled diagrams with exact ground-truth label boxes. */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
GlobalFonts.registerFromPath("/System/Library/Fonts/Supplemental/Arial.ttf", "Arial");
GlobalFonts.registerFromPath("/System/Library/Fonts/Supplemental/Arial Bold.ttf", "ArialB");
GlobalFonts.registerFromPath("/System/Library/Fonts/Supplemental/Times New Roman.ttf", "Times");
GlobalFonts.registerFromPath("/System/Library/Fonts/Supplemental/Georgia.ttf", "Georgia");

const OUT = join(import.meta.dirname, "fixtures");
mkdirSync(OUT, { recursive: true });

type Box = { x0: number; y0: number; x1: number; y1: number };
type Truth = { label: string; box: Box };

function textBox(ctx: any, text: string, x: number, y: number): Box {
  const m = ctx.measureText(text);
  const left = ctx.textAlign === "right" ? x - m.width : ctx.textAlign === "center" ? x - m.width / 2 : x;
  return { x0: left, y0: y - m.actualBoundingBoxAscent, x1: left + m.width, y1: y + m.actualBoundingBoxDescent };
}
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/** Draw a (possibly multi-line) label and return its truth box. */
function label(ctx: any, truth: Truth[], lines: string[], x: number, y: number, lineHeight: number) {
  let box: Box | null = null;
  lines.forEach((line, i) => {
    ctx.fillText(line, x, y + i * lineHeight);
    const b = textBox(ctx, line, x, y + i * lineHeight);
    box = box ? union(box, b) : b;
  });
  truth.push({ label: lines.join(" "), box: box! });
  return box!;
}

function leader(ctx: any, from: [number, number], to: [number, number]) {
  ctx.beginPath();
  ctx.moveTo(...from);
  ctx.lineTo(...to);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(to[0], to[1], 3, 0, Math.PI * 2);
  ctx.fill();
}

function save(name: string, canvas: any, truth: Truth[], w: number, h: number, neutral: Truth[] = []) {
  writeFileSync(join(OUT, `${name}.png`), canvas.toBuffer("image/png"));
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify({ width: w, height: h, labels: truth, neutral }, null, 2));
}

// 1. Heart: callouts both sides, title, caption, page number.
{
  const w = 1200, h = 900;
  const c = createCanvas(w, h); const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#c0392b"; ctx.globalAlpha = 0.85;
  ctx.beginPath(); ctx.ellipse(600, 470, 230, 280, 0.3, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#2c5f9e"; ctx.beginPath(); ctx.ellipse(500, 300, 60, 150, -0.2, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#e8a0a0"; ctx.beginPath(); ctx.ellipse(650, 520, 90, 140, 0.2, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#111"; ctx.font = "bold 30px ArialB"; ctx.textAlign = "left";
  ctx.fillText("Figure 12.4  Internal anatomy of the heart", 60, 60);
  const truth: Truth[] = [];
  ctx.font = "22px Arial"; ctx.strokeStyle = "#333"; ctx.lineWidth = 1.5; ctx.fillStyle = "#111";
  const left = [["Superior vena cava", 200, [480, 220]], ["Right atrium", 260, [470, 380]], ["Tricuspid valve", 380, [520, 470]], ["Right ventricle", 500, [540, 600]], ["Inferior vena cava", 640, [560, 720]], ["Septum", 760, [610, 650]]] as const;
  for (const [t, y, to] of left) { ctx.textAlign = "right"; label(ctx, truth, [t], 300, y, 0); ctx.fillStyle = "#333"; leader(ctx, [308, y - 7], to as any); ctx.fillStyle = "#111"; }
  const right = [["Aorta", 170, [640, 210]], ["Pulmonary trunk", 250, [660, 280]], ["Left atrium", 360, [720, 380]], ["Mitral valve", 450, [680, 450]], ["Left ventricle", 560, [700, 560]], ["Apex", 720, [700, 730]]] as const;
  for (const [t, y, to] of right) { ctx.textAlign = "left"; label(ctx, truth, [t], 900, y, 0); ctx.fillStyle = "#333"; leader(ctx, [892, y - 7], to as any); ctx.fillStyle = "#111"; }
  ctx.textAlign = "left"; ctx.font = "italic 18px Times"; ctx.fillStyle = "#444";
  ctx.fillText("Blood enters the right atrium from the venae cavae and leaves the left ventricle through the aorta.", 60, 850);
  ctx.font = "16px Arial"; ctx.fillText("214", 1120, 885);
  save("heart", c, truth, w, h);
}

// 2. Plant cell: serif, beige background, two-line labels, scale bar.
{
  const w = 1000, h = 760;
  const c = createCanvas(w, h); const ctx = c.getContext("2d");
  ctx.fillStyle = "#f6f0e1"; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#3b7a3b"; ctx.lineWidth = 8; ctx.strokeRect(300, 170, 400, 420);
  ctx.fillStyle = "#cfe8c3"; ctx.fillRect(304, 174, 392, 412);
  ctx.fillStyle = "#9bc2e6"; ctx.beginPath(); ctx.ellipse(500, 400, 120, 110, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#b07aa1"; ctx.beginPath(); ctx.arc(420, 260, 45, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#4f9a4f"; for (const [x, y] of [[620, 230], [640, 520], [360, 530]]) { ctx.beginPath(); ctx.ellipse(x, y, 30, 16, 0.4, 0, Math.PI * 2); ctx.fill(); }
  const truth: Truth[] = [];
  ctx.font = "21px Georgia"; ctx.fillStyle = "#222"; ctx.strokeStyle = "#555"; ctx.lineWidth = 1.2;
  const items: Array<[string[], number, number, "left" | "right", [number, number]]> = [
    [["Cell wall"], 260, 120, "right", [300, 150]],
    [["Nucleus"], 260, 250, "right", [420, 260]],
    [["Rough endoplasmic", "reticulum"], 260, 340, "right", [380, 360]],
    [["Cytoplasm"], 260, 470, "right", [340, 470]],
    [["Chloroplast"], 260, 560, "right", [360, 530]],
    [["Plasma", "membrane"], 260, 650, "right", [306, 590]],
    [["Central vacuole"], 740, 300, "left", [560, 380]],
    [["Golgi apparatus"], 740, 400, "left", [640, 420]],
    [["Mitochondrion"], 740, 520, "left", [640, 520]],
    [["Plasmodesmata"], 740, 630, "left", [690, 590]],
    [["Ribosomes"], 740, 200, "left", [620, 230]],
  ];
  for (const [lines, x, y, align, to] of items) {
    ctx.textAlign = align;
    const b = label(ctx, truth, lines, x, y, 26);
    ctx.fillStyle = "#555"; leader(ctx, [align === "right" ? b.x1 + 6 : b.x0 - 6, (b.y0 + b.y1) / 2], to); ctx.fillStyle = "#222";
  }
  ctx.textAlign = "left"; ctx.fillStyle = "#222"; ctx.fillRect(780, 712, 120, 5); ctx.font = "16px Georgia"; ctx.fillText("10 µm", 815, 740);
  ctx.font = "bold 26px Georgia"; ctx.fillText("A typical plant cell", 360, 50);
  save("plant-cell", c, truth, w, h);
}

// 3. Neuron: wide image, small labels, credit line.
{
  const w = 1600, h = 700;
  const c = createCanvas(w, h); const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#f2c14e"; ctx.beginPath(); ctx.arc(330, 350, 110, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#8e5b2a"; ctx.beginPath(); ctx.arc(330, 350, 40, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#f2c14e"; ctx.lineWidth = 14; ctx.beginPath(); ctx.moveTo(440, 350); ctx.lineTo(1350, 350); ctx.stroke();
  ctx.fillStyle = "#6fa8dc"; for (let x = 520; x < 1300; x += 130) { ctx.fillRect(x, 330, 100, 40); }
  for (const a of [0.5, 1.4, 2.4, 3.6, 4.6]) { ctx.strokeStyle = "#f2c14e"; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(330 + Math.cos(a) * 100, 350 + Math.sin(a) * 100); ctx.lineTo(330 + Math.cos(a) * 220, 350 + Math.sin(a) * 220); ctx.stroke(); }
  const truth: Truth[] = [];
  ctx.font = "15px Arial"; ctx.fillStyle = "#111"; ctx.strokeStyle = "#444"; ctx.lineWidth = 1; ctx.textAlign = "left";
  const items: Array<[string, number, number, [number, number]]> = [
    ["Dendrites", 90, 120, [200, 180]], ["Cell body (soma)", 150, 620, [300, 450]], ["Nucleus", 360, 180, [335, 340]],
    ["Axon hillock", 470, 520, [460, 360]], ["Myelin sheath", 640, 220, [700, 335]], ["Node of Ranvier", 820, 520, [875, 362]],
    ["Schwann cell", 1000, 220, [1040, 335]], ["Axon terminals", 1400, 250, [1360, 340]],
  ];
  for (const [t, x, y, to] of items) { label(ctx, truth, [t], x, y, 0); ctx.fillStyle = "#444"; leader(ctx, [x + 30, y + 6], to); ctx.fillStyle = "#111"; }
  ctx.font = "12px Arial"; ctx.fillStyle = "#666"; ctx.fillText("Source: OpenStax Biology 2e, CC BY 4.0", 20, 685);
  save("neuron", c, truth, w, h);
}

// 4. Brain lobes: labels inside coloured regions, white text.
{
  const w = 900, h = 640;
  const c = createCanvas(w, h); const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  const regions: Array<[string, string, number, number, number, number, string]> = [
    ["#2e86c1", "Frontal lobe", 260, 260, 190, 150, "#fff"],
    ["#28b463", "Parietal lobe", 520, 210, 150, 120, "#fff"],
    ["#d68910", "Occipital lobe", 720, 330, 110, 110, "#fff"],
    ["#884ea0", "Temporal lobe", 450, 420, 170, 80, "#fff"],
    ["#922b21", "Cerebellum", 680, 500, 110, 60, "#fff"],
    ["#566573", "Brainstem", 560, 560, 50, 70, "#fff"],
  ];
  const truth: Truth[] = [];
  for (const [fill, name, x, y, rx, ry, fg] of regions) {
    ctx.fillStyle = fill; ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
  }
  ctx.font = "bold 22px ArialB"; ctx.textAlign = "center";
  for (const [, name, x, y, , , fg] of regions) { ctx.fillStyle = fg; label(ctx, truth, [name], x, y + 8, 0); }
  ctx.fillStyle = "#111"; ctx.font = "bold 24px ArialB"; ctx.textAlign = "left"; ctx.fillText("Lobes of the brain (lateral view)", 30, 40);
  save("brain-lobes", c, truth, w, h);
}

// 5. Cycle diagram: labels inside boxes with arrows and small connector text.
{
  const w = 1100, h = 1000;
  const c = createCanvas(w, h); const ctx = c.getContext("2d");
  ctx.fillStyle = "#fafafa"; ctx.fillRect(0, 0, w, h);
  const names = ["Citrate", "Isocitrate", "α-Ketoglutarate", "Succinyl-CoA", "Succinate", "Fumarate", "Malate", "Oxaloacetate"];
  const cx = 550, cy = 520, r = 330;
  const truth: Truth[] = [];
  const pts = names.map((_, i) => [cx + r * Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / names.length), cy + r * Math.sin(-Math.PI / 2 + (i * 2 * Math.PI) / names.length)]);
  ctx.strokeStyle = "#777"; ctx.lineWidth = 3;
  pts.forEach(([x, y], i) => { const [nx, ny] = pts[(i + 1) % pts.length]; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(nx, ny); ctx.stroke(); });
  ctx.font = "13px Arial"; ctx.fillStyle = "#555"; ctx.textAlign = "center";
  const neutral: Truth[] = [];
  ["NADH", "CO2", "NADH", "GTP", "FADH2", "H2O", "NADH", "Acetyl-CoA"].forEach((t, i) => { const [x, y] = pts[i]; const [nx, ny] = pts[(i + 1) % pts.length]; label(ctx, neutral, [t], (x + nx) / 2 + (x + nx - 2 * cx) * 0.12, (y + ny) / 2 + (y + ny - 2 * cy) * 0.12, 0); });
  ctx.font = "20px Arial";
  pts.forEach(([x, y], i) => {
    const m = ctx.measureText(names[i]);
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#1f618d"; ctx.lineWidth = 2;
    ctx.fillRect(x - m.width / 2 - 14, y - 22, m.width + 28, 40); ctx.strokeRect(x - m.width / 2 - 14, y - 22, m.width + 28, 40);
    ctx.fillStyle = "#111"; label(ctx, truth, [names[i]], x, y + 6, 0);
  });
  ctx.font = "bold 28px ArialB"; ctx.fillStyle = "#111"; ctx.fillText("Citric acid cycle", cx, cy + 8);
  save("krebs", c, truth, w, h, neutral);
}

// 6. Dense skeleton: 26 small labels, blurred and noisy like a scanned page.
{
  const w = 1800, h = 1300;
  const c = createCanvas(w, h); const ctx = c.getContext("2d");
  ctx.fillStyle = "#fdfcf8"; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#e9e1cf"; ctx.strokeStyle = "#8a7a5a"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.ellipse(900, 170, 80, 100, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillRect(870, 270, 60, 520); ctx.strokeRect(870, 270, 60, 520);
  for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.ellipse(900, 340 + i * 40, 170 - i * 6, 18, 0, 0, Math.PI * 2); ctx.stroke(); }
  for (const sx of [-1, 1]) {
    ctx.fillRect(900 + sx * 200 - 18, 300, 36, 330); ctx.fillRect(900 + sx * 230 - 15, 640, 30, 290);
    ctx.fillRect(900 + sx * 90 - 22, 820, 44, 230); ctx.fillRect(900 + sx * 95 - 18, 1060, 36, 200);
  }
  ctx.beginPath(); ctx.ellipse(900, 790, 170, 60, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  const names = ["Cranium", "Mandible", "Maxilla", "Clavicle", "Scapula", "Sternum", "Ribs", "Humerus", "Vertebral column", "Radius", "Ulna", "Carpals", "Metacarpals", "Phalanges", "Ilium", "Sacrum", "Coccyx", "Pubis", "Ischium", "Femur", "Patella", "Tibia", "Fibula", "Tarsals", "Metatarsals", "Calcaneus"];
  const truth: Truth[] = [];
  ctx.font = "15px Arial"; ctx.fillStyle = "#1a1a1a"; ctx.strokeStyle = "#555"; ctx.lineWidth = 1;
  names.forEach((name, i) => {
    const leftSide = i % 2 === 0; const row = Math.floor(i / 2);
    const y = 120 + row * 88;
    ctx.textAlign = leftSide ? "right" : "left";
    const x = leftSide ? 560 : 1240;
    const b = label(ctx, truth, [name], x, y, 0);
    ctx.fillStyle = "#555"; leader(ctx, [leftSide ? b.x1 + 6 : b.x0 - 6, y - 5], [900 + (leftSide ? -1 : 1) * (60 + (row * 37) % 150), 160 + row * 85]); ctx.fillStyle = "#1a1a1a";
  });
  ctx.textAlign = "left"; ctx.font = "bold 22px ArialB"; ctx.fillText("Fig. 7.1 The human skeleton (anterior view)", 40, 50);
  ctx.font = "13px Times"; ctx.fillText("Bones of the axial skeleton are shown in the centre; the appendicular skeleton forms the limbs and girdles.", 40, 1275);
  // Scan look: downsample then upsample, then add noise.
  const small = createCanvas(w / 2, h / 2); small.getContext("2d").drawImage(c, 0, 0, w / 2, h / 2);
  ctx.drawImage(small, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < data.data.length; i += 4) { const n = (rand() - 0.5) * 40; data.data[i] += n; data.data[i + 1] += n; data.data[i + 2] += n; }
  ctx.putImageData(data, 0, 0);
  save("skeleton-dense", c, truth, w, h);
}

console.log("fixtures written to", OUT);
