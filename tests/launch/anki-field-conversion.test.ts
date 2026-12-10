import { describe, expect, it } from "vitest";
import { ankiFieldToText, extractMediaFilenames, rewriteMediaRefs } from "../../packages/apkg/src/anki-html";
import { markdownToAnkiHtml } from "../../packages/apkg/src/anki-markdown";

describe("ankiFieldToText: formulas", () => {
  it("turns MathJax into the $ form cards store", () => {
    expect(ankiFieldToText("What is \\(x^2 + {{c1::y}}\\)?")).toBe("What is $x^2 + {{c1::y}}$?");
    expect(ankiFieldToText("{{c1::\\(\\frac{a}{b}\\)}} of it")).toBe("{{c1::$\\frac{a}{b}$}} of it");
    expect(ankiFieldToText("Then<br>\\[ \\int_0^1 x\\,dx \\]")).toBe("Then\n$$\\int_0^1 x\\,dx$$");
  });

  it("turns the older LaTeX tags into the same form", () => {
    expect(ankiFieldToText("[$]a+b[/$] and [$$]c^2[/$$]")).toBe("$a+b$ and $$c^2$$");
    expect(ankiFieldToText("[latex]\\textbf{x}[/latex]")).toBe("$\\textbf{x}$");
    expect(ankiFieldToText("[latex]so $x=1$ holds[/latex]")).toBe("so $x=1$ holds");
  });

  it("reads a formula's entities and line breaks as Anki stored them, without escaping it", () => {
    expect(ankiFieldToText("\\(a &lt; b &amp; c<br>&gt; d\\)")).toBe("$a < b & c > d$");
    expect(ankiFieldToText("\\(a &lt;b\\) and a &lt;b")).toBe("$a <b$ and a &lt;b");
  });
});

describe("ankiFieldToText: structure", () => {
  it("drops a field's style and script blocks with their contents", () => {
    expect(ankiFieldToText("<style>.a{color:red}</style>Text<script>alert(1)</script> here")).toBe("Text here");
  });

  it("keeps list bullets and numbers", () => {
    expect(ankiFieldToText("Causes:<ul><li>one</li><li><b>two</b></li><li></li></ul>after")).toBe(
      "Causes:\n\n- one\n- two\n\nafter",
    );
    expect(ankiFieldToText("<ol><li>first</li><li><div>second</div></li></ol>")).toBe("1. first\n2. second");
  });

  it("keeps the number a list starts at, through an export and back", () => {
    expect(ankiFieldToText('<ol start="3"><li>third</li><li>fourth</li></ol>')).toBe("3. third\n4. fourth");
    expect(ankiFieldToText(markdownToAnkiHtml("1914. War began"))).toBe("1914. War began");
  });

  it("keeps a > that opens a line as text", () => {
    expect(ankiFieldToText("&gt;90% of cases<br>and 5 &gt; 3")).toBe("&gt;90% of cases\nand 5 > 3");
    expect(ankiFieldToText("<div>&gt; 5 mmol/L</div>")).toBe("&gt; 5 mmol/L");
  });
});

describe("ankiFieldToText: text that Markdown would change", () => {
  it("keeps superscripts and subscripts", () => {
    expect(ankiFieldToText("WBC &gt;10 x 10<sup>9</sup>/L, H<sub>2</sub>O")).toBe(
      "WBC >10 x 10<sup>9</sup>/L, H<sub>2</sub>O",
    );
    expect(ankiFieldToText('{{c1::10<sup style="x"><b>5</b></sup>}} and x<sup>{{c2::2}}</sup>')).toBe(
      "{{c1::10<sup>5</sup>}} and x<sup>{{c2::2}}</sup>",
    );
    // Unclosed, empty, split by a deletion, or inside a formula: the text only.
    expect(ankiFieldToText("a<sup>b, c<sup></sup> {{c1::d<sub>e}}</sub> \\(x<sup>2</sup>\\)")).toBe("ab, c {{c1::de}} $x2$");
    expect(ankiFieldToText(markdownToAnkiHtml("10<sup>9</sup>/L"))).toBe("10<sup>9</sup>/L");
  });

  it("escapes characters that would read as formatting, and only those", () => {
    expect(ankiFieldToText("__init__ runs first<br># of cells")).toBe("\\_\\_init\\_\\_ runs first\n\\# of cells");
    expect(ankiFieldToText("2*3*4")).toBe("2\\*3\\*4");
    expect(markdownToAnkiHtml(ankiFieldToText("2*3*4 and __init__"))).toBe("2*3*4 and __init__");
    for (const plain of ["snake_case_name", "5 * 3", "int *p", "see [1]", "https://e.com/a_b_c", "{{c1::a_b}} *"]) {
      expect(ankiFieldToText(plain)).toBe(plain);
    }
    expect(ankiFieldToText('<img src="_a_b_.png"> *x*')).toBe('<img src="_a_b_.png"> \\*x\\*');
  });
});

