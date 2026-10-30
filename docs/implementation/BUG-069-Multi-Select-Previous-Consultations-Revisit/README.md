# BUG-069: Allow selecting multiple previous consultations when opening a Revisit

| Field | Value |
|---|---|
| Status | Pending |
| Type | feature |
| Source | https://github.com/ArcaAI/project-hope/issues/69 (NeenaPanicker, 2026-10-13, labels `enhancement`, `Playground`; assignee dohuta; no comments as of 2026-10-30) |
| Severity | Medium (enhancement; clinicians need longitudinal history in the pre-summary) |
| Related | BUG-057 (linked visit gives no pre-summary; prerequisite), BUG-068, BUG-009, BUG-025, TASK-1020 (chain model, single parent), TASK-1045 |

## Requirement Analysis
Feature proposal: when creating a Revisit in Consultation Scribe, let the user pick several previous consultations instead of one, so the generated pre-summary compiles case notes from all of them.

Acceptance criteria from the issue:
- [ ] Replace the single-select dropdown with a multi-select with checkboxes.
- [ ] Show all selected consultations as badges or list items.
- [ ] Let the user remove individual selections before starting the session.

Screenshots: the body references `media_1791882809621_46278b98.png` (current single-select menu under "Previous consultation", radio selection) and a failed upload `chrome_92pAU2FYSW.png`; neither is retrievable from the issue.

## Current State Evaluation
Read-only, `dev-2.3`.

- UI: one `Select` under the label "Previous consultation" (`apps/admin-console/src/features/playground-consultation/components/scribe/consultations-column.tsx:522-545`), state is a single string `parentConsultationId` (`:262`), candidates are the patient's own rows from the loaded list (`:317-326`), request sends one `parentConsultationId` (`:343`).
- API: `OpenConsultationRequest.parentConsultationId` is a single optional string (`packages/applications/src/services/consultation/consultation/dto/open-consultation.request.ts:55-66`), validated for tenant and same-patient (`consultation.service.ts:339-348`).
- Data model: `Consultation.parentConsultationId` is one self-reference column (set at `consultation.service.ts:1560-1561`). A chain is a linear walk up that column; the same-day prequel walks it with a depth cap of 5 (`harness/same-day-prequel.ts:45`). There is no many-to-many link table.
- Pre-summary input: `SummaryService.generatePreSummary` reads only the consultation's own `CASE_NOTE` items (`summary/summary.service.ts:518`), see BUG-057. A `findCaseNotesFromChain(ids[])` reader exists (`packages/domains/src/repositories/generated/core/ContextItemRepository.ts:384`), used by `ContextService.getSharedCaseNotes` (`context/context.service.ts:1689-1693`) but not by the pre-summary.
- The visit type itself is derived from `parentConsultationId` being present (`summary.service.ts:2235-2242`, `consultation.service.ts:1565`), and the BUG-009 open path closes the NAMED parent (`:1377-1384`), which has a different meaning with several parents.

## Root Cause
Not a defect: a product limitation. The model has one parent per consultation and the pre-summary has one source (own case notes).

## Implementation Plan
This ticket depends on BUG-057 landing first (the single-parent revisit must produce a pre-summary) and on an owner design decision (OD-1). Plan assumes OD-1 = "one primary parent plus additional context references".

TDD (RED first):
1. `packages/applications` open tests: request with `parentConsultationId` plus `previousConsultationIds[]` (name TBD) validates tenant and patient for every id (400 mismatch, 404 foreign), de-duplicates, rejects more than N.
2. Summary tests: the pre-summary input contains the authoritative note/case notes of every referenced consultation, dated and ordered oldest first.
3. DTO test: class-validator whitelist (`forbidNonWhitelisted`) accepts the new field and rejects non-arrays.
4. Console tests (`consultations-column` tests): multi-select with checkboxes; selected items rendered as removable badges; removing a badge drops it from the request; at least one kept item is the primary parent.
5. Accessibility: keyboard operable, labels, axe 0 violations (rule 11).

File order:
1. Domain/DB only if OD-1 requires a link table (migration per `02-database-prisma.md`); otherwise store the extra ids in consultation metadata.
2. `open-consultation.request.ts` DTO + `consultation.service.ts` validation (`:339-348`).
3. `summary.service.ts` pre-summary input (after BUG-057).
4. Regenerate the five API artifacts (`05-nestjs-api.md` Definition of Done) because the request DTO changes: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`; SDK types in `packages/agentic-sdk-v2` / `packages/vox-node` for `open`.
5. `consultations-column.tsx`: replace `Select` with a multi-select (shadcn primitives in `@arcaai/ui`; a Popover with Checkbox list or a Combobox), badges with remove buttons.

Verification:
- `pnpm --filter @arcaai/applications test src/services/consultation`
- `pnpm --filter @arcaai/admin-console test src/features/playground-consultation`
- `pnpm admin:typecheck`, `pnpm admin:lint`, `pnpm api:openapi:check`
- Headed pass in both themes.

## Risks / Open Questions (owner)
- OD-1: data model. A single `parentConsultationId` cannot express several parents. Options: (a) keep one parent (the newest selected) and carry the rest as context references in metadata; (b) a `ConsultationLink` table (migration, domain trio, allow-lists); (c) client-side only: copy the selected visits' notes into `previousCaseNotes` at open (no backend change, but duplicates PHI and loses provenance).
- OD-2: which selected consultation is "the" parent for visit type, and does BUG-009's close-the-named-parent behaviour apply to all selected visits or only the primary one.
- OD-3: ceiling on the number of visits and on the prompt size (`context_overflow`).
- Also unverified: whether tenant-wide candidates beyond the doctor's loaded list should be offered (today only the clinician's visible rows).
- Public API change: SDK consumers (ALaaS) see a new optional field; decide whether to expose it outside the Playground.

## Implementation Summary
Not started.

## Change History
- 2026-10-30: created from GitHub issue #69 (read-only investigation; no code changes).
