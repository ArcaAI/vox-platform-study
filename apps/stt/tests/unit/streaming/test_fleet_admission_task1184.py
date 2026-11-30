"""TASK-1184 W4 (AC-5) — fleet-wide STT admission in Redis.

The Lua scripts run for real here: fakeredis executes them through ``lupa``, so
these tests exercise the same atomic counters a live Valkey runs. What they pin:

* the N+1th session is refused (fleet cap), with the scope that refused it;
* a tenant at its own cap does not block another tenant;
* a dead worker's slots come back (heartbeat expiry) and so does a lease that is
  never renewed (lease TTL);
* a burst of concurrent acquires never over-admits (the counter is atomic);
* every key one script touches is declared in KEYS and lives on one cluster slot.
"""

from __future__ import annotations

import asyncio

import fakeredis
import pytest
from redis.crc import key_slot

from stt.streaming.fleet_admission import (
    ADMISSION_KEYS,
    AdmissionVerdict,
    FleetAdmission,
)

TTL_S = 30.0


class _Clock:
    def __init__(self, start_s: float = 1_000_000.0) -> None:
        self.now = start_s

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def redis():
    return fakeredis.FakeAsyncRedis(decode_responses=True)


@pytest.fixture
def clock():
    return _Clock()


@pytest.fixture
def admission(redis, clock):
    return FleetAdmission(redis, clock=clock)


async def _acquire(
    admission: FleetAdmission,
    sid: str,
    *,
    tenant: str = "tenant-a",
    worker: str = "w1",
    worker_capacity: int = 100,
    fleet_cap: int = 0,
    tenant_cap: int | None = None,
) -> AdmissionVerdict:
    return await admission.acquire(
        session_id=sid,
        tenant_id=tenant,
        worker_id=worker,
        worker_capacity=worker_capacity,
        lease_ttl_s=TTL_S,
        fleet_cap=fleet_cap,
        tenant_cap=tenant_cap,
    )


# --- AC-5: the N+1th session is refused -----------------------------------------------


async def test_the_session_past_the_fleet_cap_is_refused_with_scope_fleet(admission):
    for i in range(3):
        assert (await _acquire(admission, f"s{i}", fleet_cap=3)).allowed

    verdict = await _acquire(admission, "s3", fleet_cap=3)

    assert verdict.allowed is False
    assert verdict.scope == "fleet"
    assert (verdict.used, verdict.limit) == (3, 3)


async def test_with_no_fleet_cap_the_limit_is_the_sum_of_live_worker_capacities(admission):
    # Two workers declare 2 + 1 slots: the fleet holds three sessions, wherever they land.
    assert (await _acquire(admission, "s0", worker="w1", worker_capacity=2)).allowed
    assert (await _acquire(admission, "s1", worker="w2", worker_capacity=1)).allowed
    assert (await _acquire(admission, "s2", worker="w1", worker_capacity=2)).allowed

    verdict = await _acquire(admission, "s3", worker="w2", worker_capacity=1)

    assert (verdict.allowed, verdict.scope, verdict.limit) == (False, "fleet", 3)


async def test_reacquiring_a_held_session_is_idempotent_even_at_the_cap(admission):
    for i in range(2):
        await _acquire(admission, f"s{i}", fleet_cap=2)

    verdict = await _acquire(admission, "s1", fleet_cap=2)

    assert verdict.allowed is True
    assert verdict.scope == "held"
    assert verdict.used == 2


async def test_release_frees_the_slot(admission):
    await _acquire(admission, "s0", fleet_cap=1)
    assert not (await _acquire(admission, "s1", fleet_cap=1)).allowed

    await admission.release("s0", worker_id="w1")

    assert (await _acquire(admission, "s1", fleet_cap=1)).allowed


async def test_release_by_a_worker_that_no_longer_owns_the_session_is_a_noop(admission):
    await _acquire(admission, "s0", worker="w1", fleet_cap=1)
    # Another worker took the session over (recovery re-acquires the same id).
    await _acquire(admission, "s0", worker="w2", fleet_cap=1)

    await admission.release("s0", worker_id="w1")

    assert not (await _acquire(admission, "s1", fleet_cap=1)).allowed


