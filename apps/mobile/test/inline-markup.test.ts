import { describe, expect, it } from 'vitest';
import { inlineMarkupToPlainText, parseInlineMarkup } from '../lib/inline-markup';
import { plainCardText } from '../lib/card-preview';

describe('parseInlineMarkup', () => {
  it('reads an underlined bold cue letter the way Anki mnemonic decks write it', () => {
    expect(parseInlineMarkup('<u>**P**</u>urkinje fibers')).toEqual([
      { text: 'P', marks: { underline: true, bold: true } },
      { text: 'urkinje fibers', marks: {} },
    ]);
  });

  it('handles the editor marks and Anki HTML tags', () => {
    expect(parseInlineMarkup('*a* ~~b~~ <sup>2</sup> <b>c</b> <i>d</i>')).toEqual([
      { text: 'a', marks: { italic: true } },
      { text: ' ', marks: {} },
      { text: 'b', marks: { strike: true } },
      { text: ' ', marks: {} },
      { text: '2', marks: { sup: true } },
      { text: ' ', marks: {} },
      { text: 'c', marks: { bold: true } },
      { text: ' ', marks: {} },
      { text: 'd', marks: { italic: true } },
    ]);
  });

  it('keeps a plain colour and ignores other CSS', () => {
    expect(parseInlineMarkup('<span style="color:#c00">red</span>')).toEqual([
      { text: 'red', marks: { color: '#c00' } },
    ]);
    expect(parseInlineMarkup('<span style="color:url(x)">x</span>')).toEqual([{ text: 'x', marks: {} }]);
  });

  it('turns <br> into a line break and decodes entities', () => {
    expect(inlineMarkupToPlainText('a<br>b &lt;tag&gt; AT&amp;T&nbsp;x')).toBe('a\nb <tag> AT&T x');
  });

  it('leaves ordinary text alone', () => {
    expect(inlineMarkupToPlainText('2 * 3 * 4, snake_case_name, a < b, $5')).toBe(
      '2 * 3 * 4, snake_case_name, a < b, $5',
    );
    expect(inlineMarkupToPlainText('an <unknown> tag and a lone <u> stay')).toBe(
      'an <unknown> tag and a lone <u> stay',
    );
  });

  it('keeps placeholder characters for deletions intact', () => {
    expect(parseInlineMarkup('**0** and 1')).toEqual([
      { text: '0', marks: { bold: true } },
      { text: ' and 1', marks: {} },
    ]);
  });
});

describe('plainCardText', () => {
  it('strips underline and bold from a mnemonic deletion', () => {
    expect(plainCardText('{{c1::<u>**P**</u>urkinje}}')).toBe('{{c1::Purkinje}}');
  });
});

describe('parseInlineMarkup: links', () => {
  it('reads a Markdown link as a link mark', () => {
    expect(parseInlineMarkup('See [the guide](https://example.com/a?b=1) now')).toEqual([
      { text: 'See ', marks: {} },
      { text: 'the guide', marks: { link: 'https://example.com/a?b=1' } },
      { text: ' now', marks: {} },
    ]);
  });

  it('unescapes link text the editor escaped', () => {
    expect(parseInlineMarkup('[set \\[1\\]](https://x.org/Set_%28m%29)')).toEqual([
      { text: 'set [1]', marks: { link: 'https://x.org/Set_%28m%29' } },
    ]);
  });

  it('reads an address with parentheses, as older cards stored it', () => {
    expect(parseInlineMarkup('[set](https://en.wikipedia.org/wiki/Set_(mathematics)) x')).toEqual([
      { text: 'set', marks: { link: 'https://en.wikipedia.org/wiki/Set_(mathematics)' } },
      { text: ' x', marks: {} },
    ]);
  });

  it('keeps mailto links and HTML anchors with a safe address', () => {
    expect(parseInlineMarkup('[mail](mailto:a@example.com)')).toEqual([
      { text: 'mail', marks: { link: 'mailto:a@example.com' } },
    ]);
    expect(parseInlineMarkup('<a href="https://example.com/?a=1&amp;b=2">x</a>')).toEqual([
      { text: 'x', marks: { link: 'https://example.com/?a=1&b=2' } },
    ]);
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///x', '/relative', '&#106;avascript:alert(1)'])(
    'shows an unsafe link as plain text: %s',
    (href) => {
      expect(parseInlineMarkup(`[x](${href})`)).toEqual([{ text: 'x', marks: {} }]);
      expect(parseInlineMarkup(`<a href="${href}">x</a>`)).toEqual([{ text: 'x', marks: {} }]);
    },
  );

  it('does not read an image or an escaped bracket as a link', () => {
    expect(parseInlineMarkup('![alt](https://cdn.example.com/a.png)').some((run) => run.marks.link)).toBe(false);
    expect(inlineMarkupToPlainText('\\[x](https://example.com)')).toBe('[x](https://example.com)');
  });

  it('combines a link with the formatting around and inside it', () => {
    expect(parseInlineMarkup('**[a *b*](https://example.com)**')).toEqual([
      { text: 'a ', marks: { bold: true, link: 'https://example.com' } },
      { text: 'b', marks: { bold: true, italic: true, link: 'https://example.com' } },
    ]);
  });

  it('previews a link by its text', () => {
    expect(plainCardText('By {{c1::[Ada](https://example.com/ada)::who}} and [mail](mailto:a@x.org)')).toBe(
      'By {{c1::Ada::who}} and mail',
    );
  });
});
