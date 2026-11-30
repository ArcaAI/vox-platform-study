"""TASK-1184 W4 (AC-5) — the fleet-admission Lua on a REAL Valkey.

The unit tests run the scripts in fakeredis (``lupa``). This module runs the same
scripts on a live server, where 50 concurrent acquires arrive on separate pooled
connections and really race.

SAFE ON A SHARED INSTANCE, by construction:

* Opt-in only: skipped unless ``STT_ADMISSION_LIVE_REDIS_URL`` names the server
  (e.g. the test Valkey ``hope-redis-test`` on :6380). No default, so a plain
  ``pytest`` never reaches a server.
* Every key lives under a per-run tag ``{stt:admission:w4-test-<uuid>}``: the real
  ``{stt:admission}`` keys and every other lane's prefixes are never touched.
* Teardown deletes exactly this run's keys and asserts none is left. No FLUSH*, no
  CONFIG, no SCAN outside the run's own tag.
* Kept out of ``tests/integration/``: that directory's ``redis_client`` fixture
  FLUSHDBs the instance on teardown.

Run:  STT_ADMISSION_LIVE_REDIS_URL=redis://:<pass>@localhost:6380/0 \\
      pytest apps/stt/tests/live/test_fleet_admission_valkey_task1184.py -m integration
"""

from __future__ import annotations

import asyncio
import os
import time
import uuid

import pytest
from redis.crc import key_slot

from stt.streaming.fleet_admission import FleetAdmission

pytestmark = pytest.mark.integration

_URL = os.environ.get("STT_ADMISSION_LIVE_REDIS_URL")
if not _URL:
    pytest.skip(
        "set STT_ADMISSION_LIVE_REDIS_URL to run the live-Valkey admission tests",
        allow_module_level=True,
    )

TTL_S = 30.0


class _Clock:
    """Wall-clock based so leases are real ms timestamps, but steppable."""

    def __init__(self) -> None:
        self.now = time.time()

    def __call__(self) -> float:
        return self.now


@pytest.fixture
async def live():
    import redis.asyncio as aioredis

    client = aioredis.Redis.from_url(_URL, decode_responses=True, max_connections=64)
    tag = f"{{stt:admission:w4-test-{uuid.uuid4().hex}}}"
    clock = _Clock()
    admission = FleetAdmission(client, clock=clock, hash_tag=tag)
    try:
        assert await client.ping()
        yield client, admission, clock, tag
    finally:
        await client.delete(*admission.keys)
        left = [key async for key in client.scan_iter(match=f"{tag}*", count=1000)]
        await client.aclose()
        assert left == [], f"keys left under {tag}: {left}"


async def _acquire(admission, sid, *, tenant="tenant-a", worker="w1", fleet_cap=0, tenant_cap=None):
    return await admission.acquire(
        session_id=sid,
        tenant_id=tenant,
        worker_id=worker,
        worker_capacity=100,
        lease_ttl_s=TTL_S,
        fleet_cap=fleet_cap,
        tenant_cap=tenant_cap,
    )


async def test_the_server_is_valkey_and_the_run_keys_share_one_slot(live):
    client, admission, _, tag = live
    info = await client.info("server")
    print(
        f"\nserver: {info.get('server_name', 'redis')} {info.get('valkey_version') or info.get('redis_version')}"
        f" tag={tag}"
    )
    assert len({key_slot(k.encode()) for k in admission.keys}) == 1


async def test_the_n_plus_first_session_is_refused_across_two_workers(live):
    _, admission, _, _ = live
    assert (await _acquire(admission, "s1", worker="w-a", fleet_cap=2)).allowed
    assert (await _acquire(admission, "s2", worker="w-b", fleet_cap=2)).allowed

    refused = await _acquire(admission, "s3", worker="w-a", fleet_cap=2)

    assert (refused.allowed, refused.scope, refused.used, refused.limit) == (False, "fleet", 2, 2)


async def test_a_dead_workers_slots_are_reclaimed(live):
    _, admission, clock, _ = live
    for i in range(2):
        await _acquire(admission, f"dead{i}", worker="w-dead", fleet_cap=2)
    assert not (await _acquire(admission, "live0", worker="w-live", fleet_cap=2)).allowed

    clock.now += TTL_S / 2
    await admission.heartbeat(worker_id="w-live", worker_capacity=100, lease_ttl_s=TTL_S)
    clock.now += TTL_S / 2 + 1  # w-dead's heartbeat has expired; w-live's has not

    verdict = await _acquire(admission, "live0", worker="w-live", fleet_cap=2)

    assert (verdict.allowed, verdict.used) == (True, 1)


async def test_a_stale_lease_is_reclaimed_while_its_worker_lives(live):
    client, admission, clock, _ = live
    await _acquire(admission, "s0", worker="w1", fleet_cap=1)
    # w1 stays alive (far heartbeat) but never re-asserts s0: only the lease TTL frees it.
    await client.zadd(admission.keys[3], {"w1": (clock.now + 10 * TTL_S) * 1000})
    clock.now += TTL_S + 1

    assert (await _acquire(admission, "s1", worker="w2", fleet_cap=1)).allowed


async def test_a_tenant_at_its_cap_does_not_block_another_tenant(live):
    _, admission, _, _ = live
    for i in range(2):
        assert (await _acquire(admission, f"a{i}", tenant="tenant-a", tenant_cap=2)).allowed

    blocked = await _acquire(admission, "a2", tenant="tenant-a", tenant_cap=2)
    other = await _acquire(admission, "b0", tenant="tenant-b", tenant_cap=2)

    assert (blocked.allowed, blocked.scope) == (False, "tenant")
    assert other.allowed


async def test_a_50_way_concurrent_burst_never_over_admits(live):
    client, admission, _, _ = live

    verdicts = await asyncio.gather(
        *(
            _acquire(admission, f"s{i}", tenant=f"t{i % 3}", worker=f"w{i % 4}", fleet_cap=7)
            for i in range(50)
        )
    )

    assert sum(v.allowed for v in verdicts) == 7
    assert await client.zcard(admission.keys[0]) == 7
    assert (await admission.snapshot())["active"] == 7


async def test_a_50_way_burst_never_exceeds_a_tenant_cap(live):
    _, admission, _, _ = live

    verdicts = await asyncio.gather(
        *(_acquire(admission, f"s{i}", tenant="tenant-a", tenant_cap=4) for i in range(50))
    )

    assert sum(v.allowed for v in verdicts) == 4
