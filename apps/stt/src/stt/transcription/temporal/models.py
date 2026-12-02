"""Payloads and constants for batch transcription on Temporal (TASK-1184 W5).

CLAIM-CHECK ONLY. Every dataclass here is a Temporal payload, so it is written to
Temporal history. None may carry audio, transcript text, a storage credential, a
voice profile or the resolved spec. They carry identifiers: the job id, the tenant
id, the pool, and the trace/request ids. The activity pulls everything else from
the gateway at execution time (``GET /internal/stt/jobs/{id}/dispatch``), the same
way BYO provider overrides are pulled today. Postgres stays the source of truth.

``CLAIM_CHECK_FIELDS`` pins the allowed field names, and a test fails when a field
is added without updating it on purpose.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from ...core.exceptions import NON_RETRYABLE_EXCEPTIONS

#: Registered names. The gateway starts the workflow BY NAME (`@temporalio/client`), so
#: renaming either one is a wire change.
WORKFLOW_NAME = "BatchTranscriptionWorkflow"
ACTIVITY_NAME = "transcribe_audio"
TIMEOUTS_ACTIVITY_NAME = "resolve_batch_activity_timeouts"
#: Lab E-17 T0 (2026-11-25): the workflow's terminal failure report (`/fail`).
REPORT_FAILURE_ACTIVITY_NAME = "report_batch_job_failed"

#: One activity task queue per GPU pool (§5.8). The workflow runs on the same queue.
TASK_QUEUE_PREFIX = "stt-batch-"
_POOL_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")

#: ApplicationError ``type`` strings for the outcomes the Dramatiq actor skipped
#: (`SkipMessage`). They are non-retryable by construction.
SKIP_TYPE_NOT_FOUND = "NOT_FOUND"
SKIP_TYPE_RESOLVED_SPEC_REQUIRED = "RESOLVED_SPEC_REQUIRED"
SKIP_TYPE_LANGUAGE_MODE_UNSUPPORTED = "LANGUAGE_MODE_UNSUPPORTED"
SKIP_TYPE_JOB_CANCELLED = "JOB_CANCELLED"

#: Retry-policy non-retryable types: the class names of ``NON_RETRYABLE_EXCEPTIONS``
#: (the activity raises those as ApplicationErrors typed by class name) plus the skip
#: types above. Temporal matches ``type`` by exact string, not by subclass, so the
#: activity also sets ``non_retryable=True`` on every error it classifies here.
NON_RETRYABLE_ERROR_TYPES: tuple[str, ...] = tuple(
    sorted(
        {cls.__name__ for cls in NON_RETRYABLE_EXCEPTIONS}
        | {
            SKIP_TYPE_NOT_FOUND,
            SKIP_TYPE_RESOLVED_SPEC_REQUIRED,
            SKIP_TYPE_LANGUAGE_MODE_UNSUPPORTED,
            SKIP_TYPE_JOB_CANCELLED,
        }
    )
)


def task_queue_for_pool(pool: str) -> str:
    """``stt-batch-<pool>``. Refuses a pool name that could not be a Kubernetes label."""
    if not isinstance(pool, str) or not _POOL_RE.match(pool):
        raise ValueError(f"invalid STT batch pool name {pool!r}: lowercase letters, digits, '-'")
    return f"{TASK_QUEUE_PREFIX}{pool}"


@dataclass(frozen=True)
class BatchTranscriptionInput:
    """The workflow input the gateway sends. Workflow id = ``job_id``."""

    job_id: str
    tenant_id: str
    pool: str
    request_id: str | None = None
    traceparent: str | None = None
    tracestate: str | None = None


@dataclass(frozen=True)
class TranscribeAudioInput:
    """The activity input. Identifiers only; the activity pulls the rest."""

    job_id: str
    tenant_id: str
    request_id: str | None = None
    traceparent: str | None = None
    tracestate: str | None = None

    def trace_carrier(self) -> dict[str, Any] | None:
        """The carrier shape ``job_context`` reads (the Dramatiq ``hope_trace`` option)."""
        carrier = {
            key: value
            for key, value in (
                ("traceparent", self.traceparent),
                ("tracestate", self.tracestate),
                ("requestId", self.request_id),
            )
            if value
        }
        return carrier or None


@dataclass(frozen=True)
class BatchActivityTimeouts:
    """Worker-side timeouts, read once by a local activity and so recorded in history."""

    start_to_close_seconds: int


@dataclass(frozen=True)
class ReportBatchJobFailedInput:
    """The terminal failure report's input. ``error_code`` is a type name, never error text."""

    job_id: str
    tenant_id: str
    error_code: str


@dataclass(frozen=True)
class TranscribeAudioResult:
    """``outcome`` is ``completed`` or ``duplicate`` (the job already had an outcome)."""

    job_id: str
    outcome: str


@dataclass
class BatchCheckpoint:
    """The heartbeat details. Stage names and counters only, never text.

    ``chunk_offset`` is the number of decode chunks the attempt finished. A retry reads
    the previous attempt's last checkpoint from ``activity.info().heartbeat_details``.
    """

    stage: str = "claimed"
    chunk_offset: int = 0
    attempt: int = 1

    def to_details(self) -> dict[str, Any]:
        return {"stage": self.stage, "chunk_offset": self.chunk_offset, "attempt": self.attempt}

    @classmethod
    def from_details(cls, details: Any) -> BatchCheckpoint | None:
        if not isinstance(details, dict):
            return None
        stage = details.get("stage")
        offset = details.get("chunk_offset")
        attempt = details.get("attempt")
        if not isinstance(stage, str) or stage not in CHECKPOINT_STAGES:
            return None
        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
            offset = 0
        if not isinstance(attempt, int) or isinstance(attempt, bool) or attempt < 1:
            attempt = 1
        return cls(stage=stage, chunk_offset=offset, attempt=attempt)


#: Ordered stages of one attempt. ``completed`` means `/complete` already succeeded.
CHECKPOINT_STAGES: tuple[str, ...] = (
    "claimed",
    "downloaded",
    "decoding",
    "decoded",
    "transcript_stored",
    "completed",
)

#: Every field name a payload above may carry. See the module docstring.
CLAIM_CHECK_FIELDS: frozenset[str] = frozenset(
    {
        "job_id",
        "tenant_id",
        "pool",
        "request_id",
        "traceparent",
        "tracestate",
        "start_to_close_seconds",
        "outcome",
        "stage",
        "chunk_offset",
        "attempt",
        "error_code",
    }
)

__all__ = [
    "ACTIVITY_NAME",
    "BatchActivityTimeouts",
    "BatchCheckpoint",
    "BatchTranscriptionInput",
    "CHECKPOINT_STAGES",
    "CLAIM_CHECK_FIELDS",
    "NON_RETRYABLE_ERROR_TYPES",
    "REPORT_FAILURE_ACTIVITY_NAME",
    "ReportBatchJobFailedInput",
    "SKIP_TYPE_JOB_CANCELLED",
    "SKIP_TYPE_LANGUAGE_MODE_UNSUPPORTED",
    "SKIP_TYPE_NOT_FOUND",
    "SKIP_TYPE_RESOLVED_SPEC_REQUIRED",
    "TASK_QUEUE_PREFIX",
    "TIMEOUTS_ACTIVITY_NAME",
    "TranscribeAudioInput",
    "TranscribeAudioResult",
    "WORKFLOW_NAME",
    "task_queue_for_pool",
]
