"""TASK-1184 W8 lane A4 — the third review of the takeover path.

* J1 — a lease lost while recovery re-posts the unsettled finals (after the I3 check) stops the
  rebuild before its consumer and control listener start: nothing is left running unowned.
* J2 — ``seg_posted_through`` is written through the lease bound when the outbox was created
  (a fenced-out or released owner writes nothing) and only ever moves up.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis
from test_task1184_w8_session_ownership import _hash, _recovery_manager

from stt.streaming import session_manager as sm
from stt.streaming.redis_streams import session_meta_key
from stt.streaming.worker_lease import SessionLease, claim_session_lease, lease_key

# ------------------------------------------------------------------------------------------ J1


async def test_j1_a_lease_lost_during_the_repost_starts_no_consumer_or_listener() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(
        session_meta_key("s-o"),
        mapping=_hash(
            "s-o",
            "w-dead",
            pub_stream_id="9-0",
            pub_seq="9",
            pub_audio_s="4.0",
            pub_utterance_count="4",
        ),
    )
    mgr = _recovery_manager(redis)
    mgr.remove_session = AsyncMock()

    async def _lost_meanwhile(manager: Any, session_id: str, *_a: Any) -> None:
        sm._held_leases_of(manager)[session_id].mark_lost()  # a peer took it over

    with (
        patch.object(sm, "_repost_unsettled_finals", side_effect=_lost_meanwhile),
        patch("stt.streaming.session_manager.StreamSession") as session_cls,
        patch("stt.streaming.session_manager.IngestionConsumer") as consumer_cls,
        patch("stt.streaming.session_manager.ControlListener") as listener_cls,
    ):
        session_cls.return_value.force_persist = AsyncMock()
        consumer_cls.return_value.start = AsyncMock()
        listener_cls.return_value.start = AsyncMock()
        await sm.SessionManager._recover_sessions(mgr)

    consumer_cls.return_value.start.assert_not_awaited()
    listener_cls.return_value.start.assert_not_awaited()
    mgr.remove_session.assert_awaited()


# ------------------------------------------------------------------------------------------ J2


def _mgr_with_lease(redis: Any, epoch: int) -> Any:
    mgr = MagicMock(spec=sm.SessionManager)
    mgr._redis = redis
    sm._held_leases_of(mgr)["s1"] = SessionLease(
        session_id="s1", worker_id="w-a", epoch=epoch, ttl_s=15, interval_s=5
    )
    return mgr


async def test_j2_the_settled_index_only_moves_up() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, "s1", "w-a", 15_000)
    mark = sm._settled_marker(_mgr_with_lease(redis, epoch or 0), "s1")

    await mark(5)
    await mark(3)  # a re-driven older batch settling late

    assert await redis.hget(session_meta_key("s1"), "seg_posted_through") == "5"


async def test_j2_a_fenced_out_owner_closing_its_outbox_writes_nothing() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, "s1", "w-a", 15_000)
    mgr = _mgr_with_lease(redis, epoch or 0)
    mark = sm._settled_marker(mgr, "s1")  # bound at outbox creation

    # A peer took the session over and recorded where ITS outbox stands.
    await redis.set(lease_key("s1"), "w-b|2", px=15_000)
    await redis.hset(session_meta_key("s1"), "seg_posted_through", "9")
    sm._held_leases_of(mgr).pop("s1")  # the old owner's loss/release popped its lease

    try:
        await mark(4)
    except Exception:  # noqa: BLE001 — the outbox swallows a refused mark
        pass

    assert await redis.hget(session_meta_key("s1"), "seg_posted_through") == "9"
