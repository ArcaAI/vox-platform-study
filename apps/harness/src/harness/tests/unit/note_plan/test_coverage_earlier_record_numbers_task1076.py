"""A number in a sentence the note labels as the earlier record is the earlier record's (TASK-1076).

e2e r5 L2 enc 1: Treatment History cited the spoken metformin line and then listed the clinic's
medications; once the post-pass labels that list "Earlier record: T. NEBICARD 5MG 1-0-1, …", its
doses were still checked against the metformin line only and reported "5 mg … is not supported by
the sources it cites". A labelled earlier-record sentence's numbers are checked against the history
and results blocks.
"""

from __future__ import annotations

from harness.services.note_plan.coverage import check_coverage
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

PRE_SUMMARY = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "History (not this consultation) — summary of earlier records",
    "content": "- Medications Prescribed (Latest Note):\n    - T. NEBICARD 5MG 1-0-1\n"
    "    - T. MOXILONG 0.3MG 0-0-1",
}
ENCOUNTER = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit)",
    "content": "[S7 E1 Patient 00:17] Metformin five hundred milligrams twice daily for my diabetes",
}
PLAN = _plan([PRE_SUMMARY, ENCOUNTER], ["Treatment History"])
KEY = _key("Treatment History")


def _numbers(text: str) -> list[str]:
    result = check_coverage(PLAN, {KEY: text}, {KEY: ["S7"]})
    return [gap.detail for gap in result.gaps if gap.kind == "number_mismatch"]


def test_a_labelled_earlier_record_sentence_is_checked_against_the_history() -> None:
    assert (
        _numbers(
            "Metformin 500 mg twice daily [S7 E1]. Earlier record: T. NEBICARD 5MG 1-0-1, "
            "T. MOXILONG 0.3MG 0-0-1."
        )
        == []
    )


def test_the_same_numbers_unlabelled_are_still_unsupported() -> None:
    assert _numbers(
        "Metformin 500 mg twice daily [S7 E1]. T. NEBICARD 5MG 1-0-1, T. MOXILONG 0.3MG 0-0-1."
    ) == [
        "5 mg in Treatment History is not supported by the sources it cites.",
        "0.3 mg in Treatment History is not supported by the sources it cites.",
    ]
