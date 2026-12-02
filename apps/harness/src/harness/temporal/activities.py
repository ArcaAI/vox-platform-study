"""Temporal activities.

Activities are where all non-deterministic work lives — network calls, model
inference, tool invocations, clock/random access. They are retryable and must
be idempotent. The workflow body (see ``workflows.py``) stays deterministic and
delegates every side effect here.

``ping_activity`` is a trivial placeholder that proves the substrate. The
document-loop activities below are thin wrappers over the typed httpx tool
clients (NLP/Text/apps-api) + the pure sensor runner; they read settings at
runtime (allowed in activities) and construct a client per call.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import itertools
import json
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from time import monotonic, perf_counter
from typing import Any, NamedTuple

from hope_obs import redact_id
from temporalio import activity
from temporalio.exceptions import ApplicationError

from harness.core.config import Settings, get_runtime_judge_config, get_settings
from harness.core.consent_client import ConsentClient, ConsentDecision, build_consent_client
from harness.core.effective_config import get_effective_config_client
from harness.core.llm_concurrency import note_admission
from harness.core.llm_egress import egress_counts, provider_locality
from harness.core.logging import get_logger
from harness.core.metrics import inc_gate_decision, inc_regen, observe_step_duration
from harness.core.provider_credentials import (
    VECTOR_CONNECTION_PROVIDER,
    CredentialOutcome,
    CredentialUnavailable,
    ProviderCredential,
    apply_embeddings_credential,
    apply_vector_credential,
    assert_vector_egress,
    connection_provider_for_judge,
    require_embeddings_model,
    resolve_embeddings_credential,
)
from harness.eval.config import JudgeProvider
from harness.eval.judge.attempts import JudgeAttribution, attribute_judge
from harness.eval.judge.base import JudgeClient
from harness.eval.judge.providers import TenantJudgeRow, build_judge_client
from harness.eval.reasoning import JudgeReasoning, resolve_judge_reasoning
from harness.guards.phi import (
    PhiEgressBlocked,
    PhiRedactor,
    ensure_inferential_egress_safe,
    ensure_mcp_args_safe,
)
from harness.guides.retrieval.prompt import build_strict_citations_block
from harness.guides.retrieval.qdrant_store import KnowledgeQdrantStore
from harness.guides.retrieval.retriever import HybridRetriever, build_query
from harness.guides.retrieval.sparse import SparseBm25Embedder
from harness.redaction.engine import (
    RedactionEngineError,
    RedactionManifest,
    RedactionRule,
    apply_deterministic_redaction,
)
from harness.sensors.base import NEREntity, SensorContext, SensorResult
from harness.sensors.config import SensorThresholds, resolve_sensor_thresholds
from harness.sensors.inferential import (
    ATOMIC_FACT_NAME,
    CITATION_VERIFY_NAME,
    GROUNDEDNESS_NAME,
    SAFETY_NAME,
    AtomicFactSensor,
    CitationVerifySensor,
    DeterministicOverlapEntailer,
    GroundednessSensor,
    GuardrailSafetyScreen,
    NliEntailer,
    SafetySensor,
)
from harness.sensors.inferential.base import degraded_result
from harness.sensors.inferential.groundedness import ClaimVerdictCallback
from harness.sensors.inferential.minicheck_entailer import load_minicheck_entailer
from harness.services import composed_prompt_recorder
from harness.services.api_client import (
    ApiClient,
    ApiServiceError,
    AssembleResponse,
    DraftResponse,
    FinalizeAssuranceResponse,
    PersistEntitiesResponse,
    RecordGateResponse,
    RetractDraftResponse,
    SttBatchJobResponse,
    TrajectoryStepInput,
)
from harness.services.embeddings_client import EmbeddingsClient
from harness.services.guardrail_client import GuardrailClient
from harness.services.nlp_client import NlpClient, NlpServiceError
from harness.services.note_plan.admission import note_admission_limit
from harness.services.note_plan.executor import (
    ACTIVITY_NOTE_SECTION_GROUP,
    REPAIR_STEP_OFFSET,
    NoteCallRecord,
    NoteCallRequest,
    NoteCallResult,
    NoteOutputTruncated,
    NotePlanCallFailed,
    NotePlanEmptyNote,
    call_run_stats,
    call_step_offset,
    execute_plan,
    failed_call_log_fields,
    failed_step_offset,
    note_run_stats,
    render_user_prefix,
    stop_reason_of,
    summed_usage,
)
from harness.services.note_plan.fallback import (
    FailedLeg,
    PlanAttempt,
    plan_attempts,
    walk_attempts,
)
from harness.services.note_plan.judge_premise import judge_premise
from harness.services.note_plan.models import NotePlanRef, NotePlanV1
from harness.services.note_plan.regen_sampling import regenerate_temperature, regenerate_top_p
from harness.services.provenance import build_statement_claims, statement_feed_labels
from harness.services.reasoning_default import effective_reasoning
from harness.services.reranker_client import RerankerClient
from harness.services.sensor_runner import SensorRunOutput, run_computational_sensors
from harness.services.text_client import (
    TextClient,
    TextGenerationResult,
    TextGuardrailBlocked,
    TextServiceError,
    usage_detail_counters,
)
from harness.temporal.claim_check import (
    ClaimCheckRef,
    build_blob_store,
    load_blob,
    maybe_offload,
    open_store,
    resolve_claim_check_location,
    resolve_min_bytes,
)
from harness.temporal.interpreter.nodes._text_fallback import (
    PLATFORM_DEFAULTS_OFF,
    PLATFORM_DEFAULTS_OFF_MESSAGE,
    PLATFORM_DEFAULTS_OFF_REASON,
    PLATFORM_DEFAULTS_OFF_TYPE,
    TEXT_GENERATION_TASK_KEY,
    ActivityBudget,
    TextFallbackCandidate,
    chain_budget_allows,
    chain_candidates,
    declared_primary,
    read_text_fallback,
    read_text_primary,
    retry_config_wire,
    served_leg,
    wire_provider,
)
from harness.temporal.interpreter.output_language import (
    aggregate_output_language_status,
    output_language_status_of,
    resolve_platform_output_language,
)
from harness.temporal.models import (
    AGENT_ROLE_SPECIALIST,
    LOOP_EVENT_ADJUDICATED,
    PRIMARY_ONLY_OUTPUT_KINDS,
    ApplyRedactionInput,
    ApplyRedactionResult,
    AssembleInput,
    CallMcpToolInput,
    CaptureFeedbackInput,
    CaptureFeedbackResponse,
    ConsultationLoopConfig,
    DeriveContextInput,
    DeriveContextResult,
    DispatchBatchTranscriptionInput,
    DispatchBatchTranscriptionOutput,
    EmitLoopEventInput,
    EmitLoopEventResult,
    EntitiesResult,
    EscalateInput,
    EscalateResult,
    ExecuteNotePlanInput,
    ExecuteNotePlanResult,
    ExtractEntitiesInput,
    FetchLoopConfigInput,
    FetchPolicyInput,
    FinalizeAssuranceInput,
    FinalizeDocumentsInput,
    FinalizeDocumentsResponse,
    GenerateInput,
    HarnessPolicy,
    InferentialRunOutput,
    LiveDocControlInput,
    LiveDocControlResult,
    LoopAgentSpec,
    LoopBudget,
    LoopSubscription,
    McpToolCallResult,
    PersistDraftInput,
    PersistEntitiesInput,
    PlanDecision,
    PlanLoopInput,
    PlannedSpecialist,
    RecordAdjudicationInput,
    RecordGateInput,
    RecordSessionEndpointInput,
    RecordSessionEndpointResponse,
    ReportProgressInput,
    ReportProgressResult,
    RetractDraftInput,
    RetrieveContextInput,
    RetrievedContext,
    RunInferentialSensorsInput,
    RunSensorsInput,
    SpecialistAnalysisInput,
    SpecialistFinding,
    SpecialistResult,
    SpeechSynthesisInput,
    SpeechSynthesisResult,
    TrajectoryContext,
)
from harness.temporal.prompt_cache import (
    assemble_generation_prompt,
    build_segment_citations_block,
    render_regen_feedback_block,
)
from harness.temporal.trajectory_delivery import (
    TRAJECTORY_HTTP_TIMEOUT_S,
    deliver_trajectory,
    trajectory_api_client,
)
from harness.tools.egress_guard import (
    EgressBlocked,
    HostResolver,
    default_resolver,
    evaluate_egress,
)
from harness.tools.mcp_client import McpClientError, McpToolClient

logger = get_logger(__name__)


def _platform_defaults_off(tenant_id: str | None, *, non_retryable: bool) -> ApplicationError:
    """TASK-1169 — the durable run-out when the platform default was left out by the tenant's
    switch: logged once (fields only, no PHI), then failed by name. Retryability is the caller's,
    i.e. what the generic path would have used (OD-3)."""
    logger.warning(
        "harness.platform_defaults_off",
        code=PLATFORM_DEFAULTS_OFF,
        reason=PLATFORM_DEFAULTS_OFF_REASON,
        tenant_id=tenant_id,
        task_key=TEXT_GENERATION_TASK_KEY,
    )
    return ApplicationError(
        f"{PLATFORM_DEFAULTS_OFF}: {PLATFORM_DEFAULTS_OFF_MESSAGE}",
        type=PLATFORM_DEFAULTS_OFF_TYPE,
        non_retryable=non_retryable,
    )


# ---------------------------------------------------------------------------
# trajectory step types (the ordered spine vocabulary)
# ---------------------------------------------------------------------------
STEP_PHASE = "PHASE"
STEP_TOOL_CALL = "TOOL_CALL"
STEP_RETRIEVAL = "RETRIEVAL"
STEP_LLM_CALL = "LLM_CALL"
STEP_SENSOR = "SENSOR"
STEP_GUARDRAIL = "GUARDRAIL"
STEP_THINKING = "THINKING"
STEP_GATE = "GATE"
# One interpreter node dispatch — describes a WorkflowInterpreter node, not a
# HarnessDocWorkflow phase; kept in this shared vocabulary (rather than a second enum) so both
# workflow types feed the same trajectory read model.
STEP_NODE = "NODE"
# Terminal step statuses (STARTED is reserved for a future streaming variant; the
# harness emits terminal spans carrying startedAt+endedAt to bound the call count).
STATUS_OK = "OK"
STATUS_ERROR = "ERROR"
STATUS_SKIPPED = "SKIPPED"
# "Completed, but not fully." The interpreter's per-node DEGRADED outcome — persisted as itself
# rather than collapsed into ERROR, so a partially-degraded graph is
# distinguishable in the trace from one that failed outright.
STATUS_DEGRADED = "DEGRADED"


@dataclass
class PingInput:
    """Input payload for :func:`ping_activity`."""

    message: str


@dataclass
class PingResult:
    """Result returned by :func:`ping_activity`."""

    message: str
    task_queue: str


@activity.defn
async def ping_activity(payload: PingInput) -> PingResult:
    """Return a ``pong`` for the given message.

    Any real I/O (HTTP tool calls, model inference, DB writes) belongs in
    activities like this one — never in the workflow body.
    """
    info = activity.info()
    # NOT `extra={"message": ...}` — "message" is a reserved `LogRecord` attribute
    # (stdlib `Logger.makeRecord` raises `KeyError` the moment this logger is
    # actually enabled for INFO, which TASK-987 now makes the default: logging is
    # configured eagerly in `create_app()`/`configure_worker_observability`,
    # where before it was only wired inside the async `lifespan`/worker entry and
    # so never actually ran during the unit suite).
    activity.logger.info("harness.ping_activity.invoked", extra={"ping_message": payload.message})
    return PingResult(message=f"pong: {payload.message}", task_queue=info.task_queue)


# ---------------------------------------------------------------------------
# Tool-client factories (settings read at runtime — non-deterministic, OK here)
# ---------------------------------------------------------------------------


# Owner decision D-D (2026-08-17): every outbound hop PRESENTS the ONE shared
# `INTERNAL_ACCESS_TOKEN`. TASK-941 R3 then RETIRED the three per-target fallbacks
# (`HARNESS_{TEXT,NLP,GUARDRAIL}_SERVICE_TOKEN`) once the migration they were waiting
# for was verified complete, so those hops now call `peer_service_token()` with nothing
# to fall back to. `HARNESS_SERVICE_TOKEN` SURVIVES and is still passed on the
# harness→apps/api hops: it is also harness's own inbound guard, so it is not a
# retirable per-target copy. `peer_service_token` still encodes "shared first, legacy
# second" in one place so no factory can drift from it.
# every peer call out of an activity must carry the tenant its work
# belongs to. The workflow input models all carry it (required on the newer ones,
# additive-optional with "" on `GenerateInput`/`ApplyRedactionInput` so an OLD
# Temporal history still deserializes and replays). This is the one place that
# turns "the input had no tenant" into a loud, attributable failure instead of a
# silent platform-default resolution one or two hops downstream.
#
# Genuinely tenant-less internal work does NOT come through here — it declares
# itself with a `tenantless:<reason>` marker, which passes this check untouched.
def _required_tenant(tenant_id: str | None, activity_name: str) -> str:
    resolved = (tenant_id or "").strip()
    if not resolved:
        raise ValueError(
            f"harness activity {activity_name!r} has no tenant_id . A peer "
            "call carrying tenant-scoped work must identify its tenant; an absent one "
            "is a defect in the workflow that scheduled this activity, not something "
            "the callee should resolve to a platform default."
        )
    return resolved


def _nlp_client(settings: Settings) -> NlpClient:
    return NlpClient(
        settings.nlp_base_url,
        timeout=settings.nlp_timeout_s,
        service_token=settings.peer_service_token(),
    )


def _text_client(settings: Settings) -> TextClient:
    # every harness generate folds the gateway-resolved
    # ``AiProviderConnection`` (tenant → SYSTEM) into the request as
    # ``provider_overrides``; Text refuses a connection-less request for every
    # provider, the self-hosted ones included. Resolved INSIDE the call that uses
    # it, never persisted (same contract as ``_resolve_provider_credential``).
    async def _resolve_llm_connection(provider: str, tenant_id: str) -> ProviderCredential:
        return await _api_client(settings).resolve_provider_credential(
            "llm", provider, tenant_id=tenant_id
        )

    return TextClient(
        settings.text_base_url,
        timeout=settings.text_timeout_s,
        service_token=settings.peer_service_token(),
        credential_resolver=_resolve_llm_connection,
    )


def _api_client(settings: Settings) -> ApiClient:
    return ApiClient(
        settings.api_base_url,
        internal_prefix=settings.api_internal_prefix,
        service_token=settings.peer_service_token(settings.service_token),
        timeout=settings.api_timeout_s,
    )


def _idempotency_key(*parts: str) -> str:
    """Deterministic Idempotency-Key for a harness→apps/api WORM/draft write.

    Derived from the workflow RUN + THIS activity invocation: ``activity_id`` is stable
    across the activity's retry attempts (and worker-crash re-delivery) yet unique per
    logical write, so a retried/redelivered POST dedups on apps/api WITHOUT suppressing
    distinct writes (a later regen's persist is a different activity ⇒ a different key).
    Optional ``parts`` disambiguate multiple writes issued inside ONE activity (e.g. the
    per-claim live assurance events). Called only inside an activity (info() is available).
    """
    info = activity.info()
    base = f"{info.workflow_run_id}:{info.activity_id}"
    return ":".join((base, *parts)) if parts else base


def _draft_idempotency_key(consultation_id: str, content: str) -> str:
    """Idempotency-Key for the DRAFT persist — derived from the WRITE, not the execution.

    ``_idempotency_key`` above is correct for callbacks whose duplicate is always a
    RETRY of one invocation. The draft persist is not one of those: ``HarnessDocWorkflow``
    has TWO start sites (``ConsultationEventHandler`` via ``internal.py`` and the loop's
    ``harness.finalize`` child), both targeting the deterministic id
    ``harness-doc-{consultation_id}`` with no ``id_reuse_policy``. Temporal's default
    ``ALLOW_DUPLICATE`` therefore rejects the second start ONLY while the first execution
    is still open, so a second EXECUTION — new ``workflow_run_id`` — is routine (a legacy
    run that already completed, or a late transcript after the loop finalized). A
    run-scoped key makes those two writes look unrelated, and the clinical note is
    duplicated.

    The stable identity of this write is the consultation plus the note it carries:

    * ``consultation_id`` — the same across every execution for this consultation, and
      never shared with another consultation.
    * a digest of the resolved note ``content`` — this is what keeps a LEGITIMATE
      re-delivery working. The optimistic path re-persists a REGENERATED note through
      this same activity, and a key that ignored the content would let the gateway's
      replay cache swallow that better note as a "duplicate". A changed note is a
      changed key, so it reaches the gateway and UPDATES the draft.

    Deliberately NOT derived from ``workflow_run_id``/``activity_id``. This value is
    computed inside an activity body, so the workflow records no new command and no
    ``workflow.patched`` era is required.
    """
    digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
    return f"draft:{consultation_id}:{digest}"


def _entities_idempotency_key(consultation_id: str, entities: Sequence[Any]) -> str:
    """Idempotency-Key for the ENTITY persist — derived from the WRITE, not the execution.

    Same reasoning as ``_draft_idempotency_key``: ``persist_entities`` is duplicated by a
    second workflow EXECUTION (a new ``workflow_run_id``), not merely by an activity
    retry, so a run-scoped key makes the two writes look unrelated and every
    ``NamedEntity`` row — encrypted PHI — is inserted twice.

    Identity = the consultation plus a digest of the extracted entity set. The digest is
    what keeps a LEGITIMATE re-extraction working: a genuinely different entity set is a
    different key, so it reaches the gateway instead of being swallowed as a duplicate.

    This key is only the FAST PATH. ``withHarnessIdempotency`` degrades to running the
    work whenever Redis is absent or throws, so the row invariant lives in the gateway's
    write path (``persistEntities`` adopts its own prior rows); this merely avoids the
    round trip when the cache is healthy.

    Computed inside an activity body ⇒ no new workflow command, no ``workflow.patched``
    era.
    """
    payload = json.dumps(
        [e.model_dump(mode="json") if hasattr(e, "model_dump") else e for e in entities],
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return f"entities:{consultation_id}:{digest}"


# Progress reporting is fire-and-forget: a dedicated short HTTP
# timeout so a wedged API never holds a stage transition hostage for the full
# standard budget.
_PROGRESS_HTTP_TIMEOUT_S = 5.0


def _progress_api_client(settings: Settings) -> ApiClient:
    return ApiClient(
        settings.api_base_url,
        internal_prefix=settings.api_internal_prefix,
        service_token=settings.peer_service_token(settings.service_token),
        timeout=min(_PROGRESS_HTTP_TIMEOUT_S, settings.api_timeout_s),
    )


# trajectory reporting is fire-and-forget (like progress) —
# a short HTTP timeout so a wedged gateway never holds a phase boundary hostage.
# TASK-957 F-5 — the timeout, the client and the retry/spool policy now live in ONE place
# (`temporal/trajectory_delivery.py`), because the worker's compute-sample flush delivers on
# the same route and must not grow a second, divergent copy of any of them. This name stays
# as the monkeypatch seam every existing trajectory test already uses.
_TRAJECTORY_HTTP_TIMEOUT_S = TRAJECTORY_HTTP_TIMEOUT_S


def _trajectory_api_client(settings: Settings) -> ApiClient:
    return trajectory_api_client(settings)


def _reasoning_tokens(stats: dict[str, Any] | None) -> int:
    """Best-effort reasoning-token count from a ``GenerationStats`` dict.

    ``TextGenerationResult`` has no dedicated reasoning field yet, so we read it
    defensively from the stats block (top-level ``reasoning_tokens`` or the
    engine-native OpenAI-wire ``completion_tokens_details.reasoning_tokens``). A
    positive count is the "Text returned non-empty reasoning" signal for the
    ``THINKING`` step; everything is null-safe (missing ⇒ 0 ⇒ no THINKING step).
    """
    if not stats:
        return 0
    direct = stats.get("reasoning_tokens")
    if direct:
        return int(direct)
    engine_native = stats.get("engine_native")
    if isinstance(engine_native, dict):
        native = engine_native.get("reasoning_tokens")
        if native:
            return int(native)
        details = engine_native.get("completion_tokens_details")
        if isinstance(details, dict) and details.get("reasoning_tokens"):
            return int(details["reasoning_tokens"])
    return 0


class _TrajectoryBatch:
    """Collects a phase-boundary's trajectory steps and flushes them ONCE.

    ``record`` appends one terminal span (status + start/end
    timing + stats) AND always observes the ``harness_step_duration_seconds`` metric
    (metrics are useful even without a session context). ``flush`` posts the batch
    via :meth:`ApiClient.report_trajectory` fire-and-forget: a trajectory/gateway
    outage is swallowed+logged so it can NEVER fail the clinical loop (the same
    posture as ``report_progress``). When the activity input carried no
    ``TrajectoryContext`` (a legacy call from before this trajectory feature) no
    step is built and no POST is made (metrics still fire).
    """

    def __init__(self, settings: Settings, ctx: TrajectoryContext | None) -> None:
        self._settings = settings
        self._ctx = ctx
        self._steps: list[TrajectoryStepInput] = []

    def record(
        self,
        *,
        step_type: str,
        name: str,
        status: str,
        started: datetime,
        stats: dict[str, Any] | None = None,
        payload_ref: dict[str, Any] | None = None,
        error_code: str | None = None,
        offset: int = 0,
        ended: datetime | None = None,
    ) -> None:
        # ``ended`` lets a step recorded AFTER the fact (a parallel call collected at the end of
        # its activity) keep its own duration instead of the activity's.
        ended = ended or datetime.now(UTC)
        elapsed_ms = max(0.0, (ended - started).total_seconds() * 1000.0)
        observe_step_duration(step_type, name, elapsed_ms / 1000.0)
        # The apps/api ingest DTO validates `durationMs` as an integer (the column
        # is `Int?`) under a strict global ValidationPipe — a fractional value
        # 400s the whole batch, which fire-and-forget then silently swallows. Emit
        # a rounded int so real (fractional) durations persist.
        duration_ms = round(elapsed_ms)
        if self._ctx is None:
            return
        info = activity.info()
        self._steps.append(
            TrajectoryStepInput(
                tenant_id=self._ctx.tenant_id,
                consultation_id=self._ctx.consultation_id,
                session_id=str(info.workflow_id),
                run_id=str(info.workflow_run_id),
                seq=self._ctx.seq + offset,
                step_type=step_type,
                name=name,
                status=status,
                started_at=started.isoformat(),
                ended_at=ended.isoformat(),
                duration_ms=duration_ms,
                stats=stats,
                payload_ref=payload_ref,
                error_code=error_code,
                correlation_id=self._ctx.correlation_id,
                # TASK-957 F-8 — read straight off the workflow-owned context, which has
                # carried node identity since the interpreter lane landed and simply had
                # nowhere to put it. ONE emitter, so both lanes get it from one place; the
                # consultation lane's context sets none of the four and `to_wire` prunes them.
                doctor_id=self._ctx.doctor_id,
                node_id=self._ctx.node_id,
                workflow_version_id=self._ctx.workflow_version_id,
                node_type=self._ctx.node_type,
            )
        )

    async def flush(self) -> None:
        """POST this batch, retried and spooled; never raises, never re-posts on its own.

        TASK-957 F-5 — this used to catch every exception, log, and clear ``self._steps`` in
        ``finally``: the steps AND every ledger row they would have produced were gone for
        good. ``deliver_trajectory`` now retries a transient failure inside a wall-clock
        budget and spools what it still cannot deliver, for the worker's flusher to re-drain.
        The fire-and-forget CONTRACT is unchanged — it returns a boolean, it does not raise —
        so a trajectory outage still cannot fail the clinical loop.
        """
        if not self._steps:
            return
        steps: Sequence[TrajectoryStepInput] = self._steps
        self._steps = []
        await deliver_trajectory(
            _trajectory_api_client(self._settings),
            steps=steps,
            idempotency_key=_idempotency_key("traj"),
        )


#: The first offset a FAILED fallback attempt may take inside an activity's strided seq base.
#: Both lanes reserve 0 and 1 for the step that actually happened — the consultation lane's
#: `LLM_CALL` + `THINKING`, the interpreter lane's `NODE` + successful `LLM_CALL` — so the
#: candidates that were tried and lost start at 2.
FAILED_ATTEMPT_OFFSET_BASE = 2

#: How many of them fit. Both `workflows.py` and `interpreter/workflow.py` stride their seq
#: bases by 16, and `test_core_agent_failed_leg_task959.py` pins all three in step: a value
#: larger than the stride lets one activity's steps land on the next one's base, and a
#: colliding `harness:step:<sessionId>:<runId>:<seq>` silently replaces a different step.
MAX_FAILED_ATTEMPT_STEPS = 16 - FAILED_ATTEMPT_OFFSET_BASE


#: The `leg` attribute of a fallback candidate that raised (`USAGE_ATTRIBUTES`' `leg`:
#: `primary` | `fallback` | `failed`). Only this member is claimed by a failed attempt — which
#: of the survivors was primary is already answered elsewhere on the step.
LEG_FAILED = "failed"


def _candidate_call_fields(
    candidate: TextFallbackCandidate | None, retry_config: dict[str, int] | None
) -> dict[str, Any]:
    """What a chain candidate adds to its call (TASK-1150): only what there is to say, so a run with
    no chain and no policy sends what it always sent."""
    fields: dict[str, Any] = {}
    if retry_config:
        fields["retry_config"] = retry_config
    if candidate is not None:
        fields["candidate_kind"] = candidate.kind
        if candidate.provider_override:
            # Its own connection: a by-name lookup would answer with the tenant's DEFAULT account.
            fields["provider_override"] = candidate.provider_override
    return fields


def failed_attempt_stats(
    *,
    provider: str | None,
    model: str | None,
    funding_tier: str | None,
    total_ms: int,
    trigger: str | None = None,
) -> dict[str, Any]:
    """The stats block of a candidate that RAISED before another one served (§6.2 Gap A).

    Deliberately carries NO token counts: nothing was generated, so `toUsageUnitQuantities`
    finds no billable unit and the token plane of `buildHarnessUsageEvent` returns null. What it
    DOES carry is the CPU leg — `total_ms` against the failed candidate's own provider/model —
    which is what the owner's model counts ("CPU time used calling the provider") and what the
    ledger reads to emit a `CPU_SECOND` row with `leg: "failed"`.

    `funding_tier` is DERIVED (the gateway's tier for that candidate) and omitted when it was
    never established: a guessed tier converts tenant-funded spend into platform COGS on one
    wrong literal. `trigger` is OD-E's closed vocabulary and is only supplied by the lane that
    knows it — the workflow lane, whose successful step already carries it; the consultation
    lane's successful step carries none, so neither does its failed one.
    """
    stats: dict[str, Any] = {
        "provider": provider,
        "model": model,
        "total_ms": total_ms,
        "leg": LEG_FAILED,
    }
    if funding_tier:
        stats["funding_tier"] = funding_tier
    if trigger:
        stats["trigger"] = trigger
    return stats


async def _flush_failed_attempts(
    settings: Settings,
    trajectory: TrajectoryContext | None,
    failed_attempts: Sequence[FailedAttempt],
) -> None:
    """Record the losing legs when NO candidate served, so a total failure still meters.

    Before this the walk raised with nothing recorded at all: the run failed, the platform had
    spent CPU on every candidate, and the ledger saw none of it.
    """
    if not failed_attempts:
        return
    batch = _TrajectoryBatch(settings, trajectory)
    record_failed_attempts(batch, failed_attempts)
    await batch.flush()


class FailedAttempt(NamedTuple):
    """One losing candidate: when its call STARTED, and the stats block it reports.

    The start instant is carried per attempt rather than reusing the activity's own, because
    `durationMs` on a trajectory step is what the console renders and what
    `harness_step_duration_seconds` observes. Charging a 4-second failed attempt with the
    30 seconds the whole activity took would put wrong numbers in both.
    """

    started_at: datetime
    stats: dict[str, Any]


def record_failed_attempts(
    batch: _TrajectoryBatch,
    failed_attempts: Sequence[FailedAttempt] | None,
) -> None:
    """One ERROR ``LLM_CALL`` step per candidate that raised before another served (§6.2).

    A failed BYOK candidate cost the platform CPU time and network bytes and the tenant
    nothing, and the owner's measurement model counts both — but both fallback walks recorded
    `last_error = exc; continue` and nothing else, so the attempt was invisible to the ledger
    AND to anyone asking why a run was slow.

    **The offset scheme.** ``seq`` is workflow-owned and deterministic (a workflow body may not
    read a clock), so an activity cannot mint a fresh one — it offsets inside the base the
    workflow allocated it, exactly as the ``THINKING`` step already does. Attempt ``i`` takes
    ``FAILED_ATTEMPT_OFFSET_BASE + i``, which keeps the gateway's
    ``harness:step:<sessionId>:<runId>:<seq>`` key stable across a Temporal redelivery. An
    attempt past ``MAX_FAILED_ATTEMPT_STEPS`` is DROPPED with a warning rather than allowed to
    collide with the next activity's base — a dropped sample is recoverable, an overwritten
    step is not. In practice the activity budget stops a chain long before that: every
    candidate burns a full per-call timeout inside ONE activity.
    """
    if not failed_attempts:
        return
    for index, attempt in enumerate(failed_attempts[:MAX_FAILED_ATTEMPT_STEPS]):
        batch.record(
            step_type=STEP_LLM_CALL,
            name="generate",
            status=STATUS_ERROR,
            started=attempt.started_at,
            stats=attempt.stats,
            offset=FAILED_ATTEMPT_OFFSET_BASE + index,
        )
    if len(failed_attempts) > MAX_FAILED_ATTEMPT_STEPS:
        activity.logger.warning(
            "harness.failed_attempts.truncated",
            extra={
                "recorded": MAX_FAILED_ATTEMPT_STEPS,
                "total": len(failed_attempts),
            },
        )


def _now() -> datetime:
    """Activity-side wall clock (non-deterministic — activities may read it)."""
    return datetime.now(UTC)


def _resolve_flag(policy_value: bool | None, *, env_default: bool) -> bool:
    """per-field policy/env fallthrough for a boolean knob.

    The effective (DB-backed) ``HarnessPolicy`` carries the seven agentic loop
    knobs as NULLABLE overrides threaded onto the activity inputs. ``None`` means
    "no override" ⇒ fall through to the harness env/code default; a non-null value
    is the explicit override and wins. Keeps the null-means-env-default contract
    identical everywhere the knobs are consumed.
    """
    return env_default if policy_value is None else policy_value


async def _resolve_provider_credential(
    settings: Settings, service: str, provider: str, tenant_id: str | None
) -> ProviderCredential:
    """Resolve ONE BYO credential from the gateway, INSIDE the calling activity.

    Factored out like the other client factories so the tests can monkeypatch it.
    Never raises — every fault is ``UNAVAILABLE``, which the caller fails closed
    on (see :mod:`harness.core.provider_credentials` for why the four outcomes are
    not collapsible into "a key or None").
    """
    return await _api_client(settings).resolve_provider_credential(
        service, provider, tenant_id=tenant_id
    )


def _build_runtime_judge(
    *,
    provider: str | None = None,
    model: str | None = None,
    credential: ProviderCredential | None = None,
    reasoning: JudgeReasoning | None = None,
) -> JudgeClient:
    """Build the calibrated runtime judge from the DB-selected provider/model.

    the SELECTION (provider + model) comes from the SYSTEM
    ``harness.judge`` policy, threaded here as ``provider``/``model``. When an
    override is given it wins over the env-config provider/model via
    ``model_copy`` (the env provider/model are the offline-eval defaults only).
    Factored out (like the other client factories) so the tests can monkeypatch it
    with a stub.

    The CONNECTION (api_key, and the Azure endpoint/deployment/api-version) now
    comes from ``credential`` — a gateway-resolved ``AiProviderConnection`` row,
    tenant → SYSTEM. Env supplies only the remaining TUNING knobs (timeouts,
    retries, batch size, calibration levers); the three credential fields have a
    dead ``validation_alias`` so there is no env path left to fall back to.

    ``credential`` may be ``None`` (no resolve attempted) or carry outcome
    ``ABSENT`` — both mean "no credential", which is the correct state for an
    unauthenticated in-boundary endpoint. A DENIED/UNAVAILABLE credential must be
    rejected by the CALLER before it gets here (`raise_if_unusable`); this
    function does not silently ignore one.

    ``reasoning`` is the POSTURE, resolved from the platform control plane by the caller
    (TASK-968). ``None`` keeps the config's own floor, which is already reasoning off — so
    an unreachable control plane degrades to the directive rather than to the engine's
    default. Threaded in rather than read here for the same reason provider/model are: this
    function is monkeypatched by the tests, and a config read inside it would be untestable.
    """
    config = get_runtime_judge_config()
    updates: dict[str, Any] = {}
    if provider:
        updates["provider"] = provider
    if model:
        updates["model"] = model
    if reasoning is not None:
        updates["reasoning_mode"] = reasoning.mode
        updates["reasoning_effort"] = reasoning.effort

    if credential is not None and credential.outcome is CredentialOutcome.RESOLVED:
        # The EFFECTIVE provider decides which sub-config the credential lands on
        # — the override when there is one, never the env default underneath it.
        effective_provider = provider or config.provider
        # `model_copy` on the SUB-config, not a constructor call: the credential
        # fields are `validation_alias`-closed, so re-validating would reject them.
        if credential.api_key is not None:
            if effective_provider == JudgeProvider.AZURE:
                azure_updates: dict[str, Any] = {"api_key": credential.api_key}
                # The Azure judge's endpoint/deployment/api-version live on the
                # SAME connection row as its key — a tenant pointing at its own
                # Azure resource brings all four together or none of them.
                if credential.base_url:
                    azure_updates["endpoint"] = credential.base_url
                if credential.api_version:
                    azure_updates["api_version"] = credential.api_version
                if credential.deployment_name:
                    azure_updates["deployment"] = credential.deployment_name
                updates["azure"] = config.azure.model_copy(update=azure_updates)
            else:
                compat_updates: dict[str, Any] = {"api_key": credential.api_key}
                if credential.base_url:
                    compat_updates["base_url"] = credential.base_url
                updates["openai_compat"] = config.openai_compat.model_copy(update=compat_updates)

    if updates:
        config = config.model_copy(update=updates)
    # TASK-1150 — a tenant's row reaches its endpoint guarded and with no platform identity.
    if credential is not None and credential.funding == "tenant":
        return build_judge_client(
            config,
            tenant_row=TenantJudgeRow(
                guarded=bool(credential.api_key and credential.base_url),
                allowed_private_hosts=credential.allowed_private_hosts,
            ),
        )
    return build_judge_client(config)


def _judge_attribution(
    tenant_id: str, credential: ProviderCredential, locality: str | None = None
) -> JudgeAttribution:
    """TASK-1150 — who the judge's attempt rows belong to. Outside an activity, no run id.

    TASK-1188 J2: ``locality`` is the judge candidate's, as the gateway resolved it.
    """
    try:
        run_id = activity.info().workflow_run_id
    except RuntimeError:
        run_id = None
    return JudgeAttribution(
        tenant_id=tenant_id, request_id=run_id, funding=credential.funding, locality=locality
    )


def _safety_screen_client(settings: Settings, tenant_id: str) -> GuardrailSafetyScreen:
    """Build the safety screen — a DELEGATION to ``apps/guardrail``, not a local engine.

    Harness used to construct an IBM Granite Guardian client here from
    ``settings.safety`` (provider / base_url / model / harm-criteria taxonomy in env) and
    post at an OpenAI-compatible endpoint itself, which is the second inference stack rule
    06 forbids. It now uses the SAME ``GuardrailClient`` the interpreter lane already used
    (``temporal/interpreter/nodes/guardrail_check.py``); guardrail owns the policy, the
    tenant-resolved taxonomy and the engine delegation.

    Factored out like the other client factories so tests can monkeypatch it with a stub.
    """
    return GuardrailSafetyScreen(
        GuardrailClient(
            settings.guardrail_base_url,
            # The shared `INTERNAL_ACCESS_TOKEN`, legacy-falling-back to guardrail's own
            # token — NOT `HARNESS_SERVICE_TOKEN`, which apps/guardrail never accepts.
            # Same credential choice as the interpreter lane's guardrail hop (D-D).
            service_token=settings.peer_service_token(),
            timeout=settings.guardrail_timeout_s,
        ),
        tenant_id=tenant_id,
    )


def _atomic_fact_entailer(settings: Settings, model_path: str | None = None) -> NliEntailer:
    """Build the atomic-fact verifier's NLI entailer.

    Default = the model-free, deterministic, hermetic :class:`DeterministicOverlapEntailer`
    (no model/network/cloud egress). When ``HARNESS_ATOMIC_FACT_MODEL_PATH`` names a staged
    local ``.gguf`` (owner directive 2026-07-11), swaps in the self-hosted MiniCheck-Flan-T5
    GGUF entailer behind the same :class:`NliEntailer` interface (the ``JudgeClient`` is NEVER
    used — the verifier is judge-free by contract). A build/calibration failure is a config
    error, NOT a runtime outage, so it falls back to the SAFE deterministic entailer (which
    never auto-PASSes) with a loud warning rather than degrading the whole sensor. Factored
    out like the other client factories so tests can monkeypatch it with a stub NLI.
    """
    # `model_path` may be supplied by the caller after a
    # control-plane resolve (`resolve_atomic_fact_model_path`); when it is None
    # this falls back to the env setting, which is today's behaviour verbatim.
    resolved_path = model_path if model_path is not None else settings.atomic_fact_model_path
    if not resolved_path:
        return DeterministicOverlapEntailer()
    try:
        return load_minicheck_entailer(
            model_path=resolved_path,
            n_ctx=settings.atomic_fact_n_ctx,
            n_threads=settings.atomic_fact_n_threads,
            n_gpu_layers=settings.atomic_fact_n_gpu_layers,
            threshold=settings.atomic_fact_entail_threshold,
        )
    except Exception as exc:  # noqa: BLE001 — misconfig/load/calibration failure => safe fallback
        logger.warning(
            "harness.atomic_fact.minicheck_unavailable_fallback",
            model_id=settings.atomic_fact_model_id,
            error=type(exc).__name__,
        )
        return DeterministicOverlapEntailer()


def _phi_redactor() -> PhiRedactor:
    """Build the fail-closed PHI egress redactor (Presidio engines are lazy).

    TASK-1035 — used ONLY by the two DIRECT egress hops left in the harness: the inferential
    judge (posts to its provider itself) and outbound MCP tool args. Every ``apps/text``
    ``/generate`` call is redacted by text and never builds one.

    Factored out like the other client factories so each activity builds it once per
    invocation (the spaCy model loads only on an actual cloud redaction) and the tests can
    monkeypatch it with a stub.
    """
    return PhiRedactor()


#: The registry key holding the platform SSRF egress allow-list. Mirrored by hand from
#: ``packages/applications/.../descriptors/mcp-egress.descriptors.ts`` — the gateway
#: serves it on the effective-config pull route because the descriptor declares
#: ``consumedBy: ['harness']``.
MCP_EGRESS_ALLOWED_HOSTS_KEY = "mcp.egress.allowedHosts"


def _mcp_client(settings: Settings, allowed_hosts: list[str] | None = None) -> McpToolClient:
    """Build the streamable-HTTP MCP tool client.

    Factored out like the other client factories so ``call_mcp_tool`` builds it once
    per invocation and the tests can monkeypatch it with a stub (the hermetic suite
    never touches the real ``mcp`` SDK / network).

    allowed_hosts is the platform SSRF egress allow-list. It is
    passed down rather than re-read here because the CLIENT's copy is what arms the
    per-request pinning inside ``PinnedEgressTransport`` — the activity's own check
    below stops the call, but only the transport can stop a DNS rebind mid-session.
    ``None`` DENIES; there is no permissive default anywhere on this path.
    """
    return McpToolClient(
        timeout_s=settings.mcp.timeout_s,
        max_attempts=settings.mcp.max_attempts,
        allowed_hosts=allowed_hosts,
        resolver=_mcp_egress_resolver(),
        max_response_bytes=settings.mcp.max_result_bytes,
    )


def _mcp_egress_resolver() -> HostResolver:
    """The DNS resolver the egress guard uses. A seam the hermetic suite replaces."""
    return default_resolver


async def _mcp_egress_allowed_hosts() -> list[str] | None:
    """The platform MCP egress allow-list, or ``None`` when it is UNRESOLVED.

    ``None`` is the whole contract, and it means DENY. The key declares
    ``failMode: 'closed'`` precisely because a security control has only one default it
    could fall back to, and that default is "allow". Every way this can go wrong —
    an unreachable control plane (``_config_snapshot`` returns None), an absent key, a
    stored null, a malformed value — collapses to ``None`` here, and the guard refuses.
    """
    snapshot = await _config_snapshot()
    if snapshot is None:
        return None
    value = snapshot.setting(MCP_EGRESS_ALLOWED_HOSTS_KEY)
    if not isinstance(value, list) or not all(isinstance(entry, str) for entry in value):
        return None
    return value


# (consent-abac Phase 4) — process-lifetime singleton, UNLIKE the
# other client factories above. ConsentClient carries an in-process TTL cache
# whose whole purpose is to survive ACROSS activity invocations (a Temporal
# worker handles many activity calls over its life on the same event loop);
# rebuilding it every call (the ``_mcp_client``/``_api_client`` pattern) would
# silently disable the cache. Tests monkeypatch ``_consent_client`` itself
# (same convention as every other client factory here), so the singleton is
# never exercised in the hermetic suite.
_consent_client_singleton: ConsentClient | None = None


def _consent_client(_settings: Settings) -> ConsentClient:
    """The worker's consent-assert client (lazy singleton — see note above)."""
    global _consent_client_singleton
    if _consent_client_singleton is None:
        _consent_client_singleton = build_consent_client()
    return _consent_client_singleton


async def _check_consent(
    settings: Settings,
    *,
    tenant_id: str | None,
    external_patient_id: str | None,
    purpose: str,
    scope: dict[str, Any] | None = None,
    consultation_id: str | None = None,
    tool_name: str | None = None,
) -> ConsentDecision:
    """Evaluate consent for a gated stage, UNAVAILABLE (not a crash) when the
    caller has not threaded identity through yet.

    A missing ``tenant_id``/``external_patient_id`` is a WIRING gap (an
    upstream caller — e.g. the ConsultationLoopWorkflow finalize-child path —
    has not been upgraded to send ``external_patient_id`` on
    :class:`~harness.temporal.models.HarnessDocWorkflowInput`), not a genuine
    consent denial. Both fail closed (R4), but reporting it as ``unavailable``
    keeps a real compliance denial distinguishable from a configuration gap in
    the trajectory and in alerting.
    """
    if not tenant_id or not external_patient_id:
        logger.warning(
            "harness.consent.identity_missing",
            purpose=purpose,
            tenant_id=tenant_id,
            has_external_patient_id=bool(external_patient_id),
        )
        return ConsentDecision(allowed=False, unavailable=True)

    return await _consent_client(settings).check(
        tenant_id=tenant_id,
        external_patient_id=external_patient_id,
        purpose=purpose,
        scope=scope,
        consultation_id=consultation_id,
        tool_name=tool_name,
    )


async def _resolve_mcp_token(settings: Settings, auth_ref: str | None) -> str | None:
    """Resolve an MCP server credential by its ``authRef`` PATH.

    ``auth_ref`` is a PATH — NEVER secret bytes in the DB/policy. Resolution goes
    through the GATEWAY (``GET /internal/harness/mcp-token``), not a harness-side
    Vault client: this design keeps secret material on the
    side of the boundary that already holds a secrets backend. The gateway
    allowlists the ref against registered, ENABLED ``McpServer`` rows, so this is
    not an arbitrary secret-path read.

    Called from INSIDE the activity that performs the MCP call, so the token is an
    activity local: it is handed to :class:`McpToolClient` as the ``Authorization``
    bearer header and then dropped. It is NEVER logged, echoed into a result,
    written to the trajectory, put in a heartbeat, or placed in an activity input —
    Temporal history is durable storage, so a token in an input is a token on disk.

    Returns None when no ``authRef`` is configured, when the gateway declines to
    resolve it, or on any transport failure — the server must then be public /
    in-boundary. A bounded tool call must never take the loop down.
    """
    if not auth_ref:
        return None
    try:
        return await _api_client(settings).resolve_mcp_token(auth_ref)
    except Exception as exc:  # noqa: BLE001 - degrade to unauthenticated, never crash the loop
        # Logs the REF (a path) and the error TYPE only — never the response body,
        # which on some secrets backends echoes fragments of the requested value.
        activity.logger.warning(
            "harness.mcp.token_resolution_failed",
            extra={"auth_ref": auth_ref, "error_type": type(exc).__name__},
        )
        return None


def _effective_mcp_allowlist(
    policy_allowlist: list[str] | None, server_allowlist: list[str] | None
) -> set[str]:
    """The tool allowlist a call must satisfy: ``policy ∩ server`` (deny-all default).

    An MCP server with NO allowlist can call NOTHING (fail-safe empty set); the tenant
    ``policy_allowlist`` (``None`` ⇒ no tenant restriction) narrows the server's set.
    """
    allowed = set(server_allowlist or [])
    if policy_allowlist is None:
        return allowed
    return allowed & set(policy_allowlist)


def _hybrid_retriever(
    settings: Settings,
    credential: ProviderCredential | None = None,
    embeddings_credential: ProviderCredential | None = None,
) -> HybridRetriever:
    """Build the JIT hybrid retriever from the (flag-gated) ``RetrievalConfig``.

    Factored out (like the other client factories) so ``retrieve_context`` builds it
    once and the tests can monkeypatch it with a fake.

    Both backends resolve through the same per-activity gateway pull, and both
    folds are the shared ones in :mod:`harness.core.provider_credentials` so this
    site and the ingest endpoint can never derive a different collection or a
    different embeddings model. They do NOT share a precedence rule:

    * ``vector:qdrant`` — tenant → SYSTEM (the house cascade): the credential,
      the tenant's own cluster URL, and (D-1b) its ``collection`` prefix;
    * ``embeddings:tei-embed`` — the PLATFORM tier only. TASK-991 OD-3 / OD-4
      fix the endpoint and the model for every tenant, so there is no tenant
      lane to widen from; see `resolve_embeddings_credential` for why that
      narrowing is deliberate. The MODEL still has no code default at all:
      `require_embeddings_model` raises `CredentialUnavailable` when the SYSTEM
      row supplied none, and the caller degrades rather than embedding a corpus
      with a model it invented.

    ``None`` or outcome ``ABSENT`` keeps the platform floor and the
    unauthenticated path, which is what local dev Qdrant and the platform's own
    embeddings server need, and is NOT a fallback to env — both env paths are
    closed (`RetrievalConfig.qdrant_api_key` / `embeddings_api_key`). A
    DENIED/UNAVAILABLE credential is rejected by the CALLER before this is
    reached, so a resolve FAULT can never present as "use the platform's".
    """
    rc = apply_vector_credential(settings.retrieval, credential)
    rc = apply_embeddings_credential(rc, embeddings_credential)
    return HybridRetriever(
        embeddings=EmbeddingsClient(
            rc.embeddings_base_url,
            model=require_embeddings_model(rc),
            timeout=rc.embeddings_timeout_s,
            api_key=rc.embeddings_api_key.get_secret_value() if rc.embeddings_api_key else None,
        ),
        sparse=SparseBm25Embedder(),
        store=KnowledgeQdrantStore(
            rc.qdrant_url,
            rc.collection,
            timeout=rc.qdrant_timeout_s,
            api_key=rc.qdrant_api_key.get_secret_value() if rc.qdrant_api_key else None,
        ),
        reranker=RerankerClient(rc.reranker_base_url, timeout=rc.reranker_timeout_s),
        top_k_retrieval=rc.top_k_retrieval,
        top_k_rerank=rc.top_k_rerank,
    )


# ---------------------------------------------------------------------------
# Claim-check helpers — the store/load edge lives HERE in activities
# (side effects belong in activities, never the deterministic workflow body).
# ``_resolve_ref`` dereferences an offloaded field (ALWAYS — even if offload is
# now disabled, an already-offloaded ref must still be readable); ``_offload_text``
# offloads a produced field above the threshold ONLY when the feature is enabled.
# ---------------------------------------------------------------------------


async def _resolve_ref(settings: Settings, inline: str, ref: ClaimCheckRef | None) -> str:
    """Inline-or-ref at an activity's edge: dereference ``ref`` when set, else the inline.

    The BUCKET comes off the recorded ref, never off current config: an
    already-offloaded blob must stay readable after an admin renames or
    re-namespaces the platform bucket. Only the store's endpoint/region follow
    the cascade.
    """
    if ref is None:
        return inline
    store, _ = await open_store(settings.claim_check, ref)
    return await load_blob(ref, store=store)


async def _offload_text(settings: Settings, text: str) -> tuple[str, ClaimCheckRef | None]:
    """Offload a produced field above the threshold (``("", ref)``) when enabled.

    Disabled ⇒ ``(text, None)`` (inline, byte-identical to before offload was introduced). Above the
    threshold the inline is emptied so the blob stays OUT of Temporal history.
    """
    cc = settings.claim_check
    if not cc.enabled:
        return text, None
    snapshot = await _config_snapshot()
    location = resolve_claim_check_location(snapshot, cc)
    return await maybe_offload(
        text,
        store=build_blob_store(cc, location),
        bucket=location.bucket,
        # PLATFORM default from the control plane, env as the bootstrap floor beneath it
        # . A failed read keeps `cc.min_bytes`, so a degraded control plane
        # leaves the offload behaviour byte-identical.
        min_bytes=resolve_min_bytes(snapshot, cc.min_bytes),
    )


async def _resolve_knowledge_chunks(
    settings: Settings, inline: dict[str, str], refs: dict[str, ClaimCheckRef]
) -> dict[str, str]:
    """Merge the inline chunk texts with any offloaded (ref) ones, resolving each ref.

    The store is opened PER REF, not once for the batch: each ref records the backend
    its blob was written to, and a set of chunks can legitimately mix them (an offload
    written before a deploy switched `HARNESS_CLAIM_CHECK_STORE`, say). Opening one
    store for the batch would read some of them from the wrong place.
    """
    if not refs:
        return inline
    out = dict(inline)
    for chunk_id, ref in refs.items():
        store, _ = await open_store(settings.claim_check, ref)
        out[chunk_id] = await load_blob(ref, store=store)
    return out


# ---------------------------------------------------------------------------
# Document-loop activities
# ---------------------------------------------------------------------------


# F-23 — ``ApiServiceError`` (api_client.py) wraps every transport/HTTP failure into
# a single string (``f"apps/api {path} failed: {exc}"``); it does not carry a
# structured status code. httpx's own ``HTTPStatusError`` message embeds the status
# as ``'<code> <reason>'`` (e.g. "Client error '401 Unauthorized' for url ..."), so a
# 401/403 is recognizable by pattern even without a dedicated attribute. Kept
# deliberately narrow (401/403 only) so genuine transport/5xx outages are never
# misclassified as an auth problem.
_POLICY_AUTH_STATUS_RE = re.compile(r"'\s*(401|403)\b")


def _is_policy_auth_failure(exc: Exception) -> bool:
    """True when ``exc`` (an ``ApiServiceError`` from ``fetch_policy``) wraps an
    HTTP 401/403 — i.e. an auth/misconfiguration failure, not a transient outage."""
    return bool(_POLICY_AUTH_STATUS_RE.search(str(exc)))


@activity.defn
async def fetch_policy(payload: FetchPolicyInput) -> HarnessPolicy:
    """Read the effective harness policy for the tenant (live policy injection).

    I/O lives here, never the workflow body. Raises :class:`ApiServiceError` on an
    unreachable endpoint; the workflow catches the resulting ``ActivityError`` and
    degrades to the code defaults (fail-safe — never crash the loop).

    A 401/403 from the gateway (``HarnessServiceTokenGuard`` rejecting a missing/
    wrong ``X-Service-Token`` — almost always ``HARNESS_SERVICE_TOKEN``
    misconfiguration) is reclassified here as a distinct, non-retryable
    ``PolicyAuthError`` with a loud structured log — the workflow's catch is
    UNCHANGED (it still degrades to ``reduced_assurance`` either way); only the
    activity-side error type/log differentiates "misconfigured, should be loud"
    from "transient outage, expected, quiet."
    """
    settings = get_settings()
    started = _now()
    client = _api_client(settings)
    try:
        data = await client.get_policy(payload.tenant_id)
    except ApiServiceError as exc:
        if _is_policy_auth_failure(exc):
            logger.error(
                "harness.policy_auth_failed",
                tenant_id=payload.tenant_id,
                consultation=redact_id(payload.consultation_id),
                error_type=type(exc).__name__,
                hint=(
                    "gateway rejected the policy fetch with 401/403 — "
                    "HARNESS_SERVICE_TOKEN is likely missing or misconfigured "
                    "(HarnessServiceTokenGuard is fail-closed)"
                ),
            )
            raise ApplicationError(
                f"policy fetch auth failure: {exc}",
                type="PolicyAuthError",
                non_retryable=True,
            ) from exc
        raise
    policy = HarnessPolicy.from_api(data)
    # / OD-12 retired the per-agent `harnessOverrides` overlay, so the
    # gateway no longer returns an `overridesSource` provenance block and the
    # consultation id no longer selects anything on this route. What is left is
    # the policy's own version, which is what a trajectory step needs to answer
    # "which policy governed this draft".
    stats: dict[str, Any] = {"version": policy.version}
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_PHASE,
        name="fetch_policy",
        status=STATUS_OK,
        started=started,
        stats=stats,
    )
    await batch.flush()
    return policy


def _has_ontology_code(entity: NEREntity) -> bool:
    """True when a prior carries any ontology code (worth reusing)."""
    return bool(
        entity.umls_cui
        or entity.snomed_code
        or entity.rxnorm_code
        or entity.icd_code
        or entity.loinc_code
    )


async def _load_coded_priors(settings: Settings, payload: ExtractEntitiesInput) -> list[NEREntity]:
    """Read persisted ``NamedEntity`` priors from apps/api; return them ONLY when coded.

    Degrade-safe: any apps/api error yields ``[]`` so the caller falls
    back to the cold NLP extraction (priors are an optimization, never a hard
    dependency). Returns the priors only when at least one carries an ontology code
    — so the reuse is a no-op until the codes are populated, and never
    silently drops coverage to an un-coded snapshot.
    """
    if not (payload.consultation_id and payload.tenant_id):
        return []
    try:
        priors = await _api_client(settings).load_entity_priors(
            payload.consultation_id, tenant_id=payload.tenant_id
        )
    except ApiServiceError:
        return []
    return priors if any(_has_ontology_code(e) for e in priors) else []


#: The routing task key clinical NER selects its model through (platform-only election).
_NER_TASK_KEY = "nlp.ner"


async def _extract_clinical_entities(
    settings: Settings, text: str, *, tenant_id: str, language: str = "en"
) -> list[NEREntity]:
    """Clinical NER over ``text`` on the model the gateway elects for ``nlp.ner``.

    Resolved INSIDE the calling activity, so the workflow schedules nothing new
    (replay-safe). Selection fails CLOSED: a resolve error, or a model without a
    ``sourceUri``, raises and NLP is never called without a model. The row's declared
    ``labelTaxonomy.labels`` ride along for an open-taxonomy extractor (a closed
    checkpoint ignores them) and its ``clinicalTaxonomy`` is forwarded verbatim, as the
    gateway's own clinical NER calls do.
    """
    model = await _api_client(settings).resolve_task_model(_NER_TASK_KEY, tenant_id=tenant_id)
    source_uri = model.get("sourceUri")
    if not isinstance(source_uri, str) or not source_uri:
        raise ValueError(f"{_NER_TASK_KEY!r} resolved to a model with no sourceUri")
    label_taxonomy = model.get("labelTaxonomy")
    raw_labels = label_taxonomy.get("labels") if isinstance(label_taxonomy, dict) else None
    labels = (
        [label for label in raw_labels if isinstance(label, str) and label]
        if isinstance(raw_labels, list)
        else []
    )
    clinical_taxonomy = model.get("clinicalTaxonomy")
    local_path = model.get("localPath")
    try:
        data = await _nlp_client(settings).classify_tokens_raw(
            text,
            tenant_id=tenant_id,
            # NLP keys its model cache on (name, path), and the residency load, the agent
            # NER path and `core.classify` all send the gateway-derived `localPath` as
            # `model_path` — so this call sends it too, or a name-only load would sit beside
            # theirs as a second copy (TASK-1055 D2). Omitted when the row has no published path.
            model_name=source_uri,
            model_path=local_path if isinstance(local_path, str) and local_path else None,
            labels=labels or None,
            clinical_taxonomy=clinical_taxonomy if isinstance(clinical_taxonomy, dict) else None,
            language=language,
        )
    except NlpServiceError as exc:
        status = exc.status_code
        if status is not None and 400 <= status < 500 and status not in (408, 429):
            # Deterministic client error (400 / 413 INPUT_EXCEEDS_WINDOW / 422): a retry
            # re-sends the same text. PHI-free message: status + route only.
            raise ApplicationError(
                f"nlp classify/tokens rejected the request with HTTP {status}",
                type="NlpClientError",
                non_retryable=True,
            ) from exc
        raise
    return NlpClient.entities_from(data)


@activity.defn
async def extract_entities(payload: ExtractEntitiesInput) -> EntitiesResult:
    """Run medical NER over ``text`` via the NLP service.

    NER-priors reuse: on the TRANSCRIPT pass (``reuse_priors``) and
    when the effective ``HarnessPolicy.nerPriorsEnabled`` is on, first try to reuse already-persisted CODED
    ``NamedEntity`` rows as the transcript entities instead of re-running the
    cold NLP extraction — killing the redundant second NER pass. Falls back to the cold
    NLP extraction when the flag is off, the priors are absent/unreachable, or none carry
    an ontology code (so it stays inert until coded entities are actually persisted
    elsewhere, and never regresses). The note-NER calls leave ``reuse_priors`` unset ⇒
    always cold.
    """
    settings = get_settings()
    started = _now()
    batch = _TrajectoryBatch(settings, payload.trajectory)
    # TASK-882: the ``HarnessPolicy.nerPriorsEnabled`` column threaded onto the input is the
    # ONLY source; a null column is the code default (OFF). No env fallback.
    ner_priors_enabled = payload.ner_priors_enabled is True
    if payload.reuse_priors and ner_priors_enabled:
        priors = await _load_coded_priors(settings, payload)
        if priors:
            batch.record(
                step_type=STEP_TOOL_CALL,
                name="nlp.extract_entities",
                status=STATUS_OK,
                started=started,
                stats={"entity_count": len(priors), "reused": True},
            )
            await batch.flush()
            return EntitiesResult(entities=priors, reused=True)
    # Resolve the (possibly offloaded) note/transcript before the cold NER pass.
    text = await _resolve_ref(settings, payload.text, payload.text_ref)
    # A resolve failure propagates: the workflow's existing degrade path (forced review)
    # handles it, and nothing is ever sent to NLP without a model.
    entities = await _extract_clinical_entities(
        settings,
        text,
        tenant_id=_required_tenant(payload.tenant_id, "extract_entities"),
        language=payload.language,
    )
    batch.record(
        step_type=STEP_TOOL_CALL,
        name="nlp.extract_entities",
        status=STATUS_OK,
        started=started,
        stats={"entity_count": len(entities), "reused": False},
    )
    await batch.flush()
    return EntitiesResult(entities=entities)


@activity.defn
async def call_mcp_tool(payload: CallMcpToolInput) -> McpToolCallResult:
    """Call a READ-ONLY MCP tool on a registered external server.

    Enforcement order (security-critical — everything before the network call is
    fail-closed and BLOCKS without any egress):

    0.5. **Consent** (consent-abac Phase 4) — the caller's
       ``(tenant_id, external_patient_id)`` must hold an active
       ``EXTERNAL_TOOL_LOOKUP`` grant. Checked BEFORE the allowlist (a consent
       failure is not a configuration problem). Raises a non-retryable
       ``ApplicationError`` — ``type="ConsentDenied"`` for a genuine denial,
       ``type="ConsentUnavailable"`` for a lookup failure or missing identity
       (R4 — both fail closed, never conflated).
    1. **Allowlist** — the tool MUST be in ``policy_tool_allowlist ∩ server.tool_allowlist``
       (deny-all when the server has no allowlist). A denial raises BEFORE any network
       call (non-retryable); the workflow catches it and degrades (never crashes).
    2. **PHI egress guard** — for a ``phi_boundary="external"`` server the outbound
       ``args`` are screened FAIL-CLOSED; PHI (or a redactor failure) raises
       :class:`PhiEgressBlocked` BEFORE any network call.
    3. **Bounded call** — the credential is resolved from Vault (never logged) and the
       client makes the bounded-timeout/retry tool call. A server/transport/tool error
       records an ``ERROR`` step and returns a DEGRADED result (no raise) so the
       workflow degrades to reduced assurance and never crashes.
    4. **Size cap + claim-check** — a result over ``settings.mcp.max_result_bytes`` is
       offloaded (claim-checked, kept OUT of Temporal history) when claim-check is on,
       else truncated. A ``TOOL_CALL`` trajectory step is emitted (secret-free stats).
    """
    settings = get_settings()
    started = _now()
    batch = _TrajectoryBatch(settings, payload.trajectory)
    server = payload.server
    tool = payload.tool
    step_name = f"mcp.{tool}"

    # (0) Defense-in-depth: a disabled server never calls out (the workflow gates on this
    # too). Recorded SKIPPED + degraded so the caller OR-s it into reduced assurance.
    if not server.enabled:
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_SKIPPED,
            started=started,
            stats={"server": server.name, "tool": tool, "reason": "server_disabled"},
        )
        await batch.flush()
        return McpToolCallResult(
            ok=False, server=server.name, tool=tool, degraded=True, error_code="server_disabled"
        )

    # (0.5) Consent (consent-abac Phase 4) — BEFORE the allowlist, so a
    # consent denial is distinguishable from a configuration/policy denial in the
    # trajectory ("consent becomes step (0.5), before the allowlist,
    # because a consent failure is not a configuration problem"). Both a genuine
    # denial and an UNAVAILABLE lookup (R4) block the call — the trajectory
    # error_code and the raised ApplicationError.type are what stay distinguishable.
    consent = await _check_consent(
        settings,
        tenant_id=payload.tenant_id,
        external_patient_id=payload.external_patient_id,
        purpose="EXTERNAL_TOOL_LOOKUP",
        consultation_id=payload.consultation_id,
        tool_name=tool,
    )
    if not consent.allowed:
        error_code = "consent_unavailable" if consent.unavailable else "consent_denied"
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool},
            error_code=error_code,
        )
        await batch.flush()
        raise ApplicationError(
            f"Consent check failed for MCP tool call: {tool} ({error_code})",
            type="ConsentUnavailable" if consent.unavailable else "ConsentDenied",
            non_retryable=True,
        )

    # (1) Allowlist — BEFORE any network call. Denial raises (non-retryable).
    allowed = _effective_mcp_allowlist(payload.policy_tool_allowlist, server.tool_allowlist)
    if tool not in allowed:
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool},
            error_code="tool_not_allowed",
        )
        await batch.flush()
        raise ApplicationError(
            f"MCP tool not in effective allowlist: {tool}",
            type="McpToolNotAllowed",
            non_retryable=True,
        )

    # (2) PHI egress guard — fail-closed for an external server, BEFORE any network call.
    try:
        ensure_mcp_args_safe(
            payload.args,
            phi_boundary=server.phi_boundary,
            phi_enabled=payload.phi_enabled,
            phi_fail_closed=payload.phi_fail_closed,
            server=f"mcp:{server.name}",
            redactor=_phi_redactor(),
        )
    except PhiEgressBlocked as exc:
        activity.logger.warning(
            "harness.mcp.phi_egress.blocked",
            extra={"server": server.name, "tool": tool, "reason": exc.reason},
        )
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool},
            error_code="phi_egress_blocked",
        )
        await batch.flush()
        raise

    # (2.5) SSRF EGRESS GUARD — `server.base_url` is TENANT-AUTHORED , so it is
    # checked against the platform allow-list AND its resolved address before anything
    # is dialled. Deliberately placed BEFORE the credential resolution below: there is
    # no reason to pull a secret out of Vault for a call that will not be made.
    #
    # Fail-closed: an unresolved allow-list denies. Raises rather than degrading,
    # matching the `tool_not_allowed` policy denial above — a destination the platform
    # forbids is a configuration or abuse signal an operator must see, not a transient
    # fault to be quietly downgraded into reduced assurance.
    allowed_hosts = await _mcp_egress_allowed_hosts()
    egress = await asyncio.to_thread(
        evaluate_egress, server.base_url, allowed_hosts, _mcp_egress_resolver()
    )
    if not egress.allowed:
        # Host + reason only. `base_url` can carry a token in its query string, and the
        # trajectory is persisted and widely readable.
        activity.logger.warning(
            "harness.mcp.egress.blocked",
            extra={
                "server": server.name,
                "tool": tool,
                "host": egress.host,
                "reason": egress.reason,
            },
        )
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool, "host": egress.host},
            error_code="egress_blocked",
        )
        await batch.flush()
        raise ApplicationError(
            f"MCP server host is not permitted by the platform egress policy: "
            f"{egress.host or '(unparsed)'}",
            type="McpEgressBlocked",
            non_retryable=True,
        )

    # (3) Bounded tool call. The gateway-resolved credential is NEVER logged/echoed,
    # and never leaves this activity frame.
    token = await _resolve_mcp_token(settings, server.auth_ref)
    try:
        tool_result = await _mcp_client(settings, allowed_hosts).call_tool(
            base_url=server.base_url, tool=tool, args=payload.args, auth_token=token
        )
    except EgressBlocked as exc:
        # Step (2.5) already vetted this destination, so reaching here means the answer
        # CHANGED between the check and the dial — i.e. an actual DNS rebind, caught by
        # the client's own pre-check or by the transport's per-request check. It must be
        # classified like the step-(2.5) denial, not left to escape as a generic
        # (retryable) failure: retrying a rebind just re-runs the attacker's lookup.
        activity.logger.warning(
            "harness.mcp.egress.blocked_late",
            extra={
                "server": server.name,
                "tool": tool,
                "host": exc.host,
                "reason": exc.reason,
            },
        )
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool, "host": exc.host},
            error_code="egress_blocked",
        )
        await batch.flush()
        raise ApplicationError(
            f"MCP server host became disallowed between validation and connect: "
            f"{exc.host or '(unparsed)'}",
            type="McpEgressBlocked",
            non_retryable=True,
        ) from exc
    except McpClientError as exc:
        error_code = (
            "server_error"
            if exc.is_server_error
            else "timeout"
            if exc.is_timeout
            else "client_error"
        )
        activity.logger.warning(
            "harness.mcp.call_failed",
            extra={
                "server": server.name,
                "tool": tool,
                "error_code": error_code,
                "status": exc.status,
            },
        )
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool},
            error_code=error_code,
        )
        await batch.flush()
        return McpToolCallResult(
            ok=False, server=server.name, tool=tool, degraded=True, error_code=error_code
        )

    # A tool that returned its own error result is a degraded (not fatal) outcome.
    if tool_result.is_error:
        batch.record(
            step_type=STEP_TOOL_CALL,
            name=step_name,
            status=STATUS_ERROR,
            started=started,
            stats={"server": server.name, "tool": tool},
            error_code="tool_error",
        )
        await batch.flush()
        return McpToolCallResult(
            ok=False, server=server.name, tool=tool, degraded=True, error_code="tool_error"
        )

    # (4) Size cap + claim-check. A result over the cap is offloaded (claim-check on) or
    # truncated (claim-check off) so a huge tool payload never bloats Temporal history.
    content = tool_result.content
    result_bytes = len(content.encode("utf-8"))
    cap = settings.mcp.max_result_bytes
    content_ref: ClaimCheckRef | None = None
    truncated = False
    if result_bytes > cap:
        cc = settings.claim_check
        if cc.enabled:
            store, location = await open_store(cc)
            content, content_ref = await maybe_offload(
                content, store=store, bucket=location.bucket, min_bytes=cap
            )
        else:
            content = content.encode("utf-8")[:cap].decode("utf-8", "ignore")
            truncated = True

    batch.record(
        step_type=STEP_TOOL_CALL,
        name=step_name,
        status=STATUS_OK,
        started=started,
        stats={
            "server": server.name,
            "tool": tool,
            "result_bytes": result_bytes,
            "offloaded": content_ref is not None,
            "truncated": truncated,
        },
        payload_ref=content_ref.model_dump() if content_ref is not None else None,
    )
    await batch.flush()
    return McpToolCallResult(
        ok=True,
        server=server.name,
        tool=tool,
        content=content,
        content_ref=content_ref,
        truncated=truncated,
    )


