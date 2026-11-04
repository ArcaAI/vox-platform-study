"""Round-11 lane K: this visit's open vitals are checked as this visit's, and their omission is a gap.

Live (e2e round 11, consultation ``01a15306-…``, encounter 2): the revisit ``open`` sent BP 142/90 ·
HR 78. The composed plan carried it correctly — results ``[R1] Measured vitals: BP 142/90 mmHg · HR 78
bpm`` and the Today line "Vitals measured for the current visit (Encounter 2, …) … [R1]" (read back
from the cached plan in Redis) — yet every version wrote "Not discussed" (or a symptom) under
Clinical Examination Updates, and coverage said nothing about it. Two reasons, both here:

* ``_current_readings`` merged the open reading INTO encounter 1's spoken one (values ``142/90,
  150/95``, encounter "encounter 1"), so encounter 1's older reading still counted as this visit's —
  no "this visit's reading dropped" gap could fire — and the gap text attributed the clinic's reading
  to the transcript: "… but encounter 1's transcript states BP 142/90, 150/95 [R1] [S8 E1]".
* A note stating no BP at all was never checked against the open reading: the open reading has no
  ledger fact, so no critical fact asked for it, and no repair was ever requested.

The blocks below are the live plan's own (synthetic patient), as composed for encounter 2.
"""

from __future__ import annotations

from harness.services.note_plan.coverage import check_coverage
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

ENC1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-10-19 07:18 UTC) — the PREVIOUS VISIT",
    "content": "[S5 E1 Patient 00:11] I am allergic to penicillin. It gives me a rash.\n"
    "[S7 E1 Patient 00:17] Metformin: five hundred milligrams twice daily for my diabetes.\n"
    "[S8 E1 Doctor 00:22] Your blood pressure today is 150/95\n"
    "[S9 E1 Doctor 00:26] which is high.\n"
    "[S10 E1 Doctor 00:27] I am sending you for an ECG and a troponin blood test now",
}
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R1] Measured vitals: BP 142/90 mmHg · HR 78 bpm",
}
ENC2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit, 2026-10-19 07:20 UTC) — the CURRENT visit",
    "content": "[S13 E2 Doctor 00:34] Your ECG is normal and the troponin is 12, which is normal\n"
    "[S15 E2 Patient 00:40] The tightness is a bit better today.\n"
    "[S17 E2 Doctor 00:49] I am also starting amlodipine 5mg once daily for the blood pressure",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative",
    "content": "Vitals measured for the current visit (Encounter 2, 2026-10-19 07:20 UTC), sent by "
    "the clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1] — this visit's readings, also where "
    "a History block repeats them: write them under Clinical Examination Updates as today's, "
    "citing [R1], never as an earlier record.\n"
    "Vitals stated in Encounter 1 (2026-10-19 07:18 UTC), earlier in this consultation — not the "
    "current visit's: BP 150/95 mmHg [S8 E1]",
}
EXAM = "Clinical Examination Updates"
HISTORY = "Treatment History & Response"
TITLES = [EXAM, "Investigations Compared", HISTORY]
PLAN = _plan([ENC1, RESULTS, ENC2, TODAY], TITLES)

# The live v1 note's sections (round 11, encounter 2): no BP and no pulse of this visit anywhere.
LIVE_V1 = {
    _key(EXAM): "Examination noted that tightness is a bit better today [S15 E2].",
    _key("Investigations Compared"): "ECG was normal [S13 E2]. Troponin was 12, which is normal "
    "[S13 E2].",
    _key(HISTORY): "Allergies: Penicillin; reaction: gives them a rash [S5 E1].",
}


def _gaps(sections: dict[str, str]) -> list[tuple[str | None, str]]:
    sources = {key: [] for key in sections}
    result = check_coverage(PLAN, sections, sources)
    return [(g.section_key, g.detail) for g in result.gaps if g.kind == "ungrounded"]


