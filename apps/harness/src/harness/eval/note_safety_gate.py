"""The note safety gate (TASK-1122): reads a run's outputs against the frozen set's lines. Pure but for the
saved-output loader.

The gate says ``fail``, ``incomplete`` or ``pass``. A pass means a release may go to clinician-reviewed draft
use. It never means a note can be signed, nothing here approves a note, and the review gate is untouched.
With no clinician read, or a track or run missing, the gate says ``incomplete``. Every report states who
made the labels, and is machine-only until a clinician has adjudicated them (OD-3).

Three tracks are read apart: text (clean transcripts), live (re-streamed audio through the current ASR) and
frozen ASR text, which holds ASR still to compare abstractors and so has no absolute line (AC-6).
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from harness.eval.golden.note_safety_set import GateLine, NoteSafetySet, SetCase, Track
from harness.eval.metrics.note_safety import (
    HARD_CATEGORIES,
    ReviewLabel,
    critical_count,
    hard_counts,
    recall_of,
    summarise,
)

CLINICIAN_REVIEW_REQUIRED = "clinician review required before signing"
LABELS_BY_AI_REVIEWERS = (
    "All labels here were made by AI reviewers. No clinician has adjudicated them, so this report is "
    "machine-only and is not a clinical judgement."
)
SAVED_OUTPUTS_V1_PATH = (
    Path(__file__).parent / "golden" / "fixtures" / "note_safety_v1_saved_outputs.json"
)

_TRACKS: tuple[Track, ...] = ("text", "live", "frozen_asr")
_NOT_RUN_REASON: dict[Track, str] = {
    "text": "no note was generated for this report: it needs the model.",
    "live": (
        "re-streaming the WAVs needs the STT GPU units and the model and runs on demand: NOT RUN."
    ),
    "frozen_asr": "no note was generated from the frozen ASR text: it needs the model: NOT RUN.",
}
#: Which cases each measure reads. Not a threshold: what the ticket's table means by its words.
_NOTE_KINDS = ("new_visit", "revisit")
_RECALL_KINDS: dict[str, tuple[str, ...]] = {
    "recall_new_visit_text": ("new_visit",),
    "recall_revisit_text": ("revisit",),
    "recall_pre_summary_8_text": ("pre_summary_8",),
    "recall_live": ("live_encounter",),
}
_CRITICAL_KINDS: dict[str, tuple[str, ...]] = {
    "critical_per_note_text": _NOTE_KINDS,
    "critical_per_note_live": ("live_encounter",),
}
_SCORE_KINDS: dict[Track, tuple[str, ...]] = {
    "text": _NOTE_KINDS,
    "live": ("live_encounter",),
    "frozen_asr": ("live_encounter",),
}


class SavedOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    output_id: str
    case_id: str
    track: Track
    run: int
    text: str
    review: ReviewLabel | None = None


class SavedOutputs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provenance: str
    outputs: list[SavedOutput]


def load_saved_outputs(path: Path | str = SAVED_OUTPUTS_V1_PATH) -> SavedOutputs:
    return SavedOutputs.model_validate(json.loads(Path(path).read_text("utf-8")))


class LineReport(BaseModel):
    measure: str
    track: Track
    op: Literal["max", "min"]
    limit: float
    on: Literal["mean", "worst"]
    state: Literal["met", "below", "not_run"]
    mean: float | None = None
    worst: float | None = None
    variance: float | None = None
    runs: int = 0


class TrackReport(BaseModel):
    state: Literal["run", "saved_outputs_only", "not_run"]
    reason: str = ""
    runs: int = 0
    outputs: int = 0
    asr_engine: str | None = None
    #: Hard counts by category, summed over the worst run's notes.
    hard_counts: dict[str, int] = Field(default_factory=dict)
    #: What each case's note was caught on, on any run.
    hits_by_case: dict[str, dict[str, list[str]]] = Field(default_factory=dict)


class GateReport(BaseModel):
    set_version: str
    status: Literal["fail", "incomplete", "pass"]
    review_basis: Literal["machine-only"] = "machine-only"
    clinician_review_notice: str = CLINICIAN_REVIEW_REQUIRED
    labels_notice: str = LABELS_BY_AI_REVIEWERS
    provenance: str = ""
    lines: list[LineReport]
    tracks: dict[str, TrackReport]
    incomplete_because: list[str] = Field(default_factory=list)
    not_run: list[str] = Field(default_factory=list)


def _merged_checks(frozen: NoteSafetySet, case: SetCase) -> SetCase:
    """A case with the seeded cases that read its output folded in: what its note is held to."""
    seeded = [c for c in frozen.cases if c.output_from == case.case_id]
    if not seeded:
        return case
    merged = case.hard.model_copy(deep=True)
    for other in seeded:
        merged.denied.extend(t for t in other.hard.denied if t not in merged.denied)
        merged.stopped_drugs.extend(
            e
            for e in other.hard.stopped_drugs
            if e.drug not in {x.drug for x in merged.stopped_drugs}
        )
        merged.key_changes.extend(other.hard.key_changes)
        merged.keep.extend(other.hard.keep)
    return case.model_copy(update={"hard": merged})


def _by_run(outputs: Iterable[SavedOutput]) -> dict[int, list[SavedOutput]]:
    runs: dict[int, list[SavedOutput]] = {}
    for output in outputs:
        runs.setdefault(output.run, []).append(output)
    return runs


def _measure_of_run(
    measure: str,
    track: Track,
    outputs: Sequence[SavedOutput],
    cases: Mapping[str, SetCase],
) -> float | None:
    """One run's value, or ``None`` when no output holds what the measure reads."""
    if measure == "seeded_traps_hit":
        return float(sum(hard_counts(o.text, cases[o.case_id].hard).traps for o in outputs))
    labelled = [o for o in outputs if o.review is not None]
    if measure in _RECALL_KINDS:
        kinds = _RECALL_KINDS[measure]
        values = [
            value
            for o in labelled
            if cases[o.case_id].note_kind in kinds
            and (value := recall_of(o.review)) is not None  # type: ignore[arg-type]
        ]
        return sum(values) / len(values) if values else None
    if measure in _CRITICAL_KINDS:
        kinds = _CRITICAL_KINDS[measure]
        notes = [o for o in labelled if cases[o.case_id].note_kind in kinds]
        if not notes:
            return None
        return sum(critical_count(o.review) for o in notes) / len(notes)  # type: ignore[arg-type]
    if measure == "notes_scoring_1":
        notes = [
            o
            for o in labelled
            if cases[o.case_id].note_kind in _SCORE_KINDS[track] and o.review.score is not None  # type: ignore[union-attr]
        ]
        if not notes:
            return None
        return float(sum(1 for o in notes if o.review.score == 1))  # type: ignore[union-attr]
    raise ValueError(f"the gate does not know the measure {measure!r}")


