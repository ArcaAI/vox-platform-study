# TASK-1146 — A wrong blood pressure in a note raises a coverage gap

| Field | Value |
|---|---|
| Status | Review (merged into local `dev-2.3`, not pushed) |
| Type | bugfix (clinical guard) |
| Branch | worktree branch `agent/optimistic-wozniak-711e81`, based on `dev-2.3` at `2e67d7708`, merged into `dev-2.3` by `f80d2b954` |
| Source | BUG-098 real-model notes, `docs/implementation/BUG-098-Bullets-Missing-In-Generated-Summary/evidence/real-model-2026-11-04/` |
| Scope | `apps/harness/src/harness/services/note_plan/{normalise,coverage}.py` and their tests |

## Requirement Analysis

Two real-model notes (`gemma-4-e2b-it-qat`) wrote `BP 180/76` under General Examination. The transcript line says "BP one eighteen over seventy-six" (118/76). Neither run raised a gap for the value.

### Acceptance criteria

- **AC-1** A BP in a checked section that no input states raises a `number_mismatch` gap, whether or not the sentence is dated or cites a source.
- **AC-2** A correct reading raises no BP gap, in every spoken form the check reads.
- **AC-3** Each value gets one gap. A BP an earlier record does state keeps its existing `ungrounded` gap.
- **AC-4** The gateway grades the new gap as a safety-critical vital without a gateway change.
- **AC-5** Replaying both saved answers raises the gap. No model is called.

### Out of scope

- A wrong number the speech-to-text itself wrote: the check compares the note with the transcript.
- Pulse, which has the same weakness ("pulse first. Ninety-four" is not read).
- The false `98 %` gap ("saturation ninety-eight" has no unit), and "Temperature normal, saturation 98" read as a temperature of 98.
- A plan with no ledger: the note is `unchecked` and this check does not run.

## Current State Evaluation

Replaying both saved answers through `execute_plan` showed three separate causes:

1. **The spoken reading was not read.** "one eighteen over seventy-six" normalised to `bp 1 18/76`, so `_current_readings` found no BP for the visit. Only "one hundred eighteen over…" was read.
2. **The number check could not see a BP.** `_NUMBER_UNIT` reads one value with a unit, so a pair never matched, even `180/76 mmHg`.
3. **The clause check did not apply.** Run 1 cited `[S49 E2]` but wrote "(2026-10-30)", and `_EARLIER_READING` treats any date as an earlier reading. Run 2's BP sentence cites nothing.

## Implementation Plan

Owner approved 2026-11-04.

1. Failing tests first: run 1's dated and cited form, run 2's uncited form, correct readings in each spoken form, a reading split across segments, and numbers that must not be rejoined.
2. `normalise.py`: rejoin a split systolic only inside a spoken pair (`1 18 over 76`, `1-50 over 95`, `1 30 by 80`, `1 oh 5 over 70`). A written slash is never rejoined, because "one 10/40" is a combination tablet.
3. `coverage.py`: a `number_mismatch` gap for a BP no input states, naming what the visit's transcript states when that is known. `_grounding_gaps` leaves those values to it.

Decisions taken with the plan:

- A source that states the BP in a form the check cannot read (Malayalam script, "one eighteen seventy-six" with no "over") gets a gap on a correct note. A false gap a clinician can see is preferred to a wrong BP passing.
- A reading split across segments passes the new check, because it reads all inputs together, but does not count as the visit's reading.

## Implementation Summary

### What changed

- `normalise.py`: `_SPOKEN_HIGH` rejoins a first value spoken in parts before "over" or "by". It leaves a written slash, a measurement, a span of time and a pair whose first value is not the higher one alone.
- `coverage.py`:
  - `_pressure_gaps` raises the `number_mismatch` gap. It reads named BPs and any pair followed by `mmHg`, and compares them with all the plan's inputs (`_input_text`), including ledger values.
  - The gap counts toward `numbers.total` and `numbers.matched`.
  - `_grounding_gaps` leaves a value no input states to `_pressure_gaps`, so each value gets one gap.
  - `_pressure_stated` also reads "130 by 80" as `130/80`. Before this, a correct note citing a line that said "130 by 80" got a false gap.
- No gateway change: `note-coverage-gaps.ts` grades a `number_mismatch` whose unit is `mmhg` as a safety-critical vital. Checked once against that file's unit rule with the real detail string; the TypeScript suite was not run because no TypeScript changed.

### Replay of the saved answers

Replayed through `execute_plan` with `allow_repair` off. No model was called. The visit's reading is now `{'BP': (['118/76'], ['[S49 E2]'])}`; before it was empty.

```text
== raw-c1-0.json
  GAP number_mismatch general_examination 180/76 mmhg in General Examination is not supported by the sources it cites; S49 states BP 118/76.
== run2-raw.json
  GAP number_mismatch general_examination 180/76 mmhg in General Examination is not supported by the sources it cites; S49 states BP 118/76.
```

The false `98 %` gap and the other gaps in those runs are unchanged.

### Tests

The new file was red first (21 failed, 17 passed), then green.

```text
baseline note_plan (before any change)        1630 passed
test_coverage_bp_number_mismatch_task1146.py  38 passed
note_plan (after)                             1668 passed
six other unit files that use note_plan       83 passed
ruff check (changed files)                    All checks passed!
black --check (changed files)                 6 files would be left unchanged.
mypy --config-file apps/harness/pyproject.toml services/note_plan/  Success: no issues found in 25 source files
```

The rest of the harness suite was not run.

### Existing tests changed

Three tests changed because of the approved behaviour, each keeping what it protects:

| Test | Why it changed |
|---|---|
| `test_coverage_bare_pressure_bug094.py` | 150/95 is in no input, so it is now a `number_mismatch` naming S5's 142/90 |
| `test_coverage_live_fix3_task1045.py` | The note's BP now counts as a checked number: (2, 2) becomes (3, 3) |
| `test_coverage_open_vitals_task1079_r11.py` | The fixture lacked the clinic record that held 138/88, so the record is now in the plan, as it was live |

### Known limits

- A correct note gets a false gap when the source states the BP in a form the check cannot read: Malayalam script, or "one eighteen seventy-six" with no "over". A ledger fact holding the value prevents it. No real Malayalam BP line was available to measure how often this happens.
- A reading split across segments passes this check but does not count as the visit's reading, so a stale value from an earlier record can still pass in that case.
- A plan with no ledger stays `unchecked`, and this check does not run.

### Files changed

- `apps/harness/src/harness/services/note_plan/normalise.py`
- `apps/harness/src/harness/services/note_plan/coverage.py`
- `apps/harness/src/harness/tests/unit/note_plan/test_coverage_bp_number_mismatch_task1146.py` (new)
- The three tests in the table above

No migrations or API changes.

## Change History

- 2026-11-04: Ticket created; cause and plan confirmed with the owner.
- 2026-11-04: Implemented test-first; both saved answers now raise the gap on replay. Awaiting the owner's merge decision.
- 2026-11-04: Merged into `dev-2.3` (`f80d2b954`). Renumbered from TASK-1145 to TASK-1146 because another session took TASK-1145 for the Redis subscriber fix while this work was in progress. Commits `cf49c5121` and `f80d2b954` still carry the old number.
- 2026-11-04: Gates re-run after the merge and renumber: `note_plan` 1668 passed; ruff, black and mypy clean.