@activity.defn
async def persist_entities(payload: PersistEntitiesInput) -> PersistEntitiesResponse:
    """Persist extracted NamedEntity rows via the apps/api internal endpoint."""
    settings = get_settings()
    started = _now()
    result = await _api_client(settings).persist_entities(
        payload.consultation_id,
        tenant_id=payload.tenant_id,
        context_item_id=payload.context_item_id,
        entities=payload.entities,
        user_id=payload.user_id,
        # NOT ``_idempotency_key()`` — see ``_entities_idempotency_key``. This
        # callback is duplicated by a second workflow EXECUTION, not just by an
        # activity retry.
        idempotency_key=_entities_idempotency_key(payload.consultation_id, payload.entities),
    )
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_TOOL_CALL,
        name="persist_entities",
        status=STATUS_OK,
        started=started,
        stats={"saved_count": result.saved_count},
    )
    await batch.flush()
    return result


@activity.defn
async def assemble_prompt(payload: AssembleInput) -> AssembleResponse:
    """Resolve the prompt tier + assemble the Text payload via apps/api."""
    settings = get_settings()
    started = _now()
    resp = await _api_client(settings).assemble(
        payload.consultation_id,
        tenant_id=payload.tenant_id,
        user_id=payload.user_id,
        template=payload.template,
        dna_style_id=payload.dna_style_id,
        conversation_language=payload.conversation_language,
        note_plan_id=payload.note_plan_id,
    )
    # Offload the (large) assembled prompts so they don't enter Temporal
    # history; ``generate`` resolves them inline-or-ref. Below the threshold they stay
    # inline (refs None) and the response is unchanged.
    user_inline, user_ref = await _offload_text(settings, resp.user_prompt)
    sys_inline, sys_ref = await _offload_text(settings, resp.system_prompt)
    out = resp
    if user_ref is not None or sys_ref is not None:
        out = resp.model_copy(
            update={
                "user_prompt": user_inline,
                "user_prompt_ref": user_ref,
                "system_prompt": sys_inline,
                "system_prompt_ref": sys_ref,
            }
        )
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_TOOL_CALL,
        name="assemble_prompt",
        status=STATUS_OK,
        started=started,
        stats={"resolved_from": resp.resolved_from, "prompt_version": resp.prompt_version},
    )
    await batch.flush()
    return out


