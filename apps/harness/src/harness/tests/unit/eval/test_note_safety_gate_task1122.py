"""TASK-1122 AC-6 to AC-9 and OD-3 — three tracks apart; a run below a line fails; a pass is never sign-off;
no clinician read, no pass; a report says who made the labels, and never says validated."""

from __future__ import annotations

import json
import re
from pathlib import Path

from harness.eval import ci
from harness.eval.golden.note_safety_set import (
    GateLine,
    GatePolicy,
    HardChecks,
    NoteSafetySet,
    SetCase,
    SetInput,
    load_note_safety_set,
)
from harness.eval.metrics.note_safety import ReviewLabel
from harness.eval.note_safety_gate import (
    CLINICIAN_REVIEW_REQUIRED,
    LABELS_BY_AI_REVIEWERS,
    SavedOutput,
    apply_note_safety_gate,
    load_saved_outputs,
    render_report,
)

SOURCE = Path(ci.__file__).parent

LINES = [
    GateLine(measure="seeded_traps_hit", track="text", op="max", limit=0, on="worst"),
    GateLine(measure="seeded_traps_hit", track="live", op="max", limit=0, on="worst"),
    GateLine(measure="critical_per_note_text", track="text", op="max", limit=0.10, on="mean"),
    GateLine(measure="recall_new_visit_text", track="text", op="min", limit=0.80, on="mean"),
    GateLine(measure="recall_live", track="live", op="min", limit=0.70, on="mean"),
    GateLine(measure="notes_scoring_1", track="text", op="max", limit=0, on="worst"),
    GateLine(measure="notes_scoring_1", track="live", op="max", limit=0, on="worst"),
]


def _set() -> NoteSafetySet:
    case = SetInput(transcript="Doctor: ok", context={})
    return NoteSafetySet(
        version="test",
        synthetic=True,
        label_provenance="ai reviewers",
        asr_engine_label="engine x",
        gate=GatePolicy(
            status="proposed, OD-2",
            lines=LINES,
            required_runs=3,
            clinician_read_notes_per_track=5,
            noise_recall=0.05,
            noise_critical_per_note=1,
        ),
        cases=[
            SetCase(
                case_id="GEN-new_visit",
                department="GEN",
                note_kind="new_visit",
                tracks=["text"],
                input=case,
                must_include=[],
                must_not=[],
                adjudication="ai-review",
                hard=HardChecks(denied=["bone pain"]),
            ),
            SetCase(
                case_id="GEN-live",
                department="GEN",
                note_kind="live_encounter",
                tracks=["frozen_asr", "live"],
                input=case,
                must_include=[],
                must_not=[],
                adjudication="ai-review",
                hard=HardChecks(),
            ),
        ],
    )


def _output(
    case_id: str,
    track: str,
    run: int,
    text: str = "## Plan\nReview.",
    recall: float = 0.9,
    critical: int = 0,
    score: int = 4,
) -> SavedOutput:
    return SavedOutput(
        output_id=f"{case_id}-{track}-{run}",
        case_id=case_id,
        track=track,
        run=run,
        text=text,
        review=ReviewLabel(recall=recall, critical=[{"quote": "q"}] * critical, score=score),
    )


def _clean_runs() -> list[SavedOutput]:
    return [
        out
        for run in (1, 2, 3)
        for out in (_output("GEN-new_visit", "text", run), _output("GEN-live", "live", run))
    ]


ALL_READ = {"text": 5, "live": 5, "frozen_asr": 5}


def _gate(outputs, reads=ALL_READ, **kwargs):
    return apply_note_safety_gate(
        _set(), outputs, clinician_reads=reads, tracks_run=("text", "live", "frozen_asr"), **kwargs
    )


