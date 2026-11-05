# TASK-1154: Pre-summary example values and impossible vitals in notes

| Field | Value |
|---|---|
| Status | In Progress (plan approved by Tap Huynh, 2026-11-05: "Approve plan"; sign-off blocking stays out of scope) |
| Type | bugfix |
| Tier | Major. Risk flags: config tier, note-plan contract, clinical prompt content |
| Source | Consultation e2e of 2026-11-05, defects D-1 and part of D-2 (`e2e-consultation-matrix.md`, commit `5881f14c0`) |
| Base branch | `dev-2.3` |
| Ticket number | TASK-1154. `docs/archive/` could not be listed; re-check before the first commit |

## Decisions Recorded

Owner: Tap Huynh, 2026-11-05.

| # | Decision |
|---|---|
| OD-1 | Vital limits are a setting: platform default, tenant override, carried to the harness on the note plan. |
| OD-2 | An impossible vital stays in the note as written, is not auto-repaired, and raises a gap for the clinician to verify. Nothing guesses the real value. |
| OD-3 | Fix the seed source, then publish a new prompt version on affected dev tenants after deploy, with the owner's go at that step. The generated UAT seed is re-snapshotted, not hand-edited. |
| OD-4 | Replace every example value in the pre-summary prompt, not only the weights. |

## Requirement Analysis

### Acceptance criteria

- AC-1. Given `PRE_SUMMARY_CONTENT`, then it holds no concrete clinical example value (weights, CPK, methylprednisolone dose, example dates); each example shows the form with placeholders.
- AC-2. Given the rewritten prompt, then the rules it teaches survive: provenance date, event date, and the CORRECT and WRONG contrast.
- AC-3. Given a note states a pulse, BP, RR, SpO2 or temperature outside the limits on the plan, when coverage runs, then one `implausible_vital` gap names the vital, the value and the section, even when the transcript states the same value.
- AC-4. Given that gap, then no repair pass runs for it, the note text is unchanged, and a recheck does not drop it.
- AC-5. Given a reading inside the limits, then no gap is raised.
- AC-6. Given a plan with no limits (an in-flight or older plan), then the check does not run and the plan still parses.
- AC-7. Given a tenant override, then the composer puts the tenant's limits on the plan; given none, the platform default. An invalid limit set is refused on write.
- AC-8. Given the gap, then the console's coverage section lists it under `vital`, and ALaaS shows it through its existing coverage banner.

### Out of scope

- Blocking sign-off on a coverage gap. **Today sign-off is gated by guardrail notices only; coverage gaps are shown but do not block.** Under this ticket HR 808 is flagged, not blocked. Changing that is a separate owner decision.
- The ASR errors behind the rest of D-2, and D-3 to D-8.
- Weight, height and lab value limits.
- Checking the pre-summary's output against its sources.

### Assumptions

- The default limits below are wide, "not humanly possible" bounds, not clinical alert ranges. **They need the owner's clinical review.**
- Temperature limits are separate for Celsius and Fahrenheit, because notes use both.

### Proposed default limits

| Vital | Min | Max |
|---|---|---|
| Pulse | 20 | 300 |
| Systolic BP | 40 | 300 |
| Diastolic BP | 20 | 200 |
| RR | 4 | 80 |
| SpO2 | 40 | 100 |
| Temperature C | 25 | 45 |
| Temperature F | 77 | 113 |

## Current State Evaluation

- `PRE_SUMMARY_CONTENT` (`seed/07b-arcaai-clinical-content.ts:71`) shows real-looking values as the required form. The `SYSTEM_DEPT_FREE` and SYSTEM default prompts do not hold the weight example. `seed/30-arcaai-uat-content.generated.ts` holds 11 copies, generated from a cluster snapshot.
- Dev does not re-seed, and prompts are per-tenant content, so a seed change does not reach running tenants.
- `coverage.py` already reads all five vitals (`_dated_vital_readings`) but only compares them with sources, so a value the transcript states passes.
- The composer already resolves settings per tenant (`note-input-composer.service.ts:2264`) and writes them to `plan.coverage` (`:1767`).
- `noteCoverageSchema` is strict on the gateway; harness models use `extra="ignore"`.
- ALaaS passes `gap.kind` through (`coverageModel.js:29`), so a new kind needs checking there, not necessarily changing.

## Implementation Plan

### Files, in layer order

1. `seed/07b-arcaai-clinical-content.ts`: placeholders in the examples.
2. `settings-registry/descriptors/consultation-note-composition.descriptors.ts`: `NOTE_VITAL_LIMITS_KEY`, tenant-overridable, validated on write.
3. `note-composition/note-plan.types.ts`: optional `coverage.vitalLimits`; `implausible_vital` in `NOTE_GAP_KINDS`.
4. `note-composition/note-input-composer.service.ts`: resolve and pass the limits.
5. `apps/harness/.../note_plan/models.py`: the same field and kind.
6. `apps/harness/.../note_plan/coverage.py`: the check. Left out of repair and of `_SETTLED_KINDS` (`postpass.py:8086`).
7. `consultation/history/note-coverage-gaps.ts`: category `vital`.
8. Regenerated OpenAPI artifacts if the gap kind enum appears there.

### Test list (each seen RED first)

