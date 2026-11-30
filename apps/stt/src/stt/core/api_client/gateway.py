"""HTTP client for write operations through API Gateway."""

import re
from datetime import datetime
from typing import Any, cast

import httpx
import structlog

from stt.core.config.settings import get_settings
from stt.core.exceptions import APIGatewayError, JobConflictError, JobTerminalError
from stt.core.loop_local import get_loop_local

logger = structlog.get_logger(__name__)
settings = get_settings()

#: Statuses a job can never leave — it already has an outcome the client can see.
#: Mirrors ``TranscriptionJobEntity.isTerminal`` (completed | failed | cancelled | dead)
#: and the ``TranscriptionJobStatus`` Prisma enum. PROCESSING is deliberately NOT here:
#: it is a CLAIM, and a claim whose worker died is exactly the case this set exists to
#: tell apart from a finished job.
TERMINAL_JOB_STATUSES = frozenset({"COMPLETED", "FAILED", "CANCELLED", "DEAD"})

# TASK-992 — the DEPRECATED legacy-body parser (removed in R4). A gateway that
# predates TASK-992 wrote the refused status into the message and nowhere else,
# as a generic `500 DOMAIN.BUSINESS`. Kept only for the rolling-deploy window in
# which a NEW worker talks to an OLD gateway; registered in
# `docs/operations/deprecation-register.md`.
_LEGACY_STATE_REFUSAL = re.compile(r"Cannot (?:start|fail|complete|cancel|reclaim|restart) job in (?P<status>[A-Z_]+) status")

#: The machine-readable code the TASK-992 gateway answers a refused claim with.
STATE_TRANSITION_CODE = "DOMAIN.INVALID_STATE_TRANSITION"

#: TASK-1184 W8 (C-W8-6) — the lease epoch a streaming writer sends with its gateway writes.
SESSION_EPOCH_HEADER = "X-Hope-Session-Epoch"


def _with_epoch(headers: dict[str, str] | None, epoch: int | None) -> dict[str, str] | None:
    """``headers`` plus ``X-Hope-Session-Epoch`` when an epoch is known; unchanged otherwise."""
    if epoch is None:
        return headers
    return {**(headers or {}), SESSION_EPOCH_HEADER: str(int(epoch))}


