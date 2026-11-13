"""Apply control-plane limits to Text's live runtime state.

The bridge between the effective-config pull client and the objects the request
path actually uses: per-provider concurrency semaphores, request timeouts, vendor
rate-limit trackers, generation defaults and the input-moderation posture.

Two invariants:
  * **The in-code FLOOR is the fallback.** A provider absent from the snapshot,
    or carrying a null/invalid value, keeps the resource-safety floor from
    `core/runtime_defaults.py`. A down gateway therefore leaves the service
    byte-identical to a gateway with no opinion.
  * **Selection stays out.** Only capacity, timeouts, budgets and posture are
    applied. Text does not select a provider or model (`core/config.py` module
    docstring) — any selection-shaped field in the payload is deliberately inert
    here; a selection arrives PUSHED, per request.
"""

from __future__ import annotations

from typing import Any

import structlog

from text.core.defaults import apply_generation_defaults
from text.core.effective_config import EffectiveConfigSnapshot
from text.core.guardrail_posture import platform_posture
from text.core.runtime_defaults import (
    LIVE_LANE_QUEUE_TIMEOUT_FLOOR_S,
    LIVE_LANE_SLOTS_FLOOR,
    LM_STUDIO_PROVIDER,
    USER_LANE_FLOOR,
    lane_floor,
    split_lm_studio_slots,
)
from text.providers.pool import apply_pool_policy
from text.services.lane_admission import KvBudgetLedger, LiveContextLedger
from text.services.resizable_semaphore import ResizableSemaphore

logger = structlog.get_logger(__name__)


def apply_provider_limits(
    snapshot: EffectiveConfigSnapshot,
    semaphores: dict[str, ResizableSemaphore],
    timeouts: dict[str, int],
    rate_limiters: dict[str, Any] | None = None,
) -> None:
    """Move live limits to match `snapshot`. Never raises; never revokes permits."""
    if not snapshot.ok:
        # Negative-cached (gateway down) — leave every live value exactly as-is.
        return

    provider_limits = snapshot.provider_limits()

    # TASK-1031 D-2/D-3 — the governed LM Studio concurrency sizes the
    # `lm-studio` user lane only when the SYSTEM runtime profile carries no
    # `maxConcurrent`: an explicit connection ceiling keeps winning there.
    # TASK-1062 D-2 A — minus the live lane's reserved share (`apply_live_lane`).
    parallel = snapshot.lm_studio_parallel()
    if parallel is not None and "max_concurrent" not in provider_limits.get(LM_STUDIO_PROVIDER, {}):
        semaphore = semaphores.get(LM_STUDIO_PROVIDER)
        if semaphore is not None:
            user, _ = split_lm_studio_slots(parallel, _live_slots(snapshot))
            _resize(LM_STUDIO_PROVIDER, semaphore, user)

    for provider, limits in provider_limits.items():
        max_concurrent = limits.get("max_concurrent")
        if max_concurrent is not None:
            semaphore = semaphores.get(provider)
            # A provider this process does not serve is simply skipped — the
            # control plane may describe more providers than are registered.
            if semaphore is not None:
                _resize(provider, semaphore, max_concurrent)

        timeout_s = limits.get("timeout_s")
        if timeout_s is not None:
            timeouts[provider] = timeout_s

        # Vendor account quotas. `RateLimitTracker.update_limits` already treats
        # `None` as "leave it alone", so an absent key is a no-op rather than a
        # reset to unlimited.
        if rate_limiters is not None and ("tpm_limit" in limits or "rpm_limit" in limits):
            tracker = rate_limiters.get(provider)
            update = getattr(tracker, "update_limits", None)
            if update is not None:
                update(rpm_limit=limits.get("rpm_limit"), tpm_limit=limits.get("tpm_limit"))


def live_lane_semaphore(state: Any) -> ResizableSemaphore:
    """The ``lm-studio`` LIVE-lane semaphore (TASK-1062 D-2 A), created at its floor.

    Materialised onto ``state`` on first use, never per call: a fresh object per
    request would hand every live flush its own semaphore — no bound at all. The
    object is stable for the process's lifetime; `apply_live_lane` moves its limit.
    """
    semaphore = getattr(state, "live_lane_semaphore", None)
    if not isinstance(semaphore, ResizableSemaphore):
        semaphore = ResizableSemaphore(LIVE_LANE_SLOTS_FLOOR)
        state.live_lane_semaphore = semaphore
    return semaphore


