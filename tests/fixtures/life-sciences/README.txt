Original life-sciences passages for checking card generation. None is copied from a textbook. ../subjects/cell-biology-genetics.md belongs with them.

tests/launch/medical-cards.test.ts reads them to check that biology is not taken for medicine and is written with the general rules at the usual card rate.

Biology has no rules of its own. Two versions were tried on 2026-12-10 over these seven passages, three rounds each, with two judges. Blind votes, rules to no rules:

- first version (how and why before names): Medium 25-17, High 17-25
- second version (core facts first): Medium 17-25, High 17-25
- Low's short version, all six rounds: 55-29, but 11-17 where the two decks were within 15% of the same size

Both made High about 1.4 s slower per section. To try again, add the rules to packages/llm/src/subject-rules.ts, run compare-models.ts with and without `--no-subject-rules` at the same moment, and grade with `grade-medical-cards.ts --field life-sciences --pairs ...`. Run at least three rounds: the first version won its first round 29-13 and drew its third.
