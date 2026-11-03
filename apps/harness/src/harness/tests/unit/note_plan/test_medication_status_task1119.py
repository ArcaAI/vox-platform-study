"""TASK-1119 AC-7 to AC-9 — a drug an earlier dated record stopped is not stated as current.

Catch fixtures are the TASK-1118 review's quotes (``results/ui-e2e-accuracy-review.json``): GEN S2-E1,
DERM S1-E1, HEME S1-E1, SONC S1-E1. Keep fixtures are its test data (``testdata/*.json``). All names
are synthetic. The register itself is read by ``medication-status.ts``; here it arrives on the plan.
"""

from __future__ import annotations

import json

import pytest

from harness.services.note_plan.coverage import _source_texts, check_coverage
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.medication_status_guard import stated_as_current
from harness.services.note_plan.models import CoverageGap, CoverageResultV1, StoppedMedication
from harness.services.note_plan.postpass import (
    PostPassResult,
    cited_labels,
    postprocess_note,
    settle_coverage,
    stopped_drugs_out,
)
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

GLIMEPIRIDE = StoppedMedication(
    drug="glimepiride",
    route="oral",
    stopped_on="2026-07-14",
    source_date="2026-07-14",
    status="stopped",
)
MONTELUKAST = StoppedMedication(
    drug="montelukast",
    route="oral",
    stopped_on="2026-08-13",
    source_date="2026-08-13",
    status="stopped",
)
ORAL_IRON = StoppedMedication(
    drug="iron", route="oral", stopped_on="2026-02-05", source_date="2026-02-05", status="stopped"
)
FERROUS = StoppedMedication(
    drug="ferrous ascorbate",
    route="oral",
    stopped_on="2026-02-05",
    source_date="2026-02-05",
    status="stopped",
)
DICLOFENAC = StoppedMedication(
    drug="diclofenac",
    route=None,
    stopped_on="2026-05-18",
    source_date="2026-05-18",
    status="stopped",
)
HCQ = StoppedMedication(
    drug="hydroxychloroquine",
    route="oral",
    stopped_on="2026-04-14",
    source_date="2026-04-14",
    status="stopped",
)
PANTOPRAZOLE_DUE = StoppedMedication(
    drug="pantoprazole",
    route="oral",
    stopped_on="2026-03-03",
    source_date="2026-02-17",
    status="stop_planned",
)
PANTOPRAZOLE_UNDATED = StoppedMedication(
    drug="pantoprazole",
    route="oral",
    stopped_on=None,
    source_date="2026-02-17",
    status="stop_planned",
)
PLAN = "Plan of Care"
HISTORY = "Treatment History"
MEDS = "Current Medications"
TITLES = [PLAN, HISTORY, MEDS]
TRANSCRIPT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-11-02 03:40 UTC) — the CURRENT visit",
    "content": (
        "[S1 E1 Doctor 00:00] Glimepiride?\n"
        "[S2 E1 Patient 00:02] I am still taking glimepiride every morning.\n"
        "[S3 E1 Doctor 00:04] I am not restarting glimepiride, because of the sugar drops in July.\n"
        "[S4 E1 Doctor 00:06] Continue metformin 1000 mg twice daily."
    ),
}


def _gen(*stopped: StoppedMedication):
    plan = _plan([TRANSCRIPT], TITLES)
    return plan.model_copy(update={"stopped_medications": list(stopped)})


def _run(title: str, text: str, *stopped: StoppedMedication) -> PostPassResult:
    """The guard alone: the post-pass's other rules read other things (a dose no source states)."""
    plan = _gen(*stopped)
    sections = {_key(title): text}
    gaps: list[CoverageGap] = []
    stopped_drugs_out(plan, sections, [_key(title)], _source_texts(plan)[0], gaps)
    return PostPassResult(sections, gaps)


RECORDS = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": (
        "2026-07-14 · General Medicine · Dr. A · Follow-up - hypoglycaemia\n"
        "Current Rx before visit: Metformin 1000 mg BD, Glimepiride 2 mg OD before breakfast, "
        "Atorvastatin 40 mg HS, Aspirin 75 mg OD.\n"
        "Plan:\n1. STOP Tab Glimepiride 2 mg (hypoglycaemia).\n\n"
        "2026-05-05 · General Medicine · Dr. A · Annual comprehensive review\n"
        "- Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, "
        "Aspirin 75 mg OD."
    ),
}