def live_lane_context(state: Any) -> LiveContextLedger:
    """The live lane's context ledger, materialised onto ``state`` once (no limit until served).

    Stable for the process's lifetime, like `live_lane_semaphore`: a refresh moves its limit
    and never forgets what the generations in flight hold.
    """
    ledger = getattr(state, "live_lane_context", None)
    if not isinstance(ledger, LiveContextLedger):
        ledger = LiveContextLedger()
        state.live_lane_context = ledger
    return ledger


def finalize_kv_ledger(state: Any) -> KvBudgetLedger:
    """The user lane's KV ledger, materialised onto ``state`` once (no limit until served)."""
    ledger = getattr(state, "finalize_kv_ledger", None)
    if not isinstance(ledger, KvBudgetLedger):
        ledger = KvBudgetLedger()
        state.finalize_kv_ledger = ledger
    return ledger


def apply_live_lane(snapshot: EffectiveConfigSnapshot, state: Any) -> None:
    """Size the live lane from ``lmStudioServing.liveLaneSlots``, clamped to ``parallel``.

    Generations the gateway marks ``X-Hope-Lane: live`` are admitted here instead of
    the ``lm-studio`` user lane, so live flushes never queue behind finalize /
    pre-summary work. Gateway down = keep the live value, like every other limit.
    """
    if not snapshot.ok:
        return
    queue_timeout = snapshot.lm_studio_live_lane_queue_timeout_s()
    if queue_timeout is not None:
        state.live_lane_queue_timeout_s = queue_timeout
    context_tokens = snapshot.lm_studio_live_lane_context_tokens()
    if context_tokens is not None:
        live_lane_context(state).limit = context_tokens
    finalize_tokens = snapshot.lm_studio_finalize_kv_budget_tokens()
    if finalize_tokens is not None:
        finalize_kv_ledger(state).limit = finalize_tokens
    parallel = snapshot.lm_studio_parallel()
    served = snapshot.lm_studio_live_lane_slots()
    if parallel is None and served is None:
        return
    live = (
        split_lm_studio_slots(parallel, _live_slots(snapshot))[1]
        if parallel is not None
        else _live_slots(snapshot)
    )
    _resize(f"{LM_STUDIO_PROVIDER}:live", live_lane_semaphore(state), live)


def live_lane_queue_timeout_s(state: Any) -> float:
    """How long a live generation waits for a permit: the served value, or its floor."""
    served = getattr(state, "live_lane_queue_timeout_s", None)
    if isinstance(served, (int, float)) and not isinstance(served, bool) and served > 0:
        return float(served)
    return float(LIVE_LANE_QUEUE_TIMEOUT_FLOOR_S)


def _live_slots(snapshot: EffectiveConfigSnapshot) -> int:
    """The served live budget, or its floor when the gateway has no opinion."""
    served = snapshot.lm_studio_live_lane_slots()
    return served if served is not None else LIVE_LANE_SLOTS_FLOOR


def apply_provider_retention(snapshot: EffectiveConfigSnapshot, registry: Any) -> None:
    """Push the retention TTL into every live provider.

    Providers are lazily built and memoized by `ProviderRegistry`, so this runs
    on every refresh rather than only at construction. A provider instantiated
    AFTER the last refresh carries the bootstrap TTL for at most one request —
    a bounded, documented lag, not a correctness problem: the value is a
    residency hint to the engine, never part of the response.

    Providers with no `apply_retention` (Azure, Bedrock — managed services with
    no residency to control) are skipped.
    """
    if not snapshot.ok:
        # Negative-cached (gateway down) — keep live values, same as concurrency.
        return

    retention = snapshot.retention()
    if not retention:
        return

    for name, provider in getattr(registry, "_providers", {}).items():
        apply = getattr(provider, "apply_retention", None)
        if apply is None:
            continue
        try:
            apply(retention)
        except Exception as exc:  # noqa: BLE001 — never break a request path
            logger.warning(
                "text.effective_config.retention_apply_error",
                provider=name,
                error=str(exc),
                error_type=type(exc).__name__,
            )