def test_a_note_stating_no_reading_of_this_visit_has_a_gap_naming_the_open_vitals() -> None:
    gaps = _gaps(LIVE_V1)
    exam = [detail for key, detail in gaps if key == _key(EXAM)]
    assert exam, gaps
    assert any("BP 142/90" in detail and "[R1]" in detail for detail in exam), exam
    assert any("pulse 78" in detail for detail in exam), exam
    # The gateway files it under the vital category ("states BP …").
    assert any("states BP 142/90" in detail for detail in exam), exam


def test_the_open_vitals_are_never_attributed_to_encounter_1s_transcript() -> None:
    # The live v2 regenerate: the 2025 clinic record's BP, undated, as this visit's.
    record = {
        "key": "pre_summary",
        "role": "pre_summary",
        "label": "Pre-Summary of Medical History",
        "content": "Clinic record 2025-11-14: known hypertension, BP 138/88.",
    }
    sections = {**LIVE_V1, _key(HISTORY): "Known hypertension. BP 138/88."}
    result = check_coverage(_plan([record, ENC1, RESULTS, ENC2, TODAY], TITLES), sections, {})
    gaps = [(g.section_key, g.detail) for g in result.gaps if g.kind == "ungrounded"]
    details = [detail for key, detail in gaps if key == _key(HISTORY) and "138/88" in detail]
    assert details, gaps
    for detail in details:
        assert "encounter 1's transcript" not in detail
        assert "150/95" not in detail
        assert "142/90" in detail and "[R1]" in detail
        assert "the clinic measured at the start of Encounter 2" in detail


def test_a_dated_earlier_record_leaves_the_omission_to_the_examination_heading() -> None:
    # The history states the 2025 record's BP as that record's; this visit's is still missing —
    # asked for once, where it belongs, never as a fix to the history heading.
    gaps = _gaps(
        {
            **LIVE_V1,
            _key(HISTORY): "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 "
            "mg once daily; BP 138/88.",
        }
    )
    assert [key for key, detail in gaps if "142/90" in detail] == [_key(EXAM)], gaps
    assert not [detail for key, detail in gaps if key == _key(HISTORY) and "BP" in detail], gaps


def test_only_encounter_1s_older_reading_is_this_visits_reading_dropped() -> None:
    # Encounter 1's reading, labelled as encounter 1's, but this visit's open reading nowhere.
    sections = {
        **LIVE_V1,
        _key(EXAM): "Encounter 1 (2026-10-19 07:18 UTC): BP 150/95 mmHg [S8 E1].",
    }
    gaps = _gaps(sections)
    assert any(
        key == _key(EXAM) and "142/90" in detail and "[R1]" in detail for key, detail in gaps
    ), gaps


def test_the_open_vitals_written_as_todays_reading_close_the_gap() -> None:
    sections = {**LIVE_V1, _key(EXAM): "BP 142/90 mmHg, HR 78 bpm [R1]."}
    assert _gaps(sections) == []


def test_both_readings_each_with_its_own_label_are_complete() -> None:
    sections = {
        **LIVE_V1,
        _key(EXAM): "BP 142/90 mmHg, HR 78 bpm [R1]. Encounter 1 (2026-10-19 07:18 UTC): BP "
        "150/95 mmHg [S8 E1].",
    }
    assert _gaps(sections) == []


def test_without_the_current_visit_marker_nothing_is_asked_of_the_note() -> None:
    plan = _plan([ENC1, RESULTS, ENC2], TITLES)
    result = check_coverage(plan, LIVE_V1, {key: [] for key in LIVE_V1})
    assert not [g for g in result.gaps if "142/90" in g.detail]


def test_an_exam_heading_this_run_does_not_write_is_not_asked_for_it() -> None:
    result = check_coverage(
        PLAN, LIVE_V1, {}, checked_keys=[_key("Investigations Compared"), _key(HISTORY)]
    )
    assert not [g for g in result.gaps if "142/90" in g.detail]
