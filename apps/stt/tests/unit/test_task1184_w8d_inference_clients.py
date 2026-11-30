"""TASK-1184 W8 lane D: inference-client scale-out (test 13).

* a transport error (connect/reset: a pod died) is retried within ``inference.retry.*``;
* the per-base_url in-flight cap is divided by the live STT workers (admission ZSET),
  minimum 1, cached, and never blocks a request on Redis.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import numpy as np
import pytest
from pydantic import SecretStr

from stt.core.config.settings import get_settings
from stt.core.exceptions import CloudASRTranscriptionError
from stt.models.openai_compatible_loader import OpenAICompatibleAsrConfig
from stt.models.vllm_loader import VllmAsrConfig
from stt.streaming import openai_compatible_asr as oc_mod
from stt.streaming import vllm_asr
from stt.streaming.openai_compatible_asr import openai_compatible_recognize_utterance
from stt.streaming.vllm_asr import vllm_recognize_utterance

SR = 16_000
SAMPLES = np.zeros(SR // 4, dtype=np.float32)
OK = {"text": "hello", "language": "en", "x_hope": {}}


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setattr(get_settings(), "internal_access_token", SecretStr("svc-token"))
    vllm_asr.configure_live_worker_counter(None)
    yield
    vllm_asr.configure_live_worker_counter(None)


def _vllm_call(config: VllmAsrConfig, **over: Any) -> Any:
    return vllm_recognize_utterance(
        config,
        SAMPLES,
        SR,
        language="en",
        prompt=None,
        tenant_id="t1",
        request_id=None,
        service_token="svc-token",
        **over,
    )


def _install_vllm(monkeypatch: pytest.MonkeyPatch, handler: Any) -> None:
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        vllm_asr,
        "_http_client",
        lambda timeout_s: httpx.AsyncClient(transport=transport, timeout=timeout_s),
    )


def _cfg(base: str, cap: int | None = None, **over: Any) -> VllmAsrConfig:
    return VllmAsrConfig(base_url=base, model_slug="m", max_concurrent=cap, timeout_s=5, **over)


async def test_vllm_transport_error_is_retried_to_a_second_attempt(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ConnectError("pod died", request=request)
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    monkeypatch.setattr(vllm_asr, "_DEFAULT_RETRY_AFTER_S", 0.0)
    result = await _vllm_call(_cfg("http://tr1.test/v1"), retry=(2, 30.0))
    assert result["text"] == "hello"
    assert len(calls) == 2


async def test_vllm_transport_error_past_the_budget_still_fails_typed(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ReadError("reset", request=request)

    _install_vllm(monkeypatch, handler)
    monkeypatch.setattr(vllm_asr, "_DEFAULT_RETRY_AFTER_S", 0.0)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://tr2.test/v1"), retry=(1, 30.0))
    assert len(calls) == 2


async def test_openai_compatible_transport_error_is_retried(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(200, json={"text": "hi"})

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        oc_mod, "_http_client", lambda config: httpx.AsyncClient(transport=transport)
    )
    monkeypatch.setattr(oc_mod, "_DEFAULT_RETRY_AFTER_S", 0.0)
    config = OpenAICompatibleAsrConfig(
        base_url="https://gpu.example.com/v1",
        model_name="w",
        api_key=SecretStr("k"),
        timeout_s=5.0,
        max_concurrent=None,
        allowed_private_hosts=(),
        connection_id="c",
    )
    result = await openai_compatible_recognize_utterance(
        config, SAMPLES, SR, language="en", prompt=None, retry=(2, 30.0)
    )
    assert result["text"] == "hi"
    assert len(calls) == 2


class _Gauge:
    def __init__(self) -> None:
        self.now = 0
        self.peak = 0


async def _burst(monkeypatch, config: VllmAsrConfig, n: int = 12) -> int:
    gauge = _Gauge()

    async def handler(request: httpx.Request) -> httpx.Response:
        gauge.now += 1
        gauge.peak = max(gauge.peak, gauge.now)
        await asyncio.sleep(0.02)
        gauge.now -= 1
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    await asyncio.gather(*[_vllm_call(config) for _ in range(n)])
    return gauge.peak


async def test_cap_is_divided_by_live_workers(monkeypatch) -> None:
    async def four() -> int:
        return 4

    vllm_asr.configure_live_worker_counter(four)
    await vllm_asr.refresh_live_worker_count()
    assert await _burst(monkeypatch, _cfg("http://div.test/v1", 8)) == 2


async def test_divided_cap_never_drops_below_one(monkeypatch) -> None:
    async def many() -> int:
        return 100

    vllm_asr.configure_live_worker_counter(many)
    await vllm_asr.refresh_live_worker_count()
    assert await _burst(monkeypatch, _cfg("http://min.test/v1", 8)) == 1


async def test_without_a_counter_the_cap_is_unchanged(monkeypatch) -> None:
    assert await _burst(monkeypatch, _cfg("http://plain.test/v1", 4)) == 4


async def test_a_hung_redis_never_blocks_a_request(monkeypatch) -> None:
    async def hang() -> int:
        await asyncio.sleep(3600)
        return 1

    vllm_asr.configure_live_worker_counter(hang)
    peak = await asyncio.wait_for(_burst(monkeypatch, _cfg("http://hang.test/v1", 4)), timeout=2)
    assert peak == 4


async def test_a_per_process_cap_is_not_divided(monkeypatch) -> None:
    async def four() -> int:
        return 4

    vllm_asr.configure_live_worker_counter(four)
    await vllm_asr.refresh_live_worker_count()
    config = _cfg("http://pp.test/v1", 8, per_process_cap=True)
    assert await _burst(monkeypatch, config) == 8


async def test_redis_counter_counts_workers_whose_heartbeat_is_in_the_future() -> None:
    class FakeRedis:
        def __init__(self) -> None:
            self.args: tuple[Any, ...] = ()

        async def zcount(self, *args: Any) -> int:
            self.args = args
            return 3

    redis = FakeRedis()
    counter = vllm_asr.redis_live_worker_counter(redis, clock=lambda: 100.0)
    assert await counter() == 3
    assert redis.args == ("{stt:admission}:workers", "(100000", "+inf")


# --- TASK-1184 W8 D2: a lost GPU node (E-7) -------------------------------------------------


async def test_vllm_connect_failure_gets_one_free_retry_without_a_budget(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ConnectTimeout("node gone", request=request)
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    result = await _vllm_call(_cfg("http://cf1.test/v1"), retry=None)
    assert result["text"] == "hello"
    assert len(calls) == 2


async def test_vllm_connect_failures_past_the_free_retries_fail_typed(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ConnectError("refused", request=request)

    _install_vllm(monkeypatch, handler)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://cf2.test/v1"), retry=None)
    assert len(calls) == 1 + vllm_asr.MAX_CONNECT_RETRIES


async def test_vllm_survives_repeated_connects_to_a_dead_pod(monkeypatch) -> None:
    """TASK-1184 OD-W7-33 (lab E-7 repeat): a retry goes back through the same Service, which
    still lists the dead pod for ~45 s, so ONE retry hit it again about half the time (53 lost
    utterances). Up to four free connect retries, each on a fresh connection."""
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) <= 4:
            raise httpx.ConnectTimeout("node gone", request=request)
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    result = await _vllm_call(_cfg("http://cf5.test/v1"), retry=None)
    assert result["text"] == "hello"
    assert vllm_asr.MAX_CONNECT_RETRIES == 4
    assert len(calls) == 5


async def test_vllm_final_read_timeout_gets_one_free_retry(monkeypatch) -> None:
    """OD-W7-33: a request in flight on a GPU that died ends in ReadTimeout; a final is retried
    once without a budget (transcription has no side effects). A partial is not."""
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ReadTimeout("gpu gone mid-request", request=request)
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    result = await _vllm_call(_cfg("http://cf6.test/v1"), retry=None, decode_kind="final")
    assert result["text"] == "hello"
    assert len(calls) == 2


async def test_vllm_partial_read_timeout_without_a_budget_still_fails_at_once(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ReadTimeout("slow", request=request)

    _install_vllm(monkeypatch, handler)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://cf3.test/v1"), retry=None, decode_kind="partial")
    assert len(calls) == 1


async def test_vllm_final_read_timeout_twice_fails_typed(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ReadTimeout("slow", request=request)

    _install_vllm(monkeypatch, handler)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://cf7.test/v1"), retry=None, decode_kind="final")
    assert len(calls) == 2


async def test_vllm_final_write_timeout_gets_the_same_free_retry(monkeypatch) -> None:
    """D3b (lab E-7 on 1757): an upload in flight on a pooled connection to a GPU that died ends
    in WriteTimeout — the same in-flight class as ReadTimeout — and was never retried (3 finals)."""
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.WriteTimeout("gpu gone mid-upload", request=request)
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    result = await _vllm_call(_cfg("http://cf8.test/v1"), retry=None, decode_kind="final")
    assert result["text"] == "hello"
    assert len(calls) == 2


async def test_vllm_final_in_flight_timeouts_share_one_free_retry(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.WriteTimeout("gpu gone mid-upload", request=request)
        raise httpx.ReadTimeout("slow", request=request)

    _install_vllm(monkeypatch, handler)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://cf9.test/v1"), retry=None, decode_kind="final")
    assert len(calls) == 2


async def test_vllm_partial_write_timeout_without_a_budget_still_fails_at_once(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.WriteTimeout("slow", request=request)

    _install_vllm(monkeypatch, handler)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://cf10.test/v1"), retry=None, decode_kind="partial")
    assert len(calls) == 1


async def test_vllm_connect_retry_is_extra_to_the_budget(monkeypatch) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ConnectError("refused", request=request)

    _install_vllm(monkeypatch, handler)
    monkeypatch.setattr(vllm_asr, "_DEFAULT_RETRY_AFTER_S", 0.0)
    with pytest.raises(CloudASRTranscriptionError):
        await _vllm_call(_cfg("http://cf4.test/v1"), retry=(1, 30.0))
    # first + the free connect retries (OD-W7-33: four, was one) + the budget's one retry
    assert len(calls) == 1 + vllm_asr.MAX_CONNECT_RETRIES + 1


async def test_vllm_client_splits_connect_from_read_timeout() -> None:
    client = vllm_asr._http_client(30.0)
    try:
        assert client.timeout.connect == 2.0
        assert client.timeout.read == 30.0
        assert client.timeout.write == 30.0
        assert client.timeout.pool == 30.0
    finally:
        await client.aclose()
    small = vllm_asr._http_client(1.0)
    try:
        assert small.timeout.connect == 1.0
    finally:
        await small.aclose()


def _oc_config(connection_id: str, timeout_s: float = 5.0) -> OpenAICompatibleAsrConfig:
    return OpenAICompatibleAsrConfig(
        base_url="https://gpu.example.com/v1",
        model_name="w",
        api_key=SecretStr("k"),
        timeout_s=timeout_s,
        max_concurrent=None,
        allowed_private_hosts=(),
        connection_id=connection_id,
    )


async def test_openai_compatible_client_splits_connect_from_read_timeout() -> None:
    client = oc_mod._http_client(_oc_config("split-timeout", 30.0))
    try:
        assert client.timeout.connect == 2.0
        assert client.timeout.read == 30.0
    finally:
        await client.aclose()


async def test_openai_compatible_connect_failure_gets_one_free_retry_without_a_budget(
    monkeypatch,
) -> None:
    calls: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ConnectTimeout("node gone", request=request)
        return httpx.Response(200, json={"text": "hi"})

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        oc_mod, "_http_client", lambda config: httpx.AsyncClient(transport=transport)
    )
    result = await openai_compatible_recognize_utterance(
        _oc_config("c-free"), SAMPLES, SR, language="en", prompt=None, retry=(0, 30.0)
    )
    assert result["text"] == "hi"
    assert len(calls) == 2


async def test_cap_change_never_lets_more_than_the_new_cap_through(monkeypatch) -> None:
    gate = asyncio.Event()
    gauge = _Gauge()

    async def handler(request: httpx.Request) -> httpx.Response:
        gauge.now += 1
        gauge.peak = max(gauge.peak, gauge.now)
        try:
            await gate.wait()
        finally:
            gauge.now -= 1
        return httpx.Response(200, json=OK)

    _install_vllm(monkeypatch, handler)
    base = "http://resize.test/v1"
    first = [asyncio.create_task(_vllm_call(_cfg(base, 4))) for _ in range(4)]
    await asyncio.sleep(0.05)
    assert gauge.now == 4
    # The connection's cap is edited down to 2 while 4 requests are still in flight.
    second = [asyncio.create_task(_vllm_call(_cfg(base, 2))) for _ in range(3)]
    await asyncio.sleep(0.05)
    assert gauge.now == 4  # none of the new ones may start above the new cap
    gate.set()
    await asyncio.gather(*first, *second)
    assert gauge.peak == 4
