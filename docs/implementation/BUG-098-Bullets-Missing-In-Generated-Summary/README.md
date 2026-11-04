# BUG-098: Sections configured as BULLETS come out as prose in the final note

| Field | Value |
|---|---|
| Status | Review (deployed `dev-6085c473`; verified on voiced cluster notes; awaiting owner closure) |
| Approval | 2026-11-04, Tap Huynh: "Go, as recommended". OD-1 to OD-4 accepted as recommended |
| Type | bugfix |
| Tier | Major: crosses the gateway (`packages/applications`) and the harness (`apps/harness`) |
| Source | https://github.com/ArcaAI/project-hope/issues/98 (karanarca, 2026-11-03; assignee dohuta) |
| Related | TASK-1107 F2 (section instruction on the plan heading), TASK-1092 w6a (template rules), [[owner-document-templates-frozen]] |

## Requirement Analysis

Reported: the Hematology new-visit template sets `presenting_complaints` to `BULLETS`, with instructions to number the complaints by recency, and the generated summary does not keep that structure.

### Acceptance criteria

- **AC-1** Given a template section with `form: BULLETS`, when the gateway composes a note plan, then that plan heading carries `form: "BULLETS"`. A `PROSE` section and a plan with no template carry no bullet form.
- **AC-2** Given a `BULLETS` heading, when the harness builds that section's response format, then the description asks for one item per line. Other forms keep today's description.
- **AC-3** Given a `BULLETS` section the model wrote as running text, when the note is stored, then each item is on its own `- ` line.
- **AC-4** Given a `BULLETS` section with lines already marked `-`, `*`, `•` or `1.`, when the note is stored, then those markers and that order are kept.
- **AC-5** Given a sentence with an earlier-record label such as `Earlier record (2026-10-30): A; B`, when it is split, then no resulting item loses its label.
- **AC-6** Given a citation on a clause, when it is split, then no item ends up without the citation that supported it, and none gains a citation it did not have. `sources` in the stored document is unchanged.
- **AC-7** Given `Not discussed`, the section-not-generated marker, or a preserved section on a regenerate, when the note is stored, then that text is byte-identical to today.
- **AC-8** Given an already formatted section, when the pass runs again, then the text does not change.
- **AC-9** Given a plan with no `form` on its headings (composed before this change), when it executes, then the note is byte-identical to today.

### Out of scope

- Any Document template change (frozen by owner rule, 2026-10-18).
- The live draft (`live-documentation`), which has its own prompt path. Raised as a question below.
- Enforcing "descending order of recency". Order is clinical judgement and stays with the model.
- Rewriting notes already stored.
- ALaaS styling of numbered lines.

### Assumptions

- The issue's screenshot was not opened; the seeded Hematology template matches its description (`seed/30-arcaai-uat-content.generated.ts:5692`).
- Both consumers read plain `- ` lines: ALaaS `CaseNoteDocument.jsx:263` was read. The admin-console `case-note-column.tsx` was not, and is checked at the gate.

## Current State Evaluation

The form is dropped before the final note is generated, so the model is never told about it.

| Step | Code | What happens to `form` |
|---|---|---|
| Compile | `document-template-compiler.ts:195` | Adds "(bullet points)" to `promptInstruction` |
| Prompt consumer | `live-documentation.service.ts` | The only consumer of `promptInstruction`. The final-note plan path does not use it |
| Plan composition | `note-input-composer.service.ts:2418` (`resolveHeadings`) | Copies `key`, `title`, `instruction`. **`form` is dropped here** |
| Plan contract | `note-plan.types.ts:168`, `note_plan/models.py:146` | No `form` field. `noteHeadingSchema` is `.strict()`; the harness uses `extra="ignore"` |
| Response format | `executor.py:section_response_format` | Each section is a plain string; the description repeats the instruction only |
| Merge | `merge.py:157` | A string passes through as written; bullets appear only if the model returned a list |
| Post-pass | `executor.py:870-942` | Works on sentences and can write further sentences in. Line structure is preserved, not created |

