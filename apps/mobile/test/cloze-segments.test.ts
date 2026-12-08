import { describe, expect, it } from 'vitest';
import { parseSegments } from '../lib/cloze-segments';

describe('parseSegments', () => {
  it('keeps the formatting inside a mnemonic deletion with its answer', () => {
    const text =
      'The function of Purkinje fibers may be remembered with "{{c1::PUSH}}":\n\n' +
      '{{c2::<u>**P**</u>urkinje fibers\n<u>**U**</u>nifying}}';
    const segments = parseSegments(text);
    expect(segments.map((segment) => segment.kind)).toEqual(['text', 'cloze', 'text', 'cloze']);
    expect(segments[3]).toMatchObject({
      kind: 'cloze',
      ord: 2,
      answer: '<u>**P**</u>urkinje fibers\n<u>**U**</u>nifying',
    });
    expect(JSON.stringify(segments)).not.toContain('');
  });

  it('applies formatting around a deletion to the deletion', () => {
    expect(parseSegments('**{{c1::kidney}}** and *x*')).toEqual([
      { kind: 'cloze', ord: 1, answer: 'kidney', hint: undefined, marks: { bold: true } },
      { kind: 'text', value: ' and ', marks: {} },
      { kind: 'text', value: 'x', marks: { italic: true } },
    ]);
  });

  it('still reads formulas and hints', () => {
    expect(parseSegments('$x^2$ is {{c1::area::shape}}')).toEqual([
      { kind: 'math', formula: 'x^2', marks: {} },
      { kind: 'text', value: ' is ', marks: {} },
      { kind: 'cloze', ord: 1, answer: 'area', hint: 'shape', marks: {} },
    ]);
  });

  it('reads a link inside a deletion, keeping the hint', () => {
    const segments = parseSegments('By {{c1::[Ada](https://example.com/ada)::who}} and {{c2::Babbage}}');
    expect(segments.map((segment) => segment.kind)).toEqual(['text', 'cloze', 'text', 'cloze']);
    expect(segments[1]).toMatchObject({
      kind: 'cloze',
      ord: 1,
      answer: '[Ada](https://example.com/ada)',
      hint: 'who',
    });
  });

  it('keeps a hidden deletion apart from a link next to it', () => {
    const segments = parseSegments('[Ada](https://example.com/ada) wrote {{c1::the first program}}');
    expect(segments).toEqual([
      { kind: 'text', value: 'Ada', marks: { link: 'https://example.com/ada' } },
      { kind: 'text', value: ' wrote ', marks: {} },
      { kind: 'cloze', ord: 1, answer: 'the first program', hint: undefined, marks: {} },
    ]);
  });
});

describe('countAskedClozes', () => {
  it('counts each deletion with the asked number', async () => {
    const { countAskedClozes } = await import('../lib/cloze-segments');
    const text = 'Causes: {{c1::gallstones}}, {{c1::ethanol}}, {{c2::trauma}} and {{c1::<u>**S**</u>teroids}}';
    expect(countAskedClozes(text, 1)).toBe(3);
    expect(countAskedClozes(text, 2)).toBe(1);
    expect(countAskedClozes(text, 3)).toBe(0);
  });

  it('reads prices as text and keeps the formula beside them', () => {
    const math = (text: string) =>
      parseSegments(text).filter((segment) => segment.kind === 'math').map((segment) => (segment as { formula: string }).formula);
    const plain = (text: string) =>
      parseSegments(text).map((segment) => (segment.kind === 'text' ? segment.value : `[${segment.kind}]`)).join('');
    expect(math('Rent is $12,000 a year and insurance $5,000.')).toEqual([]);
    expect(plain('Rent is $12,000 a year and insurance $5,000.')).toBe('Rent is $12,000 a year and insurance $5,000.');
    expect(math('The price rose from $10 to $15, so $\\Delta P = 5$.')).toEqual(['\\Delta P = 5']);
    expect(math('$5$ apples, $3 \\times 10^8$ m/s and $10^{-3}$')).toEqual(['5', '3 \\times 10^8', '10^{-3}']);
    expect(math('Rent is \\$12,000 and insurance \\$5,000.')).toEqual([]);
    expect(plain('Rent is \\$12,000 and insurance \\$5,000.')).toBe('Rent is $12,000 and insurance $5,000.');
  });
});
