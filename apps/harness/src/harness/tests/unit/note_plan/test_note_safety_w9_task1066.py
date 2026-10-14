"""Note safety on the live V1 multi-encounter notes (wave-13 verify, consultation 01a13625…).

* W9-4 (encounters 2 and 3): the note stated "Measured vitals: BP 110/60 mmHg · HR 74 bpm · …
  [R1]" with no date, and R1 is the clinic's set "… recorded 2025-06-20". A 2025 clinic reading was
  read as today's and no gap was raised. A vital a note sentence cites to a DATED result line must
  carry that date, or say it is an earlier / clinic record; otherwise it is an ``ungrounded`` gap
  naming the date.
* W9-1 (encounter 1): the stored note ended a section with an unclosed citation — "… no sweating
  [S2], [S5], [S27" — which rendered raw and reached the EMR export as "no sweating,, [S27". An
  unterminated citation is closed when it names a known label and dropped when it does not, and a
  run of citations separated by commas is one citation, so stripping them leaves no comma run.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan import coverage
from harness.services.note_plan.coverage import check_coverage
from harness.services.note_plan.models import NotePlanV1

_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)

# Verbatim from the V1 prompts (fin-enc2-1.user.txt).
ENCOUNTER_1 = "\n".join(
    [
        "[S2 E1 Patient 00:05] I have had chest tightness for about two weeks",
        "[S5 E1 Patient 00:20] Sometimes it goes to the left arm, a little breathless, no sweating",
        "[S27 E1 Doctor 02:03] Good Morning, Dr. I have had chest tightness for about two weeks. "
        "Mostly when I climb stairs or walk fast",
    ]
)
ENCOUNTER_2 = "\n".join(
    [
        "[S33 E2 Doctor 02:29] Your ECG is normal and the troponin is negative",
        "[S34 E2 Doctor 02:33] That is good news",
    ]
)
RESULTS = "\n".join(
    [
        "[R1] Measured vitals: BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % "
        "· Wt 77.5 kg · Ht 163 cm · Pain 0/10 · recorded 2025-06-20",
        "[R2] Case note: BP 140/90 mmHg, pulse 80.",
    ]
)
TITLES = {
    "presenting_complaints": "Presenting Complaints",
    "examination": "Examination Findings",
}


def _plan() -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        ("encounter_1", "encounter_transcript", "Encounter 1 transcript (new-visit)", ENCOUNTER_1),
        ("results", "results", "History (not this consultation) — Results", RESULTS),
        ("encounter_2", "encounter_transcript", "Encounter 2 transcript (revisit)", ENCOUNTER_2),
    ]
    raw["blocks"] = [
        {"key": key, "role": role, "label": label, "content": content, "tokens": 10}
        for key, role, label, content in blocks
    ]
    raw["headings"] = [{"key": key, "title": title} for key, title in TITLES.items()]
    raw["calls"] = [
        {
            "callId": "c1",
            "sectionKeys": list(TITLES),
            "directive": "Write all sections.",
            "maxTokens": 1792,
            "promptTokens": 3000,
        }
    ]
    labels = ("S2", "S5", "S27", "S33", "S34", "R1", "R2")
    raw["coverage"] = {
        "criticalFacts": [],
        "sourceIds": {
            label: {
                "id": f"id-{label}",
                "v": 1,
                "kind": "result" if label.startswith("R") else "segment",
            }
            for label in labels
        },
    }
    return NotePlanV1.model_validate(raw)


PLAN = _plan()


def _ungrounded(examination: str) -> list[str]:
    sections = {
        "presenting_complaints": "Chest tightness for about two weeks [S2].",
        "examination": examination,
    }
    result = check_coverage(PLAN, sections, {})
    return [g.detail for g in result.gaps if g.kind == "ungrounded"]


# --- W9-4 ----------------------------------------------------------------------------------------

LIVE_ENC2 = (
    "Measured vitals: BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % [R1]. "
    "ECG is normal and troponin is negative [S33]."
)


def test_an_undated_vital_cited_to_a_dated_result_is_an_ungrounded_gap() -> None:
    gaps = _ungrounded(LIVE_ENC2)

    assert any(
        "states BP 110/60 as current; R1 records it on 2025-06-20" in gap for gap in gaps
    ), gaps
    assert any("states pulse 74 as current; R1 records it on 2025-06-20" in gap for gap in gaps)
    assert any("states SpO2 98 as current; R1 records it on 2025-06-20" in gap for gap in gaps)
    assert any("states Temp 97.8 as current; R1 records it on 2025-06-20" in gap for gap in gaps)


def test_the_encounter_3_wording_is_caught_too() -> None:
    gaps = _ungrounded(
        "Measured vitals: BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % · "
        "Wt 77.5 kg · Ht 163 cm · Pain 0/10 [R1]. Conscious level: Normal."
    )
    assert any("states BP 110/60 as current; R1 records it on 2025-06-20" in gap for gap in gaps)


def test_a_vital_stated_with_its_date_is_not_a_gap() -> None:
    assert (
        _ungrounded("Clinic vitals of 2025-06-20: BP 110/60 mmHg, HR 74 bpm, SpO2 98 % [R1].") == []
    )


def test_a_vital_framed_as_the_clinic_record_is_not_a_gap() -> None:
    assert _ungrounded("Previous clinic record: BP 110/60 mmHg, SpO2 98 % [R1].") == []
    assert _ungrounded("Clinic record: BP 110/60 mmHg [R1].") == []


def test_a_vital_cited_to_an_undated_result_is_not_a_date_gap() -> None:
    assert _ungrounded("BP 140/90 mmHg [R2].") == []


# --- W9-1 ----------------------------------------------------------------------------------------

LIVE_ENC1 = (
    "Chest tightness for about two weeks, mostly when climbing stairs or walking fast. Sometimes "
    "goes to the left arm, with a little breathlessness, but no sweating [S2], [S5], [S27"
)


def _stored(text: str) -> str:
    cleaned, _ = coverage.strip_unknown_citations(PLAN, text)
    return coverage.cite_segment_labels_only(PLAN, cleaned)


def test_an_unclosed_known_citation_is_closed_and_the_run_is_one_citation() -> None:
    stored = _stored(LIVE_ENC1)

    assert stored.endswith("but no sweating [S2 E1, S5 E1, S27 E1]")
    assert "[S27" not in stored.replace("[S2 E1, S5 E1, S27 E1]", "")


def test_an_unclosed_unknown_citation_is_dropped() -> None:
    cleaned, removed = coverage.strip_unknown_citations(PLAN, "No sweating [S2], [S99")

    assert cleaned == "No sweating [S2]"
    assert removed == ["S99"]


def test_an_unclosed_citation_mid_note_is_closed_at_its_line_end() -> None:
    cleaned, _ = coverage.strip_unknown_citations(PLAN, "No sweating [S5\nChest tightness [S2].")

    assert cleaned == "No sweating [S5]\nChest tightness [S2]."


def test_stripping_citations_leaves_no_comma_run() -> None:
    cleaned, removed = coverage.strip_unknown_citations(PLAN, "No sweating [S98], [S99], [S5].")

    assert removed == ["S98", "S99"]
    assert cleaned == "No sweating [S5]."
    assert ",," not in cleaned and ", ," not in cleaned


def test_an_unclosed_bracket_in_prose_is_left_alone() -> None:
    assert coverage.strip_unknown_citations(PLAN, "Seen by [NAME")[0] == "Seen by [NAME"
