"""The stored note's citations are well formed (TASK-1068 H2, e2e 2026-10-14, L3).

The stored note of consultation 01a13991 carried:

* ``[S5] [S13] [S23] [S33] [S43] [S55] [S75]`` — a whitespace run of brackets, which a console
  that renders each label as a chip shows as "S5S13S23…";
* ``[S6, S14, S24, S34, S44, S56, S66, S76]`` — eight labels, none with its encounter;
* ``[S42 E1 Doctor 03:08, S64 E1 Doctor 03:08, S52 E1 Patient 02:31]`` — the transcript line's
  speaker and time copied into the citation, shown inline under Presenting Complaints.

Stored, a citation is one bracket of ``S<n> E<k>`` labels (the encounter read from the transcript
line the label opens), de-duplicated and capped; never a speaker or a time.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan import coverage
from harness.services.note_plan.models import NotePlanV1

_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)

ENCOUNTER_1 = "\n".join(
    f"[S{n} E1 {'Doctor' if n % 2 else 'Patient'} 00:{n:02d}] line {n}" for n in range(1, 10)
)
ENCOUNTER_2 = "\n".join(f"[S{n} E2 Doctor 01:{n:02d}] line {n}" for n in range(10, 13))
LEDGER_2 = "E2-F1 medication: amlodipine 5mg once daily [S10, S11]"


def _plan() -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        ("encounter_1", "encounter_transcript", "Encounter 1 transcript", ENCOUNTER_1),
        ("encounter_2", "encounter_transcript", "Encounter 2 transcript", ENCOUNTER_2),
        ("ledger_2", "encounter_ledger", "Encounter 2 fact ledger", LEDGER_2),
        ("results", "results", "TEST RESULTS", "[R1] HbA1c 6.2 % (2025-06-18)"),
    ]
    raw["blocks"] = [
        {"key": key, "role": role, "label": label, "content": content, "tokens": 10}
        for key, role, label, content in blocks
    ]
    raw["coverage"] = {
        "criticalFacts": [],
        "sourceIds": {
            **{f"S{n}": {"id": f"id-S{n}", "v": 1, "kind": "segment"} for n in range(1, 13)},
            "R1": {"id": "id-R1", "v": 1, "kind": "result"},
        },
    }
    return NotePlanV1.model_validate(raw)


PLAN = _plan()


def _stored(text: str) -> str:
    cleaned, _ = coverage.strip_unknown_citations(PLAN, text)
    return coverage.cite_segment_labels_only(PLAN, cleaned)


def test_speaker_and_time_never_reach_the_stored_citation() -> None:
    stored = _stored("Tightness is a bit better today [S4 E1 Doctor 03:08, S6 E1 Patient 02:31]")

    assert stored == "Tightness is a bit better today [S4 E1, S6 E1]"


def test_a_bare_label_gains_the_encounter_of_its_transcript_line() -> None:
    assert _stored("Amlodipine started [S2, S11].") == "Amlodipine started [S2 E1, S11 E2]."


def test_a_whitespace_run_of_citations_is_one_citation() -> None:
    assert _stored("Thyroid nodular disease [S1] [S3] [S5].") == (
        "Thyroid nodular disease [S1 E1, S3 E1, S5 E1]."
    )


def test_a_long_citation_is_capped() -> None:
    stored = _stored("Metformin increased [S1, S2, S3, S4, S5, S6, S7, S8].")

    assert stored == "Metformin increased [S1 E1, S2 E1, S3 E1]."


def test_a_repeated_label_is_cited_once() -> None:
    assert _stored("Chest pain [S3 E1 Doctor 00:03, S3, S3 E1].") == "Chest pain [S3 E1]."


def test_a_fact_id_resolves_to_its_segments_with_their_encounter() -> None:
    assert (
        _stored("Amlodipine 5mg once daily [E2-F1].")
        == "Amlodipine 5mg once daily [S10 E2, S11 E2]."
    )


def test_a_result_label_and_prose_brackets_are_left_alone() -> None:
    prose = "HbA1c 6.2 % [R1]. Seen by [NAME] [ID]. Mild pain [sic] today [S12 E2]."

    assert _stored(prose) == prose