# --- per-tenant caps ---------------------------------------------------------------------


async def test_a_tenant_at_its_cap_does_not_block_another_tenant(admission):
    for i in range(2):
        assert (await _acquire(admission, f"a{i}", tenant="tenant-a", tenant_cap=2)).allowed

    blocked = await _acquire(admission, "a2", tenant="tenant-a", tenant_cap=2)
    other = await _acquire(admission, "b0", tenant="tenant-b", tenant_cap=2)

    assert (blocked.allowed, blocked.scope, blocked.used, blocked.limit) == (
        False,
        "tenant",
        2,
        2,
    )
    assert other.allowed is True


async def test_a_released_tenant_slot_is_returned_to_that_tenant(admission):
    await _acquire(admission, "a0", tenant="tenant-a", tenant_cap=1)
    await admission.release("a0", worker_id="w1")

    assert (await _acquire(admission, "a1", tenant="tenant-a", tenant_cap=1)).allowed


async def test_the_fleet_cap_still_binds_a_tenant_below_its_own_cap(admission):
    await _acquire(admission, "a0", tenant="tenant-a", fleet_cap=1, tenant_cap=5)

    verdict = await _acquire(admission, "b0", tenant="tenant-b", fleet_cap=1, tenant_cap=5)

    assert (verdict.allowed, verdict.scope) == (False, "fleet")


# --- reclaim: dead workers and stale leases ---------------------------------------------


async def test_a_dead_workers_slots_are_reclaimed_when_its_heartbeat_expires(admission, clock):
    for i in range(2):
        await _acquire(admission, f"dead{i}", worker="w-dead", fleet_cap=2)
    assert not (await _acquire(admission, "live0", worker="w-live", fleet_cap=2)).allowed

    # w-live keeps beating; w-dead stops. Past the heartbeat TTL its slots are free.
    clock.now += TTL_S / 2
    await admission.heartbeat(worker_id="w-live", worker_capacity=100, lease_ttl_s=TTL_S)
    clock.now += TTL_S / 2 + 1

    verdict = await _acquire(admission, "live0", worker="w-live", fleet_cap=2)

    assert verdict.allowed is True
    assert verdict.used == 1


async def test_the_heartbeat_renews_the_leases_of_the_sessions_a_worker_still_holds(
    admission, clock
):
    await _acquire(admission, "s0", fleet_cap=1)

    for _ in range(4):  # well past one TTL, renewed every half TTL
        clock.now += TTL_S / 2
        await admission.heartbeat(
            worker_id="w1", worker_capacity=100, lease_ttl_s=TTL_S, sessions={"s0": "tenant-a"}
        )

    assert not (await _acquire(admission, "s1", worker="w2", fleet_cap=1)).allowed


async def test_the_heartbeat_releases_a_lease_its_worker_no_longer_holds(admission, clock):
    await _acquire(admission, "s0", fleet_cap=1)
    clock.now += 1

    # s0 left this worker without a release reaching Redis (a crash in teardown).
    await admission.heartbeat(worker_id="w1", worker_capacity=100, lease_ttl_s=TTL_S, sessions={})

    assert (await _acquire(admission, "s1", fleet_cap=1)).allowed


async def test_the_heartbeat_restores_leases_lost_from_redis(admission, redis):
    await _acquire(admission, "s0", fleet_cap=1)
    await redis.flushall()  # a Redis restart without persistence

    await admission.heartbeat(
        worker_id="w1", worker_capacity=100, lease_ttl_s=TTL_S, sessions={"s0": "tenant-a"}
    )

    verdict = await _acquire(admission, "s1", fleet_cap=1)
    assert (verdict.allowed, verdict.used) == (False, 1)


async def test_a_lease_acquired_during_a_heartbeat_is_not_released_by_it(admission, clock):
    # The heartbeat lists the sessions it saw at `started_at`; a create that admits a
    # session after that instant must not be released as a leak by the same heartbeat.
    started_at = clock.now
    clock.now += 0.5
    await _acquire(admission, "fresh", fleet_cap=1)

    await admission.heartbeat(
        worker_id="w1", worker_capacity=100, lease_ttl_s=TTL_S, sessions={}, started_at=started_at
    )

    assert not (await _acquire(admission, "other", fleet_cap=1)).allowed


