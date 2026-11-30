"""TASK-1184 W3 (§5.5) — which STT worker serves a streaming session.

Two pieces:

* :func:`stable_worker_id` — the worker id is the POD NAME, so a container that restarts inside
  the same pod recognises its own sessions instead of waiting out its old id's heartbeat (G-1).
* A per-session OWNER LEASE with an epoch (fencing token), claimed by a Lua compare-and-set when
  a worker takes over an orphaned session (G-3). Two survivors sweeping the same orphan can no
  longer both take it: the first claim wins, the second sees a live lease held by another worker.

Keys (new in TASK-1184, hash-tagged per session so the script is single-slot — OD-6):

* ``stt:wo:{<sid>}:lease`` — ``"<worker_id>|<epoch>"``, ``PX`` = the worker heartbeat TTL,
  renewed on every heartbeat by the worker that holds it.
* ``stt:wo:{<sid>}:epoch`` — the monotonic epoch counter.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from typing import Any

from hope_env.service_registration import instance_id

#: TASK-1184 W8 (C-W8-3) — a retried create for a session another worker holds.
SESSION_OWNED_CODE = "STT_SESSION_OWNED"
#: TASK-1184 W8 (C-W8-3) — an owner-routed call reached a worker that does not hold the session.
SESSION_NOT_OWNED_CODE = "STT_SESSION_NOT_OWNED"
#: TASK-1184 W8 (C-W8-3) — the gateway marks a call it routed to the lease holder.
OWNER_ROUTED_HEADER = "X-Hope-Owner-Routed"
#: TASK-1184 W8 (C-W8-6) — the lease epoch STT sends on its segment and transcript writes.
SESSION_EPOCH_HEADER = "X-Hope-Session-Epoch"


class SessionOwnedError(Exception):
    """``create_session`` found a live lease another worker holds (409 ``STT_SESSION_OWNED``)."""

    code = SESSION_OWNED_CODE

    def __init__(self, session_id: str, owner_worker_id: str) -> None:
        super().__init__(f"session {session_id} is held by worker {owner_worker_id}")
        self.session_id = session_id
        self.owner_worker_id = owner_worker_id


class SessionFencedError(Exception):
    """A fenced write was refused: this worker no longer holds the session's lease."""


def stable_worker_id() -> str:
    """``stt-<pod name>`` (``HOSTNAME``, which Kubernetes sets to the pod name), else host:pid."""
    return f"stt-{instance_id()}"


def lease_key(session_id: str) -> str:
    return f"stt:wo:{{{session_id}}}:lease"


def epoch_key(session_id: str) -> str:
    return f"stt:wo:{{{session_id}}}:epoch"


#: ARGV: worker_id, ttl_ms, epoch_ttl_ms. Returns the new epoch, or 0 when another worker's lease
#: is live. A worker re-claiming its OWN lease (a restart in the same pod) is allowed.
_CLAIM = """
local current = redis.call('GET', KEYS[1])
if current then
  local holder = string.match(current, '^(.*)|')
  if holder ~= ARGV[1] then return 0 end
end
local epoch = redis.call('INCR', KEYS[2])
redis.call('PEXPIRE', KEYS[2], ARGV[3])
redis.call('SET', KEYS[1], ARGV[1] .. '|' .. epoch, 'PX', ARGV[2])
return epoch
"""

#: TASK-1184 W8 A2 (F4) — "is the lease still ours?", shared by every script that checks it.
#: Ours = the key holds our value, OR it is GONE and the epoch counter is still our epoch: the
#: lease merely expired (a late heartbeat) and nobody claimed the session since — every claim
#: INCRs the counter — so it is re-held, at the same epoch, instead of the session being torn
#: down. A lease another worker holds, or one claimed and lapsed since, is not ours.
_HELD = """
local function held(l, e, value, ttl_ms)
  -- l, e: the INDEXES of the lease and epoch keys in KEYS (every key a script touches is declared).
  local current = redis.call('GET', KEYS[l])
  if current == value then return true end
  if current then return false end
  local epoch = string.match(value, '|(%d+)$')
  if not epoch or redis.call('GET', KEYS[e]) ~= epoch then return false end
  redis.call('SET', KEYS[l], value, 'PX', ttl_ms)
  return true
end
"""

