# BUG-098: Sections configured as BULLETS come out as prose in the final note

| Field | Value |
|---|---|
| Status | In Progress |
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

Not started.

## Change History

- 2026-11-04: Ticket opened from project-hope#98, root cause traced, plan written. No code changed.
