"""Coverage false positives on a live two-encounter note (consultation 01a1342c…, wave-4 verify).

Both finalized notes went to review with every gap marked safety-critical, and almost every gap
was wrong:

* "Treatment History states metformin with a dose, but S21 does not name it" — the sentence cites
  ``[S9, S34]`` for metformin and amlodipine and ``[S21]`` only for aspirin and the statin. A
  comma-separated citation was not read at all, and a drug was checked against the sentence's
  citations as a whole instead of its own.
* "dose_change fact is not stated in the note: metformin; 1000 mg" — the note says "1000mg/d".
* "500 mg / 40 mg in Plan of Care is not supported" — the sentence cites the ledger facts that
  state them (``[E1-F4 dose_change, E1-F5 medication]``); only the first id of a multi-id
  citation was read, and a fact id never reached the segment it cites.
* missing-fact gaps were filed under the FIRST section ("Patient Identifiers") instead of the
  section a medication belongs in, so the repair wrote medications into an exam section.
* the model cited ``[E1-F19]``, a fact id no input carries; it stayed in the stored note.

Fixture ``live_coverage_false_positives_task1066.json``: the blocks exactly as the composed
finalize prompts rendered them, the two notes as persisted, and the live gap lists. The critical
facts are the live ledgers' (``ledgerFacts``, as the gateway lane's fixture carries them); each
section's ``sources`` refs are not in the evidence and are reconstructed so that
the checker as it ran live reproduces the live gap lists (``liveGaps``) exactly from them, which is
what makes the fixture a faithful stand-in.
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
    Path(__file__).with_name("live_coverage_false_positives_task1066.json").read_text("utf-8")
)
_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")


def _critical(fact: dict[str, Any]) -> dict[str, Any]:
    """A live ledger fact as the composer hands it to coverage (``anchorsOf``: the key's term)."""
    term = fact["key"].split(":", 1)[1].replace("_", " ")
    return {
        "factId": fact["factId"],
        "encounterSeq": int(fact["factId"][1]),
        "key": fact["key"],
        "kind": fact["kind"],
        "anchors": [term],
        "numbers": fact["numbers"],
        "citations": fact["citations"],
    }


#: The live ledgers' critical facts (allergy / medication / dose change). The live ledger cited
#: S9/S34 — the metformin lines — for amlodipine (E1-F14); S10/S35 state it.
_SAFETY = [f for f in LIVE["ledgerFacts"] if f["kind"] in ("allergy", "medication", "dose_change")]
ENC1_FACTS = [_critical(f) for f in _SAFETY if f["factId"].startswith("E1-")]
ENC2_FACTS = [_critical(f) for f in _SAFETY]


def _block(key: str, role: str, live: dict[str, str]) -> dict[str, Any]:
    return {
        "key": key,
        "role": role,
        "label": live["label"],
        "content": live["content"],
        "tokens": 10,
    }


def _plan(encounters: int, titles: list[str], facts: list[dict[str, Any]]) -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        _block("pre_summary", "pre_summary", LIVE["preSummary"]),
        _block("encounter_1", "encounter_transcript", LIVE["encounter1"]),
        _block("results", "results", LIVE["results"]),
    ]
    if encounters == 2:
        blocks.append(_block("encounter_2", "encounter_transcript", LIVE["encounter2"]))
    blocks.append(_block("today", "encounter_ledger", LIVE[f"todayEnc{encounters}"]))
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
        "criticalFacts": facts,
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    return NotePlanV1.model_validate(raw)


ENC1_PLAN = _plan(1, list(LIVE["noteEnc1"]), ENC1_FACTS)
ENC2_PLAN = _plan(2, list(LIVE["noteEnc2"]), ENC2_FACTS)
ENC1 = {_key(title): text for title, text in LIVE["noteEnc1"].items()}
ENC2 = {_key(title): text for title, text in LIVE["noteEnc2"].items()}

#: Each section's ``sources`` refs as the model wrote them (reconstructed — see the module doc).
ENC1_SOURCES = {
    "family_history": ["S15", "Pre-Summary of Medical History"],
    "past_medical_surgical_history": ["[Pre-Summary of Medical History]"],
    "treatment_history": ["S9, S34", "S21"],
    "medications_allergies": ["S7, S32", "S9, S34", "E1-F4 dose_change", "S21"],
    "investigations": ["[E1-F19]", "S17 E1"],
    "plan_of_care": [
        "[E1-F19]",
        "E1-F4 dose_change, E1-F5 medication",
        "E1-F6 medication, E1-F7 medication",
    ],
}
ENC2_SOURCES = {
    "clinical_examination_updates": [
        "S17 E1",
        "S38, E2-F2",
        "E1-F4, E1-F5",
        "E1-F6, E1-F7",
        "S25",
        "E2-F7, S41, S45",
        "S9, S34",
    ],
}


