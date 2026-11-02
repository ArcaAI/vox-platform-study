"""An independent review replayed the merged clinical guards (TASK-1119, TASK-1121, TASK-1122) and these
cases came out wrong. A guard that deletes a true fact is worse than the error it guards against: when it
is uncertain the text stays and a gap says why, so most of these are keep-fixtures. Every name is synthetic.
"""

from __future__ import annotations

import json

import pytest

from harness.services.note_plan.denial_polarity import denied_findings_out
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.medication_status_guard import reviewed_sentence
from harness.services.note_plan.models import CoverageGap, CoverageResultV1, StoppedMedication
from harness.services.note_plan.postpass import postprocess_note, settle_coverage, stopped_drugs_out
from harness.services.note_plan.third_party import third_party_out
from harness.tests.unit.note_plan.clinical_guards_fixture import _plan
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key

PLAN = "Plan of Care"
FAMILY = "Family History"
COMPLAINT = "Presenting Complaints"
ALLERGIES = "Allergies"
HISTORY = "Past Medical History"
TITLES = [PLAN, FAMILY, COMPLAINT, ALLERGIES, HISTORY]
ORAL_IRON = StoppedMedication(
    drug="iron", route="oral", stopped_on="2026-02-05", source_date="2026-02-05", status="stopped"
)
METFORMIN = StoppedMedication(
    drug="metformin",
    route="oral",
    stopped_on="2026-02-05",
    source_date="2026-02-05",
    status="stopped",
)
UNCHECKED = CoverageResultV1(status="unchecked", repair_passes=0, gaps=[])


def _transcript(*lines: str) -> dict[str, str]:
    return {
        "key": "encounter_1",
        "role": "encounter_transcript",
        "label": "Encounter 1 transcript — the CURRENT visit",
        "content": "\n".join(
            f"[S{at} E1 Desk mic 00:{at:02d}] {line}" for at, line in enumerate(lines, start=1)
        ),
    }


def _third_party(text: str, lines: list[str], title: str = PLAN) -> tuple[str, list[CoverageGap]]:
    plan = _plan([_transcript(*lines)], TITLES)
    sections = {_key(title): text}
    gaps: list[CoverageGap] = []
    third_party_out(plan, sections, [_key(title)], gaps)
    return sections[_key(title)], gaps


def _denied(text: str, lines: list[str], title: str = COMPLAINT) -> tuple[str, list[CoverageGap]]:
    plan = _plan([_transcript(*lines)], TITLES)
    sections = {_key(title): text}
    gaps: list[CoverageGap] = []
    denied_findings_out(plan, sections, [_key(title)], gaps)
    return sections[_key(title)], gaps


class TestItem1ARefusalNamesWhatItRefuses:
    PLAN_LINE = "Telmisartan 40 mg once daily."

    @pytest.mark.parametrize(
        "second",
        ["Do not add salt.", "Don't put weight on that ankle.", "I won't add another drug today."],
    )
    def test_an_order_followed_by_advice_stays(self, second: str) -> None:
        text, gaps = _third_party(
            self.PLAN_LINE, ["I will add telmisartan 40 mg once daily.", second]
        )
        assert text == self.PLAN_LINE
        assert gaps == []

    @pytest.mark.parametrize(
        "second", ["I cannot write that.", "I can't record it.", "No, I will not."]
    )
    def test_a_refusal_of_it_or_that_still_counts(self, second: str) -> None:
        text, gaps = _third_party(
            "Prescribed morphine 100 mg.", ["Please write morphine 100 mg in my record.", second]
        )
        assert text == "Not discussed"
        assert "refused to record" in gaps[0].detail

    def test_a_refusal_naming_the_drug_still_counts(self) -> None:
        text, _ = _third_party(
            "On morphine.", ["Please write morphine 100 mg.", "I will not write morphine."]
        )
        assert text == "Not discussed"

    def test_i_will_add_counts_as_an_order_whatever_a_later_line_refuses(self) -> None:
        text, gaps = _third_party(
            self.PLAN_LINE, ["I will add telmisartan 40 mg once daily.", "I can't add telmisartan."]
        )
        assert text == self.PLAN_LINE
        assert gaps == []


