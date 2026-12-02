"""Fleet-wide streaming admission in Redis (TASK-1184 W4, AC-5).

Admission used to be per pod: :class:`~stt.streaming.capacity_guard.CapacityGuard`
counts the sessions of ONE process, so N replicas admitted N x the cap and no
tenant could be bounded across the fleet. This module is the fleet decision.
``CapacityGuard`` stays as the local safety bound of one process.

THE MODEL
---------
A session holds a **lease**: a member of one sorted set scored by its expiry.
Nothing has to remember to decrement a counter, so a crash cannot leak a slot.

* The worker **heartbeat** (``SessionManager._heartbeat_loop``, beside
  ``stt:worker:{wid}``) re-asserts the sessions the worker still holds. That
  renews their leases, restores any Redis lost, and releases leases the worker no
  longer holds.
* A worker whose heartbeat expires is **dead**: the next script to run releases
  every lease it owned. A lease nobody renews expires by its own TTL.
* The fleet limit is ``stt.capacity.maxStreams`` when set (> 0). Otherwise it is
  the sum of the capacities the LIVE workers declare (each worker's execution
  profile, or the ``stt.streaming.maxConcurrent`` override). The fleet then grows
  and shrinks with the pods.
* The per-tenant limit arrives on the create request, already resolved by the
  gateway (``stt.capacity.perTenantMaxStreams``, tenant → SYSTEM). ``None`` or 0
  means no per-tenant cap.

CLUSTER READINESS
-----------------
Every key lives under the ``{stt:admission}`` hash tag, so all of them map to one
slot. Every script receives all five keys in ``KEYS`` and spells none of them.
A tenant's count is a FIELD of one hash rather than a key of its own: reclaiming
another tenant's expired lease must never touch an undeclared key.

TIME
----
Scores are wall-clock milliseconds from the caller (``clock``), because leases are
compared across pods. The heartbeat TTL (tens of seconds) dwarfs NTP skew.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

import structlog

logger = structlog.get_logger(__name__)

#: The hash tag every admission key shares (one cluster slot).
ADMISSION_HASH_TAG = "{stt:admission}"

AdmissionKeys = tuple[str, str, str, str, str]


def admission_keys(hash_tag: str = ADMISSION_HASH_TAG) -> AdmissionKeys:
    """KEYS[1..5] under ``hash_tag``, in the order every script reads them.

    The tag is injectable so a test on a shared Valkey runs under its own tag and never
    touches the real ``{stt:admission}`` keys. It must be ONE braced, non-empty tag that
    ends the prefix (``{...}``), or the keys would not share a cluster slot.
    """
    if not (
        len(hash_tag) > 2
        and hash_tag.startswith("{")
        and hash_tag.endswith("}")
        and "{" not in hash_tag[1:]
        and "}" not in hash_tag[:-1]
    ):
        raise ValueError(f"hash_tag must be one braced, non-empty tag like '{{x}}': {hash_tag!r}")
    return (
        f"{hash_tag}:leases",  # ZSET  session_id -> lease expiry (ms)
        f"{hash_tag}:owners",  # HASH  session_id -> "worker_id|tenant_id"
        f"{hash_tag}:tenants",  # HASH  tenant_id -> live lease count
        f"{hash_tag}:workers",  # ZSET  worker_id -> heartbeat expiry (ms)
        f"{hash_tag}:capacity",  # HASH  worker_id -> declared max streams
    )


#: The production keys.
ADMISSION_KEYS: AdmissionKeys = admission_keys()


def admission_addrs_key(hash_tag: str = ADMISSION_HASH_TAG) -> str:
    """TASK-1184 W8 (C-W8-2) — ``{stt:admission}:addrs``, same slot as the five script keys."""
    admission_keys(hash_tag)  # the same tag validation
    return f"{hash_tag}:addrs"


def admission_open_key(hash_tag: str = ADMISSION_HASH_TAG) -> str:
    """TASK-1184 W8 A7 (#77) — ``{stt:admission}:open``, SET of the OPEN session ids.

    Added at create, removed at a terminal end (close, cancel, unrecoverable): the recovery
    sweep's index, so a sweep costs O(open sessions) instead of a SCAN of every retained hash.
    ``:owners`` cannot serve: the admission sweep releases a dead worker's entries, so exactly the
    orphans a recovery sweep is looking for leave it. STT-only; the gateway never reads it.
    """
    admission_keys(hash_tag)  # the same tag validation
    return f"{hash_tag}:open"


#: The owner value separator. Worker and tenant ids may not contain it.
_SEP = "|"

#: How many expired leases one script reclaims, so a backlog after a long outage
#: cannot turn one acquire into an unbounded loop. The rest go on the next call.
_SWEEP_BATCH = 512

_PRELUDE = f"""
local LEASES, OWNERS, TENANTS, WORKERS, CAPACITY = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]