def _gaps(plan: NotePlanV1, sections: dict[str, str], sources: dict[str, list[str]]):
    return check_coverage(plan, sections, sources, repair_passes=1).gaps


def _details(gaps: Any, kind: str) -> list[str]:
    return [g.detail for g in gaps if g.kind == kind]


# --- (a) a dosed drug is checked against its OWN citation ---------------------------------------


def test_a_drug_cited_by_its_own_multi_label_citation_is_grounded() -> None:
    gaps = _gaps(ENC1_PLAN, ENC1, ENC1_SOURCES)

    # The only ungrounded statement is the undated SpO2 of the 2025-06-20 clinic set — no drug.
    assert _details(gaps, "ungrounded") == [
        "Physical Examination states SpO2 98 as current; R1 records it on 2025-06-20. State that "
        "date, or say it is the clinic's earlier record."
    ]


def test_a_drug_is_checked_against_the_citation_that_follows_it_not_the_sentences_others() -> None:
    # Metformin attributed to the aspirin line only: S21 does not name it, whatever S9 says
    # elsewhere in the same sentence.
    sections = {
        **ENC1,
        "treatment_history": (
            "Aspirin 75 milligrams once daily [S9, S34], and Metformin 500 milligrams twice "
            "daily [S21]."
        ),
    }
    details = _details(_gaps(ENC1_PLAN, sections, {}), "ungrounded")

    assert [d for d in details if "metformin" in d] == [
        "Treatment History states metformin with a dose, but S21 does not name it."
    ]
    assert [d for d in details if "aspirin" in d] == [
        "Treatment History states aspirin with a dose, but S9, S34 does not name it."
    ]


# --- (b) dose formats ---------------------------------------------------------------------------


def test_a_dose_per_day_written_mg_slash_d_states_the_dose() -> None:
    gaps = _gaps(ENC2_PLAN, ENC2, ENC2_SOURCES)

    assert not [d for d in _details(gaps, "missing_fact") if "1000" in d]


# --- (c) a cited fact id stands for its own segments --------------------------------------------


def test_numbers_cited_through_ledger_fact_ids_are_supported() -> None:
    enc1 = _gaps(ENC1_PLAN, ENC1, ENC1_SOURCES)
    enc2 = _gaps(ENC2_PLAN, ENC2, ENC2_SOURCES)

    assert _details(enc1, "number_mismatch") == []
    assert _details(enc2, "number_mismatch") == []


def test_a_fact_id_citation_reaches_the_segment_the_fact_cites() -> None:
    # E1-F5's ledger line states only metformin 500mg; its segment S20 ALSO states the amlodipine
    # 10mg the sentence carries. Citing the fact cites what the fact cites.
    sentence = (
        "Will increase amlodipine to 10mg once daily and continue metformin 500mg twice daily "
        "[E1-F5 medication]."
    )
    sections = {**ENC1, "plan_of_care": sentence}
    gaps = _gaps(ENC1_PLAN, sections, {"plan_of_care": ["E1-F5 medication"]})

    assert [g.detail for g in gaps if g.section_key == "plan_of_care"] == []


# --- a statement a later one of the same drug replaces is not required ---------------------------


def test_the_current_statement_of_each_drug_replaces_the_earlier_ones() -> None:
    def superseded(plan: NotePlanV1) -> dict[str, str]:
        texts, _ = coverage._source_texts(plan)
        return coverage.superseded_facts(plan.coverage.critical_facts or [], texts)

    enc1, enc2 = superseded(ENC1_PLAN), superseded(ENC2_PLAN)

    # Encounter 1: "take metformin / amlodipine" (S9) are replaced by S20's plan line.
    assert enc1 == {"E1-F13": "E1-F5", "E1-F14": "E1-F4"}
    # Encounter 2 replaces both drugs again; aspirin, the statin and the allergy stay current.
    assert enc2 == {
        "E1-F5": "E2-F7",
        "E1-F13": "E2-F7",
        "E1-F4": "E2-F4",
        "E1-F14": "E2-F4",
    }