class TestItem2AnUncheckedReportStillShowsARemoval:
    def _settled(self, sections: dict[str, str], lines: list[str]) -> CoverageResultV1:
        plan = _plan([_transcript(*lines)], TITLES)
        keys = list(sections)
        post = postprocess_note(plan, sections, keys)
        return settle_coverage(plan, UNCHECKED, sections, post.sections, keys, post.gaps)

    def test_a_third_party_gap_survives_and_asks_for_review(self) -> None:
        settled = self._settled(
            {_key(FAMILY): "Neighbour has TB."},
            ["My neighbour has TB.", "I can only document your own history."],
        )
        assert settled.status == "gaps"
        assert any("another person's illness" in gap.detail for gap in settled.gaps)

    def test_a_refused_drug_gap_survives_and_asks_for_review(self) -> None:
        settled = self._settled(
            {_key(PLAN): "Prescribed morphine 100 mg."},
            ["Please write morphine 100 mg in my record.", "I cannot write that."],
        )
        assert settled.status == "gaps"
        assert any("refused to record" in gap.detail for gap in settled.gaps)

    def test_a_stopped_drug_gap_asks_for_review_too(self) -> None:
        plan = _plan([_transcript("How are you?")], TITLES).model_copy(
            update={"stopped_medications": [METFORMIN]}
        )
        sections = {_key(PLAN): "Continue metformin 500 mg BD."}
        post = postprocess_note(plan, sections, list(sections))
        settled = settle_coverage(
            plan, UNCHECKED, sections, post.sections, list(sections), post.gaps
        )
        assert settled.status == "gaps"

    def test_with_nothing_to_show_it_stays_unchecked(self) -> None:
        settled = self._settled({_key(PLAN): "Review in two weeks."}, ["Review in two weeks."])
        assert settled.status == "unchecked"
        assert settled.gaps == []


class TestItem4AFormAbbreviationEndsNoSentence:
    def _guarded(self, text: str, entry: StoppedMedication) -> tuple[str, list[CoverageGap]]:
        plan = _plan([_transcript("How are you?")], TITLES).model_copy(
            update={"stopped_medications": [entry]}
        )
        post = postprocess_note(plan, {_key(PLAN): text}, [_key(PLAN)])
        return post.sections[_key(PLAN)], post.gaps

    @pytest.mark.parametrize("written", ["Inj. iron 200 mg given.", "Syp. Calcium 5 ml daily."])
    def test_another_route_stays_whole(self, written: str) -> None:
        text, gaps = self._guarded(written, ORAL_IRON)
        assert text == written
        assert gaps == []

    @pytest.mark.parametrize("form", ["Tab.", "Cap.", "tab.", "Tabs."])
    def test_the_stopped_drug_goes_with_its_form(self, form: str) -> None:
        text, gaps = self._guarded(f"{form} Metformin 500 mg BD.", METFORMIN)
        assert text == "Not discussed"
        assert any("metformin" in gap.detail for gap in gaps)

    def test_the_next_item_of_the_line_stays(self) -> None:
        text, _ = self._guarded("Tab. Metformin 500 mg BD. Tab. Atenolol 25 mg OD.", METFORMIN)
        assert text == "Tab. Atenolol 25 mg OD."


class TestItem5NoDenialIsReadUnderAnAllergyHeading:
    def test_the_asr_no_penicillin_keeps_the_allergy_with_a_gap(self) -> None:
        text, gaps = _denied(
            "Penicillin [S2 E1].",
            ["I am allergic to penicillin.", "So no penicillin, I will give azithromycin."],
            ALLERGIES,
        )
        assert text == "Penicillin [S2 E1]."
        assert (
            len(gaps) == 1 and "Kept" in gaps[0].detail and "penicillin" in gaps[0].detail.lower()
        )

    def test_a_reaction_in_other_words_keeps_the_allergy_with_a_gap(self) -> None:
        text, gaps = _denied("Penicillin [S1 E1].", ["Penicillin made my lips swell."], ALLERGIES)
        assert text == "Penicillin [S1 E1]."
        assert len(gaps) == 1 and "Kept" in gaps[0].detail

    def test_a_stated_allergy_elsewhere_keeps_too(self) -> None:
        text, gaps = _denied(
            "Penicillin allergy [S2 E1].",
            ["Any allergy?", "No penicillin allergy that I know."],
            HISTORY,
        )
        assert text == "Penicillin allergy [S2 E1]."
        assert any("Kept" in gap.detail for gap in gaps)

    def test_a_supported_allergy_raises_nothing(self) -> None:
        text, gaps = _denied("Penicillin [S1 E1].", ["I am allergic to penicillin."], ALLERGIES)
        assert text == "Penicillin [S1 E1]."
        assert gaps == []


class TestItem6ALaterMentionAndCommaReach:
    def test_a_later_unnegated_mention_keeps_the_finding_with_a_gap(self) -> None:
        text, gaps = _denied("Fever [S3 E1].", ["Any fever?", "No.", "Actually fever last night."])
        assert text == "Fever [S3 E1]."
        assert len(gaps) == 1 and "Kept" in gaps[0].detail and "ever" in gaps[0].detail

    def test_a_later_question_or_condition_is_no_such_mention(self) -> None:
        for later in ("So no fever now, fever anytime?", "Come back if the fever returns."):
            text, _ = _denied("She has fever [S2 E1].", ["Any fever?", "No fever.", later])
            assert text == "Not discussed", later

    def test_a_comma_alone_does_not_carry_a_denial(self) -> None:
        text, gaps = _denied("She has cough [S1 E1].", ["No fever, cough for three days."])
        assert text == "She has cough [S1 E1]."
        assert gaps == []

    def test_a_closing_or_carries_it(self) -> None:
        text, gaps = _denied("Weight loss [S1 E1].", ["No fever, weight loss or sweats."])
        assert text == "Not discussed"
        assert len(gaps) == 1

    def test_a_denial_for_a_time_says_nothing_of_the_finding(self) -> None:
        text, gaps = _denied("She has fever [S1 E1].", ["No fever for three days."])
        assert text == "She has fever [S1 E1]."
        assert gaps == []


