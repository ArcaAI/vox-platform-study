# BUG-440: Prompt sources on the coverage report

**Status:** Review
**Type:** bugfix. **Tier:** Major (public API response, cross-runtime wire contract).
**Source:** HOPE half of GitHub ArcaAI/ALaaSv3.0#440.
**Approval:** the owner approved this fix on 2026-11-04, as recorded by the orchestrator's brief.

## Requirement Analysis

QC must be able to verify that the note's prompt held every same-day encounter. ALaaS infers this
from the note's citations (`note-context-audit.ts`), so an uncited visit stays "unproven". HOPE knows
the truth, in `NotePlanV1.sources`. The coverage report now carries it.

Acceptance criteria:

| # | Given / When / Then | Test |
|---|---|---|
| AC-1 | Given a plan, when `execute_plan` finishes, then the coverage holds `promptSources` from `plan.sources`, including after a repair and when the check could not run | `test_prompt_sources_bug440.py` |
| AC-2 | Given a run, then one `harness.note_plan.prompt_sources` event carries the consultation id, plan id and counts | `test_prompt_sources_bug440.py` |
| AC-3 | Given a report with `promptSources`, the gateway stores it whole inside the encrypted report and returns it on the coverage route | `persist-draft-coverage.task1045.test.ts`, `note-coverage-gaps.task1066.test.ts` |
| AC-4 | Given a report stored before the field, it parses and reads back with `promptSources: null` | `note-coverage-gaps.task1066.test.ts`, both parity tests |
| AC-5 | No transcript text can appear: the harness copies ids and counts only, and the gateway's strict schema refuses any other field | `test_prompt_sources_bug440.py`, `note-plan-parity.contract.test.ts`, `note-coverage-gaps.task1066.test.ts` |
| AC-6 | Both runtimes parse every fixture case | `test_fixture_parity_task1045.py`, `note-plan-parity.contract.test.ts` |

**Out of scope:** the ALaaS broker and `note-context-audit.ts`, which read this field in their own
repo. The admin console does not display it. `workflows.py` does not change.

**Assumption:** field names for the two counts are `resultCount` and `attachmentTranscriptCount`. The
brief named the idea, not the spelling.

## Current State Evaluation

- The composer writes `sources.encounters` (`note-input-composer.service.ts`), and the plan reaches the
  harness through Redis.
- The harness answers with `CoverageResultV1`. The checks rebuild that report several times inside
  `execute_plan`, so a field set early would be lost.
- The gateway parses the report with a `.strict()` zod mirror (`readDraftCoverage`). A mismatch drops
  the whole report and keeps the note.
- The report is stored encrypted as `SummaryMeta.encryptedCoverageReport`, so its shape needs no
  migration.
- `GET consultations/:id/notes/:noteId/coverage-gaps` projects the report into `NoteCoverageGapsResponse`.
  A field on the report does not reach a client unless that projection copies it.

## Implementation Plan

1. Fixture case and failing tests in both runtimes.
2. Pydantic mirror, then set the field last in `execute_plan` and log the event.
3. Zod mirror, projection and response DTO.
4. Regenerate the API artifacts, because a public response changed.

Test-impact map: `note-coverage-gaps.task1066.test.ts` pins the unavailable response with `toEqual`,
so it gains `promptSources: null`. Every other test reads the report by named case or by field.

## Implementation Summary

**Wire shape** (`hope.note_coverage.v1`, optional):

```json
{
  "promptSources": {
    "encounters": [{ "seq": 1, "segmentCount": 412, "rendered": "ledger_cited" }],
    "resultCount": 0,
    "attachmentTranscriptCount": 1
  }
}
```

**Read it at** `GET /api/v1/consultations/:id/notes/:noteId/coverage-gaps`, or the
`admin/consultations/...` twin, as top-level `promptSources`. It is `null` when `available` is `false`
or the report predates the field. `null` means "not known", never "the prompt held nothing".

**Deploy order matters.** The gateway's mirror is strict, so:

- Deploy the gateway before the harness. An old gateway drops the whole report from a new harness, and
  a note with gaps then skips review.
- Rolling the gateway back has the same cause: reports already stored with the field would read as
  `available: false` until it is rolled forward.

**Files changed**

- Harness: `services/note_plan/models.py`, `services/note_plan/executor.py`.
- Gateway: `note-composition/note-plan.types.ts`, `history/note-coverage-gaps.ts`,
  `history/dto/note-coverage-gaps.response.ts`.
- Contract: `tests/contracts/note-plan.fixture.json`, `tests/contracts/note-plan-parity.contract.test.ts`.
- Tests: `test_prompt_sources_bug440.py` (new), `test_fixture_parity_task1045.py`,
  `persist-draft-coverage.task1045.test.ts`, `note-coverage-gaps.task1066.test.ts`.
- Generated: `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json`,
  `packages/vox-node/src/resources/admin/schemas.ts`. `apps/api/route-manifest.json` regenerated with no
  change, because no route changed.

**Migrations:** none. **Replay:** `workflows.py` is untouched, and the coverage stays an opaque dict in
the workflow.

**SDK typing:** `vox-node-codegen` drops `nullable` on a `$ref` property, so the SDK reads
`promptSources?: NotePromptSourcesResponse` although the gateway sends `null`. The DTO uses the house
form for this (`AgentLineageResponse.active`), and 58 existing properties have the same limit.

## Gate Evidence (stage 2)

| Gate | Result |
|---|---|
| RED, harness | `8 failed, 19 passed`: `'CoverageResultV1' object has no attribute 'prompt_sources'` |
| RED, gateway | `Tests 7 failed \| 64 passed (71)` |
| Refusal tests | Passed before the field existed, so proved separately: with the nested schema loosened, `Tests 5 failed \| 52 passed (57)`. Restored afterwards |
| GREEN, `note_plan` unit dir | `1676 passed` |
| Other harness modules importing the changed code | `53 passed` |
| `vitest related` | `Tests 6 failed \| 18101 passed \| 3 skipped`, `Test Files 12 failed \| 1424 passed`. All failures are in `packages/stt`: `Failed to resolve import "@arcaai/room"`, which this worktree had not built. After building it, `packages/stt` gives `327 passed` |
| Typecheck | `@arcaai/applications`, `@arcaai/vox-node`, `@arcaai/api` clean |
| Lint | `@arcaai/applications` 0 errors, 415 warnings. Changed files clean |
| ruff, black, mypy | Clean on the changed harness files |
| `api:openapi:check`, `api:portal:check`, `gen:admin:check` | OK, no drift |

NOT RUN: e2e (needs a live gateway and database, which this lane must not start), stage 3, and a live
note run (no model calls in this lane). The persist and read paths are proven with mocked
repositories, so real encryption of the new field was not exercised. It encrypts the report as one
JSON value, whatever its shape.

## Change History

- 2026-11-04: implemented on `bug-440-prompt-sources`, stopped at gate 2. Status Review.
- 2026-11-04: Verified live on the cluster through the ALaaS broker (`37803ec`): `note.context` logged `basis: prompt_sources`, and a two-encounter revisit listed both encounters with `allIncluded: true`. The browser console line was covered by unit tests only.
- 2026-11-04: Verified in a real browser (`ui-HEME-1793778914505`): `[note.context]` console line with `basis: prompt_sources` on both encounters, `Visit 1` above the current visit in Live Transcript, no Return Visit or Recap panel.
