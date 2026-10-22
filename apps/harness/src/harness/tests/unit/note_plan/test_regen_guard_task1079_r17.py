"""TASK-1079 round 17 lane H1 — the regenerate guard never asks for a superseded dose or a ledger id.

e2e r16 (scripted revisit, ``r16_fixture_task1079_r17``):

F1 — the whole regenerate (v3) stated "Current medications include Metformin 500 mg BD …" although
     this visit raised metformin to 1000 mg. The write-back itself refused the 500 mg (it was
     superseded), but only because no OTHER current line happened to state "500 mg": supersession
     was decided per number, not per drug, so a current "Paracetamol 500 mg" made metformin's old
     dose "current" again — restorable, and named in the gap the repair is asked to restore. And a
     unit spelled as a word ("1,000 milligrams") read as a term, so every other "… milligrams"
     history dose read as superseded by it (atorvastatin 10 mg, continued today, among them).
F2 — v3's regression gap named a ledger id as lost content ("… stated from the earlier records:
     E1-F24, something, serious"): the repair review handed the model the id it then echoed, and the
     write-back could put a ledger row prefix ("E1-F24 plan:") back into the note.

Pure; no model is called.
"""

from __future__ import annotations

import json
import re
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.regen_guard import regression_gaps, restore_lost_statements
from harness.tests.unit.note_plan import r16_fixture_task1079_r17 as r16

FACT_ID = re.compile(r"\bE\d+-F\d+\b")


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _with_current_line(line: str) -> NotePlanV1:
    """The r16 plan with one more line in this visit's transcript."""
    raw: dict[str, Any] = json.loads(json.dumps(r16.plan().model_dump(by_alias=True)))
    for block in raw["blocks"]:
        if block["key"] == r16.E2["key"]:
            block["content"] += f"\n{line}"
    return NotePlanV1.model_validate(raw)


#: This visit also states 500 mg — of another drug.
PARACETAMOL = "[S84 E2 Doctor 03:40] Paracetamol 500 mg when needed for pain"
#: v2's dated encounter-1 medication statement (``note-R16B-section-regen.md``).
E1_MEDICATIONS = (
    f"{r16.E1_LEAD}: Metformin 500 mg BD and Atorvastatin ten milligrams at night [S20 E1, S23 E1]."
)


def _whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in r16.KEYS}


# --- F1 — a superseded dose is decided per drug ---------------------------------------------------


def test_a_superseded_metformin_dose_is_never_written_back_when_another_drug_states_500_mg() -> (
    None
):
    plan = _with_current_line(PARACETAMOL)
    previous = {r16.TH: f"Allergies: Penicillin with a rash [S18 E1]. {E1_MEDICATIONS}"}
    current = _whole(**{r16.TH: "Allergies: Penicillin with a rash [S18 E1]."})

    restored = restore_lost_statements(plan, previous, current, [r16.TH])

    assert "500 mg" not in restored.get(r16.TH, "")


def test_the_gap_never_asks_the_repair_for_a_superseded_metformin_dose() -> None:
    plan = _with_current_line(PARACETAMOL)
    previous = {r16.TH: f"Allergies: Penicillin with a rash [S18 E1]. {E1_MEDICATIONS}"}
    current = _whole(**{r16.TH: "Allergies: Penicillin with a rash [S18 E1]."})

    details = " ".join(gap.detail for gap in regression_gaps(plan, previous, current, [r16.TH]))

    assert "500 mg" not in details
    assert "BD" not in details


def test_a_dose_unit_written_as_a_word_supersedes_nothing() -> None:
    """Atorvastatin 10 mg (continued today) is not superseded by "Metformin 1,000 milligrams"."""
    previous = {r16.TH: "Earlier record (2026-06-20): Atorvastatin 10 milligrams HS started."}
    current = _whole(**{r16.TH: "Allergies: Penicillin with a rash [S18 E1]."})

    [gap] = regression_gaps(r16.plan(), previous, current, [r16.TH])

    assert "10 mg" in gap.detail
    assert "milligram" not in gap.detail.lower()


def test_the_round_16_section_regenerate_is_still_not_restored_as_current() -> None:
    """The r16 shape itself: v3 lost v2's medications; the 500 mg is never written back."""
    current = _whole(**{r16.TH: "Allergies: Penicillin with a rash [S18 E1]."})

    restored = restore_lost_statements(r16.plan(), r16.V2, current, [r16.TH])

    assert "500 mg" not in restored.get(r16.TH, "")


# --- F2 — a ledger id is never lost content -------------------------------------------------------

#: ``note-R16B-v1.md``'s Review of Previous Plan (the ledger row prefix the model copied).
V1_REVIEW = (
    "Review of previous plan (Encounter 1, 2026-10-19 14:17 UTC): E1-F24 plan: It could also be "
    "something less serious. But we must rule out the heart first [S36 E1]."
)


def test_a_regression_gap_never_names_a_ledger_id() -> None:
    previous = {r16.REVIEW: V1_REVIEW}
    current = _whole(**{r16.REVIEW: r16.V2[r16.REVIEW]})

    details = " ".join(
        gap.detail for gap in regression_gaps(r16.plan(), previous, current, [r16.REVIEW])
    )

    assert not FACT_ID.search(details)


def test_a_written_back_statement_never_carries_a_ledger_row_prefix() -> None:
    previous = {
        r16.REVIEW: f"{r16.E1_LEAD}: E1-F24 plan: It could also be something less serious [S36 E1].",
        # TASK-1092 w3b N10 — the previous version is encounter 2's own note (it cites encounter
        # 2); one citing only encounter 1 would be encounter 1's note, never this one's baseline.
        r16.EXAM: "Your ECG is normal, no signs of a heart attack [S50 E2].",
    }
    current = _whole(**{r16.REVIEW: r16.V2[r16.REVIEW]})

    restored = restore_lost_statements(r16.plan(), previous, current, [r16.REVIEW])

    assert restored[r16.REVIEW] == (
        f"{r16.V2[r16.REVIEW]} {r16.E1_LEAD}: It could also be something less serious [S36 E1]."
    )
