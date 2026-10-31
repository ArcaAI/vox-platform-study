# BUG-094 — False safety-critical coverage gap on a revisit note (bare "pressure")

**Status:** Review · **Type:** bugfix · **Tier:** Standard
(harness `services/note_plan/coverage.py` only; no `workflows.py`, no vocabulary, no contract) ·
**Branch:** `agent/bug-094-coverage-grounding-ca4171` (base `dev-2.3`) · **Source:** TASK-1112 F-4

## Requirement Analysis
TASK-1112 L1 drove revisit consultation `01a1924a-d861-7822-9f3b-bb2c3bbd0452` (tenant ArcaAI
`50000000-…0001`, parent `01a19248-633b-7437-9146-d2a42c90bfaa`). The note it produced is ContextItem
`01a1924b-92e3-7e0c-90da-65d736ea6206`. That note was held `AWAITING_REVIEW / NOTE_COVERAGE_GAPS:1`
with one safety-critical `vital` gap. The note's BP reading is grounded in this visit's own
transcript, so the gap is false.

**Acceptance criteria**
- AC-1: Given an encounter transcript line "Your pressure today is 142 over 90", and an earlier
  record (pre-summary) that also states BP 142/90, when an examination heading states "blood
  pressure today is 142 over 90 mmHg [S5 E1]", then coverage raises no "no encounter of this
  consultation states BP" gap.
- AC-2: Given that same transcript, the visit's current BP is 142/90 (`_current_readings`). So a
  note that states a different, undated BP still gets the "as this visit's reading, but encounter 1's
  transcript states BP 142/90 [S5 E1]" gap. This keeps the safety check strict.
- AC-3: "Pressure" without a paired systolic/diastolic value is not read as a BP. Examples: a
  pulse pressure of 40, an intraocular pressure of 18.
- AC-4: The existing TASK-1074 item 2 behaviour is unchanged. An earlier clinic exam stated as
  today's, when no encounter states that vital, is still a gap
  (`test_coverage_clinic_exam_task1074.py`).

**Out of scope:** the TS categoriser (`note-coverage-gaps.ts`), which is correct for this gap;
spelled-out numbers beyond what `_normalise` already does; re-running the cluster flow.
**Assumptions:** "pressure" followed by a paired value (`142/90`, "142 over 90") within one
clause is a blood pressure in clinical speech.
**Open questions:** none that change the design.

## Current State Evaluation (reproduced read-only, 2026-10-31)
- Loki (`hope-api`, 14:09:48.861Z): "Harness draft persisted", `contextItemId 01a1924b-92e3-…`,
  `coverageStatus: gaps`, `coverageGapCount: 1`. The parent's note `01a1924a-6b15-…` was `complete`, 0 gaps.
- Admin `GET admin/consultations/01a1924a-…/notes/01a1924b-92e3-…/coverage-gaps` (console BFF,
  working tenant set to ArcaAI, then cleared) returned one gap: `ungrounded`, `vital`,
  `safetyCritical: true`, section `clinical_examination_updates`, detail "Clinical Examination
  Updates states BP 142/90 as this visit's reading, but no encounter of this consultation states BP:
  it is an earlier record's. …".
- The note section reads: "The patient's blood pressure today is 142 over 90 mmHg [S5 E1]."
- The child's FULL_TRANSCRIPT S5 reads "Doctor: Your pressure today is 142 over 90." The ledger fact
  E1-F4 `vital:blood_pressure` cites that segment. The child's audio is its own: 7 segments, a
  revisit dialogue. The "reused parent WAV" theory does not explain the gap.
- The visit's pre-summary (role `pre_summary`, which is in `earlier_corpus`) says "Blood pressure
  today is 142/90 mmHg".

