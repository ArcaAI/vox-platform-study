"""TASK-1124 AC-10 — the flag rules reach the worker from the ASR row, on the spec."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from stt.pipeline.spec import AsrSpecModelMetadata, ResolvedAsrSpec, pipeline_spec_from_resolved
from tests.helpers.resolved_spec import resolved_spec

RULES = {
    "quantityBands": [{"id": "weight_kg", "units": ["kg"], "min": 2, "max": 300}],
    "numberShape": {"splitGroups": ["000"]},
    "doseTerms": {"terms": ["diclofenac"], "units": ["mg"]},
    "script": {"minRunLetters": 2},
}


def _postprocessing(wire: dict):  # noqa: ANN202
    spec, _models = pipeline_spec_from_resolved(ResolvedAsrSpec.model_validate(wire))
    return spec.postprocessing


def test_the_rows_rules_reach_the_postprocessing_config() -> None:
    wire = resolved_spec()
    wire["models"]["asr"]["metadata"] = {"criticalTermFlags": RULES}
    assert _postprocessing(wire).critical_term_flags == RULES


def test_a_row_with_no_rules_leaves_the_stage_off() -> None:
    wire = resolved_spec()
    wire["models"]["asr"].pop("metadata", None)
    assert _postprocessing(wire).critical_term_flags is None


def test_absent_is_omitted_on_the_wire() -> None:
    dumped = AsrSpecModelMetadata(max_decode_window_sec=7).model_dump(by_alias=True)
    assert "criticalTermFlags" not in dumped


def test_an_unknown_member_is_drift() -> None:
    with pytest.raises(ValidationError):
        AsrSpecModelMetadata.model_validate({"criticalTermFlags": {"bands": []}})