@activity.defn
async def generate(payload: GenerateInput) -> TextGenerationResult:
    """Generate the SOAP draft synchronously via the Text service."""
    settings = get_settings()
    started = _now()
    hp = payload.hyperparameters or {}

    # TASK-1169 AC-3 — the resolve-time empty chain: the policy read answered no model because the
    # tenant's switch left the platform default out. Sending no provider would let TEXT pick its
    # own platform default, which is exactly what the switch forbids; fail by name instead, and
    # non-retryably (a retry reads the same snapshot).
    fallback_block = read_text_fallback({"textFallback": payload.text_fallback})
    if fallback_block.platform_defaults_off and payload.provider is None:
        raise _platform_defaults_off(payload.tenant_id, non_retryable=True)

    # Resolve the (possibly offloaded) prompts inline-or-ref, then fold in the
    # RAG StrictCitations block (moved here from the workflow so the workflow can thread
    # the small prompt REF instead of the concatenated blob). TASK-1035: the FULLY-assembled
    # prompt goes to `apps/text` verbatim — text pseudonymizes for a cloud provider and fails
    # closed, so the harness Presidio pass that used to screen it here is retired.
    user_prompt = await _resolve_ref(settings, payload.prompt, payload.prompt_ref)
    # assemble in a stable prefix ordering (invariant
    # template+transcript prefix, then the RAG StrictCitations block) so the
    # engine prefix-cache is reused across regen iterations. Byte-identical to
    # the prior inline concatenation → command-neutral for Temporal replay.
    # on a regen iteration the prior iteration's failed-sensor critique
    # is appended as a trailing corrective suffix (None on the first iteration /
    # when regenFeedbackEnabled is off ⇒ byte-identical to before).
    # when segment citation refs are supplied, fold a PHI-safe
    # ``[[seg:<id>]]`` StrictCitations block after the RAG block (empty/absent
    # ⇒ byte-identical to before; additive-optional ⇒ replay-safe).
    segment_block = build_segment_citations_block(payload.segment_citations)
    user_prompt = assemble_generation_prompt(
        user_prompt,
        payload.prompt_block,
        payload.regen_feedback,
        segment_block=segment_block or None,
    )
    if payload.system_prompt_ref is not None:
        system_prompt_in: str | None = await _resolve_ref(
            settings, payload.system_prompt or "", payload.system_prompt_ref
        )
    else:
        system_prompt_in = payload.system_prompt

    # TASK-1181 - the platform note output language, read once for every attempt.
    platform_default = resolve_platform_output_language(await _config_snapshot())

    # TASK-876 — the run-effective candidates: the snapshotted primary, then the gateway-resolved
    # fallback chain (empty unless the tenant's EFFECTIVE `autoSwitch` is on — the gateway already
    # funding-gated that, so nothing here re-derives it). The SAME walker `core.agent` uses.
    # (`fallback_block` is read above, before the prompts.)
    # TASK-959 §6.2 — the tier rides along so a FAILED candidate's step can name who funded the
    # attempt. DERIVED by the gateway per candidate; the snapshotted primary carries none on
    # this lane, and an underived tier stays absent rather than being guessed.
    #
    # TASK-1035 §5.0 — the fourth element is the candidate's `deploymentKind`, the ONLY source of
    # its `provider_locality` stamp. The snapshotted primary is resolved by provider NAME (the
    # policy overlay) and carries none, so it sends no stamp and `apps/text` decides (fail-closed
    # cloud, engine-served ⇒ local).
    #
    # TASK-1150 — when the block declares the primary and it names this call, the primary is no
    # longer anonymous: its own funding, locality and connection apply.
    primary_candidate = declared_primary(fallback_block, payload.provider, payload.model)
    attempts: list[tuple[str | None, str | None, str | None, str | None]] = [
        (
            payload.provider,
            payload.model,
            primary_candidate.funding_tier if primary_candidate else None,
            primary_candidate.deployment_kind if primary_candidate else None,
        )
    ]
    attempts.extend(
        (
            wire_provider(candidate.provider),
            candidate.model,
            candidate.funding_tier,
            candidate.deployment_kind,
        )
        for candidate in chain_candidates(fallback_block)
    )
    # TASK-1150 — per index, parallel to `attempts`: what each candidate adds to the call. `None` for
    # a primary the block does not declare, which `TextClient` resolves by provider name.
    attempt_candidates = [primary_candidate, *chain_candidates(fallback_block)]
    retry_config = retry_config_wire(fallback_block)
    walk_started = monotonic()
    # The whole walk shares ONE activity budget: a candidate started too late times the activity
    # out mid-call and Temporal re-runs it FROM THE PRIMARY, re-billing a generation that already
    # completed. Never start one whose per-call timeout cannot fit in what is left.
    budget = ActivityBudget.for_activity(settings.text_timeout_s)
    # The run-record keys of this note's ONE call (the single section group of a one-call note),
    # on the step that served and on every candidate that lost — ids and numbers only.
    call_record: dict[str, Any] = {
        "activity_kind": ACTIVITY_NOTE_SECTION_GROUP,
        "call_index": 1,
        "call_count": 1,
    }
    if isinstance(hp.get("max_tokens"), int) and not isinstance(hp.get("max_tokens"), bool):
        call_record["max_tokens"] = hp["max_tokens"]

    prompt = user_prompt
    system_prompt = system_prompt_in
    result = None
    last_exc: TextServiceError | None = None
    exhausted = False
    failed_attempts: list[FailedAttempt] = []
    for index, (
        attempt_provider,
        attempt_model,
        attempt_funding_tier,
        attempt_deployment_kind,
    ) in enumerate(attempts):
        if index > 0 and not (
            budget.allows_another() and chain_budget_allows(fallback_block, started_at=walk_started)
        ):
            activity.logger.warning(
                "harness.text_fallback.budget_exhausted",
                extra={"provider": attempt_provider, "remaining_s": budget.remaining_seconds},
            )
            exhausted = True
            break

        # F-19 — measure the prompt ACTUALLY dispatched (assembled user prompt incl.
        # the RAG / segment-citation / regen-feedback blocks, plus the system
        # prompt). Observation ONLY: clinical content is never compacted or
        # truncated to fit a budget, so an oversized prompt is made LOUD instead.
        # Emitted before the call so a prompt that then blows the context window is
        # still visible in the logs.
        prompt_chars = len(prompt) + len(system_prompt or "")
        prompt_tokens_est = prompt_chars // 4
        if prompt_chars > settings.prompt_size_warn_chars:
            activity.logger.warning(
                "harness.prompt_size_warn",
                extra={
                    "prompt_chars": prompt_chars,
                    "prompt_tokens_est": prompt_tokens_est,
                    "threshold_chars": settings.prompt_size_warn_chars,
                    "provider": attempt_provider,
                    "model": attempt_model,
                },
            )

        attempt_started_at = _now()
        attempt_started = perf_counter()
        try:
            result = await _text_client(settings).generate(
                tenant_id=_required_tenant(payload.tenant_id, "generate"),
                prompt=prompt,
                system_prompt=system_prompt,
                provider=attempt_provider,
                model=attempt_model,
                temperature=hp.get("temperature"),
                max_tokens=hp.get("max_tokens"),
                top_p=hp.get("top_p"),
                response_format=payload.response_format,
                provider_locality=provider_locality(attempt_provider, attempt_deployment_kind),
                **_candidate_call_fields(attempt_candidates[index], retry_config),
                # TASK-1181 - both workflow call sites of this activity are note drafts, so every
                # attempt (fallbacks included) asks apps/text to enforce the output language.
                output_language={"tag": platform_default.tag, "enforce": True},
                # A deterministic key (workflow_run:activity_id, stable across
                # worker-crash re-delivery) so Text dedups a replayed generate — the durable half
                # of the fix on top of the in-process retry narrowing. A FALLBACK attempt is a
                # DIFFERENT generation inside the same activity, so it takes its own suffix —
                # sharing the key would make Text replay the primary`s (failed) result.
                idempotency_key=(
                    _idempotency_key() if index == 0 else _idempotency_key(f"fallback:{index}")
                ),
            )
            break
        except TextServiceError as exc:
            last_exc = exc
            # §6.2 Gap A — the leg that lost still burned platform CPU calling the provider.
            failed_attempts.append(
                FailedAttempt(
                    attempt_started_at,
                    {
                        **failed_attempt_stats(
                            provider=attempt_provider,
                            model=attempt_model,
                            funding_tier=attempt_funding_tier,
                            total_ms=round((perf_counter() - attempt_started) * 1000.0),
                        ),
                        **call_record,
                    },
                )
            )
            if index + 1 < len(attempts):
                activity.logger.warning(
                    "harness.text_fallback.switching",
                    extra={"from_provider": attempt_provider, "attempt": index},
                )

    if result is None:
        # Every candidate lost, so there is no LLM_CALL step to hang them off — but the CPU was
        # spent all the same. Flushed BEFORE the raise, and `flush` never raises, so the
        # Text-failure invariant (no draft, the workflow fails) is exactly as it was.
        await _flush_failed_attempts(settings, payload.trajectory, failed_attempts)
        if exhausted:
            # The budget ran out before another candidate could be STARTED. Failing NON-RETRYABLY
            # is the durable-lane equivalent of `core.agent`'s DEGRADED: a retryable failure is
            # exactly what makes Temporal re-run this activity from the primary and re-bill a
            # generation that already completed. The Text-failure invariant is unchanged — no
            # draft is persisted.
            raise ApplicationError(
                f"text generate exhausted the activity budget after {len(attempts)} resolved "
                f"candidate(s): {last_exc}",
                type="TextBudgetExhausted",
                non_retryable=True,
            )
        assert last_exc is not None  # noqa: S101 — every exit above sets it or returns a result
        # ``after_send`` means the request reached Text and the model MAY have
        # generated — a dropped-read transport loss OR the governor's per-call timeout
        # firing mid-request (both closed in ``text_client``). Re-running the activity
        # (Temporal ``_GENERATE_RETRY``) would re-invoke the model (double spend + divergent
        # draft), so mark it non-retryable — the Text-failure invariant still fails the
        # workflow without a draft. A PRE-send failure propagates unchanged (retryable: the
        # model never ran).
        #
        # Belt-and-braces with the idempotency key above: a genuine worker CRASH mid-activity
        # (no exception to catch) that makes Temporal re-deliver the activity now re-POSTs the
        # SAME ``Idempotency-Key``, so Text returns the first generation instead of re-billing.
        # The one residual (documented, accepted): an Text 5xx / LM-Studio
        # ``terminated`` 400 arriving AFTER the model ran but BEFORE the response was cached —
        # the governor retries it and there is no cached result to replay.
        #
        # Judged on the LAST error of the walk: a fallback that also lost its response after
        # sending is the same double-spend hazard as a primary that did.
        if fallback_block.platform_defaults_off:
            # TASK-1169 AC-2 — the walk ran out and the platform default was never in it: name
            # that cause, with the retryability the generic path below would have used.
            raise _platform_defaults_off(
                payload.tenant_id, non_retryable=last_exc.after_send
            ) from last_exc
        if last_exc.after_send:
            raise ApplicationError(
                str(last_exc), type="TextResponseLost", non_retryable=True
            ) from last_exc
        raise last_exc

    # OD-9 — what was SENT for the call that served, recorded fire-and-forget at the gateway; it
    # never fails or delays this activity. This is the durable draft generation, so `finalize`.
    composed_prompt_recorder.record_composed_prompt(
        tenant_id=payload.tenant_id,
        consultation_id=payload.trajectory.consultation_id if payload.trajectory else None,
        phase="finalize",
        provider=result.provider or attempt_provider or "",
        egress=result.egress,
        system=system_prompt,
        user=prompt,
    )

    # Offload the generated note so the (large) content stays OUT of Temporal
    # history; on offload the inline ``content`` is emptied and the workflow threads
    # ``content_ref`` to the consumers (note-NER / sensors / persist) that resolve it.
    content_inline, content_ref = await _offload_text(settings, result.content)
    out = (
        result
        if content_ref is None
        else result.model_copy(update={"content": content_inline, "content_ref": content_ref})
    )

    # LLM_CALL step embeds the ``stats`` verbatim;
    # a bounded-regen generation bumps ``harness_regen_total``. When Text returned
    # non-empty reasoning, emit a stats-only THINKING step (payloadRef stays null until
    # a capture-payload policy flag is on — which it is not yet).
    # F-19 / F-35 — the backend's generation stats VERBATIM (so any cache
    # counters it reports — ``cached_tokens``, ``prompt_cache_*``, whatever sits
    # in ``engine_native`` — reach the trajectory rollups untouched) plus the
    # locally measured prompt size. A legacy Text response with no ``stats`` still
    # gets the size fields.
    llm_stats: dict[str, Any] = dict(result.stats or {})
    llm_stats["prompt_chars"] = prompt_chars
    llm_stats["prompt_tokens_est"] = prompt_tokens_est
    # The gateway's usage-ledger emission hook (co-emitted on
    # trajectory persistence) needs `provider`/`model` on every LLM_CALL step to
    # attribute cost. AD-1 GenerationStats normally carries both
    # (``stats.provider``/``stats.model``), but a legacy Text response with no
    # ``stats`` block (cache hit) would otherwise omit them even though
    # ``TextGenerationResult`` itself always carries them at the top level.
    # Backfill only when the stats block didn't already say one — never
    # overwrite a value Text actually reported.
    if not llm_stats.get("provider") and result.provider:
        llm_stats["provider"] = result.provider
    if not llm_stats.get("model") and result.model:
        llm_stats["model"] = result.model
    # TASK-957 F-6 / TASK-959 §10.2 — the counts AD-1 `GenerationStats` cannot express
    # (cache read/write, reasoning) plus the timing and byte counts, from the `usage_detail`
    # block Text returns on the SAME response. The mapper zeroed all three because nothing ever
    # put them on the step; copied only when present, so an absent count stays absent.
    llm_stats.update(usage_detail_counters(result.usage_detail))
    # TASK-1150 AC-28 — a task default that served says so; anything else stays unstamped.
    served = attempt_candidates[index]
    llm_stats.update(served_leg(served.kind if served is not None else None))
    # TASK-1035 §5.0 — Text's egress report (locality, detected-label counts, redacted /
    # restored counts), COUNTS only; absent when Text sent none.
    egress = egress_counts(result.egress)
    if egress is not None:
        llm_stats["egress"] = egress
    # TASK-1050 (README §9.8.2) — the guardrail evaluations of this call, for gap detection.
    if result.guardrail_evaluation_ids:
        llm_stats["guardrail_evaluation_ids"] = list(result.guardrail_evaluation_ids)
    llm_stats.update(call_record)
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_LLM_CALL,
        name="generate",
        status=STATUS_OK,
        started=started,
        stats=llm_stats,
    )
    record_failed_attempts(batch, failed_attempts)
    reasoning = _reasoning_tokens(result.stats)
    if reasoning > 0:
        batch.record(
            step_type=STEP_THINKING,
            name="reasoning",
            status=STATUS_OK,
            started=started,
            stats={"reasoning_tokens": reasoning},
            offset=1,
        )
    if payload.trajectory is not None and payload.trajectory.is_regen:
        inc_regen()
    await batch.flush()
    return out


