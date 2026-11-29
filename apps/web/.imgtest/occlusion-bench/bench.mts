/* Occlusion detection benchmark on the synthetic fixtures.
 * Run from apps/web (generate fixtures first):
 *   npx tsx .imgtest/occlusion-bench/make-fixtures.mts
 *   node --env-file=../../.env.launch-staging.local --import tsx .imgtest/occlusion-bench/bench.mts [method ...]
 * Methods: ocr, hybrid:<provider:model@effort>, vision:<provider:model@effort>.
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { imageSize } from "image-size";
import {
  occlusionRectsFromLabels,
  parseGenerationModel,
  pickOcclusionLabels,
} from "@deephaus/llm";
import type { OcclusionRect } from "@deephaus/shared";
import { detectOcclusionRegions } from "../../src/lib/occlusion/detect";
import { detectOcclusionRectsByOcr } from "../../src/lib/occlusion/ocr";

type Box = { x0: number; y0: number; x1: number; y1: number };
type Truth = { label: string; box: Box };
const DIR = join(import.meta.dirname, "fixtures");
const keys = { openaiApiKey: process.env.OPENAI_API_KEY, anthropicApiKey: process.env.ANTHROPIC_API_KEY };

const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
const inter = (a: Box, b: Box): Box => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const iou = (a: Box, b: Box) => { const i = area(inter(a, b)); return i / (area(a) + area(b) - i || 1); };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9α-ω]+/g, "");

function score(rects: OcclusionRect[], w: number, h: number, labels: Truth[], neutral: Truth[]) {
  const preds = rects.map((r) => ({ box: { x0: r.x * w, y0: r.y * h, x1: (r.x + r.width) * w, y1: (r.y + r.height) * h }, label: r.label ?? "" }));
  const pairs: Array<[number, number, number]> = [];
  labels.forEach((t, ti) => preds.forEach((p, pi) => { const v = iou(t.box, p.box); if (v >= 0.3) pairs.push([v, ti, pi]); }));
  pairs.sort((a, b) => b[0] - a[0]);
  const usedT = new Set<number>(), usedP = new Set<number>();
  let covered = 0, textOk = 0, iouSum = 0;
  for (const [v, ti, pi] of pairs) {
    if (usedT.has(ti) || usedP.has(pi)) continue;
    usedT.add(ti); usedP.add(pi); iouSum += v;
    if (area(inter(labels[ti].box, preds[pi].box)) / area(labels[ti].box) >= 0.95) covered++;
    if (norm(preds[pi].label) === norm(labels[ti].label)) textOk++;
  }
  const neutralHits = preds.filter((p, pi) => !usedP.has(pi) && neutral.some((n) => iou(n.box, p.box) >= 0.3)).length;
  const counted = preds.length - neutralHits;
  return { gt: labels.length, preds: preds.length, matched: usedT.size, covered, textOk, falsePos: counted - usedP.size, iouSum,
    missed: labels.filter((_, i) => !usedT.has(i)).map((t) => t.label),
    extra: preds.filter((p, pi) => !usedP.has(pi) && !neutral.some((n) => iou(n.box, p.box) >= 0.3)).map((p) => p.label || "?") };
}

async function runMethod(method: string, image: Buffer) {
  if (method === "ocr") return { rects: await detectOcclusionRectsByOcr(image), tokens: 0 };
  const [kind, spec] = [method.slice(0, method.indexOf(":")), method.slice(method.indexOf(":") + 1)];
  if (kind === "hybrid") {
    const r = await detectOcclusionRegions(image, { keys, env: { OCCLUSION_MODEL: spec } });
    if (r.engine !== "model") throw new Error("fell back to OCR");
    return { rects: r.rects, tokens: r.tokenUsage };
  }
  const model = parseGenerationModel(spec)!;
  const dims = imageSize(image);
  const input = { mediaType: "image/png" as const, data: image.toString("base64"), width: dims.width!, height: dims.height! };
  const r = await pickOcclusionLabels(input, [], { model, keys });
  return { rects: occlusionRectsFromLabels(r.labels, input), tokens: r.tokenUsage };
}

const methods = process.argv.slice(2);
const fixtures = readdirSync(DIR).filter((f) => f.endsWith(".png")).map((f) => f.replace(/\.png$/, ""));
mkdirSync(join(import.meta.dirname, "results"), { recursive: true });
const rows: string[] = [];
for (const method of methods) {
  const results = await Promise.all(fixtures.map(async (name) => {
    const image = readFileSync(join(DIR, `${name}.png`));
    const truth = JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8"));
    const started = Date.now();
    try {
      const { rects, tokens } = await runMethod(method, image);
      return { name, ms: Date.now() - started, tokens, ...score(rects, truth.width, truth.height, truth.labels, truth.neutral ?? []) };
    } catch (error) {
      return { name, ms: Date.now() - started, tokens: 0, error: String(error).slice(0, 200), gt: truth.labels.length, preds: 0, matched: 0, covered: 0, textOk: 0, falsePos: 0, iouSum: 0, missed: [], extra: [] };
    }
  }));
  const sum = (k: string) => results.reduce((a, r: any) => a + (r[k] ?? 0), 0);
  const gt = sum("gt"), matched = sum("matched"), preds = sum("preds");
  const line = `${method.padEnd(44)} recall ${(matched / gt * 100).toFixed(0).padStart(3)}%  precision ${(matched / Math.max(1, matched + sum("falsePos")) * 100).toFixed(0).padStart(3)}%  fully-covered ${(sum("covered") / Math.max(1, matched) * 100).toFixed(0).padStart(3)}%  text ${(sum("textOk") / Math.max(1, matched) * 100).toFixed(0).padStart(3)}%  meanIoU ${(sum("iouSum") / Math.max(1, matched)).toFixed(2)}  avg ${(sum("ms") / results.length / 1000).toFixed(1)}s  tokens ${sum("tokens")}`;
  console.log(line);
  for (const r of results as any[]) console.log(`   ${r.name.padEnd(12)} ${r.matched}/${r.gt} fp ${r.falsePos}${r.error ? ` ERROR ${r.error}` : ""}${r.missed.length ? `  missed: ${r.missed.join(", ")}` : ""}${r.extra.length ? `  extra: ${r.extra.join(", ")}` : ""}`);
  rows.push(line);
  writeFileSync(join(import.meta.dirname, "results", `${method.replace(/[^a-z0-9.@-]+/gi, "_")}.json`), JSON.stringify(results, null, 2));
}
