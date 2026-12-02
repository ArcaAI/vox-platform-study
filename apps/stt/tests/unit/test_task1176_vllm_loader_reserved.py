"""TASK-1176 lane C — ``reserved_for_finals`` on the `vllm` connection entry.

Read next to ``max_concurrent`` from the gateway-injected ``provider_overrides``
entry. An integer >= 0 is kept; anything else (negative, bool, float, string) is 0.
Absent is 0, which with ``max_concurrent`` unset is today's behaviour.
"""

from __future__ import annotations

from typing import Any

import pytest

from stt.models.vllm_loader import VllmLoader
from stt.pipeline.dto import (
    AiModelConfig,
    AiModelDownloadStatus,
    AiModelFormat,
    AiModelSource,
    ModelTaskType,
)

SLUG = "arcaai-whisper-large-ml-en-vllm"


def _model() -> AiModelConfig:
    return AiModelConfig(
        id=f"agent-model:{SLUG}",
        tenant_id="00000000-0000-0000-0000-000000000000",
        slug=SLUG,
        name=SLUG,
        description=None,
        task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
        source=AiModelSource.HUGGINGFACE,
        source_uri="hf:arcaai/whisper-large-ml-en",
        source_revision=None,
        format=AiModelFormat.SAFETENSOR,
        memory_size_mb=None,
        compute_type="float16",
        download_status=AiModelDownloadStatus.DOWNLOADED,
        local_path="/mnt/models-bucket/hf",
        downloaded_at=None,
        file_size_mb=None,
        checksum=None,
        tags=[],
        library_name="vllm",
    )


async def _load(**entry: Any) -> Any:
    overrides = {"vllm": {"base_url": "http://hope-vllm-asr:8867/v1", **entry}}
    loaded = await VllmLoader().load(_model(), overrides)
    return loaded.model


async def test_absent_reserved_for_finals_is_zero() -> None:
    config = await _load(max_concurrent=4)
    assert config.reserved_for_finals == 0


async def test_an_integer_reserved_for_finals_is_kept() -> None:
    config = await _load(max_concurrent=4, reserved_for_finals=1)
    assert config.max_concurrent == 4
    assert config.reserved_for_finals == 1


@pytest.mark.parametrize("raw", [-1, True, False, 1.5, 2.0, "1", None, [1], {"n": 1}])
async def test_an_invalid_reserved_for_finals_is_zero(raw: Any) -> None:
    config = await _load(max_concurrent=4, reserved_for_finals=raw)
    assert config.reserved_for_finals == 0


async def test_reserved_without_max_concurrent_is_kept_against_the_process_bound() -> None:
    # TASK-1184 W4 (F-15) — no declared cap is no longer unbounded: the process's governed
    # capacity bounds the pool, and the reservation applies against it (clamped at use).
    config = await _load(reserved_for_finals=3)
    assert isinstance(config.max_concurrent, int) and config.max_concurrent >= 1
    assert config.reserved_for_finals == 3


async def test_reserved_at_or_above_max_concurrent_is_kept_raw_and_clamped_at_use() -> None:
    from stt.models.vllm_loader import effective_reserved_for_finals

    config = await _load(max_concurrent=2, reserved_for_finals=9)
    assert config.reserved_for_finals == 9
    assert effective_reserved_for_finals(config.max_concurrent, config.reserved_for_finals) == 1


@pytest.mark.parametrize("raw", [0.5, 0, -1, True, False, "4", 0.99])
async def test_a_max_concurrent_that_would_be_below_one_slot_falls_to_the_process_bound(
    raw: Any,
) -> None:
    # `int(0.5)` is 0: a Semaphore(0) would make every final wait forever. TASK-1184 W4
    # (F-15): it counts as undeclared, and the process bound applies, never "unbounded".
    config = await _load(max_concurrent=raw)
    assert isinstance(config.max_concurrent, int) and config.max_concurrent >= 1


@pytest.mark.parametrize(("raw", "expected"), [(4, 4), (4.0, 4), (1, 1), (2.7, 2)])
async def test_a_max_concurrent_of_one_slot_or_more_is_kept(raw: Any, expected: int) -> None:
    config = await _load(max_concurrent=raw)
    assert config.max_concurrent == expected