def note_call_llm_stats(result: TextGenerationResult) -> dict[str, Any]:
    """The billable stats block of one plan call — exactly what ``generate`` puts on its step."""
    stats: dict[str, Any] = dict(result.stats or {})
    if not stats.get("provider") and result.provider:
        stats["provider"] = result.provider
    if not stats.get("model") and result.model:
        stats["model"] = result.model
    stats.update(usage_detail_counters(result.usage_detail))
    egress = egress_counts(result.egress)
    if egress is not None:
        stats["egress"] = egress
    # TASK-1050 (README §9.8.2) — the guardrail evaluations of this call, for gap detection.
    if result.guardrail_evaluation_ids:
        stats["guardrail_evaluation_ids"] = list(result.guardrail_evaluation_ids)
    return stats


def record_note_plan_steps(
    batch: _TrajectoryBatch,
    plan: NotePlanV1,
    records: Sequence[NoteCallRecord],
    *,
    provider: str | None,
    model: str | None,
    extra_stats: dict[str, Any] | None = None,
) -> None:
    """One ``LLM_CALL`` step per plan call / repair / failure, at the executor's pinned offsets.

    Every step carries the run-record keys (``activity_kind``, ``plan_id``, ``call_index`` …) so
    the gateway writes one ``AiActivityRun`` per call; ids and numbers only, never note text. A
    fallback candidate that lost before another served (``record.failed_legs``) takes a failed
    slot like a call that failed outright. A failure past the stride is dropped with a warning
    rather than allowed to collide with the next activity's seq base.
    """
    failed = 0

    def _failed_step(
        run_stats: dict[str, Any],
        started: datetime,
        ended: datetime | None,
        attempt: PlanAttempt | None,
        *,
        result_stats: dict[str, Any] | None = None,
        error_code: str | None = None,
    ) -> None:
        nonlocal failed
        failed_offset = failed_step_offset(failed)
        failed += 1
        if failed_offset is None:
            activity.logger.warning(
                "harness.note_plan.failed_steps_truncated", extra={"plan_id": plan.plan_id}
            )
            return
        ended = ended or _now()
        batch.record(
            step_type=STEP_LLM_CALL,
            name="generate",
            status=STATUS_ERROR,
            started=started,
            ended=ended,
            stats={
                **failed_attempt_stats(
                    provider=attempt.provider if attempt else provider,
                    model=attempt.model if attempt else model,
                    funding_tier=attempt.funding_tier if attempt else None,
                    total_ms=max(0, round((ended - started).total_seconds() * 1000)),
                ),
                **(result_stats or {}),
                **run_stats,
            },
            error_code=error_code,
            offset=failed_offset,
        )

    for record in records:
        request = record.request
        run_stats = {**call_run_stats(plan, request), **(extra_stats or {})}
        for leg in record.failed_legs:
            if isinstance(leg, FailedLeg):
                _failed_step(run_stats, leg.started_at, leg.ended_at, leg.attempt)
        # An answer the output budget cut off: billed tokens, never merged.
        for cut in record.truncated:
            cut_attempt = (
                cut.result.attempt if isinstance(cut.result.attempt, PlanAttempt) else None
            )
            _failed_step(
                {**call_run_stats(plan, cut.request), **(extra_stats or {})},
                cut.started_at,
                cut.ended_at,
                cut_attempt,
                result_stats=cut.result.stats,
                error_code="output_truncated",
            )
        if record.result is not None:
            offset = (
                REPAIR_STEP_OFFSET
                if request.kind == "repair"
                else call_step_offset((request.call_index or 1) - 1)
            )
            batch.record(
                step_type=STEP_LLM_CALL,
                name="generate",
                status=STATUS_OK,
                started=record.started_at,
                ended=record.ended_at,
                stats={**record.result.stats, **run_stats},
                offset=offset,
            )
            continue
        if isinstance(record.error, NoteOutputTruncated):
            continue  # its cut-off answers were recorded above
        attempt = record.attempt if isinstance(record.attempt, PlanAttempt) else None
        _failed_step(run_stats, record.started_at, record.ended_at, attempt)


def _assert_plan_belongs(plan: NotePlanV1, ref: NotePlanRef, tenant_id: str) -> None:
    """A plan served for another tenant, consultation or id is never executed (non-retryable)."""
    if (
        plan.tenant_id != tenant_id
        or plan.consultation_id != ref.consultation_id
        or plan.plan_id != ref.plan_id
    ):
        raise ApplicationError(
            "the note plan served does not belong to this run",
            type="NotePlanMismatch",
            non_retryable=True,
        )


