"""TASK-1150 AC-20 — `inference.retry.*` reaches the cloud and `vllm` engines.

`openai` and `sarvam` REST had no retry of their own, so the setting meant nothing on them; `vllm`
kept a loop with a fixed count, and now takes its count and budget from the setting instead, so the
two never stack.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import numpy as np
import pytest
from pydantic import SecretStr

from stt.core.exceptions import (
    CloudASRAuthError,
    CloudASRQuotaError,
    CloudASRTranscriptionError,
)
from stt.models import cloud_asr
from stt.models.cloud_asr import (
    CloudRestConfig,
    raise_for_cloud_status,
    raise_for_cloud_transport,
    with_inference_retry,
)
from stt.pipeline.dto import InferenceConfig
from stt.streaming import vllm_asr
from stt.streaming.session_manager import SessionManager

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cloud_asr.asyncio, "sleep", AsyncMock())


def _failing(*errors: Exception) -> AsyncMock:
    return AsyncMock(side_effect=list(errors))


def _status(code: int) -> Exception:
    with pytest.raises((CloudASRAuthError, CloudASRQuotaError, CloudASRTranscriptionError)) as got:
        raise_for_cloud_status("openai", code, "")
    return got.value


class TestTheHelper:
    async def test_no_policy_is_exactly_one_attempt(self) -> None:
        call = _failing(_status(503))
        with pytest.raises(CloudASRTranscriptionError):
            await with_inference_retry(call, None)
        assert call.await_count == 1

    async def test_a_transient_failure_is_retried_until_the_count(self) -> None:
        call = _failing(_status(503), _status(429), _status(500))
        with pytest.raises(CloudASRTranscriptionError):
            await with_inference_retry(call, (2, 60.0))
        assert call.await_count == 3

    async def test_success_returns_the_answer(self) -> None:
        call = AsyncMock(side_effect=[_status(503), {"text": "ok"}])
        assert await with_inference_retry(call, (2, 60.0)) == {"text": "ok"}

    @pytest.mark.parametrize("code", [400, 401, 403, 404, 422])
    async def test_a_deterministic_status_is_never_retried(self, code: int) -> None:
        call = _failing(_status(code), _status(code))
        with pytest.raises((CloudASRAuthError, CloudASRTranscriptionError)):
            await with_inference_retry(call, (3, 60.0))
        assert call.await_count == 1

    async def test_a_transport_failure_is_transient(self) -> None:
        with pytest.raises(CloudASRTranscriptionError) as got:
            raise_for_cloud_transport("openai", "ReadTimeout")
        call = _failing(got.value, got.value)
        with pytest.raises(CloudASRTranscriptionError):
            await with_inference_retry(call, (1, 60.0))
        assert call.await_count == 2

    async def test_an_untagged_error_is_final(self) -> None:
        """An egress refusal has no retry to earn: only a named-transient failure gets one."""
        call = _failing(CloudASRTranscriptionError("refused by the egress policy"))
        with pytest.raises(CloudASRTranscriptionError):
            await with_inference_retry(call, (3, 60.0))
        assert call.await_count == 1

    async def test_a_spent_budget_starts_no_new_attempt(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        clock = iter([0.0, 50.0])
        monkeypatch.setattr(cloud_asr, "time", SimpleNamespace(monotonic=lambda: next(clock)))
        call = _failing(_status(503), _status(503))
        with pytest.raises(CloudASRTranscriptionError):
            await with_inference_retry(call, (3, 10.0))
        assert call.await_count == 1


def _loaded(config: Any) -> Any:
    return MagicMock(model=config)


def _rest(provider: str) -> CloudRestConfig:
    return CloudRestConfig(
        provider=provider,
        api_key=SecretStr("k"),
        base_url="https://api.example.com/v1",
        model_name="m",
        extra={"funding": "platform"},
    )


class TestTheLiveCallables:
    @pytest.mark.parametrize(
        ("maker", "module", "fn", "provider"),
        [
            ("_make_openai_callable", "stt.streaming.openai_asr", "openai_recognize_utterance", "openai"),
            ("_make_sarvam_callable", "stt.streaming.sarvam_asr", "sarvam_recognize_utterance", "sarvam"),
        ],
    )
    async def test_the_live_lane_retries_a_cloud_engine(
        self, monkeypatch: pytest.MonkeyPatch, maker: str, module: str, fn: str, provider: str
    ) -> None:
        import importlib

        adapter = AsyncMock(side_effect=[_status(503), {"text": "ok"}])
        monkeypatch.setattr(importlib.import_module(module), fn, adapter)
        make = getattr(SessionManager, maker)
        run = make(
            MagicMock(), _loaded(_rest(provider)), InferenceConfig(language="en", retry_live=(1, 8.0))
        )
        assert await run(SAMPLES, SR) == {"text": "ok"}
        assert adapter.await_count == 2


def _vllm_config() -> Any:
    return vllm_asr.VllmAsrConfig(
        base_url="http://vllm:8000/v1", model_slug="whisper", timeout_s=5.0, max_concurrent=None
    )


class TestVllmTakesTheSetting:
    @pytest.fixture
    def answers(self, monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(429)

        monkeypatch.setattr(vllm_asr.asyncio, "sleep", AsyncMock())
        monkeypatch.setattr(
            vllm_asr,
            "_http_client",
            lambda timeout: httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        )
        return seen

    async def _call(self, **over: Any) -> None:
        with pytest.raises(CloudASRQuotaError):
            await vllm_asr.vllm_recognize_utterance(
                _vllm_config(),
                SAMPLES,
                SR,
                language="en",
                prompt=None,
                tenant_id="t",
                request_id=None,
                service_token="s",
                **over,
            )

    async def test_the_count_comes_from_the_lane(self, answers: list[httpx.Request]) -> None:
        await self._call(retry=(0, 60.0))
        assert len(answers) == 1

    async def test_it_can_ask_for_more_than_the_module_default(
        self, answers: list[httpx.Request]
    ) -> None:
        await self._call(retry=(4, 60.0))
        assert len(answers) == 5

    async def test_no_lane_keeps_the_module_default(self, answers: list[httpx.Request]) -> None:
        await self._call()
        assert len(answers) == vllm_asr._MAX_RETRIES + 1

    async def test_a_spent_budget_starts_no_new_attempt(
        self, answers: list[httpx.Request], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        clock = iter([0.0, 500.0])
        monkeypatch.setattr(vllm_asr, "time", SimpleNamespace(monotonic=lambda: next(clock)))
        await self._call(retry=(4, 1.0))
        assert len(answers) == 1