Evidence: `TASK-1118…/10-alaas-e2e/alaas-HEME-1793582747823/S2-E2-case-note.md` shows the Hematology sections as `Earlier record (2026-10-30): Heavy periods continue; Tiredness; …` on one line. 34 of the 51 stored notes have any list line at all (a coarse check).

Correction to the 2026-11-04 triage: it described `BULLETS` as a prompt hint. On the final-note path it is not even that.

## Implementation Plan

Fix both ends. The prompt change gives better items, and the code pass guarantees the shape, because the model is small and the post-pass adds sentences after it answers.

Work happens in a worktree off `dev-2.3`, because the primary checkout has another active writer.

### File order

1. `packages/applications/.../note-composition/note-plan.types.ts`: optional `form` on `noteHeadingSchema`, `BULLETS` only.
2. `.../note-composition/note-input-composer.service.ts`: `resolveHeadings` carries it, reading `form` from the compiled template. If the compiled checklist does not expose `form`, add it in `document-template-compiler.ts`, an additive output change.
3. `tests/contracts/note-plan.fixture.json` + parity tests: one plan with a `BULLETS` heading.
4. `apps/harness/.../note_plan/models.py`: optional `form`.
5. `apps/harness/.../note_plan/executor.py`: `_section_description` adds the one-item-per-line sentence.
6. `apps/harness/.../note_plan/section_form.py` (new): pure `format_bullet_sections`.
7. `executor.py`: call it after the dated step (line 942) and before the markers (line 945), for written keys only. Every check has then already read the sentences as they are today.

### Formatting rules

For each `BULLETS` section the call wrote:

1. A line that already has a list marker stays as it is.
2. A line ending in `:` with no other text stays as a sub-heading (ALaaS renders it as one).
3. Any other line splits on sentence boundaries using the post-pass's own splitter; each sentence becomes an item.
4. A sentence splits further on `; ` per OD-1 and OD-2.
5. Items get the `- ` marker.

### Rollout

The harness ignores unknown fields and treats a missing `form` as no formatting, so either side can deploy first. Plan payload changes are additive; `workflows.py` is not touched. `digestOf` hashes section keys and instructions, not the whole heading. It gets a `forms:` line only when a heading carries a form, matching the TASK-1107 precedent: a plan with no form keeps its digest, and a template that changes form is a different plan.

### Test list

| AC | Test | File |
|---|---|---|
| AC-1 | Heading carries `BULLETS`; `PROSE` does not | `note-input-composer.section-form.bug098.test.ts` (new) |
| AC-1 | Schema accepts `BULLETS`, refuses an unknown value | `tests/contracts/note-plan-parity.contract.test.ts` |
| AC-1 | Python parses the new fixture plan | `test_fixture_parity_task1045.py` |
| AC-2 | Description asks for one item per line only on `BULLETS` | `test_section_form_bug098.py` (new) |
| AC-3 to AC-6, AC-8 | Pure function cases, including the HEME evidence line | `test_section_form_bug098.py` |
| AC-7, AC-9 | `execute_plan` end to end, with stubbed text calls | `test_section_form_bug098.py` |
| AC-3 | Regenerate over a formatted `previous` loses no statement and adds no duplicate | `test_section_form_bug098.py` |

### Test-impact map

| Existing test | Expected impact |
|---|---|
| `tests/contracts/note-plan.fixture.json`, `note-plan-parity.contract.test.ts` | Extended. Existing plans are unchanged |
| `test_fixture_parity_task1045.py`, `test_citation_labels_fixture_task1045.py` | Read the fixture; extended only if they assert plan counts |
| `note-input-composer.section-instructions.task1107.test.ts` | Should still pass; it would change only if it pins an exact heading object with a form in its template stub |
| `test_section_instructions_task1107.py`, `test_merge_shapes_task1045.py`, `test_sections_only_task1069.py` | No change expected: their headings carry no `form` |
| `test_executor_*`, `r1x_fixture_*` | No change expected, for the same reason (AC-9 pins it) |

Phase 4 re-greps `resolveHeadings`, `noteHeadingSchema` and `NotePlanHeading` to confirm this map.

