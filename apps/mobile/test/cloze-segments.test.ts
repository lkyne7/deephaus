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

describe('formulas and deletions together', () => {
  it('keeps a formula with braces whole inside the deletion that hides it', () => {
    expect(parseSegments('Ammonia is {{c1::$\\ce{NH3}$}} and iron(III) is {{c2::$\\ce{Fe^3+}$::ion}}.')).toEqual([
      { kind: 'text', value: 'Ammonia is ', marks: {} },
      { kind: 'cloze', ord: 1, answer: '$\\ce{NH3}$', hint: undefined, marks: {} },
      { kind: 'text', value: ' and iron(III) is ', marks: {} },
      { kind: 'cloze', ord: 2, answer: '$\\ce{Fe^3+}$', hint: 'ion', marks: {} },
      { kind: 'text', value: '.', marks: {} },
    ]);
    expect(parseSegments('{{c1::$\\frac{dy}{dx}$}}')).toEqual([
      { kind: 'cloze', ord: 1, answer: '$\\frac{dy}{dx}$', hint: undefined, marks: {} },
    ]);
    // The hidden formula is itself read as a formula when the answer is drawn.
    expect(parseSegments('$\\ce{NH3}$')).toEqual([{ kind: 'math', formula: '\\ce{NH3}', marks: {} }]);
  });

  it('keeps a deletion inside a formula with the formula', () => {
    const text = 'Haber: $\\ce{N2 + 3H2 <=> 2{{c1::NH3}}}$ at {{c2::450 °C}}';
    expect(parseSegments(text)).toEqual([
      { kind: 'text', value: 'Haber: ', marks: {} },
      { kind: 'math', formula: '\\ce{N2 + 3H2 <=> 2{{c1::NH3}}}', marks: {} },
      { kind: 'text', value: ' at ', marks: {} },
      { kind: 'cloze', ord: 2, answer: '450 °C', hint: undefined, marks: {} },
    ]);
  });

  it('draws a deletion inside a formula as a blank, its answer, or plain', async () => {
    const { formulaInClozeMode } = await import('../lib/cloze-segments');
    const formula = '\\ce{N2 + 3{{c2::H2}} <=> 2{{c1::NH3::product}}}';
    expect(formulaInClozeMode(formula, { mode: 'hidden', activeClozeOrd: 1, studyView: true })).toBe(
      '\\ce{N2 + 3H2 <=> 2\\text{[product]}}',
    );
    expect(formulaInClozeMode(formula, { mode: 'hidden', activeClozeOrd: 2, studyView: true })).toBe(
      '\\ce{N2 + 3\\text{[...]} <=> 2NH3}',
    );
    expect(formulaInClozeMode(formula, { mode: 'revealed', activeClozeOrd: 1, studyView: true })).toBe(
      '\\ce{N2 + 3H2 <=> 2NH3}',
    );
    expect(formulaInClozeMode(formula, { mode: 'list' })).toBe('\\ce{N2 + 3\\text{[...]} <=> 2\\text{[product]}}');
    expect(formulaInClozeMode('K_c = \\frac{[{{c1::NH3}}]^2}{[N2][H2]^3}', { mode: 'hidden', activeClozeOrd: 1 })).toBe(
      'K_c = \\frac{[\\text{[...]}]^2}{[N2][H2]^3}',
    );
    expect(formulaInClozeMode('x^2', { mode: 'hidden', activeClozeOrd: 1 })).toBe('x^2');
  });

  it('steps through the deletions of a formula one by one', async () => {
    const { countAskedClozes, countFormulaClozes, formulaInClozeMode } = await import('../lib/cloze-segments');
    const formula = '\\ce{{{c1::CH4}} + 2{{c1::O2}} -> {{c1::CO2}} + 2H2O}';
    expect(countFormulaClozes(formula, 1)).toBe(3);
    expect(countAskedClozes(`Burning: $${formula}$ gives {{c1::heat}}`, 1)).toBe(4);
    let step = 0;
    expect(
      formulaInClozeMode(formula, { mode: 'hidden', activeClozeOrd: 1, studyView: true, shownStep: () => step++ < 2 }),
    ).toBe('\\ce{CH4 + 2O2 -> \\text{[...]} + 2H2O}');
    expect(step).toBe(3);
  });

  it('leaves a display formula with the deletion that hides it', async () => {
    const { splitMathBlocks } = await import('../lib/math-svg');
    expect(splitMathBlocks('Rate law:\n\n$$r = k[A]^2$$\n\nso it is second order')).toEqual([
      { type: 'text', value: 'Rate law:\n\n' },
      { type: 'math', formula: 'r = k[A]^2' },
      { type: 'text', value: '\n\nso it is second order' },
    ]);
    expect(splitMathBlocks('Arrhenius: {{c1::$$k = Ae^{-E_a/RT}$$}}')).toEqual([
      { type: 'text', value: 'Arrhenius: {{c1::$$k = Ae^{-E_a/RT}$$}}' },
    ]);
    expect(parseSegments('Arrhenius: {{c1::$$k = Ae^{-E_a/RT}$$}}')[1]).toMatchObject({
      kind: 'cloze',
      answer: '$$k = Ae^{-E_a/RT}$$',
    });
  });

  it('reads two prices around a deletion as prices', () => {
    const kinds = parseSegments('It rose from $5 to {{c1::$10}} in a year').map((segment) => segment.kind);
    expect(kinds).toEqual(['text', 'cloze', 'text']);
  });
});

describe('splitFormulas', () => {
  it('splits tutor prose at its formulas and nothing else', async () => {
    const { splitFormulas } = await import('../lib/cloze-segments');
    expect(splitFormulas('Sulfuric acid, $\\ce{H2SO4}$, gives $\\ce{2H+}$ **per** molecule.')).toEqual([
      { kind: 'text', value: 'Sulfuric acid, ' },
      { kind: 'math', formula: '\\ce{H2SO4}' },
      { kind: 'text', value: ', gives ' },
      { kind: 'math', formula: '\\ce{2H+}' },
      { kind: 'text', value: ' **per** molecule.' },
    ]);
    expect(splitFormulas('It costs $5 now and $8 later, or \\$3 used.')).toEqual([
      { kind: 'text', value: 'It costs $5 now and $8 later, or $3 used.' },
    ]);
    expect(splitFormulas('No formulas here')).toEqual([{ kind: 'text', value: 'No formulas here' }]);
    expect(splitFormulas('')).toEqual([]);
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
