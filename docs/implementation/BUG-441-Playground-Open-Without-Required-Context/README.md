# BUG-441 — Playground opens a consultation without the tenant's required context (GitHub issue #68)

**Status:** In Progress
**Type:** bugfix · **Tier:** Major (workflow/context contract, tenancy-adjacent) · **Branch:** `fix/issue-68-playground-encounter-context` (worktree `hope-v2-issue-68`, base `dev-2.3`)
**Source:** arcaai/project-hope#68 "[Consultation Scribe] Revisit consultation regression: Pre-summary unavailable and note generation omits new transcript". Evidence: `~/agent-hub/work/hope-v2/research/issue-68-uat-findings.md`.

## Requirement Analysis

**Acceptance criteria**
- AC-1 Given a tenant whose governing workflow binds a context schema with a required STRUCTURED kind, When the Playground opens a consultation (new visit or revisit), Then the open request carries `context` filled from the schema's own binding markers, and the governing run's `core.trigger` passes.
- AC-2 Given AC-1, When Stop then Generate note supersedes the governing run, Then the rebuilt payload (from the persisted STRUCTURED item) passes the trigger and a note is produced.
- AC-3 Given the schema or any required value is unavailable (no schema, no department code, unknown field, unmatched visit-type enum), Then the open request is byte-identical to today's (no `context`), never a partial context.
- AC-4 A revisit gets an `externalRef` (event id) different from the visit it follows; repeated opens of the same visit give the same id (the gateway matches encounters by it).

**Out of scope:** server-side synthesis of context for human callers (option rejected, OD-1); changing the harness trigger or any tenant workflow/context schema; ALaaS service-account flows (they already send context); a UI to edit the encounter fields.

**Assumptions:** for a human caller the gateway ignores the identity field (`consultation.service.ts` D-5), so any non-empty `doctor_id` satisfies the schema; the department code comes from `users/me/departments`.

## Current State Evaluation (root cause)

Console open sends no `context` (`consultation-demo-screen.tsx`). The dispatcher forwards only the client's `authoredContext` as the run payload (`consultation-workflow-dispatch.service.ts:373-378`, `:689`). UAT's `encounter` kind requires `doctor_id`, `event_id`, `department_code`, `visit_type`, so the harness `core.trigger` (`core.py:404`) raises `ContextSchemaViolation`: the run dies at open and again on every supersede (Generate after Stop, `rebuildAuthoredContext` finds no STRUCTURED item). UAT evidence 2026-11-20: runs `01a1f6fb-3880-…`, `01a1f703-552e-…`, `01a1f705-5eab-…`.

## Implementation Plan

Decisions (user, 2026-11-20, via the owning session): **OD-1** the console sends the context (not the server, not tenant config). **OD-2** worktree off `dev-2.3`.

- `lib/open-context.ts` — pure `buildPlaygroundOpenContext` + `localDay`: for each REQUIRED kind fill `userIdentity`/`department(by code)`/`externalRef`/`visitType` bindings; abort to `undefined` if any required property is unfilled.
- `api/client.ts` — `getContextSchemaDefinition(departmentId?)` (best-effort, never throws); `listScopingDepartments` returns `code`.
- `components/consultation-demo-screen.tsx` — build and send `context` in `handleOpenPatient`.
- **Test list:** `lib/__tests__/open-context.test.ts` (AC-1, AC-3, AC-4); `api/__tests__/client.test.ts` (department `code`).
- **Test-impact map:** grepped `listScopingDepartments` (only `api/hooks.ts`, `client.test.ts` — updated); no test asserts the exact `sdkSession.open` argument list of the screen.
- **Event id caveat:** `externalRef` makes `openEpisode` APPEND an encounter for a new ref on a non-closed consultation and return the existing one for the same ref, so the id is `playground:<patientId>:<day>:<parentConsultationId|first>` rather than random.

## Implementation Summary

Files: `lib/open-context.ts` (new), `lib/__tests__/open-context.test.ts` (new), `api/client.ts`, `api/__tests__/client.test.ts`, `components/consultation-demo-screen.tsx`, `components/scribe/consultations-column.tsx` (type only). No API, DB, harness or tenant-config change.

## Gates / Evidence (stage 2, 2026-11-20)

- RED: `vitest open-context.test.ts` failed on the missing module; GREEN: 8 passed (then 9 with `localDay`).
- `vitest run src/features/playground-consultation`: 47 files, 516 tests passed.
- `tsc --noEmit -p apps/admin-console`: 0 errors. `eslint` on the touched files: clean. `turbo build` of the console and dependencies: 10/10 successful.
- NOT RUN: live verification on UAT (needs a deploy of this branch); `test:e2e`/axe (no visible UI change); stage 3 repo-wide gate (not yet merged).

## Change History

- 2026-11-20 — created from the issue #68 UAT investigation; plan approved by the user (OD-1, OD-2).