### Gates

- Stage 2: `vitest related` on the changed TS files, the `note_plan` Python tests, and typecheck + lint of both packages.
- Stage 3: `scripts/gate.sh` once after merge; contract parity tests.
- A real-model note and the rendered output in ALaaS and admin-console need a stack run. A model load needs owner approval, so this is NOT RUN unless approved.

### Owner decisions

| ID | Decision | Recommendation |
|---|---|---|
| OD-1 | How to keep the earlier-record label when splitting | **Repeat the label on each item.** Every existing sentence check reads the label from the sentence, and a bullet copied into an EMR keeps its date. A header line with bullets under it reads cleaner, but on a regenerate those bullets could read as today's findings. Cost: repetition |
| OD-2 | Split on semicolons when one citation closes several clauses (`A; B [R2]`) | **Keep them as one item.** Copying the citation could attribute something the source did not say, and leaving it on the last clause would leave the others uncited. Cost: some items stay long |
| OD-3 | Numbered lists, as the Hematology instruction asks | **Keep numbers the model writes; do not add our own.** Reading "Number the…" from free text is fragile. Cost: an unnumbered answer comes out as `-` bullets, which the issue accepts ("bullet points or numbered lists") |
| OD-4 | Apply to the live draft too | **Not now.** It has its own prompt path, and the issue is about the final summary. Open a follow-up if testers report it |

## Implementation Summary

The heading now carries `BULLETS` from the template to the harness. The section's schema description asks for one item per line, and `section_form.format_bullet_sections` runs last on what the call wrote. It only moves text onto lines and never rewords. Decisions OD-1 to OD-4 are implemented as recommended.

### Files changed

| File | Change |
|---|---|
| `packages/applications/.../note-composition/note-plan.types.ts` | Optional `form: 'BULLETS'` on a heading |
| `.../note-composition/note-input-composer.service.ts` | `resolveHeadings` carries it; `digestOf` adds `forms:` only when one is carried |
| `apps/harness/.../note_plan/models.py` | Optional `form` |
| `apps/harness/.../note_plan/executor.py` | Description sentence; calls the pass after the dated step, before the failed-section markers |
| `apps/harness/.../note_plan/section_form.py` | New pure formatter |
| `tests/contracts/note-plan.fixture.json`, `note-plan-parity.contract.test.ts` | New `template_section_forms` case |
| `test_section_form_bug098.py`, `note-input-composer.section-form.bug098.test.ts` | New tests |

No migration, no API route change, no template change. The compiled checklist already exposed `form`, so `document-template-compiler.ts` was not touched.

### Evidence

RED: the new parity case failed (`parses note plan template_section_forms`), and the Python module failed at collection because `section_form` did not exist.

| Gate | Result |
|---|---|
| `test_section_form_bug098.py` | 29 passed |
| `apps/harness/.../tests/unit/note_plan` | 1616 passed |
| `harness-py` (gate) | ok, 130 s |
| `vitest run packages/applications/src/services/consultation tests/contracts` | 687 files, 7371 tests passed |
| `api-typecheck` (gate), `@arcaai/applications` typecheck | ok |
| `@arcaai/applications` lint | 0 errors (412 warnings across the package) |
| `ruff`, `black`, mypy on `section_form.py` | ok |
| API artifacts | regenerated, no drift in `git status` |

### NOT RUN or not complete

- `ts-unit` in `scripts/gate.sh --changed`: killed by its 900 s step timeout at load average 71 to 121, so the targeted run above replaced it. Its only failures were 6 tests in `packages/stt/.../browserSupport.test.ts`, which could not resolve `@arcaai/room` because that package was not built in the worktree. CI remains the backstop for packages outside the targeted run.
- `vitest related` over the two changed files: the summary line was cut off by a `head`, so it is not counted.
- A note from a real model, and rendering in ALaaS and the admin console: both need a model load, which needs owner approval. By code reading, both show `- ` lines (`CaseNoteDocument.jsx:263`; `case-note-column.tsx` uses `whitespace-pre-wrap`).

