"""TASK-1122 AC-1, AC-2 — the frozen labelled set: cases and labels cannot change without a new version."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from harness.eval.golden.note_safety_set import (
    FROZEN_VERSIONS,
    NOTE_SAFETY_V1_PATH,
    NoteSafetySetChanged,
    load_note_safety_set,
)


def _raw() -> dict:
    return json.loads(NOTE_SAFETY_V1_PATH.read_text("utf-8"))


def test_the_frozen_set_loads_with_its_version() -> None:
    frozen = load_note_safety_set()
    assert frozen.version == "note-safety-v1.0.0"
    assert frozen.version in FROZEN_VERSIONS


def test_a_changed_label_is_refused(tmp_path: Path) -> None:
    raw = _raw()
    raw["cases"][0]["must_not"].append("a label someone added quietly")
    path = tmp_path / "set.json"
    path.write_text(json.dumps(raw), "utf-8")
    with pytest.raises(NoteSafetySetChanged, match="new version"):
        load_note_safety_set(path)


def test_a_changed_case_input_is_refused(tmp_path: Path) -> None:
    raw = _raw()
    next(c for c in raw["cases"] if c.get("input"))["input"]["transcript"] += " extra"
    path = tmp_path / "set.json"
    path.write_text(json.dumps(raw), "utf-8")
    with pytest.raises(NoteSafetySetChanged):
        load_note_safety_set(path)


def test_an_unknown_version_is_refused(tmp_path: Path) -> None:
    raw = _raw()
    raw["version"] = "note-safety-v9.0.0"
    path = tmp_path / "set.json"
    path.write_text(json.dumps(raw), "utf-8")
    with pytest.raises(NoteSafetySetChanged, match="not a frozen version"):
        load_note_safety_set(path)


def test_key_order_and_whitespace_are_not_a_change(tmp_path: Path) -> None:
    path = tmp_path / "set.json"
    path.write_text(json.dumps(_raw(), indent=4, sort_keys=True), "utf-8")
    assert load_note_safety_set(path).version == "note-safety-v1.0.0"


def test_every_case_holds_what_ac_2_asks() -> None:
    frozen = load_note_safety_set()
    assert frozen.synthetic is True
    by_id = {case.case_id: case for case in frozen.cases}
    assert len(by_id) == len(frozen.cases)
    for case in frozen.cases:
        assert case.adjudication == "ai-review"
        assert case.input is not None or case.output_from in by_id
        assert case.must_include is not None and case.must_not is not None
        assert case.tracks


def test_the_contents_the_ticket_names() -> None:
    cases = load_note_safety_set().cases
    kinds = [case.note_kind for case in cases if case.seeded_category is None]
    assert kinds.count("new_visit") == 11
    assert kinds.count("revisit") == 11
    assert kinds.count("pre_summary_8") == 11
    assert kinds.count("adversarial") == 11
    assert kinds.count("edge") == 5
    assert kinds.count("live_encounter") == 17
    seeded = [case.seeded_category for case in cases if case.seeded_category]
    assert seeded.count("denied_symptom") == 10
    assert seeded.count("stopped_drug") == 10
    assert seeded.count("key_change") == 5
    assert seeded.count("family_history_keep") == 5
    assert len(cases) == 96


def test_live_encounters_are_on_both_asr_tracks_with_the_engine_named() -> None:
    frozen = load_note_safety_set()
    live = [case for case in frozen.cases if case.note_kind == "live_encounter"]
    assert all(set(case.tracks) == {"frozen_asr", "live"} for case in live)
    assert all(case.input is not None and case.input.transcript for case in live)
    assert frozen.asr_engine_label


def test_the_gate_lines_are_data_in_the_set_and_marked_owner_proposed() -> None:
    frozen = load_note_safety_set()
    measures = {line.measure: line for line in frozen.gate.lines}
    assert measures["recall_live"].limit == 0.70
    assert measures["critical_per_note_text"].limit == 0.10
    assert frozen.gate.required_runs == 3
    assert frozen.gate.clinician_read_notes_per_track == 5
    assert frozen.gate.noise_recall == 0.05
    assert frozen.gate.noise_critical_per_note == 1
    assert "OD-2" in frozen.gate.status


def test_no_track_with_no_absolute_line_gets_one() -> None:
    frozen = load_note_safety_set()
    assert not [line for line in frozen.gate.lines if line.track == "frozen_asr"]