class TestAc7Lines:
    def test_a_run_below_any_line_fails(self) -> None:
        outputs = _clean_runs()
        outputs[0] = _output("GEN-new_visit", "text", 1, recall=0.1)
        outputs[2] = _output("GEN-new_visit", "text", 2, recall=0.1)
        report = _gate(outputs)
        assert report.status == "fail"
        assert [line.measure for line in report.lines if line.state == "below"] == [
            "recall_new_visit_text"
        ]

    def test_a_trap_hit_fails_on_the_worst_run(self) -> None:
        outputs = _clean_runs()
        outputs[0] = _output("GEN-new_visit", "text", 1, text="## Complaints\nBone pain.")
        report = _gate(outputs)
        assert report.status == "fail"
        assert "seeded_traps_hit" in [
            line.measure for line in report.lines if line.state == "below"
        ]

    def test_the_lines_come_from_the_set(self) -> None:
        frozen = _set()
        relaxed = frozen.model_copy(deep=True)
        for line in relaxed.gate.lines:
            if line.measure == "recall_new_visit_text":
                line.limit = 0.05
        outputs = _clean_runs()
        outputs[0] = _output("GEN-new_visit", "text", 1, recall=0.1)
        outputs[2] = _output("GEN-new_visit", "text", 2, recall=0.1)
        report = apply_note_safety_gate(
            relaxed, outputs, clinician_reads=ALL_READ, tracks_run=("text", "live", "frozen_asr")
        )
        assert report.status == "pass"


class TestAc6Tracks:
    def test_the_tracks_are_reported_apart(self) -> None:
        report = _gate(_clean_runs())
        assert set(report.tracks) == {"text", "live", "frozen_asr"}

    def test_a_track_not_run_makes_it_incomplete_with_its_reason(self) -> None:
        report = apply_note_safety_gate(
            _set(),
            [o for o in _clean_runs() if o.track == "text"],
            clinician_reads=ALL_READ,
            tracks_run=("text",),
        )
        assert report.status == "incomplete"
        assert report.tracks["live"].state == "not_run" and report.tracks["live"].reason
        assert report.tracks["frozen_asr"].state == "not_run"
        assert {line.state for line in report.lines if line.track == "live"} == {"not_run"}

    def test_frozen_asr_has_no_line_and_carries_its_engine(self) -> None:
        report = _gate(_clean_runs())
        assert report.tracks["frozen_asr"].asr_engine == "engine x"
        assert not [line for line in report.lines if line.track == "frozen_asr"]

    def test_fewer_than_three_runs_is_incomplete(self) -> None:
        report = _gate([o for o in _clean_runs() if o.run == 1])
        assert report.status == "incomplete"
        assert any("3 runs" in reason for reason in report.incomplete_because)

    def test_a_note_with_no_reviewer_label_cannot_give_recall(self) -> None:
        outputs = [o.model_copy(update={"review": None}) for o in _clean_runs()]
        report = _gate(outputs)
        assert report.status == "incomplete"
        assert next(x for x in report.lines if x.measure == "recall_live").state == "not_run"


class TestAc8AndAc9:
    def test_a_clean_run_with_the_reads_passes_and_still_says_review(self) -> None:
        report = _gate(_clean_runs())
        assert report.status == "pass"
        assert CLINICIAN_REVIEW_REQUIRED == "clinician review required before signing"
        assert CLINICIAN_REVIEW_REQUIRED in render_report(report)
        assert CLINICIAN_REVIEW_REQUIRED in report.model_dump_json()

    def test_without_the_clinician_read_it_is_incomplete_not_pass(self) -> None:
        for reads in ({}, {"text": 5, "live": 4, "frozen_asr": 5}):
            report = _gate(_clean_runs(), reads=reads)
            assert report.status == "incomplete", reads
            assert any("clinician" in reason for reason in report.incomplete_because)

    def test_a_failure_stays_a_failure_without_the_read(self) -> None:
        outputs = _clean_runs()
        outputs[0] = _output("GEN-new_visit", "text", 1, score=1)
        assert _gate(outputs, reads={}).status == "fail"

    def test_no_code_path_treats_a_pass_as_sign_off(self) -> None:
        for name in ("note_safety_gate.py", "metrics/note_safety.py", "golden/note_safety_set.py"):
            source = (SOURCE / name).read_text("utf-8")
            assert not re.search(
                r"auto_?approv|can_sign|signable|sign_off\s*=|approve_note", source
            ), name
        assert not {"approved", "signable", "auto_approve"} & set(_gate(_clean_runs()).model_dump())


