"""TASK-1092 lane NOTE X2 — the regenerate guard never defends a false "no changes to the plan".

e2e r17 rerun (``r17c_fixture_task1092``): v1 and v2 stated "No changes to the plan were made based
on Encounter 2." under Review of Previous Plan & Adherence, though this visit raised metformin to
1000 mg and started amlodipine. The whole regenerate (v3) dropped it — a correction — and the guard
answered with the gap "Review of Previous Plan & Adherence no longer states what the previous
version of this note stated from the earlier records: changes.", asking the repair to write it
back. A claim this visit's own dose changes contradict is never lost content. Pure; no model call.

The gap says the run's plan grounded "changes" in its earlier records; which history block carried
the word is not in the evidence, so :data:`HISTORY_WITH_CHANGES` adds it as a pre-summary row.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.regen_guard import regression_gaps, restore_lost_statements
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


#: A history block stating "changes", as the run's earlier records did (see the module docstring).
HISTORY_WITH_CHANGES = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "History (not this consultation) — Pre-summary of medical history",
    "content": "Diet and medication changes were advised for diabetes at the last clinic visit.",
}


def _plan():  # type: ignore[no-untyped-def]
    return r17._plan(
        [r17.CLINIC, HISTORY_WITH_CHANGES, r17.E1, r17.E2, r17.TODAY, r17.PREVIOUS_PLAN], r17.TITLES
    )


def test_the_fixture_grounds_changes_as_the_run_did() -> None:
    previous = {r17.REVIEW: "The dose changes were explained [S52 E2]."}
    current = _whole(**{r17.REVIEW: r17.V3_REVIEW})
    gaps = regression_gaps(_plan(), previous, current, [r17.REVIEW])
    assert gaps and "changes" in gaps[0].detail, gaps


def _whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in r17.KEYS}


def test_x2_dropping_a_false_no_change_claim_is_no_regression() -> None:
    previous = {r17.REVIEW: r17.V1_REVIEW}
    current = _whole(**{r17.REVIEW: r17.V3_REVIEW})

    gaps = regression_gaps(_plan(), previous, current, [r17.REVIEW])

    assert not [gap for gap in gaps if gap.section_key == r17.REVIEW], gaps


def test_x2_the_false_claim_is_never_written_back() -> None:
    previous = {r17.REVIEW: r17.V1_REVIEW}
    current = _whole(**{r17.REVIEW: "Encounter 1's orders and plan were reviewed."})

    restored = restore_lost_statements(_plan(), previous, current, [r17.REVIEW])

    assert "No changes" not in restored.get(r17.REVIEW, ""), restored


def test_x2_the_rest_of_the_previous_review_is_still_guarded() -> None:
    previous = {
        r17.REVIEW: f"{r17.V1_REVIEW} Troponin was 12, which is normal [S52 E2].",
    }
    current = _whole(**{r17.REVIEW: "Encounter 1's orders and plan were reviewed."})

    gaps = regression_gaps(_plan(), previous, current, [r17.REVIEW])

    assert [gap for gap in gaps if gap.section_key == r17.REVIEW], gaps
    assert all("changes" not in gap.detail.split(":")[-1] for gap in gaps), gaps