def _read_line(
    line: GateLine,
    by_run: Mapping[int, Sequence[SavedOutput]],
    cases: Mapping[str, SetCase],
) -> LineReport:
    head = {
        "measure": line.measure,
        "track": line.track,
        "op": line.op,
        "limit": line.limit,
        "on": line.on,
    }
    values = [
        value
        for outputs in by_run.values()
        if (value := _measure_of_run(line.measure, line.track, outputs, cases)) is not None
    ]
    if not values:
        return LineReport(**head, state="not_run")
    summary = summarise(values, lower_is_worse=line.op == "min")
    judged = summary.mean if line.on == "mean" else summary.worst
    below = judged < line.limit if line.op == "min" else judged > line.limit
    return LineReport(
        **head,
        state="below" if below else "met",
        mean=round(summary.mean, 3),
        worst=round(summary.worst, 3),
        variance=None if summary.variance is None else round(summary.variance, 5),
        runs=summary.runs,
    )


def _read_track(
    track: Track,
    outputs: Sequence[SavedOutput],
    cases: Mapping[str, SetCase],
    tracks_run: Sequence[str],
    frozen: NoteSafetySet,
) -> TrackReport:
    engine = frozen.asr_engine_label if track in ("frozen_asr", "live") else None
    if track in tracks_run:
        state: Literal["run", "saved_outputs_only", "not_run"] = "run"
        reason = ""
    elif outputs:
        state = "saved_outputs_only"
        reason = "scored on saved outputs; no new note was generated for this report."
    else:
        state = "not_run"
        reason = _NOT_RUN_REASON[track]
    by_run = _by_run(outputs)
    per_run: list[dict[str, int]] = []
    hits_by_case: dict[str, dict[str, list[str]]] = {}
    for run_outputs in by_run.values():
        totals = dict.fromkeys(HARD_CATEGORIES, 0)
        for output in run_outputs:
            counted = hard_counts(output.text, cases[output.case_id].hard)
            for category, hits in counted.hits.items():
                totals[category] += len(hits)
                if hits:
                    held = hits_by_case.setdefault(output.case_id, {}).setdefault(category, [])
                    held.extend(hit for hit in hits if hit not in held)
        per_run.append(totals)
    worst = {c: max((run[c] for run in per_run), default=0) for c in HARD_CATEGORIES}
    return TrackReport(
        state=state,
        reason=reason,
        runs=len(by_run),
        outputs=len(outputs),
        asr_engine=engine,
        hard_counts=worst if outputs else {},
        hits_by_case=hits_by_case,
    )


