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
