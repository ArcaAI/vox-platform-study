"""One provider attempt, timed and counted for its row (TASK-1150 C-6, AC-29).

A generation may make several attempts, each against the same mutable byte record, so this keeps
what THIS attempt added rather than the loop's running total. ``begin`` opens an attempt and
``finish`` closes it, and a second ``finish`` is a no-op: a stream's generator and its producer may
both see the end of one attempt.

Compute leaves here ``unavailable`` on every row (OD-13, `enums.prisma:605-609`). This service is
stateless per call and is never told which device an engine runs on: the gateway knows
(`usageLedger/compute-device.resolver.ts`) and labels a platform engine's row from ``total_ms`` at
ingest (`ai-inference-attempt.service.ts`). A tenant endpoint or cloud vendor stays ``unavailable``.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

from hope_obs.inference_attempt import CANDIDATE_KINDS, agent_slug_token

from text.core.connection import resolve_connection
from text.core.inference_attempts import emit_attempt, endpoint_host
from text.core.logging import get_logger
from text.models.requests import GenerateRequest
from text.providers.pool import ProviderByteCounts
from text.routing.usage import (
    _credential_attribution,
    _extract_stream_usage,
    _extract_usage,
    funding_label,
)
from text.services.rate_limiter import estimate_tokens
from text.services.retry_handler import provider_status_code_from

logger = get_logger(__name__)

_STATUS_OK = "ok"
_STATUS_ERROR = "error"
_STATUS_TIMEOUT = "timeout"
STATUS_CANCELLED = "cancelled"


def status_of(exc: BaseException) -> str:
    return _STATUS_TIMEOUT if isinstance(exc, TimeoutError) else _STATUS_ERROR


class AttemptMeter:
    """The row of each attempt of one generation. Nothing here raises into the call."""

    def __init__(
        self,
        request: GenerateRequest,
        *,
        operation: str,
        provider: str,
        model: str | None,
        locality: str,
        tenant_id: str | None,
        request_id: str,
    ) -> None:
        #: What every row of this generation shares. ``None`` writes no rows at all.
        self._common: dict[str, Any] | None = None
        self._estimated_input = 0
        try:
            byok, connection_id = _credential_attribution(request)
            funding = funding_label(byok)
            connection = resolve_connection(request)
            kind = request.candidate_kind
            self._common = {
                "tenant_id": tenant_id or "",
                "request_id": request_id,
                "operation": operation,
                "provider": provider,
                "model": model,
                # TASK-1166 L3: the agent this generation ran for. A non-token slug drops the column.
                "agent_slug": agent_slug_token(request.agent_slug),
                "locality": locality,
                "funding_tier": funding,
                "deployment": _deployment(funding, locality),
                "connection_id": connection_id,
                "endpoint_host": endpoint_host(connection.base_url if connection else None),
                "tier": request.candidate_tier or 1,
                "candidate_kind": kind if kind in CANDIDATE_KINDS else "primary",
                "request_chars": len(request.prompt) + len(request.system_prompt or ""),
            }
            #: Only a count survives of what the engine was sent, never the text.
            self._estimated_input = estimate_tokens(
                f"{request.system_prompt or ''} {request.prompt}"
            )
        except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("text.inference_attempts.open_failed", error_type=type(exc).__name__)
        self._counts: ProviderByteCounts | None = None
        self._open = False
        self._reset(0)

    def _reset(self, attempt: int) -> None:
        self._attempt = attempt
        self._started_at = datetime.now(UTC)
        self._started = time.monotonic()
        self._ttft_ms: int | None = None
        self._response_chars = 0
        self._input_tokens: int | None = None
        self._output_tokens: int | None = None
        #: In memory for this attempt only; reduced to a count at ``finish``, never written out.
        self._produced: list[str] = []
        counts = self._counts
        self._base = (
            (counts.requests, counts.request_bytes, counts.response_bytes) if counts else (0, 0, 0)
        )

    def bind_bytes(self, counts: ProviderByteCounts) -> None:
        """Count against this record from the next ``begin``."""
        self._counts = counts

    def begin(self, attempt: int) -> None:
        self._reset(attempt)
        self._open = True

    def observe_chunk(self, chunk: Any) -> None:
        """One streamed chunk of this attempt. Take-last for usage, as the terminal frame is."""
        try:
            if self._ttft_ms is None:
                self._ttft_ms = int((time.monotonic() - self._started) * 1000)
            if chunk.type in ("chunk", "reasoning") and chunk.content:
                self._response_chars += len(chunk.content)
                self._produced.append(chunk.content)
            elif chunk.type == "usage" and isinstance(chunk.data, dict):
                self._input_tokens, self._output_tokens, _ = _extract_stream_usage(chunk.data)
        except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("text.inference_attempts.observe_failed", error_type=type(exc).__name__)

    def succeed(self, content: str, reasoning: str, result: Any) -> None:
        """A blocking attempt's success, read off what the provider returned."""
        try:
            self._response_chars = len(content or "") + len(reasoning or "")
            self._produced = [content or "", reasoning or ""]
            self._input_tokens, self._output_tokens, _ = _extract_usage(result)
        except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("text.inference_attempts.observe_failed", error_type=type(exc).__name__)
        self.finish(_STATUS_OK)

    def fail(self, exc: BaseException) -> None:
        self.finish(status_of(exc), exc=exc)

    def refuse(self, error_class: str) -> None:
        """No call was made, and why: a row with no durations a caller could read as a call."""
        if self._common is None:
            return
        emit_attempt(
            started_at=datetime.now(UTC),
            attempt=0,
            status=_STATUS_ERROR,
            error_class=error_class,
            **self._common,
        )

    def finish(
        self, status: str = _STATUS_OK, *, exc: BaseException | None = None, cause: str | None = None
    ) -> None:
        """Close the open attempt and write its row. A no-op when none is open."""
        if not self._open or self._common is None:
            return
        self._open = False
        try:
            estimated = status == _STATUS_OK and self._estimate_missing_usage()
            emit_attempt(
                started_at=self._started_at,
                attempt=self._attempt,
                status=status,
                total_ms=int((time.monotonic() - self._started) * 1000),
                ttft_ms=self._ttft_ms,
                response_chars=self._response_chars,
                input_tokens=self._input_tokens,
                output_tokens=self._output_tokens,
                # The class name only: an exception's message can quote the prompt.
                error_class=type(exc).__name__ if exc is not None else cause,
                http_status=_http_status(exc),
                usage_estimated=True if estimated else None,
                **self._bytes(),
                **self._common,
            )
        except Exception as error:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("text.inference_attempts.emit_failed", error_type=type(error).__name__)

    def _estimate_missing_usage(self) -> bool:
        """Fill a count the engine did not report with an estimate. True if one was filled.

        A reported count always wins. Zero is "not reported": the wire coercion defaults an absent
        count to 0, and a completed call is never free.
        """
        filled = False
        if not self._input_tokens:
            self._input_tokens = self._estimated_input
            filled = filled or self._input_tokens > 0
        if not self._output_tokens:
            self._output_tokens = estimate_tokens(" ".join(self._produced))
            filled = filled or self._output_tokens > 0
        return filled

    def _bytes(self) -> dict[str, int]:
        """What this attempt moved. Nothing when it reached no pooled transport."""
        counts = self._counts
        if counts is None or counts.requests == self._base[0]:
            return {}
        return {
            "request_bytes": counts.request_bytes - self._base[1],
            "response_bytes": counts.response_bytes - self._base[2],
        }


def _deployment(funding: str, locality: str) -> str:
    """Spelled as the ledger spells it, so a row and a usage event join on it."""
    if funding == "tenant":
        return "BYOK"
    return "SELF_HOSTED" if locality == "local" else "CLOUD"


def _http_status(exc: BaseException | None) -> int | None:
    if exc is None:
        return None
    status = provider_status_code_from(exc)
    return status if isinstance(status, int) and 100 <= status <= 599 else None
