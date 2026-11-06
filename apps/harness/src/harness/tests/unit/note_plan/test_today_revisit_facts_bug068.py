"""BUG-068 — the gateway adds today's non-critical facts to the Today block on a revisit. The Today
block has the ledger role, so this pins that they stay prompt input: with or without those lines the
coverage, the key-change gaps and the restore give the same answer for the same note.
"""

from __future__ import annotations

from typing import Any

from harness.services.note_plan.coverage import check_coverage
from harness.services.note_plan.key_changes import key_change_gaps
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.no_change_claims import plan_changed_today
from harness.services.note_plan.postpass import restore_missing_facts
from harness.tests.unit.note_plan.clinical_guards_fixture import _plan
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key

PLAN = "Plan of Care"
HISTORY = "History of Present Illness"
TITLES = [HISTORY, PLAN]

TODAY_BASE = "E1-F8 plan: Rest and ice [S1]"
TODAY_REVISIT = [
    "E1-F1 complaint: Knee swelling for three days [S1]",
    "E1-F2 result: Platelets 210 [S1]",
    "E1-F3 exam: Right knee warm to touch [S1]",
    "E1-F4 history: Headaches since last week, takes paracetamol 500 mg [S1]",
]


def _blocks(today: list[str]) -> list[dict[str, Any]]:
    return [
        {
            "key": "pre_summary",
            "role": "pre_summary",
            "label": "History (not this consultation) — Pre-summary",
            "content": "2026-10-12 Osteoarthritis of the right knee.",
        },
        {
            "key": "encounter_1",
            "role": "encounter_transcript",
            "label": "Encounter 1 transcript (revisit, 2026-11-05 10:58 UTC) — the CURRENT visit",
            "content": "[S1 E1 Doctor 00:01] Your knee is swollen, platelets are 210. Rest and ice.",
        },
        {
            "key": "today",
            "role": "encounter_ledger",
            "label": "Today — authoritative",
            "content": "\n".join(today),
        },
    ]


def _with(today: list[str]) -> NotePlanV1:
    return _plan(_blocks(today), TITLES)


NOTE = {_key(HISTORY): "Follow-up of the knee. [S1 E1]", _key(PLAN): "Rest and ice. [S1 E1]"}


def test_coverage_is_the_same_with_the_revisit_lines() -> None:
    bare = check_coverage(_with([TODAY_BASE]), NOTE, {})
    added = check_coverage(_with([TODAY_BASE, *TODAY_REVISIT]), NOTE, {})

    assert added.status == bare.status
    assert added.gaps == bare.gaps


def test_key_change_gaps_are_the_same_with_the_revisit_lines() -> None:
    keys = list(NOTE)

    assert key_change_gaps(_with([TODAY_BASE, *TODAY_REVISIT]), NOTE, keys) == key_change_gaps(
        _with([TODAY_BASE]), NOTE, keys
    )


def test_the_restore_writes_nothing_from_the_revisit_lines() -> None:
    restored, written = restore_missing_facts(_with([TODAY_BASE, *TODAY_REVISIT]), dict(NOTE), list(NOTE))

    assert restored == NOTE
    assert not written


def test_a_history_line_naming_a_dose_is_not_a_change_today() -> None:
    assert plan_changed_today(_with([TODAY_BASE, *TODAY_REVISIT])) is False