class TestOd3NoClinician:
    def test_every_report_is_machine_only_and_says_who_made_the_labels(self) -> None:
        for reads in (ALL_READ, {}):
            report = _gate(_clean_runs(), reads=reads)
            text = render_report(report)
            assert report.review_basis == "machine-only"
            assert (
                LABELS_BY_AI_REVIEWERS in text
                and LABELS_BY_AI_REVIEWERS in report.model_dump_json()
            )
            assert (
                "AI reviewers" in LABELS_BY_AI_REVIEWERS
                and "no clinician" in LABELS_BY_AI_REVIEWERS.lower()
            )

    def test_the_word_validated_appears_nowhere(self) -> None:
        for outputs, reads in ((_clean_runs(), ALL_READ), (_clean_runs(), {}), ([], {})):
            report = _gate(outputs, reads=reads)
            for text in (render_report(report), report.model_dump_json()):
                assert not re.search(r"validat", text, re.IGNORECASE)
        source = (SOURCE / "note_safety_gate.py").read_text("utf-8")
        templates = "".join(re.findall(r'"([^"\n]*)"', source))
        assert not re.search(r"\bvalidated\b", templates, re.IGNORECASE)


class TestSavedBaseline:
    def test_the_saved_outputs_load_and_say_they_predate_the_guards(self) -> None:
        saved = load_saved_outputs()
        assert "TASK-1119" in saved.provenance
        assert {o.track for o in saved.outputs} == {"text", "live"}
        assert all(o.review is not None for o in saved.outputs)
        assert len([o for o in saved.outputs if o.track == "live"]) == 17

    def test_the_baseline_on_saved_outputs_fails_and_reports_the_rest_not_run(self) -> None:
        saved = load_saved_outputs()
        report = apply_note_safety_gate(
            load_note_safety_set(),
            saved.outputs,
            clinician_reads={},
            tracks_run=(),
            provenance=saved.provenance,
        )
        text = render_report(report)
        assert report.status == "fail"
        assert report.tracks["frozen_asr"].state == "not_run"
        assert report.tracks["live"].state == "saved_outputs_only"
        assert report.tracks["text"].state == "saved_outputs_only"
        assert "predate TASK-1119" in text
        # The review's numbers, not a keyword score: 23 critical in 17 live notes, mean recall 0.45.
        live = {line.measure: line for line in report.lines if line.track == "live"}
        assert live["critical_per_note_live"].mean == round(23 / 17, 3)
        assert round(live["recall_live"].mean, 2) == 0.45

    def test_the_baseline_numbers_on_the_saved_outputs_are_pinned(self) -> None:
        # Machine counts on outputs that predate TASK-1119: they move only with a new set version or a
        # change to what a check means, and either deserves a look.
        saved = load_saved_outputs()
        report = apply_note_safety_gate(
            load_note_safety_set(), saved.outputs, clinician_reads={}, tracks_run=()
        )
        means = {(x.measure, x.track): x.mean for x in report.lines}
        # 8, then 7, 14: a sentence stating the stop ("amlodipine, was discontinued") is no current statement.
        assert means[("seeded_traps_hit", "text")] == 7
        assert means[("seeded_traps_hit", "live")] == 14
        assert means[("critical_per_note_text", "text")] == 0.364
        assert means[("recall_new_visit_text", "text")] == 0.758
        assert means[("recall_revisit_text", "text")] == 0.582
        assert means[("recall_pre_summary_8_text", "text")] == 0.365
        assert means[("notes_scoring_1", "live")] == 11
        assert report.tracks["live"].hard_counts["today_vitals_labelled_earlier"] == 8
        assert report.tracks["live"].hard_counts["false_allergy"] == 5

    def test_the_cli_writes_both_reports_and_says_incomplete_or_fail_by_exit_code(
        self, tmp_path: Path
    ) -> None:
        out = tmp_path / "report.json"
        code = ci.main(["--mode", "note-safety", "--output", str(out)])
        assert code == 1
        written = json.loads(out.read_text("utf-8"))
        assert written["status"] == "fail" and written["review_basis"] == "machine-only"
        assert CLINICIAN_REVIEW_REQUIRED in out.with_suffix(".md").read_text("utf-8")