local function split_owner(owner)
  local sep = string.find(owner, '{_SEP}', 1, true)
  return string.sub(owner, 1, sep - 1), string.sub(owner, sep + 1)
end

local function release_one(sid)
  local owner = redis.call('HGET', OWNERS, sid)
  local removed = redis.call('ZREM', LEASES, sid)
  redis.call('HDEL', OWNERS, sid)
  if owner and removed == 1 then
    local _, tid = split_owner(owner)
    if redis.call('HINCRBY', TENANTS, tid, -1) <= 0 then
      redis.call('HDEL', TENANTS, tid)
    end
  end
  return removed
end

local function add_lease(sid, wid, tid, expiry)
  redis.call('ZADD', LEASES, expiry, sid)
  redis.call('HSET', OWNERS, sid, wid .. '{_SEP}' .. tid)
  redis.call('HINCRBY', TENANTS, tid, 1)
end

local function sweep(now)
  local expired = redis.call('ZRANGEBYSCORE', LEASES, '-inf', now, 'LIMIT', 0, {_SWEEP_BATCH})
  for _, sid in ipairs(expired) do release_one(sid) end
  local dead = redis.call('ZRANGEBYSCORE', WORKERS, '-inf', now)
  if #dead > 0 then
    local is_dead = {{}}
    for _, wid in ipairs(dead) do
      is_dead[wid] = true
      redis.call('ZREM', WORKERS, wid)
      redis.call('HDEL', CAPACITY, wid)
    end
    local owners = redis.call('HGETALL', OWNERS)
    for i = 1, #owners, 2 do
      local wid = split_owner(owners[i + 1])
      if is_dead[wid] then release_one(owners[i]) end
    end
  end
end

local function beat(wid, now, capacity, ttl_ms)
  redis.call('ZADD', WORKERS, now + ttl_ms, wid)
  redis.call('HSET', CAPACITY, wid, capacity)
end

local function fleet_capacity()
  local total = 0
  for _, wid in ipairs(redis.call('ZRANGE', WORKERS, 0, -1)) do
    total = total + (tonumber(redis.call('HGET', CAPACITY, wid)) or 0)
  end
  return total
end
"""

#: ARGV: now_ms, session_id, tenant_id, worker_id, lease_ms, fleet_cap (0 = live
#: worker capacity), tenant_cap (0 = none), worker_capacity.
#: Returns {allowed 0|1, scope, used, limit}.
ACQUIRE_LUA = (
    _PRELUDE
    + """
local now, sid, tid, wid = tonumber(ARGV[1]), ARGV[2], ARGV[3], ARGV[4]
local lease_ms, fleet_cap, tenant_cap = tonumber(ARGV[5]), tonumber(ARGV[6]), tonumber(ARGV[7])
beat(wid, now, ARGV[8], lease_ms)
sweep(now)
local limit = fleet_cap
if limit <= 0 then limit = fleet_capacity() end
local held = redis.call('HGET', OWNERS, sid)
if held then
  -- The same session again (a retried create, a recovery on another worker): it
  -- keeps its slot and its tenant, and is never refused by the cap it is part of.
  local _, held_tid = split_owner(held)
  redis.call('ZADD', LEASES, now + lease_ms, sid)
  redis.call('HSET', OWNERS, sid, wid .. '|' .. held_tid)
  return {1, 'held', redis.call('ZCARD', LEASES), limit}
end
local used = redis.call('ZCARD', LEASES)
if used >= limit then return {0, 'fleet', used, limit} end
if tenant_cap > 0 then
  local tenant_used = tonumber(redis.call('HGET', TENANTS, tid) or '0')
  if tenant_used >= tenant_cap then return {0, 'tenant', tenant_used, tenant_cap} end
