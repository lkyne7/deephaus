Original chemistry passages, one generation chunk each (5,400–5,800 characters), for checking chemistry card generation beyond the two chemistry passages in ../subjects. Each is typed the way a different kind of source arrives:

- redox-electrochemistry.md: lecture notes typed plainly (H2SO4, Fe3+, ->)
- acids-bases-buffers.md: LaTeX with \mathrm, a pKa table and a worked example
- periodicity-bonding.md: Unicode subscripts and superscripts, a VSEPR table
- organic-reactions.md: a reaction summary sheet with named reactions and tests
- qualitative-analysis.md: Unicode ions, flame tests, precipitates, gas tests, solubility rules
- energetics-kinetics.md: LaTeX, with calorimetry, Hess's law and Arrhenius worked examples

tests/launch/chemistry-cards.test.ts reads them to check that chemistry is detected however its formulas are typed, and that no other subject in ../subjects is taken for chemistry.

Rerun the chemistry check, with and without the chemistry rules (packages/llm/src/subject-rules.ts):

```bash
cd packages/llm
./node_modules/.bin/tsx scripts/compare-models.ts ../../tests/fixtures/subjects/general-chemistry.md ../../tests/fixtures/subjects/organic-chemistry.md ../../tests/fixtures/chemistry/*.md \
  --models gpt-6-luna@medium,gpt-6.1-terra@medium,gpt-6.2-sol@medium --label with-rules --env-file ../../apps/web/.env.local --out ../../test-results/chemistry/with-rules
./node_modules/.bin/tsx scripts/compare-models.ts ../../tests/fixtures/subjects/general-chemistry.md ../../tests/fixtures/subjects/organic-chemistry.md ../../tests/fixtures/chemistry/*.md \
  --models gpt-6-luna@medium,gpt-6.1-terra@medium,gpt-6.2-sol@medium --label without-rules --no-subject-rules --env-file ../../apps/web/.env.local --out ../../test-results/chemistry/without-rules
./node_modules/.bin/tsx scripts/grade-cards.ts ../../test-results/chemistry/without-rules/results.json ../../test-results/chemistry/with-rules/results.json --env-file ../../apps/web/.env.local --out ../../test-results/chemistry/grades
node ../rich-text/scripts/check-card-rendering.mjs ../../test-results/chemistry/with-rules/results.json
```

Watch the card count as well as the grades: the rules decide which cards are written, and the count must stay with the Detail level and the density of the notes (5 cards per 1,000 words at Medium for prose, up to 15 for notes that are mostly lists and tables, as these passages are; see packages/shared/src/card-density.ts). A first version of the rules asked for a card per reaction and per table row and made ten times as many cards.