### Known limits

- `A; B [R2]` stays one bullet (OD-2), so some items stay long. In the HEME evidence line, the clauses before a citation form one item.
- `Vitals: BP 120/80; HR 80` stays whole, because the lead may govern each clause.
- The numbered Hematology instruction depends on the model writing numbers (OD-3). `-` bullets are the fallback.
- The added sentence is about 15 tokens per `BULLETS` section on each call, because the schema travels with the call.
- Existing notes are unchanged until regenerated.

### Real-model check (2026-11-04)

Owner approved loading `gemma-4-e2b-it-qat` (context 20224, parallel 1; unloaded afterwards). One note, one run, temperature 0.2, on `uat_heme_new_visit` with the synthetic `HEME.json` case. A scratch script called `execute_plan` directly; files are in `evidence/real-model-2026-11-04/`. The plan was built by hand, not by the composer, with 3 of the 12 history notes and no fact ledger. The Text service, guardrail and the apps' display were not exercised.

**Result: not ready to close.** The model follows the instruction, but the stored note is not clean.

| Finding | Evidence | Source |
|---|---|---|
| The model writes lists | every section of `raw-c1-0.json` that has content is a list, or a list under sub-headings; the template's "Number" instruction gave `1.` lists in Presenting Complaints and Diagnosis | this fix works at this step |
| A list number is read as a sentence and gets a citation | raw `2. Gum bleeding…` becomes `2 [S78 E3]. Encounter 1: Gum bleeding…` | `_cite_named_encounters` (`postpass.py:2279`) calling `_cite_sentence`; older than this ticket (`9b7cff327`, 2026-10-18 or earlier) |
| A sub-heading gets a citation | `Recent Vitals:` becomes `Recent Vitals: [S78 E3].` | same |
| An abbreviation is cut | `as advised by Dr. Prema [S78 E3]` becomes `as advised by Dr [S78 E3].` | same |
| Plan text moves to another section | `Investigations:. Medications:. Prema. Follow-up:` lands in Presenting Complaints, and `4` in Treatment History | inside `postprocess_note`; exact step not identified |
| The formatter makes these worse | `- 2 [S78 E3].` becomes its own bullet, and the `1. …` line stays numbered beside `-` lines | `section_form.py`, this ticket |
| Wrong blood pressure, not flagged | note says `BP 180/76`, transcript says `one eighteen over seventy-six`; no coverage gap | model error plus a coverage miss |

In the five sections the formatter changed, it kept the same words (`run.log`). The damage is in its input, and it then bullets that damage.

A coarse search finds `<number> [S…]` in 11 of the 52 stored TASK-1118 `*note*.md` files, so this may already happen on the cluster. Only 5 matches were read, and they were not traced to this cause.

### Post-pass fix (2026-11-04)

Owner approved: "Yes, fix it here". Tests were written first and seen failing (`test_postpass_lists_bug098.py`, 13 tests).

| Change | Where |
|---|---|
| `1.` at the start of a line and a person's title (`Dr.`, `Mrs.`) no longer end a sentence | `_SENTENCE_SPLIT` in `postpass.py`; `NOT_AFTER_TITLE` is now shared with `third_party.py` |
| A list number is not counted as a number the sentence states | `_tokens` in `postpass.py` |
| A line that only names a group (`Investigations:`) is not cited, labelled an earlier record, or moved as an orphan fragment | `_names_a_group`, used in `_cite_named_encounters`, `_label_history`, `_fragment_lines` |

The formatter needed no change: its stray bullets came from the damaged input. Replaying the saved model answer through the fix (`final-after-fix-replay.json`, no model load) gives numbered lists without stray citations, sub-headings in place, `Dr. Prema` whole, and no text moved between sections.

Evidence: `note_plan` unit dir 1630 passed; harness unit suite 5494 passed; ruff, black and mypy clean on the changed files.

Still open, none of it caused by this fix:

