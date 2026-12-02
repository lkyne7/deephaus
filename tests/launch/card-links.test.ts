import { describe, expect, it } from "vitest";
import { ankiFieldToText } from "../../packages/apkg/src/anki-html";
import { markdownToAnkiHtml } from "../../packages/apkg/src/anki-markdown";
import {
  escapeMarkdownLinkText,
  markdownLinkDestination,
  normalizeUserLinkInput,
  safeLinkHref,
} from "../../packages/shared/src/safe-link";

describe("safeLinkHref", () => {
  it.each(["https://example.com", "http://example.com/a?b=1#c", "HTTPS://EXAMPLE.COM", "mailto:a@example.com"])(
    "allows %s",
    (href) => expect(safeLinkHref(` ${href} `)).toBe(href),
  );

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\tscript:alert(1)",
    "&#106;avascript:alert(1)",
    "javascript&colon;alert(1)",
    "\u0001javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://example.com",
    "tel:123",
    "dekki://decks",
    "/decks",
    "//example.com",
    "#top",
    "https://",
    "https:///path",
    "https://exa mple.com",
    "https://example.com/\nx",
    "mailto:",
    "",
    null,
    42,
  ])("refuses %s", (href) => expect(safeLinkHref(href)).toBeNull());

  it("normalizes link prompt input", () => {
    expect(normalizeUserLinkInput("example.com")).toBe("https://example.com");
    expect(normalizeUserLinkInput("www.example.com/a b")).toBe("https://www.example.com/a%20b");
    expect(normalizeUserLinkInput("me@example.com")).toBe("mailto:me@example.com");
    expect(normalizeUserLinkInput("mailto:me@example.com")).toBe("mailto:me@example.com");
    expect(normalizeUserLinkInput("javascript:alert(1)")).toBeNull();
    expect(normalizeUserLinkInput("data:text/html,x")).toBeNull();
    expect(normalizeUserLinkInput("/relative")).toBeNull();
    expect(normalizeUserLinkInput("   ")).toBeNull();
  });

  it("writes Markdown-safe destinations and text", () => {
    expect(markdownLinkDestination("https://x.org/a_(b) c$d{e}::f")).toBe("https://x.org/a_%28b%29%20c%24d%7Be%7D%3A%3Af");
    expect(markdownLinkDestination("https://example.com:8080/a")).toBe("https://example.com:8080/a");
    expect(escapeMarkdownLinkText("see [1] \\ here")).toBe("see \\[1\\] \\\\ here");
  });
});

describe("Anki import: links", () => {
  it("keeps a web link as Markdown", () => {
    expect(ankiFieldToText('Read <a href="https://example.com/a?b=1&amp;c=2">the guide</a>.')).toBe(
      "Read [the guide](https://example.com/a?b=1&c=2).",
    );
  });

  it("keeps mailto links and styled link text", () => {
    expect(ankiFieldToText('<a href="mailto:a@example.com"><b>Email</b> us</a>')).toBe("[Email us](mailto:a@example.com)");
  });

  it("keeps the link inside a cloze", () => {
    expect(ankiFieldToText('By {{c1::<a href="https://en.wikipedia.org/wiki/Ada_Lovelace">Ada</a>}}')).toBe(
      "By {{c1::[Ada](https://en.wikipedia.org/wiki/Ada_Lovelace)}}",
    );
  });

  it.each([
    'Click <a href="javascript:alert(1)">here</a>',
    "Click <a href='data:text/html,x'>here</a>",
    'Click <a href="&#106;avascript:alert(1)">here</a>',
    'Click <a href="/local">here</a>',
    "Click <a name=\"anchor\">here</a>",
  ])("keeps only the text of an unsafe or address-less link: %s", (html) => {
    expect(ankiFieldToText(html)).toBe("Click here");
  });

  it("leaves images and formulas inside a link as they were", () => {
    expect(ankiFieldToText('<a href="https://example.com"><img src="pic.png"></a> x')).toBe('<img src="pic.png"> x');
    expect(ankiFieldToText('<a href="https://example.com">\\(x^2\\)</a>')).toBe("$x^2$");
  });

  it("escapes brackets and encodes parentheses so the link stays whole", () => {
    expect(ankiFieldToText('<a href="https://en.wikipedia.org/wiki/Set_(mathematics)">set [1]</a>')).toBe(
      "[set \\[1\\]](https://en.wikipedia.org/wiki/Set_%28mathematics%29)",
    );
  });
});

describe("Anki export: links", () => {
  it("writes Markdown links as anchors", () => {
    expect(markdownToAnkiHtml("See [the guide](https://example.com/a?b=1&c=2)")).toBe(
      'See <a href="https://example.com/a?b=1&amp;c=2">the guide</a>',
    );
  });

  it("keeps a link inside a cloze", () => {
    expect(markdownToAnkiHtml("By {{c1::[Ada](https://example.com/ada)}}")).toBe(
      'By {{c1::<a href="https://example.com/ada">Ada</a>}}',
    );
  });

  it("writes an unsafe link as its text", () => {
    expect(markdownToAnkiHtml("Click [here](javascript:alert(1))")).toBe("Click here");
    expect(markdownToAnkiHtml("Click [here](data:text/html,x)")).toBe("Click here");
  });

  it("round-trips through export and import", () => {
    const card = "By {{c1::[Ada](https://example.com/ada)::who}} and [mail](mailto:a@example.com)";
    expect(ankiFieldToText(markdownToAnkiHtml(card))).toBe(card);
  });
});

describe("plain previews", () => {
  it("show a link by its text", async () => {
    const { stripMarkdownLinks } = await import("../../packages/shared/src/safe-link");
    const { plainCardText } = await import("../../packages/shared/src/card-style");
    expect(stripMarkdownLinks("See [set \\[1\\]](https://x.org/Set_(m)) and ![i](https://c/a.png)")).toBe(
      "See set [1] and ![i](https://c/a.png)",
    );
    expect(plainCardText("By {{c1::[Ada](https://example.com/ada)::who}}")).toBe("By Ada");
  });
});