async def test_a_lease_that_is_never_renewed_expires(admission, clock, redis):
    await _acquire(admission, "s0", worker="w1", fleet_cap=1)
    # The worker record survives (it keeps beating) but never re-asserts s0 and the
    # leak reconcile did not run — only the lease TTL is left to reclaim it.
    await redis.zadd(ADMISSION_KEYS[3], {"w1": (clock.now + 10 * TTL_S) * 1000})
    clock.now += TTL_S + 1

    assert (await _acquire(admission, "s1", worker="w2", fleet_cap=1)).allowed


async def test_retiring_a_worker_releases_every_slot_it_held(admission):
    for i in range(2):
        await _acquire(admission, f"s{i}", worker="w1", fleet_cap=2)

    await admission.retire_worker("w1")

    assert (await _acquire(admission, "s2", worker="w2", fleet_cap=2)).allowed
    assert (await admission.snapshot())["active"] == 1


# --- atomicity ----------------------------------------------------------------------------


async def test_a_burst_of_concurrent_acquires_never_over_admits(admission):
    verdicts = await asyncio.gather(
        *(
            _acquire(admission, f"s{i}", tenant=f"t{i % 3}", worker=f"w{i % 4}", fleet_cap=7)
            for i in range(50)
        )
    )

    admitted = [v for v in verdicts if v.allowed]
    assert len(admitted) == 7
    assert (await admission.snapshot())["active"] == 7


async def test_concurrent_acquires_never_exceed_a_tenant_cap(admission):
    verdicts = await asyncio.gather(
        *(_acquire(admission, f"s{i}", tenant="tenant-a", tenant_cap=4) for i in range(30))
    )

    assert sum(v.allowed for v in verdicts) == 4


# --- cluster-readiness: KEYS and slots ---------------------------------------------------


def test_every_admission_key_shares_one_cluster_slot():
    slots = {key_slot(key.encode()) for key in ADMISSION_KEYS}
    assert len(slots) == 1, f"admission keys span slots {slots}: {ADMISSION_KEYS}"
    assert all(key.startswith("{stt:admission}") for key in ADMISSION_KEYS)


def test_every_script_names_its_keys_only_through_KEYS():
    from stt.streaming import fleet_admission

    for name in ("ACQUIRE_LUA", "RELEASE_LUA", "HEARTBEAT_LUA", "RETIRE_LUA", "SNAPSHOT_LUA"):
        source = getattr(fleet_admission, name)
        # No literal key name: every key a script touches arrives in KEYS.
        assert "stt:" not in source, f"{name} spells a key literally"


def test_a_worker_id_with_the_owner_separator_is_refused(admission):
    with pytest.raises(ValueError):
        asyncio.run(_acquire(admission, "s0", worker="w|1"))


# --- an injectable hash tag (tests on a shared Valkey must never touch the real keys) -----


async def test_an_injected_hash_tag_scopes_every_key(redis):
    scoped = FleetAdmission(redis, hash_tag="{stt:admission:w4-test-x}")

    await scoped.acquire(
        session_id="s0",
        tenant_id="tenant-a",
        worker_id="w1",
        worker_capacity=10,
        lease_ttl_s=TTL_S,
        fleet_cap=0,
        tenant_cap=None,
    )

    keys = await redis.keys("*")
    assert keys and all(k.startswith("{stt:admission:w4-test-x}:") for k in keys)
    assert not any(k.startswith("{stt:admission}:") for k in keys)
    assert len({key_slot(k.encode()) for k in scoped.keys}) == 1


@pytest.mark.parametrize("tag", ["stt:admission", "{}", "{a}b", ""])
def test_a_hash_tag_must_be_one_braced_tag(tag):
    with pytest.raises(ValueError):
        FleetAdmission(fakeredis.FakeAsyncRedis(), hash_tag=tag)
