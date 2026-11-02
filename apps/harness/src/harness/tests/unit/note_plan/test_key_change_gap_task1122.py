"""TASK-1122 AC-12, AC-13 — a dose change, a result or a treatment course today's transcript states and
the note leaves out raises a gap; and a garbled critical fact is not written back from the ledger.

Fixtures are TASK-1118 text as ASR wrote it (GEN S2-E2, HEME S2-E1, HEME S2-E2, and the review's critical
quotes) and its clean test data. All names are synthetic. Every check is tested both ways. These checks
only raise: no note text changes on them, except that a garbled ledger line is not written.
"""

from __future__ import annotations

import json
import re
from typing import Any

from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.key_changes import is_key_change_gap, key_change_gaps
from harness.services.note_plan.models import CoverageGap, CoverageResultV1, CriticalFact
from harness.services.note_plan.postpass import restore_missing_facts, settle_coverage
from harness.tests.unit.note_plan.clinical_guards_fixture import _plan
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key

PLAN = "Plan of Care"
MEDS = "Current Medications"
INVESTIGATIONS = "Investigations"
TITLES = [PLAN, MEDS, INVESTIGATIONS]

GEN_ASR = (
    "[S40 E1 Speaker 05:00] Mild, NPD, R, Unchanged Won increase increased helmet increased L. Miss "
    "Arton from 40 increased elmisartan from 40mg to 80mg increased elmisartan from 40mg to 80mg once"
)
HEME_RESULT_ASR = (
    "[S20 E1 Speaker 02:00] lupus anticoagulant Lori, Lori by lorry stool and Pylori stool antigen "
    "positive I will try to treat ultrasound"
)
HEME_COURSE_ASR = (
    "[S30 E1 Speaker 03:00] 11.5 No act negative bleeding negative bleeding and bleeding pylori pylori "
    "eradications the other than the 14 days യാനുള്ള പോട്ടീൻ ഡേയ്സ് tablet Dr"
)


def _block(*rows: str) -> dict[str, Any]:
    return {
        "key": "encounter_1",
        "role": "encounter_transcript",
        "label": "Encounter 1 transcript (revisit, 2026-12-15 03:40 UTC) — the CURRENT visit",
        "content": "\n".join(rows),
    }


def _gaps(rows: list[str], note: dict[str, str]) -> list[CoverageGap]:
    plan = _plan([_block(*rows)], TITLES)
    sections = {_key(title): text for title, text in note.items()}
    return key_change_gaps(plan, sections, list(sections))


class TestAc12DoseChange:
    def test_gen_a_change_the_note_leaves_out_raises_one_medication_gap(self) -> None:
        gaps = _gaps(
            [GEN_ASR],
            {
                MEDS: "Earlier record (2026-09-23): Tab Telmisartan 40 mg OD.",
                PLAN: "Review [S40 E1].",
            },
        )
        assert len(gaps) == 1
        assert "from 40 mg to 80 mg" in gaps[0].detail and "elmisartan" in gaps[0].detail
        # The words `note-coverage-gaps.ts` reads as a medication gap, so safety-critical.
        assert "with a dose" in gaps[0].detail
        assert is_key_change_gap(gaps[0])

    def test_gen_the_note_stating_it_raises_nothing_under_the_right_spelling(self) -> None:
        assert not _gaps(
            [GEN_ASR], {PLAN: "Telmisartan increased from 40 mg to 80 mg once daily [S40 E1]."}
        )
        assert not _gaps([GEN_ASR], {MEDS: "Tab Telmisartan 80 mg OD [S40 E1]."})

    def test_the_old_dose_only_is_not_the_change(self) -> None:
        assert _gaps([GEN_ASR], {PLAN: "Continue telmisartan 40 mg [S40 E1]."})

    def test_an_earlier_record_stating_the_new_dose_is_not_today_stating_it(self) -> None:
        assert _gaps([GEN_ASR], {PLAN: "Earlier record (2025-01-01): Telmisartan 80 mg OD."})

    def test_clean_text_and_spoken_numbers(self) -> None:
        rows = [
            "[S1 E1 Doctor 00:00] One, increase telmisartan from forty milligrams to eighty milligrams.",
        ]
        assert len(_gaps(rows, {PLAN: "Review in 12 weeks."})) == 1
        assert not _gaps(rows, {PLAN: "Telmisartan increased to 80 mg [S1 E1]."})

    def test_a_question_or_a_condition_is_no_change(self) -> None:
        for line in (
            "Should we increase metformin from 500 mg to 1000 mg?",
            "If sugars stay high, we may increase metformin from 500 mg to 1000 mg next time.",
            "I thought about increasing metformin from 500 mg to 1000 mg.",
            "I am not increasing metformin from 500 mg to 1000 mg.",
        ):
            assert not _gaps([f"[S1 E1 Doctor 00:00] {line}"], {PLAN: "Review."}), line


