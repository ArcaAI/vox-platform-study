"""Coverage on the live V1g notes (consultation 01a1354f…, wave-8 verify, three encounters).

What the live gap lists got wrong, each pinned here against the real artifacts:

* The stale-dose gap mixed two drugs: "Medications & Allergies states amlodipine 5 mg as current;
  this visit changed it to 10 mg / 500 mg" — 500 mg is metformin's, stated in the same ledger fact
  ("Amlodipine increased to 10mg once daily and Metformin continued at 500mg twice daily").
* A section the model left as "Not discussed", with "Not discussed" as its ``sources`` entry, was
  reported as an unresolved citation — a ref that is no label, names no block and is never written
  as a bracket is not a citation.
* Thirteen lab values cited ``[Pre-Summary of Medical History]`` were "not supported": the values
  are in the clinic's previous-visit records, the history the pre-summary summarises. A citation of
  one history block reads the earlier records as a whole.
* "200 ml" was "not supported" because the source writes it "2hr,200ml" — a value glued to a word
  by a comma was never read.
* Encounter 2: "Aspirin is not related to Penicillin allergy [S46]" was a SAFETY gap ("states an
  allergy to penicillin, but S46 does not state it"): the citation is the model's slip (S24 says
  it), but penicillin is this visit's own recorded allergy (ledger fact E1-F4), so the statement is
  grounded.
* Encounter 3: the model quoted a Today line inside its citation, ``[E1-F4 allergy: Patient is
  allergic … lips. [S7, S33]]``; the stored note kept it and the EMR text a stray "]". The strip
  path rewrites a nested citation as the labels it names.

Fixture ``live_v1g_task1066.json``: the blocks exactly as the composed finalize prompts rendered
them, the notes (encounter 1 before its repair — the 20-gap list — and encounters 2 and 3 as
persisted), the three stored fact ledgers and the live gap lists. Each section's ``sources`` refs are
not in the evidence; they are the section's citation brackets, plus ``Not discussed`` for a section
that says so and the ``[Anesthetic Plan]`` the live list reports — with which the checker as it ran
live reproduces the live encounter 1 list exactly.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from harness.services.note_plan import coverage
from harness.services.note_plan.coverage import check_coverage
from harness.services.note_plan.models import NotePlanV1

LIVE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_v1g_task1066.json").read_text("utf-8")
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


def _role(key: str) -> str:
    if key in _ROLES:
        return _ROLES[key]
    return "encounter_ledger" if key.startswith("ledger_") else "encounter_transcript"


def _critical_facts(through: int) -> list[dict[str, Any]]:
    """The composer's critical facts: every critical, not superseded fact (anchors: its key term)."""
    facts = [f for f in LIVE["ledgerFacts"] if int(f["factId"][1]) <= through]
    superseded = {old for f in facts for old in f["supersedes"] or ()}
    return [
        {
            "factId": f["factId"],
            "encounterSeq": int(f["factId"][1]),
            "key": f["key"],
            "kind": f["kind"],
            "anchors": [f["key"].split(":", 1)[1].replace("_", " "), *f["aliases"]],
            "numbers": f["numbers"],
            "citations": f["citations"],
        }
        for f in facts
        if f["critical"] and f["factId"] not in superseded
    ]


