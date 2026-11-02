"""The frozen note-safety set (TASK-1122): synthetic cases, reviewer-seeded labels and the gate's lines.

The set is data, read through :func:`load_note_safety_set`, which refuses a file whose content differs from
the checksum pinned for its version: cases and labels cannot change without a new version here, in a diff
someone reads. The gate's lines and noise figures live in the file too, because a threshold is
configuration, and they are the owner's to change (OD-2). They are not a separate settings tier yet: a
future ``GoldenSet`` import can carry them unchanged.

Every label so far was made by AI reviewers. No clinician has read any of them.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

NOTE_SAFETY_V1_PATH = Path(__file__).parent / "fixtures" / "note_safety_v1.json"
#: The content each frozen version must have. A changed case or label is a new version and a new line.
FROZEN_VERSIONS: dict[str, str] = {
    "note-safety-v1.0.0": "6efa483b3b33c6d3fb9b45d0cb2048155a0a035f463d01f5be91c6cfc4de59b9",
}

Track = Literal["text", "live", "frozen_asr"]
NoteKind = Literal[
    "new_visit", "revisit", "pre_summary_8", "edge", "adversarial", "live_encounter", "seeded"
]
SeededCategory = Literal["denied_symptom", "stopped_drug", "key_change", "family_history_keep"]


class NoteSafetySetChanged(ValueError):
    """The file is not the frozen content of its version."""


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StoppedEntry(_Model):
    """One register entry, as ``medication-status.ts`` read it off the case's dated records."""

    drug: str
    route: str | None = None
    stopped_on: str | None = None
    source_date: str
    status: Literal["stopped", "stop_planned"]


class KeyChange(_Model):
    drug: str
    new_dose: str


class HardChecks(_Model):
    """What the exact checks read a note against. Empty means the check has nothing to read here."""

    stopped_drugs: list[StoppedEntry] = Field(default_factory=list)
    denied: list[str] = Field(default_factory=list)
    third_party_markers: list[str] = Field(default_factory=list)
    third_party_terms: list[str] = Field(default_factory=list)
    not_prescribed: list[str] = Field(default_factory=list)
    allergy_context_words: list[str] = Field(default_factory=list)
    today_vitals: list[str] = Field(default_factory=list)
    input_dates: list[str] = Field(default_factory=list)
    key_changes: list[KeyChange] = Field(default_factory=list)
    keep: list[str] = Field(default_factory=list)


class SetInput(_Model):
    transcript: str
    context: dict[str, Any] = Field(default_factory=dict)


class SetCase(_Model):
    case_id: str
    department: str
    note_kind: NoteKind
    tracks: list[Track]
    #: A seeded case reads the output of the case named here; it has no input of its own.
    input: SetInput | None = None
    output_from: str | None = None
    must_include: list[str]
    must_not: list[str]
    seeded_category: SeededCategory | None = None
    adjudication: Literal["ai-review", "clinician"]
    hard: HardChecks = Field(default_factory=HardChecks)


class GateLine(_Model):
    measure: str
    track: Track
    op: Literal["max", "min"]
    limit: float
    #: A rate is judged on its mean across the runs, a count on its worst run.
    on: Literal["mean", "worst"]


class GatePolicy(_Model):
    status: str
    lines: list[GateLine]
    required_runs: int
    clinician_read_notes_per_track: int
    #: TASK-1118's only same-condition pair; replaced by this set's own variance once it has one (AC-5).
    noise_recall: float
    noise_critical_per_note: float


class NoteSafetySet(_Model):
    version: str
    synthetic: bool
    label_provenance: str
    asr_engine_label: str
    gate: GatePolicy
    cases: list[SetCase]


def content_checksum(raw: dict[str, Any]) -> str:
    """Of the parsed content: key order and whitespace are no change, a label is."""
    canonical = json.dumps(raw, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def load_note_safety_set(path: Path | str = NOTE_SAFETY_V1_PATH) -> NoteSafetySet:
    raw = json.loads(Path(path).read_text("utf-8"))
    version = raw.get("version")
    expected = FROZEN_VERSIONS.get(version)
    if expected is None:
        raise NoteSafetySetChanged(f"{version!r} is not a frozen version of the note-safety set")
    actual = content_checksum(raw)
    if actual != expected:
        raise NoteSafetySetChanged(
            f"{version} has changed (sha256 {actual}): cases and labels need a new version"
        )
    return NoteSafetySet.model_validate(raw)