@activity.defn
async def execute_note_plan(payload: ExecuteNotePlanInput) -> ExecuteNotePlanResult:
    """Execute the composed NotePlan in place of the single assembled ``generate`` call.

    Fetches the plan apps/api composed, runs its calls in parallel on the PLAN's model through
    the same Text call ``generate`` uses (same tenant header, locality stamp, per-call
    idempotency key), merges the sections in template order, checks coverage and repairs the gap
    sections once. The merged note travels on as an ordinary generation (offloaded like
    ``generate``'s), so every downstream activity is unchanged.
    """
    settings = get_settings()
    tenant_id = _required_tenant(payload.tenant_id, "execute_note_plan")
    ref = payload.note_plan_ref
    envelope = await _api_client(settings).get_note_plan(
        ref.consultation_id, ref.plan_id, tenant_id=tenant_id
    )
    plan = envelope.plan
    _assert_plan_belongs(plan, ref, tenant_id)
    provider = wire_provider(plan.model.provider)
    model = plan.model.wire_model_id
    if not provider or not model:
        raise ApplicationError(
            "the note plan names no provider/model", type="NotePlanInvalid", non_retryable=True
        )
    hp = payload.hyperparameters or {}
    prefix = render_user_prefix(plan)
    feedback = ""
    if payload.regen_feedback is not None:
        feedback = render_regen_feedback_block(payload.regen_feedback)
        if feedback:
            prefix = f"{prefix}\n\n{feedback}"
    # TASK-1079 N2-C — a regenerate is compared with the previous version; a retry the safety
    # sensors asked to CHANGE the note is not (restoring what they flagged would undo the fix).
    previous_sections = (
        envelope.previous_sections if payload.vary_sampling and not feedback else None
    )
    budget = ActivityBudget.for_activity(settings.text_timeout_s)
    # The plan's own model first, then the run's fallback candidates. The plan was budgeted against
    # its model, so another model joins only when its declared context covers that budget.
    fallback_block = read_text_fallback({"textFallback": payload.text_fallback})
    primary_candidate = declared_primary(fallback_block, provider, model)
    attempts = plan_attempts(
        plan,
        PlanAttempt(
            provider=provider,
            model=model,
            funding_tier=primary_candidate.funding_tier if primary_candidate else None,
            deployment_kind=primary_candidate.deployment_kind if primary_candidate else None,
            provider_override=primary_candidate.provider_override if primary_candidate else None,
        ),
        chain_candidates(fallback_block),
    )
    retry_config = retry_config_wire(fallback_block)

    reasoning = await effective_reasoning(hp.get("reasoning"))
    # TASK-1181 - the platform note output language, read once for every call of the plan.
    platform_default = resolve_platform_output_language(await _config_snapshot())
    # TASK-1078 — a superseding run (regenerate / re-finalise) samples at no less than the platform
    # floor, so a deterministic model can write a different note; a first run is unchanged.
    temperature = (
        await regenerate_temperature(hp.get("temperature"))
        if payload.vary_sampling
        else hp.get("temperature")
    )
    # TASK-1079 N2-A — and at no more than the platform top-p ceiling (off by default).
    top_p = await regenerate_top_p(hp.get("top_p")) if payload.vary_sampling else hp.get("top_p")

    async def _generate(
        request: NoteCallRequest, attempt: PlanAttempt, index: int
    ) -> NoteCallResult:
        # TASK-1079 N2-C — the repair puts back what a call lost: the assembled sampling.
        varied = request.kind == "call"
        result = await _text_client(settings).generate(
            tenant_id=tenant_id,
            prompt=request.user,
            system_prompt=request.system,
            system_governance=request.system_governance,
            provider=attempt.provider,
            model=attempt.model,
            temperature=temperature if varied else hp.get("temperature"),
            max_tokens=request.max_tokens,
            top_p=top_p if varied else hp.get("top_p"),
            response_format=request.response_format,
            provider_locality=provider_locality(attempt.provider, attempt.deployment_kind),
            # Stable across a retry of THIS activity, distinct per call: a re-run returns the
            # calls that already completed from Text's cache instead of re-billing them. A
            # fallback is a DIFFERENT generation and takes its own suffix (as in `generate`).
            # The one retry of a cut-off call is a different generation (more room): its own key,
            # or Text's cache would answer it with the cut-off one.
            idempotency_key=_idempotency_key(
                f"note-plan:{request.call_id}"
                + (f":retry:{request.retry}" if request.retry else "")
                + (f":fallback:{index}" if index else "")
            ),
            # A candidate on another account carries its own credential; the plan's
            # own attempt carries none (`TextClient` then resolves by provider name, as before).
            provider_override=attempt.provider_override,
            retry_config=retry_config,
            # A posture the assembled hyperparameters carry; absent ⇒ the platform default
            # (TASK-1069: reasoning OFF unless the platform raised it).
            reasoning=reasoning,
            # TASK-1181 - every section and repair call writes note text; no judge, premise or
            # classifier call goes through this callback.
            output_language={"tag": platform_default.tag, "enforce": True},
        )
        composed_prompt_recorder.record_composed_prompt(
            tenant_id=tenant_id,
            consultation_id=ref.consultation_id,
            phase="finalize",
            provider=result.provider or attempt.provider,
            egress=result.egress,
            system=request.system,
            user=request.user,
        )
        return NoteCallResult(
            content=result.content,
            stats=note_call_llm_stats(result),
            provider=result.provider,
            model=result.model,
            usage=result.usage,
            stop_reason=stop_reason_of(result),
        )

    batch = _TrajectoryBatch(settings, payload.trajectory)
    try:
        # TASK-1069 P-11 — at most `notePlan.parallel.maxConcurrentNotes` notes per worker; the
        # wait is bounded by what this activity can still afford (then the note starts anyway).
        async with note_admission(
            await note_admission_limit(), wait_timeout_s=budget.admission_wait_seconds
        ):
            execution = await execute_plan(
                plan,
                system=plan.system,
                user_prefix=prefix,
                generate=walk_attempts(
                    attempts,
                    _generate,
                    allows_another=budget.allows_another,
                    chain_allows=lambda started: chain_budget_allows(
                        fallback_block, started_at=started
                    ),
                ),
                preserved_sections=envelope.preserved_sections,
                allow_repair=budget.allows_another,
                remaining_seconds=lambda: budget.remaining_seconds,
                # TASK-1049 F9 — one lead call fills guardrail's window cache for the shared prefix.
                prime_shared_prefix=True,
                previous_sections=previous_sections,
            )
    except NotePlanCallFailed as exc:
        # TASK-1068 — the cause of each failed call; the raised ApplicationError names ids only.
        for fields in failed_call_log_fields(exc.records):
            logger.warning(
                "harness.note_plan.call_failed",
                tenant_id=payload.tenant_id,
                consultation_id=ref.consultation_id,
                plan_id=plan.plan_id,
                **fields,
            )
        record_note_plan_steps(batch, plan, exc.records, provider=provider, model=model)
        await batch.flush()
        errors = [r.error for r in exc.records if r.error is not None]
        if any(isinstance(e, TextGuardrailBlocked) for e in errors):
            # TASK-1050 — a guardrail refusal comes back the same on a retry (this workflow has no
            # hold; the interpreter's `core.agent` finalizer does): fail it by name, once.
            raise ApplicationError(str(exc), type="GuardrailBlocked", non_retryable=True) from exc
        # A note cut off by its output budget (after its one retry) or with no section written
        # would come back the same on a retry: fail the note, never store it.
        if isinstance(exc, NotePlanEmptyNote):
            raise ApplicationError(str(exc), type="NotePlanEmptyNote", non_retryable=True) from exc
        if exc.truncated_only:
            raise ApplicationError(
                str(exc), type="NoteOutputTruncated", non_retryable=True
            ) from exc
        lost = any(isinstance(e, TextServiceError) and e.after_send for e in errors)
        if fallback_block.platform_defaults_off:
            # TASK-1169 AC-4 — provider failures only (the outcomes above keep precedence).
            raise _platform_defaults_off(payload.tenant_id, non_retryable=lost) from exc
        if lost:
            # Same rule as `generate`: a call that may have run must not be re-issued by a retry.
            raise ApplicationError(str(exc), type="TextResponseLost", non_retryable=True) from exc
        raise ApplicationError(str(exc), type="NotePlanCallFailed") from exc
    except ValueError as exc:
        raise ApplicationError(str(exc), type="NotePlanInvalid", non_retryable=True) from exc

    record_note_plan_steps(batch, plan, execution.records, provider=provider, model=model)
    if execution.failed_section_keys:
        # TASK-1069 P-5 — a partial note: the failed groups' sections went to review as gaps.
        for fields in failed_call_log_fields(execution.records):
            logger.warning(
                "harness.note_plan.partial_note",
                tenant_id=payload.tenant_id,
                consultation_id=ref.consultation_id,
                plan_id=plan.plan_id,
                failed_section_count=len(execution.failed_section_keys),
                **fields,
            )
    if execution.repair_skipped is not None:
        # Never silent: the gaps go to review, and the run record says the repair did not run.
        activity.logger.warning(
            "harness.note_plan.repair_skipped",
            extra={
                "plan_id": plan.plan_id,
                "reason": execution.repair_skipped,
                "gap_count": len(execution.coverage.gaps),
            },
        )
    if payload.trajectory is not None and payload.trajectory.is_regen:
        inc_regen()
    await batch.flush()

    served = next((r.result for r in execution.records if r.result is not None), None)
    usage = summed_usage(execution.records)
    content_inline, content_ref = await _offload_text(settings, execution.document["case_note"])
    generation = TextGenerationResult(
        content=content_inline,
        content_ref=content_ref,
        model=(served.model if served else "") or model,
        provider=(served.provider if served else "") or provider,
        usage=usage,
        stats={"usage": usage},
    )
    return ExecuteNotePlanResult(
        generation=generation,
        coverage=execution.coverage.to_wire(),
        note_run_stats=note_run_stats(plan, execution),
        output_language_status=aggregate_output_language_status(
            output_language_status_of(r.result.stats)
            for r in execution.records
            if r.result is not None
        ),
    )


@activity.defn
async def retrieve_context(payload: RetrieveContextInput) -> RetrievedContext:
    """JIT hybrid retrieval for the generation prompt (flag-gated, degrade-safe).

    Off by default (``HARNESS_RETRIEVAL_ENABLED``) -> returns an empty context with no
    backend calls. When enabled, builds the query from the extracted entities and runs
    the dense+sparse -> RRF -> rerank pipeline (tenant + APPROVED scoped). Any backend
    outage degrades to an empty context (``degraded=True``); it never raises into the
    durable loop. Returns the reranked chunks + the ready-to-append StrictCitations block.

    CONSENT (consent-abac Phase 4): a HISTORY_RETRIEVAL grant is
    required before the retriever runs. Unlike ``call_mcp_tool``, a denial here
    does NOT raise — it follows this activity's existing degrade-to-empty
    contract (a missing/denied grant behaves like a retrieval backend outage:
    ``degraded=True``, no chunks, generation proceeds without institutional
    context). The trajectory ``error_code`` (``consent_denied`` /
    ``consent_unavailable``) is what stays distinguishable (R4).
    """
    settings = get_settings()
    started = _now()
    batch = _TrajectoryBatch(settings, payload.trajectory)
    # the policy override (when non-null) wins over the env
    # kill-switch; None falls through to ``HARNESS_RETRIEVAL_ENABLED``.
    retrieval_enabled = _resolve_flag(
        payload.retrieval_enabled, env_default=settings.retrieval.enabled
    )
    if not retrieval_enabled:
        batch.record(
            step_type=STEP_RETRIEVAL,
            name="retrieve_context",
            status=STATUS_SKIPPED,
            started=started,
            stats={"enabled": False, "chunk_count": 0},
        )
        await batch.flush()
        return RetrievedContext()

    consent = await _check_consent(
        settings,
        tenant_id=payload.tenant_id,
        external_patient_id=payload.external_patient_id,
        purpose="HISTORY_RETRIEVAL",
        consultation_id=payload.consultation_id,
    )
    if not consent.allowed:
        error_code = "consent_unavailable" if consent.unavailable else "consent_denied"
        batch.record(
            step_type=STEP_RETRIEVAL,
            name="retrieve_context",
            status=STATUS_ERROR,
            started=started,
            stats={"enabled": True, "chunk_count": 0},
            error_code=error_code,
        )
        await batch.flush()
        return RetrievedContext(degraded=True)

    # Resolve the retrieval credentials from the BYO plane, INSIDE this activity,
    # and discard them when the retriever is done: Temporal history is durable, so
    # they never travel on an input, a result or a heartbeat.
    #
    # A DENIED (tenant veto) or UNAVAILABLE (gateway fault) credential degrades
    # this activity exactly like a retrieval-backend outage — empty context,
    # `degraded=True`, generation proceeds flagged — and NEVER falls back to an
    # env key. `ABSENT` is not a failure: it is the unauthenticated in-boundary
    # Qdrant that local dev and a keyless cluster both run.
    qdrant_credential = await _resolve_provider_credential(
        settings, "vector", VECTOR_CONNECTION_PROVIDER, payload.tenant_id
    )
    # The embeddings endpoint/key/model fail closed the same way, but they do NOT
    # resolve the same way. A separate resolve from the Qdrant one because they
    # are two different connections — and because since TASK-991 OD-3 / OD-4 the
    # embeddings one has no tenant tier at all: `resolve_embeddings_credential`
    # reads the SYSTEM `embeddings:tei-embed` row and nothing else, so the model
    # and the endpoint are the platform's for every tenant. That is an
    # owner-approved narrowing of the tenant-first rule, documented there; the
    # Qdrant resolve above is unchanged and still cascades tenant → SYSTEM.
    embeddings_credential = await resolve_embeddings_credential(
        lambda service, provider: _resolve_provider_credential(
            settings, service, provider, payload.tenant_id
        )
    )
    unusable = next((c for c in (qdrant_credential, embeddings_credential) if not c.usable), None)
    if unusable is not None:
        activity.logger.warning(
            "harness.retrieval.credential_unavailable",
            extra={"outcome": unusable.outcome.value, "reason": unusable.reason},
        )
        batch.record(
            step_type=STEP_RETRIEVAL,
            name="retrieve_context",
            status=STATUS_ERROR,
            started=started,
            stats={"enabled": True, "chunk_count": 0},
            error_code=f"credential_{unusable.outcome.value}",
        )
        await batch.flush()
        return RetrievedContext(degraded=True)

    # D-1c — the embeddings MODEL has no code default, so "no tier supplied one"
    # is a real state and it must degrade exactly like an unusable credential
    # does above, not escape as an activity failure and retry-storm.
    # TASK-1150 — a tenant's own cluster URL is judged now, not only when it was saved.
    try:
        await assert_vector_egress(qdrant_credential)
    except CredentialUnavailable as exc:
        activity.logger.warning(
            "harness.retrieval.vector_egress_refused", extra={"cause": str(exc)}
        )
        batch.record(
            step_type=STEP_RETRIEVAL,
            name="retrieve_context",
            status=STATUS_ERROR,
            started=started,
            stats={"enabled": True, "chunk_count": 0},
            error_code="vector_egress_refused",
        )
        await batch.flush()
        return RetrievedContext(degraded=True)
    try:
        retriever = _hybrid_retriever(settings, qdrant_credential, embeddings_credential)
    except CredentialUnavailable as exc:
        activity.logger.warning(
            "harness.retrieval.embeddings_model_unresolved", extra={"cause": str(exc)}
        )
        batch.record(
            step_type=STEP_RETRIEVAL,
            name="retrieve_context",
            status=STATUS_ERROR,
            started=started,
            stats={"enabled": True, "chunk_count": 0},
            error_code="embeddings_model_unresolved",
        )
        await batch.flush()
        return RetrievedContext(degraded=True)

    query = build_query(payload.entities)
    result = await retriever.retrieve(query=query, tenant_id=payload.tenant_id)
    # Build the StrictCitations block from the FULL chunk text FIRST (it needs the text),
    # THEN offload each chunk's text so the reranked chunk texts don't enter
    # Temporal history; the inferential citation-verify pass resolves them inline-or-ref.
    prompt_block = build_strict_citations_block(result.chunks)
    chunks = []
    for chunk in result.chunks:
        inline, ref = await _offload_text(settings, chunk.text)
        chunks.append(
            chunk.model_copy(update={"text": inline, "text_ref": ref}) if ref is not None else chunk
        )
    batch.record(
        step_type=STEP_RETRIEVAL,
        name="retrieve_context",
        status=STATUS_OK,
        started=started,
        stats={"enabled": True, "chunk_count": len(chunks), "degraded": result.degraded},
    )
    await batch.flush()
    return RetrievedContext(chunks=chunks, degraded=result.degraded, prompt_block=prompt_block)


def _stt_batch_job_output(
    resp: SttBatchJobResponse, *, timed_out: bool = False
) -> DispatchBatchTranscriptionOutput:
    return DispatchBatchTranscriptionOutput(
        job_id=resp.job_id,
        status=resp.status,
        progress=resp.progress,
        error_message=resp.error_message,
        error_code=resp.error_code,
        timed_out=timed_out,
    )


# Non-terminal `TranscriptionJobStatus` values (mirrors
# `packages/domains/src/enums/generated/TranscriptionJobStatus.ts`; QUEUED/PROCESSING
# keep polling, COMPLETED/FAILED/CANCELLED/DEAD are terminal). Duplicated here rather
# than shared cross-language — see "cross-language enum drift"
# risk note, same posture already accepted for `ModelTaskType`/`LanguageModeKind`.
_STT_JOB_NON_TERMINAL_STATUSES = frozenset({"QUEUED", "PROCESSING"})


@activity.defn
async def dispatch_batch_transcription(
    payload: DispatchBatchTranscriptionInput,
) -> DispatchBatchTranscriptionOutput:
    """the batch-transcription activity a speech-to-text ``core.agent`` node runs.

    Given the SPEECH_TO_TEXT agent the node names and a batch job's audio
    reference, this is the ONE place harness dispatches STT batch work (apps/api
    resolves the agent into the job's ``ResolvedAsrSpec`` — TASK-1006 retired the
    ``AsrPipeline`` id this used to carry): it calls apps/api's
    `POST /internal/harness/stt/batch-jobs`, which itself calls the EXACT SAME
    `TranscriptionJobService.createBatchJob` + `TranscriptionRealtimeService.
    dispatchDramatiqJob` calls `TranscriptionJobController`'s own batch handlers
    already make — no duplicate job-processing logic in harness, and no per-frame
    audio or per-node execution inside this (or any) Temporal workflow.

    Idempotent / retriable: apps/api itself dedups on (`consultation_id`, the
    resolved agent version) for a non-terminal job, so a Temporal retry of this ENTIRE
    activity (worker crash, network blip) re-POSTs safely and gets back the
    already-dispatched job rather than a duplicate. The poll loop is real wall-clock
    `asyncio.sleep` (never Temporal's own clock — this is I/O, not workflow code) and
    is bounded by `payload.poll_timeout_seconds`; hitting the ceiling returns
    `timed_out=True` on the LAST-OBSERVED (non-terminal) status rather than raising —
    the job keeps running on apps/api/apps/stt, so a timeout here is "poll again
    later", not "the job failed."
    """
    settings = get_settings()
    client = _api_client(settings)

    try:
        created = await client.create_stt_batch_job(
            tenant_id=payload.tenant_id,
            agent_slug=payload.agent_slug,
            audio_uri=payload.audio_uri,
            consultation_id=payload.consultation_id,
            media_id=payload.media_id,
            language=payload.language,
        )
    except ApiServiceError as exc:
        raise ApplicationError(
            f"dispatch_batch_transcription: create failed: {exc}", type="SttBatchDispatchFailed"
        ) from exc

    if created.status not in _STT_JOB_NON_TERMINAL_STATUSES:
        return _stt_batch_job_output(created)

    deadline = asyncio.get_running_loop().time() + payload.poll_timeout_seconds
    latest = created
    while latest.status in _STT_JOB_NON_TERMINAL_STATUSES:
        if asyncio.get_running_loop().time() >= deadline:
            return _stt_batch_job_output(latest, timed_out=True)
        await asyncio.sleep(payload.poll_interval_seconds)
        try:
            latest = await client.get_stt_batch_job_status(
                created.job_id, tenant_id=payload.tenant_id
            )
        except ApiServiceError as exc:
            raise ApplicationError(
                f"dispatch_batch_transcription: poll failed: {exc}", type="SttBatchPollFailed"
            ) from exc

    return _stt_batch_job_output(latest)


#: Delta-lane framing size for synthesised audio. A WIRE detail, not a tunable policy — the same
#: category as lane A's `RUN_EVENT_STREAM_MAX_LEN`, and deliberately not a settings field: nothing
#: about a tenant, a provider or a deployment changes what a sensible SSE frame is. 32 KiB of
#: s16le mono at 24 kHz is ~0.7 s of speech, which is small enough that a listener hears the first
#: frame promptly and large enough that a minute of audio is ~60 frames rather than thousands.
_AUDIO_DELTA_FRAME_BYTES = 32 * 1024


@activity.defn
async def dispatch_speech_synthesis(payload: SpeechSynthesisInput) -> SpeechSynthesisResult:
    """lane B step 5 — the TTS palette's synthesis-trigger activity.

    The exact counterpart of :func:`dispatch_batch_transcription`, and built the same way for the
    same reason: apps/api owns the tenant → SYSTEM resolution (routing chains, allowed providers,
    BYO credentials, voice bindings, the character quota and the usage row), harness owns only
    "synthesise THIS text in THAT voice". No second TTS resolution path, no vendor credential in
    a Temporal worker, and no per-frame audio inside a workflow.

    Idempotent by CONSTRUCTION rather than by bookkeeping: synthesis creates no job row, and the
    artifact the caller writes is keyed by the sha256 of the audio, so a retried attempt
    overwrites the identical object at the identical key.

    Returns the audio FRAMED for the delta lane. Framing here rather than in the node keeps the
    node free of wire concerns, and keeps the one place that knows how big an audio frame should
    be next to the one place that knows the artifact is bytes.
    """
    settings = get_settings()
    client = _api_client(settings)

    try:
        response = await client.synthesize_speech(
            tenant_id=payload.tenant_id,
            text=payload.text,
            voice=payload.voice,
            audio_format=payload.audio_format,
            speed=payload.speed,
            language=payload.language,
        )
    except ApiServiceError as exc:
        raise ApplicationError(
            f"dispatch_speech_synthesis: synthesize failed: {exc}", type="TtsSynthesizeFailed"
        ) from exc

    try:
        audio = base64.b64decode(response.audio_base64, validate=True)
    except ValueError as exc:  # `binascii.Error` is a ValueError subclass
        # A body that does not decode is a CONTRACT failure, not silence to pass downstream.
        raise ApplicationError(
            f"dispatch_speech_synthesis: response audio is not valid base64: {exc}",
            type="TtsSynthesizeFailed",
        ) from exc

    frames = [
        audio[offset : offset + _AUDIO_DELTA_FRAME_BYTES]
        for offset in range(0, len(audio), _AUDIO_DELTA_FRAME_BYTES)
    ]
    return SpeechSynthesisResult(
        chunks=frames,
        content_type=response.content_type,
        provider=response.provider,
        characters=response.characters,
    )


@activity.defn
async def run_sensors(payload: RunSensorsInput) -> SensorRunOutput:
    """Build the SensorContext + provenance and run all computational sensors.

    ``payload.thresholds`` is the policy-driven (per-tenant) :class:`SensorThresholds`;
    ``None`` falls back to the PLATFORM default the control plane resolves, and to the
    sensors' own env values beneath that (see :func:`_platform_thresholds`).
    """
    # Resolve the (possibly offloaded) note + transcript inline-or-ref.
    settings = get_settings()
    started = _now()
    note_text = await _resolve_ref(settings, payload.note_text, payload.note_text_ref)
    transcript_text = await _resolve_ref(
        settings, payload.transcript_text, payload.transcript_text_ref
    )
    output = run_computational_sensors(
        note_text=note_text,
        transcript_text=transcript_text,
        note_entities=payload.note_entities,
        transcript_entities=payload.transcript_entities,
        response_format=payload.response_format,
        transcript_context_item_id=payload.transcript_context_item_id,
        retrieved_chunk_ids=payload.retrieved_chunk_ids,
        allowed_segment_ids=payload.allowed_segment_ids,
        thresholds=await _platform_thresholds(payload.thresholds),
    )
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_SENSOR,
        name="run_sensors",
        status=STATUS_OK,
        started=started,
        stats={"sensor_count": len(output.results), "scores": output.scores},
    )
    await batch.flush()
    return output


def _groundedness_decision(result: SensorResult) -> dict[str, Any]:
    """Map the groundedness result to its guardrail-decision entry (regen-fixable)."""
    if result.degraded:
        return {"decision": "DEGRADED", "degraded": True, "reason": result.details.get("reason")}
    details = result.details
    return {
        # Severity class this sensor's failure maps to in the aggregator; the FINAL
        # gate verdict still depends on the regen budget.
        "decision": "PASS" if result.passed else "REGEN",
        "passed": result.passed,
        "score": round(result.score, 6),
        "ragTriadScore": details.get("rag_triad_score"),
        "ragTriad": details.get("rag_triad"),
        "sections": list(details.get("sections", [])),
        "ungrounded": list(details.get("ungrounded", [])),
        # TASK-1107 lane E2 — statements the judge's answer held no verdict for (cut off).
        "undetermined": list(details.get("undetermined", [])),
        "claimsFlagged": list(result.claims_flagged),
    }


def _citation_verify_decision(result: SensorResult) -> dict[str, Any]:
    """Map the citation-verify result to its guardrail-decision entry (regen-fixable).

    On degrade (judge unavailable) it surfaces an ``"unverified"`` badge so the UI
    can flag that the StrictCitations could not be checked this run.
    """
    if result.degraded:
        return {
            "decision": "DEGRADED",
            "degraded": True,
            "badge": "unverified",
            "reason": result.details.get("reason"),
        }
    details = result.details
    return {
        "decision": "PASS" if result.passed else "REGEN",
        "passed": result.passed,
        "score": round(result.score, 6),
        "total": details.get("total", 0),
        "supported": details.get("supported", 0),
        "unverified": list(details.get("unverified", [])),
        "sections": list(details.get("sections", [])),
        "claimsFlagged": list(result.claims_flagged),
    }


def _atomic_fact_decision(result: SensorResult) -> dict[str, Any]:
    """Map the atomic-fact result to its guardrail-decision entry (regen-fixable).

    The DETERMINISTIC reference-free groundedness gate; on degrade
    (self-hosted NLI unavailable) it degrades so an unverifiable pass never auto-PASSes.
    """
    if result.degraded:
        return {"decision": "DEGRADED", "degraded": True, "reason": result.details.get("reason")}
    details = result.details
    return {
        "decision": "PASS" if result.passed else "REGEN",
        "passed": result.passed,
        "score": round(result.score, 6),
        "total": details.get("total", 0),
        "grounded": details.get("grounded", 0),
        "ungrounded": list(details.get("ungrounded", [])),
        "claimsFlagged": list(result.claims_flagged),
    }