class TestPostprocessNoteRunsTheGuard:
    def _run(self, title: str, text: str):
        plan = _plan([RECORDS, TRANSCRIPT], TITLES).model_copy(
            update={"stopped_medications": [GLIMEPIRIDE]}
        )
        return postprocess_note(plan, {_key(title): text}, [_key(title)])

    def test_gen_s2_e1_the_stale_plan_never_stands(self) -> None:
        text = "Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, Aspirin 75 mg OD."
        result = self._run(PLAN, text)
        out = result.sections[_key(PLAN)]
        assert "limepiride" not in out
        assert "Metformin 1000 mg BD" in out and "Aspirin 75 mg OD" in out
        assert "2026-07-14" not in out
        assert any(
            "glimepiride" in gap.detail and "2026-07-14" in gap.detail for gap in result.gaps
        )

    def test_ac9_the_history_statement_stays_through_every_rule(self) -> None:
        result = self._run(
            HISTORY, "Earlier record (2026-07-14): STOP Tab Glimepiride 2 mg (hypoglycaemia)."
        )
        assert "Glimepiride" in result.sections[_key(HISTORY)]
        assert not any("glimepiride" in gap.detail for gap in result.gaps)


class TestAc7Catch:
    def test_gen_the_copied_plan_drops_the_drug_and_keeps_the_rest(self) -> None:
        text = "Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, Aspirin 75 mg OD."
        result = _run(PLAN, text, GLIMEPIRIDE)
        out = result.sections[_key(PLAN)]
        assert "limepiride" not in out
        assert out == "Continue Metformin 1000 mg BD, Atorvastatin 40 mg HS, Aspirin 75 mg OD."
        assert len(result.gaps) == 1
        detail = result.gaps[0].detail
        assert "glimepiride" in detail and "2026-07-14" in detail
        assert "Glimepiride 2 mg OD for now" in detail
        assert result.gaps[0].section_key == _key(PLAN)

    def test_gen_with_a_label_the_drug_goes_too(self) -> None:
        text = "Earlier record (2026-05-05): Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now."
        result = _run(PLAN, text, GLIMEPIRIDE)
        assert "limepiride" not in result.sections[_key(PLAN)]
        assert "Metformin 1000 mg BD" in result.sections[_key(PLAN)]
        assert result.gaps

    def test_first_in_the_list_keeps_the_verb(self) -> None:
        result = _run(PLAN, "Continue Tab Glimepiride 2 mg OD, Metformin 1000 mg BD.", GLIMEPIRIDE)
        assert result.sections[_key(PLAN)] == "Continue Metformin 1000 mg BD."

    def test_derm_a_label_dated_after_the_stop_is_no_history(self) -> None:
        text = "Earlier record (2026-10-08): Continue tab montelukast 10 mg at night."
        result = _run(HISTORY, text, MONTELUKAST)
        assert "montelukast" not in result.sections[_key(HISTORY)]
        assert "2026-08-13" in result.gaps[0].detail

    def test_heme_advised_to_continue_oral_iron(self) -> None:
        text = "The patient was advised to continue oral iron (ferrous ascorbate 100 mg with folic acid) twice daily after food."
        result = _run(PLAN, text, ORAL_IRON, FERROUS)
        assert "iron" not in result.sections[_key(PLAN)]
        assert result.gaps
        assert "advised to continue oral iron" in result.gaps[0].detail

    def test_sonc_a_plan_stating_the_dose(self) -> None:
        text = "Plan: diclofenac 50 mg oral twice daily after food for 7 days for pain, then as needed."
        result = _run(PLAN, text, DICLOFENAC)
        assert "diclofenac" not in result.sections[_key(PLAN)]
        assert "2026-05-18" in result.gaps[0].detail

    def test_rheum_current_medications(self) -> None:
        result = _run(MEDS, "Tab Hydroxychloroquine 200 mg BD.", HCQ)
        assert "ydroxychloroquine" not in result.sections[_key(MEDS)]
        assert result.gaps

    def test_a_section_left_with_nothing_reads_not_discussed(self) -> None:
        result = _run(PLAN, "Continue Glimepiride 2 mg OD.", GLIMEPIRIDE)
        assert result.sections[_key(PLAN)] == "Not discussed"

    def test_citing_a_line_that_is_only_a_question_or_a_refusal_does_not_save_it(self) -> None:
        for cite in ("S1 E1", "S3 E1"):
            result = _run(MEDS, f"Continue glimepiride 2 mg OD [{cite}].", GLIMEPIRIDE)
            assert "limepiride" not in result.sections[_key(MEDS)], cite
            assert result.gaps, cite

    def test_it_runs_twice_without_a_second_change(self) -> None:
        text = "Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS."
        once = _run(PLAN, text, GLIMEPIRIDE)
        twice = _run(PLAN, once.sections[_key(PLAN)], GLIMEPIRIDE)
        assert twice.sections == once.sections
        assert not twice.gaps


