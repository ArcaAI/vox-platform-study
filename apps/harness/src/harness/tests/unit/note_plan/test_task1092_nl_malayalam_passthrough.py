"""TASK-1092 NL — Malayalam-mixed text passes through the final note's post-pass and coverage.

Owner directive (2026-10-22): "For English transcription, we accept the Malayalam-mixed text as a
model limitation. Do NOT filter any words." English sessions run the ml-en ASR, which writes some
English words in Malayalam script ("metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്"). A note sentence that
carries those words, cited to the line that says them, is kept word for word by the post-pass and
raises no coverage gap for its script. The coverage checker still READS the Malayalam dose
(``coverage._malayalam_doses``, TASK-1079 r15 #4) — a comparison view, never written back — so a
different dose in digits still mismatches. No model is called.
"""

from __future__ import annotations

import pytest

from harness.services.note_plan.coverage import check_coverage, cited_labels
from harness.services.note_plan.postpass import postprocess_note
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

MALAYALAM_DOSE = "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ"
E1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-10-22 09:00 UTC)",
    "content": (
        "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest\n"
        f"[S21 E1 Patient 01:16] {MALAYALAM_DOSE} ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams "
        "at night\n"
        "[S23 E1 Patient 01:27] നോ ഡോക്ടർ ടെന് മില്ലഗ്രാംസ് ഓൻലി ടെന്"
    ),
}
COMPLAINTS = "Presenting Complaints"
MEDS = "Medications & Allergies"
PLAN = _plan([E1], [COMPLAINTS, MEDS, "Plan of Care"])
MEDS_NOTE = f"{MALAYALAM_DOSE} [S21 E1]. Atorvastatin ten milligrams at night [S21 E1, S23 E1]."


def _post(sections: dict[str, str]) -> dict[str, str]:
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(PLAN, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def test_the_post_pass_keeps_every_malayalam_word_of_a_cited_sentence() -> None:
    out = _post(
        {
            COMPLAINTS: "Tightness in the chest for two days [S5 E1].",
            MEDS: MEDS_NOTE,
        }
    )
    assert MALAYALAM_DOSE in out[MEDS]
    assert "Atorvastatin ten milligrams at night" in out[MEDS]


def test_coverage_raises_no_gap_for_a_malayalam_mixed_sentence() -> None:
    key = _key(MEDS)
    result = check_coverage(
        PLAN, {key: MEDS_NOTE}, {key: cited_labels(MEDS_NOTE)}, checked_keys=[key]
    )
    assert [g for g in result.gaps if g.kind in {"number_mismatch", "ungrounded"}] == []


@pytest.mark.parametrize(
    "note",
    ["Metformin 500 mg twice daily [S21 E1].", "Metformin five hundred milligrams [S21 E1]."],
)
def test_the_malayalam_dose_is_still_read_for_the_comparison(note: str) -> None:
    key = _key(MEDS)
    result = check_coverage(PLAN, {key: note}, {key: cited_labels(note)}, checked_keys=[key])
    assert [g for g in result.gaps if g.kind == "number_mismatch"] == []


def test_a_different_dose_still_mismatches_the_malayalam_line() -> None:
    key = _key(MEDS)
    note = "Metformin 850 mg twice daily [S21 E1]."
    result = check_coverage(PLAN, {key: note}, {key: cited_labels(note)}, checked_keys=[key])
    gaps = [g.detail for g in result.gaps if g.kind == "number_mismatch"]
    assert len(gaps) == 1 and "850 mg" in gaps[0]
