"""TASK-1184 W8 lane A (§1a/§1b, plan tests 1, 2, 5, 7) — the session manager holds a fenced lease.

* Test 1 — the creator claims the session's lease before its first persist, and a duplicate create
  of a session another worker holds is refused (``SessionOwnedError`` → 409 ``STT_SESSION_OWNED``).
* Test 2 — a lease overwritten by a peer: the next renew stops the session locally, with no
  finalize, upload, summary or persist (``stt.stream.session_fenced``).
* Test 5 — the heartbeat no longer awaits the sweeps: with the orphan sweep hung for a minute the
  worker key keeps its TTL and the leases are renewed (renew first, each step time-boxed).
* Test 7 — recovery resumes the control stream at the persisted ``last_control_id``, not ``0-0``.
* Recovery is cheap and bounded: liveness and lease are checked before the spec is parsed, a
  legacy-layout session is never taken over (decision e), and orphans are claimed only while this
  worker is below its fair share.
* The finalize claim: ``FINALIZING`` is written only while the lease is ours.
"""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis
import pytest

from stt.streaming import session_manager as sm
from stt.streaming.redis_streams import session_meta_key, worker_key
from stt.streaming.schemas import SessionMetadata, SessionStatus
from stt.streaming.session_manager import SessionManager
from stt.streaming.worker_lease import (
    SessionOwnedError,
    claim_session_lease,
    lease_key,
)

# --------------------------------------------------------------------------------------------
# fixtures
# --------------------------------------------------------------------------------------------


def _spec() -> dict[str, Any]:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
        if candidate.is_file():
            fixture = json.loads(candidate.read_text(encoding="utf-8"))
            return copy.deepcopy(fixture["platformDefault"]["expected"])
    raise AssertionError("shared ResolvedAsrSpec contract fixture not found")


def _manager(redis: Any, worker_id: str = "w-a") -> Any:
    from test_session_manager_start_on import _make_manager

    mgr = _make_manager()
    mgr._redis = redis
    mgr._worker_id = worker_id
    mgr._heartbeat_interval_s = 5
    mgr._heartbeat_ttl_s = 15
    mgr._profile = MagicMock(max_concurrent_streams=4)
    for name in ("_renew_session_leases", "_beat_worker_key", "_release_session_lease"):
        setattr(mgr, name, getattr(SessionManager, name).__get__(mgr))
    return mgr


async def _create(mgr: Any, session_id: str = "s1", **kwargs: Any) -> dict[str, Any]:
    """create_session with the stream objects patched; returns what the test needs to inspect."""
    from tests.helpers.resolved_spec import resolved_spec

    seen: dict[str, Any] = {"lease_at_first_persist": "unset"}

    async def _first_persist() -> None:
        if seen["lease_at_first_persist"] == "unset":
            seen["lease_at_first_persist"] = await mgr._redis.get(lease_key(session_id))

    with (
        patch("stt.streaming.session_manager.StreamSession") as session_cls,
        patch("stt.streaming.session_manager.IngestionConsumer") as consumer_cls,
        patch("stt.streaming.session_manager.ControlListener") as listener_cls,
    ):
        session_cls.return_value.force_persist = AsyncMock(side_effect=_first_persist)
        consumer_cls.return_value.start = AsyncMock()
        listener_cls.return_value.start = AsyncMock()
        await SessionManager.create_session(
            mgr,
            session_id=session_id,
            tenant_id="t1",
            resolved_spec=resolved_spec(primary="primary-pipe"),
            **kwargs,
        )
        seen["consumer_kwargs"] = consumer_cls.call_args.kwargs
        seen["session_redis"] = session_cls.call_args.kwargs["redis"]
    return seen


# ------------------------------------------------------------------------------------- test 1