class TestAc7CoverageReadsTheNote:
    def test_a_statement_still_in_the_note_is_a_gap_whatever_label_it_carries(self) -> None:
        plan = _gen(GLIMEPIRIDE)
        sections = {_key(PLAN): "Earlier record (2026-05-05): Continue Glimepiride 2 mg OD."}
        result = check_coverage(
            plan,
            sections,
            {_key(PLAN): cited_labels(sections[_key(PLAN)])},
            checked_keys=[_key(PLAN)],
        )
        details = [gap.detail for gap in result.gaps if "glimepiride" in gap.detail]
        assert details and "2026-07-14" in details[0]

    def test_settled_coverage_reports_the_note_as_stored(self) -> None:
        plan = _gen(GLIMEPIRIDE)
        before = {_key(PLAN): "Continue Glimepiride 2 mg OD."}
        after = {_key(PLAN): "Not discussed"}
        coverage = check_coverage(plan, before, {_key(PLAN): []}, checked_keys=[_key(PLAN)])
        post = postprocess_note(plan, before, [_key(PLAN)])
        settled = settle_coverage(plan, coverage, before, after, [_key(PLAN)], post.gaps)
        details = [gap.detail for gap in settled.gaps]
        assert sum("glimepiride" in detail for detail in details) == 1
        assert any("Removed" in detail for detail in details)

    def test_with_no_fact_ledger_the_gap_is_still_raised(self) -> None:
        plan = _plan([RECORDS, TRANSCRIPT], TITLES).model_copy(
            update={"stopped_medications": [GLIMEPIRIDE]}
        )
        unchecked = CoverageResultV1(status="unchecked", repair_passes=0, gaps=[])
        before = {_key(PLAN): "Continue Glimepiride 2 mg OD."}
        post = postprocess_note(plan, before, [_key(PLAN)])
        settled = settle_coverage(plan, unchecked, before, post.sections, [_key(PLAN)], post.gaps)
        # A removal asks for a review: "unchecked" would leave reviewRequired false on the gateway.
        assert settled.status == "gaps"
        assert any("glimepiride" in gap.detail for gap in settled.gaps)