def _safety_decision(result: SensorResult) -> dict[str, Any]:
    """Map the safety result to its guardrail-decision entry (highest-harm FLAG)."""
    if result.degraded:
        return {"decision": "DEGRADED", "degraded": True, "reason": result.details.get("reason")}
    details = result.details
    return {
        "decision": "PASS" if result.passed else "FLAG",
        "passed": result.passed,
        "score": round(result.score, 6),
        "unsafe": bool(details.get("unsafe", False)),
        "flaggedDimensions": list(details.get("flagged_dimensions", [])),
        "dimensions": dict(details.get("dimensions", {})),
        "model": details.get("model"),
    }


# Heartbeat cadence for the long inferential pass. The workflow sets
# ``heartbeat_timeout=60s`` on ``run_inferential_sensors``; a beat well inside that window
# lets Temporal detect a dead worker / hung attempt promptly (~60s) instead of waiting out
# the 900s ``start_to_close``. 15s gives ample margin under the 60s cap.
_HEARTBEAT_INTERVAL_S = 15.0


async def _heartbeat_periodically() -> None:
    """Emit an ``activity.heartbeat()`` immediately, then every ``_HEARTBEAT_INTERVAL_S``.

    Runs as a background task for the lifetime of ``run_inferential_sensors`` so a hung
    judge/guardian pass (or a dead worker) is surfaced to Temporal via the heartbeat
    timeout. Cancelled in the activity's ``finally`` once the pass returns.
    """
    while True:
        activity.heartbeat()
        await asyncio.sleep(_HEARTBEAT_INTERVAL_S)


def _assemble_inferential_output(
    results: list[SensorResult], verdict_cache: dict[str, bool] | None = None
) -> InferentialRunOutput:
    """Fold the inferential sensor results into the activity's typed output.

    ``verdict_cache`` is the content-addressed per-claim verdict map this pass
    saw + populated; it is echoed on the output so the workflow can thread it into the next
    regen pass. On a degrade it is the unchanged inbound cache (nothing new was judged).
    """
    by_name = {r.name: r for r in results}
    guardrail_decisions: dict[str, Any] = {}
    rag_triad_score: float | None = None

    grounded = by_name.get(GROUNDEDNESS_NAME)
    if grounded is not None:
        guardrail_decisions[GROUNDEDNESS_NAME] = _groundedness_decision(grounded)
        if not grounded.degraded:
            rag_triad_score = grounded.details.get("rag_triad_score")

    safety = by_name.get(SAFETY_NAME)
    if safety is not None:
        guardrail_decisions[SAFETY_NAME] = _safety_decision(safety)

    citation_verify = by_name.get(CITATION_VERIFY_NAME)
    if citation_verify is not None:
        guardrail_decisions[CITATION_VERIFY_NAME] = _citation_verify_decision(citation_verify)

    atomic_fact = by_name.get(ATOMIC_FACT_NAME)
    if atomic_fact is not None:
        guardrail_decisions[ATOMIC_FACT_NAME] = _atomic_fact_decision(atomic_fact)

    return InferentialRunOutput(
        results=results,
        guardrail_decisions=guardrail_decisions,
        rag_triad_score=rag_triad_score,
        degraded=any(r.degraded for r in results),
        verdict_cache=dict(verdict_cache or {}),
    )


async def _sensor_note_plan(
    settings: Settings, payload: RunInferentialSensorsInput
) -> NotePlanV1 | None:
    """The NotePlan the judged note was written from, or ``None`` (best-effort).

    Absent pointer or tenant, an unreachable gateway, or a plan that is not this run's ⇒
    ``None`` and the transcript stays the premise: a lost plan reduces the premise back to what
    it was, it never fails the assurance pass. The plan carries PHI, so nothing of it is logged.
    """
    ref = payload.note_plan_ref
    if ref is None or not payload.tenant_id:
        return None
    try:
        envelope = await _api_client(settings).get_note_plan(
            ref.consultation_id, ref.plan_id, tenant_id=payload.tenant_id
        )
        _assert_plan_belongs(envelope.plan, ref, payload.tenant_id)
    except Exception as exc:  # noqa: BLE001 — premise widening is best-effort, never fatal
        activity.logger.warning(
            "harness.groundedness.plan_premise_unavailable",
            extra={"plan_id": ref.plan_id, "error_type": type(exc).__name__},
        )
        return None
    return envelope.plan


def _build_assurance_publisher(
    settings: Settings,
    payload: RunInferentialSensorsInput,
    claims: list[dict[str, Any]],
    headings: Sequence[tuple[str, str]] | None = None,
) -> ClaimVerdictCallback | None:
    """Build the per-claim live publisher, or ``None`` when not streaming.

    Returns a best-effort ``on_claim`` callback only when
    the optimistic ASSURANCE pass asked for ``live_assurance`` AND the routing ids are
    present. It reuses the short-timeout, fire-and-forget progress client and swallows
    every error — the live feed can never degrade the durable assurance pass. ``total``
    mirrors the sensor's emission contract (one event per non-empty-text claim) so the
    UI sees a stable N-of-M counter.

    TASK-1107 lane E2: each event carries a ``label`` — the statement's template section and its
    ordinal within it ("Plan · statement 2"). The feed's contract is NO PHI, so the label is
    built from configuration (the template heading) only, never from the note's text.
    """
    if not (payload.live_assurance and payload.consultation_id and payload.tenant_id):
        return None

    consultation_id = payload.consultation_id
    tenant_id = payload.tenant_id
    job_id = payload.job_id
    # TASK-1107 OD-4: the sensor judges the note's statements, so the counter counts those.
    total = sum(1 for c in claims if str(c.get("text") or "").strip())
    ordinals = itertools.count(1)
    labels = statement_feed_labels(claims, headings=headings)

    async def _publish(claim_ref: str, supported: bool | None) -> None:
        verdict = "undetermined" if supported is None else "grounded" if supported else "ungrounded"
        try:
            await _progress_api_client(settings).report_assurance_event(
                consultation_id,
                tenant_id=tenant_id,
                claim_id=claim_ref,
                sensor=GROUNDEDNESS_NAME,
                verdict=verdict,
                label=labels.get(claim_ref),
                ordinal=next(ordinals),
                total=total,
                job_id=job_id,
                # Per-claim key (activity run/id + claim) so a re-run of this
                # inferential activity dedups each claim event rather than double-posting.
                idempotency_key=_idempotency_key(claim_ref),
            )
        except Exception as exc:  # noqa: BLE001 — live feed is fire-and-forget
            activity.logger.warning(
                "harness.assurance_event.failed",
                extra={
                    "consultation_id": consultation_id,
                    "claim_id": claim_ref,
                    "error": str(exc),
                },
            )

    return _publish


async def _run_atomic_fact_sensor(
    settings: Settings, ctx: SensorContext, threshold: float
) -> SensorResult:
    """Run the DETERMINISTIC reference-free atomic-fact verifier, degrading on any failure.

    Builds the self-hosted NLI entailer and runs the verifier over the
    (already PHI-redacted) ``ctx``. Any entailer BUILD failure degrades here (the sensor's
    own ``arun`` already degrades on a RUNTIME entailer error) — so an unverifiable
    atomic-fact pass is never a silent auto-PASS (fail-safe), and never raises into the
    inferential pass.
    """
    try:
        # Resolve the weight path inside the ACTIVITY (never
        # the workflow: no determinism impact, `workflows.py` untouched). The
        # control plane wins; env is the fallback, so behaviour is unchanged
        # until the effective-config `modelWeights` key appears. TASK-1188 P2-OD-6: only the
        # published models-bucket path is read; nothing is downloaded here, and a named weight
        # missing from the mount raises into the degrade below with its reason.
        from harness.models.source_resolver import resolve_atomic_fact_model_path

        model_path = await resolve_atomic_fact_model_path(
            getattr(settings, "effective_config_client", None),
            env_path=settings.atomic_fact_model_path,
        )
        # Call the incumbent single-arg form unless the control plane actually
        # supplied a path, so existing one-arg test doubles keep working and the
        # no-registry path is byte-for-byte the original call.
        entailer = (
            _atomic_fact_entailer(settings)
            if model_path is None
            else _atomic_fact_entailer(settings, model_path)
        )
    except Exception as exc:  # noqa: BLE001 — un-buildable NLI degrades, never raises
        return degraded_result(ATOMIC_FACT_NAME, f"atomic-fact NLI unavailable: {exc}")
    return await AtomicFactSensor(entailer, threshold=threshold).arun(ctx)


async def _config_snapshot() -> Any | None:
    """The process-wide control-plane snapshot, or `None` when it cannot be read.

    Never raises: every consumer of this treats `None` as "keep the bootstrap value", so
    a config read can never fail an activity that would otherwise have succeeded.
    """
    try:
        return await get_effective_config_client().get()
    except Exception as exc:  # noqa: BLE001 — a config read must never fail a pass
        activity.logger.warning(
            "harness.effective_config.unavailable",
            extra={"error": str(exc), "error_type": type(exc).__name__},
        )
        return None


async def _platform_thresholds(policy: SensorThresholds | None) -> SensorThresholds:
    """The thresholds this run gates on: policy (tenant) then control plane then env.

    `policy` is the PUSH lane — `HarnessPolicy` resolved per tenant by apps/api and
    snapshotted onto the activity input at workflow start. When it is set, the tenant has
    an opinion and it wins outright; the control plane is not consulted (owner decision
    D-1: anything that varies BY TENANT travels PUSH, and PULL carries only the one
    platform value).

    When it is absent, the PLATFORM default comes from the control plane, with the
    service's own env values as the bootstrap floor beneath it. Every failure degrades to
    that floor — `resolve_sensor_thresholds` refuses an unresolved or out-of-contract
    value rather than substituting one, so a degraded control plane leaves every clinical
    gate exactly where it was.

    Safe to call from an ACTIVITY (network I/O); never from a workflow body.
    """
    if policy is not None:
        return policy
    return resolve_sensor_thresholds(await _config_snapshot(), SensorThresholds())


async def _already(result: SensorResult) -> SensorResult:
    """Wrap an already-decided result so it can join the ``asyncio.gather`` fan-out."""
    return result


@activity.defn
async def run_inferential_sensors(payload: RunInferentialSensorsInput) -> InferentialRunOutput:
    """Run the costly inferential sensors (groundedness + safety) once, concurrently.

    Builds the calibrated judge + the Granite Guardian client a single time and fans
    them out via ``asyncio.gather`` (model calls live here, never in the workflow).
    Backend failures degrade rather than raise into the durable loop: each sensor
    self-degrades on a runtime backend outage, and an un-buildable judge degrades the
    whole pass. Returns the raw results + a guardrailDecisions map + ragTriadScore.
    """
    settings = get_settings()
    started = _now()
    batch = _TrajectoryBatch(settings, payload.trajectory)
    judge_config = get_runtime_judge_config()
    # the judge SELECTION (provider + model) is DB-driven: it comes from
    # the SYSTEM ``harness.judge`` policy, snapshotted onto the input at workflow
    # start. Env (``HARNESS_JUDGE_*``) supplies only the CONNECTION config
    # (base_url/api_key/tuning), never the selection. A missing selection FAILS
    # CLOSED below (the pass degrades) — it never falls back to an env-selected
    # judge, so an unverifiable note can never silently auto-PASS.
    judge_provider = payload.judge_provider
    judge_model = payload.judge_model

    async def _emit(out: InferentialRunOutput) -> InferentialRunOutput:
        # GUARDRAIL step for the (once-per-loop) inferential pass; degrade is carried in
        # stats (the pass returns an output on every path — it never raises into the loop).
        batch.record(
            step_type=STEP_GUARDRAIL,
            name="run_inferential_sensors",
            status=STATUS_OK,
            started=started,
            stats={"degraded": out.degraded, "rag_triad_score": out.rag_triad_score},
        )
        await batch.flush()
        return out

    # Seed the per-claim verdict cache from earlier passes (the L2 carrier).
    # The sensors reuse a cached verdict for an unchanged claim and re-judge only cache-missing
    # ones; we echo the (now-populated) cache on the output so the workflow threads it forward.
    # On any early degrade below, the unchanged inbound cache is returned (nothing was judged).
    verdict_cache: dict[str, bool] = dict(payload.prior_verdicts)

    # Enforce the fail-closed PHI egress guard before any cloud judge/Granite
    # call — redact the Granite-screened note (safety provider) and the judge premise
    # (transcript + per-claim hypotheses/evidence + knowledge chunks, judge provider).
    # A judge whose candidate is `local` is an identity no-op. A fail-closed block degrades
    # the whole inferential pass (reduced assurance) rather than raising into the loop —
    # the inferential degrade contract — so an unverifiable note never auto-PASSes.
    # Resolve the (possibly offloaded) note / transcript / chunk texts
    # inline-or-ref BEFORE the PHI-egress redaction + sensor pass.
    note_text_in = await _resolve_ref(settings, payload.note_text, payload.note_text_ref)
    transcript_text_in = await _resolve_ref(
        settings, payload.transcript_text, payload.transcript_text_ref
    )
    knowledge_chunks_in = await _resolve_knowledge_chunks(
        settings, payload.knowledge_chunks, payload.knowledge_chunks_ref
    )
    # TASK-1107 lane E2 — the groundedness premise is what the note was written FROM: the
    # NotePlan's source blocks (results, uploaded audio, ledger, earlier encounters, kept
    # clinician sections), fetched here by its PHI-free pointer so no new PHI crosses workflow
    # history. No usable plan ⇒ the transcript, as before.
    sensor_plan = await _sensor_note_plan(settings, payload)
    plan_premise = judge_premise(sensor_plan) if sensor_plan is not None else ""
    premise_in = plan_premise if plan_premise.strip() else transcript_text_in
    plan_headings = (
        [(h.key, h.title) for h in sensor_plan.headings] if sensor_plan is not None else None
    )

    # fail closed when the SYSTEM harness.judge selection is absent. The
    # judge is required for BOTH judge sensors (groundedness + citation-verify), so a
    # missing selection degrades the whole judge-dependent pass (mirrors the existing
    # un-buildable-judge degrade) rather than silently using an env-selected judge.
    # Checked BEFORE the egress guard because that guard's cloud-redaction decision is
    # keyed on the effective (policy) judge provider.
    if not judge_provider or not judge_model:
        reason = "inferential judge unavailable: no SYSTEM harness.judge selection (fail-closed)"
        activity.logger.warning(
            "harness.judge.no_policy_selection",
            extra={"stage": "inferential", "reason": reason},
        )
        degraded = [
            degraded_result(GROUNDEDNESS_NAME, reason),
            degraded_result(CITATION_VERIFY_NAME, reason),
        ]
        if payload.safety_enabled:
            degraded.append(degraded_result(SAFETY_NAME, reason))
        return await _emit(_assemble_inferential_output(degraded, verdict_cache))

    try:
        redactor = _phi_redactor()
        note_text, transcript_text, citations_map, knowledge_chunks = (
            ensure_inferential_egress_safe(
                note_text=note_text_in,
                transcript_text=transcript_text_in,
                citations_map=payload.citations_map,
                knowledge_chunks=knowledge_chunks_in,
                judge_provider=judge_provider,
                # TASK-1188 J2 — the judge candidate's own locality (policy snapshot); absent
                # ⇒ cloud, so the premise is pseudonymized unless the gateway said `local`.
                judge_locality=payload.judge_locality,
                # `None` = NO EGRESS TARGET, so the note passes through UNREDACTED. On a
                # PHI boundary that literal has to be earned, not assumed, and the reason
                # is stronger than "guardrail owns its own posture": the outbound screen
                # never leaves the trust boundary AT ALL. `POST /guardrail/screen/outbound`
                # composes exactly one executor — the self-hosted `apps/nlp` peer, whose
                # `/guard/classify` runs local weights — and guardrail performs NO PHI
                # redaction of the screened text, so "guardrail would protect it" is not a
                # fallback that exists. Guardrail's cloud-capable client (`TextJudgeClient`
                # → `apps/text` → BYO vendors) is reachable only from `/medical/validate`,
                # which harness never calls.
                #
                # That is a property of OTHER services, so it is pinned by tests rather
                # than by this comment:
                #   * guardrail/tests/test_task799_outbound_screen_boundary.py — the screen
                #     binds only the nlp peer at `settings.nlp_url`, never a provider-
                #     derived endpoint, and never a cloud-capable client;
                #   * TestRunInferentialSensorsPhiEgress in this activity's own suite — the
                #     screen client IS the guardrail peer, and the note never reaches the
                #     (possibly cloud) judge.
                # If any of those fail, THIS argument is what must change.
                #
                # The `judge_*` gating below is unchanged, because the judge client does
                # post to its selected provider directly from this process — which is also
                # why TASK-1035 keeps this Presidio screen: the judge never goes through the
                # `apps/text` `/generate` pipeline that now redacts every other LLM call.
                safety_provider=None,
                phi_enabled=payload.phi_enabled,
                phi_fail_closed=payload.phi_fail_closed,
                redactor=redactor,
            )
        )
        # TASK-1107 OD-4 — groundedness judges the NOTE's statements, which makes them
        # judge-bound. The note above is cleared for the in-boundary safety peer only, so the
        # statements are built from it here and gated on the JUDGE's transport, exactly like
        # the claim texts of `citations_map` (identity on a local judge). Lane E2: the plan's
        # source-block premise rides the same judge-transport gate.
        _, groundedness_premise, statement_map, _ = ensure_inferential_egress_safe(
            note_text="",
            transcript_text=premise_in,
            citations_map={"claims": build_statement_claims(note_text_in, headings=plan_headings)},
            knowledge_chunks={},
            judge_provider=judge_provider,
            judge_locality=payload.judge_locality,
            safety_provider=None,
            phi_enabled=payload.phi_enabled,
            phi_fail_closed=payload.phi_fail_closed,
            redactor=redactor,
        )
        statement_claims: list[dict[str, Any]] = list(statement_map.get("claims") or [])
    except PhiEgressBlocked as exc:
        activity.logger.warning(
            "harness.phi_egress.blocked",
            extra={"provider": exc.provider, "reason": exc.reason, "stage": "inferential"},
        )
        reason = f"phi egress blocked for cloud provider {exc.provider!r}: {exc.reason}"
        degraded = [
            degraded_result(GROUNDEDNESS_NAME, reason),
            degraded_result(CITATION_VERIFY_NAME, reason),
        ]
        if payload.safety_enabled:
            degraded.append(degraded_result(SAFETY_NAME, reason))
        return await _emit(_assemble_inferential_output(degraded, verdict_cache))

    ctx = SensorContext(
        note_text=note_text,
        transcript_text=transcript_text,
        citations_map=citations_map,
        knowledge_chunks=knowledge_chunks,
    )
    # Only groundedness reads the widened premise; every other sensor keeps the transcript.
    groundedness_ctx = ctx.model_copy(update={"transcript_text": groundedness_premise})

    # Heartbeat for the whole pass (the costly, many-call part) so a
    # hung attempt / dead worker is detected at heartbeat_timeout (60s) instead of the
    # 900s start_to_close. Cancelled in ``finally`` once the pass returns either way.
    heartbeat = asyncio.create_task(_heartbeat_periodically())
    try:
        try:
            # Resolve the judge's BYO credential from the gateway INSIDE this
            # activity, use it to build the client, and let it fall out of scope.
            # It never reaches an activity input, result or heartbeat — Temporal
            # history is durable storage.
            #
            # DENIED / UNAVAILABLE raise `CredentialUnavailable` into the SAME
            # `except` that already degrades an un-buildable judge, so an
            # unresolvable credential degrades the judge-dependent sensors rather
            # than falling back to an env key (there is none left to fall back
            # to). `ABSENT` proceeds unauthenticated — correct for a local
            # OpenAI-compatible endpoint, and still fail-closed for Azure, whose
            # `build_judge_client` refuses to construct without a key.
            judge_credential = await _resolve_provider_credential(
                settings,
                "llm",
                connection_provider_for_judge(judge_provider),
                payload.tenant_id,
            )
            judge_credential.raise_if_unusable(
                service="llm", provider=connection_provider_for_judge(judge_provider)
            )
            # TASK-968 — the judge's reasoning posture is PLATFORM configuration
            # (`harness.judge.reasoningMode` / `.reasoningEffort`), not an env var. It
            # travels the same pull route as the sensor thresholds below and degrades the
            # same way: an unreachable control plane keeps the in-code floor, which is off.
            judge = _build_runtime_judge(
                provider=judge_provider,
                model=judge_model,
                credential=judge_credential,
                reasoning=resolve_judge_reasoning(await _config_snapshot()),
            )
            attribute_judge(
                judge,
                _judge_attribution(payload.tenant_id, judge_credential, payload.judge_locality),
            )
        except Exception as exc:  # noqa: BLE001 — un-buildable judge degrades, never raises
            reason = f"inferential judge unavailable: {exc}"
            degraded = [
                degraded_result(GROUNDEDNESS_NAME, reason),
                degraded_result(CITATION_VERIFY_NAME, reason),
            ]
            # A disabled safety guard contributes no safety result at all.
            if payload.safety_enabled:
                degraded.append(degraded_result(SAFETY_NAME, reason))
            return await _emit(_assemble_inferential_output(degraded, verdict_cache))

        # The inferential input carries no policy thresholds of its own (the groundedness
        # one arrives as its own field), so this is the platform-default lookup.
        thresholds = await _platform_thresholds(None)
        # The groundedness pass threshold is policy-driven; the safety screen
        # is skipped entirely when the policy disables the safety guard.
        # Claim batching is env-driven (HARNESS_JUDGE_ENTAILMENT_BATCH_SIZE);
        # default 1 keeps the legacy one-call-per-claim path. Read from the same judge
        # config the runtime judge is built from.
        groundedness = GroundednessSensor(
            threshold=payload.groundedness_threshold,
            batch_size=judge_config.entailment_batch_size,
        )
        citation_verify = CitationVerifySensor(threshold=thresholds.citation_verify_threshold)
        # Stream each groundedness claim verdict to
        # apps/api as it resolves (optimistic ASSURANCE pass only). Best-effort: the
        # callback swallows every error so the live feed can NEVER degrade the pass.
        on_claim = _build_assurance_publisher(settings, payload, statement_claims, plan_headings)
        tasks = [
            groundedness.arun(
                groundedness_ctx,
                judge=judge,
                on_claim=on_claim,
                verdict_cache=verdict_cache,
                claims=statement_claims,
            ),
            # citation_verify reuses the SAME shared cache dict; its keys never
            # collide with groundedness (different premise + sensor identity), so the two verdicts
            # stay separable while both are reused across regen passes.
            citation_verify.arun(ctx, judge=judge, verdict_cache=verdict_cache),
        ]
        if payload.safety_enabled:
            # The safety screen reuses the SAME shared cache dict: each
            # per-(criterion, screened-text, model) verdict is content-addressed with a
            # "safety" sensor identity, so its keys never collide with groundedness/citation
            # entries while an unchanged-content regen pass reuses the prior screen (no Granite
            # call). No new carrier field / workflow command — the existing dict is threaded.
            if payload.tenant_id:
                tasks.append(
                    SafetySensor(_safety_screen_client(settings, payload.tenant_id)).arun(
                        ctx, judge=judge, screen_cache=verdict_cache
                    )
                )
            else:
                # A tenant-scoped internal call with no tenant is a CALLER bug,
                # not something to paper over with a default: guardrail would answer 428
                # and the screen would look like an outage. Degrade explicitly and say why.
                results_degraded = degraded_result(
                    SAFETY_NAME, "safety screen unavailable: no tenant on the inferential input"
                )
                tasks.append(_already(results_degraded))
        # The DETERMINISTIC reference-free atomic-fact verifier runs
        # ALONGSIDE the judge sensors (defense-in-depth), gated by the runtime ops
        # kill-switch (default OFF). It uses a SELF-HOSTED NLI (NOT the judge), so it adds
        # no cloud egress; a degraded backend degrades (never auto-PASS). Read at runtime
        # here — not the workflow — so it adds no new workflow command (replay-safe).
        # TASK-882: the ``HarnessPolicy.atomicFactEnabled`` column threaded onto the input is
        # the ONLY source; a null column is the code default (OFF). No env fallback.
        if payload.atomic_fact_enabled is True:
            tasks.append(_run_atomic_fact_sensor(settings, ctx, thresholds.atomic_fact_threshold))
        results = list(await asyncio.gather(*tasks))
        return await _emit(_assemble_inferential_output(results, verdict_cache))
    finally:
        heartbeat.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await heartbeat


