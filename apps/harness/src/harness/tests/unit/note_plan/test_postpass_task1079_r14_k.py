"""The restore never writes a fact the note already states — TASK-1079 round-14 follow-up lane K.

e2e r14 revisit v1 (note-R14B-v1.md), Investigations Compared:

    HbA1c is 9.2% [S53 E2]. So the patient's diabetes is not well controlled [S53 E2].
    The patient's HbA1c is 9.2%. So the patient's diabetes is not well controlled [S53 E2].

The second line is ``restore_missing_facts`` re-adding encounter 2's spoken result (S53 E2, "Your
HbA1c is 9.2%. So your diabetes is not well controlled") the section already stated: the test name
"hba1c" was looked up whole, while the note's words split it ("hba", "1"). The restore now reads
the section — and every other section of the note — for the sentence's values and terms before it
writes. Fixtures are lane P's (``test_postpass_task1079_r14``): the run's own transcript lines.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key
from harness.tests.unit.note_plan.test_postpass_task1079_r14 import PLAN

INVESTIGATIONS = "Investigations Compared"
FINDINGS = "New Findings & Complications"
PLAN_OF_CARE = "Plan of Care – Current"
FOLLOW_UP = "Follow-Up & Monitoring Strategy"

#: The v1 section as stored, without the restored duplicate.
V1_INVESTIGATIONS = (
    "ECG is normal [S50 E2]. No signs of a heart attack [S50 E2]. Troponin is 12, which is normal "
    "[S51 E2]. HbA1c is 9.2% [S53 E2]. So the patient's diabetes is not well controlled [S53 E2]."
)


def _restore(sections: dict[str, str]) -> dict[str, str]:
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(PLAN, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(PLAN, out, list(keyed))
    return {title: out[_key(title)] for title in sections}


def test_the_v1_investigations_get_no_second_hba1c_sentence() -> None:
    out = _restore({INVESTIGATIONS: V1_INVESTIGATIONS})[INVESTIGATIONS]
    assert out.count("9.2%") == 1, out
    assert out == V1_INVESTIGATIONS


def test_a_result_stated_with_its_value_alone_is_not_restored_again() -> None:
    text = "ECG is normal [S50 E2]. Troponin is 12, which is normal [S51 E2]. HbA1c 9.2% [S53 E2]."
    out = _restore({INVESTIGATIONS: text})[INVESTIGATIONS]
    assert out.count("9.2") == 1, out


def test_a_result_another_section_states_is_not_written_into_the_results_section() -> None:
    out = _restore(
        {
            INVESTIGATIONS: "ECG is normal [S50 E2]. Troponin is 12, which is normal [S51 E2].",
            FINDINGS: "HbA1c is 9.2%, so the patient's diabetes is not well controlled [S53 E2].",
        }
    )
    assert "9.2" not in out[INVESTIGATIONS], out


def test_a_result_the_note_does_not_state_is_still_restored() -> None:
    out = _restore(
        {INVESTIGATIONS: "ECG is normal [S50 E2]. Troponin is 12, which is normal [S51 E2]."}
    )
    assert out[INVESTIGATIONS].count("9.2%") == 1
    assert "[S53 E2]" in out[INVESTIGATIONS]


def test_the_follow_up_the_note_states_is_not_restored_twice() -> None:
    sections = {
        PLAN_OF_CARE: "Starting Amlodipine 5mg once daily [S68 E2].",
        FOLLOW_UP: "Review in 4 weeks with a fasting sugar [S88 E2].",
    }
    out = _restore(sections)
    assert "\n".join(out.values()).count("4 weeks") == 1, out
