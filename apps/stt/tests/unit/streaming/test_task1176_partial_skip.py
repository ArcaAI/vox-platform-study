"""TASK-1176 lane C — a skipped partial is not a failure (contract C), end to end.

Drives the REAL vLLM streaming callable (``SessionManager._make_vllm_callable``) through
the REAL ``StreamingInferenceWorker`` and the REAL partial dispatch
(``SessionManager._fire_partial``), over a mocked wire, with a per-pool bound of one
slot that a final already holds. The partial must be skipped quietly: no request, no
retry, no raise, no published result, no log above debug — and the next partial, once a
slot is free, goes out as normal. (That a skip never arms the engine switch is shown by
classification in ``test_task1176_vllm_finals_first.py``: partials never feed the
controller, so asserting on its counter here would prove nothing.)

Also pins how the decode kind travels: the worker marks the call, the adapter puts it
on the wire, and no other engine's callable sees a new argument.
"""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import numpy as np
import pytest
from prometheus_client import REGISTRY
from pydantic import SecretStr
from test_session_manager_start_on import _make_manager  # noqa: E402

from stt.core.config.settings import get_settings
from stt.models.base_loader import LoadedModel
from stt.models.vllm_loader import VllmAsrConfig
from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.streaming import inference as inference_module
from stt.streaming import session_manager as session_manager_module
from stt.streaming import vllm_asr
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance
from stt.streaming.session_manager import SessionManager

pytestmark = pytest.mark.asyncio

SR = 16_000
OK = {"text": "fever since two days", "language": "ml", "x_hope": {}}


def _utterance(index: int, *, is_final: bool) -> AudioUtterance:
    return AudioUtterance(
        samples=np.full(SR, 0.05, dtype=np.float32),
        sample_rate=SR,
        start_time=float(index),
        end_time=float(index) + 1.0,
        utterance_index=index,
        is_final=is_final,
    )


