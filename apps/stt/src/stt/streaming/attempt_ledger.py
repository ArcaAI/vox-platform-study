"""A streaming session's attempt rows: one per engine it ran on (TASK-1150 A-3).

A row per window would swamp the table, so a session writes one row per stretch on one engine, and a
failed window is only a span. The session manager opens a leg when an engine goes live, moves it on a
switch, and closes the last one when the session is removed. Every terminal path ends in that
removal, abnormal ones included, so that is where the final row is written.

A leg that a failing engine ended is ``error`` with the class of its last failure. A manual switch
away from a healthy engine ends its leg ``ok``.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from stt.core.inference_attempts import emit_attempt, emit_window_failure
from stt.pipeline.attempt_legs import AttemptLeg, compute_fields
from stt.streaming.usage_segments import EngineUsageCounters, segment_device

OPERATION = "transcribe.stream"
#: `SESSION_FINISHED_STATUSES` → attempt status. `closed` and `recovered` finished normally.
_STATUS_BY_OUTCOME = {"failed": "error", "reaped": "timeout"}


@dataclass
class _OpenLeg:
    leg: AttemptLeg
    index: int
    started_at: datetime
    started: float
    counters: EngineUsageCounters
    ttft_ms: int | None = None
    response_chars: int = 0
    last_failure: str | None = None


class SessionAttemptLedger:
    """The legs of one session. The caller guards these calls: none may reach the audio path."""

    def __init__(self, *, tenant_id: str | None, session_id: str, local_device: str) -> None:
        self._tenant_id = tenant_id or ""
        self._session_id = session_id
        self._local_device = local_device
        self._open: _OpenLeg | None = None
        self._next_index = 0

    def open_leg(self, leg: AttemptLeg, counters: EngineUsageCounters) -> None:
        self._open = _OpenLeg(
            leg=leg,
            index=self._next_index,
            started_at=datetime.now(UTC),
            started=time.monotonic(),
            counters=counters,
        )
        self._next_index += 1

    def switch_to(self, leg: AttemptLeg, counters: EngineUsageCounters) -> None:
        live = self._open
        status = "error" if live is not None and live.last_failure else "ok"
        self._write(status, counters)
        self.open_leg(leg, counters)

    def note_final(self, text: str) -> None:
        """One final transcript, by its length. It proves the engine is answering."""
        live = self._open
        if live is None or not text:
            return
        if live.ttft_ms is None:
            live.ttft_ms = int((time.monotonic() - live.started) * 1000)
        live.response_chars += len(text)
        live.last_failure = None

    def note_window_failure(self, exc: BaseException) -> None:
        live = self._open
        if live is None:
            return
        live.last_failure = type(exc).__name__
        emit_window_failure(provider=live.leg.provider, error_class=live.last_failure)

    def close(self, outcome: str, counters: EngineUsageCounters) -> None:
        self._write(_STATUS_BY_OUTCOME.get(outcome, "ok"), counters)
        self._open = None

    def _write(self, status: str, counters: EngineUsageCounters) -> None:
        live = self._open
        if live is None:
            return
        emit_attempt(
            started_at=live.started_at,
            tenant_id=self._tenant_id,
            request_id=self._session_id,
            operation=OPERATION,
            attempt=live.index,
            status=status,
            total_ms=int((time.monotonic() - live.started) * 1000),
            ttft_ms=live.ttft_ms,
            response_chars=live.response_chars,
            error_class=live.last_failure if status != "ok" else None,
            **_byte_fields(live.counters, counters),
            **compute_fields(
                live.leg,
                counters.processing_seconds - live.counters.processing_seconds,
                segment_device(live.leg.deployment, self._local_device),
                engine_seconds=_engine_seconds(live.counters, counters),
            ),
            **live.leg.fields(),
        )


def _byte_fields(start: EngineUsageCounters, end: EngineUsageCounters) -> dict[str, Any]:
    """Bytes this leg moved to a third party. None on an engine that made no such call."""
    request = end.request_bytes - start.request_bytes
    response = end.response_bytes - start.response_bytes
    if end.byte_source is None or (request <= 0 and response <= 0):
        return {}
    return {"request_bytes": max(0, request), "response_bytes": max(0, response)}


def _engine_seconds(start: EngineUsageCounters, end: EngineUsageCounters) -> float | None:
    """This leg's measured engine time (TASK-1188 P3-OD-2). None when its engine measured none."""
    delta = end.engine_seconds - start.engine_seconds
    return delta if delta > 0 else None
