Original study passages in 22 subjects, one generation chunk each (5,000–5,800 characters), for checking that card generation works for every kind of student. Maths and chemistry are written in LaTeX the way PDF extraction produces it; programming has fenced code; accounting and economics have dollar amounts.

Rerun the multi-subject check (2026-12-08 found formula clozes broken by cloze clean-up and prices drawn as maths):

```bash
cd packages/llm
./node_modules/.bin/tsx scripts/compare-models.ts ../../tests/fixtures/subjects/*.md --chunks 22 --types basic,cloze \
  --models gpt-6-luna@medium,gpt-6.1-terra@medium,gpt-6.2-sol@medium --env-file ../../apps/web/.env.local --out ../../test-results/subjects
./node_modules/.bin/tsx scripts/grade-cards.ts ../../test-results/subjects/results.json --env-file ../../apps/web/.env.local --out ../../test-results/subjects/grades
node ../rich-text/scripts/check-card-rendering.mjs ../../test-results/subjects/results.json
```

Call `tsx` directly: `pnpm compare-models -- … --env-file` hands `--env-file` to pnpm. Build `@deephaus/rich-text` before the rendering check.
