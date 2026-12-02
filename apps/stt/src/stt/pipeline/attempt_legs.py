"""What an attempt row says about the engine it ran on (TASK-1150 C-6, OD-13).

One engine chain of a resolved spec becomes one :class:`AttemptLeg`, for a batch job and a streaming
session alike. Funding and deployment come from ``resolve_usage_attribution``, the same function the
usage ledger reads, so a row and a usage event cannot disagree about who paid.

Compute: `enums.prisma:605-609`. These are OCCUPANCY seconds, not device time (the scheduler batches
utterances across sessions and the cluster time-slices its cards), so they are labelled
``apportioned``. A cloud vendor ran the model somewhere this service cannot see: ``unavailable``. A
tenant's own endpoint records only this service's CPU (TASK-1188 H5), and the `vllm` pool's own
measured decode time is its GPU figure (P3-OD-2). Memory is never known per request.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import structlog
from hope_obs.inference_attempt import agent_slug_token, is_byo_self_hosted, platform_cpu_fields

from stt.core.exceptions import JobCancelledError
from stt.core.inference_attempts import emit_attempt, endpoint_host
from stt.core.metering import DEVICE_CPU, DEVICE_CUDA, DEVICE_MPS
from stt.pipeline.dto import AiModelFormat
from stt.pipeline.spec import AsrSpecCore, ResolvedSpecBundle, fallback_chain

logger = structlog.get_logger(__name__)

BATCH_OPERATION = "transcribe.batch"
_SELF_HOSTED = "SELF_HOSTED"
_APPORTIONED = "apportioned"
_MEASURED = "measured"
_TIER_BY_KIND = {"tenant-default": 2, "platform-default": 3}
_FALLBACK_KIND_BY_SPEC_KIND = {"agent": "fallback-agent", "model": "fallback-model"}


@dataclass(frozen=True)
class AttemptLeg:
    """The row fields one engine chain fixes, whichever call runs on it."""

    provider: str
    model: str | None
    connection_id: str | None
    endpoint_host: str | None
    deployment: str
    locality: str
    funding_tier: str
    candidate_kind: str
    tier: int
    #: TASK-1166 L3 — the agent this chain belongs to (the spec's ``agent.slug``). None when the slug
    #: is not a token the row's pattern accepts: that costs the column, never the row.
    agent_slug: str | None = None

    def fields(self) -> dict[str, Any]:
        return {
            "agent_slug": self.agent_slug,
            "provider": self.provider,
            "model": self.model,
            "connection_id": self.connection_id,
            "endpoint_host": self.endpoint_host,
            "deployment": self.deployment,
            "locality": self.locality,
            "funding_tier": self.funding_tier,
            "candidate_kind": self.candidate_kind,
            "tier": self.tier,
        }


def _chain_of(bundle: ResolvedSpecBundle, runtime_key: str) -> AsrSpecCore:
    for core in (bundle.spec, *fallback_chain(bundle.spec)):
        if core.runtime_key == runtime_key:
            return core
    raise KeyError(runtime_key)


def leg_of(
    bundle: ResolvedSpecBundle, runtime_key: str, overrides: dict[str, Any] | None
) -> AttemptLeg:
    """The leg of ``runtime_key``'s chain. Raises ``KeyError`` for a key the spec does not hold."""
    # Here, not at the top: that module imports this package.
    from stt.transcription.batch_service import resolve_usage_attribution

    core = _chain_of(bundle, runtime_key)
    slug = core.models.asr.slug
    asr_format = bundle.model_configs[slug].format
    engine, deployment, connection_id = resolve_usage_attribution(
        asr_format, overrides, connection_key=core.connection_key, connection_id=core.connection_id
    )
    is_primary = runtime_key == bundle.spec.runtime_key
    kind = core.candidate_kind or (
        "primary" if is_primary else _FALLBACK_KIND_BY_SPEC_KIND.get(bundle.spec.fallback.kind)
    )
    entry = (overrides or {}).get(core.connection_key or engine) or (overrides or {}).get(engine)
    return AttemptLeg(
        provider=engine,
        model=slug,
        connection_id=connection_id,
        endpoint_host=endpoint_host(entry.get("base_url")) if isinstance(entry, dict) else None,
        deployment=deployment,
        # OD-9: a tenant's own endpoint is local, whoever funds it.
        locality=(
            "local"
            if deployment == _SELF_HOSTED or asr_format == AiModelFormat.OPENAI_COMPATIBLE
            else "cloud"
        ),
        funding_tier="tenant" if deployment == "BYOK" else "platform",
        candidate_kind=kind or "primary",
        tier=_TIER_BY_KIND.get(core.candidate_kind or "", 1),
        agent_slug=agent_slug_token(core.agent.slug),
    )


