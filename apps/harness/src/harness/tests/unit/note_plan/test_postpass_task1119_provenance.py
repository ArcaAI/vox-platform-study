"""TASK-1119 — provenance in the note's post-pass: today's readings are never an earlier record, a
reading is matched as a reading, a record is dated by its best match, and what this consultation's
transcript states is this consultation's.

Fixtures are copied from the TASK-1118 synthetic test data (``testdata/GEN.json``, ``BREN.json``,
``DIET.json``); the names and readings in them are synthetic. No model is called.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import (
    _covering_entry,
    _Entry,
    _entry_date_of,
    _HistoryLine,
    _label_clinic_vitals,
    _restated_history,
    _tokens,
    postprocess_note,
)
from harness.services.note_plan.template_rules import (
    enforce_template_rules,
    record_left_in_today_only_gaps,
)
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

GEN_HISTORY = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": (
        "2026-09-23 · General Medicine · Dr. A · Follow-up\n"
        "No hypoglycaemic spells since glimepiride was stopped. O/E: BP 142/88, PR 80/min.\n\n"
        "2026-07-14 · General Medicine · Dr. A · Follow-up - hypoglycaemia\n"
        "Current Rx before visit: Metformin 1000 mg BD, Glimepiride 2 mg OD before breakfast, "
        "Amlodipine 5 mg OD, Telmisartan 40 mg OD, Atorvastatin 40 mg HS, Aspirin 75 mg OD.\n"
        "O/E: BP 134/82, PR 78/min, wt 76 kg.\n"
        "Plan:\n1. STOP Tab Glimepiride 2 mg (hypoglycaemia).\n"
        "3. Continue Metformin 1000 mg BD, rest same.\n\n"
        "2026-05-05 · General Medicine · Dr. A · Annual comprehensive review\n"
        "O/E: Wt 77 kg, BP 150/94 mmHg, PR 80/min regular, RR 16, SpO2 98% RA.\n"
        "- Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, "
        "Aspirin 75 mg OD.\n\n"
        "2026-03-10 · General Medicine · Dr. A · Follow-up\n"
        "O/E: BP 148/90, PR 82/min. Age 58.\n\n"
        "2025-01-14 · General Medicine · Dr. A · Follow-up\n"
        "Fasting sugar 82, seen for 16 minutes."
    ),
}
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R1] Measured vitals: BP 138/86 mmHg · HR 82 bpm · RR 16 /min · Temp 36.9 °C · SpO2 97 %",
}
TRANSCRIPT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-11-02 03:40 UTC) — the CURRENT visit",
    "content": "[S1 E1 Doctor 00:00] Good morning.\n[S2 E1 Patient 00:02] Tingling in both soles for three months.",
}
EXAM = "General Examination & Vitals"
PLAN_TITLE = "Plan of Care"
TITLES = [EXAM, "Treatment History", PLAN_TITLE]


def _gen(*blocks: dict) -> object:
    return _plan([GEN_HISTORY, RESULTS, TRANSCRIPT, *blocks], TITLES)


def _run(plan: object, title: str, text: str) -> str:
    return postprocess_note(plan, {_key(title): text}, [_key(title)]).sections[_key(title)]


class TestAc2CurrentResultLabel:
    def test_an_unled_sentence_citing_r1_gains_no_label(self) -> None:
        text = "BP 138/86 mmHg, HR 82 bpm, RR 16 /min, Temp 36.9 °C, SpO2 97 % [R1]."
        out = _run(_gen(), EXAM, text)
        assert "Earlier record" not in out
        assert "138/86" in out and "[R1]" in out

    def test_a_led_sentence_citing_r1_loses_its_lead_and_gains_no_label(self) -> None:
        out = _run(_gen(), EXAM, "Clinic vitals: RR 16, HR 82 [R1].")
        assert "Earlier record" not in out
        assert "RR 16" in out

    def test_a_single_coincidental_reading_citing_r1_stays_todays(self) -> None:
        out = _run(_gen(), EXAM, "RR 16 /min [R1].")
        assert "Earlier record" not in out

    def test_the_model_label_on_a_cited_current_result_goes(self) -> None:
        out = _run(
            _gen(), EXAM, "Earlier record (2026-05-05, 2026-03-10): RR 16, HR 82, BP 138/86 [R1]."
        )
        assert "Earlier record" not in out

    def test_a_model_label_on_a_reading_r1_states_goes_though_a_record_repeats_the_number(
        self,
    ) -> None:
        out = _run(_gen(), EXAM, "Earlier record (2026-05-05): RR 16 [R1].")
        assert "Earlier record" not in out

    def test_an_uncited_reading_this_visits_results_state_stays_todays(self) -> None:
        out = _run(_gen(), EXAM, "RR 16 /min.")
        assert "Earlier record" not in out

    def test_a_record_a_result_label_was_stuck_on_keeps_its_label(self) -> None:
        """Round 13 #1 kept: not a reading, a statement a dated record makes."""
        history = {
            **GEN_HISTORY,
            "content": "2025-11-14 · Cardiology · Dr. S · Case sheet\nKnown hypertension since 2017.",
        }
        plan = _plan([history, RESULTS, TRANSCRIPT], TITLES)
        out = _run(
            plan, "Treatment History", "Earlier record (2025-11-14): Known hypertension [R1]."
        )
        assert "Earlier record (2025-11-14)" in out