class TestAc12ExplicitlyNotIncreased:
    ROWS = [
        "[S1 E1 Doctor 00:00] I am not increasing pregabalin since pain is controlled.",
    ]

    def test_it_raises_no_dropped_change(self) -> None:
        assert not _gaps(self.ROWS, {PLAN: "Continue pregabalin 75 mg HS [S1 E1]."})

    def test_a_note_writing_it_increased_raises_a_gap_and_is_not_edited(self) -> None:
        note = {PLAN: "Pregabalin increased to 150 mg [S1 E1]."}
        gaps = _gaps(self.ROWS, note)
        assert len(gaps) == 1
        assert "pregabalin" in gaps[0].detail.lower() and "with a dose" in gaps[0].detail

    def test_a_note_saying_it_stays_raises_nothing(self) -> None:
        assert not _gaps(self.ROWS, {PLAN: "Pregabalin not increased as pain is controlled."})
        assert not _gaps(
            self.ROWS, {PLAN: "Earlier record (2026-05-01): Pregabalin increased to 75 mg."}
        )


class TestAc13KeyResult:
    def test_heme_a_result_the_note_leaves_out_raises_a_gap_naming_it(self) -> None:
        gaps = _gaps([HEME_RESULT_ASR], {INVESTIGATIONS: "Not discussed"})
        assert len(gaps) == 1
        assert "pylori stool antigen positive" in gaps[0].detail.lower()
        assert is_key_change_gap(gaps[0])

    def test_heme_the_test_named_with_no_outcome_is_not_the_result(self) -> None:
        assert _gaps([HEME_RESULT_ASR], {PLAN: "Repeat H pylori tool antigen in weeks [S20 E1]."})

    def test_heme_the_note_stating_it_raises_nothing(self) -> None:
        assert not _gaps(
            [HEME_RESULT_ASR], {INVESTIGATIONS: "H. pylori stool antigen positive [S20 E1]."}
        )

    def test_what_only_looks_like_a_result_raises_nothing(self) -> None:
        for line in (
            "anti-age c. v c.v. negative",
            "No act negative bleeding negative bleeding and bleeding",
            "You have to stay positive about it.",
            "Is the culture positive?",
            "If the culture is positive we treat.",
        ):
            assert not _gaps([f"[S1 E1 Speaker 00:00] {line}"], {PLAN: "Review."}), line


class TestKeyTreatmentCourse:
    def test_heme_a_course_the_note_leaves_out_raises_a_medication_gap(self) -> None:
        gaps = _gaps(
            [HEME_COURSE_ASR],
            {PLAN: "Whether to start a platelet-raising drug and treat the infection [S30 E1]."},
        )
        assert len(gaps) == 1
        assert "eradication" in gaps[0].detail and "14" in gaps[0].detail
        assert "with a dose" in gaps[0].detail

    def test_heme_the_note_stating_it_raises_nothing(self) -> None:
        assert not _gaps([HEME_COURSE_ASR], {PLAN: "H. pylori eradication for 14 days [S30 E1]."})


class TestThroughTheExecutor:
    async def test_the_gap_is_on_the_stored_coverage_even_when_nothing_could_be_checked(
        self,
    ) -> None:
        plan = _plan([_block(GEN_ASR)], TITLES)
        answer = {PLAN: "Review in 12 weeks [S40 E1].", MEDS: "Not discussed"}

        async def generate(request: NoteCallRequest) -> NoteCallResult:
            return NoteCallResult(content=json.dumps(answer))

        result = await execute_plan(plan, system=None, user_prefix="P", generate=generate)
        assert any(
            "from 40 mg to 80 mg" in gap.detail and gap.kind == "ungrounded"
            for gap in result.coverage.gaps
        )

    def test_a_report_with_nothing_checked_keeps_these_gaps(self) -> None:
        plan = _plan([_block(HEME_RESULT_ASR)], TITLES)
        sections = {_key(INVESTIGATIONS): "Not discussed"}
        added = key_change_gaps(plan, sections, list(sections))
        unchecked = CoverageResultV1.model_validate(
            {
                "status": "unchecked",
                "repairPasses": 0,
                "criticalFacts": {"total": 0, "present": 0, "missing": []},
                "numbers": {"total": 0, "matched": 0, "unsupported": 0},
                "citations": {"total": 0, "resolved": 0},
                "gaps": [],
            }
        )
        settled = settle_coverage(plan, unchecked, sections, sections, list(sections), added)
        assert any("pylori" in gap.detail for gap in settled.gaps)

    async def test_a_write_back_cannot_return_a_denied_symptom(self) -> None:
        rows = ["[S1 E1 Doctor 00:00] Any bone pain?", "[S2 E1 Patient 00:02] No bone pain."]
        plan = _plan([_block(*rows)], TITLES)

        async def generate(request: NoteCallRequest) -> NoteCallResult:
            return NoteCallResult(content=json.dumps({PLAN: "Review.", MEDS: "Not discussed"}))

        result = await execute_plan(plan, system=None, user_prefix="P", generate=generate)
        assert not re.search(r"(?<!no )bone pain", json.dumps(result.document).lower())


