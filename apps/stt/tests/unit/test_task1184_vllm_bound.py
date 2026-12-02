"""TASK-1184 W4 (F-15) — the vLLM client is never unbounded.

The connection's ``max_concurrent`` (the platform admin writes it from the serving
spec: ``maxNumSeqs x inflightFactor`` of the pool) stays the first source. When the
connection declares none, or one below a slot, the bound is this process's own
governed capacity: the streaming session capacity (execution profile or
``stt.streaming.maxConcurrent``) when the streaming runtime is up, else the batch
worker concurrency (``stt.workers.concurrency``). Never ``None``.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from stt.models.vllm_loader import VllmLoader
from tests.unit.test_task1021_vllm_loader import _config, _entry


async def _load(**entry_overrides: Any):
    entry = _entry()
    entry.pop("max_concurrent")
    entry.update(entry_overrides)
    loaded = await VllmLoader().load(_config(), provider_overrides={"vllm": entry})
    return loaded.model


async def test_a_declared_max_concurrent_still_wins():
    with patch(
        "stt.models.vllm_loader.get_execution_profile",
        return_value=SimpleNamespace(max_concurrent_streams=40),
    ):
        config = await _load(max_concurrent=8)
    assert config.max_concurrent == 8


async def test_no_declared_bound_falls_to_the_streaming_session_capacity():
    with patch(
        "stt.models.vllm_loader.get_execution_profile",
        return_value=SimpleNamespace(max_concurrent_streams=40),
    ):
        config = await _load()
    assert config.max_concurrent == 40


@pytest.mark.parametrize("raw", [0, 0.5, -1, "4", True])
async def test_an_unusable_declared_bound_is_never_unbounded(raw: Any):
    with patch(
        "stt.models.vllm_loader.get_execution_profile",
        return_value=SimpleNamespace(max_concurrent_streams=12),
    ):
        config = await _load(max_concurrent=raw)
    assert config.max_concurrent == 12


async def test_without_a_streaming_runtime_the_batch_worker_concurrency_bounds_it():
    with (
        patch("stt.models.vllm_loader.get_execution_profile", return_value=None),
        patch(
            "stt.models.vllm_loader.get_settings",
            return_value=SimpleNamespace(worker_threads=4),
        ),
    ):
        config = await _load()
    assert config.max_concurrent == 4
