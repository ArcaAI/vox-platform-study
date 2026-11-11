"""TASK-1176 lane C2 (RV-12 / F-1) — the vLLM adapter sends the agent's temperature.

Before: the form field ``temperature`` was always ``"0"``, so an agent's
``decoding.temperature`` never reached a route that accepts it. Now:

* ``vllm_recognize_utterance`` / ``vllm_recognize_windows`` take ``temperature``
  (default 0.0, today's behaviour), clamped to the route's accepted range [0, 1];
* the streaming callable and the batch path pass the resolved spec's value — the BASE rung
  of ``InferenceConfig.temperature`` (``spec.py`` sends ``[value]``; the dataclass default
  ladder starts at 0.0, so a spec without one still sends ``0``);
* other engines are not touched.
"""

from __future__ import annotations

import email
import email.policy
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import numpy as np
import pytest

from stt.models.base_loader import LoadedModel
from stt.models.vllm_loader import VllmAsrConfig
from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.streaming import vllm_asr
from stt.streaming.session_manager import SessionManager
from stt.streaming.vllm_asr import vllm_recognize_utterance, vllm_recognize_windows
from stt.transcription.batch_service import BatchTranscriptionService

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)
OK = {"text": "x", "language": "ml", "x_hope": {}}
_KW: dict[str, Any] = {
    "language": "ml",
    "prompt": None,
    "tenant_id": "tenant-a",
    "request_id": None,
    "service_token": "svc-token",
}


def _config() -> VllmAsrConfig:
    return VllmAsrConfig(
        base_url="http://vllm.test/v1", model_slug="ml-en-vllm", max_concurrent=None, timeout_s=5.0
    )


def _loaded() -> LoadedModel:
    return LoadedModel(
        model_id="m",
        model_slug="ml-en-vllm",
        model=_config(),
        format=AiModelFormat.VLLM,
        device="remote",
    )


def _form(request: httpx.Request) -> dict[str, str]:
    raw = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode() + request.content
    msg = email.message_from_bytes(raw, policy=email.policy.HTTP)
    return {
        str(part.get_param("name", header="content-disposition")): part.get_content()
        for part in msg.iter_parts()
        if part.get_filename() is None
    }


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch):
    seen: list[httpx.Request] = []

    async def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=OK)

    transport = httpx.MockTransport(recording)
    monkeypatch.setattr(
        vllm_asr,
        "_http_client",
        lambda timeout_s: httpx.AsyncClient(transport=transport, timeout=timeout_s),
    )
    return seen


@pytest.mark.parametrize(
    ("temperature", "sent"),
    [
        (0.3, "0.3"),
        (0.0, "0"),
        (1.0, "1"),
        (1.7, "1"),
        (-0.5, "0"),
        (float("nan"), "0"),
        (float("inf"), "1"),
        (float("-inf"), "0"),
    ],
)
async def test_the_utterance_sends_the_clamped_temperature(wire, temperature, sent) -> None:
    await vllm_recognize_utterance(_config(), SAMPLES, SR, temperature=temperature, **_KW)
    assert _form(wire[0])["temperature"] == sent


async def test_absent_the_temperature_is_zero_as_before(wire) -> None:
    await vllm_recognize_utterance(_config(), SAMPLES, SR, **_KW)
    assert _form(wire[0])["temperature"] == "0"


async def test_every_window_carries_the_temperature(wire) -> None:
    audio = np.random.default_rng(0).normal(0, 0.1, 20 * SR).astype(np.float32)
    await vllm_recognize_windows(_config(), audio, SR, window_s=7.0, temperature=0.25, **_KW)
    assert len(wire) >= 3
    assert {_form(r)["temperature"] for r in wire} == {"0.25"}


def _manager() -> MagicMock:
    return MagicMock(spec=SessionManager)


@pytest.mark.parametrize(
    ("config", "sent"),
    [
        (InferenceConfig(language="ml", temperature=[0.3]), "0.3"),
        (InferenceConfig(language="ml"), "0"),  # no spec value: the default ladder's 0.0
        (InferenceConfig(language="ml", temperature=[1.7]), "1"),
    ],
)
async def test_the_streaming_callable_sends_the_specs_temperature(wire, config, sent) -> None:
    run = SessionManager._make_vllm_callable(_manager(), _loaded(), config, tenant_id="tenant-a")
    await run(SAMPLES, SR)
    assert _form(wire[0])["temperature"] == sent


async def test_the_batch_path_sends_the_specs_temperature(wire) -> None:
    service = BatchTranscriptionService.__new__(BatchTranscriptionService)
    await service._run_vllm_inference(
        SAMPLES,
        SR,
        _loaded(),
        InferenceConfig(language="ml", temperature=[0.4]),
        tenant_id="tenant-c",
    )
    assert _form(wire[0])["temperature"] == "0.4"


async def test_the_openai_compatible_callable_is_not_given_a_temperature(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from stt.streaming import openai_compatible_asr

    recognize = AsyncMock(return_value={"text": ""})
    monkeypatch.setattr(openai_compatible_asr, "openai_compatible_recognize_windows", recognize)
    run = SessionManager._make_openai_compatible_callable(
        _manager(), _loaded(), InferenceConfig(language="ml", temperature=[0.3])
    )
    await run(SAMPLES, SR)
    assert "temperature" not in recognize.await_args.kwargs