**Root cause.** `apps/harness/src/harness/services/note_plan/coverage.py:1025` (`_VITAL_READINGS`
"BP") and `:1129` (`_BP_NAMED`) name a BP only as `bp | b.p. | blood pressure`. The transcript says
"pressure" alone, so `_dated_vital_readings` returns `{}` for every encounter line (checked:
`_normalise("Your pressure today is 142 over 90.")` → `'your pressure today is 142/90.'` →
`{}`). As a result, `spoken_dated` (`:1360`) has no BP. The TASK-1074 item 2 exam check
(`:1497–1516`) then sees 142/90 in `earlier_corpus` and calls the visit's own reading "an earlier
record's", whatever the sentence cites. The same miss leaves `_current_readings` without this visit's
BP, which silently weakens AC-2-type checks too. This is not revisit-specific: any transcript that
says "your pressure is X over Y" with an earlier record of the same value hits it. The revisit
pre-summary made it visible.

## Implementation Plan
Fix in `coverage.py` only: one shared BP-name fragment that also accepts bare `pressure`, except
when preceded by `pulse`, `intraocular`, `eye`, `ocular`, `venous`, `airway` or `arterial pulse`.
`_VITAL_READINGS["BP"]` and `_BP_NAMED` both use it. A BP still needs a paired `high/low` value, so
AC-3 holds by construction.

**Test list** (new `tests/unit/note_plan/test_coverage_bare_pressure_bug094.py`, built on the
`_plan`/`_key` helpers from the TASK-1066 stated-vitals tests):
1. AC-1: the live BUG-094 plan (pre-summary 142/90 + encounter "Your pressure today is 142 over 90")
   plus the live exam sentence → no "no encounter … states BP" gap. RED today.
2. AC-2: the same plan, exam "BP 150/95" undated → gap naming encounter 1's BP 142/90 [S5 E1]. RED today.
3. AC-3: `_line_readings` of "pulse pressure 40" and of "intraocular pressure 18" → no BP. Green
   guard (characterisation).
4. AC-4: the existing `test_coverage_clinic_exam_task1074.py` stays green, unchanged.

**Test-impact map:** I grepped the harness tests for bare "pressure" phrasing. No test pins bare
"pressure" as non-BP. The TASK-1066 tests use "blood pressure", which is unaffected. Gate ② runs every
`tests/unit/note_plan/` module, since they all import `coverage.py`. No fixtures or snapshots change.

**Gates:** ② only — `pytest apps/harness/src/harness/tests/unit/note_plan`, `ruff` + `mypy` on
`coverage.py`. There are no stage-③ risk flags; the harness suite is hermetic.

## Approval
- 2026-10-31 — Phases 1–3 approved as written by the owner (Tap Huynh) in session chat: "Approved: go ahead with the BUG-094 plan as written in the README."

## Implementation Summary
- `apps/harness/src/harness/services/note_plan/coverage.py`: new `_BP_NAME` fragment (`bp | b.p. |
  blood pressure | pressure` not preceded by pulse / intraocular / ocular / eye / venous / airway /
  intracranial / partial). `_VITAL_READINGS["BP"]` and `_BP_NAMED` both use it. A BP still needs its
  paired value.
- New `apps/harness/src/harness/tests/unit/note_plan/test_coverage_bare_pressure_bug094.py` has 4 tests
  (AC-1, AC-2, AC-3 twice). AC-4 is the existing TASK-1074 module, unchanged.

**Evidence**
- RED (before the fix): `2 failed, 2 passed`. AC-1 reproduced the live gap verbatim: "Clinical Examination
  Updates states BP 142/90 as this visit's reading, but no encounter of this consultation states BP:
  it is an earlier record's. …". AC-2 RED: `assert "states BP 150/95 as this visit's reading, but
  encounter 1's transcript states BP 142/90" in ''`.
- GREEN: `4 passed in 0.16s`.
- Gate ②: `pytest src/harness/tests/unit/note_plan` → `1273 passed in 29.08s`. `ruff check` → `All
  checks passed!`. `mypy coverage.py` → `Success: no issues found in 1 source file`. `black` applied
  to the new test file.
- NOT RUN: gate ③ (orchestrator's job, after merge); the cluster re-run (needs a deploy). The cluster
  note `01a1924b-92e3-…` keeps its stored gap until it is regenerated.

## Change History
- 2026-10-31 — Ticket opened from TASK-1112 F-4; reproduced read-only on the dev cluster; root cause found.
- 2026-10-31 — Fix + tests committed; status Review.

- 2026-10-31 — re-verified on the dev cluster after promote dev-1eebabd9: PASS (TASK-1112).
