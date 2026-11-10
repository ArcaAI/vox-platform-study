"""EnginePool — one lazily built engine per runtime key, admitted by GiB, with pins and kinds.

The service holds no per-stream state: every request names a model, the gateway resolves
it to a ``ResolvedServingSpec``, and the pool maps ``runtimeKey`` → a resident vLLM engine.
That is what lets N identical replicas sit behind one Service.

What a POOL is (TASK-1021 C-4): this process serves exactly one entry of ``vllm.pools`` —
the one ``VLLM_POOL`` names — read through :class:`PoolConfig` at EVERY admission, so a
platform-admin change applies without a restart.

* **Kinds.** ``spec.kind`` outside ``accepted_kinds`` is refused
  (``ModelNotServable("KIND_NOT_ACCEPTED")``) before anything loads — an ``asr`` pool never
  builds an LLM because a client named one.
* **GiB admission.** An engine is admitted while ``Σ resident + loading vramGiB + new ≤
  vram_budget_gib`` and the engine count stays within ``max_resident``. Otherwise the
  least-recently-used IDLE, UNPINNED engines are evicted, oldest first, until it fits; if
  even evicting every candidate would not make room, NOTHING is evicted and the request is
  refused (``EngineCapacityError`` → 503 + Retry-After) — never an eviction mid-decode, and
  never an eviction for an ask that fails anyway. A spec larger than the whole budget is
  refused by name (``VRAM_BUDGET_EXCEEDED``).
* **Pins are SLUGS.** ``warm_pins`` / ``refresh_pins`` resolve the pool's pinned slugs
  against the SYSTEM tenant (a pin is platform configuration, never a customer's row) and
  load them; the pinned set is the runtime keys those slugs resolve to NOW. A row edit
  changes its runtime key (``<id>:v<version>``), so every refresh re-resolves: the new key
  is warmed and pinned, the old one becomes an ordinary evictable engine. A pinned runtime
  key is never evicted.
* **Release before build.** Evicted engines are shut down INSIDE the (shielded) load task,
  before the new engine builds: vLLM checks free GPU memory at startup, and the evicted
  engine-core holds its share until shutdown returns. Until then the victims still count
  against the budget, and a caller that goes away cannot interrupt the release.
* **Lazy + single-flight.** Everything else loads on first use; concurrent first requests
  share ONE load, shielded so a client disconnect never cancels a load others wait on.
* **Fresh at build.** ``before_build`` (the control-plane pull) is awaited before every build.
* **Saturation.** A lease beyond ``maxNumSeqs × inflight_factor`` on one engine is refused
  (``EngineSaturatedError`` → 429 + Retry-After): past that the request would only queue
  inside vLLM, and the caller can retry against another replica sooner.
* **Fail closed on drift.** One runtime key must always mean one set of WEIGHTS: a request
  that reuses a resident key for different weights (path, source, checksum, format,
  dtype, quantization, context length, owner) is refused. Engine SIZING is not part of the
  runtime key — it is the engine's SHAPE, compared separately (below).
* **Re-warm on a shape change (TASK-1165 AC-4).** Every engine records the shape it was
  BUILT with (``engine_shape``: ``vram_gib``, ``max_num_seqs``, ``enforce_eager``, normalised
  as the backend builds it). A lease or a pin refresh that brings a resident runtime key at
  another shape re-warms that engine, on this replica alone. If the budget holds both
  engines, the new one builds beside the old, which keeps serving; new leases then go to the
  new engine and the old one drains (``unload_drain_s``) and shuts down. Otherwise every lease
  on the key is refused (``EngineReloadingError`` → 503 ``model_reloading``) while the old
  engine drains, shuts down, and the new one is admitted and built. ``warm`` (and so a pin
  refresh) waits for the re-warm. A failed rebuild leaves the model ABSENT (the old engine
  goes too), logs ``vllm.engine.reload_failed``, and that runtime key at that shape is refused
  ``ENGINE_RELOAD_FAILED`` without a build until its spec changes again — never a crash loop.
  ``hope_vllm_engine_rewarms_total{result}`` counts them. The snapshot lists ``reloading[]``.
* **Failures are not cached.** A NAMED refusal (``EngineBuildRefused``) keeps its code
  through the pool, so the HTTP layer answers with the reason.
* **Unload (TASK-1164 AC-4).** ``unload(runtime_key)`` stops admitting new leases on that
  engine (``EngineUnloadingError`` → 503 ``model_unloading``), waits for the leases already
  held up to ``unload_drain_s``, then shuts the engine down through the same shared,
  shielded ``_shutdown`` an LRU eviction uses — once it returns, the GPU memory is free.
  Past the drain window the remaining leases are DROPPED (the C-2 ``force`` semantics): the
  engine goes anyway, and those decodes fail. Until its shutdown completes the engine still
  counts against the budget, and it is never picked as an LRU victim. A pinned engine is
  unloaded only with ``force``. Concurrent unloads of one key share one attempt.
* **Evict is declarative (OD-2).** ``apply_evictions`` (run after every control-plane
  refresh) unloads every resident engine whose row is the SYSTEM row of a slug in the
  pool's ``evict`` — matched by slug AND owner, so every version of the platform row goes
  (an edited row leaves its old runtime key resident) and a tenant's own row of the same
  slug is never touched — and ``_acquire`` refuses to load such a row while it is listed.
  No gateway call: an evicted row that was deleted meanwhile still leaves the GPU.
* **Residency listener.** ``on_residency_change`` is called after every load and every
  unload, so the heartbeat reports a change at once rather than on its next tick.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from hope_obs import get_logger
from prometheus_client import Counter

from hope_vllm.core import metrics
from hope_vllm.core.pools import PoolConfig
from hope_vllm.core.serving_spec_client import ModelNotServable
from hope_vllm.engine.base import (
    DEFAULT_MAX_NUM_SEQS,
    EngineBuildRefused,
    EngineFactory,
    WhisperEngine,
)
from hope_vllm.spec import ResolvedServingSpec

logger = get_logger(__name__)

#: Re-warms after a shape change, by result (swapped | rebuilt | failed | cancelled). No
#: tenant and no model label: a re-warm is platform configuration taking effect.
ENGINE_REWARMS_TOTAL = Counter(
    "hope_vllm_engine_rewarms_total",
    "Engines re-warmed after an engine-shape change, by result",
    ["result"],
)

#: The reserved platform-configuration tenant. Pins resolve here, and only here.
SYSTEM_TENANT_ID = "00000000-0000-0000-0000-000000000000"

#: The code of a load failure the backend did not name.
ENGINE_LOAD_FAILED = "ENGINE_LOAD_FAILED"
#: Build refusals that are facts about the MODEL (TASK-1164: the row's family does not fit
#: its weights), so the HTTP layer answers 409, never a 503 a caller would retry.
NOT_SERVABLE_BUILD_CODES = frozenset({"FAMILY_UNSUPPORTED", "SAMPLE_RATE_UNSUPPORTED"})

#: The code of a refusal for a model this replica is unloading, or that the pool evicts.
MODEL_UNLOADING = "model_unloading"
MODEL_RELOADING = "model_reloading"
#: The code of a refusal for a runtime key whose re-warm to this shape failed.
ENGINE_RELOAD_FAILED = "ENGINE_RELOAD_FAILED"

#: How long an unload waits for held leases before dropping them. Below the k8s default
#: terminationGracePeriodSeconds, like the process drain; a 30 s window decodes well under it.
UNLOAD_DRAIN_S = 25.0
_UNLOAD_POLL_S = 0.02


class EngineCapacityError(RuntimeError):
    """The new engine does not fit, and evicting every idle unpinned engine would not help."""


def _lease_cap(spec: ResolvedServingSpec, config: PoolConfig) -> int:
    """Leases one engine accepts: the saturation check AND ``hope_vllm_inflight_limit``."""
    return _cap(spec, config.inflight_factor)


def _cap(spec: ResolvedServingSpec, inflight_factor: int) -> int:
    return (spec.engine.max_num_seqs or DEFAULT_MAX_NUM_SEQS) * inflight_factor


class EngineSaturatedError(RuntimeError):
    """The engine already holds ``maxNumSeqs × inflight_factor`` leases."""


class EngineLoadError(RuntimeError):
    """The backend failed to build the engine; ``code`` names why (503)."""

    def __init__(self, message: str, *, code: str = ENGINE_LOAD_FAILED) -> None:
        super().__init__(message)
        self.code = code


class RuntimeKeySpecMismatchError(RuntimeError):
    """A runtime key already bound to one spec was requested with another."""


class EngineUnloadingError(EngineLoadError):
    """The engine is being unloaded, or its row is evicted from this pool (503 + Retry-After).

    An :class:`EngineLoadError` on purpose: the OpenAI route renders every load error as a
    503 carrying its ``code``, so this lands as ``model_unloading`` with no route change.
    """

    def __init__(self, message: str) -> None:
        super().__init__(message, code=MODEL_UNLOADING)


class EngineReloadingError(EngineLoadError):
    """The engine is being re-warmed to a new shape and this replica cannot serve it meanwhile."""

    def __init__(self, message: str) -> None:
        super().__init__(message, code=MODEL_RELOADING)


class EngineNotResidentError(LookupError):
    """``unload`` named a runtime key that is not resident on this replica."""


class EnginePinnedError(RuntimeError):
    """``unload`` without ``force`` named a pinned engine."""


def weights_identity(spec: ResolvedServingSpec) -> tuple[object, ...]:
    """What a runtime key PINS: the weights and how they load — never engine sizing."""
    return (
        spec.slug,
        spec.kind,
        # TASK-1164 C-1 (lane F adds the field): a family change on one key is a different
        # prompt path, so it is refused like a weights change. `getattr` only until lane F's
        # `spec.py` lands beside this; then it is `spec.family`.
        getattr(spec, "family", None),
        spec.tenant_id,
        spec.local_path,
        spec.source_uri,
        spec.source_revision,
        spec.checksum,
        spec.format,
        spec.compute_type,
        spec.quantization,
        spec.max_model_len,
    )


def engine_shape(spec: ResolvedServingSpec) -> dict[str, Any]:
    """The engine SIZE ``spec`` builds — normalised exactly as the backend applies it."""
    return {
        "vram_gib": float(spec.engine.vram_gib),
        "max_num_seqs": spec.engine.max_num_seqs or DEFAULT_MAX_NUM_SEQS,
        "enforce_eager": bool(spec.engine.enforce_eager),
    }


@dataclass
class _Resident:
    engine: WhisperEngine
    spec: ResolvedServingSpec
    load_seconds: float
    inflight: int = 0
    last_used: float = 0.0
    #: The one shutdown of this engine, shared by every caller (release, close).
    shutdown_task: asyncio.Task[None] | None = None


@dataclass
class _Reload:
    """One re-warm of a runtime key to a new shape."""

    old: _Resident
    to_spec: ResolvedServingSpec
    #: The old engine keeps serving (there is room for both) — until a build fails.
    serving: bool
    task: asyncio.Task[None] | None = None
    #: The old engine's shutdown has returned: it no longer counts against the budget.
    old_released: bool = False


@dataclass(frozen=True)
class _ReloadFailure:
    shape: dict[str, Any]
    message: str


class EnginePool:
    def __init__(
        self,
        factory: EngineFactory,
        *,
        pool_config: Callable[[], PoolConfig],
        before_build: Callable[[], Awaitable[None]] | None = None,
        clock: Callable[[], float] = time.monotonic,
        unload_drain_s: float = UNLOAD_DRAIN_S,
        on_residency_change: Callable[[], None] | None = None,
    ) -> None:
        self._factory = factory
        self._pool_config = pool_config
        self._before_build = before_build
        self._clock = clock
        self._lock = asyncio.Lock()
        self._resident: dict[str, _Resident] = {}
        self._loading: dict[str, asyncio.Task[_Resident]] = {}
        self._loading_specs: dict[str, ResolvedServingSpec] = {}
        #: Evicted engines whose shutdown has not completed — still on the GPU.
        self._releasing: dict[str, _Resident] = {}
        #: pinned slug → the spec it resolves to NOW (SYSTEM tenant).
        self._pin_specs: dict[str, ResolvedServingSpec] = {}
        #: runtime key → its one unload attempt (draining, then shutting down).
        self._unloading: dict[str, asyncio.Task[bool]] = {}
        self._unload_drain_s = unload_drain_s
        self._on_residency_change = on_residency_change
        #: runtime key → its re-warm in progress.
        self._reloading: dict[str, _Reload] = {}
        #: runtime key → the shape whose re-warm failed (refused until the spec changes).
        self._reload_failed: dict[str, _ReloadFailure] = {}
        #: Engines holding ≥ 1 lease, wherever they are (a forced unload or a timed-out
        #: re-warm drain forgets an engine whose leases ``hope_vllm_inflight`` still counts).
        self._held: dict[int, _Resident] = {}
        #: The ``inflight_factor`` the last admission read; the limit gauge uses it, so it
        #: never parses the pool config itself.
        self._inflight_factor: int | None = None

    # ── public ──────────────────────────────────────────────────────────────

    @asynccontextmanager
    async def lease(
        self,
        spec: ResolvedServingSpec,
        *,
        enforce_saturation: bool = True,
        wait_for_reload: bool = False,
    ) -> AsyncIterator[WhisperEngine]:
        """Hold the engine for ``spec`` for one decode; it cannot be evicted meanwhile.

        Raises :class:`EngineSaturatedError` when the engine is already at its lease cap
        (``enforce_saturation=False`` for a warm, which decodes nothing), and
        :class:`EngineReloadingError` while the key re-warms without room for both engines
        (``wait_for_reload=True`` waits for the re-warm instead).
        """
        resident = await self._acquire(spec, enforce_saturation, wait_for_reload)
        inflight = metrics.INFLIGHT.labels(model=spec.slug)
        inflight.inc()
        try:
            yield resident.engine
        finally:
            inflight.dec()
            resident.inflight -= 1
            resident.last_used = self._clock()
            if resident.inflight == 0:
                self._held.pop(id(resident), None)
                if not self._accepting(resident):  # its last counted lease: its cap goes
                    self._publish_inflight_limit(resident.spec.slug)

    async def warm(self, spec: ResolvedServingSpec) -> tuple[float, bool]:
        """Load ``spec`` if needed; returns ``(load_seconds, already_resident)``."""
        current = self._resident.get(spec.runtime_key)
        already = current is not None and engine_shape(current.spec) == engine_shape(spec)
        async with self.lease(spec, enforce_saturation=False, wait_for_reload=True):
            resident = self._resident[spec.runtime_key]
        return resident.load_seconds, already

    @property
    def _pinned(self) -> set[str]:
        return {spec.runtime_key for spec in self._pin_specs.values()}

    async def warm_pins(self, resolve: Callable[[str], Awaitable[ResolvedServingSpec]]) -> None:
        """Startup: resolve and load every pin. Raises on the first failure."""
        await self.refresh_pins(resolve)

    async def refresh_pins(self, resolve: Callable[[str], Awaitable[ResolvedServingSpec]]) -> None:
        """Re-resolve the pool's pinned SLUGS and load what they resolve to now.

        ``resolve`` maps a slug to its spec for the SYSTEM tenant (the caller binds it). Each
        slug is resolved INDEPENDENTLY: one that fails (its row deleted, disabled or
        unpublished; a gateway fault) keeps its PREVIOUS spec if it had one — the engine in
        force keeps serving — and is dropped otherwise, while every other slug moves on. The
        pinned set is then replaced BEFORE anything loads, so a key a slug no longer resolves
        to (an edited row, or a slug dropped from ``pins``) is evictable to make room for the
        new one. Every pin is then warmed, each independently.

        Raises the FIRST failure (resolve or warm) only after all of that is done, so the
        startup warm-up still fails closed while a refresh never lets one bad pin strand the
        others.
        """
        failures: list[Exception] = []
        resolved: dict[str, ResolvedServingSpec] = {}
        for slug in self._pool_config().pins:
            try:
                resolved[slug] = await resolve(slug)
            except Exception as exc:  # noqa: BLE001 — collected, re-raised at the end
                failures.append(exc)
                logger.warning("vllm.pins.resolve_failed", slug=slug, error_type=type(exc).__name__)
                previous = self._pin_specs.get(slug)
                if previous is not None:
                    resolved[slug] = previous
        released = self._pinned - {spec.runtime_key for spec in resolved.values()}
        self._pin_specs = resolved
        for key in sorted(released):
            logger.info("vllm.engine.unpinned", runtime_key=key)
        for slug, spec in resolved.items():
            try:
                _, already = await self.warm(spec)
            except Exception as exc:  # noqa: BLE001 — collected, re-raised at the end
                failures.append(exc)
                logger.warning("vllm.pins.warm_failed", slug=slug, error_type=type(exc).__name__)
                continue
            if not already:
                logger.info("vllm.engine.pinned", slug=slug, runtime_key=spec.runtime_key)
        if failures:
            raise failures[0]

    def inflight(self, runtime_key: str) -> int:
        """Leases currently held on ``runtime_key`` (0 when not resident)."""
        resident = self._resident.get(runtime_key)
        return resident.inflight if resident is not None else 0

    def pending_pins(self) -> list[tuple[str, str]]:
        """``(slug, kind)`` of every pin resolved but not (yet) resident."""
        return [
            (spec.slug, spec.kind)
            for spec in self._pin_specs.values()
            if spec.runtime_key not in self._resident
        ]

    def resident_keys(self, slug: str, owner: str) -> list[str]:
        """Runtime keys of every resident engine of ``owner``'s row of ``slug`` (any version)."""
        return sorted(
            key
            for key, r in self._resident.items()
            if r.spec.slug == slug and r.spec.tenant_id == owner
        )

    def is_pinned(self, runtime_key: str) -> bool:
        return runtime_key in self._pinned

    async def unload(self, runtime_key: str, *, force: bool = False, reason: str = "admin") -> bool:
        """Drain, then shut down the engine of ``runtime_key``. Returns whether it DRAINED
        (``False``: leases were still held when the drain window closed, and were dropped).

        Raises :class:`EngineNotResidentError` when it is not resident, and
        :class:`EnginePinnedError` for a pinned engine without ``force``. A caller that goes
        away does not interrupt the unload; a second caller awaits the same attempt. A
        re-warm of the key in progress finishes first; what it leaves resident is unloaded.
        """
        reload = self._reloading.get(runtime_key)
        if reload is not None and reload.task is not None:
            await asyncio.shield(reload.task)
        async with self._lock:
            task = self._unloading.get(runtime_key)
            if task is None:
                resident = self._resident.get(runtime_key)
                if resident is None:
                    raise EngineNotResidentError(runtime_key)
                if not force and runtime_key in self._pinned:
                    raise EnginePinnedError(runtime_key)
                task = asyncio.create_task(self._unload(resident, reason))
                self._unloading[runtime_key] = task
                self._publish_inflight_limit(resident.spec.slug)
        return await asyncio.shield(task)

    async def apply_evictions(self) -> list[str]:
        """Unload every resident engine of the SYSTEM row of an evicted slug (OD-2).

        Returns the runtime keys unloaded. Never raises: a failed shutdown is logged by
        ``_shutdown`` and the engine still stops counting, exactly as for an LRU victim.
        """
        evict = set(self._pool_config().evict)
        if not evict:
            return []
        keys = sorted(
            key
            for key, r in self._resident.items()
            if self._is_evicted(r.spec, evict) and key not in self._unloading
        )
        for key in keys:
            logger.info("vllm.engine.evict_requested", runtime_key=key)
        results = await asyncio.gather(
            *(self.unload(key, force=True, reason="evict") for key in keys),
            return_exceptions=True,
        )
        return [key for key, result in zip(keys, results, strict=True) if isinstance(result, bool)]

    def resident_specs(self) -> list[tuple[ResolvedServingSpec, bool]]:
        """``(spec, pinned)`` for every resident engine."""
        return [(r.spec, key in self._pinned) for key, r in self._resident.items()]

    def snapshot(self) -> dict[str, Any]:
        config = self._pool_config()
        return {
            "accepted_kinds": sorted(config.accepted_kinds),
            "max_resident": config.max_resident,
            "vram_budget_gib": config.vram_budget_gib,
            "resident_gib": self._committed_gib(),
            "loaded": [
                {
                    "runtime_key": key,
                    "slug": r.spec.slug,
                    "kind": r.spec.kind,
                    "vram_gib": r.spec.engine.vram_gib,
                    "pinned": key in self._pinned,
                    "inflight": r.inflight,
                    "load_seconds": round(r.load_seconds, 3),
                    "shape": engine_shape(r.spec),
                }
                for key, r in self._resident.items()
            ],
            # A re-warm's build is reported once, as `reloading`.
            "loading": sorted(key for key in self._loading if key not in self._reloading),
            "unloading": sorted(self._unloading),
            "reloading": [
                {
                    "runtime_key": key,
                    "slug": r.to_spec.slug,
                    "from_shape": engine_shape(r.old.spec),
                    "to_shape": engine_shape(r.to_spec),
                }
                for key, r in sorted(self._reloading.items())
            ],
        }

    def idle(self) -> bool:
        """No lease is held on any engine (a drain may close the pool)."""
        engines = [*self._resident.values(), *(r.old for r in self._reloading.values())]
        return all(r.inflight == 0 for r in engines)

    async def close(self) -> None:
        reloads = list(self._reloading.values())
        tasks = [
            *self._loading.values(),
            *self._unloading.values(),
            *(r.task for r in reloads if r.task is not None),
        ]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # Anything a cancelled load / re-warm had not finished releasing (once each).
        residents = list(
            {
                id(r): r
                for r in [
                    *self._releasing.values(),
                    *self._resident.values(),
                    *(reload.old for reload in reloads),
                ]
            }.values()
        )
        self._releasing.clear()
        self._resident.clear()
        # A task cancelled before it first ran never reached its own cleanup.
        self._reloading.clear()
        self._loading.clear()
        self._loading_specs.clear()
        for resident in residents:
            self._publish_residency(resident.spec.slug)
            self._publish_inflight_limit(resident.spec.slug)
            await self._shutdown(resident)
        metrics.RESIDENT_GIB.set(self._committed_gib())

    # ── internals ───────────────────────────────────────────────────────────

    @staticmethod
    def _is_evicted(spec: ResolvedServingSpec, evict: set[str] | frozenset[str]) -> bool:
        """The SYSTEM row of an evicted slug — a tenant's own row of that slug is not."""
        return spec.slug in evict and spec.tenant_id == SYSTEM_TENANT_ID

    def _notify(self) -> None:
        if self._on_residency_change is None:
            return
        try:
            self._on_residency_change()
        except Exception as exc:  # noqa: BLE001 — a listener may never fail a load/unload
            logger.warning("vllm.residency.listener_failed", error_type=type(exc).__name__)

    async def _drain(self, resident: _Resident) -> bool:
        """Wait for the leases held on ``resident``, up to ``unload_drain_s``. Returns whether
        it drained (``False``: leases are still held and will be dropped)."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self._unload_drain_s
        while resident.inflight > 0 and loop.time() < deadline:
            await asyncio.sleep(_UNLOAD_POLL_S)
        if resident.inflight == 0:
            return True
        logger.warning(
            "vllm.engine.unload_drain_timed_out",
            runtime_key=resident.spec.runtime_key,
            inflight=resident.inflight,
            drain_s=self._unload_drain_s,
        )
        return False

    async def _unload(self, resident: _Resident, reason: str) -> bool:
        key = resident.spec.runtime_key
        logger.info("vllm.engine.unload_started", runtime_key=key, reason=reason)
        shut_down = False
        try:
            drained = await self._drain(resident)
            async with self._lock:
                if self._resident.get(key) is resident:
                    del self._resident[key]
                # Still on the GPU until the shutdown below has returned.
                self._releasing[key] = resident
            await self._shutdown(resident)
            shut_down = True
        finally:
            async with self._lock:
                self._unloading.pop(key, None)
                # Interrupted mid-shutdown (``close()``): leave it in `_releasing`, where
                # `close()` awaits the same shared attempt.
                if shut_down and self._releasing.get(key) is resident:
                    del self._releasing[key]
                self._publish_residency(resident.spec.slug)
                self._publish_inflight_limit(resident.spec.slug)
                metrics.RESIDENT_GIB.set(self._committed_gib())
        metrics.ENGINE_UNLOADS_TOTAL.labels(
            reason=reason, result="drained" if drained else "forced"
        ).inc()
        logger.info("vllm.engine.unloaded", runtime_key=key, reason=reason, drained=drained)
        self._notify()
        return drained

    def _publish_residency(self, slug: str) -> None:
        """``model_resident_bytes`` for ``slug``: the GPU claim of its resident engines."""
        claimed = sum(
            r.spec.engine.vram_gib for r in self._resident.values() if r.spec.slug == slug
        )
        metrics.MODEL_RESIDENT_BYTES.labels(
            service=metrics.SERVICE, model=slug, device=metrics.DEVICE
        ).set(claimed * 2**30)

    def _accepting(self, resident: _Resident) -> bool:
        """``resident`` would take a new lease now (saturation aside): it is the resident
        engine of its key, not being unloaded, and not a re-warm's old engine that has
        stopped serving (drain-first, or a failed swap build)."""
        key = resident.spec.runtime_key
        if self._resident.get(key) is not resident or key in self._unloading:
            return False
        reload = self._reloading.get(key)
        return reload is None or reload.old is not resident or reload.serving

    def _observe_inflight_factor(self, config: PoolConfig) -> None:
        """Record the factor the caller's config carries; republish every slug on a change."""
        if config.inflight_factor == self._inflight_factor:
            return
        self._inflight_factor = config.inflight_factor
        for slug in {r.spec.slug for r in (*self._resident.values(), *self._held.values())}:
            self._publish_inflight_limit(slug)

    def _publish_inflight_limit(self, slug: str) -> None:
        """``hope_vllm_inflight_limit`` for ``slug``: the lease caps, summed, of every engine
        of the slug that can accept a lease now OR holds a lease ``hope_vllm_inflight{model}``
        still counts (an engine being unloaded or retired, even after its shutdown, until its
        last lease is released). Republished on every lifecycle transition, never per lease.
        0 when nothing qualifies (the series is kept)."""
        if self._inflight_factor is None:  # nothing was ever admitted: off the lease path
            self._inflight_factor = self._pool_config().inflight_factor
        engines: dict[int, _Resident] = {id(r): r for r in self._resident.values()}
        engines.update(self._held)
        total = sum(
            _cap(r.spec, self._inflight_factor)
            for r in engines.values()
            if r.spec.slug == slug and (r.inflight > 0 or self._accepting(r))
        )
        metrics.INFLIGHT_LIMIT.labels(model=slug).set(total)

    def _retiring(self) -> list[_Resident]:
        """Re-warmed-away engines no longer resident whose shutdown has not returned."""
        return [
            r.old
            for key, r in self._reloading.items()
            if not r.old_released and self._resident.get(key) is not r.old
        ]

    def _engine_count(self) -> int:
        return (
            len(self._resident) + len(self._releasing) + len(self._loading) + len(self._retiring())
        )

    def _committed_gib(self) -> float:
        """GiB the GPU is holding or about to hold: resident, being released, loading."""
        return (
            sum(r.spec.engine.vram_gib for r in self._resident.values())
            + sum(r.spec.engine.vram_gib for r in self._releasing.values())
            + sum(s.engine.vram_gib for s in self._loading_specs.values())
            + sum(r.spec.engine.vram_gib for r in self._retiring())
        )

    async def _acquire(
        self, spec: ResolvedServingSpec, enforce_saturation: bool, wait_for_reload: bool = False
    ) -> _Resident:
        key = spec.runtime_key
        while True:
            reload_task: asyncio.Task[None] | None = None
            task: asyncio.Task[_Resident]
            async with self._lock:
                config = self._pool_config()
                self._observe_inflight_factor(config)
                if spec.kind not in config.accepted_kinds:
                    metrics.REJECTIONS_TOTAL.labels(reason="kind_not_accepted").inc()
                    raise ModelNotServable(
                        "KIND_NOT_ACCEPTED",
                        f"model '{spec.slug}' is a '{spec.kind}' model; this pool accepts "
                        f"{', '.join(sorted(config.accepted_kinds))}",
                    )
                if key in self._unloading or self._is_evicted(spec, frozenset(config.evict)):
                    metrics.REJECTIONS_TOTAL.labels(reason="model_unloading").inc()
                    raise EngineUnloadingError(
                        f"model '{spec.slug}' is being unloaded from this pool"
                    )
                resident = self._resident.get(key)
                reload = self._reloading.get(key)
                if reload is None and resident is not None:
                    if weights_identity(resident.spec) != weights_identity(spec):
                        raise RuntimeKeySpecMismatchError(key)
                    if engine_shape(resident.spec) != engine_shape(spec):
                        reload = self._start_reload(resident, spec, config)
                if reload is not None and (wait_for_reload or not reload.serving):
                    if not wait_for_reload:
                        metrics.REJECTIONS_TOTAL.labels(reason="model_reloading").inc()
                        raise EngineReloadingError(
                            f"model '{spec.slug}' is being re-warmed to a new engine size "
                            "on this replica"
                        )
                    reload_task = reload.task
                elif resident is not None:
                    if weights_identity(resident.spec) != weights_identity(spec):
                        raise RuntimeKeySpecMismatchError(key)
                    cap = _lease_cap(resident.spec, config)
                    if enforce_saturation and resident.inflight >= cap:
                        metrics.REJECTIONS_TOTAL.labels(reason="engine_saturated").inc()
                        raise EngineSaturatedError(key)
                    if resident.inflight == 0:
                        self._held[id(resident)] = resident
                    resident.inflight += 1
                    return resident
                else:
                    failure = self._reload_failed.get(key)
                    if failure is not None:
                        if failure.shape == engine_shape(spec):
                            raise EngineLoadError(failure.message, code=ENGINE_RELOAD_FAILED)
                        # The spec changed since the failed re-warm: it applies no more.
                        del self._reload_failed[key]
                    loading = self._loading.get(key)
                    if loading is None:
                        victims = self._admit(spec, config)
                        loading = asyncio.create_task(self._load(spec, victims))
                        self._loading[key] = loading
                        self._loading_specs[key] = spec
                    elif weights_identity(self._loading_specs[key]) != weights_identity(spec):
                        raise RuntimeKeySpecMismatchError(key)
                    task = loading
            if reload_task is not None:
                await asyncio.shield(reload_task)  # never raises; its outcome is re-read
                continue
            queued = metrics.QUEUE_DEPTH.labels(model=spec.slug)
            queued.inc()
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                if task.cancelled():
                    raise EngineLoadError(f"load of {key} was cancelled") from None
                raise
            except Exception as exc:
                code = exc.code if isinstance(exc, EngineBuildRefused) else ENGINE_LOAD_FAILED
                raise EngineLoadError(str(exc), code=code) from exc
            finally:
                queued.dec()
            # Loop: pick the now-resident engine up under the lock (and re-check the spec).

    def _admit(self, spec: ResolvedServingSpec, config: PoolConfig) -> list[_Resident]:
        """Make room for ``spec`` (under the lock). Returns the evicted engines to shut down.

        Evicts nothing unless the plan as a whole makes the new engine fit.
        """
        need = spec.engine.vram_gib
        metrics.VRAM_BUDGET_GIB.set(config.vram_budget_gib)
        if need > config.vram_budget_gib:
            metrics.REJECTIONS_TOTAL.labels(reason="vram_budget_exceeded").inc()
            raise EngineBuildRefused(
                "VRAM_BUDGET_EXCEEDED",
                f"model '{spec.slug}' needs {need:g} GiB; this pool's whole budget is "
                f"{config.vram_budget_gib:g} GiB",
            )
        committed = self._committed_gib()
        count = self._engine_count()

        def fits(gib: float, engines: int) -> bool:
            return gib + need <= config.vram_budget_gib and engines + 1 <= config.max_resident

        if fits(committed, count):
            metrics.RESIDENT_GIB.set(committed + need)
            return []
        candidates = sorted(
            (r.last_used, key)
            for key, r in self._resident.items()
            if r.inflight == 0
            and key not in self._pinned
            and key not in self._unloading
            and key not in self._reloading
        )
        plan: list[str] = []
        for _, key in candidates:
            plan.append(key)
            committed -= self._resident[key].spec.engine.vram_gib
            count -= 1
            if fits(committed, count):
                break
        else:
            metrics.REJECTIONS_TOTAL.labels(reason="engine_capacity").inc()
            raise EngineCapacityError(spec.runtime_key)
        victims = [self._resident.pop(key) for key in plan]
        for victim in victims:
            # Still on the GPU until `_load` has shut it down.
            self._releasing[victim.spec.runtime_key] = victim
            self._publish_inflight_limit(victim.spec.slug)
        metrics.RESIDENT_GIB.set(self._committed_gib() + need)
        for victim in victims:
            metrics.ENGINE_EVICTIONS_TOTAL.inc()
            logger.info(
                "vllm.engine.evicted",
                runtime_key=victim.spec.runtime_key,
                vram_gib=victim.spec.engine.vram_gib,
                for_runtime_key=spec.runtime_key,
            )
        return victims

    def _start_reload(
        self, old: _Resident, spec: ResolvedServingSpec, config: PoolConfig
    ) -> _Reload:
        """Begin re-warming ``old`` to ``spec``'s shape (under the lock).

        Side by side when the budget holds both engines as things stand (nothing is evicted
        for it); drain-first otherwise. A shape bigger than the whole budget is refused by
        name and the engine in force is left alone.
        """
        key = spec.runtime_key
        need = spec.engine.vram_gib
        if need > config.vram_budget_gib:
            metrics.REJECTIONS_TOTAL.labels(reason="vram_budget_exceeded").inc()
            raise EngineBuildRefused(
                "VRAM_BUDGET_EXCEEDED",
                f"model '{spec.slug}' needs {need:g} GiB; this pool's whole budget is "
                f"{config.vram_budget_gib:g} GiB",
            )
        swap = (
            self._committed_gib() + need <= config.vram_budget_gib
            and self._engine_count() + 1 <= config.max_resident
        )
        reload = _Reload(old=old, to_spec=spec, serving=swap)
        self._reloading[key] = reload
        self._reload_failed.pop(key, None)
        build: asyncio.Task[_Resident] | None = None
        if swap:
            build = asyncio.create_task(self._load(spec, []))
            self._loading[key] = build
            self._loading_specs[key] = spec
        reload.task = asyncio.create_task(self._rewarm(reload, build))
        self._publish_inflight_limit(spec.slug)
        metrics.RESIDENT_GIB.set(self._committed_gib())
        logger.info(
            "vllm.engine.reload_started",
            runtime_key=key,
            slug=spec.slug,
            mode="swap" if swap else "drain_first",
            from_shape=engine_shape(old.spec),
            to_shape=engine_shape(spec),
        )
        return reload

    async def _rewarm(self, reload: _Reload, build: asyncio.Task[_Resident] | None) -> None:
        """Run one re-warm to its end. Never raises (but ``close()`` may cancel it)."""
        key = reload.to_spec.runtime_key
        self._notify()
        result = "cancelled"
        error: Exception | None = None
        try:
            if build is not None:
                try:
                    await asyncio.shield(build)
                except Exception as exc:  # noqa: BLE001 — recorded below
                    error = exc
                    reload.serving = False  # the model goes absent: stop leasing the old engine
                    self._publish_inflight_limit(reload.old.spec.slug)
                await self._retire(reload)
                result = "swapped" if error is None else "failed"
            else:
                await self._retire(reload)
                try:
                    async with self._lock:
                        config = self._pool_config()
                        self._observe_inflight_factor(config)
                        victims = self._admit(reload.to_spec, config)
                        build = asyncio.create_task(self._load(reload.to_spec, victims))
                        self._loading[key] = build
                        self._loading_specs[key] = reload.to_spec
                    await asyncio.shield(build)
                    result = "rebuilt"
                except Exception as exc:  # noqa: BLE001 — recorded below
                    error = exc
                    result = "failed"
        finally:
            await self._end_reload(reload, result, error)

    async def _end_reload(self, reload: _Reload, result: str, error: Exception | None) -> None:
        key = reload.to_spec.runtime_key
        to_shape = engine_shape(reload.to_spec)
        async with self._lock:
            self._reloading.pop(key, None)
            # A busy pool is not a fact about the shape: the next lease may load it.
            if error is not None and not isinstance(error, EngineCapacityError):
                code = error.code if isinstance(error, EngineBuildRefused) else None
                self._reload_failed[key] = _ReloadFailure(
                    shape=to_shape,
                    message=(
                        f"re-warm of '{reload.to_spec.slug}' to {to_shape} failed "
                        f"({code or type(error).__name__}: {error}); not retried until its "
                        "serving spec changes"
                    ),
                )
            metrics.RESIDENT_GIB.set(self._committed_gib())
        ENGINE_REWARMS_TOTAL.labels(result=result).inc()
        if error is not None:
            logger.warning(
                "vllm.engine.reload_failed",
                runtime_key=key,
                slug=reload.to_spec.slug,
                to_shape=to_shape,
                error_type=type(error).__name__,
                error=str(error),
            )
        elif result != "cancelled":
            logger.info("vllm.engine.reloaded", runtime_key=key, result=result)
        self._notify()

    async def _retire(self, reload: _Reload) -> None:
        """Drain the re-warm's old engine, take it out of service, shut it down."""
        old = reload.old
        key = old.spec.runtime_key
        await self._drain(old)
        async with self._lock:
            if self._resident.get(key) is old:
                del self._resident[key]
            self._publish_inflight_limit(old.spec.slug)
        await self._shutdown(old)
        async with self._lock:
            reload.old_released = True
            self._publish_residency(old.spec.slug)
            self._publish_inflight_limit(old.spec.slug)
            metrics.RESIDENT_GIB.set(self._committed_gib())

    async def _release(self, victims: list[_Resident]) -> None:
        """Shut the victims down, THEN stop counting them (even if a shutdown failed —
        the attempt is over and ``_shutdown`` logged it)."""
        for victim in victims:
            await self._shutdown(victim)
            async with self._lock:
                self._releasing.pop(victim.spec.runtime_key, None)
                self._publish_residency(victim.spec.slug)
                self._publish_inflight_limit(victim.spec.slug)
                metrics.RESIDENT_GIB.set(self._committed_gib())

    async def _load(self, spec: ResolvedServingSpec, victims: list[_Resident]) -> _Resident:
        key = spec.runtime_key
        started = self._clock()
        logger.info(
            "vllm.engine.load_started",
            runtime_key=key,
            slug=spec.slug,
            kind=spec.kind,
            vram_gib=spec.engine.vram_gib,
        )
        try:
            await self._release(victims)
            started = self._clock()  # the load proper, not the release before it
            if self._before_build is not None:
                await self._before_build()
            engine = await self._factory.build(spec)
        except BaseException as exc:
            async with self._lock:
                self._loading.pop(key, None)
                self._loading_specs.pop(key, None)
                metrics.RESIDENT_GIB.set(self._committed_gib())
            metrics.ENGINE_LOADS_TOTAL.labels(result="failed").inc()
            logger.warning(
                "vllm.engine.load_failed",
                runtime_key=key,
                error_type=type(exc).__name__,
                error=str(exc),
            )
            raise
        resident = _Resident(
            engine=engine,
            spec=spec,
            load_seconds=self._clock() - started,
            last_used=self._clock(),
        )
        async with self._lock:
            self._loading.pop(key, None)
            self._loading_specs.pop(key, None)
            self._resident[key] = resident
            self._publish_residency(spec.slug)
            self._publish_inflight_limit(spec.slug)
        metrics.ENGINE_LOADS_TOTAL.labels(result="loaded").inc()
        metrics.MODEL_LOAD_SECONDS.labels(service=metrics.SERVICE, model=spec.slug).observe(
            resident.load_seconds
        )
        logger.info(
            "vllm.engine.loaded", runtime_key=key, load_seconds=round(resident.load_seconds, 3)
        )
        self._notify()
        return resident

    async def _shutdown(self, resident: _Resident) -> None:
        """Shut ``resident`` down ONCE. A second caller (``close()`` after a release it
        cancelled) awaits the same attempt; the attempt itself is shielded, so a cancelled
        caller never leaves an engine half shut down and retried."""
        if resident.shutdown_task is None:
            resident.shutdown_task = asyncio.create_task(self._shutdown_once(resident))
        await asyncio.shield(resident.shutdown_task)

    async def _shutdown_once(self, resident: _Resident) -> None:
        try:
            await resident.engine.shutdown()
        except Exception as exc:  # noqa: BLE001 — a failed shutdown must not fail a request
            logger.warning(
                "vllm.engine.shutdown_failed",
                runtime_key=resident.spec.runtime_key,
                error=str(exc),
            )