def test_a_replaced_statement_the_note_leaves_out_is_not_a_gap() -> None:
    enc1 = _gaps(ENC1_PLAN, ENC1, ENC1_SOURCES)
    enc2 = _gaps(ENC2_PLAN, ENC2, ENC2_SOURCES)

    assert _details(enc1, "missing_fact") == []
    assert _details(enc2, "missing_fact") == []


def test_a_note_stating_only_the_replaced_dose_has_the_current_one_missing_and_says_so() -> None:
    old_only = {
        key: text.replace("1000mg/d", "500mg").replace("Amlodipine was continued at 10mg", "")
        for key, text in ENC2.items()
    }
    gaps = [g for g in _gaps(ENC2_PLAN, old_only, ENC2_SOURCES) if g.kind == "missing_fact"]
    by_fact = {g.fact_id: g.detail for g in gaps}

    assert "E2-F7" in by_fact
    assert "The note states only the earlier" in by_fact["E2-F7"]
    assert "500 mg" in by_fact["E2-F7"]
    assert not {"E1-F5", "E1-F13", "E1-F14", "E1-F4"} & set(by_fact)


def test_a_fact_the_note_does_not_state_is_still_missing() -> None:
    sections = {
        **ENC1,
        "treatment_history": "Aspirin 75 milligrams once daily [S21].",
        "medications_allergies": "Allergic to penicillin [S7, S32].",
        "plan_of_care": "Starting Aspirin 75 milligrams once daily [E1-F6].",
    }
    gaps = _gaps(ENC1_PLAN, sections, {})
    missing = {g.fact_id for g in gaps if g.kind == "missing_fact"}

    assert missing == {"E1-F5", "E1-F4", "E1-F7"}


# --- (e) a missing fact is filed where it belongs ------------------------------------------------


def test_a_missing_medication_fact_is_filed_under_a_medication_section_never_the_first() -> None:
    sections = {**ENC2, "review_of_previous_plan_adherence": "Not discussed"}
    sections["treatment_history_response"] = "Not discussed"
    sections["plan_of_care_current"] = "Review in 4 weeks [S42]."
    sections["clinical_examination_updates"] = "ECG was normal [S38]."
    gaps = [g for g in _gaps(ENC2_PLAN, sections, ENC2_SOURCES) if g.kind == "missing_fact"]

    assert gaps
    by_fact = {g.fact_id: g.section_key for g in gaps}
    assert by_fact["E2-F7"] == "plan_of_care_current"
    assert by_fact["E1-F6"] == "treatment_history_response"
    assert "patient_identifiers" not in by_fact.values()
    assert "clinical_examination_updates" not in by_fact.values()


def test_a_missing_fact_no_heading_fits_names_no_section() -> None:
    raw = ENC2_PLAN.to_wire()
    raw["coverage"]["criticalFacts"] = [
        {
            **ENC2_FACTS[-1],
            "factId": "E2-F99",
            "kind": "other",
            "anchors": ["lithium"],
            "citations": [],
        }
    ]
    plan = NotePlanV1.model_validate(raw)
    [gap] = [g for g in _gaps(plan, ENC2, {}) if g.kind == "missing_fact"]

    assert gap.section_key is None


# --- Y1-3: a citation no input carries ----------------------------------------------------------


def test_an_inline_citation_to_an_unknown_fact_id_is_not_a_gap() -> None:
    # TASK-1079 r17 D7 (owner decision 2026-10-21): a lone invented fact id is stripped from the
    # stored note silently (below) — it is no longer an `unresolved_citation` gap.
    sections = {**ENC1, "investigations": "Order ECG and troponin [E1-F19]."}
    result = check_coverage(ENC1_PLAN, sections, {}, repair_passes=1)

    assert "E1-F19" not in result.citations.unresolved
    assert [g for g in result.gaps if g.kind == "unresolved_citation"] == []


def test_unknown_citations_are_stripped_and_known_ones_kept() -> None:
    text, removed = coverage.strip_unknown_citations(
        ENC1_PLAN,
        "Order ECG [E1-F19]. Increase amlodipine [E1-F4 dose_change, E1-F19]. "
        "Chest tightness [S2, S99]. History [Pre-Summary of Medical History].",
    )

    assert text == (
        "Order ECG. Increase amlodipine [E1-F4 dose_change]. Chest tightness [S2]. "
        "History [Pre-Summary of Medical History]."
    )
    assert removed == ["E1-F19", "S99"]