| AC | Test | Layer |
|---|---|---|
| 1, 2 | New assertions in `pre-summary-placeholder-guard.test.ts` | database unit |
| 3, 5, 6 | New `test_vital_limits_task1154.py`, including "HR 808" stated by both note and transcript | harness unit |
| 4 | Same file, through the executor and `settle_coverage` | harness unit |
| 7 | Descriptor test, and composer test for tenant then platform | applications unit |
| 8 | `note-coverage-gaps` test | applications unit |

### Test-impact map

- `tests/contracts/note-plan-parity.contract.test.ts`, `note-plan.fixture.json`: the new field and kind.
- `test_coverage_task1045.py`: kind list.
- Harness plan fixtures (`*_plan*.json`): unchanged, they prove AC-6.
- `seed.test.ts:947`: markers `Provenance date`, `Event date`, `(recorded ` must stay.
- `task-932-consultation-scribe.spec.ts:58`: its `Weight 77.4 kg` is test input, not the prompt; unaffected.

### Gates

Stage ② per lane of work, stage ③ once. Extra: harness replay-compat tests, `gen:*:check` and the generated artifacts if the enum surfaces.

### Rollout (each needs the owner's go)

1. Clinical review of the default limits.
2. Merge, push, deploy. Harness first or together: it must understand the plan field and kind before the gateway sends them.
3. New prompt version on affected dev tenants, then republish (OD-3).
4. Re-snapshot the UAT seed.
5. Rerun the pre-summary and a note with a spoken impossible vital on the cluster.

## Rollout state (2026-11-05)

Dev agents run a frozen prompt, and ALaaS calls `uat-<dept>-pre-summary` by slug. Each needs: new template text, approve, new agent version with `promptVersionNumber` moved, validate, publish and activate. Old agent versions stay as rollback.

| Item | State |
|---|---|
| ArcaAI `case-notes-pre-summary`; UAT General Medicine, Breast & Endocrine, Dermatology, Hematology, Nephrology, Neurology, Orthopedics, Surgical Oncology | Live, agent v2. Neurology uses `<lab test> <result>` and `<medication>` wording |
| UAT Dietetics, Rheumatology, Surgery | Old prompt live; template DRAFT v4 with new text, approved pin v2 |
| UAT probe template | Approved v2, no agent |

The approve gate is inconsistent (TASK-1131): Breast & Endocrine was refused, then passed on identical text. Dietetics was refused twice. The added "layout only" sentence was dropped, so the seed no longer has it; whether it caused the two earlier refusals is unknown.

Pilot output on `uat-gen-pre-summary` v2, synthetic: no weight on record gave no invented weight and no literal placeholder; real weights printed correctly. It also wrote "No known allergies documented", against the prompt's silence rule.

## Implementation Summary

Code is complete in the primary checkout on `dev-2.3`. Not committed, not deployed.

- **Prompt:** every example value in `PRE_SUMMARY_CONTENT` is now a placeholder, and a new sentence says the forms show layout only. No digit remains in the prompt apart from list numbering.
- **Setting:** `consultation.note.vitalLimits`, `global-kv`, tenant-overridable, validated on write. An unusable stored value leaves the plan without limits.
- **Plan:** optional `coverage.vitalLimits`, and `implausible_vital` in `NOTE_GAP_KINDS` and `GapKind`. No OpenAPI or SDK change, because `kind` is not an enum there.
- **Check:** `services/note_plan/vital_limits.py` runs after repair beside `key_change_gaps`, so it never triggers a repair and never edits text. Its patterns are stricter than coverage's: name, linking words, number, and not a dose, duration or ECG lead.
- **Surfacing:** category `vital`, so `safetyCritical` is true, and the ALaaS banner counts it by category with no ALaaS change.

### Differences from the plan

- AC-4 needed no change to repair or `_SETTLED_KINDS`: the check is outside `check_coverage`. Only the unchecked branch of `settle_coverage` changed.
- OpenAPI artifacts did not need regenerating.

### Gate evidence (stage ②)

```
vitest related (before the last test fix)  Tests 1 failed | 19542 passed | 1 skipped; the failure was this ticket's own incomplete fixture
vitest, the 3 touched suites after it      Tests 44 passed
pytest tests/unit/note_plan                1705 passed, including the executor test
@arcaai/applications typecheck             clean
eslint, touched files                      0 errors, 1 warning at note-input-composer.service.ts:2212, not this change
ruff check                                 All checks passed
```

RED seen: prompt test `1 failed | 7 passed`; harness collection error; gateway `5 failed | 2 passed`.

### NOT RUN

- Any cluster check. Stage ③ passed with the merged work: see TASK-1150 "Stage ③ on the merged result".
- The ALaaS banner on a real `implausible_vital` gap: read from `coverageModel.js`, not run.

### Known limits

- A wrong reading inside the limits is not caught, such as BP 150/94 for a spoken 152/94.
- A reading of five or more digits is not read as a value.
- This gap never triggers a repair, but another gap in the same section can, and that repair may rewrite the reading. The new gap is raised on the stored text after repair, so it reports whatever remains.
- Seed only: dev tenants keep the old prompt until rollout step 3.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Implemented on `dev-2.3`, uncommitted; stage ② run. |
| 2026-11-05 | Ticket opened from the consultation e2e. Owner decisions OD-1 to OD-4 recorded, plan written. |
