"""TASK-1184 W8 lane A6 (lab caveat #74) — an orphan that cannot be rebuilt is not retried forever.

117 TTL-less orphan hashes (created before A5, so no persisted connection) were re-claimed by every
pod on every sweep; each claim bumped the epoch (one reached 2289) and failed again.

* A6-1 — a recovery failure is counted in the session hash with a back-off: the next sweeps skip
  the session without claiming it, so the epoch moves once per attempt, not once per sweep.
* A6-2 — past the bound the session is ended as unrecoverable: terminal status, an error on its
  result stream, and every key gets a TTL.
* A6-3 — a session older than the metadata lifetime is ended at once.
* A6-4 — a session hash gets a TTL while its owner serves it (refreshed), so one nobody renews
  expires.
* A6-5 — a live session's recovery is unaffected.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis
from test_task1184_w8_session_ownership import (
    _create,
    _hash,
    _manager,
    _recover,
    _recovery_manager,
)

from stt.core.exceptions import ModelLoadError
from stt.streaming import session_manager as sm
from stt.streaming.redis_streams import (
    audio_stream_key,
    result_stream_key,
    session_meta_key,
    worker_key,
)
from stt.streaming.session_manager import SessionManager
from stt.streaming.worker_lease import epoch_key, lease_key


class _Clock:
    def __init__(self) -> None:
        self.ms = 1_800_000_000_000

    def __call__(self) -> int:
        return self.ms


def _failing_manager(redis: Any) -> Any:
    mgr = _recovery_manager(redis)
    mgr._assemble_session_runtime = AsyncMock(
        side_effect=ModelLoadError("vllm connection not configured")
    )

    async def _remove(session_id: str, **_k: Any) -> None:  # its Redis side: the lease back
        await SessionManager._release_session_lease(mgr, session_id)

    mgr.remove_session = AsyncMock(side_effect=_remove)
    return mgr


async def _orphan(redis: Any, **extra: str) -> None:
    data = _hash("s-o", "w-dead", last_activity=datetime.utcnow().isoformat())
    data.update(extra)
    await redis.hset(session_meta_key("s-o"), mapping=data)
    await redis.xadd(audio_stream_key("s-o"), {"seq": "1"})


async def test_a6_1_within_the_bound_a_failed_orphan_is_retried_with_back_off() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _orphan(redis)
    mgr = _failing_manager(redis)
    clock = _Clock()

    with patch.object(sm, "_now_ms", clock):
        for _ in range(5):  # five sweeps in a row, 10 s apart: inside the first back-off
            await _recover(mgr)
            clock.ms += 1_000

        assert await redis.get(epoch_key("s-o")) == "1"  # claimed once, not once per sweep
        stored = await redis.hgetall(session_meta_key("s-o"))
        assert stored["status"] == "active"
        assert stored["recovery_failures"] == "1"
        assert int(stored["recovery_next_at"]) > clock.ms

        clock.ms = int(stored["recovery_next_at"]) + 1  # the back-off is over: retried
        await _recover(mgr)

    assert await redis.get(epoch_key("s-o")) == "2"
    assert await redis.hget(session_meta_key("s-o"), "recovery_failures") == "2"


async def test_a6_2_past_the_bound_the_session_is_ended_and_its_keys_expire() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _orphan(redis)
    mgr = _failing_manager(redis)
    clock = _Clock()

    with patch.object(sm, "_now_ms", clock):
        for _ in range(5 + 3):  # the governed default bound is 5
            await _recover(mgr)
            clock.ms += 3_600_000  # always past the back-off

    stored = await redis.hgetall(session_meta_key("s-o"))
    assert stored["status"] == "closed"
    assert stored["end_reason"] == "unrecoverable"
    assert int(await redis.get(epoch_key("s-o"))) == 5
    assert await redis.ttl(session_meta_key("s-o")) > 0
    assert await redis.ttl(audio_stream_key("s-o")) > 0
    assert await redis.get(lease_key("s-o")) is None
    errors = [f for _id, f in await redis.xrange(result_stream_key("s-o")) if f["type"] == "error"]
    assert [e["code"] for e in errors] == ["STT_SESSION_UNRECOVERABLE"]


async def test_a6_3_an_orphan_older_than_the_metadata_lifetime_is_ended_at_once() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    stale = (datetime.utcnow() - timedelta(days=3)).isoformat()
    await _orphan(redis, last_activity=stale)
    mgr = _failing_manager(redis)

    await _recover(mgr)

    assert await redis.hget(session_meta_key("s-o"), "status") == "closed"
    mgr._assemble_session_runtime.assert_not_awaited()
    assert await redis.ttl(session_meta_key("s-o")) > 0


async def test_a6_4_a_served_session_hash_carries_a_ttl() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    mgr._session_metadata_expire_s = 86_400

    await _create(mgr)

    assert 0 < await redis.ttl(session_meta_key("s1")) <= 86_400


async def test_a6_4_the_owner_refreshes_the_ttl_as_it_ingests() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s1"), "status", "active")
    await redis.expire(session_meta_key("s1"), 5)
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = redis
    mgr._session_metadata_expire_s = 86_400
    mgr._audio_trim_interval_s = 0
    mgr._last_audio_trim_at = {}
    mgr._signal_ingest_progress = MagicMock()
    session = MagicMock(session_id="s1", last_seq=3, total_duration_seconds=1.0)
    session.utterance_count = 0

    await SessionManager._make_batch_handler(mgr, session)("3-0")

    assert await redis.ttl(session_meta_key("s1")) > 5


async def test_a6_5_a_live_session_is_left_alone() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    data = _hash("s-l", "w-live", last_activity=datetime.utcnow().isoformat())
    await redis.hset(session_meta_key("s-l"), mapping=data)
    await redis.hset(worker_key("w-live"), "active_sessions", "1")
    mgr = _failing_manager(redis)

    await _recover(mgr)

    stored = await redis.hgetall(session_meta_key("s-l"))
    assert stored == data  # untouched: no recovery fields
    assert await redis.get(epoch_key("s-l")) is None  # and never claimed
    assert await redis.ttl(session_meta_key("s-l")) == -1  # its own owner arms the TTL


# ---------------------------------------------------------------- A6-6: governed bound and cap


async def test_a6_6_the_governed_settings_change_the_bound_and_the_back_off_cap() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _orphan(redis)
    mgr = _failing_manager(redis)
    mgr._orphan_sweep_interval_s = 10.0
    mgr._recovery_max_attempts = 3  # `stt.streaming.recoveryMaxAttempts`
    mgr._recovery_backoff_cap_s = 15.0  # `stt.streaming.recoveryBackoffCapS`
    clock = _Clock()

    with patch.object(sm, "_now_ms", clock):
        await _recover(mgr)  # failure 1: back-off 10 s
        clock.ms += 11_000
        await _recover(mgr)  # failure 2: 20 s, capped at 15 s
        next_at = int(await redis.hget(session_meta_key("s-o"), "recovery_next_at"))
        assert next_at - clock.ms == 15_000
        assert await redis.hget(session_meta_key("s-o"), "status") == "active"
        clock.ms = next_at + 1
        await _recover(mgr)  # failure 3 = the bound

    assert await redis.hget(session_meta_key("s-o"), "status") == "closed"
    assert await redis.get(epoch_key("s-o")) == "3"


def test_a6_6_the_settings_default_to_5_attempts_and_300_s() -> None:
    from stt.core.config.settings import Settings
    from stt.core.control_plane import CONTROL_PLANE_KEYS

    fields = Settings.model_fields
    assert fields["streaming_recovery_max_attempts"].default == 5
    assert fields["streaming_recovery_backoff_cap_s"].default == 300
    assert CONTROL_PLANE_KEYS["streaming_recovery_max_attempts"] == (
        "stt.streaming.recoveryMaxAttempts"
    )
    assert CONTROL_PLANE_KEYS["streaming_recovery_backoff_cap_s"] == (
        "stt.streaming.recoveryBackoffCapS"
    )