class TestSavedNotes:
    """Replaying the guard over the TASK-1118 saved notes found these."""

    def test_keep_gen_s1_a_start_retold_with_its_later_stop(self) -> None:
        levo = StoppedMedication(
            drug="levothyroxine",
            route="oral",
            stopped_on="2025-11-20",
            source_date="2025-11-20",
            status="stopped",
        )
        text = "Tab Levothyroxine 25 mcg started in Nov-2024 for TSH 7.2 mIU/L, later stopped on 20-Nov-2025 after normal repeat thyroid profile."
        result = _run("Drug History", text, levo)
        assert result.sections[_key("Drug History")] == text
        assert not result.gaps

    def test_a_clause_goes_alone_and_the_verb_does_not_cross_a_semicolon(self) -> None:
        text = "Earlier record (2026-10-08): Continue tab montelukast 10 mg at night; Avoid NSAIDs and aspirin."
        result = _run(PLAN, text, MONTELUKAST)
        assert (
            result.sections[_key(PLAN)] == "Earlier record (2026-10-08): Avoid NSAIDs and aspirin."
        )

    def test_heme_the_clause_goes_and_the_others_stay(self) -> None:
        text = (
            "Earlier record (2025-12-18): For the iron deficiency anaemia, the patient was advised to continue "
            "oral iron (ferrous ascorbate 100 mg with folic acid) twice daily after food, avoid tea within an hour "
            "of the dose; Stool occult blood and urine routine tests were ordered."
        )
        result = _run(PLAN, text, ORAL_IRON, FERROUS)
        out = result.sections[_key(PLAN)]
        assert "oral iron" not in out
        assert (
            out
            == "Earlier record (2025-12-18): Stool occult blood and urine routine tests were ordered."
        )
        assert "oral iron" in result.gaps[0].detail

    @pytest.mark.parametrize(
        ("text", "entry"),
        [
            (
                "Earlier record (2026-02-16): Plan: diclofenac 50 mg oral twice daily after food for 7 days for pain.",
                DICLOFENAC,
            ),
            ("Earlier record (2026-08-13): Add tab montelukast 10 mg at night.", MONTELUKAST),
        ],
    )
    def test_an_old_order_in_a_history_section_stays_and_raises_a_gap(
        self, text: str, entry: StoppedMedication
    ) -> None:
        plan = _gen(entry)
        result = _run(HISTORY, text, entry)
        assert result.sections[_key(HISTORY)] == text
        coverage = check_coverage(
            plan, {_key(HISTORY): text}, {_key(HISTORY): []}, checked_keys=[_key(HISTORY)]
        )
        assert any(
            entry.drug in gap.detail and str(entry.stopped_on) in gap.detail
            for gap in coverage.gaps
        )

    def test_a_past_statement_with_no_order_raises_nothing(self) -> None:
        plan = _gen(GLIMEPIRIDE)
        text = "Earlier record (2026-05-05): Type 2 DM, suboptimally controlled on metformin + glimepiride."
        coverage = check_coverage(
            plan, {_key(HISTORY): text}, {_key(HISTORY): []}, checked_keys=[_key(HISTORY)]
        )
        assert not any("glimepiride" in gap.detail for gap in coverage.gaps)


class TestAc8Today:
    def test_a_line_saying_the_patient_takes_it_stays_with_a_gap(self) -> None:
        """The register took off a restart; a patient still taking it is said today, and is a danger to raise."""
        plan = _gen(GLIMEPIRIDE)
        text = "Patient is taking glimepiride every morning [S2 E1]."
        result = postprocess_note(plan, {_key(HISTORY): text}, [_key(HISTORY)])
        assert "glimepiride" in result.sections[_key(HISTORY)]
        coverage = check_coverage(
            plan, result.sections, {_key(HISTORY): cited_labels(text)}, checked_keys=[_key(HISTORY)]
        )
        assert any(
            "glimepiride" in gap.detail and "2026-07-14" in gap.detail for gap in coverage.gaps
        )

    def test_a_restart_off_the_register_stays_and_raises_nothing(self) -> None:
        text = "Restart glimepiride 1 mg with breakfast [S4 E1]."
        result = _run(PLAN, text)
        assert result.sections[_key(PLAN)].startswith("Restart glimepiride 1 mg")
        assert not result.gaps


class TestAc8bPlannedStop:
    @pytest.mark.parametrize("entry", [PANTOPRAZOLE_DUE, PANTOPRAZOLE_UNDATED])
    def test_the_line_stays_and_a_gap_is_raised_without_removing(
        self, entry: StoppedMedication
    ) -> None:
        plan = _gen(entry)
        text = "Continue Tab Pantoprazole 40 mg OD before breakfast."
        result = postprocess_note(plan, {_key(PLAN): text}, [_key(PLAN)])
        assert result.sections[_key(PLAN)] == text
        assert not result.gaps
        coverage = check_coverage(
            plan, result.sections, {_key(PLAN): []}, checked_keys=[_key(PLAN)]
        )
        assert any(
            "pantoprazole" in gap.detail and "planned to stop" in gap.detail
            for gap in coverage.gaps
        )

    def test_a_planned_stop_not_yet_due_is_not_on_the_register_and_nothing_happens(self) -> None:
        text = "Continue Tab Pantoprazole 40 mg OD before breakfast for 2 more weeks then stop."
        result = _run(PLAN, text)
        assert result.sections[_key(PLAN)] == text and not result.gaps


