/**
 * Render generated cards the way the app shows them (Markdown -> rich text ->
 * HTML with KaTeX) and list the ones whose maths fails to render: unknown TeX
 * commands, broken formulas, cloze markup left visible.
 *
 * Reads results.json files written by packages/llm's compare-models, e.g. a run
 * on the multi-subject fixtures in tests/fixtures/subjects:
 *
 *   pnpm --filter @deephaus/rich-text build
 *   node packages/rich-text/scripts/check-card-rendering.mjs <results.json> [...]
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
for (const key of ["window", "document", "DOMParser", "Node", "HTMLElement", "Element", "navigator"]) {
  if (!(key in globalThis)) {
    Object.defineProperty(globalThis, key, {
      value: key === "window" ? dom.window : dom.window[key],
      configurable: true,
      writable: true,
    });
  }
}
// KaTeX warns on stderr about odd characters; the report below covers what matters.
console.warn = () => {};
const { markdownToRichTextJson, richTextToHtmlWithClozeMode } = await import("../dist/index.js");

/** What is wrong with one card as shown, or an empty list. */
function problems(card) {
  const out = [];
  const fields =
    card.type === "cloze"
      ? [["cloze", card.clozeText], ["extra", card.extra]]
      : [["front", card.front], ["back", card.back]];
  for (const [name, text] of fields) {
    if (!text) continue;
    // A cloze is checked with its first deletion hidden and with it revealed.
    const modes = name === "cloze" ? [["hidden", 1], ["revealed", 1]] : [["none"]];
    for (const [mode, ord] of modes) {
      let html;
      try {
        html = richTextToHtmlWithClozeMode(markdownToRichTextJson(text), mode, ord);
      } catch (error) {
        out.push(`${name}/${mode}: render threw ${error.message}`);
        continue;
      }
      // KaTeX draws what it cannot read in its error colour.
      for (const match of html.matchAll(/<span[^>]*color:\s*#cc0000[^>]*>([^<]*)</g)) {
        out.push(`${name}/${mode}: TeX error ${match[1].slice(0, 80)}`);
      }
      const drawn = html.replace(/data-latex-formula="[^"]*"/g, "").replace(/<annotation[\s\S]*?<\/annotation>/g, "");
      if (/\{\{c\d+::/.test(drawn)) out.push(`${name}/${mode}: cloze markup shown as text`);
    }
  }
  return out;
}

let total = 0;
let broken = 0;
const bySubject = new Map();
for (const file of process.argv.slice(2)) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.summaries.forEach((summary, modelIndex) => {
    data.chunks.forEach((chunk, chunkIndex) => {
      const subject = chunk.sourceRef.split("::")[0];
      const entry = bySubject.get(subject) ?? { cards: 0, broken: 0, examples: [] };
      bySubject.set(subject, entry);
      for (const card of data.results[modelIndex][chunkIndex].cards) {
        total += 1;
        entry.cards += 1;
        const found = problems(card);
        if (!found.length) continue;
        broken += 1;
        entry.broken += 1;
        if (entry.examples.length < 4) {
          entry.examples.push({ model: summary.id, text: card.clozeText ?? `${card.front} → ${card.back}`, found });
        }
      }
    });
  });
}

console.log(`${broken} of ${total} cards have rendering problems`);
for (const [subject, entry] of [...bySubject].sort()) {
  if (!entry.broken) continue;
  console.log(`\n${subject}: ${entry.broken} of ${entry.cards}`);
  for (const example of entry.examples) {
    console.log(`- [${example.model}] ${example.text.slice(0, 200)}\n    ${example.found.join("\n    ")}`);
  }
}
process.exitCode = broken ? 1 : 0;
