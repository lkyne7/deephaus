import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDeepHausMcpServer } from "@deephaus/mcp-core";

const DECK_ID = "00000000-0000-4000-8000-000000000001";

async function connect(t, api = {}) {
  const server = createDeepHausMcpServer(() => api);
  const client = new Client({ name: "cloze-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

function clozeCard(id, cloze_text) {
  return { id, queue_key: id, cloze_ord: 0, type: "cloze", tags: [], cloze_text, extra: "Extra note" };
}

async function queueText(t, clozeTexts, include_answers) {
  const client = await connect(t, {
    getStudyQueue: async () => ({
      deck: { id: DECK_ID, name: "Deck" },
      counts: {},
      cards: clozeTexts.map((text, index) => clozeCard(`card-${index}`, text)),
    }),
  });
  const result = await client.callTool({
    name: "get_study_queue",
    arguments: { deck_id: DECK_ID, ...(include_answers === undefined ? {} : { include_answers }) },
  });
  return JSON.parse(result.content[0].text).cards.map((card) => card.cloze_text);
}

test("question-only cloze cards hide answers that hold a colon, a brace or markup", async (t) => {
  const [ratio, time, styled, latex, plain] = await queueText(t, [
    "The ratio is {{c1::2:1}}",
    "Rounds start at {{c1::10:30 am}}",
    '{{c1::<span style="color: red">ATP</span>}} carries energy',
    "One half is {{c1::\\frac{1}{2}}}",
    "{{c1::Paris}} is the capital of {{c2::France}}",
  ]);
  assert.equal(ratio, "The ratio is {{c1::...}}");
  assert.equal(time, "Rounds start at {{c1::...}}");
  assert.equal(styled, "{{c1::...}} carries energy");
  assert.doesNotMatch(latex, /frac/);
  assert.equal(plain, "{{c1::...}} is the capital of {{c2::...}}");
});

test("a cloze hint stays in the question while its answer is hidden", async (t) => {
  const [hinted] = await queueText(t, ["{{c1::Paris::city}} is the capital of {{c2::France}}"]);
  assert.equal(hinted, "{{c1::...::city}} is the capital of {{c2::...}}");
});

test("include_answers returns the cloze text unmasked", async (t) => {
  const [full] = await queueText(t, ["The ratio is {{c1::2:1}}"], true);
  assert.equal(full, "The ratio is {{c1::2:1}}");
});

test("cloze cards whose answer contains braces can be created", async (t) => {
  const saved = [];
  const client = await connect(t, {
    createCard: async (card) => { saved.push(card); return { id: "saved-card", ...card }; },
  });
  const result = await client.callTool({ name: "create_cards", arguments: {
    deck_id: DECK_ID,
    cards: [
      { type: "cloze", cloze_text: "One half is {{c1::\\frac{1}{2}}}" },
      { type: "cloze", cloze_text: "No deletion here" },
    ],
  } });
  const data = JSON.parse(result.content[0].text);
  assert.equal(data.created_count, 1);
  assert.equal(data.failed_count, 1);
  assert.equal(data.failed[0].index, 1);
  assert.equal(saved[0].cloze_text, "One half is {{c1::\\frac{1}{2}}}");
});

test("question-only formulas leave none of the answer behind", async (t) => {
  const [formula, inside, hinted] = await queueText(t, [
    "Slope is {{c1::$\\frac{x^{2}}{b}$}} here",
    "$E = {{c1::\\frac{a^{2}}{b}}}$ and {{c2::k}}",
    "{{c1::$\\frac{x^{2}}{b}$::a fraction}}",
  ]);
  assert.equal(formula, "Slope is {{c1::...}} here");
  assert.equal(inside, "$E = {{c1::...}}$ and {{c2::...}}");
  assert.equal(hinted, "{{c1::...::a fraction}}");
});

test("text with < and > is kept when markup is taken out", async (t) => {
  const [text] = await queueText(t, ["If p < 0.05 and <b>r</b> > 0.8, {{c1::reject}}"]);
  assert.equal(text, "If p < 0.05 and r > 0.8, {{c1::...}}");
});
