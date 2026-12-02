"""TASK-1184 W8 (C-W8-2, C-W8-4) — a worker publishes the address the gateway calls it on.

* The admission beat writes ``{stt:admission}:addrs`` wid → ``http://<POD_IP>:8861``; the worker
  hash ``stt:worker:<wid>`` carries the same URL as ``addr``.
* ``POD_IP`` (downward API, a bootstrap transport address) wins; without it, the address
  ``HOSTNAME`` resolves to.
* A draining (or retiring) worker's entry is ABSENT from ``:addrs``: the gateway places nothing
  on it and routes its sessions through the Service.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, patch

import fakeredis

from stt.streaming import admission
from stt.streaming.admission import (
    heartbeat_session_admission,
    resolve_worker_address,
    retire_worker_admission,
)
from stt.streaming.fleet_admission import FleetAdmission
from stt.streaming.redis_streams import worker_key
from stt.streaming.session_manager import SessionManager


def test_pod_ip_wins_and_hostname_is_the_fallback() -> None:
    assert resolve_worker_address({"POD_IP": "10.42.0.7"}) == "http://10.42.0.7:8861"
    with patch.object(admission.socket, "gethostbyname", return_value="10.1.2.3") as resolve:
        assert resolve_worker_address({"HOSTNAME": "stt-abc"}) == "http://10.1.2.3:8861"
    resolve.assert_called_once_with("stt-abc")
    with patch.object(admission.socket, "gethostbyname", side_effect=OSError("nxdomain")):
        assert resolve_worker_address({"HOSTNAME": "stt-abc"}) is None


def _mgr(redis: Any, *, draining: bool = False) -> Any:
    return SimpleNamespace(
        _fleet_admission=FleetAdmission(redis),
        _worker_id="w-a",
        _profile=SimpleNamespace(max_concurrent_streams=4),
        _heartbeat_ttl_s=15,
        _sessions={},
        _fleet_leases={},
        _draining=draining,
        _task1184_worker_addr="http://10.42.0.7:8861",
    )


async def test_the_admission_beat_publishes_the_address_and_drain_withdraws_it() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _mgr(redis)

    with patch("stt.streaming.admission.get_settings", return_value=MagicMock()):
        await heartbeat_session_admission(mgr, started_at=0.0)
        assert await redis.hget("{stt:admission}:addrs", "w-a") == "http://10.42.0.7:8861"

        mgr._draining = True
        await heartbeat_session_admission(mgr, started_at=0.0)
    assert await redis.hget("{stt:admission}:addrs", "w-a") is None


async def test_a_retiring_worker_withdraws_its_address() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset("{stt:admission}:addrs", "w-a", "http://10.42.0.7:8861")

    await retire_worker_admission(_mgr(redis))

    assert await redis.hget("{stt:admission}:addrs", "w-a") is None


async def test_the_worker_hash_carries_the_same_addr() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = redis
    mgr._worker_id = "w-a"
    mgr._sessions = {}
    mgr._heartbeat_ttl_s = 15
    mgr._task1184_worker_addr = "http://10.42.0.7:8861"

    await SessionManager._beat_worker_key(mgr)

    assert await redis.hget(worker_key("w-a"), "addr") == "http://10.42.0.7:8861"
    assert 0 < await redis.ttl(worker_key("w-a")) <= 15


async def test_live_workers_counts_unexpired_admission_heartbeats() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    fleet = FleetAdmission(redis, clock=lambda: 1000.0)
    await redis.zadd("{stt:admission}:workers", {"w-live": 1_010_000, "w-dead": 999_000})

    assert await fleet.live_workers() == 1


async def test_a_dead_workers_address_is_pruned_on_the_next_beat() -> None:
    """TASK-1184 W8 A8 (lab caveat #78): a force-killed pod never withdraws its address.

    Its heartbeat in ``:workers`` lapses, and the next admission beat of ANY live worker drops
    the address too, so ``:addrs`` holds only live workers instead of one field per dead pod.
    """
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset("{stt:admission}:addrs", "w-dead", "http://10.42.0.9:8861")
    await redis.zadd("{stt:admission}:workers", {"w-dead": 1})  # heartbeat long expired
    await redis.hset("{stt:admission}:addrs", "w-peer", "http://10.42.0.8:8861")
    await redis.zadd("{stt:admission}:workers", {"w-peer": 10**15})  # live peer
    mgr = _mgr(redis)

    with patch("stt.streaming.admission.get_settings", return_value=MagicMock()):
        await heartbeat_session_admission(mgr, started_at=0.0)

    addrs = await redis.hgetall("{stt:admission}:addrs")
    assert "w-dead" not in addrs
    assert addrs["w-peer"] == "http://10.42.0.8:8861"
    assert addrs["w-a"] == "http://10.42.0.7:8861"


async def test_the_prune_keeps_live_addresses_on_a_bytes_client() -> None:
    """TASK-1184 W8 A8b (lab, build 1755): STT's streaming client has ``decode_responses=False``.

    The prune decoded the ``:addrs`` field names but compared them with the RAW (bytes) members
    of ``:workers``, so no live worker ever matched and every beat deleted every address — the
    gateway then had no address to place or route on. Live addresses must survive the prune.
    """
    redis = fakeredis.FakeAsyncRedis(decode_responses=False)
    await redis.hset("{stt:admission}:addrs", "w-dead", "http://10.42.0.9:8861")
    await redis.zadd("{stt:admission}:workers", {"w-dead": 1})
    await redis.hset("{stt:admission}:addrs", "w-peer", "http://10.42.0.8:8861")
    await redis.zadd("{stt:admission}:workers", {"w-peer": 10**15})
    mgr = _mgr(redis)

    with patch("stt.streaming.admission.get_settings", return_value=MagicMock()):
        await heartbeat_session_admission(mgr, started_at=0.0)

    addrs = await redis.hgetall("{stt:admission}:addrs")
    assert b"w-dead" not in addrs
    assert addrs[b"w-peer"] == b"http://10.42.0.8:8861"
    assert addrs[b"w-a"] == b"http://10.42.0.7:8861"