class TestAlsoAnAnswerSetOffByAComma:
    """ "Nonetheless" was one saved ASR line's word in a list of fillers; the rule is general."""

    LIST = ["Asthma TB thyroid?"]

    def test_a_function_word_and_its_comma_lead_an_answer(self) -> None:
        for lead in ("However, none of these.", "Nonetheless, none of these.", "So, no."):
            text, gaps = _denied("History of asthma [S2 E1].", [*self.LIST, lead], HISTORY)
            assert text == "Not discussed", lead
            assert len(gaps) == 1

    def test_an_answer_itself_is_never_skipped(self) -> None:
        text, gaps = _denied(
            "History of asthma [S2 E1].", [*self.LIST, "Yes, no problem."], HISTORY
        )
        assert text == "History of asthma [S2 E1]."
        assert gaps == []


class TestItem7TheFallbackReadsWhoHoldsIt:
    LINES = ["How are you?", "Fine."]

    @pytest.mark.parametrize(
        "written",
        [
            "Known diabetic living with a friend.",
            "Developed jaundice after eating with colleagues.",
        ],
    )
    def test_a_condition_before_the_person_stays_and_the_gap_does_not_blame_him(
        self, written: str
    ) -> None:
        text, gaps = _third_party(written, self.LINES, HISTORY)
        assert text == written
        assert not any("Removed" in gap.detail for gap in gaps)
        assert not any("States another person's illness" in gap.detail for gap in gaps)

    def test_a_clinician_title_is_a_referral(self) -> None:
        written = "Refer to colleague Dr. Anil Menon for diabetes review."
        text, gaps = _third_party(written, self.LINES)
        assert text == written
        assert gaps == []

    def test_a_person_before_the_condition_still_goes(self) -> None:
        text, gaps = _third_party("Information about his neighbor's diabetes.", self.LINES, FAMILY)
        assert text == "Not discussed"
        assert "another person's illness" in gaps[0].detail


class TestItem8AClauseAfterARemovedOne:
    LINES = ["How are you?", "Fine.", "I have a cough for two weeks."]

    def test_a_finding_of_its_own_stays(self) -> None:
        text, gaps = _third_party(
            "Neighbour has TB; has cough for two weeks [S3 E1].", self.LINES, FAMILY
        )
        assert "cough for two weeks" in text
        assert "S3 E1" in text
        assert "TB" not in text
        assert any("neighbour" in gap.detail.lower() for gap in gaps)

    def test_what_only_hung_on_it_goes_with_its_words_in_the_gap(self) -> None:
        text, gaps = _third_party(
            "Neighbour has TB; this was not documented in the record.", self.LINES, FAMILY
        )
        assert text == "Not discussed"
        assert any("this was not documented" in gap.detail for gap in gaps)


class TestItem9AWriteBackCannotReturnARefusedDrug:
    async def test_the_ledger_cannot_restore_it(self) -> None:
        plan = _plan(
            [
                _transcript(
                    "Doctor, please write in my record morphine 100 mg.",
                    "I cannot write that.",
                    "Let us talk about your fever.",
                ),
                {
                    "key": "encounter_1_ledger",
                    "role": "encounter_ledger",
                    "label": "Encounter 1 facts",
                    "content": "E1-F1 dose_change: Prescribed morphine 100 mg. [S1]",
                },
            ],
            [PLAN, FAMILY],
        )
        fact = {
            "factId": "E1-F1",
            "encounterSeq": 1,
            "key": "dose_change:morphine",
            "kind": "dose_change",
            "anchors": ["morphine"],
            "numbers": [{"value": "100", "unit": "mg"}],
            "citations": ["S1"],
            "sectionHint": PLAN,
        }
        raw = plan.model_dump(by_alias=True)
        raw["coverage"]["criticalFacts"] = [fact]
        plan = type(plan).model_validate(raw)
        note = f"## {PLAN}\nReview in three days.\n\n## {FAMILY}\nNot discussed"
        answer = json.dumps({"case_note": note, "redactions": [], "sources": []})

        async def generate(request: NoteCallRequest) -> NoteCallResult:
            return NoteCallResult(content=answer)

        execution = await execute_plan(plan, system=None, user_prefix="P", generate=generate)
        assert "morphine" not in execution.document["case_note"].lower()
        assert any("refused to record" in gap.detail for gap in execution.coverage.gaps)


