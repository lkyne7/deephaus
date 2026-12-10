import { describe, expect, it } from "vitest";
import { sanitizeCardHtml } from "../serialize/sanitize.js";

describe("sanitizeCardHtml", () => {
  it("strips script tags and event handlers", () => {
    const out = sanitizeCardHtml('<p onclick="alert(1)">Hi</p><script>alert(1)</script>');
    expect(out).not.toContain("script");
    expect(out).not.toContain("onclick");
    expect(out).toContain("Hi");
  });

  it("allows cloze and latex markers", () => {
    const out = sanitizeCardHtml(
      '<span data-cloze-id="c1" class="dh-cloze">ATP</span>',
    );
    expect(out).toContain('data-cloze-id="c1"');
    expect(out).toContain("ATP");
  });

  it("allows safe images and strips data/javascript sources", () => {
    const out = sanitizeCardHtml(
      '<img src="https://cdn.example.com/a.png" alt="diagram" onerror="alert(1)"><img src="data:text/html;base64,xx">',
    );
    expect(out).toContain('src="https://cdn.example.com/a.png"');
    expect(out).toContain('alt="diagram"');
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("data:text/html");
  });

  it("keeps a > inside an attribute value as part of the value", () => {
    // What a DOM that leaves < and > alone in attributes serializes for `$p > 0.05$`.
    const out = sanitizeCardHtml(
      '<p>If <span data-latex-formula="p > 0.05" data-type="latex-inline" class="dh-latex-inline">x</span> then</p>',
    );
    expect(out).toBe(
      '<p>If <span data-latex-formula="p &gt; 0.05" data-type="latex-inline" class="dh-latex-inline">x</span> then</p>',
    );
    expect(
      sanitizeCardHtml('<span data-cloze-id="c1" data-cloze-hint="a <b> & \'c\'" class="dh-cloze">x</span>'),
    ).toBe('<span data-cloze-id="c1" data-cloze-hint="a &lt;b&gt; & \'c\'" class="dh-cloze">x</span>');
    expect(sanitizeCardHtml("<img src='https://cdn.example.com/a.png' alt='a > b'>")).toBe(
      '<img src="https://cdn.example.com/a.png" alt="a &gt; b">',
    );
  });

  it("does not let an attribute value open a tag or add an attribute", () => {
    const attacks = [
      '<span data-cloze-hint="x"><img src=x onerror=alert(1)>" class="dh-cloze">t</span>',
      '<span data-cloze-hint="x><img src=x onerror=alert(1)>">t</span>',
      '<span data-cloze-hint=\'x" onmouseover="alert(1)\'>t</span>',
      '<a href="https://example.com" title="><script>alert(1)</script>">t</a>',
      '<img alt="a" src="https://cdn.example.com/a.png" title=">" onerror="alert(1)">',
      '<p title="unclosed><img src=x onerror=alert(1)>t</p>',
    ];
    // Whatever is left of the attack is text or an escaped value, never markup.
    for (const attack of attacks) expectInert(sanitizeCardHtml(attack));
  });

  it("ends a tag with an unclosed quote at its first >", () => {
    expect(sanitizeCardHtml('<p class="a>one</p><p>two</p>')).toBe('<p class="&quot;a">one</p><p>two</p>');
  });

  it("leaves card text that only looks like a handler or a script address alone", () => {
    for (const html of [
      "<p>Symptom onset = 2 days; let one = 1</p>",
      "<p>Set only = true, once=2 and online = 'yes'</p>",
      '<p>Write href="javascript:void(0)" or onclick="go()" in the template</p>',
      "<p>Dose: on = 5 mg, off = 0 mg</p><ul><li>onset=acute</li></ul>",
      '<span data-cloze-id="c1" data-cloze-hint="onset = when" class="dh-cloze">x</span>',
    ]) {
      expect(sanitizeCardHtml(html)).toBe(html);
    }
  });

  it("drops an event handler however it is quoted or spaced", () => {
    const handlers = [
      'onclick="alert(1)"',
      "onclick='alert(1)'",
      "onclick=alert(1)",
      "ONCLICK=alert(1)",
      "OnMouseOver = \"alert(1)\"",
      "onclick\n=\n'alert(1)'",
      "onclick=`alert(1)`",
      'onerror="alert(&quot;1&quot;)"',
      "on:click=alert(1)",
    ];
    for (const handler of handlers) {
      for (const html of [
        `<p ${handler}>t</p>`,
        `<p class="a" ${handler}>t</p>`,
        `<p class="a"${handler}>t</p>`,
        `<p ${handler} class="a">t</p>`,
        `<p/${handler}>t</p>`,
        `<img src="https://cdn.example.com/a.png" ${handler}>`,
        `<IMG SRC=x ${handler}>`,
        `<svg ${handler}><p>t</p></svg>`,
      ]) {
        const out = sanitizeCardHtml(html);
        expectInert(out);
        expect(out).not.toMatch(/alert/);
      }
    }
  });

  it("keeps the strokes a formula is drawn with, and nothing else an SVG can carry", () => {
    const arrow =
      `<span class="hide-tail" style="height:0.522em;min-width:1.469em;">` +
      `<svg xmlns="http://www.w3.org/2000/svg" width='400em' height='0.522em' viewBox='0 0 400000 522' preserveAspectRatio='xMaxYMin slice'>` +
      `<path d='M0 241v40h399891c-47.3 35.3-84 78-110 128z'/></svg></span>`;
    const out = sanitizeCardHtml(arrow);
    expect(out).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="400em" height="0.522em" viewBox="0 0 400000 522"');
    expect(out).toContain('<path d="M0 241v40h399891c-47.3 35.3-84 78-110 128z"></path></svg>');
    expect(sanitizeCardHtml(`<svg width='100%' height='100%'><line x1='0' y1='0' x2='100%' y2='100%' stroke-width='0.046em'/></svg>`)).toBe(
      `<svg width="100%" height="100%"><line x1="0" y1="0" x2="100%" y2="100%" stroke-width="0.046em"></line></svg>`,
    );

    for (const html of [
      `<svg onload=alert(1)><path d="M0 0" onclick="alert(1)"/></svg>`,
      `<svg><script>alert(1)</script></svg>`,
      `<svg><foreignObject><iframe src="javascript:alert(1)"></iframe></foreignObject></svg>`,
      `<svg><use href="data:image/svg+xml,<svg onload=alert(1)>"/></svg>`,
      `<svg><a xlink:href="javascript:alert(1)"><path d="M0 0"/></a></svg>`,
      `<svg><animate attributeName="href" values="javascript:alert(1)"/><set onbegin="alert(1)"/></svg>`,
      `<svg><style><img src=x onerror=alert(1)></style></svg>`,
      `<svg><path d="M0 0"><img src=x onerror=alert(1)></path></svg>`,
      `<svg><![CDATA[<img src=x onerror=alert(1)>]]></svg>`,
    ]) {
      const safe = sanitizeCardHtml(html);
      expectInert(safe);
      expect(safe).not.toMatch(/onload|onclick|onerror|onbegin|javascript:|<script|<foreignObject|<use|<animate|<set|<style|<iframe|xlink/i);
    }
  });

  it("drops a script address however it is disguised, and keeps ordinary ones", () => {
    const scripts = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "  javascript:alert(1)",
      "java\tscript:alert(1)",
      "java&#09;script:alert(1)",
      "java&#x0A;script:alert(1)",
      "&#106;avascript:alert(1)",
      "&#106avascript:alert(1)",
      "&#x6A;avascript:alert(1)",
      "javascript&colon;alert(1)",
      "java&Tab;script&colon;alert(1)",
      "\u0001javascript:alert(1)",
      "vbscript:msgbox(1)",
    ];
    for (const address of scripts) {
      for (const html of [
        `<a href="${address}">t</a>`,
        `<a href='${address}'>t</a>`,
        `<a target="_blank" href="${address}" rel="x">t</a>`,
        `<img src="${address}">`,
        `<audio src="${address}"></audio>`,
      ]) {
        const out = sanitizeCardHtml(html);
        expectInert(out);
        expect(out).not.toMatch(/href|src/);
      }
    }
    expect(sanitizeCardHtml(`<img src="data:image/svg+xml,<svg onload=alert(1)>">`)).toBe("<img>");

    for (const html of ['<img src="https://cdn.example.com/a.png">']) {
      expect(sanitizeCardHtml(html)).toBe(html);
    }
    for (const href of ["https://example.com/javascript:guide?x=1&amp;y=2", "mailto:a@example.com"]) {
      expect(sanitizeCardHtml(`<a href="${href}">t</a>`)).toBe(
        `<a href="${href}" target="_blank" rel="noopener noreferrer">t</a>`,
      );
    }
  });

  it("keeps only http(s) and mailto links, opening in a new tab", () => {
    for (const href of [
      "/decks?deck=1#javascript:",
      "data:text/html,<b>x</b>",
      "file:///etc/passwd",
      "ftp://example.com",
      "tel:123",
      "dekki://decks",
      "#top",
      "https://exa mple.com",
    ]) {
      expect(sanitizeCardHtml(`<a href="${href}">t</a>`)).toBe("<a>t</a>");
    }
    // The page's own target and rel never come through.
    expect(
      sanitizeCardHtml('<a href="https://example.com" target="_self" rel="opener">t</a>'),
    ).toBe('<a href="https://example.com" target="_blank" rel="noopener noreferrer">t</a>');
  });

  it("turns a tag that is never closed into text", () => {
    const unclosed = [
      "<p>t</p><img src=x onerror=alert(1)",
      '<p>t</p><a href="javascript:alert(1)" class="a',
      "text <b onclick=alert(1) and <i onmouseover=alert(2)",
      "<p>t</p><script",
    ];
    for (const html of unclosed) {
      const out = sanitizeCardHtml(html);
      expectInert(out);
      // Even with markup after it (as when a page appends to it), no tag forms.
      expectInert(`${out}>`);
      expectInert(`${out}"><p>after</p>`);
    }
    expect(sanitizeCardHtml("<p>t</p><img src=x onerror=alert(1)")).toBe("<p>t</p>&lt;img src=x onerror=alert(1)");
    // A complete tag before the unclosed one is still rebuilt.
    expect(sanitizeCardHtml('<p onclick="x">a</p> 5 <6 and more')).toBe("<p>a</p> 5 &lt;6 and more");
  });
});

/** Parsed as a browser would parse it, the HTML has no script, no handler and no script address. */
function expectInert(html: string) {
  const div = document.createElement("div");
  div.innerHTML = html;
  div.querySelectorAll("*").forEach((element) => {
    expect(element.tagName).not.toBe("SCRIPT");
    expect(element.getAttributeNames().filter((name) => /^on/i.test(name))).toEqual([]);
    for (const name of ["href", "src"]) {
      const address = (element.getAttribute(name) ?? "").replace(/[\u0000- ]/g, "").toLowerCase();
      expect(address.startsWith("javascript:") || address.startsWith("vbscript:")).toBe(false);
    }
  });
}
