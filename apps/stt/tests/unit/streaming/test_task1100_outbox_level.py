"""TASK-1100 L5 — the outbox segment payload carries ``levelDbfs``."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

from tests.unit.streaming.test_task1045_segment_outbox import _final, _outbox


def _sent(*results) -> list[dict]:
    async def run() -> list[dict]:
        post = AsyncMock()
        ob = _outbox(post)
        for r in results:
            ob.add(r)
        await ob.flush()
        await ob.close()
        return [s for call in post.await_args_list for s in call.args[0]["segments"]]

    return asyncio.run(run())


def test_segment_payload_carries_level_dbfs() -> None:
    segs = _sent(_final(0, level_dbfs=-23.5))
    assert segs[0]["levelDbfs"] == -23.5


def test_level_dbfs_omitted_when_none() -> None:
    segs = _sent(_final(1))
    assert "levelDbfs" not in segs[0]