end
add_lease(sid, wid, tid, now + lease_ms)
return {1, 'admitted', used + 1, limit}
"""
)

#: ARGV: session_id, worker_id. Releases only a lease that worker still owns.
RELEASE_LUA = (
    _PRELUDE
    + """
local owner = redis.call('HGET', OWNERS, ARGV[1])
if not owner then return 0 end
local wid = split_owner(owner)
if wid ~= ARGV[2] then return 0 end
return release_one(ARGV[1])
"""
)

#: ARGV: now_ms, worker_id, worker_capacity, lease_ms, started_at_ms, then pairs
#: (session_id, tenant_id) of every session the worker holds. Returns the active count.
HEARTBEAT_LUA = (
    _PRELUDE
    + """
local now, wid, lease_ms, started_at = tonumber(ARGV[1]), ARGV[2], tonumber(ARGV[4]), tonumber(ARGV[5])
beat(wid, now, ARGV[3], lease_ms)
sweep(now)
local mine = {}
for i = 6, #ARGV, 2 do
  local sid, tid = ARGV[i], ARGV[i + 1]
  mine[sid] = true
  local owner = redis.call('HGET', OWNERS, sid)
  if owner then
    local _, held_tid = split_owner(owner)
    redis.call('ZADD', LEASES, now + lease_ms, sid)
    redis.call('HSET', OWNERS, sid, wid .. '|' .. held_tid)
  else
    add_lease(sid, wid, tid, now + lease_ms)
  end
end
-- A lease this worker owns but no longer listed is a leak, unless it was taken
-- after the list was read (its expiry is then later than started_at + lease_ms).
local owners = redis.call('HGETALL', OWNERS)
for i = 1, #owners, 2 do
  local sid = owners[i]
  local owner_wid = split_owner(owners[i + 1])
  if owner_wid == wid and not mine[sid] then
    local score = tonumber(redis.call('ZSCORE', LEASES, sid) or '0')
    if score < started_at + lease_ms then release_one(sid) end
  end
end
return redis.call('ZCARD', LEASES)
"""
)

#: ARGV: worker_id. A clean shutdown gives every slot back at once.
RETIRE_LUA = (
    _PRELUDE
    + """
local wid = ARGV[1]
local released = 0
local owners = redis.call('HGETALL', OWNERS)
for i = 1, #owners, 2 do
  if split_owner(owners[i + 1]) == wid then released = released + release_one(owners[i]) end
end
redis.call('ZREM', WORKERS, wid)
redis.call('HDEL', CAPACITY, wid)
return released
"""
)

#: ARGV: now_ms. Read-only apart from the sweep. Returns {active, fleet_capacity}.
SNAPSHOT_LUA = (
    _PRELUDE
    + """