class Held:
    def __init__(self) -> None:
        self.gates: list[asyncio.Event] = []
        self.hold = True

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.hold:
            gate = asyncio.Event()
            self.gates.append(gate)
            await gate.wait()
        return httpx.Response(200, json=OK)

    def release(self) -> None:
        self.hold = False
        for gate in self.gates:
            gate.set()


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(get_settings(), "internal_access_token", SecretStr("svc-token"))

    def install(handler: Any) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        async def recording(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            result = handler(request)
            if asyncio.iscoroutine(result):
                result = await result
            return result

        transport = httpx.MockTransport(recording)
        monkeypatch.setattr(
            vllm_asr,
            "_http_client",
            lambda timeout_s: httpx.AsyncClient(transport=transport, timeout=timeout_s),
        )
        return seen

    return install


class _RecordingLogger:
    def __init__(self) -> None:
        self.events: list[tuple[str, str]] = []

    def __getattr__(self, level: str) -> Any:
        def record(event: str, *_args: Any, **_fields: Any) -> None:
            self.events.append((level, event))

        return record


def _vllm_config(base_url: str, max_concurrent: int | None) -> VllmAsrConfig:
    return VllmAsrConfig(
        base_url=base_url,
        model_slug="ml-en-vllm",
        max_concurrent=max_concurrent,
        timeout_s=5.0,
    )


def _vllm_callable(mgr: Any, config: VllmAsrConfig) -> Any:
    loaded = LoadedModel(
        model_id="m",
        model_slug="ml-en-vllm",
        model=config,
        format=AiModelFormat.VLLM,
        device="remote",
    )
    return SessionManager._make_vllm_callable(
        mgr, loaded, InferenceConfig(language="ml"), tenant_id="t1"
    )


async def _settle(rounds: int = 30) -> None:
    for _ in range(rounds):
        await asyncio.sleep(0)


# ---------------------------------------------------------------------------
# How the decode kind travels
# ---------------------------------------------------------------------------


async def test_the_worker_marks_a_partial_partial_and_a_final_final_on_the_wire(wire) -> None:
    seen = wire(lambda r: httpx.Response(200, json=OK))
    mgr = _make_manager()
    worker = StreamingInferenceWorker(
        asr_pipeline=_vllm_callable(mgr, _vllm_config("http://kind1176.test/v1", None)),
        active_pipeline_id="primary-pipe",
    )

    await worker.process_partial("s1", _utterance(0, is_final=False))
    await worker.process_utterance("s1", _utterance(0, is_final=True))

    assert [r.headers["X-Hope-Decode-Kind"] for r in seen] == ["partial", "final"]
    # The mark does not leak out of the call into the caller's context.
    assert vllm_asr.current_decode_kind() == "final"


async def test_another_engines_callable_is_called_exactly_as_before() -> None:
    received: list[dict[str, Any]] = []

    def any_engine(samples: np.ndarray, sample_rate: int, **kwargs: Any) -> dict[str, Any]:
        received.append(kwargs)
        return {"text": "x"}

    def plain_engine(samples: np.ndarray, sample_rate: int) -> dict[str, Any]:
        return {"text": "y"}

    await StreamingInferenceWorker(asr_pipeline=any_engine).process_partial(
        "s1", _utterance(0, is_final=False)
    )
    result = await StreamingInferenceWorker(asr_pipeline=plain_engine).process_partial(
        "s1", _utterance(0, is_final=False)
    )

    assert received == [{"prompt": None, "pass_kind": "partial"}]
    assert result.text == "y"


# ---------------------------------------------------------------------------
# Contract C — a skipped partial is not a failure
# ---------------------------------------------------------------------------


async def test_a_skipped_partial_is_quiet_and_publishes_nothing(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    held = Held()
    seen = wire(held)
    recorders = {name: _RecordingLogger() for name in ("adapter", "worker", "manager")}
    monkeypatch.setattr(vllm_asr, "logger", recorders["adapter"])
    monkeypatch.setattr(inference_module, "logger", recorders["worker"])
    monkeypatch.setattr(session_manager_module, "logger", recorders["manager"])

    mgr = _make_manager()

    config = _vllm_config("http://skip1176.test/v1", 1)
    worker = StreamingInferenceWorker(
        asr_pipeline=_vllm_callable(mgr, config), active_pipeline_id="primary-pipe"
    )
    mgr._partial_tasks = {}
    mgr._final_published_gates = {}
    publisher = MagicMock()
    publisher.publish = AsyncMock()
    skipped_before = (
        REGISTRY.get_sample_value(
            "stt_streaming_partials_skipped_total", {"pool": "skip1176", "reason": "no_slot"}
        )
        or 0.0
    )

    # A final holds the pool's only slot.
    busy_final = asyncio.create_task(worker.process_utterance("s1", _utterance(0, is_final=True)))
    await _settle()
    assert len(seen) == 1
    for recorder in recorders.values():
        recorder.events.clear()  # only what the skipped tick logs is under test

    # The partial tick, through the real dispatch.
    SessionManager._fire_partial(mgr, "s1", _utterance(1, is_final=False), worker, publisher)
    await asyncio.wait_for(mgr._partial_tasks["s1"], timeout=2.0)

    assert len(seen) == 1  # not sent on this attempt, not queued, no retry
    publisher.publish.assert_not_awaited()  # nothing reached the client
    # No engine-switch assertion here: partials never feed the controller, so one
    # would hold with or without the fix. The real guards are the wire count above,
    # the unpublished result, the log levels below, and — for the switch rule — the
    # classification test `test_a_skip_is_not_a_cloud_asr_error_...` (PartialSkipped is
    # not a SWITCHABLE_ASR_ERRORS member and `_classify` returns "ignore").
    skipped_after = REGISTRY.get_sample_value(
        "stt_streaming_partials_skipped_total", {"pool": "skip1176", "reason": "no_slot"}
    )
    assert skipped_after == skipped_before + 1
    for name, recorder in recorders.items():
        loud = [(lvl, ev) for lvl, ev in recorder.events if lvl != "debug"]
        assert loud == [], f"{name} logged above debug: {loud}"

    # The pool frees; the next tick goes out as normal and publishes.
    held.release()
    await busy_final
    SessionManager._fire_partial(mgr, "s1", _utterance(1, is_final=False), worker, publisher)
    await asyncio.wait_for(mgr._partial_tasks["s1"], timeout=2.0)
    assert [r.headers["X-Hope-Decode-Kind"] for r in seen] == ["final", "partial"]
    publisher.publish.assert_awaited_once()


async def test_process_partial_returns_an_empty_result_on_a_skip_without_raising(wire) -> None:
    held = Held()
    wire(held)
    mgr = _make_manager()
    config = _vllm_config("http://skip1176b.test/v1", 1)
    worker = StreamingInferenceWorker(
        asr_pipeline=_vllm_callable(mgr, config), active_pipeline_id="primary-pipe"
    )
    worker.last_partial_raw_text = "the previous hypothesis"

    blocker = asyncio.create_task(
        vllm_asr.vllm_recognize_utterance(
            config,
            np.zeros(SR, dtype=np.float32),
            SR,
            language="ml",
            prompt=None,
            tenant_id="t1",
            request_id=None,
            service_token="",
        )
    )
    await _settle()

    result = await asyncio.wait_for(
        worker.process_partial("s1", _utterance(3, is_final=False)), timeout=2.0
    )

    assert result.is_final is False
    assert result.text == ""
    assert result.utterance_index == 3
    # A skip is not a decode: the commit policy's raw text is left as it was.
    assert worker.last_partial_raw_text == "the previous hypothesis"
    held.release()
    await blocker


# ---------------------------------------------------------------------------
# A skip is not a decode: no inference-latency sample
# ---------------------------------------------------------------------------


def _latency_count(model: str) -> float:
    return (
        REGISTRY.get_sample_value(
            "model_inference_latency_seconds_count", {"service": "stt", "model": model}
        )
        or 0.0
    )


def _running(model: str) -> float:
    return (
        REGISTRY.get_sample_value("model_running_instances", {"service": "stt", "model": model})
        or 0.0
    )


async def test_a_skipped_partial_adds_no_inference_latency_sample(wire) -> None:
    held = Held()
    mode = {"answer": "hold"}

    async def handler(request: httpx.Request) -> httpx.Response:
        if mode["answer"] == "error":
            return httpx.Response(400, json={"error": {"code": "unsupported_audio"}})
        return await held(request)

    wire(handler)
    mgr = _make_manager()
    config = _vllm_config("http://latency1176.test/v1", 1)
    model = "latency1176-pipe"
    worker = StreamingInferenceWorker(
        asr_pipeline=_vllm_callable(mgr, config), active_pipeline_id=model
    )
    count_before, running_before = _latency_count(model), _running(model)

    # The pool's only slot is held, so the partial is skipped: no sample.
    blocker = asyncio.create_task(
        vllm_asr.vllm_recognize_utterance(
            config,
            np.zeros(SR, dtype=np.float32),
            SR,
            language="ml",
            prompt=None,
            tenant_id="t1",
            request_id=None,
            service_token="",
        )
    )
    await _settle()
    result = await asyncio.wait_for(
        worker.process_partial("s1", _utterance(4, is_final=False)), timeout=2.0
    )
    assert result.text == ""
    assert _latency_count(model) == count_before
    assert _running(model) == running_before

    # A partial that is decoded adds exactly one sample, as today.
    held.release()
    await blocker
    await asyncio.wait_for(worker.process_partial("s1", _utterance(5, is_final=False)), timeout=2.0)
    assert _latency_count(model) == count_before + 1
    assert _running(model) == running_before

    # An ordinary engine failure still adds one sample, as today.
    mode["answer"] = "error"
    await asyncio.wait_for(worker.process_partial("s1", _utterance(6, is_final=False)), timeout=2.0)
    assert _latency_count(model) == count_before + 2
    assert _running(model) == running_before