#: KEYS: lease, epoch. ARGV: worker_id, epoch, ttl_ms. 1 = renewed (or re-held), 0 = no longer
#: ours (fenced).
_RENEW = (
    _HELD
    + """
if not held(1, 2, ARGV[1] .. '|' .. ARGV[2], ARGV[3]) then return 0 end
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
"""
)

#: ARGV: worker_id, epoch. Deletes the lease only if it is still ours.
_RELEASE = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] .. '|' .. ARGV[2] then return 0 end
redis.call('DEL', KEYS[1])
return 1
"""

#: The epoch counter outlives a lease by the session-metadata lifetime (24 h), so a later claim
#: never reuses an epoch an earlier owner held.
EPOCH_TTL_MS = 24 * 60 * 60 * 1000


async def claim_session_lease(
    redis: Any, session_id: str, worker_id: str, ttl_ms: int
) -> int | None:
    """Claim ``session_id`` for ``worker_id``. The epoch, or ``None`` when another worker holds it."""
    epoch = int(
        await redis.eval(
            _CLAIM, 2, lease_key(session_id), epoch_key(session_id), worker_id, ttl_ms, EPOCH_TTL_MS
        )
    )
    return epoch or None


async def renew_session_lease(
    redis: Any, session_id: str, worker_id: str, epoch: int, ttl_ms: int
) -> bool:
    return (
        int(
            await redis.eval(
                _RENEW, 2, lease_key(session_id), epoch_key(session_id), worker_id, epoch, ttl_ms
            )
        )
        == 1
    )


async def release_session_lease(redis: Any, session_id: str, worker_id: str, epoch: int) -> bool:
    return (
        int(
            await redis.eval(
                _RELEASE, 2, lease_key(session_id), epoch_key(session_id), worker_id, epoch
            )
        )
        == 1
    )


async def renew_session_leases(redis: Any, leases: list[SessionLease]) -> tuple[float, list[Any]]:
    """TASK-1184 W8 (§1a) — renew every held lease in ONE pipeline of single-slot scripts.

    Returns ``(sent_at, results)``: the monotonic instant the renewals were sent (a lease's new
    local deadline counts from it) and, per lease, ``1`` renewed, ``0`` no longer ours, or the
    exception that one renewal raised.
    """
    pipe = redis.pipeline(transaction=False)
    for lease in leases:
        pipe.eval(
            _RENEW,
            2,
            lease_key(lease.session_id),
            epoch_key(lease.session_id),
            lease.worker_id,
            lease.epoch,
            lease.ttl_ms,
        )
    sent_at = time.monotonic()
    return sent_at, list(await pipe.execute(raise_on_error=False))


async def beat_worker_key(redis: Any, key: str, mapping: Mapping[str, str], ttl_s: float) -> None:
    """TASK-1184 W8 (§1b) — the worker hash and its EXPIRE in one pipeline (ONE key)."""
    pipe = redis.pipeline(transaction=False)
    pipe.hset(key, mapping=dict(mapping))
    pipe.expire(key, int(ttl_s))
    await pipe.execute()


def lease_holder_of(value: Any) -> str | None:
    """The worker id of a raw lease value (``"<wid>|<epoch>"``), else ``None``."""
    if value is None:
        return None
    text = value.decode() if isinstance(value, bytes) else str(value)
    holder, sep, _epoch = text.rpartition("|")
    return holder if sep and holder else None


async def read_lease_holder(redis: Any, session_id: str) -> str | None:
    """Who holds ``session_id`` right now (``None`` = nobody)."""
    return lease_holder_of(await redis.get(lease_key(session_id)))


# ---------------------------------------------------------------------------------------------
# TASK-1184 W8 (§1a) — the creator lease, held locally with a validity deadline
# ---------------------------------------------------------------------------------------------

#: KEYS: lease, epoch. ARGV: expected lease value, ttl_ms. The lease's PTTL (ms) when it is
#: still ours (re-held if it had merely expired), else -1.
_PTTL_IF_OURS = (
    _HELD
    + """
