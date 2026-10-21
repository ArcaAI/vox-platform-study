"""Coverage false gaps, TASK-1079 round-15 fix lane P (local e2e round 15, consultation 01a15403…).

The frames' ``note.coverage`` gaps (`e1-R15A.jsonl`, `e2-R15B.jsonl`):

4a — e1: safety-critical "500 mg in Medications & Allergies is not supported by the sources it
     cites". The note wrote "Metformin five hundred milligrams twice a day for diabetes [S21 E1]";
     S21 is the patient's line as the ASR wrote it — the dose in MALAYALAM SCRIPT ("metformin ഫിവ്
     ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ …", English words spelled in Malayalam). Round 10's number
     words did not regress: this form was never read. A Malayalam spelling of an English number word
     is read as that word when a unit follows it ("ടെന് മില്ലഗ്രാംസ്", "Ten് മിലഗ്രാം"); "ഫോർ
     ഡയബറ്റീസ്" ("for diabetes") is never read as 4.
4b — e2: "medication fact is not stated in the note: metformin dose; 000 mg". The ledger statement
     was "Metformin 1,000 milligrams twice daily …" and the gateway's statement reader took the
     value after the thousands separator ("000"; "1,500" would read "500"). A fact number is read
     whole against the statement it was taken from.
5  — e2: eight `unresolved_citation` gaps on ids no ledger carries ("E2-F63", "E2-F58" …) while the
     stored sentences carried the segment label of the same line ("[S63 E2]"): the model wrote the
     encounter tag of a segment label as a fact id inside the citation ("[S63 E2-F63]"). A fact id no
     ledger carries, in a citation part that names a known label, is that garbled tag: no gap, and it
     is taken out. A known fact id resolves to the lines it cites; an invented id standing alone is
     still reported (and stripped) as before (TASK-1066 Y1-3).
"""

from __future__ import annotations

import pytest

from harness.services.note_plan.coverage import (
    check_coverage,
    cite_segment_labels_only,
    cited_labels,
    extract_numbers,
    strip_unknown_citations,
)
from harness.services.note_plan.models import CriticalFact, NotePlanV1
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-19 11:54 UTC"
E2_TIME = "2026-10-19 11:59 UTC"
#: S21 / S23 / S24 as encounter 1's transcript carries them (encounter.transcript frame); S24 as the
#: e1 live frames rendered the same answer on another take.
S21 = (
    "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten "
    "milligrams at night"
)
E1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME})",
    "content": f"[S19 E1 Patient 01:03] Yes, Penicillin, I get a rash all over my body\n"
    f"[S21 E1 Patient 01:16] {S21}\n"
    "[S22 E1 Doctor 01:23] Sorry, did you say at a vastet in 20?\n"
    "[S23 E1 Patient 01:27] നോ ഡോക്ടർ ടെന് മില്ലഗ്രാംസ് ഓൻലി ടെന്\n"
    "[S24 E1 Patient 01:29] No Dr. Ten് മിലഗ്രാം. Only Ten്\n"
    "[S43 E1 Doctor 02:53] I am also starting Aspirin 75mg once daily after food",
}
MEDS = "Medications & Allergies"
MEDS_KEY = _key(MEDS)
E1_PLAN = _plan([E1], ["Presenting Complaints", MEDS, "Plan of Care"])


def _number_gaps(plan: NotePlanV1, key: str, text: str) -> list[str]:
    result = check_coverage(plan, {key: text}, {key: cited_labels(text)}, checked_keys=[key])
    return [g.detail for g in result.gaps if g.kind == "number_mismatch"]


# --- 4a — a dose spoken in English, written in Malayalam script ----------------------------------


def test_4a_the_e1_note_dose_in_words_is_supported_by_the_malayalam_script_line() -> None:
    note = (
        "Metformin five hundred milligrams twice a day for diabetes [S21 E1]. Atorvastatin ten "
        "milligrams at night [S21 E1, S24 E1]. Aspirin 75mg once daily after food started today "
        "[S43 E1]."
    )
    assert _number_gaps(E1_PLAN, MEDS_KEY, note) == []


