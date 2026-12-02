"""TASK-1184 W8 lane D integration — startup gives the vLLM ASR client the live-worker counter.

Lane D's ``vllm_asr`` divides the per-pod in-flight cap by the number of live STT workers, read
from ``{stt:admission}:workers``. It does so only once ``configure_live_worker_counter`` has been
called with a counter built on the streaming Redis client (loop-bound, so it is built where that
client is). The call is guarded: before lane D lands the module has no such function.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from stt.streaming import _runtime


@pytest.fixture
def _fake_startup(monkeypatch: pytest.MonkeyPatch) -> Any:
    class _FakeManager:
        def __init__(self, *, redis: Any, profile: Any, worker_id: str) -> None:
            self.redis = redis

        async def start(self) -> None:
            return None

    profile = MagicMock(max_concurrent_streams=4, asr_device="cpu")
    monkeypatch.setattr(_runtime, "SessionManager", _FakeManager)
    monkeypatch.setattr("stt.streaming.execution_profile.detect_execution_profile", lambda: profile)
    monkeypatch.setattr(
        "stt.core.runtime_limits.resolve_streaming_max_concurrent", AsyncMock(return_value=0)
    )
    client = MagicMock(name="streaming-redis", connection_pool=None)
    monkeypatch.setattr(_runtime, "_redis_client", client)
    return client


async def test_startup_wires_the_live_worker_counter(
    monkeypatch: pytest.MonkeyPatch, _fake_startup: Any
) -> None:
    from stt.streaming import vllm_asr

    configured: list[Any] = []
    built_on: list[Any] = []

    def _counter(redis: Any) -> str:
        built_on.append(redis)
        return "counter"

    monkeypatch.setattr(vllm_asr, "redis_live_worker_counter", _counter, raising=False)
    monkeypatch.setattr(vllm_asr, "configure_live_worker_counter", configured.append, raising=False)

    await _runtime._build_session_manager()

    assert built_on == [_fake_startup]
    assert configured == ["counter"]


async def test_startup_without_lane_d_still_starts(
    monkeypatch: pytest.MonkeyPatch, _fake_startup: Any
) -> None:
    from stt.streaming import vllm_asr

    monkeypatch.delattr(vllm_asr, "configure_live_worker_counter", raising=False)
    mgr = await _runtime._build_session_manager()
    assert mgr is not None
