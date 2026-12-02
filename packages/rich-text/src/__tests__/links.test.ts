import { describe, expect, it } from "vitest";
import {
  markdownToRichTextJson,
  normalizeLinkHref,
  richTextToHtml,
  richTextToHtmlWithClozeMode,
  richTextToMarkdown,
  richTextToPlainTextWithClozeMode,
} from "../index.js";

type Node = { type: string; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[] };

function linksIn(json: Node): { text: string; href: unknown }[] {
  const out: { text: string; href: unknown }[] = [];
  const walk = (node: Node) => {
    const link = node.marks?.find((mark) => mark.type === "link");
    if (node.type === "text" && link) out.push({ text: node.text ?? "", href: link.attrs?.href });
    node.content?.forEach(walk);
  };
  walk(json);
  return out;
}

function roundTrip(markdown: string, saves = 3): string {
  let current = markdown;
  for (let save = 0; save < saves; save++) current = richTextToMarkdown(markdownToRichTextJson(current));
  return current;
}

describe("card links", () => {
  it("round-trips a Markdown link through the editor", () => {
    const markdown = "See [the guide](https://example.com/a?b=1&c=2) for more";
    expect(roundTrip(markdown)).toBe(markdown);
    expect(linksIn(markdownToRichTextJson(markdown) as Node)).toEqual([
      { text: "the guide", href: "https://example.com/a?b=1&c=2" },
    ]);
  });

  it("reads an HTML anchor (as Anki and older cards store them)", () => {
    const json = markdownToRichTextJson('Read <a href="https://example.com">this</a> now') as Node;
    expect(linksIn(json)).toEqual([{ text: "this", href: "https://example.com" }]);
    expect(richTextToMarkdown(json)).toBe("Read [this](https://example.com) now");
  });

  it("keeps mailto links", () => {
    expect(roundTrip("Mail [me](mailto:a@example.com)")).toBe("Mail [me](mailto:a@example.com)");
  });

  it("keeps a link inside a cloze, and the cloze around it", () => {
    const markdown = "Made by {{c1::[Ada](https://en.wikipedia.org/wiki/Ada_Lovelace)}} in 1843";
    expect(roundTrip(markdown)).toBe(markdown);
    const json = markdownToRichTextJson(markdown) as Node;
    const ada = json.content![0]!.content!.find((node) => node.text === "Ada")!;
    expect(ada.marks?.map((mark) => mark.type).sort()).toEqual(["cloze", "link"]);
  });

  it("keeps a cloze hint after a linked answer", () => {
    const markdown = "{{c2::[ATP](https://example.com/atp)::energy}} powers cells";
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("keeps images next to links", () => {
    const markdown = "[site](https://example.com)\n\n![image](https://cdn.example.com/a.png)";
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("encodes characters that would break the link, a formula or a cloze", () => {
    const json = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "wiki [1]",
              marks: [{ type: "link", attrs: { href: "https://en.wikipedia.org/wiki/Set_(mathematics)?p=$5$&q={x}::y" } }],
            },
          ],
        },
      ],
    };
    const markdown = richTextToMarkdown(json);
    expect(markdown).toBe(
      "[wiki \\[1\\]](https://en.wikipedia.org/wiki/Set_%28mathematics%29?p=%245%24&q=%7Bx%7D%3A%3Ay)",
    );
    expect(linksIn(markdownToRichTextJson(markdown) as Node)).toEqual([
      { text: "wiki [1]", href: "https://en.wikipedia.org/wiki/Set_%28mathematics%29?p=%245%24&q=%7Bx%7D%3A%3Ay" },
    ]);
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "/relative/path",
  ])("drops an unsafe address but keeps the text: %s", (href) => {
    for (const markdown of [`click [here](${href}) now`, `click <a href="${href}">here</a> now`]) {
      const json = markdownToRichTextJson(markdown) as Node;
      expect(linksIn(json)).toEqual([]);
      const html = richTextToHtml(json as never);
      expect(html).toContain("here");
      expect(html).not.toMatch(/javascript|vbscript|data:|file:|relative/i);
      expect(richTextToMarkdown(json)).toBe("click here now");
    }
  });

  it("drops an unsafe address that reaches the serializer from stored JSON", () => {
    const json = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }],
        },
      ],
    };
    expect(richTextToMarkdown(json)).toBe("x");
    expect(richTextToHtml(json)).not.toContain("javascript");
  });

  it("renders links to open in a new tab with no opener", () => {
    const html = richTextToHtml(markdownToRichTextJson("[a](https://example.com)"));
    expect(html).toBe('<p><a href="https://example.com" target="_blank" rel="noopener noreferrer">a</a></p>');
  });

  it("hides a linked answer, text and address, until the answer is shown", () => {
    const json = markdownToRichTextJson("Who? {{c1::[Ada](https://example.com/ada)}}");
    const hidden = richTextToHtmlWithClozeMode(json, "hidden", 1);
    expect(hidden).not.toContain("Ada");
    expect(hidden).not.toContain("example.com");
    expect(hidden).not.toContain("<a");
    expect(richTextToPlainTextWithClozeMode(json, "hidden", 1)).not.toContain("Ada");
    const shown = richTextToHtmlWithClozeMode(json, "revealed", 1);
    expect(shown).toContain('href="https://example.com/ada"');
    expect(shown).toContain("Ada");
  });

  it("leaves a link in another blank readable while one blank is asked", () => {
    const json = markdownToRichTextJson("{{c1::A}} and {{c2::[B](https://example.com/b)}}");
    const html = richTextToHtmlWithClozeMode(json, "hidden", 1);
    expect(html).toContain('href="https://example.com/b"');
  });

  it("normalizes what someone types into the link prompt", () => {
    expect(normalizeLinkHref("example.com/a b")).toBe("https://example.com/a%20b");
    expect(normalizeLinkHref("  https://example.com ")).toBe("https://example.com");
    expect(normalizeLinkHref("a@example.com")).toBe("mailto:a@example.com");
    expect(normalizeLinkHref("javascript:alert(1)")).toBeNull();
    expect(normalizeLinkHref("/decks")).toBeNull();
    expect(normalizeLinkHref("")).toBeNull();
  });
});
