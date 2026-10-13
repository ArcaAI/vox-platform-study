"""Coverage and the stored-note strip on the live V1i notes (consultation 01a135c5…, three
encounters).

* Encounter 2 wrote "Vitals stated in this consultation: HR 88 bpm [S7]" — S7 is the penicillin
  line, not the one that reads the pulse out (S16) — and the gap list was empty. A vital reading
  whose own citation states no such value is ungrounded (a vital, so safety-critical).
* Encounter 1 cited two record dates as if they were sources: "[2025-07-08]", "[2025-07-17]". They
  were reported as citations that do not resolve, and still reached the stored note and the EMR
  export. A date-shaped bracket in a citation's place is taken out like any invented citation.
* Encounters 1 and 3 wrote "SpO2 97 % [R1]" while R1 reads SpO2 98 % (97 % is an earlier visit's
  reading). The repair was told only "97 % … is not supported" and wrote 97 % again; the gap and
  the repair's Fix line now name what the cited source states instead.

Fixture ``live_v1i_task1066.json``: the blocks exactly as each encounter's first finalize prompt
rendered them, the persisted notes (the gateway's appendix left out) and the live gap lists. Each
section's ``sources`` refs are its citation brackets.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from harness.services.note_plan.coverage import (
    check_coverage,
    gap_section_keys,
    mark_stripped_citations,
    repair_directive,
    strip_unknown_citations,
)
from harness.services.note_plan.models import NotePlanV1

LIVE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_v1i_task1066.json").read_text("utf-8")
)
_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)
_ROLES = {
    "pre_summary": "pre_summary",
    "previous_visits": "pre_summary",
    "results": "results",
    "today": "encounter_ledger",
}


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")


def _plan(encounter: int, note: str) -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        {
            "key": b["key"],
            "role": _ROLES.get(b["key"], "encounter_transcript"),
            "label": b["label"],
            "content": b["content"],
            "tokens": 10,
        }
        for b in LIVE[f"blocksEnc{encounter}"]
    ]
    titles = list(LIVE[note])
    raw["blocks"] = blocks
    raw["headings"] = [{"key": _key(title), "title": title} for title in titles]
    raw["calls"] = [
        {
            "callId": "c1",
            "sectionKeys": [_key(title) for title in titles],
            "directive": "Write all sections.",
            "maxTokens": 1792,
            "promptTokens": 3000,
        }
    ]
    labels = {
        m.group(1)
        for block in blocks
        for m in re.finditer(r"^\[([SR]\d+)[\s\]]", block["content"], re.M)
    }
    raw["coverage"] = {
        "criticalFacts": [],
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    return NotePlanV1.model_validate(raw)


def _sections(note: str) -> dict[str, str]:
    return {_key(title): text for title, text in LIVE[note].items()}


def _sources(note: str) -> dict[str, list[str]]:
    return {
        _key(title): [m.group(1) for m in re.finditer(r"\[([^\]]*)\]", text)]
        for title, text in LIVE[note].items()
    }


def _gaps(encounter: int, note: str, sections: dict[str, str] | None = None) -> list[Any]:
    sections = sections or _sections(note)
    return check_coverage(_plan(encounter, note), sections, _sources(note)).gaps


# --- A vital reading cited to a line that does not state it -------------------------------------


def test_a_pulse_cited_to_the_allergy_line_is_ungrounded() -> None:
    assert LIVE["liveGaps"]["enc2"] == []
    assert "HR 88 bpm [S7]" in LIVE["noteEnc2"]["Clinical Examination Updates"]

    gaps = [
        (g.kind, g.section_key, g.detail)
        for g in _gaps(2, "noteEnc2")
        if g.section_key == "clinical_examination_updates"
    ]

    assert (
        "ungrounded",
        "clinical_examination_updates",
        "Clinical Examination Updates states pulse 88, but S7 does not state it.",
    ) in gaps


def test_the_same_pulse_cited_to_the_line_that_reads_it_out_is_grounded() -> None:
    sections = _sections("noteEnc2")
    sections["clinical_examination_updates"] = sections["clinical_examination_updates"].replace(
        "HR 88 bpm [S7]", "HR 88 bpm [S16]"
    )

    gaps = [g for g in _gaps(2, "noteEnc2", sections) if g.kind == "ungrounded"]

    assert [g for g in gaps if "pulse 88" in g.detail] == []


def test_a_dated_earlier_reading_cited_to_another_record_is_left_to_the_dated_reading_rules() -> (
    None
):
    sections = _sections("noteEnc2")
    sections["clinical_examination_updates"] = (
        "Vitals stated in this consultation: HR 88 bpm [S16]. Readings from a different visit "
        "(2025-06-20): PR 84, BP 120/70 [R1]."
    )

    gaps = [g.detail for g in _gaps(2, "noteEnc2", sections) if g.kind == "ungrounded"]

    assert [d for d in gaps if "does not state it" in d] == []


# --- A record date in a citation's place --------------------------------------------------------


def test_a_bracketed_record_date_is_taken_out_of_the_stored_note() -> None:
    plan = _plan(1, "noteEnc1")
    history = LIVE["noteEnc1"]["Past Medical & Surgical History"]
    treatment = LIVE["noteEnc1"]["Treatment History"]
    assert "(0/1) [2025-07-08]." in history
    assert "Pappillary carcinoma thyroid [2025-07-17]." in treatment

    cleaned_history, removed_history = strip_unknown_citations(plan, history)
    cleaned_treatment, removed_treatment = strip_unknown_citations(plan, treatment)

    assert "2025-07-08" not in cleaned_history
    assert "(0/1). Additional findings" in cleaned_history
    assert removed_history == ["2025-07-08"]
    assert cleaned_treatment.endswith("Pappillary carcinoma thyroid.")
    assert removed_treatment == ["2025-07-17"]


def test_the_date_citation_is_reported_unresolved_and_removed() -> None:
    plan = _plan(1, "noteEnc1")
    result = check_coverage(plan, _sections("noteEnc1"), _sources("noteEnc1"))
    _, removed = strip_unknown_citations(plan, LIVE["noteEnc1"]["Treatment History"])

    marked = mark_stripped_citations(result, removed)

    assert (
        "Citation 2025-07-17 in Treatment History does not resolve; it was removed from the note."
        in [g.detail for g in marked.gaps]
    )


def test_a_redaction_placeholder_is_still_left_as_written() -> None:
    plan = _plan(1, "noteEnc1")

    cleaned, removed = strip_unknown_citations(plan, "Seen by [NAME] [S1].")

    assert cleaned == "Seen by [NAME] [S1]."
    assert removed == []


# --- A vital read from the wrong source: the repair is told the cited value ---------------------


def test_the_unsupported_spo2_names_what_r1_states() -> None:
    assert "SpO2 97 % [R1]" in LIVE["noteEnc3"]["Clinical Examination Updates"]

    details = [g.detail for g in _gaps(3, "noteEnc3") if g.kind == "number_mismatch"]

    assert (
        "97 % in Clinical Examination Updates is not supported by the sources it cites; "
        "R1 states SpO2 98 %." in details
    )


def test_the_repair_fix_line_names_the_cited_value() -> None:
    plan = _plan(3, "noteEnc3")
    sections = _sections("noteEnc3")
    result = check_coverage(plan, sections, _sources("noteEnc3"))
    keys = gap_section_keys(plan, result)

    directive = repair_directive(plan, result, keys, {k: sections[k] for k in keys})

    assert (
        "- Fix: 97 % in Clinical Examination Updates is not supported by the sources it cites; "
        "R1 states SpO2 98 %." in directive
    )