@pytest.mark.parametrize(
    "note",
    [
        "Metformin 500 mg twice daily [S21 E1].",
        "Atorvastatin 10 mg at night [S23 E1].",
        "Atorvastatin 10 mg at night [S24 E1].",
    ],
)
def test_4a_digits_match_a_malayalam_script_dose(note: str) -> None:
    assert _number_gaps(E1_PLAN, MEDS_KEY, note) == []


def test_4a_a_different_dose_still_mismatches() -> None:
    gaps = _number_gaps(E1_PLAN, MEDS_KEY, "Metformin 850 mg twice daily [S21 E1].")
    assert len(gaps) == 1 and "850 mg" in gaps[0]


def test_4a_only_a_number_with_a_unit_is_read_off_malayalam_script() -> None:
    # "ഫോർ ഡയബറ്റീസ്" is "for diabetes", never 4; "ഓൻലി ടെന്" carries no unit.
    assert extract_numbers(S21) == [("500", "mg"), ("10", "mg")]
    assert extract_numbers("നോ ഡോക്ടർ ടെന് മില്ലഗ്രാംസ് ഓൻലി ടെന്") == [("10", "mg")]
    assert extract_numbers("No Dr. Ten് മിലഗ്രാം. Only Ten്") == [("10", "mg")]
    assert extract_numbers("ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ്") == []


# --- 4b — a thousands separator is never a value boundary -----------------------------------------

E2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 5 minutes after Encounter 1)",
    "content": "[S72 E2 Doctor 01:35] Because the sugars are high, I am increasing Metformin to "
    "1000mg twice daily\n"
    "[S82 E2 Doctor 02:24] Let me explain the medicines once more. Metformin 1,000 milligrams "
    "twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast.",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "E2-F12 medication: Metformin 1,000 milligrams twice daily with meals. [S82 E2]\n"
    "E2-F13 medication: Amlodipine 5mg once in the morning. [S82 E2]",
}
TREATMENT = "Treatment History & Response"
PLAN_OF_CARE = "Plan of Care – Current"


def _e2_plan(value: str, statement: str = "Metformin 1,000 milligrams") -> NotePlanV1:
    today = {**TODAY, "content": TODAY["content"].replace("Metformin 1,000 milligrams", statement)}
    plan = _plan([E2, today], [TREATMENT, PLAN_OF_CARE])
    fact = CriticalFact.model_validate(
        {
            "factId": "E2-F12",
            "encounterSeq": 2,
            "key": "metformin dose",
            "kind": "medication",
            "anchors": ["metformin"],
            "numbers": [{"value": value, "unit": "mg"}],
            "citations": ["S82"],
        }
    )
    coverage = plan.coverage.model_copy(update={"critical_facts": [fact]})
    return plan.model_copy(update={"coverage": coverage})


def _missing(plan: NotePlanV1, note: str) -> list[str]:
    keys = [_key(TREATMENT), _key(PLAN_OF_CARE)]
    sections = {_key(TREATMENT): "Not discussed", _key(PLAN_OF_CARE): note}
    result = check_coverage(plan, sections, {k: cited_labels(sections[k]) for k in keys})
    return [g.detail for g in result.gaps if g.kind == "missing_fact"]


def test_4b_extract_numbers_reads_a_thousands_separator_whole() -> None:
    assert extract_numbers("Metformin 1,000 milligrams twice daily") == [("1000", "mg")]
    assert extract_numbers("Metformin 1,000mg") == [("1000", "mg")]


def test_4b_a_fact_number_cut_at_the_separator_is_read_whole() -> None:
    plan = _e2_plan("000")
    note = "Metformin increased to 1000mg twice daily with meals [S72 E2]."
    assert _missing(plan, note) == []