class TestAc3OldSetKept:
    def test_a_history_results_label_keeps_its_earlier_record(self) -> None:
        results = {
            **RESULTS,
            "label": "History (not this consultation) — Results",
            "content": "[R1] Measured vitals: BP 150/94 mmHg · recorded 2026-05-05",
        }
        plan = _plan([GEN_HISTORY, results, TRANSCRIPT], TITLES)
        out = _run(plan, EXAM, "BP 150/94 mmHg [R1].")
        assert "Earlier record (2026-05-05)" in out


class TestAc4ReadingsMatchedAsReadings:
    ENTRIES = [
        _Entry(
            "2025-01-14",
            "fasting sugar 82, seen for 16 minutes.",
            frozenset(_tokens("fasting sugar 82 seen for 16 minutes")),
        ),
        _Entry("2026-05-05", "o/e: rr 16, spo2 98%", frozenset(_tokens("rr 16 spo2 98"))),
    ]
    NOTHING_SPOKEN = ("", frozenset())

    def test_a_bare_number_in_a_note_never_dates_a_reading(self) -> None:
        entries = [self.ENTRIES[0]]
        out = _label_clinic_vitals("HR 82, RR 16.", entries, self.NOTHING_SPOKEN)
        assert "Earlier record" not in out

    def test_a_led_reading_takes_its_date_only_from_a_record_stating_that_vital(self) -> None:
        out = _label_clinic_vitals("Clinic vitals: RR 16.", self.ENTRIES, self.NOTHING_SPOKEN)
        assert out.startswith("Earlier record (2026-05-05):")
        assert "2025-01-14" not in out

    def test_an_unled_set_only_part_of_which_a_record_states_is_not_labelled(self) -> None:
        out = _label_clinic_vitals("BP 138/86, HR 82, RR 16.", self.ENTRIES, self.NOTHING_SPOKEN)
        assert "Earlier record" not in out

    def test_an_unled_set_a_record_states_is_still_labelled(self) -> None:
        out = _label_clinic_vitals("RR 16, SpO2 98.", self.ENTRIES, self.NOTHING_SPOKEN)
        assert out.startswith("Earlier record (2026-05-05):")

    def test_the_exam_section_reads_a_reading_the_same_way(self) -> None:
        """GEN: 138/86 is in no sent note; "16" and "82" are numbers of other things."""
        out = _run(_gen(), EXAM, "Fasting sugar was noted. HR 82, SpO2 97.")
        assert "2025-01-14" not in out