- `BP 180/76` (the model's error) is not flagged by coverage. It needs its own ticket.
- A repeated `Progression: Not specified.` is collapsed by the older same-section repeat rule, which leaves a blank line and the item without that line.
- Nested `    - Onset` lines lose their indent, so sub-items sit flat under their numbered item.
- `  1.` with leading spaces is still split, because only a line-start number is recognised.
- `denial_polarity.py` keeps its own splitter, which still breaks after `Dr.`. Not changed, because it only reads sentences.
- Not run: the Text service, guardrail and app display.

### Second real-model note (2026-11-04)

Owner approved a second load of `gemma-4-e2b-it-qat`, same settings and script, on `1591b9065`; unloaded afterwards. Files: `evidence/real-model-2026-11-04/run2-*`.

**Bullet shape: confirmed for this note.** No list number, sub-heading or title was garbled and no text moved between sections. This time the model answered Treatment History and General Examination in running text, and the formatter put them on `- ` lines with the same words. Plan of Care is `PROSE` in this template, so it correctly stayed as it was.

Other defects in this note, none from the bullet work:

| Defect | Example | Note |
|---|---|---|
| Wrong blood pressure, not flagged | `BP 180/76` in both runs; transcript says one eighteen over seventy-six | Coverage names no such gap; needs its own ticket |
| Today's finding labelled an earlier record | Diagnosis: `1. Earlier record (29/10/2026): Isolated thrombocytopenia: Platelet count 52 x 10³/uL.` | `_label_history`: the sentence restates a dated history line. `Isolated thrombocytopenia` is today's diagnosis |
| The doctor's words turned around | Plan of Care: `…so the patient will order some tests [S66 E3].`, where the doctor said "I" | Added by the post-pass, not the model. May depend on this hand-built plan's speaker labels; not traced |
| Thin answer | Presenting Complaints has one item, against four in run 1, and several items have no citation | Model output; same input and settings as run 1 |

Two notes from one small model are not a measure of how often any of this happens.

### Cluster e2e on `dev-454d4d73` (2026-11-04)

Voiced HEME S1 and S2 through the local ALaaS broker to the cluster, on the models already loaded (`evidence` under TASK-1118 `10-alaas-e2e/alaas-HEME-1793765102001`). Bullet sections stored as `- ` lines, with no stray number, sub-heading citation or moved text in either note.

Three more post-pass defects, fixed test-first in `test_postpass_lists_bug098.py`:

| Defect | Example | Cause |
|---|---|---|
| Label inserted after a title | `(Dr. Earlier record (2026-10-30): Sanjay Varma)` | `_CLAUSE_SENTENCE_END`, a second splitter, ended a sentence at `Dr.` |
| A doubt mark split the diagnosis | `thrombocytopenia,?` then `immune thrombocytopenia (ITP)` | `_SENTENCE_SPLIT` ended a sentence at a `?` after a comma or space |
| A reference range read as a date | `Earlier record (12.0-15): …` from `ref 12.0-15.0` | `_LINE_DATE` allowed mixed separators |

Reproduced on the plan stored in Redis; the model's cached answer could not be read back, so the `Dr.` case was traced from the code and pinned at the regex.

## Change History

- 2026-11-04: Ticket opened from project-hope#98, root cause traced, plan written. No code changed.
- 2026-11-04: Owner approved OD-1 to OD-4. Implemented with tests, merged locally into `dev-2.3`, not pushed.
- 2026-11-04: Real-model check on `gemma-4-e2b-it-qat` found list numbers and sub-headings mangled by the post-pass, then bulleted. Status back to In Progress. No code changed.
- 2026-11-04: Owner approved the fix. Post-pass sentence splitting, list numbers and group lines fixed test-first, merged locally into `dev-2.3`, not pushed.
- 2026-11-04: Second real-model note on the fixed code: bullet shape confirmed, other note defects listed. Status Review.
- 2026-11-04: Cluster e2e found three more post-pass defects; fixed test-first.
- 2026-11-04: Verified on `dev-915e4970` and `dev-6085c473`: HEME and ORTH notes have bullet lines and no known artefacts. Note quality problems remain (mislabelled earlier records, garbled speech recognition); they are not bullet defects. Status Review.
