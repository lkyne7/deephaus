import { describe, expect, it } from 'vitest';
import {
  buildExamTagIndex,
  coveringTag,
  examCoverageNote,
  searchExamTags,
  toggleExamTag,
} from '../lib/exam-tags';

const OPTIONS = [
  { tag: 'Cardio', count: 3 },
  { tag: 'Cardio::AF', count: 2 },
  { tag: 'Cardio::AF::Rate', count: 1 },
  { tag: 'Cardio::Flutter', count: 1 },
  { tag: 'Renal', count: 4 },
];

describe('exam tag picker', () => {
  it('indexes the tree by path in tree order', () => {
    const index = buildExamTagIndex(OPTIONS);
    expect(index.roots.map((node) => [node.path, node.count])).toEqual([
      ['Cardio', 3],
      ['Renal', 4],
    ]);
    expect(index.byPath.get('Cardio::AF')?.children.map((node) => node.name)).toEqual(['Rate']);
    expect(index.paths).toEqual([
      'Cardio',
      'Cardio::AF',
      'Cardio::AF::Rate',
      'Cardio::Flutter',
      'Renal',
    ]);
  });

  it('lets a tag cover its subtags', () => {
    let selected = toggleExamTag(new Set(), 'Cardio::AF');
    selected = toggleExamTag(selected, 'Cardio::Flutter');
    selected = toggleExamTag(selected, 'Renal');
    // Ticking the parent drops the subtags it now covers.
    selected = toggleExamTag(selected, 'Cardio');
    expect([...selected].sort()).toEqual(['Cardio', 'Renal']);
    expect(coveringTag(selected, 'Cardio::AF::Rate')).toBe('Cardio');
    expect(coveringTag(selected, 'Cardio')).toBeNull();
    expect(coveringTag(selected, 'Cardiology')).toBeNull();
    // A covered subtag can't be ticked on its own.
    expect([...toggleExamTag(selected, 'Cardio::AF')].sort()).toEqual(['Cardio', 'Renal']);
    // A lookalike name isn't a subtag.
    expect([...toggleExamTag(new Set(['Cardio::AF']), 'Cardio::A')].sort()).toEqual([
      'Cardio::A',
      'Cardio::AF',
    ]);
    expect([...toggleExamTag(selected, 'Cardio')]).toEqual(['Renal']);
  });

  it('searches names first, then paths, ignoring case', () => {
    const { paths } = buildExamTagIndex(OPTIONS);
    expect(searchExamTags(paths, 'af')).toEqual(['Cardio::AF', 'Cardio::AF::Rate']);
    expect(searchExamTags(paths, ' CARDIO ')).toEqual([
      'Cardio',
      'Cardio::AF',
      'Cardio::AF::Rate',
      'Cardio::Flutter',
    ]);
    expect(searchExamTags(paths, '   ')).toEqual([]);
    expect(searchExamTags(paths, 'a', 2)).toHaveLength(2);
  });

  it('says how decks and tags combine', () => {
    expect(examCoverageNote(2, 0)).toBeNull();
    expect(examCoverageNote(0, 1)).toBe('Cards from every deck with this tag or its subtags.');
    expect(examCoverageNote(1, 2)).toBe(
      'Only cards in the chosen deck with any of these tags or their subtags.',
    );
  });
});
