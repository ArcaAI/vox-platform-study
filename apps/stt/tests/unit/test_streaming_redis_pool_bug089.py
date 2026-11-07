"""BUG-089: the streaming Redis pool must fit the sessions this pod admits.

Every session parks two blocking readers on the one shared client (audio XREADGROUP and
control XREAD). redis-py 8 defaults that pool to 100 connections and raises when it is
full, so the pod failed near 50 sessions while admitting up to 100.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
import redis.asyncio as aioredis

import stt.streaming._runtime as rt
from stt.streaming.execution_profile import ExecutionProfile, PlatformType


@pytest.fixture(autouse=True)
def _clean_runtime():
    rt.clear_runtime()
    yield
    rt.clear_runtime()


def _profile(max_streams: int) -> ExecutionProfile:
    return ExecutionProfile(
        platform=PlatformType.CPU,
        device_name="cpu-test",
        gpu_count=0,
        total_vram_gb=0,
        total_ram_gb=16,
        cpu_cores=4,
        asr_device="cpu",
        asr_compute_type="float32",
        asr_max_batch_size=2,
        asr_model_quantization="fp16",
        embedding_device="cpu",
        embedding_batch_size=2,
        preprocess_pool_size=2,
        max_concurrent_streams=max_streams,
        batch_scheduler_max_wait_ms=500,
        multi_gpu_strategy="none",
    )


async def _pool_limit(detected: int, served: int = 0) -> int:
    client = aioredis.from_url("redis://127.0.0.1:1", decode_responses=False)
    client.ping = AsyncMock()
    with (
        patch("stt.streaming._runtime.SessionManager", return_value=AsyncMock()),
        patch("redis.asyncio.from_url", return_value=client),
        patch(
            "stt.streaming.execution_profile.detect_execution_profile",
            return_value=_profile(detected),
        ),
        patch(
            "stt.core.runtime_limits.resolve_streaming_max_concurrent",
            AsyncMock(return_value=served),
        ),
    ):
        await rt.initialize_streaming()
    return client.connection_pool.max_connections


async def test_the_pool_holds_every_admitted_session_with_room_for_commands() -> None:
    assert await _pool_limit(100) > 100 * 2


async def test_a_small_capacity_never_lowers_the_client_default() -> None:
    default = aioredis.from_url("redis://127.0.0.1:1").connection_pool.max_connections

    assert await _pool_limit(5) == default


async def test_a_capacity_raised_by_the_control_plane_raises_the_pool() -> None:
    assert await _pool_limit(20, served=150) > 150 * 2