async def test_1_the_creator_holds_the_lease_before_its_first_persist() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)

    seen = await _create(mgr)

    assert seen["lease_at_first_persist"] == "w-a|1"
    lease = sm._held_leases_of(mgr)["s1"]
    assert (lease.worker_id, lease.epoch) == ("w-a", 1)
    # The consumer dispatches only under that lease; the session writes through the fence.
    assert seen["consumer_kwargs"]["lease"] is lease
    assert seen["session_redis"]._lease() is lease


async def test_1_a_duplicate_create_of_a_session_another_worker_holds_is_refused() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _create(_manager(redis, "w-a"))
    other = _manager(redis, "w-b")

    with pytest.raises(SessionOwnedError) as refused:
        await _create(other, owner_routed=True)  # W8 A2 F6: only an owner-routed create is refused

    assert refused.value.owner_worker_id == "w-a"
    other._assemble_session_runtime.assert_not_awaited()
    other._capacity_guard.try_acquire.assert_not_awaited()
    assert await redis.get(lease_key("s1")) == "w-a|1"


# ------------------------------------------------------------------------------------- test 2


async def test_2_a_lease_overwritten_stops_the_session_without_finalizing() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    session = MagicMock(session_id="s1")
    mgr._sessions = {"s1": session}
    mgr._finalize_session = AsyncMock()
    mgr._build_teardown_summary = MagicMock()
    mgr._get_blob_service = MagicMock()
    mgr.remove_session = AsyncMock()
    mgr._on_lease_lost = SessionManager._on_lease_lost.__get__(mgr)

    # A peer took the session over (the lease names it, with a newer epoch).
    await redis.set(lease_key("s1"), "w-b|2", px=15_000)
    await SessionManager._renew_session_leases(mgr)
    for _ in range(10):
        await asyncio.sleep(0)

    mgr.remove_session.assert_awaited_once_with("s1", outcome=None)
    assert session.status == SessionStatus.CLOSED
    mgr._finalize_session.assert_not_awaited()
    mgr._build_teardown_summary.assert_not_called()
    mgr._get_blob_service.assert_not_called()
    session.force_persist.assert_not_called()
    assert "s1" not in sm._held_leases_of(mgr)
    assert await redis.get(lease_key("s1")) == "w-b|2"


async def test_2_a_renewal_that_comes_back_moves_the_local_deadline_on() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    mgr._sessions = {"s1": MagicMock(session_id="s1")}
    lease = sm._held_leases_of(mgr)["s1"]
    before = lease.deadline

    await asyncio.sleep(0.01)
    await SessionManager._renew_session_leases(mgr)

    assert lease.deadline > before
    assert not lease.lost
    assert 0 < await redis.pttl(lease_key("s1")) <= 15_000


# ------------------------------------------------------------------------------------- test 5


async def test_5_a_hung_sweep_never_starves_the_heartbeat() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    mgr._sessions = {"s1": MagicMock(session_id="s1", tenant_id="t1")}
    mgr._heartbeat_interval_s = 0.2
    await redis.pexpire(lease_key("s1"), 500)

    hang = asyncio.Event()

    async def _hung() -> None:
        await hang.wait()  # a 60 s sweep, for all the heartbeat can tell

    mgr._sweep_orphaned_sessions = AsyncMock(side_effect=_hung)
    mgr._reconcile_capacity_guard = AsyncMock(side_effect=_hung)
    mgr._sweep_teardown_summaries = AsyncMock(side_effect=_hung)

    await asyncio.wait_for(SessionManager._heartbeat_tick(mgr), timeout=1.0)

    mgr._sweep_orphaned_sessions.assert_not_awaited()
    mgr._reconcile_capacity_guard.assert_not_awaited()
    assert await redis.ttl(worker_key("w-a")) > 0
    assert await redis.pttl(lease_key("s1")) > 500  # renewed back to the full TTL
    hang.set()