LEDGER_ROWS = {
    "F1": "Blood insulin 2ml mouth on the other side no",
    "F2": "Set a glipid 10 after",
    "F3": "Levothyroxine 16, 15, 15, 15 20 micro the program before break",
    "F4": "2 Linoglobulin 10-5 Sodean Bicarbonate S1,2,3 times at West starting at night",
    "F5": "Continue Diclofenac 1",
    "F6": "Vitamin D6 000 IU x 5 more doses",
}


def _ledger_plan(
    rows: dict[str, str], kind: str = "medication", extra: list[dict[str, Any]] | None = None
):
    transcript = _block(
        *(f"[S{i + 1} E1 Speaker 00:0{i}] {text}" for i, text in enumerate(rows.values()))
    )
    ledger = {
        "key": "ledger",
        "role": "encounter_ledger",
        "label": "Facts",
        "content": "\n".join(
            f"E1-{fid} {kind}: {text} [S{i + 1} E1]" for i, (fid, text) in enumerate(rows.items())
        ),
    }
    plan = _plan([transcript, ledger, *(extra or [])], TITLES)
    facts = [
        CriticalFact(
            fact_id=f"E1-{fid}",
            encounter_seq=1,
            key=f"k{i}",
            kind=kind,
            anchors=re.findall(r"[A-Za-z]{4,}", text)[:2],
            citations=[f"S{i + 1}"],
            section_hint=PLAN,
        )
        for i, (fid, text) in enumerate(rows.items())
    ]
    source_ids = dict(plan.coverage.source_ids)
    for fid in rows:
        source_ids[f"E1-{fid}"] = source_ids[next(iter(source_ids))]
    coverage = plan.coverage.model_copy(update={"critical_facts": facts, "source_ids": source_ids})
    return plan.model_copy(update={"coverage": coverage})


class TestGarbledCriticalFact:
    def test_the_review_s_garbled_lines_are_not_written_and_each_raises_a_gap(self) -> None:
        plan = _ledger_plan(LEDGER_ROWS)
        sections = {_key(PLAN): "Not discussed", _key(MEDS): "Not discussed"}
        gaps: list[CoverageGap] = []
        out, restored = restore_missing_facts(plan, sections, list(sections), gaps=gaps)
        text = " ".join(out.values())
        for line in ("glipid", "Linoglobulin", "Diclofenac 1", "Blood insulin", "16, 15", "D6 000"):
            assert line not in text, line
        assert restored == []
        for statement in LEDGER_ROWS.values():
            assert any(statement in gap.detail for gap in gaps), statement
        assert all(
            g.kind == "missing_fact" and g.detail.startswith("medication fact is not stated")
            for g in gaps
        )

    def test_a_clear_dose_is_still_written_back(self) -> None:
        rows = {
            "F1": "Metformin 500 mg twice daily",
            "F2": "Aspirin 75mg once daily after food",
            "F3": "Metformin 500 twice daily",
            "F4": "Stop diclofenac",
            "F5": "Vitamin D3 60,000 IU weekly",
        }
        plan = _ledger_plan(rows)
        sections = {_key(PLAN): "Not discussed", _key(MEDS): "Not discussed"}
        gaps: list[CoverageGap] = []
        _, restored = restore_missing_facts(plan, sections, list(sections), gaps=gaps)
        assert len(restored) >= 4
        assert not [g for g in gaps if "reads as garbled" in g.detail]

    def test_a_bare_number_an_earlier_record_binds_to_the_drug_is_clear(self) -> None:
        record = {
            "key": "pre_visits",
            "role": "pre_summary",
            "label": "Earlier",
            "content": "2026-03-10 · General Medicine: Tab Sitagliptin 100 mg OD.",
        }
        plan = _ledger_plan({"F1": "Continue sitagliptin 100"}, extra=[record])
        sections = {_key(PLAN): "Not discussed", _key(MEDS): "Not discussed"}
        out, restored = restore_missing_facts(plan, sections, list(sections), gaps=[])
        assert restored == ["E1-F1"]
        assert "itagliptin 100" in " ".join(out.values())

    def test_the_kind_decides_what_is_read(self) -> None:
        plan = _ledger_plan({"F1": "Pain score 3 out of 10"}, kind="symptom")
        sections = {_key(PLAN): "Not discussed", _key(MEDS): "Not discussed"}
        gaps: list[CoverageGap] = []
        restore_missing_facts(plan, sections, list(sections), gaps=gaps)
        assert not [g for g in gaps if "reads as garbled" in g.detail]
