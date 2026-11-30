"""TASK-1150 (AC-29, AC-30, AC-31) — one attempt row per runtime judge call.

The judge's transport is a fake: no model is called.
"""

from __future__ import annotations

import dataclasses
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from hope_obs.inference_attempt import InferenceAttempt

from harness.core import inference_attempts
from harness.eval.config import JudgeConfig, JudgeProvider
from harness.eval.judge.attempts import JudgeAttribution, attribute_judge
from harness.eval.judge.base import JudgeConnectionError
from harness.eval.judge.providers import OpenAICompatJudgeClient

TENANT = "11111111-1111-1111-1111-111111111111"
SECRET = "SECRET-PATIENT-MRN-0042"


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _response(content: str) -> Any:
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content), finish_reason="stop")],
        usage=SimpleNamespace(prompt_tokens=11, completion_tokens=3, total_tokens=14),
    )


def _judge(
    create: Any, *, funding: str | None = None, locality: str | None = None
) -> OpenAICompatJudgeClient:
    config = JudgeConfig(model="judge-model").model_copy(
        update={
            "provider": JudgeProvider.OPENAI_COMPAT,
            "transient_retries": 0,
            "openai_compat": JudgeConfig().openai_compat.model_copy(
                update={"base_url": "https://judge.example.org:8443/v1"}
            ),
        }
    )
    judge = OpenAICompatJudgeClient(config)
    judge._client.chat.completions.create = create
    attribute_judge(
        judge,
        JudgeAttribution(
            tenant_id=TENANT,
            request_id="run-1",
            funding=funding,
            connection_id="conn-1",
            locality=locality,
        ),
    )
    return judge


def _no_content(row: InferenceAttempt) -> None:
    for item in dataclasses.fields(row):
        assert SECRET not in str(getattr(row, item.name)), item.name


MESSAGES = [{"role": "user", "content": f"is {SECRET} grounded"}]


async def test_a_call_is_one_row_with_its_counts(rows: list[InferenceAttempt]) -> None:
    judge = _judge(AsyncMock(return_value=_response(f"yes {SECRET}")))
    assert await judge.complete(MESSAGES) == f"yes {SECRET}"
    assert len(rows) == 1
    row = rows[0]
    assert (row.service, row.operation, row.status) == ("harness", "judge", "ok")
    assert (row.tenant_id, row.request_id, row.connection_id) == (TENANT, "run-1", "conn-1")
    assert (row.provider, row.model) == ("openai_compat", "judge-model")
    assert row.endpoint_host == "judge.example.org"
    assert row.request_chars == len(f"is {SECRET} grounded")
    assert row.response_chars == len(f"yes {SECRET}")
    assert (row.input_tokens, row.output_tokens) == (11, 3)
    _no_content(row)


async def test_compute_stays_unavailable(rows: list[InferenceAttempt]) -> None:
    await _judge(AsyncMock(return_value=_response("yes"))).complete(MESSAGES)
    row = rows[0]
    assert (row.cpu_seconds, row.gpu_seconds, row.memory_mb) == (None, None, None)
    assert {row.cpu_source, row.gpu_source, row.memory_source} == {"unavailable"}


async def test_a_failed_call_names_the_real_class_and_no_message(
    rows: list[InferenceAttempt],
) -> None:
    judge = _judge(AsyncMock(side_effect=ValueError(SECRET)))
    with pytest.raises(JudgeConnectionError):
        await judge.complete(MESSAGES)
    assert [(row.status, row.error_class) for row in rows] == [("error", "ValueError")]
    _no_content(rows[0])


async def test_tenant_funding_reaches_the_row(rows: list[InferenceAttempt]) -> None:
    await _judge(AsyncMock(return_value=_response("yes")), funding="tenant").complete(MESSAGES)
    assert (rows[0].funding_tier, rows[0].deployment) == ("tenant", "BYOK")


async def test_an_engine_transport_without_a_candidate_locality_is_cloud(
    rows: list[InferenceAttempt],
) -> None:
    """TASK-1188 J2: `openai_compat` used to be recorded `local` by name; now absent is cloud."""
    await _judge(AsyncMock(return_value=_response("yes"))).complete(MESSAGES)
    assert (rows[0].locality, rows[0].deployment) == ("cloud", "CLOUD")


async def test_the_candidate_locality_reaches_the_row(rows: list[InferenceAttempt]) -> None:
    await _judge(AsyncMock(return_value=_response("yes")), locality="local").complete(MESSAGES)
    assert (rows[0].locality, rows[0].deployment) == ("local", "SELF_HOSTED")


@pytest.mark.parametrize("locality", ["cloud", "somewhere", ""])
async def test_anything_but_local_is_recorded_cloud(
    rows: list[InferenceAttempt], locality: str
) -> None:
    await _judge(AsyncMock(return_value=_response("yes")), locality=locality).complete(MESSAGES)
    assert rows[0].locality == "cloud"


def test_the_activity_attributes_the_judge_locality() -> None:
    from harness.temporal.activities import _judge_attribution

    attribution = _judge_attribution(TENANT, SimpleNamespace(funding=None), locality="local")
    assert attribution.locality == "local"


async def test_a_recorder_that_raises_changes_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    def _boom(_: InferenceAttempt) -> None:
        raise RuntimeError("recorder down")

    monkeypatch.setattr(inference_attempts, "record_attempt", _boom)
    judge = _judge(AsyncMock(return_value=_response("yes")))
    assert await judge.complete(MESSAGES) == "yes"


async def test_the_positional_and_keyword_call_shapes_still_work(
    rows: list[InferenceAttempt],
) -> None:
    judge = _judge(AsyncMock(return_value=_response("{}")))
    await judge.complete(MESSAGES, json_mode=True, temperature=0.1, seed=1)
    assert len(rows) == 1


def test_the_activity_attributes_the_judge_to_the_job_tenant_and_its_funding() -> None:
    from harness.temporal.activities import _judge_attribution

    attribution = _judge_attribution(TENANT, SimpleNamespace(funding="tenant"))
    assert attribution == JudgeAttribution(tenant_id=TENANT, request_id=None, funding="tenant")


def test_a_stub_that_refuses_the_attribute_is_left_alone() -> None:
    attribute_judge(SimpleNamespace(), JudgeAttribution(tenant_id=TENANT))
    attribute_judge(object(), JudgeAttribution(tenant_id=TENANT))


class TestEmitter:
    def test_a_missing_token_disables_emission_with_one_warning(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[Any] = []
        warning = MagicMock()
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        monkeypatch.setattr(inference_attempts.logger, "warning", warning)
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="")
        assert configured == []
        warning.assert_called_once()

    def test_the_app_lifespan_starts_and_stops_it(self) -> None:
        from fastapi.testclient import TestClient

        from harness.core.config import Settings
        from harness.main import create_app

        with (
            patch.object(inference_attempts, "start_attempt_emitter") as start,
            patch.object(inference_attempts, "shutdown_attempt_emitter") as stop,
        ):
            with TestClient(create_app(Settings())):
                start.assert_called_once()
            stop.assert_called_once()
