"""TASK-1092 lane DT — text the model wrote under a heading the template does not have is MOVED.

Owner directive 2026-10-22: the case note follows its Document template exactly, and content the
model put under a non-template heading is moved into the matching template section rather than
dropped. ``split_sections`` used to DROP everything under an unknown heading (``## Assessment`` in a
BREN revisit plan, ``## Encounter 1 (…)`` blocks, ``## Follow up``): the stored note silently lost it.

A heading of ANOTHER call's section is still never written by this call (parallel groups cannot
overwrite each other), and a model echo of the code-built ``Today's Recorded Facts`` block is still
left out (the gateway rebuilds that block on every delivery).

Hermetic — the plan comes from the pinned fixture, with the frozen BREN revisit headings.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from harness.services.note_plan.merge import merge_sections, split_sections
from harness.services.note_plan.models import NotePlanV1

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)

BREN_REVISIT = [
    "Patient Identifiers",
    "Interval Since Last Visit",
    "Review of Previous Plan & Adherence",
    "Presenting Complaints & Updates",
    "Clinical Examination Updates",
    "Investigations Compared",
    "Treatment History & Response",
    "New Findings & Complications",
    "Plan of Care – Current",
    "Follow-Up & Monitoring Strategy",
    "Patient Education & Consent",
    "Prepared By & Signatories",
]


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower().replace("'", "")).strip("_")


KEYS = [_key(title) for title in BREN_REVISIT]


def _plan(groups: list[list[str]] | None = None) -> NotePlanV1:
    raw = json.loads(
        json.dumps(
            next(
                case["plan"]
                for case in FIXTURE["notePlans"]
                if case["name"] == "single_pass_two_encounters"
            )
        )
    )
    raw["headings"] = [{"key": _key(t), "title": t} for t in BREN_REVISIT]
    call = raw["calls"][0]
    raw["calls"] = [
        {**call, "callId": f"c{i}", "sectionKeys": keys} for i, keys in enumerate(groups or [KEYS])
    ]
    return NotePlanV1.model_validate(raw)


def test_an_unknown_heading_with_a_same_name_section_is_moved_there_unlabelled() -> None:
    plan = _plan()
    text = (
        "## Follow-Up & Monitoring Strategy\nReview in 4 weeks with a fasting sugar [S84 E2].\n\n"
        "## Follow up\nReturn earlier if the chest pain gets worse [S85 E2]."
    )
    sections = split_sections(text, plan, KEYS)
    assert sections["follow_up_monitoring_strategy"] == (
        "Review in 4 weeks with a fasting sugar [S84 E2].\n"
        "Return earlier if the chest pain gets worse [S85 E2]."
    )


def test_a_soap_heading_moves_by_meaning_and_keeps_its_label() -> None:
    plan = _plan()
    text = (
        "## Subjective\nA little better since this morning [S52 E2].\n\n"
        "## Assessment\nHbA1c 9.2%, diabetes not well controlled [S48 E2].\n\n"
        "## Plan\nIncrease metformin to 1000 mg twice daily [S63 E2]."
    )
    sections = split_sections(text, plan, KEYS)
    assert sections["presenting_complaints_updates"] == (
        "Subjective: A little better since this morning [S52 E2]."
    )
    assert sections["new_findings_complications"] == (
        "Assessment: HbA1c 9.2%, diabetes not well controlled [S48 E2]."
    )
    assert sections["plan_of_care_current"] == "Increase metformin to 1000 mg twice daily [S63 E2]."


def test_a_heading_matching_nothing_stays_with_the_section_before_it() -> None:
    plan = _plan()
    text = (
        "## Clinical Examination Updates\nBP 146/90 mmHg [S62 E2].\n\n"
        "## Encounter 1 (2026-10-22 07:20 UTC)\nHeart sounds normal [S28 E1]."
    )
    sections = split_sections(text, plan, KEYS)
    assert sections["clinical_examination_updates"] == (
        "BP 146/90 mmHg [S62 E2].\n"
        "Encounter 1 (2026-10-22 07:20 UTC): Heart sounds normal [S28 E1]."
    )


def test_the_merged_note_is_exactly_the_template() -> None:
    plan = _plan()
    text = "## Assessment\nStable [S1 E2].\n\n## Plan of Care - Current\nContinue [S2 E2]."
    note = merge_sections(plan, split_sections(text, plan, KEYS), {})
    assert re.findall(r"^## (.+)$", note, flags=re.M) == BREN_REVISIT
    assert "## Plan of Care – Current\nContinue [S2 E2]." in note
    assert "## New Findings & Complications\nAssessment: Stable [S1 E2]." in note


def test_another_calls_heading_is_still_not_written() -> None:
    plan = _plan([KEYS[:6], KEYS[6:]])
    text = (
        "## Clinical Examination Updates\nBP 146/90 [S62 E2].\n\n"
        "## Plan of Care – Current\nSneaky."
    )
    assert split_sections(text, plan, KEYS[:6]) == {
        "clinical_examination_updates": "BP 146/90 [S62 E2]."
    }


def test_an_echoed_recorded_facts_block_is_left_out() -> None:
    plan = _plan()
    text = (
        "## Patient Education & Consent\nUse the lift [S61 E2].\n\n"
        "## Today's Recorded Facts\nFrom this visit's transcript, compiled by code (not the AI)."
    )
    assert split_sections(text, plan, KEYS) == {
        "patient_education_consent": "Use the lift [S61 E2]."
    }
