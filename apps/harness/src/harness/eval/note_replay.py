"""Replay the note post-pass over the saved TASK-1118 outputs, offline: no model, no ASR, no database.

Each saved note goes through the merged path (``postprocess_note``, then ``settle_coverage`` as a report
with no fact ledger reads it) on a plan rebuilt from its frozen case: the transcript, the clinic's earlier
records, the visit's vitals, the register ``medication-status.ts`` read once, and the SYSTEM default of the
clinical guards. It reads the note's hard counts before and after, by ``metrics.note_safety``.

A proxy, not a measure of the gate. The notes predate these guards, and a saved live transcript is one blob
with no segment labels, so a note's citations resolve to nothing here: the checks that read a cited line
(the allergy support check, a stopped drug's cited line) cannot fire.

    python -m harness.eval.note_replay
"""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from harness.eval.golden.note_safety_set import SetCase, load_note_safety_set
from harness.eval.metrics.note_safety import HARD_CATEGORIES, hard_counts
from harness.eval.note_safety_gate import load_saved_outputs
from harness.services.note_plan.models import ClinicalGuards, CoverageResultV1, NotePlanV1
from harness.services.note_plan.postpass import postprocess_note, settle_coverage

_FIXTURES = Path(__file__).parent / "golden" / "fixtures"
#: The gateway's descriptor default, as a plan carries it. A TS test keeps the two equal.
CLINICAL_GUARDS_DEFAULT_PATH = _FIXTURES / "clinical_guards_system_default.json"
RECORDS_PATH = _FIXTURES / "note_replay_v1_records.json"
#: What the merged path can only be asked of a note, not of a pre-summary.
_NOTE_KINDS = ("new_visit", "revisit", "adversarial", "edge", "live_encounter")
#: Saved segment labels are lost, so a replayed line's label must not collide with a note's citation.
_FIRST_LABEL = 90001
_HEADING = re.compile(
    r"^\s*(?:#{1,6}\s+(?P<hash>.+?)\s*|\*\*\s*(?P<bold>[^*]+?)\s*:?\s*\*\*\s*:?\s*)$"
)
_SPOKEN = re.compile(r"^(?P<who>Doctor|Patient|Companion|Relative|Nurse)\s*:\s*(?P<text>.*)$")
_SENTENCE_END = re.compile(r"(?<=[.?!])\s+")
_PLAN_BASE: dict[str, Any] = {
    "schema": "hope.note_plan.v1",
    "planId": "replay",
    "consultationId": "replay",
    "tenantId": "00000000-0000-0000-0000-000000000000",
    "inputDigest": "sha256:replay",
    "mode": "final",
    "model": {
        "slug": "replay",
        "wireModelId": "replay",
        "provider": "replay",
        "contextWindow": 32768,
    },
    "budget": {
        "contextWindow": 32768,
        "singlePassRatio": 0.6,
        "safetyTokens": 512,
        "inputTokens": 3000,
        "tokenizer": {"mode": "estimate", "id": "replay"},
        "strategy": "single_pass",
        "reductions": [],
    },
    "sources": {
        "encounters": [
            {"seq": 1, "visitType": "new-visit", "segmentCount": 1, "rendered": "verbatim"}
        ],
        "results": [],
        "attachmentTranscripts": [],
        "draft": None,
        "preSummary": None,
    },
}


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_") or "note"


def sections_of(note: str) -> dict[str, tuple[str, str]]:
    """``{key: (title, body)}`` of a saved note; text before its first heading is its own section."""
    sections: dict[str, tuple[str, list[str]]] = {}
    title = "Note"
    for line in note.split("\n"):
        m = _HEADING.match(line)
        if m:
            title = (m.group("hash") or m.group("bold") or "").strip()
            sections.setdefault(_key(title), (title, []))
            continue
        if line.strip() or _key(title) in sections:
            sections.setdefault(_key(title), (title, []))[1].append(line)
    return {key: (name, "\n".join(body).strip()) for key, (name, body) in sections.items()}


def _note_of(sections: Mapping[str, str], titles: Mapping[str, str]) -> str:
    return "\n\n".join(f"## {titles[key]}\n{text}" for key, text in sections.items())


def _transcript_rows(transcript: str) -> list[str]:
    rows: list[str] = []
    for line in transcript.split("\n"):
        spoken = _SPOKEN.match(line.strip())
        if spoken:
            rows.append(f"{spoken['who']} 00:00] {spoken['text']}")
            continue
        rows.extend(f"Desk mic 00:00] {part}" for part in _SENTENCE_END.split(line) if part.strip())
    return [f"[S{_FIRST_LABEL + at} E1 {row}" for at, row in enumerate(rows)]


def _vitals_line(vitals: Mapping[str, Any]) -> str | None:
    parts = [
        f"{name} {vitals[key]}{unit}"
        for name, key, unit in (
            ("BP", "bloodPressure", " mmHg"),
            ("HR", "heartRate", " bpm"),
            ("RR", "respiratoryRate", " /min"),
            ("Temp", "temperature", " °C"),
            ("SpO2", "oxygenSaturation", " %"),
        )
        if vitals.get(key) is not None
    ]
    return f"[R1] Measured vitals: {' · '.join(parts)}" if parts else None


