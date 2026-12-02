"""One synthesis attempt against one candidate, and its row (TASK-1150 C-6, AC-29, OD-13).

Characters in and audio bytes out, as counts only: the text is never kept.

Compute: `enums.prisma:605-609`. Generation wall clock is OCCUPANCY, not device time (the cluster
time-slices its cards), so a platform engine's figure is ``apportioned``, on the device it is
configured for. A cloud vendor ran the model somewhere this service cannot see and reports no
figure: ``unavailable``. A tenant's own endpoint records only this service's CPU (TASK-1188 H5).
Memory is never known per request.
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import structlog.contextvars
from hope_obs.inference_attempt import is_byo_self_hosted, platform_cpu_fields

from tts.core.inference_attempts import emit_attempt, endpoint_host
from tts.core.logging import get_logger
from tts.providers.base import AudioChunk, CredentialPosture, SynthesisStream
from tts.spec import ResolvedTtsCandidate

logger = get_logger(__name__)

STATUS_OK = "ok"
STATUS_ERROR = "error"
STATUS_TIMEOUT = "timeout"
STATUS_CANCELLED = "cancelled"
_APPORTIONED = "apportioned"
_TIER_BY_KIND = {"tenant-default": 2, "platform-default": 3}


def compute_fields(funding: str, locality: str, device: str | None, seconds: float) -> dict[str, Any]:
    """The compute figures of one attempt, each with its source. Empty means all ``unavailable``.

    TASK-1188 H5: a tenant's own endpoint ran the model on the tenant's hardware, so the attempt
    records only this service's CPU while it waited, never a GPU figure, whatever ``device`` says.
    """
    if is_byo_self_hosted(funding_tier=funding, locality=locality):
        return platform_cpu_fields(seconds)
    if funding != "platform" or locality != "local" or not device:
        return {}
    if device.startswith(("cuda", "mps")):
        return {"gpu_seconds": seconds, "gpu_source": _APPORTIONED}
    if device == "cpu":
        return {"cpu_seconds": seconds, "cpu_source": _APPORTIONED}
    return {}


class SynthesisAttempt:
    """Open from construction until the first ``finish``. Nothing here raises into the call."""

    def __init__(
        self,
        candidate: ResolvedTtsCandidate,
        engine: Any,
        *,
        operation: str,
        attempt: int,
        chars: int,
        device: str | None,
        request_id: str = "",
    ) -> None:
        self._open = True
        self._started_at = datetime.now(UTC)
        self._started = time.perf_counter()
        self._ttfa_ms: int | None = None
        self._bytes = 0
        self._chars = chars
        self._device = device
        self._candidate = candidate
        self._engine = engine
        self._operation = operation
        self._attempt = attempt
        self._request_id = request_id

    def add_chars(self, chars: int) -> None:
        self._chars += chars

    def audio(self, chunk: AudioChunk) -> None:
        if self._ttfa_ms is None:
            self._ttfa_ms = int((time.perf_counter() - self._started) * 1000)
        self._bytes += len(chunk.data)

    def finish(self, status: str = STATUS_OK, *, exc: BaseException | None = None) -> None:
        """Write the row. A no-op when already written, so a ``finally`` may always call it."""
        if not self._open:
            return
        self._open = False
        try:
            emit_attempt(started_at=self._started_at, **self._fields(status, exc))
        except Exception as error:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("tts.inference_attempts.emit_failed", error_type=type(error).__name__)

    def fail(self, exc: BaseException) -> None:
        self.finish(STATUS_TIMEOUT if isinstance(exc, TimeoutError) else STATUS_ERROR, exc=exc)

    def _fields(self, status: str, exc: BaseException | None) -> dict[str, Any]:
        candidate = self._candidate
        connection = candidate.connection
        context = structlog.contextvars.get_contextvars()
        funding = candidate.funding_tier
        # OD-9: a tenant's own endpoint is local. Only a vendor's adapter declares BYOK.
        posture = getattr(self._engine, "credential_posture", None)
        locality = "cloud" if posture is CredentialPosture.BYOK else "local"
        elapsed = time.perf_counter() - self._started
        http_status = getattr(exc, "status_code", None)
        return {
            "tenant_id": context.get("tenantId") or candidate.agent.tenant_id,
            "request_id": self._request_id or context.get("requestId") or uuid4().hex,
            "operation": self._operation,
            "attempt": self._attempt,
            "status": status,
            "provider": candidate.engine or "",
            "model": candidate.model.slug,
            "connection_id": connection.connection_id if connection else None,
            "endpoint_host": endpoint_host(connection.base_url if connection else None),
            "tier": _TIER_BY_KIND.get(candidate.kind, 1),
            "candidate_kind": candidate.kind,
            "funding_tier": funding,
            "locality": locality,
            "deployment": (
                "BYOK" if funding == "tenant" else ("SELF_HOSTED" if locality == "local" else "CLOUD")
            ),
            "ttft_ms": self._ttfa_ms,
            "total_ms": int(elapsed * 1000),
            "request_chars": self._chars,
            "response_bytes": self._bytes,
            # The class name only: an exception's message can quote the input.
            "error_class": type(exc).__name__ if exc is not None else None,
            "http_status": (
                http_status if isinstance(http_status, int) and 100 <= http_status <= 599 else None
            ),
            **compute_fields(funding, locality, self._device, elapsed),
        }


class MeteredSynthesisStream:
    """A natively duplex engine's stream, with its one row. Delegates everything else unchanged."""

    def __init__(self, stream: SynthesisStream, attempt: SynthesisAttempt) -> None:
        self._stream = stream
        self._attempt = attempt

    async def push_text(self, text: str) -> None:
        self._attempt.add_chars(len(text))
        await self._stream.push_text(text)

    async def flush(self) -> None:
        await self._stream.flush()

    async def end_input(self) -> None:
        await self._stream.end_input()

    def __aiter__(self) -> AsyncIterator[AudioChunk]:
        return self._frames()

    async def _frames(self) -> AsyncIterator[AudioChunk]:
        try:
            async for chunk in self._stream:
                self._attempt.audio(chunk)
                yield chunk
            self._attempt.finish()
        except Exception as exc:
            self._attempt.fail(exc)
            raise
        finally:
            self._attempt.finish(STATUS_CANCELLED)

    async def aclose(self) -> None:
        try:
            await self._stream.aclose()
        finally:
            self._attempt.finish(STATUS_CANCELLED)
