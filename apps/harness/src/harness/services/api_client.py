"""apps/api internal-harness tool client (the loop's callback channel).

``apps/api`` stays the sole DB writer / system-of-record; the durable loop calls
back into it to persist entities, assemble the prompt, persist the draft, and
record the gate decision. Every call carries ``tenantId`` in the body (CLS is
re-established on the apps/api side) and the shared ``X-Service-Token`` header.

The mount is ``{base_url}{internal_prefix}`` — ``internal_prefix`` is configurable
because Lane G owns the exact mount (its controller sits under the global
``/api/v1`` prefix, i.e. ``/api/v1/internal/harness``; the plan documents the
shorter ``/internal/harness``).
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Protocol, cast
from urllib.parse import quote

import httpx
import structlog
from hope_obs import outbound_context_headers
from pydantic import BaseModel, ConfigDict, Field

from harness.core.provider_credentials import ProviderCredential
from harness.sensors.base import NEREntity, normalize_text
from harness.services.note_plan.models import NotePlanV1
from harness.temporal import http_pool
from harness.temporal.claim_check import ClaimCheckRef
from harness.temporal.models import (
    CaptureFeedbackResponse,
    FinalizeDocumentsResponse,
    RecordSessionEndpointResponse,
    SegmentCitationRef,
)

logger = structlog.get_logger(__name__)


class ApiServiceError(RuntimeError):
    """apps/api was unreachable or returned a non-2xx response.

    ``code`` is the top-level ``code`` of a JSON error body (the gateway's unified envelope, e.g.
    ``PLATFORM_DEFAULTS_OFF`` on a 503, TASK-1169), or ``None`` for a transport failure or a body
    that names none.
    """

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        self.code = code


class ApiClientError(ApiServiceError):
    """apps/api REFUSED the call with a 4xx — a contract or state error, never transient.

    Temporal classifies every exception as retryable unless it is named in the activity's
    ``non_retryable_error_types``, so a 4xx used to be attempted three times before the
    workflow failed. Measured (J5-F7): ``persist_draft`` answered a consultation
    state conflict, the activity retried it 3x with the identical body, and
    ``HarnessDocWorkflow`` FAILED — a durable retry loop over an answer that could not change.

    Subclasses :class:`ApiServiceError` on purpose: every existing ``except ApiServiceError``
    site (the fail-closed activities, the degrade-and-continue interpreter nodes) keeps its
    behaviour unchanged. Only the class NAME is new, and that is what
    ``workflows._API_RETRY.non_retryable_error_types`` matches on — the Temporal failure
    converter records ``type=exception.__class__.__name__``.

    ``408`` and ``429`` are deliberately NOT classified here: they are the two 4xx a retry can
    actually fix, so they stay on the ordinary retry path.
    """

    def __init__(self, message: str, *, status_code: int, code: str | None = None) -> None:
        super().__init__(message, code=code)
        self.status_code = status_code


#: 4xx statuses a retry CAN fix — everything else in the 4xx range is terminal for the call.
_RETRYABLE_CLIENT_STATUSES = frozenset({408, 429})


def _api_error(path: str, exc: httpx.HTTPError) -> ApiServiceError:
    """Classify an httpx failure into the retryable/terminal pair above.

    A transport failure (connect refused, read timeout) is always retryable; a response
    status is terminal only when it is a non-``408``/``429`` 4xx.
    """
    # Some httpx errors (ReadTimeout, PoolTimeout) stringify to "" — name the class instead.
    message = f"apps/api {path} failed: {str(exc) or type(exc).__name__}"
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        code = _response_code(exc.response)
        if 400 <= status < 500 and status not in _RETRYABLE_CLIENT_STATUSES:
            return ApiClientError(message, status_code=status, code=code)
        return ApiServiceError(message, code=code)
    return ApiServiceError(message)


def _response_code(response: httpx.Response) -> str | None:
    """The top-level string ``code`` of a JSON error body, else ``None`` (never raises).

    Only the code is read: the rest of the body is never put in a message or a log.
    """
    try:
        body = response.json()
    except Exception:  # noqa: BLE001 — a non-JSON (or unread) body simply names no code
        return None
    code = body.get("code") if isinstance(body, dict) else None
    return code if isinstance(code, str) else None


class PersistEntitiesResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    saved_count: int = 0
    entity_ids: list[str] = Field(default_factory=list)


class AssembleResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    user_prompt: str = ""
    system_prompt: str = ""
    # OPTIONAL out-of-band refs for the (large) assembled prompts,
    # carried alongside the inline fields for the ``generate`` activity to resolve. The
    # ``assemble_prompt`` activity may offload above the threshold (inline emptied). The
    # apps/api assemble response never carries these (extra="ignore" drops unknowns); they
    # are populated harness-side. Additive-optional ⇒ replay-safe.
    user_prompt_ref: ClaimCheckRef | None = None
    system_prompt_ref: ClaimCheckRef | None = None
    hyperparameters: dict[str, Any] = Field(default_factory=dict)
    response_format: dict[str, Any] | None = None
    prompt_template_id: str | None = None
    prompt_version: str | None = None
    resolved_from: str = ""
    # PHI-safe segment citation refs from apps/api assemble (id/idx/
    # speaker/t0/t1 only). Empty (default, and every legacy response) ⇒ generate
    # folds no segment StrictCitations block ⇒ byte-identical prompt, replay-safe.
    segment_citations: list[SegmentCitationRef] = Field(default_factory=list)


class ResolvedPromptTemplateResponse(BaseModel):
    """apps/api response for GET /prompt-templates/:id/resolved.

    ``found: False`` covers a missing OR cross-tenant id (404-over-403 — the gateway's tenant-
    scope extension already makes a foreign-tenant row read as "not found"). ``found: True,
    approved: False`` covers a template that exists but has never been approved. Both are
    legitimate "no prompt to resolve" outcomes for the ``prompt.template_ref`` node activity to
    fail closed on — never an ``ApiServiceError``.
    """

    model_config = ConfigDict(extra="ignore")

    found: bool = False
    approved: bool = False
    content: str = ""
    version_number: int | None = None


class DraftResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    context_item_id: str = ""
    # The note version the persist wrote, when apps/api reports one (the run record's
    # `output_version`). Absent on every older response.
    version_number: int | None = None


class NotePlanEnvelope(BaseModel):
    """apps/api answer for ``GET /internal/consultations/:id/note-plans/:planId``.

    The body is the ``NotePlanV1`` itself, or ``{plan, preservedSections}``: a ``section_regen``
    plan carries the text of the sections it preserves (``[{key, content}]`` or
    ``{key: content}``), because the harness has no other read of the latest note version.
    **Carries PHI** (the plan's blocks): never logged.
    """

    model_config = ConfigDict(extra="ignore", arbitrary_types_allowed=True)

    plan: NotePlanV1
    preserved_sections: dict[str, str] = Field(default_factory=dict)
    #: TASK-1079 N2-C — the latest note version's section text (``previousSections``), which a
    #: SUPERSEDING run's regression guard compares against. Empty when apps/api sent none.
    previous_sections: dict[str, str] = Field(default_factory=dict)

    @classmethod
    def from_wire(cls, data: dict[str, Any]) -> NotePlanEnvelope:
        if "plan" not in data:
            return cls(plan=NotePlanV1.model_validate(data))
        return cls(
            plan=NotePlanV1.model_validate(data["plan"]),
            preserved_sections=_section_texts(data.get("preservedSections")),
            previous_sections=_section_texts(data.get("previousSections")),
        )


def _section_texts(raw: Any) -> dict[str, str]:
    """``[{key, content}]`` or ``{key: content}`` → ``{key: content}``."""
    if isinstance(raw, dict):
        return {str(k): v for k, v in raw.items() if isinstance(v, str)}
    if isinstance(raw, list):
        return {
            str(item["key"]): item["content"]
            for item in raw
            if isinstance(item, dict) and isinstance(item.get("content"), str) and item.get("key")
        }
    return {}


class RecordGateResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    recorded: bool = False


class FinalizeAssuranceResponse(BaseModel):
    """apps/api ack for the ``finalize_assurance`` callback (optimistic-delivery second phase)."""

    model_config = ConfigDict(extra="ignore")

    recorded: bool = False
    context_item_id: str = ""


class EscalationRecordResponse(BaseModel):
    """apps/api ack for the SLA-breach escalation record."""

    model_config = ConfigDict(extra="ignore")

    recorded: bool = False


class RetractDraftResponse(BaseModel):
    """apps/api ack for the optimistic-delivery retraction callback."""

    model_config = ConfigDict(extra="ignore")

    retracted: bool = False
    context_item_id: str = ""


class ReportProgressResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    ok: bool = False


class AssuranceEventResponse(BaseModel):
    """apps/api ack for the per-claim live assurance feed."""

    model_config = ConfigDict(extra="ignore")

    ok: bool = False


class TrajectoryStepInput(BaseModel):
    """One ordered trajectory step — snake_case on the Python
    side, camelCase on the wire (:meth:`to_wire`).

    The harness emits a batch of these per phase boundary via
    :meth:`ApiClient.report_trajectory`; the (later) apps/api wave persists them to
    ``AgentTrajectoryStep``. ``session_id``/``run_id`` are the Temporal
    workflow/run ids; ``seq`` is the workflow-owned monotonic order. Stats-first /
    payload-by-reference (PHI posture): ``stats`` carries the ``GenerationStats``
    on ``LLM_CALL`` steps, ``payload_ref`` stays null unless a capture-payload policy
    flag is on (not yet).
    """

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    consultation_id: str | None = None
    session_kind: str = "HARNESS_DOC"
    session_id: str
    run_id: str
    seq: int
    step_type: str
    name: str
    status: str
    started_at: str
    ended_at: str | None = None
    # Integer milliseconds — the apps/api ingest DTO validates `durationMs` as an
    # int (column is `Int?`); the emitter rounds before constructing this.
    duration_ms: int | None = None
    stats: dict[str, Any] | None = None
    payload_ref: dict[str, Any] | None = None
    error_code: str | None = None
    correlation_id: str | None = None
    # TASK-957 F-8 — clinician + node identity, all ADDITIVE-OPTIONAL and all pruned from the
    # wire when absent. Pruning is what makes the two repos deployable in either order: the
    # gateway DTO runs under `forbidNonWhitelisted`, so an unknown key 400s the WHOLE batch —
    # steps included — and the harness POST is fire-and-forget, which would swallow it.
    doctor_id: str | None = None
    node_id: str | None = None
    workflow_version_id: str | None = None
    node_type: str | None = None

    def to_wire(self) -> dict[str, Any]:
        """camelCase wire object with ``None`` optionals pruned (strict apps/api DTO)."""
        return _prune(
            {
                "tenantId": self.tenant_id,
                "consultationId": self.consultation_id,
                "sessionKind": self.session_kind,
                "sessionId": self.session_id,
                "runId": self.run_id,
                "seq": self.seq,
                "stepType": self.step_type,
                "name": self.name,
                "status": self.status,
                "startedAt": self.started_at,
                "endedAt": self.ended_at,
                "durationMs": self.duration_ms,
                "stats": self.stats,
                "payloadRef": self.payload_ref,
                "errorCode": self.error_code,
                "correlationId": self.correlation_id,
                "doctorId": self.doctor_id,
                "nodeId": self.node_id,
                "workflowVersionId": self.workflow_version_id,
                "nodeType": self.node_type,
            }
        )


class TrajectoryReportResponse(BaseModel):
    """apps/api ack for a batched trajectory report."""

    model_config = ConfigDict(extra="ignore")

    accepted: int = 0


class _Wireable(Protocol):
    """Anything that can render itself as one camelCase wire object.

    Both halves of a trajectory POST satisfy it — :class:`TrajectoryStepInput` and the
    worker's ``ComputeSample`` — which is what lets this module build the body without
    importing ``harness.temporal.compute_metering`` (it imports this one).
    """

    def to_wire(self) -> dict[str, Any]: ...


def trajectory_body(
    steps: Sequence[_Wireable] = (), compute_samples: Sequence[_Wireable] = ()
) -> dict[str, Any]:
    """The ``POST {internal_prefix}/trajectory`` body for a batch of steps and/or samples.

    Each key is present only when it has content, which is exactly the TASK-959 §10.2
    contract: *"a POST may carry ``steps`` only, ``computeSamples`` only, or both."* A
    steps-only batch is therefore byte-identical to what this client has always sent, so a
    gateway that predates ``computeSamples`` sees no change on the path it already serves.
    """
    body: dict[str, Any] = {}
    if steps:
        body["steps"] = [s.to_wire() for s in steps]
    if compute_samples:
        body["computeSamples"] = [s.to_wire() for s in compute_samples]
    return body


def _entity_payload(entity: NEREntity, context_item_id: str | None) -> dict[str, Any]:
    """Map a Lane H ``NEREntity`` to Lane G's camelCase ``HarnessEntityItem``.

    The NER offsets are transcript offsets (NLP ran on the transcript), so they
    populate both the source offsets and the transcript-span provenance fields.
    """
    payload: dict[str, Any] = {
        "text": entity.text,
        "type": entity.type,
        "normalizedText": normalize_text(entity.text),
    }
    if entity.start >= 0:
        payload["startOffset"] = entity.start
    if entity.end >= 0:
        payload["endOffset"] = entity.end
    if context_item_id:
        payload["transcriptContextItemId"] = context_item_id
        if entity.start >= 0:
            payload["transcriptStartOffset"] = entity.start
        if entity.end >= 0:
            payload["transcriptEndOffset"] = entity.end
    # Forward the ontology codes (omit None, mirroring offsets) so
    # persistEntities writes the NamedEntity code columns.
    for wire_key, value in (
        ("umlsCui", entity.umls_cui),
        ("snomedCode", entity.snomed_code),
        ("rxnormCode", entity.rxnorm_code),
        ("icdCode", entity.icd_code),
        ("loincCode", entity.loinc_code),
        # forward the assertion polarity (omit None ⇒ PRESENT default).
        ("assertion", entity.assertion),
    ):
        if value is not None:
            payload[wire_key] = value
    return payload


def _entity_from_payload(item: dict[str, Any]) -> NEREntity:
    """Map an apps/api camelCase ``HarnessEntityItem`` row back onto a ``NEREntity``.

    The read inverse of :func:`_entity_payload` (NER priors). apps/api already
    collapses the transcript-span offsets onto ``startOffset``/``endOffset`` (mirroring
    its ``loadNerEntities``), so we take those directly; the ontology codes
    carry through so the caller can gate reuse on ``coded``.
    """

    def _offset(value: Any) -> int:
        return int(value) if value is not None else -1

    return NEREntity(
        text=item.get("text", ""),
        type=item.get("type", ""),
        start=_offset(item.get("startOffset")),
        end=_offset(item.get("endOffset")),
        umls_cui=item.get("umlsCui"),
        snomed_code=item.get("snomedCode"),
        rxnorm_code=item.get("rxnormCode"),
        icd_code=item.get("icdCode"),
        loinc_code=item.get("loincCode"),
        assertion=item.get("assertion"),
    )


def _prune(body: dict[str, Any]) -> dict[str, Any]:
    """Drop ``None`` values so apps/api's strict DTO validation does not choke."""
    return {k: v for k, v in body.items() if v is not None}


class SttBatchJobResponse(BaseModel):
    """apps/api POST/GET /internal/harness/stt/batch-jobs response."""

    model_config = ConfigDict(extra="ignore")

    job_id: str = Field(alias="jobId")
    status: str
    progress: int = 0
    error_message: str | None = Field(default=None, alias="errorMessage")
    error_code: str | None = Field(default=None, alias="errorCode")


class SpeechSynthesisResponse(BaseModel):
    """apps/api POST /internal/harness/tts/synthesize response ( lane B).

    ``audio_base64`` is the WHOLE artifact, base64 over JSON. Base64 rather than a raw byte
    stream because this is a Temporal ACTIVITY's outbound call, not a browser's: an activity is
    not a long-lived connection (the same reasoning the STT poll route already records), and a
    bounded one-shot body is what a retriable activity can actually re-issue. The browser's live
    view is served from the Redis DELTA lane instead, which is where streaming belongs.
    """

    model_config = ConfigDict(extra="ignore")

    audio_base64: str = Field(alias="audioBase64")
    content_type: str = Field(default="application/octet-stream", alias="contentType")
    provider: str | None = None
    characters: int = 0


#: The live-handoff read's own timeout. The gateway answers that route within its note-plan wait
#: (``ended: false`` + ``pendingReason: NOTE_PLAN_COMPOSING`` while the note plan composes) — the
#: platform setting ``consultation.realtime.handoff.notePlanWaitMs``, at most 60 s — so the read
#: allows the LARGEST settable wait plus 10 s, independent of the client's shared timeout. It stays
#: below the ``interpreter.load_live_outputs`` activity's start-to-close, so a slow read surfaces as
#: the activity's logged "not ready yet" rather than racing Temporal's timeout.
LIVE_HANDOFF_READ_TIMEOUT_S = 70.0


class ApiClient:
    """Thin async client for the apps/api ``/internal/harness/*`` endpoints."""

    def __init__(
        self,
        base_url: str,
        *,
        internal_prefix: str = "/internal/harness",
        service_token: str = "",
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._prefix = "/" + internal_prefix.strip("/")
        self._service_token = service_token
        self._timeout = timeout
        self._transport = transport

    def _url(self, path: str) -> str:
        return f"{self._base_url}{self._prefix}{path}"

    def _headers(self, idempotency_key: str | None = None) -> dict[str, str]:
        headers = {"Content-Type": "application/json", "X-Service-Token": self._service_token}
        # A deterministic idempotency key lets apps/api dedup a
        # retried POST (Temporal ``_API_RETRY`` re-POSTs a lost ack) instead of
        # double-writing the WORM audit / draft. Omitted (None) => header absent.
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        headers.update(outbound_context_headers())
        return headers

    async def _post(
        self, path: str, body: dict[str, Any], *, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.post(
                    self._url(path),
                    json=body,
                    headers=self._headers(idempotency_key),
                    timeout=self._timeout,
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error(path, exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def _get(
        self,
        path: str,
        params: dict[str, Any],
        *,
        tenant_id: str | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        headers = self._headers()
        if tenant_id:
            headers["X-Tenant-Id"] = tenant_id
        effective = self._timeout if timeout is None else timeout
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.get(
                    self._url(path), params=params, headers=headers, timeout=effective
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error(path, exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def get_policy(
        self,
        tenant_id: str,
        consultation_id: str | None = None,
        task_key: str | None = None,
    ) -> dict[str, Any]:
        """Read the effective harness policy for ``tenant_id`` (worker fetch).

                Returns the raw camelCase ``HarnessPolicyResponse`` JSON; the ``fetch_policy``
                activity maps it onto :class:`~harness.temporal.models.HarnessPolicy`. Raises
        :class:`ApiServiceError` on any transport/HTTP error so the workflow can fall
                back to the code defaults.

                ``consultation_id`` is threaded onto the query when supplied, but as of
                / OD-12 the gateway no longer overlays anything on it: the
                per-agent ``harnessOverrides`` tier was retired with ``DepartmentAgent``,
                and the ``overridesSource`` provenance field is gone from the response.
                The parameter is kept because the gateway route still accepts it.

                TASK-876: with a ``task_key`` the gateway overlays the tenant's ASSIGNED
                TEXT_GENERATION agent (`department -> tenant -> SYSTEM`) — the key no longer
                selects a model of its own, and the former ``model_slug`` (the node's
                ``llmBinding``) is retired: the query parameter is gone from this client.
        """
        params: dict[str, Any] = {"tenantId": tenant_id}
        if consultation_id:
            params["consultationId"] = consultation_id
        if task_key:
            params["taskKey"] = task_key
        return await self._get("/policy", params)

    async def resolve_agent(self, *, slug: str, tenant_id: str) -> dict[str, Any]:
        """TASK-864 `core.agent` -> TASK-863 ``GET /api/v1/internal/agents/resolve``.

        The ONE agent resolution in the platform lives in ``packages/applications``
        (``AgentResolverService.resolve``); this method only asks it. Contract, verified against
        ``apps/api/src/modules/internal/agent-internal.controller.ts`` after the TASK-863 merge:

            GET /api/v1/internal/agents/resolve?service=harness&tenantId=<uuid>&agentSlug=<slug>
            headers: X-Service-Token, X-Tenant-Id
            200 -> ResolvedAgent JSON (`packages/types/src/agent.ts`, mirrored by
                   `interpreter/models.py::ResolvedAgent`). TASK-876: a TEXT_GENERATION
                   answer additionally carries ``textPrimary`` — the PRIMARY candidate with
                   its DERIVED funding tier (bare ``fundingTier`` is set only for a cloud
                   BYO override, so it cannot attribute a self-hosted platform primary) —
                   and ``textFallback``, the agent's fallback governance plus the ORDERED,
                   gateway-resolved chain (explicit fallback agent | own model chain, then
                   the SYSTEM platform default), both read by ``nodes/_text_fallback.py`` so
                   `core.agent` switches without a second resolution
            400 -> neither `task` nor `agentSlug` given, or header/query tenant disagreement
            404 -> unknown / unpublished / foreign slug (one answer, 404-over-403)

        The resolver serves the agent's ACTIVE published version and accepts no version pin, so
        `agentRef.versionNumber` is enforced by the activity AFTER resolution — a drift fails the
        node closed rather than running whatever is active.

        A SIBLING mount of the harness prefix (``/internal/agents``, not ``/internal/harness``),
        so the URL is built off the base url directly — the same reason `consent_internal_prefix`
        exists. Raises :class:`ApiServiceError` on any transport/HTTP error; the activity fails
        CLOSED on it (selection is never substituted).

        That sibling mount is ALSO a different guard, and that is the whole reason ``service``
        is on the query. ``/internal/harness/*`` is gated by ``HarnessServiceTokenGuard`` (one
        hardcoded secret, no selector); ``/internal/agents/resolve`` is gated by
        ``InternalServiceTokenGuard``, which validates the presented ``X-Service-Token``
        against the secret belonging to the service NAMED in ``?service=`` — and rejects a
        request without it (``401 "Internal effective-config requires a `service` query
        parameter"``) BEFORE it ever reads the token. Omitting it (J5-F8) made every durable
        ``core.agent`` node degrade on a 401 it could not explain, with a token that was
        correct. ``core/effective_config.py`` already sends the same parameter to the other
        route this guard protects.
        """
        params: dict[str, Any] = {"service": "harness", "tenantId": tenant_id, "agentSlug": slug}
        headers = {**self._headers(), "X-Tenant-Id": tenant_id}
        url = f"{self._base_url}/api/v1/internal/agents/resolve"
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.get(url, params=params, headers=headers, timeout=self._timeout)
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error("/internal/agents/resolve", exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def resolve_agent_version(
        self, *, slug: str, version_number: int, tenant_id: str
    ) -> dict[str, Any]:
        """TASK-1038 D-A — resolve ONE PINNED agent version, not the active one.

            GET /api/v1/internal/agents/{slug}/versions/{versionNumber}/resolved
                ?service=harness&tenantId=<uuid>
            headers: X-Service-Token, X-Tenant-Id
            200 -> the SAME ``ResolvedAgent`` body as :meth:`resolve_agent` (parsed by the same
                   ``interpreter/models.py::ResolvedAgent``), for exactly that version — served
                   even when a newer version is active or this one is DEPRECATED, because a
                   published workflow's pin must keep running (owner rule W3).
            404 -> unknown slug/version, or another tenant's (404-over-403)

        Same sibling mount and the same ``InternalServiceTokenGuard`` as :meth:`resolve_agent`,
        so ``service=harness`` rides on the query for the same reason. The slug is path-escaped;
        a 4xx raises the terminal :class:`ApiClientError`, a transport fault the retryable
        :class:`ApiServiceError`, and the activity fails CLOSED on either.
        """
        path = (
            f"/api/v1/internal/agents/{quote(slug, safe='')}/versions/{int(version_number)}"
            "/resolved"
        )
        params: dict[str, Any] = {"service": "harness", "tenantId": tenant_id}
        headers = {**self._headers(), "X-Tenant-Id": tenant_id}
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.get(
                    f"{self._base_url}{path}", params=params, headers=headers, timeout=self._timeout
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error("/internal/agents/{slug}/versions/{n}/resolved", exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def record_composed_prompt(self, body: dict[str, Any], *, tenant_id: str) -> None:
        """OD-9 — ``POST /api/v1/internal/composed-prompts``: store one composed LLM request.

        The gateway encrypts it with Vault Transit and answers ``202``. TASK-1114 — the body may
        carry the caller's pre-allocated ``id``; a record already stored under it in this tenant is
        a no-op (still ``202``). A sibling mount of the
        harness prefix, so the URL is built off the base url (the ``resolve_agent`` reason), and
        ``service=harness`` names the token being presented, as every ``InternalServiceTokenGuard``
        route requires. ONE attempt at the client's own timeout; raises :class:`ApiServiceError`
        and leaves the never-fail posture to the caller (``composed_prompt_recorder``).
        """
        headers = {**self._headers(), "X-Tenant-Id": tenant_id}
        url = f"{self._base_url}/api/v1/internal/composed-prompts"
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.post(
                    url,
                    params={"service": "harness"},
                    json=body,
                    headers=headers,
                    timeout=self._timeout,
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error("/internal/composed-prompts", exc) from exc

    async def resolve_model(
        self,
        *,
        slug: str,
        tenant_id: str,
        task_type: str | None = None,
    ) -> dict[str, Any]:
        """TASK-864 `core.classify` -> the registry-model resolve (TASK-860 catalogue).

        F11: the route this method has always called did not exist until now —
        ``apps/api/route-manifest.json`` carried ``/internal/agents/resolve`` and
        ``/internal/harness/prompt-templates/{id}/resolved`` and nothing that resolves a
        registry model by slug, so every ``core.classify`` node degraded here. Contract,
        verified against ``apps/api/src/modules/consultation/harness-internal.controller.ts``:

            GET /api/v1/internal/harness/models/resolve?tenantId=<uuid>&slug=<slug>[&taskType=T]
            headers: X-Service-Token (the class-level ``HarnessServiceTokenGuard``)
            200 -> { slug, taskType, tenantId, sourceUri, sourceRevision, localPath,
                     wireModelId, servedBy, provider, format, computeType,
                     labelTaxonomy? }
            400 -> `slug` or `tenantId` missing (a tenant-less resolve is a CALLER defect:
                   it could only mean "read SYSTEM unconditionally")
            404 -> unknown, disabled, foreign-tenant, or (with ``taskType``) wrong-task slug
                   — one answer, 404-over-403. Selection fails CLOSED on it.

        The cascade is the platform's standard one: the tenant's own BYO row wins on
        presence, the SYSTEM catalogue answers on ABSENCE only.

        ``task_type`` is an OPTIONAL filter and ``core.classify`` deliberately sends none —
        the node's schema accepts a TEXT_CLASSIFICATION *or* TOKEN_CLASSIFICATION slug, so
        the row's own task rides back on the response instead.

        The NLP service loads a classifier by ``sourceUri`` (its ``model_name``) and an optional
        ``localPath`` — registry facts, gateway-injected, never authored on a node.
        """
        params: dict[str, Any] = {"tenantId": tenant_id, "slug": slug}
        if task_type:
            params["taskType"] = task_type
        return await self._get("/models/resolve", params)

    async def resolve_task_model(self, task_key: str, *, tenant_id: str) -> dict[str, Any]:
        """The model a platform routing task key elects, for an activity that runs a fixed task.

            GET /api/v1/internal/harness/models/resolve?taskKey=<key>&tenantId=<uuid>
            headers: X-Service-Token, X-Tenant-Id
            200 -> the same shape as :meth:`resolve_model`, plus ``clinicalTaxonomy?``
            400 -> tenant missing, or a key the worker may not resolve
            503 -> the election names no enabled model

        Selection fails CLOSED: every non-2xx raises :class:`ApiServiceError` (a 400 as the
        terminal :class:`ApiClientError`), and the caller must not substitute a model.
        """
        return await self._get(
            "/models/resolve", {"taskKey": task_key, "tenantId": tenant_id}, tenant_id=tenant_id
        )

    async def get_resolved_prompt_template(
        self, template_id: str, *, tenant_id: str
    ) -> ResolvedPromptTemplateResponse:
        """Resolve a PromptTemplate's pinned APPROVED version ( worker fetch).

        Raises :class:`ApiServiceError` only on a transport/HTTP failure — a missing template,
        a cross-tenant id, or a never-approved template are all ordinary ``found``/``approved``
        `False` results, never an exception (see :class:`ResolvedPromptTemplateResponse`).
        """
        data = await self._get(f"/prompt-templates/{template_id}/resolved", {"tenantId": tenant_id})
        return ResolvedPromptTemplateResponse(
            found=bool(data.get("found", False)),
            approved=bool(data.get("approved", False)),
            content=data.get("content") or "",
            version_number=data.get("versionNumber"),
        )

    async def resolve_mcp_token(self, auth_ref: str) -> str | None:
        """Resolve an MCP server credential by its registered ``authRef``.

        The harness holds NO Vault client by design — secret material
        stays on the gateway side of the boundary, which already has one. The
        gateway allowlists ``auth_ref`` against registered, ENABLED ``McpServer``
        rows, so this is not an arbitrary secret-path read.

        Returns ``None`` when the gateway declines to resolve the ref (unregistered,
        disabled, or unreadable). Callers treat that as "no credential" and call the
        server unauthenticated, not a hard failure.

        Raises :class:`ApiServiceError` on transport/HTTP failure; the caller in
        ``activities`` degrades that to ``None`` so a bounded tool call can never
        take the loop down.
        """
        response = await self._get("/mcp-token", {"authRef": auth_ref})
        token = response.get("token")
        return token if isinstance(token, str) and token else None

    async def resolve_provider_credential(
        self, service: str, provider: str, *, tenant_id: str | None
    ) -> ProviderCredential:
        """Resolve ONE BYO ``AiProviderConnection`` credential, tenant -> SYSTEM.

        The same boundary rule as :meth:`resolve_mcp_token`: the harness holds no
        Vault client and no DB handle by design, so secret material stays on the
        gateway side and the worker asks for it INSIDE the activity that uses it.
        The value is never persisted, never returned to Temporal, and never
        logged — see :mod:`harness.core.provider_credentials`.

        NEVER RAISES. Every fault (missing tenant, transport error, non-2xx,
        malformed body, unknown outcome) becomes
        :attr:`~harness.core.provider_credentials.CredentialOutcome.UNAVAILABLE`,
        which the caller fails CLOSED on. Returning rather than raising keeps the
        four outcomes in one place instead of splitting "denied" and "the gateway
        was down" across a return value and an exception — and the two must stay
        distinguishable from ``ABSENT``, which is a legitimate resolved state.

        ``tenant_id`` is MANDATORY and checked before the request is built. A
        tenant-less credential resolve could only mean "read SYSTEM
        unconditionally", which is the widen-without-absence bug the two-tier
        rule exists to prevent; an absent tenant is a defect in the CALLER.
        """
        if not tenant_id:
            return ProviderCredential.unavailable("no tenant context on the credential resolve")
        try:
            payload = await self._get(
                "/provider-credential",
                {"service": service, "provider": provider, "tenantId": tenant_id},
            )
        except ApiServiceError as exc:
            # The MESSAGE is logged, never the response body: a gateway error can
            # echo request material. `ApiServiceError` already carries only the
            # path + the httpx error class.
            logger.warning(
                "harness.provider_credential.unavailable",
                service=service,
                provider=provider,
                error=str(exc),
            )
            return ProviderCredential.unavailable("credential resolve failed")
        return ProviderCredential.from_payload(payload)

    async def persist_entities(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        context_item_id: str | None,
        entities: Sequence[NEREntity],
        user_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> PersistEntitiesResponse:
        body = _prune(
            {
                "tenantId": tenant_id,
                "userId": user_id,
                "contextItemId": context_item_id,
                "entities": [_entity_payload(e, context_item_id) for e in entities],
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/entities", body, idempotency_key=idempotency_key
        )
        return PersistEntitiesResponse(
            saved_count=int(data.get("savedCount", 0)),
            entity_ids=list(data.get("entityIds", [])),
        )

    async def load_entity_priors(self, consultation_id: str, *, tenant_id: str) -> list[NEREntity]:
        """Read the persisted ``NamedEntity`` rows for a consultation as NER priors.

        The read counterpart of :meth:`persist_entities`: the harness
        reuses these already-persisted (and, once coded, CODED) rows as the
        transcript NER priors instead of re-extracting cold. Maps the apps/api camelCase
        ``HarnessEntityItem`` rows back onto :class:`NEREntity` (incl. the ontology
        codes). Raises :class:`ApiServiceError` on any transport/HTTP error so the caller
        can fall back to the cold extraction (priors are an optimization, never a hard
        dependency).
        """
        data = await self._get(
            f"/consultations/{consultation_id}/entities", {"tenantId": tenant_id}
        )
        return [_entity_from_payload(e) for e in data.get("entities", [])]

    async def create_stt_batch_job(
        self,
        *,
        tenant_id: str,
        agent_slug: str,
        audio_uri: str,
        consultation_id: str | None = None,
        media_id: str | None = None,
        language: str | None = None,
    ) -> SttBatchJobResponse:
        """N-5 `POST /internal/harness/stt/batch-jobs`.

        Dispatches through the EXISTING `TranscriptionJobService` /
        `TranscriptionRealtimeService` write path apps/api's own batch-transcription
        surface already uses — no second job-processing path in harness. apps/api
        resolves ``agent_slug`` into the job's ``ResolvedAsrSpec`` (404 for an agent
        the tenant cannot see). Idempotent on the apps/api side: a retried call with
        the same ``consultation_id`` + resolved agent version finds and returns the
        already-dispatched non-terminal job instead of creating a second one, so this
        method is safe to call from a retriable Temporal activity as-is.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "agentSlug": agent_slug,
                "audioUri": audio_uri,
                "consultationId": consultation_id,
                "mediaId": media_id,
                "language": language,
            }
        )
        data = await self._post("/stt/batch-jobs", body)
        return SttBatchJobResponse.model_validate(data)

    async def get_stt_batch_job_status(self, job_id: str, *, tenant_id: str) -> SttBatchJobResponse:
        """N-5 `GET /internal/harness/stt/batch-jobs/{id}` — the
        batch-dispatch activity's poll call. Bounded, terminal-state polling only;
        never a stream (a Temporal activity is not a long-lived connection)."""
        data = await self._get(f"/stt/batch-jobs/{job_id}", {"tenantId": tenant_id})
        return SttBatchJobResponse.model_validate(data)

    async def synthesize_speech(
        self,
        *,
        tenant_id: str,
        text: str,
        voice: str,
        audio_format: str | None = None,
        speed: float | None = None,
        language: str | None = None,
    ) -> SpeechSynthesisResponse:
        """`POST /internal/harness/tts/synthesize` ( lane B, step 5).

        The TTS counterpart of :meth:`create_stt_batch_job`, and the same division of labour:
        harness names the VOICE and apps/api resolves everything the tenant owns around it —
        routing chains, allowed providers, BYO credentials and voice bindings — through the
        very ``TenantTtsConfig`` / ``AiProviderConnection`` cascade its user-facing speech proxy
        already uses. Harness holds no DB handle and no Vault client, so a credential must never
        cross this boundary; only the finished audio does.

        Raises :class:`ApiServiceError` on any transport/HTTP failure. The caller DEGRADES on
        that rather than retrying forever — a synthesis that did not happen must never be
        reported as an artifact that exists.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "text": text,
                "voice": voice,
                "format": audio_format,
                "speed": speed,
                "language": language,
            }
        )
        data = await self._post("/tts/synthesize", body)
        return SpeechSynthesisResponse.model_validate(data)

    async def assemble(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        user_id: str | None = None,
        template: str | None = None,
        dna_style_id: str | None = None,
        conversation_language: str | None = None,
        note_plan_id: str | None = None,
    ) -> AssembleResponse:
        body = _prune(
            {
                "tenantId": tenant_id,
                "userId": user_id,
                "template": template,
                "dnaStyleId": dna_style_id,
                "conversationLanguage": conversation_language,
                # The plan this run was started with: apps/api reuses it instead of composing a
                # second one. Pruned when None ⇒ byte-identical body for a run without a plan.
                "notePlanId": note_plan_id,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/assemble", body)
        raw_segs = data.get("segmentCitations") or []
        segment_citations: list[SegmentCitationRef] = []
        if isinstance(raw_segs, list):
            for item in raw_segs:
                if not isinstance(item, dict):
                    continue
                seg_id = item.get("id")
                if not isinstance(seg_id, str) or not seg_id:
                    continue
                idx_raw = item.get("idx")
                segment_citations.append(
                    SegmentCitationRef(
                        id=seg_id,
                        speaker=item.get("speaker"),
                        t0_ms=item.get("t0Ms"),
                        t1_ms=item.get("t1Ms"),
                        idx=idx_raw if isinstance(idx_raw, int) else None,
                    )
                )
        return AssembleResponse(
            user_prompt=data.get("userPrompt", ""),
            system_prompt=data.get("systemPrompt", ""),
            hyperparameters=data.get("hyperparameters") or {},
            response_format=data.get("responseFormat"),
            prompt_template_id=data.get("promptTemplateId"),
            prompt_version=data.get("promptVersion"),
            resolved_from=data.get("resolvedFrom", ""),
            segment_citations=segment_citations,
        )

    async def persist_draft(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        content: str,
        user_id: str | None = None,
        job_id: str | None = None,
        model_name: str | None = None,
        model_version: str | None = None,
        sensor_scores: dict[str, Any] | None = None,
        citations_map: dict[str, Any] | None = None,
        guardrail_decisions: dict[str, Any] | None = None,
        reduced_assurance: bool | None = None,
        entity_faithfulness_score: float | None = None,
        coverage_score: float | None = None,
        rag_triad_score: float | None = None,
        prompt_template_id: str | None = None,
        prompt_version: str | None = None,
        dna_style_id: str | None = None,
        gate_decision: str | None = None,
        is_auto_generated: bool | None = None,
        phase: str | None = None,
        redaction_applied: bool | None = None,
        redaction_manifest: dict[str, Any] | None = None,
        coverage: dict[str, Any] | None = None,
        output_language_status: str | None = None,
        idempotency_key: str | None = None,
    ) -> DraftResponse:
        body = _prune(
            {
                "tenantId": tenant_id,
                "userId": user_id,
                "jobId": job_id,
                "content": content,
                "modelName": model_name,
                "modelVersion": model_version,
                "sensorScores": sensor_scores,
                "citationsMap": citations_map,
                "guardrailDecisions": guardrail_decisions,
                "reducedAssurance": reduced_assurance,
                "entityFaithfulnessScore": entity_faithfulness_score,
                "coverageScore": coverage_score,
                "ragTriadScore": rag_triad_score,
                "promptTemplateId": prompt_template_id,
                "promptVersion": prompt_version,
                "dnaStyleId": dna_style_id,
                "gateDecision": gate_decision,
                "isAutoGenerated": is_auto_generated,
                # The optimistic early-persist discriminator.
                "phase": phase,
                # DNA redaction/rewrite audit. Pruned when None (every
                # pre-audit-era persist), so the body stays byte-identical there.
                "redactionApplied": redaction_applied,
                "redactionManifest": redaction_manifest,
                # The NotePlan coverage result (CoverageResultV1, camelCase). Pruned when None,
                # so every persist that did not run a plan sends a byte-identical body.
                "coverage": coverage,
                # TASK-1181 - apps/text's output-language guard verdict for this note
                # ('clean' | 'repaired' | 'unresolved' | 'skipped'); the gateway flags
                # `unresolved` as WARNED. Pruned when None, so the body stays byte-identical.
                "outputLanguageStatus": output_language_status,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/draft", body, idempotency_key=idempotency_key
        )
        version = data.get("versionNumber")
        return DraftResponse(
            context_item_id=data.get("contextItemId", ""),
            version_number=(
                version if isinstance(version, int) and not isinstance(version, bool) else None
            ),
        )

    async def get_note_plan(
        self, consultation_id: str, plan_id: str, *, tenant_id: str
    ) -> NotePlanEnvelope:
        """The composed NotePlan the harness executes (the plan stays in apps/api's Redis).

            GET /api/v1/internal/consultations/{consultationId}/note-plans/{planId}
            headers: X-Service-Token, X-Tenant-Id (both mandatory)

        A SIBLING mount of the harness prefix (``/internal/consultations``), so the URL is built
        off the base url. Both ids are path-escaped. A cache miss is apps/api's to handle (it
        recomposes and records); the harness never composes. A 4xx raises the terminal
        :class:`ApiClientError`, a transport fault the retryable :class:`ApiServiceError`.
        **The response carries PHI**: never logged.
        """
        path = (
            f"/api/v1/internal/consultations/{quote(consultation_id, safe='')}"
            f"/note-plans/{quote(plan_id, safe='')}"
        )
        headers = {**self._headers(), "X-Tenant-Id": tenant_id}
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.get(
                    f"{self._base_url}{path}", headers=headers, timeout=self._timeout
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error("/internal/consultations/{id}/note-plans/{planId}", exc) from exc
            return NotePlanEnvelope.from_wire(cast("dict[str, Any]", resp.json()))

    async def finalize_assurance(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        context_item_id: str,
        context_item_version_id: str | None = None,
        user_id: str | None = None,
        job_id: str | None = None,
        sensor_scores: dict[str, Any] | None = None,
        citations_map: dict[str, Any] | None = None,
        guardrail_decisions: dict[str, Any] | None = None,
        reduced_assurance: bool | None = None,
        rag_triad_score: float | None = None,
        gate_decision: str | None = None,
        model_name: str | None = None,
        model_version: str | None = None,
        prompt_template_id: str | None = None,
        prompt_version: str | None = None,
        idempotency_key: str | None = None,
    ) -> FinalizeAssuranceResponse:
        """Backfill the early-persisted draft with the inferential verdict.

        The optimistic path calls this AFTER the assurance pass to complete the
        two-phase delivery: apps/api stamps the inferential scores + gate verdict +
        ``assuranceCompletedAt`` onto the early ``SummaryMeta``, flips
        ``DRAFT_PENDING_SENSORS → PENDING_REVIEW``, and records the deferred
        ``SENSOR_RUN`` (+ ``REDUCED_ASSURANCE``) WORM audit. Raises
        :class:`ApiServiceError` on transport/HTTP error (the workflow retries).
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "userId": user_id,
                "jobId": job_id,
                "contextItemId": context_item_id,
                "contextItemVersionId": context_item_version_id,
                "sensorScores": sensor_scores,
                "citationsMap": citations_map,
                "guardrailDecisions": guardrail_decisions,
                "reducedAssurance": reduced_assurance,
                "ragTriadScore": rag_triad_score,
                "gateDecision": gate_decision,
                "modelName": model_name,
                "modelVersion": model_version,
                "promptTemplateId": prompt_template_id,
                "promptVersion": prompt_version,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/assurance", body, idempotency_key=idempotency_key
        )
        return FinalizeAssuranceResponse(
            recorded=bool(data.get("recorded", False)),
            context_item_id=data.get("contextItemId", ""),
        )

    async def record_gate_decision(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        decision: str | None = None,
        gate_decision: str | None = None,
        user_id: str | None = None,
        context_item_version_id: str | None = None,
        attestation_hash: str | None = None,
        clinician_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> RecordGateResponse:
        body = _prune(
            {
                "tenantId": tenant_id,
                "userId": user_id,
                "decision": decision,
                "gateDecision": gate_decision,
                "contextItemVersionId": context_item_version_id,
                "attestationHash": attestation_hash,
                "clinicianId": clinician_id,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/gate-decision", body, idempotency_key=idempotency_key
        )
        return RecordGateResponse(recorded=bool(data.get("recorded", False)))

    async def retract_draft(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        context_item_id: str,
        context_item_version_id: str | None = None,
        gate_decision: str | None = None,
        reason: str | None = None,
        claims_flagged: Sequence[str] | None = None,
        sensor_scores: dict[str, Any] | None = None,
        guardrail_decisions: dict[str, Any] | None = None,
        reduced_assurance: bool | None = None,
        rag_triad_score: float | None = None,
        user_id: str | None = None,
        job_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> RetractDraftResponse:
        """Retract an optimistically-delivered draft that later failed assurance.

        The optimistic path calls this INSTEAD of ``finalize_assurance`` when the
        post-delivery assurance pass FLAGs: apps/api marks the delivered
        ``DRAFT_PENDING_SENSORS`` draft ``RETRACTED``, writes the WORM audit (carrying the
        FLAG verdict + the offending atomic/claim refs), and surfaces a clinician-facing
        retraction event — the safety net for the accepted pre-assurance sign-off
        window. Idempotent on the apps/api side (a retried retraction re-marks the same
        terminal state). Raises :class:`ApiServiceError` on transport/HTTP error (the
        workflow retries under a bounded ``RetryPolicy``).

        NOTE: the apps/api endpoint that consumes this
        (``POST /internal/harness/consultations/:id/retraction`` — mark the delivered draft
        ``RETRACTED`` + WORM audit + clinician retraction event, idempotent like
        ``finalizeAssurance``) has not landed on the apps/api side yet. Until it lands, an
        optimistic-FLAG retraction 404s → the activity exhausts its bounded retries → the
        workflow FAILS (fail-safe: the draft stays ``DRAFT_PENDING_SENSORS`` — it is NEVER
        silently affirmed to ``PENDING_REVIEW``). So enable the endpoint BEFORE enabling
        optimistic delivery in production (the optimistic path is itself default-OFF, so
        this ordering is an explicit ops rollout).
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "userId": user_id,
                "jobId": job_id,
                "contextItemId": context_item_id,
                "contextItemVersionId": context_item_version_id,
                "gateDecision": gate_decision,
                "reason": reason,
                "claimsFlagged": list(claims_flagged) if claims_flagged is not None else None,
                "sensorScores": sensor_scores,
                "guardrailDecisions": guardrail_decisions,
                "reducedAssurance": reduced_assurance,
                "ragTriadScore": rag_triad_score,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/retraction", body, idempotency_key=idempotency_key
        )
        return RetractDraftResponse(
            retracted=bool(data.get("retracted", False)),
            context_item_id=data.get("contextItemId", ""),
        )

    async def record_escalation(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        reason: str,
        escalation_count: int | None = None,
        terminal: bool | None = None,
        job_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> EscalationRecordResponse:
        """Record a gate SLA-breach escalation to apps/api.

        The ``escalate_gate`` activity calls this so an SLA breach is durably recorded
        / notifiable instead of being a local log line. ``terminal=True`` marks the
        final escalation before the gate abandons. Raises
        :class:`ApiServiceError` on transport/HTTP error; the *activity* is the layer
        that swallows it (an escalation record must never fail the clinical loop).

        NOTE: if the apps/api endpoint that consumes this has not landed yet, the
        POST 404s and the activity's best-effort guard keeps the gate waiting.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "jobId": job_id,
                "reason": reason,
                "escalationCount": escalation_count,
                "terminal": terminal,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/escalation", body, idempotency_key=idempotency_key
        )
        return EscalationRecordResponse(recorded=bool(data.get("recorded", False)))

    async def report_progress(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        stage: str,
        label: str | None = None,
        ordinal: int | None = None,
        total: int | None = None,
        job_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> ReportProgressResponse:
        """Publish one workflow stage event to the live progress feed.

        Raises :class:`ApiServiceError` like every other method; the
        ``report_progress`` *activity* is the layer that swallows errors —
        progress is best-effort and must never fail the workflow.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "jobId": job_id,
                "stage": stage,
                "label": label,
                "ordinal": ordinal,
                "total": total,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/progress", body, idempotency_key=idempotency_key
        )
        return ReportProgressResponse(ok=bool(data.get("ok", False)))

    async def get_loop_config(self, consultation_id: str, *, tenant_id: str) -> dict[str, Any]:
        """Read the PINNABLE loop configuration for one consultation.

                Returns the raw camelCase ``LoopConfigResponse`` JSON; the
                ``fetch_loop_config`` activity maps it onto
        :class:`~harness.temporal.models.ConsultationLoopConfig`. The gateway
                answers a DISABLED config (rather than 404) for a consultation with no
                agent/schema configured and for a cross-tenant id — so this method
                raises only on a genuine transport/HTTP failure.
        """
        return await self._get(
            "/loop-config", {"tenantId": tenant_id, "consultationId": consultation_id}
        )

    async def extract_document_text(
        self,
        consultation_id: str,
        *,
        context_item_id: str,
        tenant_id: str,
    ) -> str:
        """Read the extracted text of a DOCUMENT context item.

        The gateway already owns document extraction — `OcrEnrichmentProcessor`
        runs OCR and NLP `/extract` on attachment upload — so the
        `document.extract_text` action ASKS for that result rather than opening a
        second, divergent extraction path with its own storage credentials and
        its own PHI egress surface.

        Returns `""` when nothing has been extracted, which simply ends that
        branch of the cascade. Raises only on a genuine transport/HTTP failure.
        """
        data = await self._get(
            f"/consultations/{consultation_id}/context-items/{context_item_id}/extracted-text",
            {"tenantId": tenant_id},
        )
        text = data.get("text")
        return text if isinstance(text, str) else ""

    async def live_documentation_start(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        user_id: str | None = None,
        session_id: str | None = None,
    ) -> bool:
        """Dispatch the reflex lane: ``LiveDocumentationService.start``.

        The loop DISPATCHES live documentation; it never absorbs it. Idempotent gateway-side — restarting an existing session re-binds
        the STT stream without losing accumulated state.
        """
        body = _prune({"tenantId": tenant_id, "userId": user_id, "sessionId": session_id})
        data = await self._post(f"/consultations/{consultation_id}/live-documentation/start", body)
        return bool(data.get("ok", False))

    async def live_handoff(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        run_id: str,
        node_ids: list[str],
    ) -> dict[str, Any]:
        """TASK-932 R-16a — read the LIVE lane's final outputs for a consultation-bound run.

        ``GET {internal_prefix}/consultations/{id}/live-handoff`` answers
        ``{ended, outputs, context}``:

        * ``ended: false`` — the live session has not handed off yet. The interpreter's poll
          loop sleeps and asks again; it never fabricates an empty handoff, because an empty one
          is indistinguishable from "the clinician is still speaking".
          ``pendingReason: NOTE_PLAN_COMPOSING`` marks a handoff whose note plan is still being
          composed; it is polled the same way.
        * ``ended: true`` — the live lane is finished. ``outputs`` is keyed by the node id the
          lane ran, and may legitimately be empty for a consultation that never recorded.

        ``node_ids`` names the realtime nodes THIS run skipped, so the gateway answers about the
        graph that is actually running rather than re-deriving one.

        **This response carries clinical text** (the running note the finalizer merges) and the
        clinician's own writing profile, so it is a PHI transport exactly like
        ``publish_live_summary`` — service-token guarded, tenant-scoped, and never logged.

        Raises :class:`ApiServiceError` on any transport/HTTP error; the CALLING activity is the
        swallow layer, and the workflow's poll loop treats a failed read as "not ready yet".
        """
        params: dict[str, Any] = {"tenantId": tenant_id, "runId": run_id}
        if node_ids:
            params["nodeIds"] = ",".join(node_ids)
        return await self._get(
            f"/consultations/{consultation_id}/live-handoff",
            params,
            timeout=LIVE_HANDOFF_READ_TIMEOUT_S,
        )

    async def verify_governed_prompts(
        self, *, tenant_id: str, digests: list[str], pieces: list[dict[str, str]] | None
    ) -> dict[str, Any]:
        """TASK-1047 FC-6 — is every piece digest of a composed system prompt governed?

            POST /api/v1/internal/governed-prompts/verify
            headers: X-Service-Token, X-Tenant-Id; body ``{tenantId, digests[, pieces]}``

        Answers ``{governed, policyVersion}``. ``pieces`` carries the static text of
        platform-owned pieces so the gateway can register them; the answer never echoes it. A
        SIBLING mount of the harness prefix, so the URL is built off the base url. Raises
        :class:`ApiServiceError` on any failure — the caller treats that as "not governed".
        """
        body: dict[str, Any] = {"tenantId": tenant_id, "digests": digests}
        if pieces:
            body["pieces"] = pieces
        path = "/api/v1/internal/governed-prompts/verify"
        headers = {**self._headers(), "X-Tenant-Id": tenant_id}
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.post(
                    f"{self._base_url}{path}", json=body, headers=headers, timeout=self._timeout
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error("/internal/governed-prompts/verify", exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def get_stt_session_transcript(
        self, session_id: str, *, tenant_id: str, run_id: str
    ) -> dict[str, Any]:
        """TASK-1042 C5 — the transcript of the live STT session bound to ``run_id``.

            GET /api/v1/internal/stt/sessions/{sessionId}/transcript?runId=<runId>
            headers: X-Service-Token, X-Tenant-Id (both mandatory)
            200 -> {state: live|ended|truncated|timeout, language, transcript,
                    finals: [{text, utteranceIndex?, start?, end?, speaker?, language?}]}
            404 -> the session's job is not in this tenant, or not bound to this run

        A SIBLING mount of the harness prefix (``/internal/stt``, not ``/internal/harness``), so
        the URL is built off the base url, like :meth:`resolve_agent`. The session id is
        path-escaped. **The response carries PHI** (the transcript): never logged. A 4xx raises
        the terminal :class:`ApiClientError`, a transport fault the retryable
        :class:`ApiServiceError`.
        """
        path = f"/api/v1/internal/stt/sessions/{quote(session_id, safe='')}/transcript"
        headers = {**self._headers(), "X-Tenant-Id": tenant_id}
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.get(
                    f"{self._base_url}{path}",
                    params={"runId": run_id},
                    headers=headers,
                    timeout=self._timeout,
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error("/internal/stt/sessions/{id}/transcript", exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def read_consultation(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        run_id: str,
        node_id: str,
        paths: list[str],
    ) -> dict[str, Any]:
        """TASK-1036 §9.3 — the DECLARED `consultation.*` reads of one node (lane B3b's route).

        ``POST {internal_prefix}/consultations/{id}/read`` with ``{runId, nodeId, paths}`` and the
        mandatory ``X-Tenant-Id`` answers ``{values: {path: value|null}, readAt, schemaVersion}``.
        The gateway serves only paths the run's compiled workflow declares (400 otherwise) and
        answers 404 for another tenant's consultation. **The response carries PHI**: never logged.

        Raises :class:`ApiClientError` on a refusal (4xx) and :class:`ApiServiceError` on a
        transport error.
        """
        path = f"/consultations/{consultation_id}/read"
        body = {"runId": run_id, "nodeId": node_id, "paths": list(paths)}
        headers = self._headers()
        headers["X-Tenant-Id"] = tenant_id
        async with http_pool.borrow(self._transport, self._timeout) as client:
            try:
                resp = await client.post(
                    self._url(path), json=body, headers=headers, timeout=self._timeout
                )
                resp.raise_for_status()
            except httpx.HTTPError as exc:
                raise _api_error(path, exc) from exc
            return cast("dict[str, Any]", resp.json())

    async def live_documentation_stop(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        persist_snapshot: bool = True,
    ) -> bool:
        """Dispatch ``LiveDocumentationService.stop``."""
        body = _prune({"tenantId": tenant_id, "persistSnapshot": persist_snapshot})
        data = await self._post(f"/consultations/{consultation_id}/live-documentation/stop", body)
        return bool(data.get("ok", False))

    async def publish_live_summary(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        running_summary: str,
        sections: list[dict[str, str]],
        source: str = "interpreter",
        node_type: str | None = None,
        ordinal: int | None = None,
        total: int | None = None,
        provider: str | None = None,
        model: str | None = None,
        task_key: str | None = None,
        user_id: str | None = None,
        job_id: str | None = None,
        run_id: str | None = None,
    ) -> bool:
        """Publish ONE interim running summary onto the EXISTING live-summary plane.

        ``POST {internal_prefix}/consultations/{id}/live-summary`` — the gateway relays the body
        verbatim onto ``consultation:live-summary:{id}``, the same Redis channel
        ``LiveDocumentationService`` publishes its own flushes on, so the already-shipped SSE
        route, the already-shipped ``useArcaLiveSummary`` hook and the already-shipped console
        panel render an interpreter-produced summary with no new consumer surface.

        **This channel deliberately carries clinical text.** That is what separates it from
        ``consultation:loop:{id}``, which carries ids/keys/labels only
        (:class:`~harness.temporal.models.EmitLoopEventInput`) and must never be widened to
        carry a summary. Both are tenant-guarded per-consultation SSE streams; only this one is
        a PHI transport, and it already was one before this method existed.

        Raises :class:`ApiServiceError` like every other method — the CALLING NODE is the
        swallow layer, exactly as it already is for ``report_loop_event``: a live feed must
        never cost the work that produced it.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "runningSummary": running_summary,
                "sections": sections,
                "source": source,
                "nodeType": node_type,
                "ordinal": ordinal,
                "total": total,
                "provider": provider,
                "model": model,
                "taskKey": task_key,
                "userId": user_id,
                "jobId": job_id,
                "runId": run_id,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/live-summary", body)
        return bool(data.get("ok", False))

    async def publish_live_assist(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        kind: str,
        node_type: str | None = None,
        suggestions: list[dict[str, Any]] | None = None,
        corrections: dict[str, Any] | None = None,
        provider: str | None = None,
        model: str | None = None,
        user_id: str | None = None,
        job_id: str | None = None,
        run_id: str | None = None,
    ) -> bool:
        """Publish clinician-facing SUGGESTIONS or correction PROPOSALS.

        ``POST {internal_prefix}/consultations/{id}/live-assist`` → the gateway relays onto
        ``consultation:live-assist:{id}``. A separate plane from the running summary because the
        payload is not a summary: each item is an actionable proposal with its own id and a
        ``PROPOSED`` status the clinician resolves. Reusing ``live-summary`` would force the
        summary panel to re-render on every suggestion tick, and reusing the loop plane is
        forbidden outright — a correction proposal necessarily quotes clinical text.

        ``kind`` discriminates the envelope: ``"suggestions"`` carries ``suggestions``,
        ``"corrections"`` carries ``corrections``. Same swallow posture as
        :meth:`publish_live_summary` — the caller absorbs the error, never the loop.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "kind": kind,
                "nodeType": node_type,
                "suggestions": suggestions,
                "corrections": corrections,
                "provider": provider,
                "model": model,
                "userId": user_id,
                "jobId": job_id,
                "runId": run_id,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/live-assist", body)
        return bool(data.get("ok", False))

    async def report_loop_event(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        event_type: str,
        run_id: str | None = None,
        context_item_id: str | None = None,
        kind_key: str | None = None,
        action: str | None = None,
        reason: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> bool:
        """Publish one loop event on ``consultation:loop:{id}`` (the plane).

                Ids/keys/labels only — NEVER note or transcript text. Raises
        :class:`ApiServiceError` like every other method; the ``emit_loop_event``
                *activity* is the layer that swallows errors, because a live UI feed must
                never fail the loop.

                The wire body is EXACTLY ``HarnessLoopEventRequest``
                (``tenantId``/``runId``/``kind``/``label``/``data``) from The
                gateway's global ``ValidationPipe`` runs ``forbidNonWhitelisted``, so
                every loop-specific field (the context item, the kind key, the action,
                the skip reason) is folded into the declared ``data`` envelope rather
                than added as a top-level key — an undeclared field would 400 the whole
                publish.
        """
        payload: dict[str, Any] = {
            "contextItemId": context_item_id,
            "kindKey": kind_key,
            "action": action,
            "reason": reason,
        }
        if detail:
            payload.update(detail)
        envelope = {key: value for key, value in payload.items() if value is not None}
        body = _prune(
            {
                "tenantId": tenant_id,
                "runId": run_id,
                "kind": event_type,
                "data": envelope or None,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/loop-event", body)
        return bool(data.get("ok", False))

    # ---------------------------------------------------------------------
    # the ENDPOINT STAGE (three routes, one per endpoint node type)
    #
    # None of the three sends an ``Idempotency-Key``, and that is deliberate:
    # each is idempotent by CONSTRUCTION on the gateway side (converging write /
    # state transition / deterministic promotion key), so it stays correct under
    # a Temporal retry whose key the caller cannot reproduce. An idempotency
    # header would make the safety look like a transport property when it is a
    # domain property.
    # ---------------------------------------------------------------------

    async def record_session_endpoint(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        reason: str,
        idle_timeout_seconds: int | None = None,
        sequence: list[str] | None = None,
        user_id: str | None = None,
        job_id: str | None = None,
    ) -> RecordSessionEndpointResponse:
        """Stamp the consultation's endpoint DISPOSITION (how the session ended).

        ``reason`` is ``ENDED`` / ``TIMED_OUT`` / ``CANCELLED``. The gateway upserts one
        disposition per consultation, so a retry converges and reports ``changed: False``.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "reason": reason,
                "idleTimeoutSeconds": idle_timeout_seconds,
                "sequence": sequence or None,
                "userId": user_id,
                "jobId": job_id,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/endpoint/session", body)
        return RecordSessionEndpointResponse(
            recorded=bool(data.get("recorded", False)),
            changed=bool(data.get("changed", False)),
            reason=str(data.get("reason", reason)),
        )

    async def finalize_documents(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        lock_confirmed_only: bool = False,
        user_id: str | None = None,
        job_id: str | None = None,
    ) -> FinalizeDocumentsResponse:
        """DD-3 — lock EVERY document of the consultation, not just the SOAP note."""
        body = _prune(
            {
                "tenantId": tenant_id,
                "lockConfirmedOnly": lock_confirmed_only or None,
                "userId": user_id,
                "jobId": job_id,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/endpoint/finalize", body)
        keys = data.get("documentKeys")
        return FinalizeDocumentsResponse(
            document_keys=[k for k in keys if isinstance(k, str)] if isinstance(keys, list) else [],
            locked_sections=int(data.get("lockedSections", 0) or 0),
            already_locked=int(data.get("alreadyLocked", 0) or 0),
            skipped_sections=int(data.get("skippedSections", 0) or 0),
        )

    async def capture_feedback(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        accepted_proposals: list[dict[str, Any]] | None = None,
        context_item_id: str | None = None,
        text_sha256: str | None = None,
        rating: int | None = None,
        comment: str | None = None,
        user_id: str | None = None,
        job_id: str | None = None,
    ) -> CaptureFeedbackResponse:
        """DD-8 — capture endpoint feedback and PROMOTE any accepted advisory correction.

        This is the only client method that can turn a ``consultation.proposeCorrections``
        proposal into a real correction over the raw channel.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "contextItemId": context_item_id,
                "textSha256": text_sha256,
                "acceptedProposals": accepted_proposals or None,
                "rating": rating,
                "comment": comment,
                "userId": user_id,
                "jobId": job_id,
            }
        )
        data = await self._post(f"/consultations/{consultation_id}/endpoint/feedback", body)
        return CaptureFeedbackResponse(
            captured=bool(data.get("captured", False)),
            promoted_count=int(data.get("promotedCount", 0) or 0),
            rejected_count=int(data.get("rejectedCount", 0) or 0),
            promotion_key=data.get("promotionKey") or None,
            already_promoted=bool(data.get("alreadyPromoted", False)),
        )

    async def report_assurance_event(
        self,
        consultation_id: str,
        *,
        tenant_id: str,
        claim_id: str,
        sensor: str,
        verdict: str,
        label: str | None = None,
        ordinal: int | None = None,
        total: int | None = None,
        job_id: str | None = None,
        idempotency_key: str | None = None,
    ) -> AssuranceEventResponse:
        """Publish ONE resolved claim verdict to the live assurance feed.

        True mid-pass streaming: the ``run_inferential_sensors`` activity calls
        this AS EACH claim's verdict resolves. Raises :class:`ApiServiceError` like
        every other method; the *activity*'s per-claim callback is the layer that
        swallows errors — the live feed must never fail the assurance pass.
        """
        body = _prune(
            {
                "tenantId": tenant_id,
                "jobId": job_id,
                "claimId": claim_id,
                "sensor": sensor,
                "verdict": verdict,
                "label": label,
                "ordinal": ordinal,
                "total": total,
            }
        )
        data = await self._post(
            f"/consultations/{consultation_id}/assurance-event",
            body,
            idempotency_key=idempotency_key,
        )
        return AssuranceEventResponse(ok=bool(data.get("ok", False)))

    async def report_trajectory(
        self,
        steps: Sequence[TrajectoryStepInput],
        *,
        compute_samples: Sequence[_Wireable] = (),
        idempotency_key: str | None = None,
    ) -> TrajectoryReportResponse:
        """Publish a BATCH of ordered trajectory steps and/or worker compute samples.

        POSTs ``{"steps": [...]}`` / ``{"computeSamples": [...]}`` (or both) to the gateway
        route ``POST {internal_prefix}/trajectory`` (service-token auth, like every other
        method). Raises :class:`ApiServiceError` on transport/HTTP error; the harness
        ACTIVITY is the fire-and-forget swallow layer (a trajectory/gateway outage must
        NEVER fail the clinical loop — same posture as ``report_progress``), and it
        batches at phase boundaries to bound the call count. The optional
        ``Idempotency-Key`` lets apps/api dedup a retried/redelivered batch.

        TASK-959 §3.4 — ``compute_samples`` carries the worker's own per-activity CPU on the
        SAME route rather than a new endpoint, because it is the same delivery hazard and
        gets the same retry + spool (``temporal/trajectory_delivery.py``).
        """
        return await self.report_trajectory_body(
            trajectory_body(steps, compute_samples), idempotency_key=idempotency_key
        )

    async def report_trajectory_body(
        self, body: dict[str, Any], *, idempotency_key: str | None = None
    ) -> TrajectoryReportResponse:
        """POST an ALREADY-BUILT trajectory body.

        The re-delivery seam: a batch that could not be delivered is spooled as its wire
        body (camelCase, one-way — ``TrajectoryStepInput`` is snake_case and ``extra="forbid"``,
        so a wire object cannot be validated back into one), and the drain replays it here.
        """
        data = await self._post("/trajectory", body, idempotency_key=idempotency_key)
        return TrajectoryReportResponse(accepted=int(data.get("accepted", 0)))
