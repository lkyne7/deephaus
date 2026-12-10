Original medical and health-sciences passages for checking card generation. None is copied from a textbook or guideline. Each is typed the way a different kind of source arrives:

- meningitis-slides.md: terse lecture slides and tables
- dka-protocol.md: a hospital protocol with doses and cut-offs
- nursing-transfusion.md: nursing notes with priorities and safety steps
- renal-physiology.md: preclinical prose
- brachial-plexus-anatomy.md: anatomy with clinical correlates
- anticoagulants-pharmacy.md: pharmacy notes with doses, monitoring and counselling
- chest-pain-resident-notes.md: a resident's shorthand
- brainstem-neuroanatomy.md, kidney-histology.md: preclinical anatomy and histology
- dental-caries.md, shoulder-physiotherapy.md, vitamins-nutrition.md: dentistry, physiotherapy and nutrition, written after the rules were settled, so they test the rules on material the rules were not tuned on

These are test material, not clinical guidance. dka-protocol.md uses older cut-offs on purpose: cards must repeat what the source says, so a changed number is a bug in the card.

tests/launch/medical-cards.test.ts reads them to check that medicine is detected, that no other subject in ../subjects or ../chemistry is taken for it, and how many cards the passages are given.

Compare cards with and without the medical rules (packages/llm/src/medical-rules.ts):

```bash
cd packages/llm
./node_modules/.bin/tsx scripts/compare-models.ts ../../tests/fixtures/medicine/*.md \
  --models gpt-6-luna@medium,gpt-6.1-terra@medium,gpt-6.2-sol@medium --label with-rules --env-file ../../apps/web/.env.local --out ../../test-results/medicine/with-rules
```

Add `--quality low` when running the Low model (gpt-6-luna), which gets a shorter version of the rules. Add `--no-subject-rules --label without-rules` and another `--out` for the other side. That removes the rules but keeps the higher card rate for medical text (MEDICAL_CARD_SCALE in packages/shared/src/card-density.ts).

Then grade both sides the way a medical educator would, with blind votes between them:

```bash
./node_modules/.bin/tsx scripts/grade-medical-cards.ts ../../test-results/medicine/without-rules/results.json ../../test-results/medicine/with-rules/results.json \
  --pairs without-rules,with-rules --env-file ../../apps/web/.env.local --out ../../test-results/medicine/grades
```

Votes favour the larger set, so compare sides with similar counts. Watch the count at Low as well as the grades. Two phrases that sounded harmless ("medical material nearly always has enough to reach the target" and "write both as separate cards") together doubled the cards from one set of passages, from about 130 to 270.