describe("Anki media filenames", () => {
  it("imports a filename with an apostrophe", () => {
    const text = ankiFieldToText("<div>Sign</div><img src=\"Crohn's disease.jpg\">");
    expect(text).toBe("Sign\n<img src=\"Crohn's disease.jpg\">");
    expect(extractMediaFilenames(text)).toEqual(["Crohn's disease.jpg"]);
    expect(rewriteMediaRefs(text, new Map([["Crohn's disease.jpg", "https://cdn.test/x.jpg"]]))).toBe(
      "Sign\n![image](https://cdn.test/x.jpg)",
    );
    expect(extractMediaFilenames("<audio src='a \"b\".mp3'></audio>")).toEqual(['a "b".mp3']);
  });
});

describe("markdownToAnkiHtml", () => {
  it("writes Markdown as the HTML Anki shows", () => {
    expect(markdownToAnkiHtml("Q **bold** and *it*")).toBe("Q <strong>bold</strong> and <em>it</em>");
    expect(markdownToAnkiHtml("line1\nline2\n\nline3")).toBe("<p>line1<br>line2</p>\n<p>line3</p>");
    expect(markdownToAnkiHtml("Causes:\n\n- one\n- two")).toBe("<p>Causes:</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>");
    expect(markdownToAnkiHtml("a < b, AT&T, List&lt;T>")).toBe("a &lt; b, AT&amp;T, List&lt;T&gt;");
    expect(markdownToAnkiHtml(null)).toBe("");
  });

  it("leaves media that is already in Anki's form alone", () => {
    expect(markdownToAnkiHtml('One <img src="deephaus-0001.png" alt="x"> [sound:deephaus-0002.mp3]')).toBe(
      'One <img src="deephaus-0001.png" alt="x"> [sound:deephaus-0002.mp3]',
    );
  });

  it("writes formulas as MathJax, untouched by Markdown", () => {
    expect(markdownToAnkiHtml("Area $a_1 * b_1 < c$ ok")).toBe("Area \\(a_1 * b_1 &lt; c\\) ok");
    expect(markdownToAnkiHtml("$$\n\\int_0^1 x\\,dx\n$$")).toBe("\\[\\int_0^1 x\\,dx\\]");
    expect(markdownToAnkiHtml("costs $5 and {{c1::$10}}")).toBe("costs $5 and {{c1::$10}}");
    expect(markdownToAnkiHtml("`echo $HOME and $PATH`")).toBe("<code>echo $HOME and $PATH</code>");
  });

  it("keeps cloze markers and converts what they hold", () => {
    expect(markdownToAnkiHtml("The {{c1::**mito**chondria}} is {{c2::big::size}}")).toBe(
      "The {{c1::<strong>mito</strong>chondria}} is {{c2::big::size}}",
    );
    expect(markdownToAnkiHtml("{{c1::a_b}} and {{c4::c_d}} *x*")).toBe("{{c1::a_b}} and {{c4::c_d}} <em>x</em>");
    expect(markdownToAnkiHtml("Use `git {{c1::rebase}}` now")).toBe("Use <code>git {{c1::rebase}}</code> now");
  });

  it("keeps a deletion readable by Anki when braces close together", () => {
    // Anki ends a deletion at the first }} it meets.
    expect(markdownToAnkiHtml("{{c1::$\\frac{1}{x^{2}}$}} falls")).toBe("{{c1::\\(\\frac{1}{x^{2} }\\)}} falls");
    expect(markdownToAnkiHtml("$E = {{c1::\\frac{a}{b}}}$")).toBe("\\(E = {{c1::\\frac{a}{b} }}\\)");
    expect(markdownToAnkiHtml("{{c1::set {1,2}}} done")).toBe("{{c1::set {1,2} }} done");
  });
});

describe("markdownToAnkiHtml: dollar amounts", () => {
  it("keeps prices as text and still converts the formula beside them", () => {
    expect(markdownToAnkiHtml("Rent is $12,000 a year and insurance $5,000.")).toBe("Rent is $12,000 a year and insurance $5,000.");
    expect(markdownToAnkiHtml("From $10 to $15, so $\\Delta P = 5$.")).toBe("From $10 to $15, so \\(\\Delta P = 5\\).");
    expect(markdownToAnkiHtml("Rent is \\$12,000 and \\$5,000.")).toBe("Rent is $12,000 and $5,000.");
    expect(markdownToAnkiHtml("$3 \\times 10^8$ m/s")).toBe("\\(3 \\times 10^8\\) m/s");
  });
});