def test_4b_the_whole_value_is_required() -> None:
    plan = _e2_plan("000")
    gaps = _missing(plan, "Metformin continued twice daily with meals [S72 E2].")
    assert gaps and "1000 mg" in gaps[0] and "; 000 mg" not in gaps[0], gaps


def test_4b_a_cut_value_that_reads_as_a_dose_is_read_whole_too() -> None:
    # "1,500" read as "500": a note stating 500 mg does not state the 1500 mg dose.
    plan = _e2_plan("500", statement="Metformin 1,500 milligrams")
    gaps = _missing(plan, "Metformin 500 mg twice daily with meals [S72 E2].")
    assert gaps and "1500 mg" in gaps[0], gaps
    assert _missing(plan, "Metformin 1500 mg twice daily with meals [S72 E2].") == []


def test_4b_a_number_the_statement_states_alone_is_left_as_it_is() -> None:
    plan = _e2_plan("500", statement="Metformin 500 milligrams (was 1,500)")
    assert _missing(plan, "Metformin 500 mg twice daily with meals [S72 E2].") == []


# --- 5 — a fact id no ledger carries, written as a segment's encounter tag -----------------------

COMPLAINTS = "Presenting Complaints & Updates"
E2_COMPLAINT = {
    **E2,
    "content": E2["content"] + "\n[S63 E2 Patient 00:50] Only a little when I walked fast from the "
    "parking area, it went away in a minute\n"
    "[S58 E2 Doctor 00:27] Your HbA1c is 9.2%. So your diabetes is not well controlled.",
}
GARBLED_PLAN = _plan([E2_COMPLAINT, TODAY], [COMPLAINTS, TREATMENT, PLAN_OF_CARE])
GARBLED = (
    "Patient only experienced a little tightness when walking fast from the parking area, which "
    "went away in a minute [S63 E2-F63]. HbA1c is 9.2%, so diabetes is not well controlled "
    "[S58 E2-F58]."
)


def _citation_gaps(plan: NotePlanV1, key: str, text: str) -> list[str]:
    result = check_coverage(plan, {key: text}, {key: cited_labels(text)}, checked_keys=[key])
    return [g.detail for g in result.gaps if g.kind == "unresolved_citation"]


def test_5_a_segment_label_with_a_fact_shaped_tag_is_no_unresolved_citation() -> None:
    assert _citation_gaps(GARBLED_PLAN, _key(COMPLAINTS), GARBLED) == []


def test_5_the_garbled_tag_leaves_the_stored_citation() -> None:
    stripped, removed = strip_unknown_citations(GARBLED_PLAN, GARBLED)
    stored = cite_segment_labels_only(GARBLED_PLAN, stripped)
    assert "E2-F" not in stored
    assert "parking area, which went away in a minute [S63 E2]." in stored
    assert stored.endswith("diabetes is not well controlled [S58 E2].")
    assert removed == []


def test_5_a_known_fact_id_resolves_to_the_lines_it_cites() -> None:
    text = "Metformin 1,000 milligrams twice daily with meals [E2-F12]."
    assert _citation_gaps(GARBLED_PLAN, _key(PLAN_OF_CARE), text) == []
    stripped, _ = strip_unknown_citations(GARBLED_PLAN, text)
    assert cite_segment_labels_only(GARBLED_PLAN, stripped).endswith("with meals [S82 E2].")


def test_5_an_invented_fact_id_standing_alone_is_stripped_silently() -> None:
    # TASK-1079 r17 D7 (owner decision 2026-10-21): no longer reported, still stripped.
    text = "Stress test planned [E2-F99]."
    assert _citation_gaps(GARBLED_PLAN, _key(PLAN_OF_CARE), text) == []
    stripped, removed = strip_unknown_citations(GARBLED_PLAN, text)
    assert (stripped, removed) == ("Stress test planned.", ["E2-F99"])