class TestAc5BestMatchDates:
    def test_gen_the_copied_plan_is_the_may_note_never_the_note_that_stopped_it(self) -> None:
        text = "Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, Aspirin 75 mg OD."
        out = _run(_gen(), "Treatment History", text)
        assert "2026-07-14" not in out
        assert "Earlier record (2026-05-05)" in out

    def test_gen_a_model_label_naming_the_wrong_note_is_corrected(self) -> None:
        text = "Earlier record (2026-07-14): Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, Atorvastatin 40 mg HS, Aspirin 75 mg OD."
        out = _run(_gen(), "Treatment History", text)
        assert "2026-07-14" not in out

    def test_bren_the_march_exam_is_never_the_october_note(self) -> None:
        history = {
            **GEN_HISTORY,
            "content": (
                "2026-10-30 · Medicine · Dr. C · Neck swelling - referral\n"
                "Came with a painless swelling on the right side of the neck. USG neck: right lobe "
                "solid nodule, no suspicious cervical lymph nodes. Examination: right thyroid nodule "
                "palpable, firm, moves with swallowing, no cervical nodes.\n\n"
                "2026-03-03 · Breast & Endocrine · Dr. J · New consultation\n"
                "General examination: BP 122/78. Neck: thyroid gland not enlarged, no nodule "
                "palpable, no cervical lymph nodes. Breast: right breast normal."
            ),
        }
        plan = _plan([history, TRANSCRIPT], TITLES)
        out = _run(
            plan,
            EXAM,
            "Neck: thyroid gland not enlarged, no nodule palpable, no cervical lymph nodes.",
        )
        assert "2026-10-30" not in out
        assert "Earlier record (2026-03-03)" in out

    def test_covering_entry_a_tie_gives_no_date(self) -> None:
        tokens = _tokens("Continue amlodipine morning walks daily")
        bag = frozenset(tokens)
        tied = _covering_entry(
            tokens, [_Entry("2026-01-01", "x", bag), _Entry("2026-02-01", "y", bag)]
        )
        assert tied is not None and tied.date is None

    def test_covering_entry_the_same_date_twice_is_no_tie(self) -> None:
        tokens = _tokens("Continue amlodipine morning walks daily")
        bag = frozenset(tokens)
        found = _covering_entry(
            tokens, [_Entry("2026-01-01", "x", bag), _Entry("2026-01-01", "y", bag)]
        )
        assert found is not None and found.date == "2026-01-01"

    def test_restated_history_largest_share_wins_and_a_tie_is_undated(self) -> None:
        sentence = "Continue amlodipine morning walks daily"
        tokens = frozenset(_tokens(sentence))
        partial = frozenset(_tokens("Continue amlodipine morning walks"))
        best = _restated_history(
            sentence, [_HistoryLine(partial, "2026-02-01"), _HistoryLine(tokens, "2026-01-01")]
        )
        assert best is not None and best.date == "2026-01-01"
        tied = _restated_history(
            sentence, [_HistoryLine(tokens, "2026-02-01"), _HistoryLine(tokens, "2026-01-01")]
        )
        assert tied is not None and tied.date is None

    def test_entry_date_of_a_tie_gives_no_date(self) -> None:
        bag = frozenset(_tokens("Continue amlodipine morning walks daily"))
        entries = [_Entry("2026-02-01", "x", bag), _Entry("2026-01-01", "y", bag)]
        assert _entry_date_of("Continue amlodipine morning walks daily", entries) is None


class TestAc6TranscriptWins:
    def _plan(self, record: str, line: str) -> object:
        history = {**GEN_HISTORY, "content": record}
        transcript = {**TRANSCRIPT, "content": f"[S9 E1 Doctor 00:09] {line}"}
        return _plan([history, transcript], TITLES)

    def test_bren_todays_plan_carries_no_record_label(self) -> None:
        plan = self._plan(
            "2026-08-06 · Medicine · Dr. C · Thyroid review\nRepeat TSH after 6 to 8 weeks. Review in six weeks with TSH and free T4 repeat.",
            "Repeat TSH and free T4 in six weeks.",
        )
        out = _run(
            plan, PLAN_TITLE, "Earlier record (2026-08-06): Repeat TSH and free T4 in six weeks."
        )
        assert "Earlier record" not in out
        assert "Repeat TSH and free T4 in six weeks" in out

    def test_diet_todays_advice_carries_no_record_label(self) -> None:
        plan = self._plan(
            "2026-10-27 · Medicine · Dr. C · Review\nWalk 30 minutes briskly five days a week advised.",
            "Walk thirty minutes briskly, five days a week, and a short ten-minute walk after dinner.",
        )
        out = _run(
            plan,
            PLAN_TITLE,
            "Earlier record (2026-10-27): Walk thirty minutes briskly, five days a week.",
        )
        assert "Earlier record" not in out
        assert "Walk thirty minutes briskly" in out

    def test_a_record_copied_word_for_word_that_a_line_says_otherwise_keeps_its_label(self) -> None:
        plan = self._plan(
            "2025-11-14 · Cardiology · Dr. S · Case sheet\nAllergy: penicillin (rash).",
            "I am allergic to penicillin. It gives me a rash.",
        )
        out = _run(
            plan, "Treatment History", "Earlier record (2025-11-14): Allergy: penicillin (rash)."
        )
        assert "Earlier record (2025-11-14)" in out

    def test_a_sentence_verbatim_in_both_is_this_consultations(self) -> None:
        plan = self._plan(
            "2026-08-06 · Medicine · Dr. C · Thyroid review\nReview in six weeks with TSH and free T4.",
            "Review in six weeks with TSH and free T4.",
        )
        out = _run(
            plan,
            PLAN_TITLE,
            "Earlier record (2026-08-06): Review in six weeks with TSH and free T4.",
        )
        assert "Earlier record" not in out

    def test_a_record_no_transcript_line_states_keeps_its_label(self) -> None:
        plan = self._plan(
            "2026-08-06 · Medicine · Dr. C · Thyroid review\nRepeat TSH after 6 to 8 weeks with free T4 repeat in clinic.",
            "Good morning, please sit down.",
        )
        out = _run(plan, PLAN_TITLE, "Earlier record (2026-08-06): Repeat TSH after 6 to 8 weeks.")
        assert "Earlier record (2026-08-06)" in out