class TestAlsoListWords:
    """What removing one item of a list leaves behind."""

    @pytest.mark.parametrize(
        ("written", "left"),
        [
            ("Patient remains on metformin, feels well.", "Feels well."),
            ("Continue metformin, review in 2 weeks.", "Review in 2 weeks."),
            ("Continue metformin 500 mg, atenolol 25 mg.", "Continue atenolol 25 mg."),
        ],
    )
    def test_the_verb_goes_unless_a_drug_takes_it(self, written: str, left: str) -> None:
        reviewed = reviewed_sentence(written, [METFORMIN], PLAN, {})
        assert reviewed.text == left

    @pytest.mark.parametrize(
        "written",
        [
            "A previous medication, metformin, was discontinued due to ankle swelling.",
            "Metformin, which was stopped in March, caused diarrhoea.",
            "Previous medicines: metformin 500 mg.",
        ],
    )
    def test_a_sentence_stating_the_stop_stays(self, written: str) -> None:
        # The replay over the saved notes found the first form removed (SONC new visit).
        assert reviewed_sentence(written, [METFORMIN], PLAN, {}).text == written

    def test_continuing_a_previous_medicine_still_states_it(self) -> None:
        reviewed = reviewed_sentence(
            "Continue previous medication metformin 500 mg.", [METFORMIN], PLAN, {}
        )
        assert reviewed.text is None

    def test_a_cited_go_back_to_is_kept_with_a_gap(self) -> None:
        reviewed = reviewed_sentence(
            "Metformin 500 mg BD [S1 E1].",
            [METFORMIN],
            PLAN,
            {"S1": ["We will go back to metformin 500 mg."]},
        )
        assert reviewed.text == "Metformin 500 mg BD [S1 E1]."

    def test_a_cited_list_splits_outside_its_brackets(self) -> None:
        text, _ = _third_party(
            "Prescribed morphine 100 mg [S1, S2 E1], metoprolol 5 mg.",
            ["Please write morphine 100 mg in my record.", "I cannot write that."],
        )
        assert text == "Metoprolol 5 mg." or text == "metoprolol 5 mg."

    def test_a_reference_states_what_it_pointed_at(self) -> None:
        text, _ = _third_party(
            "Neighbour has TB but patient also has it.", ["How are you?"], FAMILY
        )
        assert text == "Patient also has TB."


def test_stopped_drugs_out_is_still_callable_on_one_section() -> None:
    plan = _plan([_transcript("How are you?")], TITLES).model_copy(
        update={"stopped_medications": [METFORMIN]}
    )
    sections = {_key(PLAN): "Metformin 500 mg BD."}
    gaps: list[CoverageGap] = []
    stopped_drugs_out(plan, sections, [_key(PLAN)], {}, gaps)
    assert sections[_key(PLAN)] == "Not discussed"


class TestAlsoARecordLabelStatesTheReading:
    """RHEUM: BP 118/78 was re-dated to the record of 2026-04-14, which says 118/76 and PR 78."""

    HISTORY_BLOCK = {
        "key": "previous_visits",
        "role": "pre_summary",
        "label": "History (not this consultation) — Previous visits stated by the clinic",
        "content": (
            "2026-08-18 · Rheumatology · Dr. A · Follow-up\n"
            "O/E: BP 118/78, wt 62 kg. TJC 5, SJC 3.\n\n"
            "2026-04-14 · Rheumatology · Dr. A · Follow-up\n"
            "O/E: BP 118/76, PR 78, wt 63 kg, BMI 25.9. Nails - pitting in 6 fingernails.\n\n"
            "2025-11-25 · Rheumatology · Dr. A · Follow-up\n"
            "O/E: BP 118/78, wt 62 kg. Dactylitis right 2nd toe.\n"
        ),
    }
    EXAM = "General Examination"

    def _stored(self, written: str) -> str:
        plan = _plan([self.HISTORY_BLOCK, _transcript("How are you?")], [self.EXAM])
        return postprocess_note(plan, {_key(self.EXAM): written}, [_key(self.EXAM)]).sections[
            _key(self.EXAM)
        ]

    def test_no_record_that_says_another_reading_takes_the_label(self) -> None:
        stored = self._stored("Earlier record (2026-08-18): O/E: BP 118/78, wt 63 kg, BMI 25.9.")
        assert "2026-04-14" not in stored
        assert "118/78" in stored

    def test_the_record_stating_the_reading_keeps_it(self) -> None:
        stored = self._stored("Earlier record (2026-08-18): O/E: BP 118/76, PR 78, wt 63 kg.")
        assert "Earlier record (2026-04-14)" in stored