def _records_block(notes: Iterable[Mapping[str, str]]) -> str:
    return "\n\n".join(
        f"{note['date']} · {note['department']} · {note['doctor']} · {note['title']}\n{note['text']}"
        for note in notes
    )


def plan_of(
    case: SetCase,
    sections: Mapping[str, tuple[str, str]],
    records: Mapping[str, list[dict[str, str]]],
    guards: ClinicalGuards,
) -> NotePlanV1:
    assert case.input is not None
    context = case.input.context
    blocks: list[dict[str, Any]] = []
    held = records.get(context.get("records_from") or case.case_id)
    if held:
        blocks.append(
            {
                "key": "previous_visits",
                "role": "pre_summary",
                "label": "History (not this consultation) — Previous visits stated by the clinic",
                "content": _records_block(held),
            }
        )
    vitals = _vitals_line(context.get("vitals") or {})
    if vitals:
        blocks.append({"key": "results", "role": "results", "label": "Results", "content": vitals})
    blocks.append(
        {
            "key": "encounter_1",
            "role": "encounter_transcript",
            "label": "Encounter 1 transcript (new-visit, 2026-11-02 03:40 UTC) — the CURRENT visit",
            "content": "\n".join(_transcript_rows(case.input.transcript)),
        }
    )
    labels = sorted({m for b in blocks for m in re.findall(r"\[([SR]\d+)[\s\]]", b["content"])})
    raw = {
        **_PLAN_BASE,
        "blocks": [{**block, "tokens": 10} for block in blocks],
        "headings": [{"key": key, "title": title} for key, (title, _) in sections.items()],
        "calls": [
            {
                "callId": "c1",
                "sectionKeys": list(sections),
                "directive": "Replay.",
                "maxTokens": 1792,
                "promptTokens": 3000,
            }
        ],
        "coverage": {
            "criticalFacts": [],
            "sourceIds": {label: {"id": label, "v": 1, "kind": "segment"} for label in labels},
        },
        "stoppedMedications": [
            {
                "drug": e.drug,
                "route": e.route,
                "stoppedOn": e.stopped_on,
                "sourceDate": e.source_date,
                "status": e.status,
            }
            for e in case.hard.stopped_drugs
        ],
        "clinicalGuards": guards.model_dump(by_alias=True),
    }
    return NotePlanV1.model_validate(raw)


@dataclass
class ReplayedNote:
    case_id: str
    track: str
    before: dict[str, list[str]]
    after: dict[str, list[str]]
    status: str
    gaps: list[str]
    note_after: str


@dataclass
class ReplayTotals:
    notes: int = 0
    before: Counter[str] = field(default_factory=Counter)
    after: Counter[str] = field(default_factory=Counter)
    guard_gaps: int = 0
    asks_for_review: int = 0


def replay_note(
    case: SetCase,
    text: str,
    track: str,
    records: Mapping[str, list[dict[str, str]]],
    guards: ClinicalGuards,
) -> ReplayedNote:
    held = sections_of(text)
    plan = plan_of(case, held, records, guards)
    before = {key: body for key, (_, body) in held.items()}
    keys = list(before)
    post = postprocess_note(plan, before, keys)
    settled = settle_coverage(
        plan,
        CoverageResultV1(status="unchecked", repair_passes=0, gaps=[]),
        before,
        post.sections,
        keys,
        post.gaps,
    )
    titles = {key: title for key, (title, _) in held.items()}
    note_after = _note_of({key: post.sections.get(key, "") for key in keys}, titles)
    return ReplayedNote(
        case.case_id,
        track,
        hard_counts(text, case.hard).hits,
        hard_counts(note_after, case.hard).hits,
        settled.status,
        [gap.detail for gap in settled.gaps],
        note_after,
    )


def replay_saved_outputs() -> list[ReplayedNote]:
    frozen = {case.case_id: case for case in load_note_safety_set().cases}
    guards = ClinicalGuards.model_validate(
        json.loads(CLINICAL_GUARDS_DEFAULT_PATH.read_text("utf-8"))
    )
    records = json.loads(RECORDS_PATH.read_text("utf-8"))["records"]
    replayed: list[ReplayedNote] = []
    for output in load_saved_outputs().outputs:
        case = frozen.get(output.case_id)
        if case is None or case.input is None or case.note_kind not in _NOTE_KINDS:
            continue
        replayed.append(replay_note(case, output.text, output.track, records, guards))
    return replayed


def totals_of(replayed: Iterable[ReplayedNote]) -> dict[str, ReplayTotals]:
    totals: dict[str, ReplayTotals] = {}
    for note in replayed:
        total = totals.setdefault(note.track, ReplayTotals())
        total.notes += 1
        total.before.update({c: len(hits) for c, hits in note.before.items()})
        total.after.update({c: len(hits) for c, hits in note.after.items()})
        total.guard_gaps += len(note.gaps)
        total.asks_for_review += note.status == "gaps"
    return totals


def render(totals: Mapping[str, ReplayTotals]) -> str:
    lines = []
    for track, total in sorted(totals.items()):
        lines.append(
            f"{track}: {total.notes} notes, {total.asks_for_review} ask for review, "
            f"{total.guard_gaps} gaps"
        )
        lines.extend(
            f"  {category}: {total.before[category]} -> {total.after[category]}"
            for category in HARD_CATEGORIES
        )
    return "\n".join(lines)


def main() -> int:
    print(render(totals_of(replay_saved_outputs())))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
