"""TASK-1079 round-17 lane H2 — owner decision D7 (2026-10-21): a lone invented fact id is
stripped silently.

A citation to a fact id no ledger carries ("[E1-F19]", e2e r16 v3: four of them) names no source;
the stored note never keeps it (``strip_unknown_citations``), and it is no longer reported as an
``unresolved_citation`` gap — the garbled tag beside a valid label already was not (round 15 #5).
An invented SEGMENT label ("[S99]") still names a transcript line that does not exist and is still
a gap.
"""

from __future__ import annotations

from harness.services.note_plan import coverage
from harness.services.note_plan.coverage import check_coverage
from harness.tests.unit.note_plan.test_coverage_false_positives_task1066 import ENC1, ENC1_PLAN


def _unresolved(sections: dict[str, str], sources: dict[str, list[str]] | None = None):  # type: ignore[no-untyped-def]
    result = check_coverage(ENC1_PLAN, sections, sources or {}, repair_passes=1)
    return result, [g for g in result.gaps if g.kind == "unresolved_citation"]


def test_a_lone_invented_fact_id_is_no_gap() -> None:
    result, gaps = _unresolved({**ENC1, "investigations": "Order ECG and troponin [E1-F19]."})
    assert gaps == [], gaps
    assert "E1-F19" not in result.citations.unresolved


def test_an_invented_fact_id_written_as_a_source_ref_is_no_gap() -> None:
    result, gaps = _unresolved(
        {**ENC1, "investigations": "Order ECG and troponin [E1-F19 investigations]."},
        {"investigations": ["[E1-F19 investigations]"]},
    )
    assert gaps == [], gaps
    assert result.citations.unresolved == []


def test_an_invented_segment_label_is_still_a_gap() -> None:
    result, gaps = _unresolved({**ENC1, "investigations": "Order ECG and troponin [S99]."})
    assert [g.section_key for g in gaps] == ["investigations"], gaps
    assert "S99" in result.citations.unresolved


def test_the_invented_fact_id_is_still_stripped_from_the_text() -> None:
    text, removed = coverage.strip_unknown_citations(ENC1_PLAN, "Order ECG [E1-F19].")
    assert text == "Order ECG."
    assert removed == ["E1-F19"]