async def test_5_each_heartbeat_step_is_time_boxed() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    mgr._sessions = {}
    mgr._heartbeat_interval_s = 0.2

    async def _slow_admission(*_a: Any, **_k: Any) -> None:
        await asyncio.sleep(30)

    with patch.object(sm, "heartbeat_session_admission", side_effect=_slow_admission):
        await asyncio.wait_for(SessionManager._heartbeat_tick(mgr), timeout=1.0)

    assert await redis.ttl(worker_key("w-a")) > 0


async def test_5_the_maintenance_tick_runs_the_sweeps() -> None:
    mgr = _manager(fakeredis.FakeAsyncRedis(decode_responses=True))
    mgr._reconcile_capacity_guard = AsyncMock(side_effect=RuntimeError("boom"))
    mgr._sweep_teardown_summaries = AsyncMock()
    mgr._sweep_orphaned_sessions = AsyncMock()

    await SessionManager._maintenance_tick(mgr)

    mgr._sweep_teardown_summaries.assert_awaited_once()
    mgr._sweep_orphaned_sessions.assert_awaited_once()


def test_5_the_heartbeat_overrun_metric_is_registered() -> None:
    from prometheus_client import REGISTRY

    assert REGISTRY.get_sample_value("stt_heartbeat_overrun_seconds_count") is not None


# ------------------------------------------------------------------------------------- test 7


def _hash(session_id: str, worker_id: str, **extra: str) -> dict[str, str]:
    spec = _spec()
    data = dict(
        SessionMetadata(
            session_id=session_id,
            tenant_id="t1",
            pipeline_id=spec["runtimeKey"],
            status=SessionStatus.ACTIVE,
            worker_id=worker_id,
            resolved_spec_json=json.dumps(spec),
        ).to_redis_dict()
    )
    data.update(extra)
    return data


def _recovery_manager(redis: Any, worker_id: str = "w-b") -> Any:
    mgr = MagicMock(spec=SessionManager)
    mgr._register_resolved_spec = MagicMock(
        wraps=SessionManager._register_resolved_spec.__get__(mgr)
    )
    for name in (
        "_session_specs",
        "_session_language_modes",
        "_sessions",
        "_consumers",
        "_control_listeners",
        "_publishers",
        "_preprocessors",
        "_inference_workers",
        "_commit_policies",
        "_dual_capture",
    ):
        setattr(mgr, name, {})
    mgr._creating = set()
    mgr._redis = redis
    mgr._worker_id = worker_id
    mgr._heartbeat_interval_s = 5
    mgr._heartbeat_ttl_s = 15
    mgr._capacity_guard = MagicMock(try_acquire=AsyncMock(return_value=True))
    mgr._load_pipeline_config = AsyncMock(return_value=MagicMock())
    mgr._assemble_session_runtime = AsyncMock(return_value=MagicMock(target_sr=16000))
    mgr._make_frame_handler = MagicMock(return_value=AsyncMock())
    mgr._make_batch_handler = MagicMock(return_value=AsyncMock())
    mgr._make_control_handler = MagicMock(return_value=AsyncMock())
    mgr._make_commit_policy = MagicMock(return_value=None)
    mgr._claim_session_lease = SessionManager._claim_session_lease.__get__(mgr)
    mgr._release_session_lease = SessionManager._release_session_lease.__get__(mgr)
    return mgr


async def _recover(mgr: Any) -> dict[str, Any]:
    with (
        patch("stt.streaming.session_manager.StreamSession") as session_cls,
        patch("stt.streaming.session_manager.IngestionConsumer") as consumer_cls,
        patch("stt.streaming.session_manager.ControlListener") as listener_cls,
    ):
        session_cls.return_value.force_persist = AsyncMock()
        consumer_cls.return_value.start = AsyncMock()
        listener_cls.return_value.start = AsyncMock()
        await SessionManager._recover_sessions(mgr)
        return {
            "listeners": [c.kwargs for c in listener_cls.call_args_list],
            "consumers": [c.kwargs for c in consumer_cls.call_args_list],
            "sessions": [c.kwargs for c in session_cls.call_args_list],
        }


