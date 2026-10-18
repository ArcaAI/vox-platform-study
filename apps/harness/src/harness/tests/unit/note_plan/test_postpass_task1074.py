"""The final note's deterministic post-pass (TASK-1074 items 4 and 5).

e2e r3 L3 (ArcaAI BREN, consultation ``01a14d9e-a004…``), the stored final note:

* Presenting Complaints: "The tightness is a bit better today [S4 E1], The tightness is a bit better
  today [S12 E1], …" — one sentence thirteen times, each with its own label. Owner decision
  2026-10-18: a same-section verbatim repeat is COLLAPSED (its labels kept), and repeated content in
  a demographics section that another section states is not written there again.
* Plan of Care: "To perform TG, ATG review with reports on 17/07/2025." and Patient Education &
  Consent: "High Risk consent required, ICU." — uncited clinic text from the history blocks, written
  as this visit's. A sentence that cites no source and repeats a history line is labelled as that
  record, with its date.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_sections
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = [
    "Patient Demographics",
    "Presenting Complaints",
    "Past Medical & Surgical History",
    "Plan of Care",
    "Patient Education & Consent",
]
PRE_SUMMARY = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "History (not this consultation) — summary of earlier records",
    "content": "Pre-Summary of Medical History\n- Plan of Care (Latest Note):\n"
    "    - Nuclear medicine opinion for radioiodine scan and need for radio iodine therapy.",
}
PREVIOUS = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2025-07-17 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\nPlan of Care\n"
    "to do tsh on 16/07/2025 and TG , ATG review with reports on 17/07/2025\n\n"
    "2025-06-20 · ANAESTHESIA · Dr. Y · PATIENT CASE SHEET\nSpecial Requirements\n"
    "High Risk consent required,ICU",
}
ENCOUNTER = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit)",
    "content": "[S4 E1 Doctor 00:06] The tightness is a bit better today\n"
    "[S12 E1 Doctor 00:30] The tightness is a bit better today\n"
    "[S18 E1 Doctor 00:40] Yes, review in four weeks",
}
PLAN = _plan([PRE_SUMMARY, PREVIOUS, ENCOUNTER], TITLES)


def _run(sections: dict[str, str]) -> dict[str, str]:
    keyed = {_key(title): text for title, text in sections.items()}
    return {
        title: postprocess_sections(PLAN, keyed, list(keyed))[_key(title)] for title in sections
    }


def test_a_sentence_repeated_with_its_own_labels_is_written_once_with_all_of_them() -> None:
    out = _run(
        {
            "Presenting Complaints": "The tightness is a bit better today [S4 E1], The tightness is "
            "a bit better today [S12 E1], The tightness is a bit better today [S32 E1]"
        }
    )
    assert (
        out["Presenting Complaints"]
        == "The tightness is a bit better today [S4 E1, S12 E1, S32 E1]"
    )


def test_repeated_sentences_collapse_and_a_different_number_stays() -> None:
    out = _run(
        {
            "Plan of Care": "Metformin increased to 1000 mg twice daily [S5 E1]. Metformin increased "
            "to 1000 mg twice daily [S13 E1]. Metformin increased to 500 mg twice daily [S2 E1]."
        }
    )
    assert out["Plan of Care"] == (
        "Metformin increased to 1000 mg twice daily [S5 E1, S13 E1]. "
        "Metformin increased to 500 mg twice daily [S2 E1]."
    )


def test_uncited_history_text_in_a_current_section_is_labelled_with_its_date() -> None:
    out = _run(
        {
            "Plan of Care": "To perform TG, ATG review with reports on 17/07/2025. Review in four "
            "weeks [S18 E1].",
            "Patient Education & Consent": "High Risk consent required, ICU.",
        }
    )
    assert out["Plan of Care"] == (
        "Earlier record (2025-07-17): To perform TG, ATG review with reports on 17/07/2025. "
        "Review in four weeks [S18 E1]."
    )
    assert out["Patient Education & Consent"] == (
        "Earlier record (2025-06-20): High Risk consent required, ICU."
    )


def test_undated_history_text_is_labelled_without_a_date() -> None:
    out = _run(
        {
            "Plan of Care": "Nuclear medicine opinion for radioiodine scan and need for radio iodine therapy."
        }
    )
    assert out["Plan of Care"] == (
        "Earlier record: Nuclear medicine opinion for radioiodine scan and need for radio iodine "
        "therapy."
    )


def test_a_history_section_and_a_labelled_sentence_are_left_alone() -> None:
    text = "High Risk consent required, ICU."
    # TASK-1078 item 2 — past history copied from a clinic sheet carries the record's date too.
    assert _run({"Past Medical & Surgical History": text})["Past Medical & Surgical History"] == (
        f"Earlier record (2025-06-20): {text}"
    )
    dated = "Earlier record (2025-06-20): High Risk consent required, ICU."
    assert _run({"Patient Education & Consent": dated})["Patient Education & Consent"] == dated


def test_demographics_does_not_repeat_what_another_section_states() -> None:
    out = _run(
        {
            "Patient Demographics": "Name: Not stated. The tightness is a bit better today [S4 E1].",
            "Presenting Complaints": "The tightness is a bit better today [S4 E1].",
        }
    )
    assert out["Patient Demographics"] == "Name: Not stated."
    assert out["Presenting Complaints"] == "The tightness is a bit better today [S4 E1]."
