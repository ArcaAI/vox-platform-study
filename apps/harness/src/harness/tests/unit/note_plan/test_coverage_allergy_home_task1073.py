"""A missing allergy is filed under a section the repair can write (TASK-1073 item 5).

e2e r2 L2 (ArcaAI BREN follow-up, consultation ``01a14d1d…``): the encounter-2 final note dropped
encounter 1's penicillin allergy. Coverage found it missing, but the BREN follow-up template has no
allergy, medication or subjective heading, so ``_gap_section`` filed the gap under no section,
``gap_section_keys`` skipped it, and the ONE repair call was never asked for it — the note reached
AWAITING_REVIEW with the allergy still absent. The allergy is now filed under the heading that holds
the treatment history (else the history), the same section the gateway's directive names.
"""

from __future__ import annotations

import json
from pathlib import Path

from harness.services.note_plan.coverage import check_coverage, gap_section_keys
from harness.services.note_plan.models import NotePlanV1

BREN_REVISIT = [
    {"key": "patient_identifiers", "title": "Patient Identifiers"},
    {"key": "interval_since_last_visit", "title": "Interval Since Last Visit"},
    {"key": "review_of_previous_plan_adherence", "title": "Review of Previous Plan & Adherence"},
    {"key": "presenting_complaints_updates", "title": "Presenting Complaints & Updates"},
    {"key": "investigations_compared", "title": "Investigations Compared"},
    {"key": "treatment_history_response", "title": "Treatment History & Response"},
    {"key": "plan_of_care_current", "title": "Plan of Care – Current"},
]


def _plan(headings: list[dict[str, str]]) -> NotePlanV1:
    raw = json.loads(
        (Path(__file__).with_name("live_two_encounter_plan_task1045.json")).read_text(
            encoding="utf-8"
        )
    )
    raw["headings"] = headings
    raw["calls"][0]["sectionKeys"] = [h["key"] for h in headings]
    return NotePlanV1.model_validate(raw)


def _sections(headings: list[dict[str, str]]) -> dict[str, str]:
    text = {
        "presenting_complaints_updates": "Chest tightness for two days [S2 E1].",
        "treatment_history_response": "Takes metformin 500 mg twice daily for diabetes [S6 E1].",
        "plan_of_care_current": "Sending for an ECG [S7 E1]. Metformin increased [S10 E2]. "
        "Amlodipine started [S11 E2]. Follow up in four weeks [S11 E2].",
    }
    return {h["key"]: text.get(h["key"], "Not discussed") for h in headings}


def test_the_missing_allergy_is_filed_under_treatment_history_and_repaired() -> None:
    plan = _plan(BREN_REVISIT)
    keys = [h["key"] for h in BREN_REVISIT]
    result = check_coverage(plan, _sections(BREN_REVISIT), {}, repair_passes=1, checked_keys=keys)

    missing = [g for g in result.gaps if g.kind == "missing_fact" and g.fact_id == "E1-F2"]
    assert len(missing) == 1
    assert missing[0].section_key == "treatment_history_response"
    assert "treatment_history_response" in gap_section_keys(plan, result)


def test_a_template_with_a_history_heading_only_files_it_there() -> None:
    headings = [
        {"key": "presenting_complaints_updates", "title": "Presenting Complaints & Updates"},
        {"key": "history_of_illness", "title": "History of Illness"},
        {"key": "plan_of_care_current", "title": "Plan of Care"},
    ]
    plan = _plan(headings)
    result = check_coverage(
        plan, _sections(headings), {}, repair_passes=1, checked_keys=[h["key"] for h in headings]
    )

    missing = [g for g in result.gaps if g.kind == "missing_fact" and g.fact_id == "E1-F2"]
    assert [g.section_key for g in missing] == ["history_of_illness"]
