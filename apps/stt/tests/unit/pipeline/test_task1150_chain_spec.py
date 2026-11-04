"""TASK-1150 Wave 3 — the STT half of the chain.

A tenant-declared row carries `format = CLOUD_API`, "no artifact": its engine is chosen by
`libraryName`. Before this fix `to_ai_model_config` refused every such row, cloud vendors included,
so no tenant-declared STT model could load. Plus the wire additions the chain needs.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.pipeline.spec import (
    AsrSpecModel,
    ResolvedAsrSpec,
    UnsupportedAsrSpecError,
    bundle_from_resolved,
    pipeline_spec_from_resolved,
    to_ai_model_config,
)

FIXTURE = Path(__file__).resolve().parents[5] / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
RETRY = {"batch": {"maxRetries": 3, "totalBudgetMs": 600000}, "live": {"maxRetries": 1, "totalBudgetMs": 8000}}


def _model(**over: Any) -> AsrSpecModel:
    fields: dict[str, Any] = {
        "role": "asr",
        "slug": "tenant-asr",
        "taskType": "AUTOMATIC_SPEECH_RECOGNITION",
        "format": "CLOUD_API",
        "libraryName": "openai-compatible",
        "sourceUri": "whisper-1",
        "sourceRevision": None,
        "localPath": None,
        "checksum": None,
        "computeType": None,
        "provider": "openai-compatible",
        "tenantId": "tenant-1",
    }
    fields.update(over)
    return AsrSpecModel.model_validate(fields)


def _expected_spec() -> dict[str, Any]:
    fixture = json.loads(FIXTURE.read_text())
    return copy.deepcopy(fixture["platformDefault"]["expected"])


class TestTenantDeclaredRows:
    @pytest.mark.parametrize(
        ("library", "engine"),
        [
            ("openai-compatible", AiModelFormat.OPENAI_COMPATIBLE),
            ("sarvam", AiModelFormat.SARVAM),
            ("openai", AiModelFormat.OPENAI),
            ("azure-speech", AiModelFormat.AZURE_SPEECH),
            ("azure-foundry", AiModelFormat.AZURE_FOUNDRY),
        ],
    )
    def test_a_cloud_api_row_runs_as_the_engine_its_library_names(self, library: str, engine: AiModelFormat) -> None:
        config = to_ai_model_config(_model(libraryName=library))
        assert config.format == engine
        assert config.library_name == library

    def test_a_row_that_keeps_an_artifact_format_keeps_it(self) -> None:
        assert to_ai_model_config(_model(format="SAFETENSOR", libraryName="vllm")).format == AiModelFormat.SAFETENSOR

    def test_an_unknown_format_with_no_remote_library_is_still_refused(self) -> None:
        with pytest.raises(UnsupportedAsrSpecError):
            to_ai_model_config(_model(format="CLOUD_API", libraryName="transformers"))


class TestChainWire:
    def test_the_retry_block_round_trips(self) -> None:
        wire = _expected_spec()
        wire["fallback"]["retry"] = RETRY
        spec = ResolvedAsrSpec.model_validate(wire)
        assert spec.fallback.retry is not None
        assert spec.fallback.retry.live.max_retries == 1
        assert spec.model_dump(by_alias=True, mode="json")["fallback"]["retry"] == RETRY

    def test_the_retry_block_is_omitted_when_absent(self) -> None:
        dumped = ResolvedAsrSpec.model_validate(_expected_spec()).model_dump(by_alias=True, mode="json")
        assert "retry" not in dumped["fallback"]

    def test_a_chain_entry_says_which_task_default_it_is(self) -> None:
        wire = _expected_spec()
        core = copy.deepcopy(wire)
        for key in ("schemaVersion", "fallback"):
            core.pop(key)
        core["runtimeKey"] = f"{wire['runtimeKey']}:fallback:x"
        core["candidateKind"] = "platform-default"
        wire["fallback"].update({"kind": "model", "chain": [core], "spec": core})
        spec = ResolvedAsrSpec.model_validate(wire)
        assert spec.fallback.chain[0].candidate_kind == "platform-default"
        assert "candidateKind" not in spec.model_dump(by_alias=True, mode="json")

    def test_the_lanes_reach_every_chains_inference_config(self) -> None:
        wire = _expected_spec()
        wire["fallback"]["retry"] = RETRY
        bundle = bundle_from_resolved(wire)
        inference = bundle.pipeline_specs[wire["runtimeKey"]].inference
        assert inference.retry_batch == (3, 600.0)
        assert inference.retry_live == (1, 8.0)

    def test_no_retry_block_leaves_the_lanes_unset(self) -> None:
        wire = _expected_spec()
        inference, _ = pipeline_spec_from_resolved(ResolvedAsrSpec.model_validate(wire))
        assert inference.inference.retry_live is None
        assert InferenceConfig().retry_batch is None
