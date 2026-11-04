"""One tenant connection's own breaker, rate limiter, queue and semaphore (TASK-1150 AC-18).

The provider-keyed objects on `app.state` are process-wide, so a tenant's dead endpoint used to
open the breaker for every other connection of that provider, on every tenant. A tenant-funded
request with a `connection_id` now gets a set of its own. Anything else keeps the provider-named
objects, untouched, which is what keeps platform behaviour and the effective-config refresh the
same: tenant sets live here and not in those dicts, so a refresh cannot reach them.

Sets are built on first use and held in a bounded LRU, so the number of connections a tenant can
name cannot grow this process's memory.
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from text.core.runtime_defaults import (
    PROVIDER_RPM_FLOOR,
    PROVIDER_TPM_FLOOR,
    lane_floor,
)
from text.models.requests import ProviderOverride
from text.services.circuit_breaker import CircuitBreaker
from text.services.provider_queue import ProviderQueue
from text.services.rate_limiter import RateLimitTracker
from text.services.resizable_semaphore import ResizableSemaphore

#: How many connections hold a set at once. A resource-safety bound, not a tuning knob: far past
#: the connections one pod serves in a recency window, and an evicted set only forgets its breaker
#: count and its rate window.
MAX_CONNECTION_LIMITERS = 2048


@dataclass(frozen=True)
class Limiters:
    """What admits one request. A field is `None` where the provider has no such object."""

    rate_limiter: RateLimitTracker | None
    queue: ProviderQueue | None
    breaker: CircuitBreaker | None
    semaphore: ResizableSemaphore | None
    #: Whether this set is one connection's rather than the provider's.
    tenant_scoped: bool = False


def _build(provider: str, max_concurrent: int | None) -> Limiters:
    floor = lane_floor(provider, "user")
    return Limiters(
        rate_limiter=RateLimitTracker(rpm_limit=PROVIDER_RPM_FLOOR, tpm_limit=PROVIDER_TPM_FLOOR),
        queue=ProviderQueue(max_size=floor.queue_max_size),
        breaker=CircuitBreaker(
            failure_threshold=floor.failure_threshold,
            recovery_timeout=floor.recovery_timeout_s,
            half_open_max_calls=floor.half_open_max_calls,
            reset_timeout_s=floor.reset_timeout_s,
            count_rate_limits=floor.count_rate_limits,
        ),
        semaphore=ResizableSemaphore(max_concurrent or floor.max_concurrent),
        tenant_scoped=True,
    )


class ConnectionLimiters:
    """The bounded LRU of per-connection sets. Used from the event loop only, so no lock."""

    def __init__(self, max_entries: int = MAX_CONNECTION_LIMITERS) -> None:
        self._max_entries = max_entries
        self._entries: OrderedDict[str, Limiters] = OrderedDict()

    def __len__(self) -> int:
        return len(self._entries)

    def __contains__(self, connection_id: object) -> bool:
        return connection_id in self._entries

    def get(self, connection_id: str, provider: str, max_concurrent: int | None) -> Limiters:
        """The connection's set, building it if needed and moving its ceiling if it changed.

        The semaphore is resized in place, never replaced, for the reason given in
        `services/resizable_semaphore.py`: requests already hold its permits.
        """
        entry = self._entries.get(connection_id)
        if entry is None:
            entry = _build(provider, max_concurrent)
            self._entries[connection_id] = entry
            self._evict()
        else:
            self._entries.move_to_end(connection_id)
            semaphore = entry.semaphore
            if max_concurrent and semaphore is not None and semaphore.limit != max_concurrent:
                semaphore.set_limit(max_concurrent)
        return entry

    def _evict(self) -> None:
        """Past the bound, drop the oldest set with nothing in flight, else simply the oldest.

        Dropping a busy set is safe, because its holders keep their reference and release into it.
        It costs brief extra admission for that connection, and the bound holds whatever happens.
        """
        while len(self._entries) > self._max_entries:
            newest = next(reversed(self._entries))
            victim = next(
                (
                    key
                    for key, limiters in self._entries.items()
                    if key != newest
                    and limiters.semaphore is not None
                    and limiters.semaphore.in_flight == 0
                ),
                next(iter(self._entries)),
            )
            del self._entries[victim]


def connection_limiters(state: Any) -> ConnectionLimiters:
    """The process's store, materialised onto ``state`` once, as `live_lane_semaphore` is."""
    store = getattr(state, "connection_limiters", None)
    if not isinstance(store, ConnectionLimiters):
        store = ConnectionLimiters()
        state.connection_limiters = store
    return store


def limiters_for(
    state: Any,
    provider: str,
    connection: ProviderOverride | None,
    *,
    rate_limiters: Mapping[str, RateLimitTracker],
    queues: Mapping[str, ProviderQueue],
    breakers: Mapping[str, CircuitBreaker],
    semaphores: Mapping[str, ResizableSemaphore],
) -> Limiters:
    """What admits a request: its tenant connection's own set, else the provider's objects."""
    if connection is not None and connection.funding == "tenant" and connection.connection_id:
        return connection_limiters(state).get(
            connection.connection_id, provider, connection.max_concurrent
        )
    return Limiters(
        rate_limiter=rate_limiters.get(provider),
        queue=queues.get(provider),
        breaker=breakers.get(provider),
        semaphore=semaphores.get(provider),
    )