class TestAc10PlanSections:
    """OD-1 (a): a plan section's SOURCE line routes an earlier record out of it. UAT templates carry
    no SOURCE line yet; publishing them is content, not code (see the ticket's orchestrator list). The
    Document template's section instruction reaches the plan as ``headings[].instruction``."""

    STALE = "Earlier record (2026-05-05): Continue Metformin 1000 mg BD, Atorvastatin 40 mg HS."
    TEMPLATE = (
        "**Plan of Care**\n- SOURCE: today's transcript only.\n\n"
        "**Treatment History**\n- SOURCE: prior record permitted here. Date every entry.\n"
    )

    def _plan(self, titles: list[str], instructions: dict[str, str] | None = None) -> object:
        plan = _plan([GEN_HISTORY, TRANSCRIPT], titles)
        if not instructions:
            return plan
        headings = [
            heading.model_copy(update={"instruction": instructions.get(heading.title)})
            for heading in plan.headings
        ]
        return plan.model_copy(update={"headings": headings})

    def test_a_template_source_line_moves_the_old_plan_word_for_word(self) -> None:
        plan = self._plan([PLAN_TITLE, "Treatment History"])
        sections = {_key(PLAN_TITLE): self.STALE, _key("Treatment History"): "Not discussed"}
        out = enforce_template_rules(plan, sections, list(sections), self.TEMPLATE)
        assert self.STALE not in out[_key(PLAN_TITLE)]
        assert out[_key("Treatment History")] == self.STALE
        assert not record_left_in_today_only_gaps(plan, out, list(sections), self.TEMPLATE)

    def test_a_section_instruction_carries_the_same_rule(self) -> None:
        plan = self._plan(
            [PLAN_TITLE, "Treatment History"],
            {
                PLAN_TITLE: "- SOURCE: today's transcript only.\n- Current orders.",
                "Treatment History": "- SOURCE: prior record permitted here. Date every entry.",
            },
        )
        sections = {_key(PLAN_TITLE): self.STALE, _key("Treatment History"): "Not discussed"}
        out = enforce_template_rules(plan, sections, list(sections), None)
        assert out[_key("Treatment History")] == self.STALE
        assert self.STALE not in out[_key(PLAN_TITLE)]

    def test_no_heading_takes_it_it_stays_labelled_and_raises_a_gap(self) -> None:
        plan = self._plan([PLAN_TITLE])
        template = "**Plan of Care**\n- SOURCE: today's transcript only.\n"
        sections = {_key(PLAN_TITLE): self.STALE}
        out = enforce_template_rules(plan, sections, list(sections), template)
        assert out[_key(PLAN_TITLE)] == self.STALE
        gaps = record_left_in_today_only_gaps(plan, out, list(sections), template)
        assert len(gaps) == 1 and gaps[0].section_key == _key(PLAN_TITLE)
        assert "Continue Metformin" in gaps[0].detail

    def test_a_template_with_no_source_line_leaves_it_there_and_raises_nothing(self) -> None:
        """OD-1: no code default by title; only drugs the register catches go."""
        plan = self._plan([PLAN_TITLE, "Treatment History"], {PLAN_TITLE: "- Current orders."})
        sections = {_key(PLAN_TITLE): self.STALE, _key("Treatment History"): "Not discussed"}
        out = enforce_template_rules(
            plan, sections, list(sections), "**Plan of Care**\n- Current orders.\n"
        )
        assert out[_key(PLAN_TITLE)] == self.STALE
        assert not record_left_in_today_only_gaps(plan, out, list(sections), None)
