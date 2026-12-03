import { describe, expect, it } from "vitest";
import { replyText, safeWebUrl, stripInlineLinks, webSearchQueries, webSearchTool, webSources } from "@deephaus/llm";

type Block = Parameters<typeof webSources>[0][number];
const blocks = (list: unknown[]) => list as Block[];

const searched = blocks([
  { type: "text", text: "Let me check that." },
  { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "Broca aphasia lateralisation" } },
  {
    type: "web_search_tool_result",
    tool_use_id: "s1",
    content: [
      { type: "web_search_result", url: "https://www.ncbi.nlm.nih.gov/books/NBK436010/", title: "Broca Aphasia", encrypted_content: "x", page_age: null },
      { type: "web_search_result", url: "https://en.wikipedia.org/wiki/Broca%27s_area", title: "Broca's area", encrypted_content: "x", page_age: null },
      { type: "web_search_result", url: "javascript:alert(1)", title: "Bad", encrypted_content: "x", page_age: null },
    ],
  },
  { type: "text", text: "In about 95% of right-handed people, ", citations: null },
  {
    type: "text",
    text: "speech production sits in the left hemisphere.",
    citations: [
      { type: "web_search_result_location", url: "https://en.wikipedia.org/wiki/Broca%27s_area", title: "Function", cited_text: "…", encrypted_index: "i" },
      { type: "web_search_result_location", url: "https://en.wikipedia.org/wiki/Broca%27s_area", title: "Broca's area", cited_text: "…", encrypted_index: "j" },
    ],
  },
]);

describe("web search helpers", () => {
  it("lists the pages the reply cited, once each, under the page's own title", () => {
    expect(webSources(searched)).toEqual([
      { url: "https://en.wikipedia.org/wiki/Broca%27s_area", title: "Broca's area" },
    ]);
  });

  it("falls back to the results it read when it cited nothing, dropping non-web links", () => {
    const uncited = searched.map((block) => (block.type === "text" ? { ...block, citations: null } : block)) as Block[];
    expect(webSources(uncited).map((source) => source.url)).toEqual([
      "https://www.ncbi.nlm.nih.gov/books/NBK436010/",
      "https://en.wikipedia.org/wiki/Broca%27s_area",
    ]);
  });

  it("joins cited fragments into one answer and drops the line before the search", () => {
    expect(replyText(searched)).toBe("In about 95% of right-handed people, speech production sits in the left hemisphere.");
    expect(replyText(blocks([{ type: "text", text: " Just an answer. " }]))).toBe("Just an answer.");
  });

  it("drops links written into the text, keeping their labels", () => {
    expect(
      stripInlineLinks("Approved in 2025 ([drugs.com](https://www.drugs.com/x.html)). See notice (https://www.govinfo.gov/a.pdf).\nNext line."),
    ).toBe("Approved in 2025 (drugs.com). See notice.\nNext line.");
  });

  it("reads the search queries", () => {
    expect(webSearchQueries(searched)).toEqual(["Broca aphasia lateralisation"]);
  });

  it("picks the tool version the model supports", () => {
    expect(webSearchTool("claude-haiku-5-5").type).toBe("web_search_20250305");
    expect(webSearchTool("claude-opus-5-5").type).toBe("web_search_20260209");
    expect(webSearchTool("claude-sonnet-5-5", 2)).toMatchObject({ name: "web_search", max_uses: 2 });
  });

  it("only allows http(s) links", () => {
    expect(safeWebUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(safeWebUrl("data:text/html,hi")).toBeNull();
    expect(safeWebUrl("not a url")).toBeNull();
  });
});
