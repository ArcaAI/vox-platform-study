"""Coverage and the stored note on the live V2 multi-pod notes (wave-12 verify, three patients).

* W8L-2 (P1 encounter 1): the stored note kept ``[previous_visits]`` in the middle of a sentence —
  "Total Thyroidectomy … (2025-07-08) [previous_visits] and S/P rotator cuff repair". A block
  name is a citation wherever it stands; only a bracket that names no input block is read as prose.
* W8L-3 (P2 encounters 2 and 3): "medication fact is not stated in the note: vastatin; 40 mg"
  while the note says "a statin 40mg at night" — the ASR merged the article into the drug's name
  ("a statin" → "vastatin"). A drug named with such a merge is still the drug; its dose is still
  checked exactly.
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

ENCOUNTER_1 = "\n".join(
    [
        "[S20 E1 Doctor 01:28] I will increase amlodipine to 10mg once daily",
        "[S21 E1 Patient 01:37] I am also starting Aspirin 75mg once daily. and at a vastatin 40mg "
        "at night",
    ]
)
LEDGER_1 = "\n".join(
    [
        "E1-F6 medication: Patient is starting Aspirin 75mg once daily. [S21]",
        "E1-F7 medication: Patient is starting a vastatin 40mg at night. [S21]",
    ]
)
PREVIOUS_VISITS = (
    "- 2025-07-08 Total Thyroidectomy for Papillary thyroid carcinoma, Classic subtype"
)
TITLES = {
    "past_medical_surgical_history": "Past Medical & Surgical History",
    "medications_allergies": "Medications & Allergies",
}


def _fact(fact_id: str, key: str, anchor: str, number: tuple[str, str]) -> dict[str, Any]:
    return {
        "factId": fact_id,
        "encounterSeq": 1,
        "key": key,
        "kind": "medication",
        "anchors": [anchor],
        "numbers": [{"value": number[0], "unit": number[1]}],
        "citations": ["S21"],
    }


FACTS = [
    _fact("E1-F6", "medication:aspirin", "aspirin", ("75", "mg")),
    _fact("E1-F7", "medication:vastatin", "vastatin", ("40", "mg")),
]


def _plan() -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        (
            "previous_visits",
            "pre_summary",
            "History (not this consultation) — Previous visits stated by the clinic",
            PREVIOUS_VISITS,
        ),
        ("encounter_1", "encounter_transcript", "Encounter 1 transcript (new-visit)", ENCOUNTER_1),
        ("ledger_1", "encounter_ledger", "Encounter 1 fact ledger", LEDGER_1),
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
    raw["coverage"] = {
        "criticalFacts": FACTS,
        "sourceIds": {
            label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in ("S20", "S21")
        },
    }
    return NotePlanV1.model_validate(raw)


PLAN = _plan()


def _missing(medications: str) -> list[str]:
    sections = {
        "past_medical_surgical_history": "Total Thyroidectomy (2025-07-08) [previous_visits].",
        "medications_allergies": medications,
    }
    result = check_coverage(PLAN, sections, {})
    return [g.detail for g in result.gaps if g.kind == "missing_fact"]


# --- W8L-2 ---------------------------------------------------------------------------------------


def test_a_block_name_cited_mid_sentence_never_reaches_the_stored_note() -> None:
    text = coverage.cite_segment_labels_only(
        PLAN,
        "Surgical history includes Total Thyroidectomy for Papillary thyroid carcinoma, Classic "
        "subtype (2025-07-08) [previous_visits] and S/P rotator cuff repair RT- under GA (2024).",
    )

    assert text == (
        "Surgical history includes Total Thyroidectomy for Papillary thyroid carcinoma, Classic "
        "subtype (2025-07-08) and S/P rotator cuff repair RT- under GA (2024)."
    )


def test_a_block_name_written_by_its_label_mid_sentence_is_taken_out_too() -> None:
    text = coverage.cite_segment_labels_only(
        PLAN, "Thyroidectomy [Previous visits, S20] and rotator cuff repair."
    )

    assert text == "Thyroidectomy [S20 E1] and rotator cuff repair."


def test_a_bracket_in_the_prose_that_names_no_block_and_a_link_are_left_alone() -> None:
    prose = "Mild pain [sic] today. See [Previous visits](notes). Seen by [NAME] in clinic."

    assert coverage.cite_segment_labels_only(PLAN, prose) == prose


# --- W8L-3 ---------------------------------------------------------------------------------------


def test_a_drug_the_asr_merged_with_its_article_is_stated_by_its_name() -> None:
    assert (
        _missing(
            "Patient is starting Aspirin 75mg once daily [S21] and a statin 40mg at night [S21]."
        )
        == []
    )


def test_the_dose_is_still_checked_exactly() -> None:
    assert _missing(
        "Patient is starting Aspirin 75mg once daily [S21] and a statin 20mg at night [S21]."
    ) == ["medication fact is not stated in the note: vastatin; 40 mg."]


def test_a_different_drug_is_not_the_drug() -> None:
    assert _missing(
        "Patient is starting Aspirin 75mg once daily [S21] and a nystatin 40mg at night [S21]."
    ) == ["medication fact is not stated in the note: vastatin; 40 mg."]
