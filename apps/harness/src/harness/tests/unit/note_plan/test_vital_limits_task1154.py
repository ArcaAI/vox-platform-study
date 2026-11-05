"""TASK-1154 — a vital no person can have raises a gap for the clinician to verify, whatever the
transcript says. Nothing here changes the note: the real value is unknown, so nothing guesses it.
All text is synthetic. Fixture wording is the 2026-11-05 consultation e2e (D-2).
"""

from __future__ import annotations

import json
from typing import Any

from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import (
    CoverageGap,
    CoverageResultV1,
    NotePlanV1,
    VitalLimits,
)
from harness.services.note_plan.postpass import settle_coverage
from harness.services.note_plan.vital_limits import is_implausible_vital_gap, vital_limit_gaps
from harness.tests.unit.note_plan.clinical_guards_fixture import _plan
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key

EXAM = "Examination"
LIMITS = {
    "pulse": {"min": 20, "max": 300},
    "systolic": {"min": 40, "max": 300},
    "diastolic": {"min": 20, "max": 200},
    "respiratoryRate": {"min": 4, "max": 80},
    "spo2": {"min": 40, "max": 100},
    "temperatureC": {"min": 25, "max": 45},
    "temperatureF": {"min": 77, "max": 113},
}
TRANSCRIPT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new visit, 2026-11-05 05:40 UTC) — the CURRENT visit",
    "content": "[S7 E1 Speaker 01:10] Your pulse is 808 bpm today.",
}


def _limited_plan(limits: dict[str, Any] | None = LIMITS) -> NotePlanV1:
    plan = _plan([TRANSCRIPT], [EXAM])
    parsed = None if limits is None else VitalLimits.model_validate(limits)
    coverage = plan.coverage.model_copy(update={"vital_limits": parsed})
    return plan.model_copy(update={"coverage": coverage})


def _gaps(text: str, limits: dict[str, Any] | None = LIMITS) -> list[CoverageGap]:
    key = _key(EXAM)
    return vital_limit_gaps(_limited_plan(limits), {key: text}, [key])


class TestOutsideLimits:
    def test_a_pulse_the_transcript_also_states_is_still_flagged(self) -> None:
        gaps = _gaps("HR 808 bpm [S7 E1].")
        assert [g.kind for g in gaps] == ["implausible_vital"]
        assert gaps[0].section_key == _key(EXAM)
        assert "pulse" in gaps[0].detail and "808" in gaps[0].detail

    def test_each_vital(self) -> None:
        for text, name in (
            ("BP 1502/94 mmHg.", "blood pressure"),
            ("BP 150/400.", "blood pressure"),
            ("Pulse 808.", "pulse"),
            ("RR 120 per minute.", "respiratory rate"),
            ("SpO2 196%.", "SpO2"),
            ("Temperature 150 F.", "temperature"),
            ("Temp: 60 C.", "temperature"),
        ):
            gaps = _gaps(text)
            assert [g.kind for g in gaps] == ["implausible_vital"], text
            assert name in gaps[0].detail, text

    def test_a_reading_stated_twice_raises_one_gap(self) -> None:
        assert len(_gaps("HR 808 bpm. Pulse 808.")) == 1


class TestInsideLimits:
    def test_real_readings_raise_nothing(self) -> None:
        note = "BP 152/94 mmHg, pulse 88 bpm, RR 18, SpO2 96%, temperature 98.6 F, temp 37.2 C."
        assert _gaps(note) == []

    def test_the_limits_themselves_are_inside(self) -> None:
        assert _gaps("Pulse 300. SpO2 100%.") == []

    def test_a_number_that_is_not_the_reading_raises_nothing(self) -> None:
        for text in (
            "Pulse rate regular, 12 lead ECG done.",
            "Temperature for 10 days.",
            "RR for 3 days.",
            "PR 500 mg tablet.",
            "PR interval 400 ms.",
            "Pulse oximetry 12 hours ago.",
            "Saturation 2 L oxygen.",
        ):
            assert _gaps(text) == [], text


class TestNoteIsUntouchedAndGapStands:
    def test_no_limits_on_the_plan_means_no_check(self) -> None:
        assert _gaps("HR 808 bpm.", limits=None) == []

    def test_an_older_plan_parses_with_no_limits(self) -> None:
        assert _plan([TRANSCRIPT], [EXAM]).coverage.vital_limits is None

    def test_only_written_sections_are_read(self) -> None:
        key = _key(EXAM)
        assert vital_limit_gaps(_limited_plan(), {key: "HR 808 bpm."}, []) == []

    def test_the_gap_survives_settling_when_the_note_went_unchecked(self) -> None:
        key = _key(EXAM)
        plan = _limited_plan()
        sections = {key: "HR 808 bpm."}
        gap = vital_limit_gaps(plan, sections, [key])[0]
        assert is_implausible_vital_gap(gap)
        unchecked = CoverageResultV1(
            status="unchecked",
            repair_passes=0,
            gaps=[CoverageGap(kind="ledger_unavailable", detail="Not checked.")],
        )
        settled = settle_coverage(plan, unchecked, sections, sections, [key], [gap])
        assert gap in settled.gaps and settled.status == "gaps"

    async def test_through_the_executor_the_note_keeps_its_text_and_carries_the_gap(self) -> None:
        plan = _limited_plan()
        calls: list[NoteCallRequest] = []

        async def generate(request: NoteCallRequest) -> NoteCallResult:
            calls.append(request)
            return NoteCallResult(content=json.dumps({EXAM: "HR 808 bpm [S7 E1]."}))

        result = await execute_plan(plan, system=None, user_prefix="P", generate=generate)
        assert [g.kind for g in result.coverage.gaps if is_implausible_vital_gap(g)] == [
            "implausible_vital"
        ]
        assert "HR 808 bpm" in json.dumps(result.document["case_note"])
        # The transcript states it too, so no other gap asks for a repair: this one must not.
        assert [g.kind for g in result.coverage.gaps] == ["implausible_vital"]
        assert [call.kind for call in calls] == ["call"]
