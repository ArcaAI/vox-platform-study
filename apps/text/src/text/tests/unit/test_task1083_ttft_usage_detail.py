"""TASK-1083 — the server-measured time to first token reaches the usage block.

`streaming.py` has always MEASURED the first provider chunk (it feeds the TTFT histogram and
`GenerationStats`), but the `usage` block on the terminal frame carried only `total_ms`, so a
console could not show the server's own time-to-first-token. `ttft_ms` is omitted when nothing
measured it (a blocking call has no first token to wait for), exactly like `engine_ms`.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from text.models.stream import StreamChunk
from text.models.usage import build_usage_detail


def _appended_chunks(task_manager: Any) -> list[StreamChunk]:
    return [call.args[1] for call in task_manager.append_chunk.await_args_list]


@pytest.fixture
def mock_task_manager():
    tm = AsyncMock()
    state = MagicMock()
    state.task_id = "task-1083"
    tm.create_task = AsyncMock(return_value=state)
    tm.update_task = AsyncMock()
    tm.append_chunk = AsyncMock()
    tm.append_batch = AsyncMock()
    tm.is_cancel_requested = AsyncMock(return_value=False)
    return tm


def test_ttft_is_omitted_when_unmeasured() -> None:
    detail = build_usage_detail(
        task_id="t", request_id=None, provider="openai", model="m", prompt_tokens=1, completion_tokens=2
    ).model_dump(mode="json")
    assert "ttft_ms" not in detail


def test_ttft_is_serialized_when_measured() -> None:
    detail = build_usage_detail(
        task_id="t",
        request_id=None,
        provider="openai",
        model="m",
        prompt_tokens=1,
        completion_tokens=2,
        total_ms=900,
        ttft_ms=240,
    ).model_dump(mode="json")
    assert detail["ttft_ms"] == 240
    assert detail["total_ms"] == 900


@pytest.mark.asyncio
async def test_streaming_terminal_frame_and_task_carry_ttft(mock_task_manager) -> None:
    from text.api.endpoints.generate import _run_streaming_generation
    from text.models.requests import GenerateRequest

    async def _stream(_request):  # type: ignore[no-untyped-def]
        yield StreamChunk(type="chunk", content="hi")
        yield StreamChunk(type="usage", data={"prompt_tokens": 4, "predicted_tokens": 9, "total_tokens": 13})
        yield StreamChunk(type="done", data={"finish_reason": "stop"})

    provider = AsyncMock()
    provider.generate_stream = _stream

    await _run_streaming_generation(
        mock_task_manager,
        provider,
        "task-ttft",
        GenerateRequest(prompt="p", provider="openai", model="gpt-5", stream=True),
        provider_name="openai",
        model="gpt-5",
        request_id="req-1",
    )

    terminal = _appended_chunks(mock_task_manager)[-1]
    assert terminal.type == "done"
    usage = (terminal.data or {})["usage"]
    assert isinstance(usage["ttft_ms"], int) and usage["ttft_ms"] >= 0
    assert usage["ttft_ms"] <= usage["total_ms"]
    persisted = [
        call.kwargs["usage_detail"]
        for call in mock_task_manager.update_task.await_args_list
        if call.kwargs.get("usage_detail")
    ]
    assert persisted and persisted[-1]["ttft_ms"] == usage["ttft_ms"]