async def test_7_recovery_resumes_the_control_cursor() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(
        session_meta_key("s-o"), mapping=_hash("s-o", "w-dead", last_control_id="1700-3")
    )
    mgr = _recovery_manager(redis)

    built = await _recover(mgr)

    assert [kw["last_id"] for kw in built["listeners"]] == ["1700-3"]
    assert built["consumers"][0]["lease"] is sm._held_leases_of(mgr)["s-o"]


async def test_7_the_control_listener_persists_its_cursor_through_the_fence() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    session = MagicMock(session_id="s1")

    persist = sm._control_cursor_persister(mgr, session)
    await persist("1700-4")

    assert await redis.hget(session_meta_key("s1"), "last_control_id") == "1700-4"


# --------------------------------------------------------------------- recovery: cheap, bounded


async def test_recovery_checks_the_lease_before_it_parses_the_spec() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-o"), mapping=_hash("s-o", "w-dead"))
    await claim_session_lease(redis, "s-o", "w-c", 15_000)  # a live peer already took it
    mgr = _recovery_manager(redis)

    await _recover(mgr)

    mgr._register_resolved_spec.assert_not_called()
    mgr._assemble_session_runtime.assert_not_awaited()


async def test_recovery_never_takes_over_a_legacy_layout_session() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset("stt:session:s-old", mapping=_hash("s-old", "w-dead"))
    mgr = _recovery_manager(redis)

    await _recover(mgr)

    mgr._assemble_session_runtime.assert_not_awaited()
    assert await redis.get(lease_key("s-old")) is None


async def test_recovery_claims_orphans_only_up_to_the_fair_share() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    for i in range(4):
        await redis.hset(session_meta_key(f"s-{i}"), mapping=_hash(f"s-{i}", "w-dead"))
    mgr = _recovery_manager(redis)
    mgr._fleet_admission = MagicMock(live_workers=AsyncMock(return_value=2))

    await _recover(mgr)

    # Four orphaned sessions, two live workers: this one takes two, the peer the rest.
    assert mgr._assemble_session_runtime.await_count == 2
    assert len(sm._held_leases_of(mgr)) == 2


async def test_recovery_releases_the_lease_of_a_session_it_cannot_rebuild() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(
        session_meta_key("s-o"), mapping=_hash("s-o", "w-dead", resolved_spec_json="{broken")
    )
    mgr = _recovery_manager(redis)

    await _recover(mgr)

    assert await redis.get(lease_key("s-o")) is None
    assert sm._held_leases_of(mgr) == {}


# --------------------------------------------------------------------------- the finalize claim


async def test_finalizing_is_written_only_while_the_lease_is_ours() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    session = MagicMock(session_id="s1")

    assert await SessionManager._claim_finalize(mgr, session) is True
    assert await redis.hget(session_meta_key("s1"), "status") == "finalizing"

    await redis.set(lease_key("s1"), "w-b|2", px=15_000)
    await redis.hset(session_meta_key("s1"), "status", "active")
    assert await SessionManager._claim_finalize(mgr, session) is False
    assert await redis.hget(session_meta_key("s1"), "status") == "active"


async def test_a_refused_finalize_claim_uploads_nothing_and_stashes_nothing() -> None:
    mgr = MagicMock(spec=SessionManager)
    mgr._tail_flush_done = {}
    mgr._publishers = {}
    mgr._claim_finalize = AsyncMock(return_value=False)
    mgr._on_lease_lost = AsyncMock()
    session = MagicMock(session_id="s1", status=SessionStatus.ACTIVE)

    result = await SessionManager._finalize_session_locked(mgr, session)

    assert result is None
    mgr._on_lease_lost.assert_awaited_once()
    session.finalize.assert_not_called()
    session.close.assert_not_called()
    mgr._get_blob_service.assert_not_called()
    mgr._stash_teardown_summary.assert_not_called()
    mgr._persist_streaming_transcript.assert_not_called()
