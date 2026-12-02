"""TASK-1184 W8 lane A7 (lab caveat #77) — the recovery sweep costs O(open sessions).

Idle, STT x3: each pod's sweep SCANned `stt:{*}:session` and HGETALLed every retained hash, the
24 h of CLOSED ones included (6,307: ~420 HGETALL/s per pod). The admission `:owners` HASH is not
an index of OPEN sessions (its sweep releases a dead worker's entries, so exactly the orphans
leave it), so a small `{stt:admission}:open` SET is: added at create, removed at a terminal end.

* A7-1 — 1,000 closed hashes and 3 open ones: one (index) sweep issues no SCAN and HGETALLs only
  the open sessions whose owner is not alive.
* A7-2 — an orphaned open session is still recovered from the index.
* A7-3 — the slow full pass (governed interval) finds a pre-upgrade session the index lacks,
  re-indexes it, and reads a closed hash's status only (never HGETALL).
* A7-4 — the index is kept: added at create, removed at close / cancel / unrecoverable, and a
  closed or vanished member met by a sweep is dropped.
"""

from __future__ import annotations

import time
from collections import Counter
from typing import Any
from unittest.mock import AsyncMock, patch

import fakeredis
from test_task1184_w8_session_ownership import _create, _hash, _manager, _recover, _recovery_manager

from stt.streaming import session_manager as sm
from stt.streaming.fleet_admission import admission_open_key
from stt.streaming.redis_streams import session_meta_key, worker_key


class _Counting:
    """A Redis client that counts the commands issued through it."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner
        self.calls: Counter[str] = Counter()

    def __getattr__(self, name: str) -> Any:
        target = getattr(self._inner, name)
        if not callable(target):
            return target

        def _call(*args: Any, **kwargs: Any) -> Any:
            self.calls[name] += 1
            return target(*args, **kwargs)

        return _call


async def _seed(redis: Any, *, closed: int, open_live: int, open_orphans: int) -> None:
    for i in range(closed):
        await redis.hset(
            session_meta_key(f"c-{i}"), mapping={**_hash(f"c-{i}", "w-gone"), "status": "closed"}
        )
    await redis.hset(worker_key("w-live"), "active_sessions", "1")
    for i in range(open_live):
        await redis.hset(session_meta_key(f"l-{i}"), mapping=_hash(f"l-{i}", "w-live"))
        await redis.sadd(admission_open_key(), f"l-{i}")
    for i in range(open_orphans):
        await redis.hset(session_meta_key(f"o-{i}"), mapping=_hash(f"o-{i}", "w-dead"))
        await redis.sadd(admission_open_key(), f"o-{i}")


def _index_sweep_manager(redis: Any) -> Any:
    mgr = _recovery_manager(redis)
    mgr._task1184_last_full_scan = time.monotonic()  # the slow pass ran recently
    return mgr


async def test_a7_1_an_index_sweep_reads_only_the_open_sessions() -> None:
    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _seed(raw, closed=1_000, open_live=2, open_orphans=1)
    redis = _Counting(raw)
    mgr = _index_sweep_manager(redis)

    await _recover(mgr)

    assert redis.calls["scan"] == 0 and redis.calls["scan_iter"] == 0
    # Only the orphan's hash is read whole (once to qualify it, once after its claim).
    assert redis.calls["hgetall"] <= 2 * 3
    assert redis.calls["hgetall"] + redis.calls["hmget"] <= 4 * 3


async def test_a7_2_an_orphan_in_the_index_is_still_recovered() -> None:
    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _seed(raw, closed=5, open_live=1, open_orphans=1)
    mgr = _index_sweep_manager(raw)

    await _recover(mgr)

    assert "o-0" in mgr._sessions
    assert "l-0" not in mgr._sessions


async def test_a7_3_the_slow_pass_finds_a_pre_upgrade_session_and_skips_closed_cheaply() -> None:
    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _seed(raw, closed=50, open_live=0, open_orphans=0)
    await raw.hset(session_meta_key("pre"), mapping=_hash("pre", "w-dead"))  # never indexed
    redis = _Counting(raw)
    mgr = _recovery_manager(redis)
    mgr._recovery_full_scan_interval_s = 600
    mgr._task1184_last_full_scan = time.monotonic() - 601  # the slow pass is due

    await _recover(mgr)

    assert "pre" in mgr._sessions
    assert redis.calls["scan"] >= 1
    assert redis.calls["hgetall"] <= 2  # the one open session, before and after its claim
    assert await raw.sismember(admission_open_key(), "pre")

    # The next sweep is an index sweep again.
    redis.calls.clear()
    await _recover(mgr)
    assert redis.calls["scan"] == 0


async def test_a7_3_the_first_sweep_after_boot_is_a_full_pass() -> None:
    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await raw.hset(session_meta_key("pre"), mapping=_hash("pre", "w-dead"))
    mgr = _recovery_manager(raw)

    await _recover(mgr)

    assert "pre" in mgr._sessions


async def test_a7_4_create_indexes_the_session() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)

    await _create(mgr)

    assert await redis.sismember(admission_open_key(), "s1")


async def test_a7_4_a_closed_or_vanished_member_is_dropped_by_the_sweep() -> None:
    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await raw.hset(session_meta_key("c"), mapping={**_hash("c", "w-x"), "status": "closed"})
    await raw.sadd(admission_open_key(), "c", "gone")
    mgr = _index_sweep_manager(raw)

    await _recover(mgr)

    assert await raw.smembers(admission_open_key()) == set()


async def test_a7_4_an_unrecoverable_session_leaves_the_index() -> None:
    from stt.core.exceptions import ModelLoadError

    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await raw.hset(session_meta_key("o"), mapping=_hash("o", "w-dead"))
    await raw.sadd(admission_open_key(), "o")
    mgr = _index_sweep_manager(raw)
    mgr._recovery_max_attempts = 1
    mgr._assemble_session_runtime = AsyncMock(side_effect=ModelLoadError("not configured"))

    with patch.object(sm, "_now_ms", lambda: 1):
        await _recover(mgr)

    assert await raw.hget(session_meta_key("o"), "status") == "closed"
    assert not await raw.sismember(admission_open_key(), "o")


async def test_a7_4_a_cancelled_session_leaves_the_index() -> None:
    raw = fakeredis.FakeAsyncRedis(decode_responses=True)
    await raw.sadd(admission_open_key(), "s1")
    session = AsyncMock(session_id="s1")
    mgr = _manager(raw)
    mgr._publishers = {}

    await sm.SessionManager._cancel_session(mgr, session)

    assert not await raw.sismember(admission_open_key(), "s1")