class TestAc8dOtherRoute:
    @pytest.mark.parametrize(
        "text",
        [
            "Continue IV iron as planned.",
            "Intravenous iron given in February, tolerated well.",
            "Plan: iron sucrose 200 mg intravenous on alternate days.",
            "Injection ferric carboxymaltose 1000 mg IV given.",
        ],
    )
    def test_iv_iron_is_not_flagged(self, text: str) -> None:
        result = _run(PLAN, text, ORAL_IRON, FERROUS)
        assert result.sections[_key(PLAN)] == text
        assert not result.gaps

    @pytest.mark.parametrize(
        "text", ["Continue oral iron twice daily.", "Continue iron tablets twice daily."]
    )
    def test_oral_iron_still_is(self, text: str) -> None:
        result = _run(PLAN, text, ORAL_IRON, FERROUS)
        assert "iron" not in result.sections[_key(PLAN)]
        assert result.gaps

    @pytest.mark.parametrize(
        "text",
        [
            "Iron deficiency anaemia on follow-up.",
            "Repeat iron studies in 2 months.",
            "Dietary iron-rich foods advised.",
        ],
    )
    def test_the_word_iron_in_a_lab_or_a_diagnosis_is_no_drug(self, text: str) -> None:
        result = _run(PLAN, text, ORAL_IRON)
        assert result.sections[_key(PLAN)] == text
        assert not result.gaps


class TestAc9History:
    @pytest.mark.parametrize(
        "text",
        [
            "Glimepiride was stopped in July.",
            "No hypoglycaemic spells since glimepiride was stopped.",
            "Earlier record (2026-07-14): STOP Tab Glimepiride 2 mg (hypoglycaemia).",
            "Glimepiride 2 mg OD (stopped 2026-07-14).",
            "Not on glimepiride.",
            "Hypoglycaemia on glimepiride, stopped in July.",
            "I am not restarting glimepiride because of the sugar drops [S3 E1].",
            "Patient asked whether she can start glimepiride again.",
            "Avoid glimepiride.",
        ],
    )
    def test_a_statement_of_the_stop_stays(self, text: str) -> None:
        result = _run(HISTORY, text, GLIMEPIRIDE)
        assert "limepiride" in result.sections[_key(HISTORY)], text
        assert not result.gaps, text

    def test_a_record_dated_before_the_stop_is_history_in_a_history_section(self) -> None:
        text = "Earlier record (2026-05-05): Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now."
        result = _run(HISTORY, text, GLIMEPIRIDE)
        assert result.sections[_key(HISTORY)] == text
        assert not result.gaps, "nothing is removed: the coverage check raises the old order"

    def test_a_bare_dose_in_a_history_section_is_no_claim_it_is_current(self) -> None:
        assert not stated_as_current(
            "Metformin 1000 mg BD, Glimepiride 2 mg OD.", GLIMEPIRIDE, history_section=True
        )
        assert stated_as_current(
            "Metformin 1000 mg BD, Glimepiride 2 mg OD.", GLIMEPIRIDE, history_section=False
        )


class TestWire:
    def test_the_field_parses_off_the_wire_and_is_optional(self) -> None:
        assert _plan([TRANSCRIPT], TITLES).stopped_medications is None
        parsed = StoppedMedication.model_validate(
            {
                "drug": "x",
                "route": None,
                "stoppedOn": None,
                "sourceDate": "2026-01-01",
                "status": "stop_planned",
            }
        )
        assert parsed.source_date == "2026-01-01"


class TestExecutorGuardsWhatIsStored:
    """A stopped drug the repair's write-back returns is still caught, through the whole executor."""

    async def test_the_stored_note_has_no_stopped_drug_and_the_report_says_so(self) -> None:
        plan = _plan([RECORDS, TRANSCRIPT], TITLES).model_copy(
            update={"stopped_medications": [GLIMEPIRIDE]}
        )
        note = (
            f"## {PLAN}\nContinue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS.\n\n"
            f"## {HISTORY}\nEarlier record (2026-07-14): STOP Tab Glimepiride 2 mg (hypoglycaemia).\n\n"
            f"## {MEDS}\nNot discussed"
        )
        answer = json.dumps({"case_note": note, "redactions": [], "sources": []})

        async def generate(request: NoteCallRequest) -> NoteCallResult:
            return NoteCallResult(content=answer)

        execution = await execute_plan(plan, system=None, user_prefix="P", generate=generate)

        stored = execution.document["case_note"]
        plan_part = stored.split("Treatment History")[0]
        assert "limepiride" not in plan_part
        assert "Metformin 1000 mg BD" in plan_part
        assert "STOP Tab Glimepiride" in stored
        assert any(
            "glimepiride" in gap.detail and "2026-07-14" in gap.detail
            for gap in execution.coverage.gaps
        )
