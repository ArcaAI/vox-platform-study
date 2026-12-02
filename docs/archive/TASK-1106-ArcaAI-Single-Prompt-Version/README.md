# TASK-1106 — ArcaAI clinical prompts: one version, reference headings

**Status:** Review  
**Type:** refactor (seed data)  
**Branch:** `dev-2.3` (uncommitted)  
**Date:** 2026-10-28

## Requirement Analysis

The ArcaAI tenant seeded every clinical prompt template three times (versionNumber 1 = v1 port,
2 = v2 hardened corpus, 3 = v3 corpus, approved = 3). Owner directive (2026-10-28):

1. Keep ONE version, versionNumber 1, carrying the latest content.
2. Its headings, and the document-template sections derived from them, must match the reference
   prompt-template set at `ALaaSDocs/prompt-templates` (extracted from the legacy app,
   `~/Downloads/model`, 2026-10-28; review in `ALaaSDocs/prompt-templates/SEED-REVIEW.md`).

Owner decisions taken in-session:
- Surgery – New/Referral is rebuilt on the reference's 14 headings, keeping the v3 protocol.
- Section keys are renamed to the reference JSON field names.
- No cleanup of orphan v2/v3 `PromptVersion` rows: local and cluster databases are reset on deploy.

## Current State Evaluation

- 18 of 22 v3 bodies already matched the reference headings exactly. The other four did not:
  - Surgery – New/Referral had a different heading set.
  - Medicine – Follow-up had an extra "New Complaints".
  - Breast & Endocrine – New/Referral read "History of Illness".
  - Hematology – Revisit read "Primary Diagnosis / Co-morbidities".
- Document-template section keys used the platform key for shared titles and dropped `&` / `/`
  from the key. 13 of 22 shapes therefore keyed differently from the reference
  (e.g. `risk_factors_exposures` vs `risk_factors_and_exposures`, `wound_drain` vs `wound_or_drain`).
- Agents, workflows and departments were wired correctly. Workflow agent fragments pinned
  `promptVersionNumber: 3`.

## Implementation Summary

**Content** — `packages/database/src/prisma/db_main/seed/07b-arcaai-clinical-content.ts` now holds
the single body set: the v3 bodies with four heading fixes.
- Surgery – New/Referral is the v3 Breast & Endocrine protocol with surgery role lines and the
  reference's 14 headings. Each heading carries its v3 SOURCE line and the reference guidance.
  The generic v3 guard lines are kept; there is no diagnostic-code instruction.
- Medicine – Follow-up drops "New Complaints" and renumbers the remaining headings 1–10.
- Breast & Endocrine – New/Referral: "History of Illness" becomes "History of Present Illness".
- Hematology – Revisit: "Primary Diagnosis / Co-morbidities" becomes
  "Primary Diagnoses & Co-morbidities".

All 22 heading lists were verified equal to the reference by script.

**Wiring** — `07b-arcaai-clinical-templates.ts`:
- `ARCAAI_CLINICAL_APPROVED_VERSION = 1` and one `PromptVersion` per template (id `72${templateId.slice(2)}`).
- The v2/v3 maps, `contentFor` and the version-number id scheme are removed.

**Document templates** — `27-document-template-library.ts`:
- Keys are `snake_case(title)` with `&` → and and `/` → or.
- `REFERENCE_KEY_BY_TITLE` covers the seven titles that differ.
- The platform shape now supplies only `form`.
- Result: 21 of 22 shapes key-for-key equal to the reference `dept_visit_schemas.json`. The
  exception is Hematology – Revisit: the reference schema lists `treatment_history`, but the
  reference prompt has no such heading, so the prompt wins.

**Generated** — `29-arcaai-agents-and-workflows.generated.ts` was regenerated
(`pnpm --filter @arcaai/database seed:regen:workflows`). Fragment pins went from 3 to 1.

**Not changed:** the SYSTEM platform revisit shape (`consultation_note_revisit`) keeps
"New Complaints". It applies to every tenant, so it is outside ArcaAI scope.

### Files

| Change | Files |
|---|---|
| Rewritten | `seed/07b-arcaai-clinical-content.ts` |
| Edited | `seed/07b-arcaai-clinical-templates.ts`, `seed/27-document-template-library.ts`, `seed/29-arcaai-agents-and-workflows.generated.ts` |
| Comment-only path fixes | `seed/07-prompt-template.ts`, `seed/29-arcaai-agents-and-workflows.ts`, `scripts/migrate-icd10-prompt-instructions.ts`, `apps/harness/.../r20_fixture_task1092.py`, `packages/applications/.../turn-contract.guidance-overlap.task1092-note.test.ts` |
| Deleted | `seed/07b-arcaai-clinical-content-v2.ts`, `seed/07b-arcaai-clinical-content-v3.ts`, `scripts/generate-arcaai-clinical-content-v2.mjs`, `scripts/generate-arcaai-clinical-content-v3.mjs`, `src/__tests__/v1-clinical-prompt-checksums.fixture.ts`, `src/__tests__/v1-clinical-prompt-fidelity.test.ts`, `seed/__tests__/arcaai-clinical-version-policy.test.ts` |
| Tests updated | `src/__tests__/seed.test.ts`, `src/__tests__/pre-summary-placeholder-guard.test.ts`, `seed/__tests__/icd10-prompt-containment.test.ts`, `seed/__tests__/arcaai-department-document-templates.task932.test.ts`, `seed/__tests__/task-891-document-template-library.test.ts`, `tests/contracts/governed-piece-digest-parity.contract.test.ts`, `tests/contracts/compose-messages-seeded-prompts.contract.test.ts` |

No migration. Existing databases are reset (owner decision). A seed onto a non-reset DB would
overwrite the version-1 rows, but it would leave the v2/v3 rows orphaned.

## Verification (2026-10-28)

- `npx tsc --noEmit -p packages/database`: clean.
- `npx vitest run` in `packages/database`: 136/137 files and 2529/2530 tests pass. The one failure
  is pre-existing and unrelated: `config-plane-seed.test.ts`, which flags an `llm:lm-studio`
  SYSTEM row at `http://localhost:1234/v1`.
- Contract tests and the dependent applications tests (`governed-piece-digest-parity`,
  `compose-messages-seeded-prompts`, `turn-contract.guidance-overlap.task1092-note`,
  `agent.context-schema-inheritance.task1035`): 160/160 pass.
- ESLint: no new warnings in touched files. Prettier is clean on touched files; the generated
  file was already unformatted at HEAD.
- `ruff check` on the harness fixture: clean.

## Open items

- **Clinical sign-off:** the Surgery – New/Referral body is newly assembled text.
- **Retired test:** `v1-clinical-prompt-fidelity.test.ts` pinned the v1 bodies to the production
  deployment. It is gone together with v1.

## Change History

- 2026-10-28 — Created and implemented (single version, reference headings and keys).