def _plan(encounter: int, note: str) -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        {
            "key": b["key"],
            "role": _role(b["key"]),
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
        "criticalFacts": _critical_facts(encounter),
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    return NotePlanV1.model_validate(raw)


def _sections(note: str) -> dict[str, str]:
    return {_key(title): text for title, text in LIVE[note].items()}


def _sources(note: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for title, text in LIVE[note].items():
        refs = [m.group(1) for m in re.finditer(r"\[([^\]]*)\]", text)]
        out[_key(title)] = ["Not discussed"] if text.strip() == "Not discussed" else refs
    if note == "noteEnc1v1":
        out["patient_education_consent"].append("[Anesthetic Plan]")
    return out


def _gaps(encounter: int, note: str) -> list[tuple[str, str | None, str]]:
    result = check_coverage(_plan(encounter, note), _sections(note), _sources(note))
    return [(g.kind, g.section_key, g.detail) for g in result.gaps]


ENC1 = _gaps(1, "noteEnc1v1")
LIVE_ENC1 = [(g["kind"], g["sectionKey"], g["detail"]) for g in LIVE["liveGaps"]["enc1v1"]]


def test_encounter_1_keeps_the_true_gaps_and_drops_the_false_ones() -> None:
    kept = [
        ("missing_fact", "plan_of_care", "plan fact is not stated in the note: advised."),
        (
            "number_mismatch",
            "physical_examination",
            "97 % in Physical Examination is not supported by the sources it cites.",
        ),
        (
            "unresolved_citation",
            "patient_education_consent",
            "Citation [Anesthetic Plan] in Patient Education & Consent does not resolve.",
        ),
    ]
    assert all(gap in LIVE_ENC1 for gap in kept)
    # The number gap now also names what the cited R1 states.
    kept[1] = (*kept[1][:2], kept[1][2].removesuffix(".") + "; R1 states SpO2 98 %.")
    assert sorted(ENC1) == sorted(
        [
            *kept,
            (
                "ungrounded",
                "medications_allergies",
                "Medications & Allergies states amlodipine 5 mg as current; this visit changed it "
                "to 10 mg [S21 E1, S43 E1].",
            ),
            # TASK-1074 item 2 — no encounter states SpO2; 97 % is an earlier clinic record's.
            (
                "ungrounded",
                "physical_examination",
                "Physical Examination states SpO2 97 as this visit's reading, but no encounter of "
                "this consultation states SpO2: it is an earlier record's. State its date, or say it "
                "is the clinic's earlier record, or leave it out.",
            ),
        ]
    )


def test_the_stale_dose_gap_names_only_that_drugs_current_dose() -> None:
    [stale] = [
        detail
        for kind, _, detail in ENC1
        if kind == "ungrounded" and "this visit changed" in detail
    ]

    assert "500 mg" not in stale
    assert stale.endswith("changed it to 10 mg [S21 E1, S43 E1].")


def test_a_not_discussed_section_is_not_an_unresolved_citation() -> None:
    assert [g for g in LIVE_ENC1 if g[2].startswith("Citation Not discussed")]
    assert [g for g in ENC1 if "Not discussed" in g[2]] == []


def test_lab_values_cited_to_the_pre_summary_are_read_against_the_earlier_records() -> None:
    live = [g for g in LIVE_ENC1 if g[0] == "number_mismatch" and g[1] != "physical_examination"]
    assert len(live) == 14  # 12 investigations, 1 mm, 200 ml

    assert [g for g in ENC1 if g[0] == "number_mismatch"] == [
        (
            "number_mismatch",
            "physical_examination",
            "97 % in Physical Examination is not supported by the sources it cites; "
            "R1 states SpO2 98 %.",
        )
    ]


def test_a_history_citation_never_reaches_this_visits_transcript() -> None:
    sections = {
        **_sections("noteEnc1v1"),
        "investigations": "HbA1c 8.2 % [Pre-Summary of Medical History].",
    }
    result = check_coverage(_plan(2, "noteEnc1v1"), sections, {}, checked_keys=["investigations"])

    assert [g.detail for g in result.gaps if g.kind == "number_mismatch"] == [
        "8.2 % in Investigations is not supported by the sources it cites."
    ]


def test_a_value_glued_to_a_word_by_a_comma_is_read() -> None:
    assert ("200", "ml") in coverage.extract_numbers("2hr,200ml of clear liquids")
    assert ("000", "mg") not in coverage.extract_numbers("1,000 mg")


def test_encounter_2_the_visits_own_allergy_cited_to_the_wrong_line_is_not_a_safety_gap() -> None:
    gaps = _gaps(2, "noteEnc2")

    live = LIVE["liveGaps"]["enc2"][0]
    assert live["safetyCritical"] and "S46 does not state it" in live["detail"]
    assert [g for g in gaps if g[0] == "ungrounded"] == []


def test_an_allergy_the_visit_never_recorded_still_needs_its_citation() -> None:
    sections = {
        **_sections("noteEnc2"),
        "patient_education_consent": "Aspirin is not related to Allopurinol allergy [S46].",
    }
    result = check_coverage(_plan(2, "noteEnc2"), sections, {})

    assert [g.detail for g in result.gaps if g.kind == "ungrounded"] == [
        "Patient Education & Consent states an allergy to allopurinol, but S46 does not state it."
    ]


def test_encounter_3_a_nested_fact_citation_is_stored_as_its_labels() -> None:
    text = LIVE["noteEnc3"]["Patient Education & Consent"]
    assert "[S7, S33]]" in text

    cleaned, removed = coverage.strip_unknown_citations(_plan(3, "noteEnc3"), text)

    assert cleaned == (
        "Patient is allergic to penicillin, which gave a bad rash and swelling of the lips "
        "[S7, S33]."
    )
    assert removed == []


def test_a_nested_citation_naming_only_a_fact_keeps_the_fact() -> None:
    cleaned, _ = coverage.strip_unknown_citations(
        _plan(3, "noteEnc3"), "Allergic to penicillin [E1-F4 allergy: allergic to penicillin []]."
    )
    assert cleaned == "Allergic to penicillin [E1-F4]."


def test_encounter_3_has_no_gap() -> None:
    sections = _sections("noteEnc3")
    sections["patient_education_consent"], _ = coverage.strip_unknown_citations(
        _plan(3, "noteEnc3"), sections["patient_education_consent"]
    )
    result = check_coverage(_plan(3, "noteEnc3"), sections, _sources("noteEnc3"))

    assert LIVE["liveGaps"]["enc3"] == []
    assert result.gaps == []