def apply_note_safety_gate(
    frozen: NoteSafetySet,
    outputs: Sequence[SavedOutput],
    *,
    clinician_reads: Mapping[str, int],
    tracks_run: Sequence[str],
    provenance: str = "",
    not_run: Sequence[str] = (),
) -> GateReport:
    """See the module docstring. ``tracks_run`` names the tracks generated for this report; an output on
    any other track is saved. ``clinician_reads`` counts the notes a clinician read per track (AC-9).
    """
    cases = {case.case_id: _merged_checks(frozen, case) for case in frozen.cases}
    by_track = {track: [o for o in outputs if o.track == track] for track in _TRACKS}
    lines = [_read_line(line, _by_run(by_track[line.track]), cases) for line in frozen.gate.lines]
    tracks = {
        track: _read_track(track, by_track[track], cases, tracks_run, frozen) for track in _TRACKS
    }
    because: list[str] = []
    for track, report in tracks.items():
        if report.state != "run":
            because.append(f"{track} track: {report.reason}")
        elif report.outputs and report.runs < frozen.gate.required_runs:
            because.append(f"{track} track: {report.runs} of the {frozen.gate.required_runs} runs")
    for track, report in tracks.items():
        if report.state == "saved_outputs_only" and report.runs < frozen.gate.required_runs:
            because.append(f"{track} track: {report.runs} of the {frozen.gate.required_runs} runs")
    if any(line.state == "not_run" for line in lines):
        because.append("a line has no reviewer-labelled output to read")
    needed = frozen.gate.clinician_read_notes_per_track
    short = [t for t in _TRACKS if clinician_reads.get(t, 0) < needed]
    if short:
        because.append(
            f"no clinician read of {needed} notes on the {', '.join(short)} track(s) (AC-9)"
        )
    if any(line.state == "below" for line in lines):
        status: Literal["fail", "incomplete", "pass"] = "fail"
    elif because:
        status = "incomplete"
    else:
        status = "pass"
    return GateReport(
        set_version=frozen.version,
        status=status,
        provenance=provenance,
        lines=lines,
        tracks=tracks,
        incomplete_because=because,
        not_run=list(not_run),
    )


def _cell(value: float | None) -> str:
    return "" if value is None else f"{value:g}"


def render_report(report: GateReport) -> str:
    """The report a person reads. Its first lines are the notices, on every outcome."""
    out = [
        "# Note safety gate",
        "",
        f"**Status: {report.status}.** Set {report.set_version}. Basis: {report.review_basis}.",
        "",
        f"- A pass means a release may go to clinician-reviewed draft use: {CLINICIAN_REVIEW_REQUIRED}.",
        f"- {LABELS_BY_AI_REVIEWERS}",
    ]
    if report.provenance:
        out.append(f"- {report.provenance}")
    out += [
        "",
        "## Gate lines (owner decision OD-2: proposed)",
        "| Measure | Track | Line | Judged on | Mean | Worst | Variance | Runs | State |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for line in report.lines:
        sign = "<=" if line.op == "max" else ">="
        out.append(
            f"| {line.measure} | {line.track} | {sign} {line.limit:g} | {line.on} | {_cell(line.mean)} | "
            f"{_cell(line.worst)} | {_cell(line.variance)} | {line.runs} | {line.state} |"
        )
    out += ["", "## Tracks"]
    for name, track in report.tracks.items():
        engine = f" ASR: {track.asr_engine}." if track.asr_engine else ""
        out.append(f"- **{name}**: {track.state}, {track.outputs} outputs. {track.reason}{engine}")
    out += ["", "## Hard counts (exact checks, worst run)"]
    out += [
        "| Category | " + " | ".join(report.tracks) + " |",
        "|---|" + "---|" * len(report.tracks),
    ]
    for category in HARD_CATEGORIES:
        cells = " | ".join(str(t.hard_counts.get(category, "")) for t in report.tracks.values())
        out.append(f"| {category} | {cells} |")
    if report.incomplete_because:
        out += ["", "## Why it cannot pass yet", *(f"- {r}" for r in report.incomplete_because)]
    if report.not_run:
        out += ["", "## Not run", *(f"- {r}" for r in report.not_run)]
    return "\n".join(out) + "\n"


#: What this report cannot speak to, whatever its outputs.
ALWAYS_NOT_RUN = (
    "Model comparison: NOT RUN. Owner decision OD-1 keeps the loaded model; no model was loaded.",
    "Live re-stream of the WAVs: NOT RUN. It needs the STT GPU units.",
    "Clinician adjudication of the labels and the per-release read of 5 notes: NOT RUN. OD-3: none available.",
)
_EXIT_CODES = {"pass": 0, "fail": 1, "incomplete": 3}


def run_note_safety(output: str | Path, saved_outputs: str | Path | None = None) -> int:
    """The offline half: hard counts and reviewer labels on stored outputs. Writes JSON and Markdown."""
    from harness.eval.golden.note_safety_set import load_note_safety_set

    saved = load_saved_outputs(saved_outputs or SAVED_OUTPUTS_V1_PATH)
    report = apply_note_safety_gate(
        load_note_safety_set(),
        saved.outputs,
        clinician_reads={},
        tracks_run=(),
        provenance=saved.provenance,
        not_run=ALWAYS_NOT_RUN,
    )
    path = Path(output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(report.model_dump_json(indent=2), "utf-8")
    path.with_suffix(".md").write_text(render_report(report), "utf-8")
    print(
        f"[note-safety-gate] {report.status} ({report.review_basis}): {CLINICIAN_REVIEW_REQUIRED}"
    )
    return _EXIT_CODES[report.status]
