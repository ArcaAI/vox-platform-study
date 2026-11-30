"""The runtime judge's attempt rows (TASK-1150 C-6, AC-29).

The judge is the one LLM call the harness makes directly, so it is the one this service counts.
Everything else goes through `apps/text`, which counts it. One row per ``complete`` call: its
transient retries are inside the call and share one budget.

An offline eval has no tenant, so its row is refused by the emitter and counted as dropped.

Compute stays ``unavailable`` (OD-13, `enums.prisma:605-609`): this service reaches the judge's engine
over HTTP and is never told what device it runs on, so seconds could not honestly be called CPU or
GPU. ``total_ms`` already records the occupancy.
"""

from __future__ import annotations

import asyncio
import functools
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from harness.core.inference_attempts import emit_attempt, endpoint_host
from harness.core.logging import get_logger

logger = get_logger(__name__)

OPERATION = "judge"


@dataclass(frozen=True)
class JudgeAttribution:
    """Who a runtime judge's calls belong to. Nothing here is secret."""

    tenant_id: str
    request_id: str | None = None
    funding: str | None = None
    connection_id: str | None = None
    #: TASK-1188 J2 — the judge candidate's locality as the gateway resolved it. Only an
    #: explicit ``local`` is local; absent or anything else is recorded as cloud.
    locality: str | None = None


def attribute_judge(judge: Any, attribution: JudgeAttribution) -> None:
    """Tag a built judge. A stub that refuses an attribute only loses its rows."""
    try:
        judge.attempt_attribution = attribution
    except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("harness.inference_attempts.attribute_failed", error_type=type(exc).__name__)


def _write(
    client: Any,
    messages: Any,
    *,
    started_at: datetime,
    started: float,
    status: str,
    exc: BaseException | None = None,
    answer: str | None = None,
) -> None:
    try:
        attribution = getattr(client, "attempt_attribution", None) or JudgeAttribution(tenant_id="")
        config = client._config
        provider = str(getattr(config.provider, "value", config.provider))
        locality = "local" if attribution.locality == "local" else "cloud"
        funding = attribution.funding if attribution.funding == "tenant" else "platform"
        stats = (client.last_stats or {}) if status == "ok" else {}
        # The class only: the transport's own message can quote the prompt. A wrapped failure names
        # what actually went wrong.
        cause = (exc.__cause__ or exc) if exc is not None else None
        http_status = getattr(cause, "status_code", None)
        emit_attempt(
            started_at=started_at,
            tenant_id=attribution.tenant_id,
            request_id=attribution.request_id or uuid4().hex,
            operation=OPERATION,
            tier=1,
            candidate_kind="primary",
            attempt=0,
            status=status,
            provider=provider,
            model=client.model,
            connection_id=attribution.connection_id,
            endpoint_host=_endpoint_of(config, provider),
            funding_tier=funding,
            locality=locality,
            deployment=(
                "BYOK" if funding == "tenant" else ("SELF_HOSTED" if locality == "local" else "CLOUD")
            ),
            total_ms=int((time.monotonic() - started) * 1000),
            request_chars=sum(len(message.get("content") or "") for message in messages),
            response_chars=len(answer) if answer is not None else None,
            input_tokens=stats.get("prompt_tokens"),
            output_tokens=stats.get("predicted_tokens"),
            error_class=type(cause).__name__ if cause is not None else None,
            http_status=http_status if isinstance(http_status, int) else None,
        )
    except Exception as error:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("harness.inference_attempts.emit_failed", error_type=type(error).__name__)


def _endpoint_of(config: Any, provider: str) -> str | None:
    if provider == "azure":
        return endpoint_host(config.azure.endpoint)
    if provider == "bedrock":
        return None
    return endpoint_host(config.openai_compat.base_url)


def metered_judge_call(
    complete: Callable[..., Awaitable[str]],
) -> Callable[..., Awaitable[str]]:
    """Write one row for a judge client's ``complete``, however it ends."""

    @functools.wraps(complete)
    async def metered(self: Any, messages: Any, **kwargs: Any) -> str:
        started_at = datetime.now(UTC)
        started = time.monotonic()
        timing = {"started_at": started_at, "started": started}
        try:
            answer = await complete(self, messages, **kwargs)
        except asyncio.CancelledError:
            _write(self, messages, status="cancelled", **timing)
            raise
        except Exception as exc:
            cause = exc.__cause__ or exc
            status = "timeout" if isinstance(cause, TimeoutError) else "error"
            _write(self, messages, status=status, exc=exc, **timing)
            raise
        _write(self, messages, status="ok", answer=answer, **timing)
        return answer

    return metered