def _needs_semantic_rewrite(rule: RedactionRule) -> bool:
    """A ``rewrite`` rule with NO literal ``replacement`` ⇒ the Text semantic pass."""
    return rule.type == "rewrite" and rule.replacement is None


def _build_rewrite_prompt(text: str, rules: list[RedactionRule]) -> str:
    """A constrained rewrite instruction for the Text semantic pass.

    The model is told to REMOVE/soften the described spans and change nothing else —
    it must never add clinical content and must return the SAME JSON shape it was given.
    """
    directives = "\n".join(
        f"- {r.note or f'redact matches of category/pattern {r.pattern!r}'}" for r in rules
    )
    return (
        "You are a redaction transform. Apply ONLY the following removal/rewrite "
        "instructions to the clinical note below. Do NOT add any new content, do NOT "
        "change facts, doses, or citation markers like [[seg:...]]. Return the note in "
        "the SAME structure/format you received.\n\n"
        f"Instructions:\n{directives}\n\nNote:\n{text}"
    )


@activity.defn
async def apply_redaction(payload: ApplyRedactionInput) -> ApplyRedactionResult:
    """DNA redaction/rewrite — a SEPARATE, auditable post-generation transform.

    Runs AFTER the computational-sensor loop settles and BEFORE persist/delivery so the
    persisted/delivered note is the redacted one and the sensors validate the FINAL text.

    Two passes:

    1. **Deterministic** — literal/regex/category ``remove`` rules and ``rewrite`` rules
       that carry a literal ``replacement``. Pure, replay-neutral. A malformed rule that
       reaches the engine fails CLOSED (see below).
    2. **Optional Text semantic rewrite** — ``rewrite`` rules with no literal replacement.
       One constrained Text call, PHI-egress guarded + idempotency-keyed exactly like
       ``generate``; the output must preserve the note's JSON schema.

    **Fail CLOSED**: if the deterministic engine raises OR a required Text rewrite cannot be
    completed/parsed, the result carries ``failed_closed=True`` (the workflow forces a FLAG).
    A note the doctor expected redacted must never slip through silently. The audit
    ``manifest`` carries spans + counts only — never removed PHI plaintext.
    """
    settings = get_settings()
    started = _now()
    text = await _resolve_ref(settings, payload.note_text, payload.note_text_ref)

    if not payload.rules:
        # No rules ⇒ pure no-op (the default, and every legacy/patched-off path).
        # No GUARDRAIL step: redaction was never armed, so there is nothing to audit.
        return ApplyRedactionResult(text=text, changed=False, manifest=RedactionManifest())

    batch = _TrajectoryBatch(settings, payload.trajectory)

    async def _emit(result: ApplyRedactionResult) -> ApplyRedactionResult:
        # ONE GUARDRAIL trajectory step per armed transform (audit clause).
        # Carries manifest STATS ONLY — counts + rule ids + fail-closed marker, never
        # removed PHI plaintext. Fire-and-forget flush (never fails the clinical loop).
        batch.record(
            step_type=STEP_GUARDRAIL,
            name="apply_redaction",
            status=STATUS_OK,
            started=started,
            stats={
                "applied": result.manifest.applied,
                "total_hits": result.manifest.total_hits,
                "hits_by_rule": result.manifest.hits_by_rule,
                "failed_closed": result.failed_closed,
            },
        )
        await batch.flush()
        return result

    deterministic = [r for r in payload.rules if not _needs_semantic_rewrite(r)]
    semantic = [r for r in payload.rules if _needs_semantic_rewrite(r)]

    # 1) Deterministic pass — fail closed on a malformed rule (never a silent leak).
    try:
        outcome = apply_deterministic_redaction(text, deterministic)
    except RedactionEngineError as exc:
        activity.logger.warning(
            "harness.redaction.failed_closed",
            extra={"stage": "deterministic", "reason": str(exc)},
        )
        return await _emit(
            ApplyRedactionResult(
                text=text, changed=False, failed_closed=True, manifest=RedactionManifest()
            )
        )

    working = outcome.text
    manifest = outcome.manifest

    # 2) Optional Text semantic-rewrite pass — fail closed on ANY failure.
    if semantic:
        prompt = _build_rewrite_prompt(working, semantic)
        # TASK-1035 — sent verbatim: `apps/text` owns PHI egress (pseudonymize on cloud, fail
        # closed). `payload.phi_enabled` / `phi_fail_closed` stay on the input for replay
        # compatibility and are no longer read here.
        try:
            result = await _text_client(settings).generate(
                tenant_id=_required_tenant(payload.tenant_id, "apply_redaction"),
                prompt=prompt,
                provider=payload.provider,
                model=payload.model,
                response_format=payload.response_format,
                idempotency_key=_idempotency_key("redaction"),
            )
        except TextServiceError as exc:
            activity.logger.warning(
                "harness.redaction.failed_closed",
                extra={"stage": "text_rewrite", "reason": str(exc)},
            )
            return await _emit(
                ApplyRedactionResult(
                    text=working,
                    changed=manifest.applied,
                    failed_closed=True,
                    manifest=manifest,
                )
            )
        rewritten = result.content
        # If a JSON schema was requested, the rewrite MUST still parse — otherwise
        # fail closed rather than deliver a structurally broken note.
        if payload.response_format is not None:
            try:
                json.loads(rewritten)
            except (json.JSONDecodeError, TypeError) as exc:
                activity.logger.warning(
                    "harness.redaction.failed_closed",
                    extra={"stage": "text_rewrite_schema", "reason": str(exc)},
                )
                return await _emit(
                    ApplyRedactionResult(
                        text=working,
                        changed=manifest.applied,
                        failed_closed=True,
                        manifest=manifest,
                    )
                )
        working = rewritten
        manifest = RedactionManifest(
            applied=True,
            total_hits=manifest.total_hits + len(semantic),
            hits_by_rule={**manifest.hits_by_rule, **{r.id: 1 for r in semantic}},
            hits=manifest.hits,
        )

    text_out, text_ref = await _offload_text(settings, working)
    return await _emit(
        ApplyRedactionResult(
            text=text_out,
            text_ref=text_ref,
            changed=working != text,
            failed_closed=False,
            manifest=manifest,
        )
    )


@activity.defn
async def persist_draft(payload: PersistDraftInput) -> DraftResponse:
    """Persist the generated draft (ContextItem + SummaryMeta + PENDING_REVIEW).

    ``payload.phase == "DRAFT_PENDING_SENSORS"`` switches apps/api
    to the optimistic early persist (verdict withheld, GENERATE-only audit); absent
    (legacy) keeps the single-shot persist (full scores, straight to PENDING_REVIEW).
    """
    settings = get_settings()
    started = _now()
    # Resolve the (possibly offloaded) draft content — apps/api still receives
    # the fully-materialized note (the persist contract is unchanged).
    content = await _resolve_ref(settings, payload.content, payload.content_ref)
    result = await _api_client(settings).persist_draft(
        payload.consultation_id,
        tenant_id=payload.tenant_id,
        content=content,
        user_id=payload.user_id,
        job_id=payload.job_id,
        model_name=payload.model_name,
        model_version=payload.model_version,
        sensor_scores=payload.sensor_scores,
        citations_map=payload.citations_map,
        guardrail_decisions=payload.guardrail_decisions,
        reduced_assurance=payload.reduced_assurance,
        entity_faithfulness_score=payload.entity_faithfulness_score,
        coverage_score=payload.coverage_score,
        rag_triad_score=payload.rag_triad_score,
        prompt_template_id=payload.prompt_template_id,
        prompt_version=payload.prompt_version,
        dna_style_id=payload.dna_style_id,
        gate_decision=payload.gate_decision,
        is_auto_generated=payload.is_auto_generated,
        phase=payload.phase,
        # DNA redaction/rewrite audit marker (audit era). None on every
        # pre-audit-era persist ⇒ pruned client-side ⇒ byte-identical POST body.
        redaction_applied=payload.redaction_applied,
        redaction_manifest=payload.redaction_manifest,
        coverage=payload.coverage,
        output_language_status=payload.output_language_status,
        # NOT ``_idempotency_key()`` — see ``_draft_idempotency_key``. This callback
        # is duplicated by a second workflow EXECUTION, not just by an activity retry.
        idempotency_key=_draft_idempotency_key(payload.consultation_id, content),
    )
    # count the gate verdict EXACTLY ONCE per completed session.
    # The single-shot (legacy) persist carries the verdict; the optimistic early persist
    # withholds it (``gate_decision is None`` ⇒ no count here — finalize/retract counts it).
    if payload.gate_decision is not None:
        inc_gate_decision(payload.gate_decision)
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_PHASE,
        name="persist_draft",
        status=STATUS_OK,
        started=started,
        stats={"context_item_id": result.context_item_id, "phase": payload.phase},
    )
    if payload.note_run_stats is not None:
        # The NOTE-level run record of a plan execution: only here is the note's id known.
        note_stats: dict[str, Any] = {
            **payload.note_run_stats,
            "context_item_id": result.context_item_id or None,
        }
        if result.version_number is not None:
            note_stats["output_version"] = result.version_number
        batch.record(
            step_type=STEP_NODE,
            name="note",
            status=STATUS_OK,
            started=started,
            stats=note_stats,
            offset=1,
        )
    await batch.flush()
    return result


@activity.defn
async def finalize_assurance(payload: FinalizeAssuranceInput) -> FinalizeAssuranceResponse:
    """Backfill the early-persisted draft with the inferential verdict.

    Second phase of optimistic delivery: apps/api stamps the inferential scores +
    gate verdict + ``assuranceCompletedAt`` onto the early ``SummaryMeta``, flips
    ``DRAFT_PENDING_SENSORS → PENDING_REVIEW``, and records the deferred ``SENSOR_RUN``
    (+ ``REDUCED_ASSURANCE``) WORM audit. Idempotent on the apps/api side (a retry
    re-stamps the same verdict without regressing state).
    """
    settings = get_settings()
    started = _now()
    result = await _api_client(settings).finalize_assurance(
        payload.consultation_id,
        tenant_id=payload.tenant_id,
        context_item_id=payload.context_item_id,
        context_item_version_id=payload.context_item_version_id,
        user_id=payload.user_id,
        job_id=payload.job_id,
        sensor_scores=payload.sensor_scores,
        citations_map=payload.citations_map,
        guardrail_decisions=payload.guardrail_decisions,
        reduced_assurance=payload.reduced_assurance,
        rag_triad_score=payload.rag_triad_score,
        gate_decision=payload.gate_decision,
        model_name=payload.model_name,
        model_version=payload.model_version,
        prompt_template_id=payload.prompt_template_id,
        prompt_version=payload.prompt_version,
        idempotency_key=_idempotency_key(),
    )
    # the optimistic path counts the gate verdict HERE (the early
    # persist withheld it), so the counter still fires exactly once per completed session.
    if payload.gate_decision is not None:
        inc_gate_decision(payload.gate_decision)
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_PHASE,
        name="finalize_assurance",
        status=STATUS_OK,
        started=started,
        stats={"gate_decision": payload.gate_decision},
    )
    await batch.flush()
    return result


@activity.defn
async def retract_draft(payload: RetractDraftInput) -> RetractDraftResponse:
    """Retract an optimistically-delivered draft that later failed assurance.

    The optimistic path calls this INSTEAD of ``finalize_assurance`` when the post-delivery
    assurance pass FLAGs: apps/api marks the delivered ``DRAFT_PENDING_SENSORS`` draft
    ``RETRACTED``, writes the WORM audit (carrying the FLAG verdict + the offending
    atomic/claim refs), and surfaces a clinician-facing retraction event — the safety net
    for the accepted pre-assurance sign-off window. Idempotent on the apps/api
    side (the stable ``_idempotency_key`` dedups a retried retraction, so a bounded retry
    never double-writes). Raises :class:`ApiServiceError` on transport/HTTP error; the
    workflow retries under ``_API_RETRY``.
    """
    settings = get_settings()
    started = _now()
    result = await _api_client(settings).retract_draft(
        payload.consultation_id,
        tenant_id=payload.tenant_id,
        context_item_id=payload.context_item_id,
        context_item_version_id=payload.context_item_version_id,
        gate_decision=payload.gate_decision,
        reason=payload.reason,
        claims_flagged=payload.claims_flagged,
        sensor_scores=payload.sensor_scores,
        guardrail_decisions=payload.guardrail_decisions,
        reduced_assurance=payload.reduced_assurance,
        rag_triad_score=payload.rag_triad_score,
        user_id=payload.user_id,
        job_id=payload.job_id,
        idempotency_key=_idempotency_key(),
    )
    # a retraction is a terminal FLAG verdict — count it once here
    # (the early persist withheld it), and emit a GATE step for the retraction event.
    if payload.gate_decision is not None:
        inc_gate_decision(payload.gate_decision)
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_GATE,
        name="retract_draft",
        status=STATUS_OK,
        started=started,
        stats={"gate_decision": payload.gate_decision, "reason": payload.reason},
    )
    await batch.flush()
    return result


@activity.defn
async def record_gate_decision(payload: RecordGateInput) -> RecordGateResponse:
    """Record the clinician GATE_DECISION (WORM audit) via apps/api."""
    settings = get_settings()
    started = _now()
    result = await _api_client(settings).record_gate_decision(
        payload.consultation_id,
        tenant_id=payload.tenant_id,
        decision=payload.decision,
        gate_decision=payload.gate_decision,
        user_id=payload.user_id,
        context_item_version_id=payload.context_item_version_id,
        attestation_hash=payload.attestation_hash,
        clinician_id=payload.clinician_id,
        idempotency_key=_idempotency_key(),
    )
    batch = _TrajectoryBatch(settings, payload.trajectory)
    batch.record(
        step_type=STEP_GATE,
        name="record_gate_decision",
        status=STATUS_OK,
        started=started,
        stats={"decision": payload.decision, "gate_decision": payload.gate_decision},
    )
    await batch.flush()
    return result


@activity.defn
async def report_progress(payload: ReportProgressInput) -> ReportProgressResult:
    """Publish one workflow stage event to the live UI feed.

    Fire-and-forget by contract: ALL errors are swallowed (logged + ``reported=False``)
    so a down progress pipeline can never fail — or even retry-delay — the loop.
    """
    settings = get_settings()
    try:
        resp = await _progress_api_client(settings).report_progress(
            payload.consultation_id,
            tenant_id=payload.tenant_id,
            stage=payload.stage,
            label=payload.label,
            ordinal=payload.ordinal,
            total=payload.total,
            job_id=payload.job_id,
            idempotency_key=_idempotency_key(),
        )
        return ReportProgressResult(reported=bool(resp.ok))
    except Exception as exc:  # noqa: BLE001 — best-effort by design, never raise
        activity.logger.warning(
            "harness.report_progress.failed",
            extra={
                "consultation_id": payload.consultation_id,
                "stage": payload.stage,
                "error": str(exc),
            },
        )
        return ReportProgressResult(reported=False)


@activity.defn
async def escalate_gate(payload: EscalateInput) -> EscalateResult:
    """Escalate an un-signed gate past its SLA: RECORD the breach to apps/api + log.

    The breach is now durably recorded / notifiable via apps/api
    instead of a local log-only no-op. Fail-safe by contract — a failed record is
    swallowed (logged) and the gate keeps waiting, so a down escalation endpoint (e.g.
    before the coordinated apps/api route lands) never fails the clinical loop. The
    idempotency key dedups the retried record (``_API_RETRY`` at the workflow call site).
    """
    activity.logger.warning(
        "harness.gate.sla_breached",
        extra={
            "consultation_id": payload.consultation_id,
            "tenant_id": payload.tenant_id,
            "reason": payload.reason,
            "job_id": payload.job_id,
        },
    )
    settings = get_settings()
    try:
        await _api_client(settings).record_escalation(
            payload.consultation_id,
            tenant_id=payload.tenant_id,
            reason=payload.reason,
            job_id=payload.job_id,
            idempotency_key=_idempotency_key(),
        )
    except Exception as exc:  # noqa: BLE001 — best-effort: an escalation record must never fail the gate
        activity.logger.warning(
            "harness.gate.escalation_record_failed",
            extra={
                "consultation_id": payload.consultation_id,
                "reason": payload.reason,
                "error": str(exc),
            },
        )
    return EscalateResult(escalated=True)


# ---------------------------------------------------------------------------
# Consultation loop
#
# All three side effects the mechanical loop performs. They are ordinary
# activities: the deterministic workflow body never touches HTTP, and a signal
# handler never calls any of them (it only mutates guarded state and lets the
# main coroutine react).
# ---------------------------------------------------------------------------

# The loop-event feed is fire-and-forget, exactly like progress/trajectory.
_LOOP_EVENT_HTTP_TIMEOUT_S = 5.0


def _loop_event_api_client(settings: Settings) -> ApiClient:
    return ApiClient(
        settings.api_base_url,
        internal_prefix=settings.api_internal_prefix,
        service_token=settings.peer_service_token(settings.service_token),
        timeout=min(_LOOP_EVENT_HTTP_TIMEOUT_S, settings.api_timeout_s),
    )


@activity.defn
async def fetch_loop_config(payload: FetchLoopConfigInput) -> ConsultationLoopConfig:
    """Resolve the loop configuration the workflow PINS for its whole run.

    Called exactly once, on the workflow's first execution; the resolved object
    is then carried through every ``continue_as_new`` in the workflow input, so
    a mid-consultation tenant edit is invisible to a running loop.

    RAISES on a transport/HTTP failure so Temporal's retry policy covers infra
    blips. The workflow — not this activity — decides what an ultimately
    unresolvable config means, and its answer is "run degraded", i.e. the
    consultation behaves exactly as it does today (K7).
    """
    settings = get_settings()
    data = await _api_client(settings).get_loop_config(
        payload.consultation_id, tenant_id=payload.tenant_id
    )

    raw_budget = data.get("budget")
    if not isinstance(raw_budget, dict):
        raw_budget = {}
    defaults = LoopBudget()
    budget = LoopBudget(
        max_depth=int(raw_budget.get("maxDepth", defaults.max_depth)),
        max_actions=int(raw_budget.get("maxActions", defaults.max_actions)),
    )

    subscriptions: list[LoopSubscription] = []
    for entry in data.get("subscriptions") or []:
        if not isinstance(entry, dict):
            continue
        kind_key = entry.get("kindKey")
        if not isinstance(kind_key, str):
            continue
        actions = [a for a in (entry.get("actions") or []) if isinstance(a, str)]
        subscriptions.append(LoopSubscription(kind_key=kind_key, actions=actions))

    def _strings(key: str) -> list[str]:
        return [a for a in (data.get(key) or []) if isinstance(a, str)]

    # The idle lifecycle bound. Absent (or non-numeric) on a gateway
    # that predates this ticket, in which case the loop stays unbounded and
    # behaves exactly as left it. Resolved gateway-side from the
    # `harness.loop.idleTimeoutSeconds` `global-kv` setting and PINNED here: this
    # is the once-only read, so the bound is fixed for the whole consultation.
    raw_idle_timeout = data.get("idleTimeoutSeconds")
    idle_timeout_seconds = (
        float(raw_idle_timeout)
        if isinstance(raw_idle_timeout, (int, float)) and not isinstance(raw_idle_timeout, bool)
        else None
    )

    # The agent roster. Absent on a gateway that predates this ticket,
    # in which case the roster is empty, `reasoning_enabled` stays False, and the
    # loop behaves exactly as left it.
    agents: list[LoopAgentSpec] = []
    for entry in data.get("agents") or []:
        if not isinstance(entry, dict):
            continue
        agent_id = entry.get("agentId")
        if not isinstance(agent_id, str):
            continue
        agents.append(
            LoopAgentSpec(
                agent_id=agent_id,
                role=entry.get("role") or AGENT_ROLE_SPECIALIST,
                slug=entry.get("slug"),
                goal=entry.get("goal"),
                subscribed_kinds=[
                    k for k in (entry.get("subscribedKinds") or []) if isinstance(k, str)
                ],
                write_scope=[k for k in (entry.get("writeScope") or []) if isinstance(k, str)],
                agent_config_version_id=entry.get("agentConfigVersionId"),
            )
        )

    return ConsultationLoopConfig(
        enabled=bool(data.get("enabled", False)),
        consultation_id=data.get("consultationId") or payload.consultation_id,
        department_id=data.get("departmentId"),
        agent_id=data.get("agentId"),
        agent_config_version_id=data.get("agentConfigVersionId"),
        context_schema_version_id=data.get("contextSchemaVersionId"),
        subscriptions=subscriptions,
        budget=budget,
        start_actions=_strings("startActions"),
        ending_actions=_strings("endingActions"),
        reasoning_enabled=bool(data.get("reasoningEnabled", False)),
        agents=agents,
        idle_timeout_seconds=idle_timeout_seconds,
    )


@activity.defn
async def livedoc_start(payload: LiveDocControlInput) -> LiveDocControlResult:
    """Dispatch ``LiveDocumentationService.start`` — the reflex lane.

    Best-effort by contract: LiveDoc has its own kill-switch and its own
    idempotent restart semantics, and a failure to start it must not take down
    the orchestrator that merely asked for it.
    """
    settings = get_settings()
    try:
        ok = await _api_client(settings).live_documentation_start(
            payload.consultation_id,
            tenant_id=payload.tenant_id,
            user_id=payload.user_id,
            session_id=payload.session_id,
        )
        return LiveDocControlResult(ok=ok)
    except Exception as exc:  # noqa: BLE001 — best-effort by design, never raise
        activity.logger.warning(
            "harness.loop.livedoc_start_failed",
            extra={"consultation_id": payload.consultation_id, "error": str(exc)},
        )
        return LiveDocControlResult(ok=False)


@activity.defn
async def livedoc_stop(payload: LiveDocControlInput) -> LiveDocControlResult:
    """Dispatch ``LiveDocumentationService.stop``. Best-effort, as for start."""
    settings = get_settings()
    try:
        ok = await _api_client(settings).live_documentation_stop(
            payload.consultation_id,
            tenant_id=payload.tenant_id,
            persist_snapshot=payload.persist_snapshot,
        )
        return LiveDocControlResult(ok=ok)
    except Exception as exc:  # noqa: BLE001 — best-effort by design, never raise
        activity.logger.warning(
            "harness.loop.livedoc_stop_failed",
            extra={"consultation_id": payload.consultation_id, "error": str(exc)},
        )
        return LiveDocControlResult(ok=False)