def compute_fields(
    leg: AttemptLeg,
    seconds: float | None,
    device: str | None,
    *,
    engine_seconds: float | None = None,
) -> dict[str, Any]:
    """The compute figures of one call, each with its source. Empty means all ``unavailable``.

    TASK-1188 H5: a tenant's own self-hosted endpoint ran the model on the tenant's hardware, so the
    call records only this service's CPU while it waited, never a GPU figure, whatever the host has.

    TASK-1188 P3-OD-2: ``engine_seconds`` is a remote engine's OWN measured decode time (vLLM's
    ``x_hope.decode_ms``), on the pool's GPU. It is the ``measured`` GPU figure; this service's wall
    clock stays its CPU occupancy, since the decode ran elsewhere. Absent, apportioning is unchanged.
    """
    if is_byo_self_hosted(funding_tier=leg.funding_tier, locality=leg.locality):
        return platform_cpu_fields(None if seconds is None else max(0.0, seconds))
    if leg.deployment != _SELF_HOSTED or seconds is None:
        return {}
    if engine_seconds is not None and engine_seconds >= 0:
        return {
            "gpu_seconds": engine_seconds,
            "gpu_source": _MEASURED,
            **platform_cpu_fields(max(0.0, seconds)),
        }
    if device in (DEVICE_CUDA, DEVICE_MPS):
        return {"gpu_seconds": max(0.0, seconds), "gpu_source": _APPORTIONED}
    if device == DEVICE_CPU:
        return {"cpu_seconds": max(0.0, seconds), "cpu_source": _APPORTIONED}
    return {}


def _job_retries() -> int:
    """How many times Dramatiq has already run this job. 0 outside a worker message."""
    try:
        from dramatiq.middleware import CurrentMessage

        message = CurrentMessage.get_current_message()
        return int(message.options.get("retries", 0)) if message is not None else 0
    except Exception:  # noqa: BLE001 — a report on a call must never fail that call
        return 0


async def metered_transcribe(
    bundle: ResolvedSpecBundle,
    runtime_key: str,
    overrides: dict[str, Any] | None,
    *,
    tenant_id: str | None,
    job_id: str,
    call: Callable[[], Awaitable[Any]],
) -> Any:
    """Run one batch attempt on ``runtime_key``'s chain and write its row, however it ends."""
    started_at = datetime.now(UTC)
    started = time.monotonic()

    def write(status: str, *, exc: BaseException | None = None, result: Any = None) -> None:
        try:
            leg = leg_of(bundle, runtime_key, overrides)
            emit_attempt(
                started_at=started_at,
                tenant_id=tenant_id or "",
                request_id=job_id,
                operation=BATCH_OPERATION,
                attempt=_job_retries(),
                status=status,
                total_ms=int((time.monotonic() - started) * 1000),
                # The class name only: an exception's message can quote the transcript.
                error_class=type(exc).__name__ if exc is not None else None,
                http_status=_http_status(exc),
                **_figures_of(leg, result),
                **leg.fields(),
            )
        except Exception as error:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("stt.inference_attempts.emit_failed", error_type=type(error).__name__)

    try:
        result = await call()
    except (asyncio.CancelledError, JobCancelledError) as exc:
        write("cancelled", exc=exc)
        raise
    except TimeoutError as exc:
        write("timeout", exc=exc)
        raise
    except Exception as exc:
        write("error", exc=exc)
        raise
    write("ok", result=result)
    return result


def _figures_of(leg: AttemptLeg, result: Any) -> dict[str, Any]:
    """What a finished job measured. A failed one measured nothing it can state."""
    if result is None:
        return {}
    return {
        "response_chars": len(result.text or ""),
        "request_bytes": result.request_bytes,
        "response_bytes": result.response_bytes,
        **compute_fields(
            leg,
            result.processing_time_seconds,
            result.device,
            engine_seconds=_engine_seconds(getattr(result, "engine_ms", None)),
        ),
    }


def _engine_seconds(engine_ms: object) -> float | None:
    """A remote engine's measured decode time in seconds, or ``None`` when it measured none."""
    if isinstance(engine_ms, bool) or not isinstance(engine_ms, int | float) or engine_ms < 0:
        return None
    return engine_ms / 1000


def _http_status(exc: BaseException | None) -> int | None:
    status = getattr(exc, "status_code", None)
    return status if isinstance(status, int) and 100 <= status <= 599 else None