class APIGatewayClient:
    """HTTP client for write operations through API Gateway.

    All database writes go through the API Gateway to ensure:
    - Proper validation
    - Audit logging
    - Consistent data handling
    """

    def __init__(self, base_url: str, api_key: str, timeout: int = 30) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self._client: httpx.AsyncClient | None = None

    async def _get_client(self) -> httpx.AsyncClient:
        """Get or create the HTTP client."""
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self.base_url,
                timeout=self.timeout,
                headers={
                    "X-Internal-Service-Key": self.api_key,
                    "Content-Type": "application/json",
                },
            )
        return self._client

    async def close(self) -> None:
        """Close the HTTP client."""
        if self._client:
            await self._client.aclose()
            self._client = None

    async def _request(
        self,
        method: str,
        path: str,
        json: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Make an HTTP request to the API Gateway."""
        client = await self._get_client()
        normalized_path = path if path.startswith("/") else f"/{path}"

        try:
            response = await client.request(
                method=method,
                url=normalized_path,
                json=json,
                params=params,
                headers=headers,
            )

            response.raise_for_status()
            return cast(dict[str, Any], response.json())
        except httpx.HTTPStatusError as e:
            logger.error(
                "API Gateway request failed",
                method=method,
                path=normalized_path,
                status_code=e.response.status_code,
                response_text=e.response.text[:500],
            )
            raise APIGatewayError(
                f"API Gateway request failed: {e.response.status_code}",
                details={"status_code": e.response.status_code, "path": normalized_path},
            ) from e
        except httpx.RequestError as e:
            logger.error(
                "API Gateway connection error",
                method=method,
                path=normalized_path,
                error=str(e),
            )
            raise APIGatewayError(f"API Gateway connection error: {e}") from e

    # =========================================================================
    # Transcription Job Lifecycle
    # =========================================================================

    @staticmethod
    def _tenant_headers(tenant_id: str | None) -> dict[str, str] | None:
        """Per-request tenant addressing (BUG-013).

        The worker is a single platform-wide process servicing every tenant's
        queue from ONE credential, so the tenant cannot come from the credential
        — the gateway would otherwise derive it from the internal API-key row
        (pinned to the platform default tenant) and every other tenant's job
        would 404 on the tenant-scoped lookup.

        Deliberately NOT ``X-Tenant-Id``: the gateway's global ``ContextInterceptor``
        rejects that header with 400 whenever it diverges from the authenticated
        principal's tenant, and the worker's API-key row carries a ``userId``, so
        CLS *does* get a user and the divergence guard *does* fire. This header is
        the internal-only channel the STT controller gates on the platform
        credential instead.

        Omitted when no tenant is supplied so the request shape is unchanged for
        callers that have not been upgraded.
        """
        return {"X-Internal-Tenant-Id": tenant_id} if tenant_id else None

    async def start_job(
        self,
        job_id: str,
        worker_id: str,
        tenant_id: str | None = None,
    ) -> dict[str, Any]:
        """Mark a transcription job as PROCESSING.

        Calls NestJS ``PATCH /internal/stt/jobs/{id}/start`` which expects
        an ``InternalStartJobRequest`` body with ``workerId``.

        ``tenant_id`` addresses the job's OWNING tenant (see ``_tenant_headers``).

        TASK-992 — this endpoint is a CLAIM, not merely a start. It is called at
        the top of the actor on EVERY delivery, and the gateway decides what that
        means for the row's current status: QUEUED starts, PROCESSING under a
        DIFFERENT worker is RECLAIMED, PROCESSING under this same worker is an
        idempotent no-op, and FAILED with retries left is re-attempted. So the
        ordinary outcome of a redelivery is a 200 and a job that finishes — the
        audio lives in object storage and is re-downloaded on every delivery
        (step 3 below), so a crashed attempt loses nothing that matters.

        A refusal is classified from the RESPONSE BODY:

        * ``JobTerminalError`` — no claim will ever succeed (COMPLETED /
          CANCELLED / DEAD, or a claim budget the gateway has just spent, in
          which case it has already moved the row to DEAD). ACK the delivery.
        * ``JobConflictError`` — refused for now; the broker should retry.
        * ``APIGatewayError`` — not a state-machine refusal at all (auth,
          validation, a transient 5xx). Unchanged, and retryable.

        .. note::
           This SUPERSEDES the TASK-991 W2-4 design, which read the status back
           with a second HTTP call and ended a PROCESSING job FAILED. That threw
           away a recoverable transcription — its premise, that "the previous
           attempt's audio went with its process", was not true — and, seeing
           only a status, it could not tell another worker's claim from this
           worker's own, so a retried ``/start`` could fail a job that was
           running fine.
        """
        try:
            return await self._request(
                "PATCH",
                f"/internal/stt/jobs/{job_id}/start",
                json={"workerId": worker_id},
                headers=self._tenant_headers(tenant_id),
            )
        except APIGatewayError as e:
            verdict = self._classify_state_conflict(e)
            if verdict == "terminal":
                raise JobTerminalError(
                    f"Job {job_id} is already in a terminal state",
                    details=e.details,
                ) from e
            if verdict == "conflict":
                raise JobConflictError(
                    f"Job {job_id} cannot be claimed yet",
                    details=e.details,
                ) from e
            raise

    @staticmethod
    def _classify_state_conflict(error: APIGatewayError) -> str | None:
        """Decide whether a refused claim is final or merely not-yet.

        Returns ``"terminal"``, ``"conflict"``, or ``None`` when this is not a
        state-machine refusal at all.

        The STRUCTURED branch is the real one, and it costs no extra request:
        the gateway owns the state machine, so it answers ``metadata.terminal``
        in the refusal itself. This side deliberately keeps NO opinion about
        which statuses are final — a worker maintaining that list is one
        release away from disagreeing with the server, which is the whole shape
        of the defect being fixed.

        .. deprecated:: TASK-992
           The substring branch reads the pre-TASK-992 body, a generic
           ``500 DOMAIN.BUSINESS`` whose only signal is English prose. Removed
           in R4. It keeps FAILED TERMINAL, unlike the structured branch: an old
           gateway genuinely cannot restart a failed job, so calling it retryable
           would only spin the worker through its whole backoff. PROCESSING is
           absent from that terminal set, and that omission IS the fix.
        """
        cause = error.__cause__
        if not isinstance(cause, httpx.HTTPStatusError):
            return None
        try:
            body = cause.response.json()
        except Exception:
            return None
        if not isinstance(body, dict):
            return None

        if body.get("code") == STATE_TRANSITION_CODE:
            metadata = body.get("metadata")
            terminal = bool(metadata.get("terminal")) if isinstance(metadata, dict) else False
            return "terminal" if terminal else "conflict"

        message = body.get("message")
        if not isinstance(message, str):
            return None
        match = _LEGACY_STATE_REFUSAL.search(message)
        if not match:
            return None
        return "terminal" if match.group("status") in TERMINAL_JOB_STATUSES else "conflict"

    async def update_job_progress(
        self,
        job_id: str,
        progress: int,
        tenant_id: str | None = None,
    ) -> dict[str, Any]:
        """Update job processing progress (0-100).

        Calls NestJS ``PATCH /internal/stt/jobs/{id}/progress`` which expects
        an ``InternalUpdateProgressRequest`` body with ``progress``.
        """
        return await self._request(
            "PATCH",
            f"/internal/stt/jobs/{job_id}/progress",
            json={"progress": progress},
            headers=self._tenant_headers(tenant_id),
        )

    async def complete_job(
        self,
        job_id: str,
        result_text: str,
        result_metadata: dict[str, Any] | None = None,
        tenant_id: str | None = None,
        duration_seconds: float | None = None,
        processing_time_seconds: float | None = None,
        engine: str | None = None,
        deployment: str | None = None,
        connection_id: str | None = None,
        device: str | None = None,
        request_bytes: int | None = None,
        response_bytes: int | None = None,
        byte_source: str | None = None,
        language_resolution: dict[str, Any] | None = None,
        engine_ms: float | None = None,
        engine_device: str | None = None,
    ) -> dict[str, Any]:
        """Mark a transcription job as COMPLETED with results.

                Calls NestJS ``PATCH /internal/stt/jobs/{id}/complete`` which expects
                an ``InternalCompleteJobRequest`` body with ``resultText`` and
                optional ``resultMetadata``.

        ``duration_seconds``/``processing_time_seconds``/
                ``engine``/``deployment``/``connection_id``/``device``/``request_bytes``/
                ``response_bytes``/``byte_source`` ride as TYPED, top-level sibling fields —
                NOT nested inside ``result_metadata`` — because the gateway encrypts
                that blob into ciphertext on the completing persist
                (``SttInternalService.completeJob``), making anything trapped only
                inside it unqueryable. ``result_metadata`` is passed through
                unchanged for compatibility; this is a second, typed channel, not a
                move. Each is omitted from the JSON body (never sent as ``null``)
                when left at its default ``None``, so an un-upgraded gateway sees an
                unchanged request shape. ``0.0`` is a real value and IS sent.
        """
        payload: dict[str, Any] = {"resultText": result_text}
        if result_metadata is not None:
            payload["resultMetadata"] = result_metadata
        if duration_seconds is not None:
            payload["durationSeconds"] = duration_seconds
        if processing_time_seconds is not None:
            payload["processingTimeSeconds"] = processing_time_seconds
        if engine is not None:
            payload["engine"] = engine
        if deployment is not None:
            payload["deployment"] = deployment
        # TASK-958 — WHICH connection of that engine was spent, so `AiUsageEvent`
        # can attribute a tenant's two accounts of one vendor separately.
        if connection_id is not None:
            payload["connectionId"] = connection_id
        # TASK-959 §3.2 — the device decides WHICH compute unit the gateway emits
        # for `processingTimeSeconds` (cuda/mps -> GPU_SECOND, cpu -> CPU_SECOND).
        # Without it the seconds the gateway already stores cannot be priced.
        if device is not None:
            payload["device"] = device
        # TASK-959 §4.2 — per-tenant network bytes, which can only come from the
        # application: the pod-level cAdvisor network series are dropped at scrape.
        # Absent on a self-hosted engine, which made no third-party call.
        if request_bytes is not None:
            payload["requestBytes"] = request_bytes
        if response_bytes is not None:
            payload["responseBytes"] = response_bytes
        if byte_source is not None:
            payload["byteSource"] = byte_source
        # TASK-1188 P3-OD-2 — a REMOTE engine's own measured decode time (the vLLM pool's
        # `x_hope.decode_ms`) and the device it ran on: the GPU figure of the call, beside
        # `processingTimeSeconds` on `device`, which stays this service's own occupancy.
        if engine_ms is not None:
            payload["engineMs"] = engine_ms
        if engine_device is not None:
            payload["engineDevice"] = engine_device
        # TASK-1004 — the job's LanguageResolution receipt (snake_case wire form):
        # which engine produced the result and the language parameters it applied.
        if language_resolution is not None:
            payload["languageResolution"] = language_resolution

        return await self._request(
            "PATCH",
            f"/internal/stt/jobs/{job_id}/complete",
            json=payload,
            headers=self._tenant_headers(tenant_id),
        )

    async def record_streaming_usage(
        self, summary: dict[str, Any], interrupted: bool
    ) -> dict[str, Any]:
        """Push a reaper-built streaming teardown summary to the gateway.

        Calls NestJS ``POST /internal/stt/streaming/usage`` so a session finalized
        by the STT inactivity reaper — after the gateway crashed and its removal
        retries were exhausted, leaving no ``removeSession`` caller to receive
        the DELETE-teardown response — still has its ``transcribe.stream`` usage
        metered. Idempotent on the session id at the ledger, so a push-back that
        races a late DELETE teardown never double-bills. ``tenant_id`` (from the
        summary) addresses the owning tenant, exactly like the job callbacks.
        """
        payload: dict[str, Any] = {**summary, "interrupted": interrupted}
        return await self._request(
            "POST",
            "/internal/stt/streaming/usage",
            json=payload,
            headers=self._tenant_headers(summary.get("tenant_id")),
        )

    async def fail_job(
        self,
        job_id: str,
        error_message: str,
        error_code: str | None = None,
        tenant_id: str | None = None,
    ) -> dict[str, Any]:
        """Mark a transcription job as FAILED.

        Calls NestJS ``PATCH /internal/stt/jobs/{id}/fail`` which expects
        an ``InternalFailJobRequest`` body with ``errorMessage`` and
        optional ``errorCode``.

        TASK-1184 — a refusal by the job state machine (the job already has its
        outcome) is classified exactly as ``start_job`` classifies it:
        ``JobTerminalError`` / ``JobConflictError``. Anything else is unchanged.
        """
        payload: dict[str, Any] = {"errorMessage": error_message}
        if error_code:
            payload["errorCode"] = error_code

        try:
            return await self._request(
                "PATCH",
                f"/internal/stt/jobs/{job_id}/fail",
                json=payload,
                headers=self._tenant_headers(tenant_id),
            )
        except APIGatewayError as e:
            verdict = self._classify_state_conflict(e)
            if verdict == "terminal":
                raise JobTerminalError(
                    f"Job {job_id} already has an outcome", details=e.details
                ) from e
            if verdict == "conflict":
                raise JobConflictError(
                    f"Job {job_id} cannot be failed yet", details=e.details
                ) from e
            raise

    # =========================================================================
    # Job Status Query (for cancellation polling)
    # =========================================================================

    async def get_job_status(self, job_id: str, tenant_id: str | None = None) -> str:
        """Get job status from API Gateway.

        Returns the status string (e.g. QUEUED, PROCESSING, CANCELLED).
        Used by workers to check for cancellation during processing.
        """
        result = await self._request(
            "GET",
            f"/internal/stt/jobs/{job_id}/status",
            headers=self._tenant_headers(tenant_id),
        )
        return cast(str, result.get("status", "UNKNOWN"))

    # =========================================================================
    # TASK-1184 W5 — the batch job's dispatch bundle (Temporal claim-check)
    # =========================================================================

    async def get_job_dispatch(self, job_id: str, tenant_id: str) -> dict[str, Any]:
        """Everything the Dramatiq message used to carry, pulled at execution time.

        On the Temporal engine the workflow payload carries ids only, so the activity
        reads the job's dispatch bundle here: the row's ``resolvedSpec`` snapshot and
        dispatch envelope, plus the storage descriptor and voice profiles re-resolved
        live (they carry credentials and biometric PHI, so they are never snapshotted
        and never written to Temporal history). Keys are the job body's kwarg names.
        """
        return await self._request(
            "GET",
            f"/internal/stt/jobs/{job_id}/dispatch",
            headers=self._tenant_headers(tenant_id),
        )

    # =========================================================================
    # Legacy Status Update (kept for backward compatibility)
    # =========================================================================

    async def update_job_status(
        self,
        job_id: str,
        status: str,
        progress: int | None = None,
        started_at: datetime | None = None,
        completed_at: datetime | None = None,
        error_code: str | None = None,
        error_message: str | None = None,
        worker_id: str | None = None,
    ) -> dict[str, Any]:
        """Update transcription job status (legacy generic endpoint)."""
        payload: dict[str, Any] = {"status": status}

        if progress is not None:
            payload["progress"] = progress
        if started_at:
            payload["startedAt"] = started_at.isoformat()
        if completed_at:
            payload["completedAt"] = completed_at.isoformat()
        if error_code:
            payload["errorCode"] = error_code
        if error_message:
            payload["errorMessage"] = error_message
        if worker_id:
            payload["workerId"] = worker_id

        return await self._request(
            "PATCH",
            f"/internal/stt/jobs/{job_id}/status",
            json=payload,
        )

    # =========================================================================
    # Transcript Creation
    # =========================================================================

    async def create_transcript(
        self,
        transcript_text: str,
        job_id: str | None = None,
        metadata: dict[str, Any] | None = None,
        consultation_id: str | None = None,
        tenant_id: str | None = None,
        transcription_source: str | None = None,
        idempotency_key: str | None = None,
        segments: list[dict[str, Any]] | None = None,
        session_epoch: int | None = None,
    ) -> dict[str, Any]:
        """Create a transcript context item.

        Calls NestJS ``POST /internal/stt/transcripts`` which expects
        a ``CreateTranscriptRequest`` body.

        Two callers:
          * batch/file: pass ``job_id`` — tenant/creator are derived from the job.
          * streaming finalize: pass ``consultation_id`` + ``tenant_id`` and omit
            ``job_id`` (streaming sessions have no TranscriptionJob).

        Args:
            transcript_text: Full transcript text.
            job_id: Transcription job ID (batch path). Omit for streaming.
            metadata: Optional metadata (word timestamps, confidence, etc.).
            consultation_id: Consultation to associate the transcript with.
                Required when ``job_id`` is omitted.
            tenant_id: Owning tenant ID. Required when ``job_id`` is omitted.
            transcription_source: ``"streaming"`` or ``"batch"`` (event label).
            idempotency_key: Optional client-supplied dedup key sent as the
                ``Idempotency-Key`` header (outbox/retry seam).
                NOTE: the gateway does not yet consume this header — today the
                streaming path is already deduped server-side by
                ``consultationId``; the header is forward-compatible and becomes
                authoritative once apps/api honors it.
            segments: Consumer-shaped transcript segments —
                ``{idx, t0Ms, t1Ms, speaker, text, charStart, charEnd}``, camelCase,
                milliseconds. Maps onto the typed ``CreateTranscriptRequest.segments``
                field, which is what feeds ``TranscriptSegment`` rows and therefore
                the harness evidence-grounding chain. Omit (or pass empty) and the
                gateway persists no segments.
        """
        payload: dict[str, Any] = {
            "transcriptText": transcript_text,
        }
        # Sent as a TOP-LEVEL typed field, deliberately NOT inside `metadata`:
        # metadata is an untyped JsonValue, so a wrong shape there bypasses
        # class-validator entirely and silently persists null columns. On
        # the typed field a bad shape is a 400.
        if segments:
            payload["segments"] = segments
        if job_id:
            payload["jobId"] = job_id
        if metadata is not None:
            payload["metadata"] = metadata
        if consultation_id:
            payload["consultationId"] = consultation_id
        if tenant_id:
            payload["tenantId"] = tenant_id
        if transcription_source:
            payload["transcriptionSource"] = transcription_source

        # Only attach a header when its value is supplied so the request shape is
        # unchanged for existing callers (the gateway ignores Idempotency-Key for
        # now). `X-Internal-Tenant-Id` addresses the owning tenant: the batch path resolves
        # the job by id under the tenant-scoped extension, so without it a
        # non-default tenant's create 404s exactly like /start did (BUG-013).
        headers = self._tenant_headers(tenant_id) or {}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        # TASK-1184 W8 (C-W8-6) — the streaming writer's lease epoch; see `post_stt_segments`.
        headers = _with_epoch(headers, session_epoch) or {}

        return await self._request(
            "POST",
            "/internal/stt/transcripts",
            json=payload,
            headers=headers or None,
        )

    async def post_stt_segments(
        self, body: dict[str, Any], *, session_epoch: int | None = None
    ) -> dict[str, Any]:
        """Deliver a batch of streaming finals to ``POST /internal/stt/segments``.

        ``body`` is ``{tenantId, consultationId, sttSessionId, audioOffsetMs,
        segments:[{utteranceIndex, text, speaker?, startMs, endMs, capturedAt,
        language?}]}`` with session-relative milliseconds. The gateway dedups on
        ``(sttSessionId, utteranceIndex)``, so a redelivered batch is harmless and
        answers ``{accepted, duplicates, lastSegmentSeq}``.

        ``session_epoch`` — TASK-1184 W8 (C-W8-6): the writer's lease epoch, sent as
        ``X-Hope-Session-Epoch``; the gateway refuses one older than the session's current
        lease (409 ``STT_EPOCH_STALE``). ``None`` sends no header (accepted).
        """
        return await self._request(
            "POST",
            "/internal/stt/segments",
            json=body,
            headers=_with_epoch(self._tenant_headers(body.get("tenantId")), session_epoch),
        )

    # =========================================================================
    # Audio Recording Creation
    # =========================================================================

    async def create_audio_recording(
        self,
        context_item_id: str | None = None,
        media_id: str | None = None,
        tenant_id: str | None = None,
        format: str | None = None,
        sample_rate: int | None = None,
        channels: int | None = None,
        bitrate: int | None = None,
        language: str | None = None,
        sequence_number: int = 1,
        recorded_at: datetime | None = None,
        raw_media_id: str | None = None,
        processed_media_id: str | None = None,
        consultation_id: str | None = None,
        duration_ms: int | None = None,
        stt_session_id: str | None = None,
        codec: str | None = None,
    ) -> dict[str, Any]:
        """Create an AudioRecording linked to a ContextItem.

        ``raw_media_id`` / ``processed_media_id`` carry the dual-capture Media
        ids (pre-filter / post-filter audio) when the pipeline opts in. The
        streaming finalize path has no pre-resolved ``context_item_id``, so it
        may instead pass ``consultation_id`` for the gateway to attach the
        recording to. ``stt_session_id`` names the streaming session that captured
        the part and ``codec`` the stored encoding (``opus`` / ``pcm_s16le``).
        """
        payload: dict[str, Any] = {"sequenceNumber": sequence_number}

        if context_item_id:
            payload["contextItemId"] = context_item_id
        if media_id:
            payload["mediaId"] = media_id
        if tenant_id:
            payload["tenantId"] = tenant_id
        if consultation_id:
            payload["consultationId"] = consultation_id
        if duration_ms is not None:
            payload["durationMs"] = duration_ms
        if format:
            payload["format"] = format
        if sample_rate:
            payload["sampleRate"] = sample_rate
        if channels:
            payload["channels"] = channels
        if bitrate:
            payload["bitrate"] = bitrate
        if language:
            payload["language"] = language
        if recorded_at:
            payload["recordedAt"] = recorded_at.isoformat()
        if raw_media_id:
            payload["rawMediaId"] = raw_media_id
        if processed_media_id:
            payload["processedMediaId"] = processed_media_id
        if stt_session_id:
            payload["sttSessionId"] = stt_session_id
        if codec:
            payload["codec"] = codec

        return await self._request(
            "POST",
            "/internal/stt/audio-records",
            json=payload,
            headers=self._tenant_headers(tenant_id),
        )

    # =========================================================================
    # Media Creation
    # =========================================================================

    async def create_media(
        self,
        tenant_id: str,
        name: str,
        uri: str,
        extension: str,
        mime_type: str,
        size: int,
        hash: str,
        created_by: str | None = None,
    ) -> dict[str, Any]:
        """Create a Media record for an audio file."""
        payload = {
            "tenantId": tenant_id,
            "name": name,
            "uri": uri,
            "extension": extension,
            "mimeType": mime_type,
            "size": size,
            "hash": hash,
        }

        if created_by:
            payload["createdBy"] = created_by

        return await self._request(
            "POST",
            "/internal/stt/media",
            json=payload,
            headers=self._tenant_headers(tenant_id),
        )

    # =========================================================================
    # Health Check
    # =========================================================================

    async def health_check(self) -> bool:
        """Check if API Gateway is reachable."""
        try:
            await self._request("GET", "/health")
            return True
        except APIGatewayError:
            return False


def get_api_client() -> APIGatewayClient:
    """Get the API Gateway client for the CURRENT event loop.

    BUG-015: this was ``@lru_cache``'d, so ONE client — and the one
    ``httpx.AsyncClient`` it lazily opens — was shared by every loop in the
    process. The Dramatiq worker creates a loop per message, so a job could
    inherit a connection pool owned by a loop that had already closed; the worker
    log showed the resulting ``asyncio`` primitives "bound to a different event
    loop". Binding per loop keeps each job's HTTP state on its own loop.
    """
    return cast(
        "APIGatewayClient",
        get_loop_local(
            "api_client.gateway",
            lambda: APIGatewayClient(
                base_url=settings.api_gateway_url,
                api_key=settings.api_gateway_key.get_secret_value(),
                timeout=settings.api_gateway_timeout,
            ),
        ),
    )