if not held(1, 2, ARGV[1], ARGV[2]) then return -1 end
return redis.call('PTTL', KEYS[1])
"""
)

#: KEYS: lease, stream, epoch. ARGV: expected lease value, ttl_ms, maxlen, then field/value
#: pairs. The new entry id, or false when the lease is not ours (fenced).
FENCED_XADD = (
    _HELD
    + """
if not held(1, 3, ARGV[1], ARGV[2]) then return false end
local args = {'XADD', KEYS[2], 'MAXLEN', '~', ARGV[3], '*'}
for i = 4, #ARGV do args[#args + 1] = ARGV[i] end
return redis.call(unpack(args))
"""
)

#: KEYS: lease, hash, epoch. ARGV: expected lease value, ttl_ms, then field/value pairs.
#: 1 written, 0 fenced.
FENCED_HSET = (
    _HELD
    + """
if not held(1, 3, ARGV[1], ARGV[2]) then return 0 end
local args = {'HSET', KEYS[2]}
for i = 3, #ARGV do args[#args + 1] = ARGV[i] end
redis.call(unpack(args))
return 1
"""
)


#: TASK-1184 W8 A2 (F5) — a final and the resume watermark it moves, in ONE script (same slot).
#: KEYS: lease, stream, epoch, hash. ARGV: expected lease value ('' = unfenced), ttl_ms, maxlen,
#: n (the number of stream ARGV items), guard field, guard value, n stream items, hash pairs.
#: The hash pairs are written only when the guard value is not below the stored one (the
#: watermark never moves back). The new entry id, or false when the lease is not ours (fenced).
FENCED_PUBLISH = (
    _HELD
    + """