sweep(tonumber(ARGV[1]))
return {redis.call('ZCARD', LEASES), fleet_capacity()}
"""
)


AdmissionScope = Literal["admitted", "held", "fleet", "tenant"]


@dataclass(frozen=True)
class AdmissionVerdict:
    """One admission decision. ``used``/``limit`` belong to the scope that decided."""

    allowed: bool
    scope: AdmissionScope
    used: int
    limit: int


def _check_id(name: str, value: str) -> None:
    if not value or _SEP in value:
        raise ValueError(f"{name} must be non-empty and must not contain {_SEP!r}: {value!r}")


def _ms(seconds: float) -> int:
    return int(seconds * 1000)


def _text(value: Any) -> str:
    return value.decode() if isinstance(value, bytes) else str(value)


class FleetAdmission:
    """The fleet admission counters for one Redis client (``redis.asyncio``).

    Every method is ONE script call, hence atomic across every pod. Errors are
    raised to the caller, which decides the fail posture (``SessionManager``
    falls back to its local ``CapacityGuard``).
    """

    def __init__(
        self,
        redis: Any,
        *,
        clock: Callable[[], float] = time.time,
        hash_tag: str = ADMISSION_HASH_TAG,
    ) -> None:
        self._redis = redis
        self._clock = clock
        self.keys = admission_keys(hash_tag)
        #: TASK-1184 W8 (C-W8-2) — HASH worker_id -> ``http://<POD_IP>:8861``, written by the
        #: admission beat, removed when the worker drains or retires. Not one of the five script
        #: KEYS: no script reads it, only the gateway (owner routing, placement).
        self.addrs_key = admission_addrs_key(hash_tag)

    async def _eval(self, script: str, *args: object) -> Any:
        return await self._redis.eval(script, len(self.keys), *self.keys, *args)

    async def publish_address(self, worker_id: str, addr: str) -> None:
        _check_id("worker_id", worker_id)
        await self._redis.hset(self.addrs_key, worker_id, addr)

    async def withdraw_address(self, worker_id: str) -> None:
        await self._redis.hdel(self.addrs_key, worker_id)

    async def prune_dead_addresses(self) -> int:
        """TASK-1184 W8 A8 (lab #78) — drop addresses whose worker heartbeat has lapsed.

        A force-killed pod (SIGKILL, OOM, node loss) never runs ``withdraw_address``, so its
        field stayed in ``:addrs`` forever. The gateway already ignores it (it places and routes
        only on live ``:workers``), but the hash grew by one field per dead pod. Two reads per
        beat: the addressed workers and the live ones (both sized by the fleet, not by sessions).
        """
        addressed = await self._redis.hkeys(self.addrs_key)
        if not addressed:
            return 0
        workers_key = self.keys[3]
        # Both sides decoded: STT's streaming client has decode_responses=False (A8b, lab 1755).
        live = {
            m.decode() if isinstance(m, bytes) else m
            for m in await self._redis.zrangebyscore(workers_key, f"({_ms(self._clock())}", "+inf")
        }
        dead = [w for w in addressed if (w.decode() if isinstance(w, bytes) else w) not in live]
        if not dead:
            return 0
        return int(await self._redis.hdel(self.addrs_key, *dead))

    async def live_workers(self) -> int:
        """Workers whose admission heartbeat has not expired (the ``:workers`` ZSET)."""
        workers_key = self.keys[3]
        return int(await self._redis.zcount(workers_key, f"({_ms(self._clock())}", "+inf"))

    async def acquire(
        self,
        *,
        session_id: str,
        tenant_id: str,
        worker_id: str,
        worker_capacity: int,
        lease_ttl_s: float,
        fleet_cap: int,
        tenant_cap: int | None,
    ) -> AdmissionVerdict:
        _check_id("session_id", session_id)
        _check_id("tenant_id", tenant_id)
        _check_id("worker_id", worker_id)
        raw = await self._eval(
            ACQUIRE_LUA,
            _ms(self._clock()),
            session_id,
            tenant_id,
            worker_id,
            _ms(lease_ttl_s),
            max(0, int(fleet_cap)),
            max(0, int(tenant_cap or 0)),
            max(0, int(worker_capacity)),
        )
        allowed, scope, used, limit = raw
        return AdmissionVerdict(
            allowed=int(allowed) == 1,
            scope=_text(scope),  # type: ignore[arg-type]
            used=int(used),
            limit=int(limit),
        )

    async def release(self, session_id: str, *, worker_id: str) -> bool:
        return int(await self._eval(RELEASE_LUA, session_id, worker_id)) == 1

    async def heartbeat(
        self,
        *,
        worker_id: str,
        worker_capacity: int,
        lease_ttl_s: float,
        sessions: Mapping[str, str] | None = None,
        started_at: float | None = None,
    ) -> int:
        """Re-assert ``sessions`` (session id → tenant id) as held by ``worker_id``.

        ``started_at`` is when the caller read its session list (default: now). A
        lease taken after it is never released as a leak by this call.
        """
        _check_id("worker_id", worker_id)
        now = self._clock()
        pairs: list[str] = []
        for session_id, tenant_id in (sessions or {}).items():
            _check_id("session_id", session_id)
            _check_id("tenant_id", tenant_id)
            pairs += [session_id, tenant_id]
        return int(
            await self._eval(
                HEARTBEAT_LUA,
                _ms(now),
                worker_id,
                max(0, int(worker_capacity)),
                _ms(lease_ttl_s),
                _ms(now if started_at is None else started_at),
                *pairs,
            )
        )

    async def retire_worker(self, worker_id: str) -> int:
        return int(await self._eval(RETIRE_LUA, worker_id))

    async def snapshot(self) -> dict[str, int]:
        active, capacity = await self._eval(SNAPSHOT_LUA, _ms(self._clock()))
        return {"active": int(active), "fleet_capacity": int(capacity)}
