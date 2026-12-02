"""TASK-1184 W8 (decision c) — the teardown stash lives in Redis, so the DELETE reads it on ANY pod.

With several STT replicas the gateway's DELETE can land on a pod that did not finalize the session.
The stash used to be process memory, so that pod answered 204 and the consultation's
``transcribe.stream`` row was never written. It is now ``stt:{<sid>}:teardown`` with today's TTL:
claimed once (GETDEL) wherever the DELETE lands, and pushed back by the finalizing pod only when
nobody claimed it.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import fakeredis

from stt.streaming.redis_streams import teardown_stash_key
from stt.streaming.session_manager import SessionManager


def _manager(redis: Any, worker_id: str) -> Any:
    mgr = SessionManager.__new__(SessionManager)
    mgr._redis = redis
    mgr._worker_id = worker_id
    mgr._pending_teardown_summaries = {}
    mgr._stash_pushback_tasks = set()
    mgr._teardown_stash_ttl_s = 120.0
    mgr._push_streaming_usage_back = AsyncMock()
    return mgr


async def test_the_delete_on_another_pod_claims_the_stash_once() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    finalizer, other = _manager(redis, "w-a"), _manager(redis, "w-b")
    summary = {"session_id": "s1", "session_seconds": 12.5}

    finalizer._stash_teardown_summary("s1", summary)
    await finalizer._persist_teardown_stash("s1")
    assert 0 < await redis.ttl(teardown_stash_key("s1")) <= 120 + 600

    assert await other.claim_teardown_summary_shared("s1") == summary
    assert await other.claim_teardown_summary_shared("s1") is None
    assert await finalizer.claim_teardown_summary_shared("s1") is None


async def test_a_pushed_back_summary_is_never_returned_again() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    reaper, other = _manager(redis, "w-a"), _manager(redis, "w-b")

    reaper._stash_teardown_summary("s1", {"session_id": "s1"}, pushed_back=True)
    await reaper._persist_teardown_stash("s1")

    assert await other.claim_teardown_summary_shared("s1") is None


async def test_the_sweep_pushes_back_only_what_no_pod_claimed() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    finalizer, other = _manager(redis, "w-a"), _manager(redis, "w-b")
    finalizer._teardown_stash_ttl_s = 0.0  # already expired locally
    finalizer._stash_teardown_summary("claimed", {"session_id": "claimed"})
    finalizer._stash_teardown_summary("orphan", {"session_id": "orphan"})
    await finalizer._persist_teardown_stash("claimed")
    await finalizer._persist_teardown_stash("orphan")
    await redis.getdel(teardown_stash_key("claimed"))  # another pod's DELETE took it

    await finalizer._sweep_teardown_summaries()

    finalizer._push_streaming_usage_back.assert_awaited_once_with(
        {"session_id": "orphan"}, interrupted=True
    )
    assert other is not None


async def test_redis_unreachable_keeps_the_local_answer() -> None:
    broken = MagicMock()
    broken.getdel = AsyncMock(side_effect=ConnectionError("down"))
    broken.set = AsyncMock(side_effect=ConnectionError("down"))
    mgr = _manager(broken, "w-a")
    mgr._stash_teardown_summary("s1", {"session_id": "s1"})
    await mgr._persist_teardown_stash("s1")

    assert await mgr.claim_teardown_summary_shared("s1") == {"session_id": "s1"}