@activity.defn
async def emit_loop_event(payload: EmitLoopEventInput) -> EmitLoopEventResult:
    """Publish one loop event to the live client feed (``client.emit``).

    Fire-and-forget by contract: ALL errors are swallowed so a down SSE plane
    can never fail — or even retry-delay — the loop.
    """
    settings = get_settings()
    try:
        ok = await _loop_event_api_client(settings).report_loop_event(
            payload.consultation_id,
            tenant_id=payload.tenant_id,
            event_type=payload.event_type,
            run_id=activity.info().workflow_run_id,
            context_item_id=payload.context_item_id,
            kind_key=payload.kind_key,
            action=payload.action,
            reason=payload.reason,
            detail=payload.detail,
        )
        return EmitLoopEventResult(emitted=ok)
    except Exception as exc:  # noqa: BLE001 — best-effort by design, never raise
        activity.logger.warning(
            "harness.loop.emit_event_failed",
            extra={
                "consultation_id": payload.consultation_id,
                "event_type": payload.event_type,
                "error": str(exc),
            },
        )
        return EmitLoopEventResult(emitted=False)


# Registered on the worker alongside ``ping_activity``.
DOCUMENT_ACTIVITIES: list[Callable[..., Any]] = [
    fetch_policy,
    extract_entities,
    call_mcp_tool,
    persist_entities,
    assemble_prompt,
    retrieve_context,
    generate,
    # The plan-driven generate (`HarnessDocWorkflow`, behind its patch marker).
    execute_note_plan,
    run_sensors,
    run_inferential_sensors,
    apply_redaction,
    persist_draft,
    finalize_assurance,
    retract_draft,
    record_gate_decision,
    escalate_gate,
    report_progress,
    # the STT palette's batch-trigger activity.
    dispatch_batch_transcription,
    # lane B — its TTS counterpart. Registered for the same reason: the node calls it
    # as a plain coroutine today, but an unregistered activity is a runtime error waiting for
    # the first caller that schedules it properly (the trap `AGENTIC_ACTIVITIES` records).
    dispatch_speech_synthesis,
]

# ---------------------------------------------------------------------------
# Reasoning lane
#
# Four concerns, all of them activities:
#
#   * ``plan_reasoning`` — the LLM planner. An ACTIVITY, never a workflow-body
#                              call, so its decision is recorded in history and a
#                              replay reuses it instead of re-rolling the model (C1).
#   * ``run_specialist`` — one specialist's analysis (also a model call).
#   * ``record_adjudication``— publishes the primary's reconciliation to the
#                              inspection surface.
# * the three ``*_extract_*`` derivers that back the keys declared
#     but left unimplemented.
#
# Every one of them FAILS SAFE. A planner that cannot answer returns a degraded
# decision dispatching nothing; a deriver that cannot extract returns
# ``derived=False``. Neither raises, because neither is allowed to take down a
# clinical consultation — the loop degrades, it does not abort.
# ---------------------------------------------------------------------------

_PLAN_TIMEOUT_S = 60.0
_SPECIALIST_TIMEOUT_S = 90.0

# Bounds what a single planner answer may schedule, independently of the
# workflow's own budget. Belt and braces: a model that returns a thousand
# specialists must not be able to spend the whole consultation's budget in one
# decision before the workflow ever sees the list.
_PLAN_MAX_DISPATCH = 16

_PLANNER_SYSTEM_PROMPT = (
    "You are the primary clinical documentation agent coordinating specialist "
    "reviewers during a live consultation. Decide WHICH specialists should "
    "review the new context, and why. Do not write clinical content, do not "
    "summarise, and do not produce a note. Answer with JSON only: "
    '{"dispatch": [{"agent_id": "...", "kind_key": "...", "reason": "..."}], '
    '"rationale": "..."}'
)

_SPECIALIST_SYSTEM_PROMPT = (
    "You are a specialist reviewer. Read the supplied consultation context and "
    "return discrete findings within your declared output scope. Return claims, "
    "never prose, and never a clinical note. Answer with JSON only: "
    '{"findings": [{"output_kind": "...", "statement": "...", "confidence": 0.0}]}'
)


def _json_block(raw: str) -> dict[str, Any]:
    """Best-effort JSON object out of a model answer. Never raises."""
    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.split("```")[1] if "```" in text[3:] else text.strip("`")
        if text.lstrip().startswith("json"):
            text = text.lstrip()[4:]
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return {}
    try:
        parsed = json.loads(text[start : end + 1])
    except (ValueError, TypeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


#: TASK-1016 — the named fail-closed reasons of the loop's text selection.
_PLANNER_AGENT_UNRESOLVED = "planner_agent_unresolved"
_SPECIALIST_AGENT_UNRESOLVED = "specialist_agent_unresolved"
_VISION_MODEL_UNSELECTED = "vision_model_unselected"


class _LoopSelectionUnresolved(Exception):
    """No provider/model could be resolved for a loop activity's ``text`` call."""


class _LoopTextSelection(NamedTuple):
    provider: str
    model: str
    provider_override: dict[str, Any] | None
    deployment_kind: str | None


async def _resolve_loop_text_selection(
    settings: Settings, *, agent_slug: str | None, tenant_id: str
) -> _LoopTextSelection:
    """The text selection of the agent ``agent_slug``, through the ONE agent resolution.

    TASK-1016 — ``apps/text`` has no default provider or model, so a loop activity that names
    neither is refused (422). Its model is the one its AGENT names: ``textPrimary`` of
    ``GET /internal/agents/resolve`` (provider, provider-native model, one-hop credential),
    exactly as ``core.agent`` reads it — plus its ``deploymentKind``, the only source of the
    ``provider_locality`` stamp (TASK-1035). Raises :class:`_LoopSelectionUnresolved` rather
    than substituting. PHI egress is ``apps/text``'s job, so no policy is fetched for it here.
    """
    slug = (agent_slug or "").strip()
    if not slug:
        raise _LoopSelectionUnresolved("no agent slug")
    api = _api_client(settings)
    try:
        raw = await api.resolve_agent(slug=slug, tenant_id=tenant_id)
    except ApiServiceError as exc:
        raise _LoopSelectionUnresolved(f"agent {slug!r} unresolved: {exc}") from exc
    primary = read_text_primary(raw)
    provider = wire_provider(primary.provider) if primary is not None else None
    if primary is None or not provider or not primary.model:
        raise _LoopSelectionUnresolved(f"agent {slug!r} names no text provider/model")
    return _LoopTextSelection(
        provider, primary.model, primary.provider_override, primary.deployment_kind
    )


@activity.defn
async def plan_reasoning(payload: PlanLoopInput) -> PlanDecision:
    """Decide which specialists review the newly arrived context. RECORDED.

    Being an activity is the entire point ( / C1): the returned
    ``PlanDecision`` lands in workflow history, so replaying the workflow reuses
    that exact decision and never calls the model again. A planner invoked from
    the workflow body would make every replay non-deterministic.

    ``reasoning`` is requested here — planning is precisely where the evidence
    says reasoning helps. It is NOT requested anywhere on the note-generation
    path (arXiv 2605.24902).

    Fails SAFE: any transport, parse or validation failure yields a degraded
    decision with an EMPTY dispatch list. A guessed roster of clinical
    specialists is worse than none, so the planner never falls back to "run
    everything".
    """
    plan_id = f"{payload.consultation_id}:{payload.plan_seq}"
    candidates = payload.candidates[: payload.max_specialists]
    if not candidates:
        return PlanDecision(plan_id=plan_id, dispatch=[], rationale="no candidate specialists")

    allowed = {agent.agent_id: agent for agent in candidates}
    roster = "\n".join(
        f"- {a.agent_id} (slug={a.slug or '-'}) reads={a.subscribed_kinds} "
        f"writes={a.write_scope} goal={a.goal or '-'}"
        for a in candidates
    )
    prompt = (
        f"Consultation goal: {payload.goal or 'produce one reconciled clinical note'}\n"
        f"New context kinds since the last plan: {sorted(set(payload.trigger_kinds))}\n"
        f"Available specialists:\n{roster}\n\n"
        "Dispatch only specialists whose read scope covers a new kind."
    )

    settings = get_settings()
    try:
        tenant_id = _required_tenant(payload.tenant_id, "plan_reasoning")
    except ValueError as exc:
        return PlanDecision(plan_id=plan_id, dispatch=[], degraded=True, rationale=str(exc))
    # TASK-1016 — the planner IS the primary agent, so it runs on that agent's model.
    try:
        selection = await _resolve_loop_text_selection(
            settings, agent_slug=payload.planner_agent_slug, tenant_id=tenant_id
        )
    except _LoopSelectionUnresolved as exc:
        activity.logger.warning(
            "harness.loop.plan_unselected",
            extra={"consultation_id": payload.consultation_id, "reason": str(exc)},
        )
        return PlanDecision(
            plan_id=plan_id,
            dispatch=[],
            degraded=True,
            rationale=f"{_PLANNER_AGENT_UNRESOLVED}: {exc}",
        )
    # TASK-1035 — sent verbatim: `apps/text` owns PHI egress (pseudonymize on cloud, fail closed).
    try:
        result = await _text_client(settings).generate(
            tenant_id=tenant_id,
            prompt=prompt,
            system_prompt=_PLANNER_SYSTEM_PROMPT,
            provider=selection.provider,
            model=selection.model,
            provider_override=selection.provider_override,
            provider_locality=provider_locality(selection.provider, selection.deployment_kind),
            temperature=0.0,
            idempotency_key=f"plan:{plan_id}",
            context={"reasoning": payload.reasoning, "task": "harness.loop.plan"},
        )
    except Exception as exc:  # noqa: BLE001 — degrade, never fail the consultation
        activity.logger.warning(
            "harness.loop.plan_failed",
            extra={"consultation_id": payload.consultation_id, "error": str(exc)},
        )
        return PlanDecision(plan_id=plan_id, dispatch=[], degraded=True, rationale=str(exc))

    parsed = _json_block(result.content)
    dispatch: list[PlannedSpecialist] = []
    for entry in parsed.get("dispatch") or []:
        if not isinstance(entry, dict):
            continue
        agent_id = entry.get("agent_id")
        kind_key = entry.get("kind_key")
        if not isinstance(agent_id, str) or not isinstance(kind_key, str):
            continue
        agent = allowed.get(agent_id)
        # The model may only schedule an agent that EXISTS and that actually
        # subscribes to the kind. A hallucinated agent id or a widened read scope
        # is dropped here rather than trusted downstream.
        if agent is None or not agent.reads(kind_key):
            continue
        reason = entry.get("reason")
        dispatch.append(
            PlannedSpecialist(
                agent_id=agent_id,
                kind_key=kind_key,
                reason=reason if isinstance(reason, str) else "",
            )
        )
        if len(dispatch) >= _PLAN_MAX_DISPATCH:
            break

    rationale = parsed.get("rationale")
    return PlanDecision(
        plan_id=plan_id,
        dispatch=dispatch,
        rationale=rationale if isinstance(rationale, str) else "",
        model=result.model or None,
        degraded=not parsed,
    )


@activity.defn
async def run_specialist(payload: SpecialistAnalysisInput) -> SpecialistResult:
    """One specialist's review of its OWN scoped slice of the consultation.

    The context it receives was already filtered to its subscribed kinds by the
    workflow — this activity cannot widen its own read scope because it is never
    handed anything outside it.

    Findings outside the declared ``write_scope`` are refused here as well as in
    the parent. The parent's check is the authoritative one (enforcement outside
    agent code); this one exists so a mis-scoped agent is visible
    in its own result rather than only as a parent-side drop.
    """
    settings = get_settings()
    body = "\n\n".join(
        f"[{item.kind_key or 'context'} {item.context_item_id}]\n{item.text}"
        for item in payload.context
    )
    prompt = (
        f"Your role: {payload.agent_slug or payload.agent_id}\n"
        f"Your goal: {payload.goal or 'review the context within your specialty'}\n"
        f"Output kinds you may emit: {payload.write_scope}\n\n"
        f"Consultation context:\n{body}"
    )

    tenant_id = _required_tenant(payload.tenant_id, "run_specialist")
    # TASK-1016 — a specialist runs on its OWN agent's model. Unresolved is non-retryable: a
    # retry would ask the same resolver the same question.
    try:
        selection = await _resolve_loop_text_selection(
            settings, agent_slug=payload.agent_slug, tenant_id=tenant_id
        )
    except _LoopSelectionUnresolved as exc:
        activity.logger.warning(
            "harness.loop.specialist_unselected",
            extra={
                "consultation_id": payload.consultation_id,
                "agent_id": payload.agent_id,
                "reason": str(exc),
            },
        )
        raise ApplicationError(
            f"{_SPECIALIST_AGENT_UNRESOLVED}: {exc}",
            type=_SPECIALIST_AGENT_UNRESOLVED,
            non_retryable=True,
        ) from exc
    # TASK-1035 — sent verbatim: `apps/text` owns PHI egress; a refusal there surfaces as a
    # `TextServiceError` and the specialist fails alone, exactly as before.
    try:
        result = await _text_client(settings).generate(
            tenant_id=tenant_id,
            prompt=prompt,
            system_prompt=_SPECIALIST_SYSTEM_PROMPT,
            provider=selection.provider,
            model=selection.model,
            provider_override=selection.provider_override,
            provider_locality=provider_locality(selection.provider, selection.deployment_kind),
            temperature=0.0,
            idempotency_key=f"spec:{payload.plan_id}:{payload.agent_id}:{payload.kind_key}",
            context={"reasoning": payload.reasoning, "task": "harness.loop.specialist"},
        )
    except Exception as exc:  # noqa: BLE001 — one specialist failing is isolated
        activity.logger.warning(
            "harness.loop.specialist_failed",
            extra={
                "consultation_id": payload.consultation_id,
                "agent_id": payload.agent_id,
                "error": str(exc),
            },
        )
        raise

    allowed = set(payload.write_scope)
    findings: list[SpecialistFinding] = []
    refused: list[str] = []
    for entry in _json_block(result.content).get("findings") or []:
        if not isinstance(entry, dict):
            continue
        output_kind = entry.get("output_kind")
        statement = entry.get("statement")
        if not isinstance(output_kind, str) or not isinstance(statement, str):
            continue
        if output_kind not in allowed or output_kind in PRIMARY_ONLY_OUTPUT_KINDS:
            refused.append(output_kind)
            continue
        raw_confidence = entry.get("confidence")
        confidence = float(raw_confidence) if isinstance(raw_confidence, int | float) else 0.0
        findings.append(
            SpecialistFinding(
                output_kind=output_kind,
                statement=statement,
                confidence=max(0.0, min(1.0, confidence)),
                evidence_context_item_ids=[item.context_item_id for item in payload.context],
            )
        )

    return SpecialistResult(
        agent_id=payload.agent_id,
        plan_id=payload.plan_id,
        kind_key=payload.kind_key,
        findings=findings,
        out_of_scope_findings=refused,
    )


@activity.defn
async def record_adjudication(payload: RecordAdjudicationInput) -> EmitLoopEventResult:
    """Publish the primary's reconciliation to the inspection surface (E12).

    Rides the existing loop-event plane rather than inventing a second transport:
    the record carries agent ids, output kinds and short statements — the same
    class of content the feed already relays — and never note or transcript text.

    Fire-and-forget, like every other loop event: a down feed must not cost the
    consultation its adjudication, which is also recorded in workflow history.
    """
    settings = get_settings()
    try:
        ok = await _loop_event_api_client(settings).report_loop_event(
            payload.consultation_id,
            tenant_id=payload.tenant_id,
            event_type=LOOP_EVENT_ADJUDICATED,
            run_id=activity.info().workflow_run_id,
            detail=payload.record.model_dump(mode="json"),
        )
        return EmitLoopEventResult(emitted=ok)
    except Exception as exc:  # noqa: BLE001 — best-effort by design, never raise
        activity.logger.warning(
            "harness.loop.adjudication_publish_failed",
            extra={"consultation_id": payload.consultation_id, "error": str(exc)},
        )
        return EmitLoopEventResult(emitted=False)


async def _resolve_derive_text(settings: Settings, payload: DeriveContextInput) -> str:
    """The item's text, resolving a claim-check ref when the payload was offloaded.

    Reuses the existing ``_resolve_ref`` edge helper rather than adding a second
    inline-or-ref convention (reused ``claim_check.py`` for the same reason).
    """
    return await _resolve_ref(settings, payload.text, payload.text_ref)


def _derived_kind(kind_key: str | None, suffix: str) -> str:
    """Deterministic kind key for a derived item — `<parent>_<suffix>`."""
    return f"{kind_key or 'context'}_{suffix}"


@activity.defn
async def vision_extract_text(payload: DeriveContextInput) -> DeriveContextResult:
    """Extract text from an IMAGE context item — FAILS CLOSED until a selection plane exists.

    Backs `vision.extract_text`. TASK-1016: ``apps/text`` has no default provider or model, and
    nothing selects one for this call — there is no vision ``AgentTask``, and the
    ``vlm.extract`` routing key has no harness-reachable resolve and deliberately no SYSTEM
    default. The former call named neither (every one was refused with a 422) and never sent
    the image itself, only the item's text. So the branch ends here, with a NAMED reason in
    history, and ``text`` is not called. A dead branch of the cascade, not an error: it must
    not degrade the consultation.
    """
    activity.logger.warning(
        "harness.loop.vision_extract_unselected",
        extra={"context_item_id": payload.context_item_id, "reason": _VISION_MODEL_UNSELECTED},
    )
    return DeriveContextResult(derived=False, reason=_VISION_MODEL_UNSELECTED)


@activity.defn
async def document_extract_text(payload: DeriveContextInput) -> DeriveContextResult:
    """Extract text from a DOCUMENT context item (DOCUMENT primitive).

    Backs `document.extract_text`. The gateway owns OCR (`OcrEnrichmentProcessor`
    -> NLP `/extract`), so this asks the gateway for the item's extracted text
    rather than opening a second, divergent extraction path.
    """
    settings = get_settings()
    try:
        text = await _api_client(settings).extract_document_text(
            payload.consultation_id,
            context_item_id=payload.context_item_id,
            tenant_id=payload.tenant_id,
        )
    except Exception as exc:  # noqa: BLE001 — a dead branch of the cascade, not an error
        activity.logger.warning(
            "harness.loop.document_extract_failed",
            extra={"context_item_id": payload.context_item_id, "error": str(exc)},
        )
        return DeriveContextResult(derived=False)

    text = (text or "").strip()
    if not text:
        return DeriveContextResult(derived=False)
    return DeriveContextResult(
        derived=True,
        context_item_id=f"{payload.context_item_id}:doctext",
        kind_key=_derived_kind(payload.kind_key, "text"),
        text=text,
    )


@activity.defn
async def nlp_extract_entities(payload: DeriveContextInput) -> DeriveContextResult:
    """Extract clinical entities from a TEXT context item.

    Backs `nlp.extract_entities` using the SAME resolved-model NER call the
    document workflow's `extract_entities` activity uses — one NER path, not two.
    The derived item carries the entity surfaces so a downstream subscription can
    act on them.
    """
    settings = get_settings()
    source = await _resolve_derive_text(settings, payload)
    if not source.strip():
        return DeriveContextResult(derived=False)
    try:
        entities = await _extract_clinical_entities(
            settings, source, tenant_id=_required_tenant(payload.tenant_id, "nlp_extract_entities")
        )
    except Exception as exc:  # noqa: BLE001 — a dead branch of the cascade, not an error
        activity.logger.warning(
            "harness.loop.nlp_extract_failed",
            extra={"context_item_id": payload.context_item_id, "error": str(exc)},
        )
        return DeriveContextResult(derived=False)

    surfaces = [e.text for e in entities if e.text]
    if not surfaces:
        return DeriveContextResult(derived=False)
    return DeriveContextResult(
        derived=True,
        context_item_id=f"{payload.context_item_id}:entities",
        kind_key=_derived_kind(payload.kind_key, "entities"),
        text="; ".join(surfaces),
    )


# ---------------------------------------------------------------------------
# the ENDPOINT STAGE activities
#
# These three DO NOT follow ``livedoc_start``/``livedoc_stop``'s swallow-every-
# exception posture, and the difference is the whole point of the ticket. Live
# documentation is a UI convenience: a failed stop costs a stale panel. The
# endpoint stage is the last thing standing between a consultation and its
# permanent record — a swallowed finalize is a note that is never locked and a
# correction that is never promoted, reported as success. So each of these
# RAISES, Temporal retries it under a bounded policy, and the loop's own
# ``_run_lifecycle_actions`` turns an exhausted retry into a VISIBLE
# ``action.skipped`` rather than a silent one.
#
# Idempotency lives on the gateway side of each call (see the payload models):
# the disposition converges, finalize is a transition a LOCKED section no longer
# accepts, and a promotion carries a deterministic key. That is what makes them
# safe to retry at all.
# ---------------------------------------------------------------------------


@activity.defn
async def record_session_endpoint(
    payload: RecordSessionEndpointInput,
) -> RecordSessionEndpointResponse:
    """Stamp HOW the consultation session ended (``session.timeout``).

    On a retry the gateway finds the same disposition already stamped and reports
    ``changed=False``; nothing accumulates.
    """
    settings = get_settings()
    return await _api_client(settings).record_session_endpoint(
        payload.consultation_id,
        tenant_id=_required_tenant(payload.tenant_id, "record_session_endpoint"),
        reason=payload.reason,
        idle_timeout_seconds=payload.idle_timeout_seconds,
        sequence=payload.sequence,
        user_id=payload.user_id,
        job_id=payload.job_id,
    )


@activity.defn
async def finalize_documents(payload: FinalizeDocumentsInput) -> FinalizeDocumentsResponse:
    """DD-3 — lock EVERY document of the consultation (``summary.finalize``).

    Not "the SOAP note": a finalize that locks one document leaves a discharge
    summary editable after signature. The payload cannot name a document, so this
    activity cannot be narrowed by a caller.
    """
    settings = get_settings()
    return await _api_client(settings).finalize_documents(
        payload.consultation_id,
        tenant_id=_required_tenant(payload.tenant_id, "finalize_documents"),
        lock_confirmed_only=payload.lock_confirmed_only,
        user_id=payload.user_id,
        job_id=payload.job_id,
    )


@activity.defn
async def capture_feedback(payload: CaptureFeedbackInput) -> CaptureFeedbackResponse:
    """DD-8 — capture endpoint feedback and promote accepted corrections.

    The ONLY path by which an advisory transcript correction reaches the raw
    channel. A retry recomputes the same deterministic promotion key, finds its
    own prior write, and promotes nothing further.
    """
    settings = get_settings()
    return await _api_client(settings).capture_feedback(
        payload.consultation_id,
        tenant_id=_required_tenant(payload.tenant_id, "capture_feedback"),
        accepted_proposals=payload.accepted_proposals,
        context_item_id=payload.context_item_id,
        text_sha256=payload.text_sha256,
        rating=payload.rating,
        comment=payload.comment,
        user_id=payload.user_id,
        job_id=payload.job_id,
    )


# Registered on the worker alongside ``DOCUMENT_ACTIVITIES``. Kept a SEPARATE
# list so the loop's surface is legible and so nothing here can be mistaken for
# part of the frozen document loop.
LOOP_ACTIVITIES: list[Callable[..., Any]] = [
    fetch_loop_config,
    livedoc_start,
    livedoc_stop,
    emit_loop_event,
    # the endpoint stage.
    record_session_endpoint,
    finalize_documents,
    capture_feedback,
]

# A THIRD list, for the same reason `LOOP_ACTIVITIES` is a second one:
# the deliberative lane is separable from the mechanical loop, and keeping the
# registration surfaces distinct means a reader can see at a glance which
# activities carry a model call.
REASONING_ACTIVITIES: list[Callable[..., Any]] = [
    plan_reasoning,
    run_specialist,
    record_adjudication,
    vision_extract_text,
    document_extract_text,
    nlp_extract_entities,
]