if ARGV[1] ~= '' and not held(1, 3, ARGV[1], ARGV[2]) then return false end
local n = tonumber(ARGV[4])
local args = {'XADD', KEYS[2], 'MAXLEN', '~', ARGV[3], '*'}
for i = 7, 6 + n do args[#args + 1] = ARGV[i] end
local id = redis.call(unpack(args))
local stored = redis.call('HGET', KEYS[4], ARGV[5])
if not stored or tonumber(stored) <= tonumber(ARGV[6]) then
  local h = {'HSET', KEYS[4]}
  for i = 7 + n, #ARGV do h[#h + 1] = ARGV[i] end
  if #h > 2 then redis.call(unpack(h)) end
end
return id
"""
)


#: TASK-1184 W8 A4 (J2) — raise one numeric hash field, never lower it, while the lease is ours.
#: KEYS: lease, hash, epoch. ARGV: expected lease value ('' = unfenced), ttl_ms, field, value.
#: 1 = ours (written, or already as high), 0 = fenced.
FENCED_HSET_MAX = (
    _HELD
    + """
if ARGV[1] ~= '' and not held(1, 3, ARGV[1], ARGV[2]) then return 0 end
local stored = redis.call('HGET', KEYS[2], ARGV[3])
if not stored or tonumber(stored) < tonumber(ARGV[4]) then
  redis.call('HSET', KEYS[2], ARGV[3], ARGV[4])
end
return 1
"""
)


class SessionLease:
    """This worker's hold on one session: the epoch (fencing token) and a LOCAL validity deadline.

    ``deadline = renew_sent + ttl - interval``: the lease is presumed ours only until then, so a
    worker whose heartbeat stalls stops dispatching BEFORE its lease can lapse in Redis and be
    claimed by a peer. A renewal that comes back pushes the deadline on; a renewal refused (or a
    fenced write) marks the lease LOST, which calls ``on_lost`` once.
    """

    def __init__(
        self,
        *,
        session_id: str,
        worker_id: str,
        epoch: int,
        ttl_s: float,
        interval_s: float,
        on_lost: Callable[[str], None] | None = None,
        clock: Callable[[], float] = time.monotonic,
        claimed_at: float | None = None,
    ) -> None:
        self.session_id = session_id
        self.worker_id = worker_id
        self.epoch = int(epoch)
        self._ttl_s = float(ttl_s)
        self._interval_s = float(interval_s)
        self._on_lost = on_lost
        self._clock = clock
        self.lost = False
        self.deadline = (claimed_at if claimed_at is not None else clock()) + self._window_s()

    def _window_s(self) -> float:
        return max(0.0, self._ttl_s - self._interval_s)

    @property
    def value(self) -> str:
        return f"{self.worker_id}|{self.epoch}"

    @property
    def ttl_ms(self) -> int:
        return int(self._ttl_s * 1000)

    def remaining_s(self) -> float:
        return 0.0 if self.lost else self.deadline - self._clock()

    def valid(self) -> bool:
        return not self.lost and self.remaining_s() > 0

    def renewed(self, sent_at: float) -> None:
        if not self.lost:
            self.deadline = max(self.deadline, sent_at + self._window_s())

    def mark_lost(self) -> None:
        if self.lost:
            return
        self.lost = True
        if self._on_lost is not None:
            self._on_lost(self.session_id)

    async def confirm(self, redis: Any) -> bool:
        """The GET check past the deadline: still ours → the deadline follows the key's PTTL.

        A lease that is someone else's — or gone — is lost. A Redis error proves nothing either
        way, so it leaves the lease invalid but not lost (the caller retries).
        """
        if self.lost:  # W8 A2 I2 — released or lost here: never re-held by a late check
            return False
        started = self._clock()
        pttl = int(
            await redis.eval(
                _PTTL_IF_OURS,
                2,
                lease_key(self.session_id),
                epoch_key(self.session_id),
                self.value,
                self.ttl_ms,
            )
        )
        if pttl < 0:
            self.mark_lost()
            return False
        self.deadline = max(self.deadline, started + pttl / 1000.0 - self._interval_s)
        return self.valid()


def _flatten(mapping: Mapping[Any, Any]) -> list[Any]:
    out: list[Any] = []
    for field, value in mapping.items():
        out += [field, value]
    return out


def _is_tagged(key: str, session_id: str) -> bool:
    """Only the W5b keys share the lease's slot; a legacy key is never fenced (it cannot be)."""
    return key.startswith(f"stt:{{{session_id}}}:")


class FencedSessionRedis:
    """The Redis client one session writes through: its result XADD and session-hash HSET are
    checked against the session's lease IN LUA (same slot); everything else passes through.

    ``lease`` returns the session's :class:`SessionLease`, or ``None`` when the session is not
    fenced (no lease could be claimed — Redis was down at create). A refused write marks the
    lease lost and raises :class:`SessionFencedError`.
    """

    def __init__(
        self, redis: Any, session_id: str, lease: Callable[[], SessionLease | None]
    ) -> None:
        self._redis = redis
        self._session_id = session_id
        self._lease = lease

    def __getattr__(self, name: str) -> Any:
        return getattr(self._redis, name)

    def _fence(self, key: Any) -> SessionLease | None:
        lease = self._lease()
        if lease is None or not isinstance(key, str) or not _is_tagged(key, self._session_id):
            return None
        return lease

    def _refused(self, lease: SessionLease, op: str) -> SessionFencedError:
        lease.mark_lost()
        return SessionFencedError(f"{op} on session {self._session_id} refused: lease lost")

    async def xadd(
        self,
        name: Any,
        fields: Mapping[Any, Any],
        *,
        maxlen: int | None = None,
        approximate: bool = True,
        **kwargs: Any,
    ) -> Any:
        lease = self._fence(name)
        if lease is None or maxlen is None or kwargs:
            return await self._redis.xadd(
                name, fields, maxlen=maxlen, approximate=approximate, **kwargs
            )
        if lease.lost:
            raise self._refused(lease, "XADD")
        entry_id = await self._redis.eval(
            FENCED_XADD,
            3,
            lease_key(self._session_id),
            name,
            epoch_key(self._session_id),
            lease.value,
            lease.ttl_ms,
            maxlen,
            *_flatten(fields),
        )
        if not entry_id:
            raise self._refused(lease, "XADD")
        return entry_id

    async def xadd_with_marks(
        self,
        name: str,
        fields: Mapping[Any, Any],
        *,
        maxlen: int,
        hash_key: str,
        marks: Mapping[str, str],
        guard_field: str,
    ) -> Any:
        """TASK-1184 W8 A2 (F5) — XADD a final and HSET the watermark it moves, atomically.

        Fenced like :meth:`xadd` when the session holds a lease; unfenced (but still one script)
        when it does not. A pre-W5b session's keys share no slot: two plain writes.
        """
        if not (_is_tagged(name, self._session_id) and _is_tagged(hash_key, self._session_id)):
            entry_id = await self._redis.xadd(name, dict(fields), maxlen=maxlen, approximate=True)
            await self._redis.hset(hash_key, mapping=dict(marks))
            return entry_id
        lease = self._lease()
        if lease is not None and lease.lost:
            raise self._refused(lease, "XADD")
        stream_items = _flatten(fields)
        entry_id = await self._redis.eval(
            FENCED_PUBLISH,
            4,
            lease_key(self._session_id),
            name,
            epoch_key(self._session_id),
            hash_key,
            lease.value if lease is not None else "",
            lease.ttl_ms if lease is not None else 0,
            maxlen,
            len(stream_items),
            guard_field,
            marks.get(guard_field, "0"),
            *stream_items,
            *_flatten(marks),
        )
        if not entry_id:
            if lease is None:  # pragma: no cover - the unfenced script always writes
                raise SessionFencedError(f"XADD on session {self._session_id} returned nothing")
            raise self._refused(lease, "XADD")
        return entry_id

    async def hset_max(self, name: str, field: str, value: int) -> None:
        """TASK-1184 W8 A4 (J2) — raise ``field`` to ``value`` (never lower it), fenced.

        A pre-W5b session's hash shares no slot with a lease: a plain HSET.
        """
        if not _is_tagged(name, self._session_id):
            await self._redis.hset(name, field, str(int(value)))
            return
        lease = self._lease()
        if lease is not None and lease.lost:
            raise self._refused(lease, "HSET")
        written = await self._redis.eval(
            FENCED_HSET_MAX,
            3,
            lease_key(self._session_id),
            name,
            epoch_key(self._session_id),
            lease.value if lease is not None else "",
            lease.ttl_ms if lease is not None else 0,
            field,
            int(value),
        )
        if int(written) != 1 and lease is not None:
            raise self._refused(lease, "HSET")

    async def hset(
        self,
        name: Any,
        key: Any = None,
        value: Any = None,
        mapping: Mapping[Any, Any] | None = None,
        **kwargs: Any,
    ) -> Any:
        lease = self._fence(name)
        if lease is None or kwargs:
            if key is None and value is None:
                return await self._redis.hset(name, mapping=mapping, **kwargs)
            return await self._redis.hset(name, key, value, mapping=mapping, **kwargs)
        pairs: dict[Any, Any] = dict(mapping or {})
        if key is not None:
            pairs[key] = value
        if lease.lost:
            raise self._refused(lease, "HSET")
        written = await self._redis.eval(
            FENCED_HSET,
            3,
            lease_key(self._session_id),
            name,
            epoch_key(self._session_id),
            lease.value,
            lease.ttl_ms,
            *_flatten(pairs),
        )
        if int(written) != 1:
            raise self._refused(lease, "HSET")
        return len(pairs)