def apply_lane_budgets(snapshot: EffectiveConfigSnapshot, state: Any) -> None:
    """Publish the resolved `(provider, lane)` budgets, and apply the live half.

    Replaces `TEXT_JUDGE_*` / `TEXT_QUEUE_*` / `TEXT_CB_*` — three spellings of
    the same four concepts — with one budget keyed `(provider, lane)`.

    Two halves, because the objects differ:
      * the USER-lane circuit breakers already exist, so their thresholds move on
        the live object (a fresh breaker would discard the failure count and
        open/closed state of the provider being retuned);
      * the judge lane builds its breakers and semaphores lazily on first use, so
        its budget is simply published for `api/endpoints/judge.py` to read.
    """
    if not snapshot.ok:
        return
    budgets = snapshot.lane_budgets()
    # TASK-1031 D-2/D-3 — the `lm-studio` judge lane ALWAYS follows the governed
    # `lmStudio.serving.parallel`; the judge route resizes its live semaphore to
    # it on the next call (`api/endpoints/judge._ensure_semaphore`).
    parallel = snapshot.lm_studio_parallel()
    if parallel is not None:
        judge_key = (LM_STUDIO_PROVIDER, "judge")
        budgets[judge_key] = {**budgets.get(judge_key, {}), "max_concurrent": parallel}
    state.lane_budgets = budgets

    breakers = getattr(state, "circuit_breakers", None)
    if not isinstance(breakers, dict):
        return
    for provider, breaker in breakers.items():
        served = budgets.get((provider, "user"))
        if not served:
            continue
        apply_budget = getattr(breaker, "apply_budget", None)
        if apply_budget is None:
            continue
        try:
            apply_budget(USER_LANE_FLOOR.merged(served))
        except Exception as exc:  # noqa: BLE001 — never break a request path
            logger.warning(
                "text.effective_config.breaker_apply_error",
                provider=provider,
                error=str(exc),
                error_type=type(exc).__name__,
            )


def apply_platform_posture(snapshot: EffectiveConfigSnapshot, state: Any) -> None:
    """Adopt the platform generation defaults and input-moderation posture."""
    if not snapshot.ok:
        return
    apply_generation_defaults(snapshot.generation_defaults())
    state.guardrail_posture = platform_posture(snapshot.external_guardrail())
    # TASK-1181 — `consultation.summary.outputLanguageGuard`, read per request by `/generate`.
    state.output_language_guard = snapshot.output_language_guard()


async def refresh_runtime_limits(state: Any) -> None:
    """Pull the current snapshot (cached) and apply it. Safe on every request.

    Cheap inside the client's TTL window, so request paths can call this
    unconditionally. It NEVER raises: the request path must not fail because the
    control plane is unavailable.
    """
    client = getattr(state, "effective_config_client", None)
    if client is None:
        return

    try:
        snapshot = await client.get()
        semaphores_attr = getattr(state, "provider_semaphores", None)
        semaphores: dict[str, ResizableSemaphore] = (
            semaphores_attr if isinstance(semaphores_attr, dict) else {}
        )
        # isinstance, NOT `or {}`: an EMPTY provider_timeouts dict is the normal
        # initial state, and `or` would swap in a throwaway so the first override
        # never reached app.state.
        timeouts_attr = getattr(state, "provider_timeouts", None)
        timeouts: dict[str, int] = timeouts_attr if isinstance(timeouts_attr, dict) else {}
        limiters_attr = getattr(state, "rate_limiters", None)
        limiters = limiters_attr if isinstance(limiters_attr, dict) else None
        apply_provider_limits(snapshot, semaphores, timeouts, limiters)

        # Same refresh, same fail-safe posture.
        registry = getattr(state, "provider_registry", None)
        if registry is not None:
            apply_provider_retention(snapshot, registry)

        apply_live_lane(snapshot, state)
        apply_lane_budgets(snapshot, state)
        apply_platform_posture(snapshot, state)
        # Egress transport shape: per-upstream httpx pool limits, the HTTP/2
        # posture, and the size of the Bedrock stream thread pool
        # Lane A, B-2/B-3/B-8). Same channel, same fail-safe posture, same
        # floor-is-the-fallback rule as everything above; the pool objects live
        # in `providers/pool.py` rather than on `app.state` because an adapter
        # builds its client with no request-scoped state to reach through.
        apply_pool_policy(snapshot)
    except Exception as exc:  # noqa: BLE001 — a config refresh may never break a request
        logger.warning(
            "text.effective_config.apply_error", error=str(exc), error_type=type(exc).__name__
        )


def lane_budget(state: Any, provider: str, lane: str) -> Any:
    """The effective budget for one `(provider, lane)`: served over the floor."""
    floor = lane_floor(provider, lane)
    budgets = getattr(state, "lane_budgets", None)
    if not isinstance(budgets, dict):
        return floor
    served = budgets.get((provider, lane))
    return floor.merged(served) if isinstance(served, dict) else floor


def _resize(provider: str, semaphore: ResizableSemaphore, limit: int) -> None:
    if semaphore.limit == limit:
        return
    try:
        previous = semaphore.limit
        semaphore.set_limit(limit)
    except ValueError:
        # A nonsensical served value must never take a provider offline.
        logger.warning(
            "text.effective_config.invalid_max_concurrent", provider=provider, value=limit
        )
        return

    logger.info(
        "text.effective_config.semaphore_resized",
        provider=provider,
        previous=previous,
        current=limit,
        in_flight=semaphore.in_flight,
    )
