"""The interpreter's dispatcher API — the single HTTP entry point the
exposure plane and the Workbench call to start a WorkflowInterpreter run,
plus the status/result read surface and cancel.

Guarded by the shared ``X-Service-Token`` (``require_service_token``, reused from
``internal.py``) — never called directly by browsers, only through the gateway. A NEW route
family keyed by ``runId`` (not ``consultationId``) — deliberately NOT an extension of the
existing consultation-document family in ``internal.py``, so this substrate stays separable from
the consultation palette (Wave 4's job, per the ticket's own scoping).
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal, cast

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from temporalio.client import Client, WorkflowQueryFailedError
from temporalio.common import WorkflowIDConflictPolicy, WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.service import RPCError, RPCStatusCode

from harness.api.endpoints.internal import require_service_token
from harness.core.config import Settings
from harness.core.logging import get_logger
from harness.temporal.claim_check import ClaimCheckRef
from harness.temporal.interpreter.models import (
    LiveAudioBinding,
    RunLimits,
    RunSubject,
    sanitize_run_payload,
)

logger = get_logger(__name__)

router = APIRouter(tags=["workflow-interpreter"])


def _settings(request: Request) -> Settings:
    return cast(Settings, request.app.state.settings)


async def _temporal_client_or_503(request: Request) -> Client:
    """Lazily connect (cached on ``app.state``, same pattern as ``internal.py``), but convert a
    connect failure into an explicit 503 rather than letting it propagate as a generic 500 or —
    worse — being swallowed into a false-success response. Per the ticket's infrastructure
    caveat : "every interpreter run must fail *visibly* when Temporal is unreachable
    — never a success log with no run."
    """
    client = getattr(request.app.state, "temporal_client", None)
    if client is not None:
        return cast(Client, client)
    from harness.temporal.client import get_temporal_client

    try:
        client = await get_temporal_client(_settings(request))
    except Exception as exc:  # noqa: BLE001 — must surface as a visible 503, never 500/202
        logger.warning("harness.interpreter.temporal_unreachable", error=str(exc))
        raise HTTPException(status_code=503, detail="temporal unreachable") from exc
    request.app.state.temporal_client = client
    return client


def _rpc_error_response(exc: RPCError, *, action: str) -> HTTPException:
    if exc.status == RPCStatusCode.NOT_FOUND:
        return HTTPException(status_code=404, detail="workflow run not found")
    logger.warning("harness.interpreter.temporal_rpc_error", action=action, error=str(exc))
    return HTTPException(status_code=502, detail=f"temporal error ({action}): {exc}")


class StartRunLimits(BaseModel):
    """``limits`` on the start body (lane B3a), every key optional."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    node_output_claim_check_min_bytes: int | None = Field(
        default=None, alias="nodeOutputClaimCheckMinBytes", gt=0
    )
    result_inline_max_bytes: int | None = Field(default=None, alias="resultInlineMaxBytes", gt=0)
    activity_input_max_bytes: int | None = Field(default=None, alias="activityInputMaxBytes", gt=0)
    # TASK-1050 W2f (gateway side: lane W2h) — the platform setting `guardrail.hold.timeoutSeconds`.
    # No harness fallback setting: absent, the hold is bounded by the run's execution backstop.
    guardrail_hold_timeout_seconds: int | None = Field(
        default=None, alias="guardrailHoldTimeoutSeconds", gt=0
    )


def _run_limits(settings: Settings, injected: StartRunLimits | None) -> RunLimits:
    """The run's ceilings: the gateway's injected values, each falling back to its
    ``HARNESS_CLAIM_CHECK_*`` setting when absent. The fallback is a ONE-RELEASE transition for a
    gateway that does not inject them yet; after it, the settings-registry values are the only
    source."""
    claim_check = settings.claim_check
    given = injected or StartRunLimits()
    return RunLimits(
        activityInputMaxBytes=given.activity_input_max_bytes
        or claim_check.activity_input_max_bytes,
        nodeOutputClaimCheckMinBytes=given.node_output_claim_check_min_bytes
        or claim_check.node_output_min_bytes,
        resultInlineMaxBytes=given.result_inline_max_bytes or claim_check.result_inline_max_bytes,
        guardrailHoldTimeoutSeconds=given.guardrail_hold_timeout_seconds,
    )


class StartWorkflowRunRequest(BaseModel):
    """Body for ``POST /workflow-runs:start``.

    ``config_ref`` is a pre-minted :class:`ClaimCheckRef` to the version's ``compiledConfig`` —
    this endpoint never accepts a raw compiled config or a graph; producing/storing the ref is
    the caller's ( gateway controller, or Workbench sandbox controller) job.
    """

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    run_id: str = Field(alias="runId")
    session_id: str = Field(alias="sessionId")
    workflow_version_id: str = Field(alias="workflowVersionId")
    tenant_id: str = Field(alias="tenantId")
    config_ref: ClaimCheckRef = Field(alias="configRef")
    sandbox: bool = Field(default=False)
    # Additive-optional ( Workbench, closing the gap `InterpreterInput.payload`'s own
    # docstring named): the raw invocation/test payload. NO LONGER forwarded verbatim — as of
    # lane A it is passed through `sanitize_run_payload`, which removes every
    # `RESERVED_RUN_IDENTITY_KEYS` entry before the workflow starts. Never required — a real
    # (non-sandbox) exposure-plane invoke may still omit it and get `{}`.
    payload: dict[str, Any] = Field(default_factory=dict)
    # lane A. The run's SERVER-RESOLVED clinical subject, on its own channel so a
    # caller-composed `payload` cannot impersonate one. See `RunSubject` for why this is a
    # separate field rather than a convention about `payload`'s contents.
    subject: RunSubject | None = Field(default=None)
    # TASK-1038 (lane B3a injects, lane B1 consumes): the event-stream retention and the payload
    # ceilings, resolved by the gateway from the settings registry. Each is optional so a gateway
    # that has not shipped the injection yet still starts runs (see `_run_limits`).
    retention_seconds: int | None = Field(default=None, alias="retentionSeconds", gt=0)
    limits: StartRunLimits | None = Field(default=None)
    # TASK-1042 C7. The live STT session the gateway bound to this run, AFTER its C3 checks. A
    # server-resolved channel like `subject`: a caller's `payload` can never create it.
    live_audio: LiveAudioBinding | None = Field(default=None, alias="liveAudio")
    # TASK-1059 O2. Guardrail notice ids already overridden, carried into a superseding run.
    guardrail_override_notice_ids: list[str] | None = Field(
        default=None, alias="guardrailOverrideNoticeIds"
    )
    # TASK-1078. The gateway superseded the governing run (regenerate / re-finalise): the run's
    # note-plan calls vary their sampling so the note can differ. Absent ⇒ a first run.
    superseding: bool = Field(default=False)


async def _execution_timeout(
    settings: Settings,
    config_ref: ClaimCheckRef,
    *,
    consultation_bound: bool,
    run_id: str,
    live_audio_seconds: int | None = None,
    guardrail_hold_seconds: int | None = None,
) -> timedelta | None:
    """TASK-1038 D-B — the run's ``execution_timeout`` backstop, from its compiled ``caps``.

    The compiled config is read here (one claim-check read) because the bound must be fixed at
    START: Temporal takes ``execution_timeout`` on the start call and nowhere else. NEVER raises —
    an unreadable config is the workflow's own ``load_config`` to fail loudly, and a backstop
    that could refuse a start would trade a safety net for an outage.
    """
    from harness.temporal.claim_check import load_blob, open_store
    from harness.temporal.interpreter import caps
    from harness.temporal.interpreter.compiled_config import parse_and_verify

    try:
        store, _ = await open_store(settings.claim_check, config_ref)
        config = parse_and_verify(await load_blob(config_ref, store=store))
    except Exception as exc:  # noqa: BLE001 — see the docstring: the start must not fail here
        logger.info(
            "harness.interpreter.run.execution_timeout_unavailable", run_id=run_id, error=str(exc)
        )
        return None
    seconds = caps.execution_timeout_seconds(
        config,
        consultation_bound=consultation_bound,
        live_audio_seconds=live_audio_seconds,
        guardrail_hold_seconds=guardrail_hold_seconds,
    )
    return timedelta(seconds=seconds) if seconds is not None else None


@router.post(
    "/workflow-runs:start",
    dependencies=[Depends(require_service_token)],
)
async def start_workflow_run(body: StartWorkflowRunRequest, request: Request) -> dict[str, Any]:
    """Start (idempotently, by workflow-id collision) a WorkflowInterpreter run."""
    from harness.temporal.interpreter import caps
    from harness.temporal.interpreter.models import InterpreterInput
    from harness.temporal.interpreter.workflow import WorkflowInterpreter, interpreter_workflow_id

    settings = _settings(request)
    client = await _temporal_client_or_503(request)
    workflow_id = interpreter_workflow_id(body.run_id)
    payload = sanitize_run_payload(body.payload, body.subject)
    # TASK-1042 C7 — the wait ceiling, clamped tighten-only HERE so the workflow input and the
    # backstop below state the same number (the workflow re-clamps it anyway).
    live_audio = (
        LiveAudioBinding(
            sttSessionId=body.live_audio.stt_session_id,
            maxWaitSeconds=caps.live_audio_wait_seconds(body.live_audio.max_wait_seconds),
        )
        if body.live_audio is not None
        else None
    )

    wf_input = InterpreterInput(
        session_id=body.session_id,
        workflow_version_id=body.workflow_version_id,
        config_ref=body.config_ref,
        tenant_id=body.tenant_id,
        run_id=body.run_id,
        sandbox=body.sandbox,
        # lane A (C-8 link 1). The caller's payload is stripped of every
        # `RESERVED_RUN_IDENTITY_KEYS` entry and the SERVER-resolved subject is stamped in its
        # place. Unconditional: no branch on sandbox, palette or caller — a strip with a branch
        # is a strip somebody eventually reasons their way around.
        payload=payload,
        subject=body.subject,
        # TASK-1038 R-3 — the payload ceiling the walk enforces on itself, resolved HERE because
        # the deterministic workflow body cannot read settings.
        limits=_run_limits(settings, body.limits),
        retention_seconds=body.retention_seconds,
        live_audio=live_audio,
        guardrail_override_notice_ids=body.guardrail_override_notice_ids,
        superseding=body.superseding,
    )
    # TASK-1038 D-B — the Temporal backstop. `None` (no timeout) when it cannot be computed
    # honestly; the in-workflow deadline still bounds the walk either way.
    execution_timeout = await _execution_timeout(
        settings,
        body.config_ref,
        consultation_bound=body.subject is not None or bool(payload.get("consultationId")),
        run_id=body.run_id,
        live_audio_seconds=live_audio.max_wait_seconds if live_audio is not None else None,
        guardrail_hold_seconds=(
            body.limits.guardrail_hold_timeout_seconds if body.limits is not None else None
        ),
    )
    start_options: dict[str, Any] = {}
    if execution_timeout is not None:
        start_options["execution_timeout"] = execution_timeout

    started_flag: bool | None = None
    try:
        handle = await client.start_workflow(
            WorkflowInterpreter.run,
            wf_input,
            id=workflow_id,
            task_queue=settings.temporal.task_queue,
            # lane A step 6 — the two policies that make a RETRY join rather than
            # double-bill, and they cover DIFFERENT cases:
            #   * `USE_EXISTING` — the prior execution is still RUNNING. Temporal returns a
            #     handle to it instead of raising, so a retried webhook attaches to the run
            #     already in flight.
            #   * `REJECT_DUPLICATE` — the prior execution has CLOSED. This is the case the
            #     previous `WorkflowAlreadyStartedError` catch could not cover: Temporal's
            #     DEFAULT reuse policy is `ALLOW_DUPLICATE`, so a webhook retried after the run
            #     finished started a SECOND, separately-billed execution under the same id and
            #     reported it as a fresh start. It now raises, and is reported as a join.
            id_conflict_policy=WorkflowIDConflictPolicy.USE_EXISTING,
            id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
            **start_options,
        )
        # `USE_EXISTING` does NOT raise when it joins — the distinction rides on the start
        # response's `started` flag. Read defensively: a client stub (or a server too old to set
        # the field) leaves it unknown, and "assume started" is the honest default there, since
        # `REJECT_DUPLICATE` already turns every closed-run duplicate into the exception path.
        start_response = getattr(handle, "_start_workflow_response", None)
        started_flag = getattr(start_response, "started", None)
        status = "started" if started_flag is not False else "already_running"
    except WorkflowAlreadyStartedError:
        # A CLOSED prior execution under this workflow id (`REJECT_DUPLICATE`), or a server that
        # does not honour the conflict policy. Either way: return the existing run, HTTP 200,
        # never a second execution.
        status = "already_running"

    handle = client.get_workflow_handle(workflow_id)
    try:
        description = await handle.describe()
        temporal_run_id = description.run_id
    except RPCError as exc:  # pragma: no cover - defensive: describe right after start
        raise _rpc_error_response(exc, action="describe-after-start") from exc

    logger.info(
        "harness.interpreter.run.start",
        run_id=body.run_id,
        workflow_id=workflow_id,
        status=status,
    )
    return {
        "runId": body.run_id,
        "workflowId": workflow_id,
        "temporalRunId": temporal_run_id,
        "status": status,
    }


@router.get(
    "/workflow-runs/{run_id}",
    dependencies=[Depends(require_service_token)],
)
async def get_workflow_run(run_id: str, request: Request) -> dict[str, Any]:
    """Status/result read surface: Temporal ``describe()`` + the ``state`` query."""
    from harness.temporal.interpreter.workflow import WorkflowInterpreter, interpreter_workflow_id

    client = await _temporal_client_or_503(request)
    workflow_id = interpreter_workflow_id(run_id)
    handle = client.get_workflow_handle(workflow_id)

    try:
        description = await handle.describe()
    except RPCError as exc:
        raise _rpc_error_response(exc, action="describe") from exc

    stages_payload: list[dict[str, Any]] = []
    status = description.status.name if description.status else "UNKNOWN"
    try:
        state = await handle.query(WorkflowInterpreter.state)
        stages_payload = [s.model_dump(mode="json") for s in state.stages]
        # The interpreter's own verdict (SUCCEEDED / DEGRADED / …) is more precise than Temporal's
        # word, but only once the execution has CLOSED. The interpreter sets its verdict BEFORE it
        # emits `run.completed`, and under load that emit can wait seconds in the activity queue;
        # reporting the verdict early let the gateway close the run's event stream, so the late
        # `run.completed` carrying the result was refused (TASK-1038 load test: 20 of 200 runs).
        # A closed execution whose state never left RUNNING died before the walk began (a config
        # that failed to load): Temporal's word stands there too.
        if status != "RUNNING" and state.status != "RUNNING":
            status = state.status
    except Exception as exc:  # noqa: BLE001 — the query is best-effort once the run has closed
        logger.info(
            "harness.interpreter.run.state_query_unavailable", run_id=run_id, error=str(exc)
        )

    return {
        "runId": run_id,
        "status": status,
        "stages": stages_payload,
        "startedAt": description.start_time.isoformat() if description.start_time else None,
        "endedAt": description.close_time.isoformat() if description.close_time else None,
    }


@router.get(
    "/workflow-runs/{run_id}/gate",
    dependencies=[Depends(require_service_token)],
)
async def get_workflow_run_gate(run_id: str, request: Request) -> dict[str, Any]:
    """Live state of the run's HITL gate, read from the CHILD workflow.

    Answers the one question a caller needs before offering a clinician an Approve action: is
    this run actually parked on a human right now? `WorkflowRunStatus` cannot answer it — a run
    waiting at the gate and a run busy generating text are both `RUNNING` — and a projection
    would be a second source of truth for a decision boundary. So this reads the child's own
    `state` query, which is the truth by construction.

    `waiting: false` with `exists: false` is the normal answer for every run that has no gate
    (every summarization/stt run, and any consultation run that has not reached its gate yet):
    a plain 200, not an error, because "no gate here" is not a failure.
    """
    from temporalio.service import RPCStatusCode

    from harness.temporal.interpreter.gate_workflow import (
        ConsultationGateWorkflow,
        gate_workflow_id,
    )

    client = await _temporal_client_or_503(request)
    workflow_id = gate_workflow_id(run_id)

    try:
        state = await client.get_workflow_handle(workflow_id).query(ConsultationGateWorkflow.state)
    except RPCError as exc:
        if exc.status in (RPCStatusCode.NOT_FOUND, RPCStatusCode.FAILED_PRECONDITION):
            return {"runId": run_id, "workflowId": workflow_id, "exists": False, "waiting": False}
        raise _rpc_error_response(exc, action="gate-state") from exc

    phase = state.get("phase")
    return {
        "runId": run_id,
        "workflowId": workflow_id,
        "exists": True,
        # Only the GATE phase is a live human wait. RECORD/DONE/ABANDONED are all terminal-ish
        # and must never render an Approve action — approving a decided gate is a no-op at best
        # and a misleading affordance at worst.
        "waiting": phase == "GATE" and not state.get("approved", False),
        "phase": phase,
        "escalations": state.get("escalations", 0),
        "approved": state.get("approved", False),
    }


class GateApprovalRequest(BaseModel):
    """Body for ``:approve`` (camelCase at the apps/api boundary), mirroring the existing
    ``/workflows/{id}/signal/approve`` body for the legacy document workflow."""

    model_config = ConfigDict(populate_by_name=True)

    decision: str | None = None
    clinician_id: str | None = Field(default=None, alias="clinicianId")
    context_item_version_id: str | None = Field(default=None, alias="contextItemVersionId")
    attestation_hash: str | None = Field(default=None, alias="attestationHash")
    tenant_id: str | None = Field(default=None, alias="tenantId")


@router.post(
    "/workflow-runs/{run_id}:approve",
    dependencies=[Depends(require_service_token)],
)
async def approve_workflow_run_gate(
    run_id: str, body: GateApprovalRequest, request: Request
) -> dict[str, Any]:
    """Release the run's HITL gate with a clinician decision.

    Signals the GATE CHILD workflow, not the interpreter: the interpreter's own signal surface
    is deliberately run-level only (``cancel``, ``guardrail_resolution``), and the durable wait lives in
    ``ConsultationGateWorkflow`` — see its module docstring. The child id is derived from the run
    id alone (`gate_workflow_id`), which is what lets this route address it without reading run
    state. Like ``:cancel``, the signal is a code allow-list, never a caller-supplied
    ``signalName`` (F-09).

    A run with no gate, or one whose gate already completed, surfaces the Temporal RPC error
    through ``_rpc_error_response`` rather than reporting a sign-off that did not happen.
    """
    from harness.temporal.interpreter.gate_workflow import (
        ConsultationGateWorkflow,
        gate_workflow_id,
    )
    from harness.temporal.interpreter.models import GateApprovalSignal

    client = await _temporal_client_or_503(request)
    workflow_id = gate_workflow_id(run_id)
    handle = client.get_workflow_handle(workflow_id)

    try:
        await handle.signal(
            ConsultationGateWorkflow.approval,
            GateApprovalSignal(
                decision=body.decision,
                clinician_id=body.clinician_id,
                context_item_version_id=body.context_item_version_id,
                attestation_hash=body.attestation_hash,
                tenant_id=body.tenant_id,
            ),
        )
    except RPCError as exc:
        raise _rpc_error_response(exc, action="approve") from exc

    logger.info(
        "harness.interpreter.run.gate_approved",
        run_id=run_id,
        workflow_id=workflow_id,
        decision=body.decision,
    )
    return {"runId": run_id, "workflowId": workflow_id, "signaled": True}


class ReviewDecisionRequest(BaseModel):
    """Body for ``POST /workflow-runs/{run_id}/reviews/{node_id}:decide`` (TASK-864)."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    decision: Literal["approved", "rejected"]
    reviewer_id: str | None = Field(default=None, alias="reviewerId")
    comment: str | None = None
    edited_payload: dict[str, Any] | None = Field(default=None, alias="editedPayload")


@router.post(
    "/workflow-runs/{run_id}/reviews/{node_id}:decide",
    dependencies=[Depends(require_service_token)],
)
async def decide_workflow_run_review(
    run_id: str, node_id: str, body: ReviewDecisionRequest, request: Request
) -> dict[str, Any]:
    """Release a `core.humanReview` node with a decision (TASK-864 §3.3).

    Signals the REVIEW CHILD workflow (`ReviewGateWorkflow`), never the interpreter, whose own
    signal surface stays run-level only. The child id is derived from the run id and the node id
    alone, so a graph may carry several reviews and the gateway addresses each without reading
    run state. A missing or already-decided review surfaces the Temporal RPC error rather than
    reporting a decision that reached nothing. The signal is a code allow-list.
    """
    from harness.temporal.interpreter.models import ReviewDecisionSignal
    from harness.temporal.interpreter.review_workflow import (
        ReviewGateWorkflow,
        review_gate_workflow_id,
    )

    client = await _temporal_client_or_503(request)
    workflow_id = review_gate_workflow_id(run_id, node_id)
    handle = client.get_workflow_handle(workflow_id)
    try:
        await handle.signal(
            ReviewGateWorkflow.review,
            ReviewDecisionSignal(
                decision=body.decision,
                reviewer_id=body.reviewer_id,
                comment=body.comment,
                edited_payload=body.edited_payload,
            ),
        )
    except RPCError as exc:
        raise _rpc_error_response(exc, action="review") from exc

    logger.info(
        "harness.interpreter.run.review_decided",
        run_id=run_id,
        node_id=node_id,
        decision=body.decision,
    )
    return {"runId": run_id, "nodeId": node_id, "workflowId": workflow_id, "signaled": True}


@router.get(
    "/workflow-runs/{run_id}/reviews/{node_id}",
    dependencies=[Depends(require_service_token)],
)
async def get_workflow_run_review(run_id: str, node_id: str, request: Request) -> dict[str, Any]:
    """The live state of ONE `core.humanReview` node's child — `exists: false` is a normal 200
    (the node has not been reached, or the review already settled and the child is gone)."""
    client = await _temporal_client_or_503(request)
    workflow_id = review_gate_workflow_id_for(run_id, node_id)
    handle = client.get_workflow_handle(workflow_id)
    try:
        state = await handle.query("state")
    except RPCError as exc:
        if exc.status == RPCStatusCode.NOT_FOUND:
            return {"runId": run_id, "nodeId": node_id, "exists": False}
        raise _rpc_error_response(exc, action="review-state") from exc
    return {"runId": run_id, "nodeId": node_id, "exists": True, **cast(dict[str, Any], state)}


def review_gate_workflow_id_for(run_id: str, node_id: str) -> str:
    from harness.temporal.interpreter.review_workflow import review_gate_workflow_id

    return review_gate_workflow_id(run_id, node_id)


class GuardrailResolutionRequest(BaseModel):
    """Body for ``POST /workflow-runs/{run_id}/guardrail-resolution`` (TASK-1050 W2f).

    The gateway sends it from ``POST consultations/:id/guardrail-hold/resume`` (and the one-action
    approve's ``resolveHold``) AFTER its own If-Match, role and audit checks; this route only checks
    that the run is parked on that notice.
    """

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    notice_id: str = Field(alias="noticeId", min_length=1, max_length=255)
    resolution: Literal["item_excluded", "item_edited", "acknowledged"]
    by: str = Field(min_length=1, max_length=255)


@router.post(
    "/workflow-runs/{run_id}/guardrail-resolution",
    status_code=202,
    dependencies=[Depends(require_service_token)],
)
async def resolve_workflow_run_guardrail_hold(
    run_id: str, body: GuardrailResolutionRequest, request: Request
) -> dict[str, Any]:
    """Resume a run parked on a guardrail hold: signal ``guardrail_resolution`` (README §9.8.1).

    * 404 — no such run.
    * 409 — the run is not parked on ``noticeId``: it has closed (the hold timed out and the run
      failed ``GUARDRAIL_BLOCKED`` — the gateway then resumes by SUPERSEDE), it is parked on another
      notice or none, or its worker predates the hold (no ``guardrail_holds`` query).
    * 202 — signalled; the walk re-executes ONLY the held node. The signal is a code allow-list,
      never a caller-supplied name (F-09). A signal racing the hold's own timeout is dropped by the
      workflow, which admits a resolution only for a hold it is still parked on.
    """
    from harness.temporal.interpreter.models import GuardrailResolutionSignal
    from harness.temporal.interpreter.workflow import WorkflowInterpreter, interpreter_workflow_id

    client = await _temporal_client_or_503(request)
    handle = client.get_workflow_handle(interpreter_workflow_id(run_id))
    try:
        description = await handle.describe()
    except RPCError as exc:
        raise _rpc_error_response(exc, action="describe") from exc
    status = description.status.name if description.status else "UNKNOWN"
    if status != "RUNNING":
        raise HTTPException(status_code=409, detail=f"run is not paused (status {status})")
    try:
        holds = await handle.query(WorkflowInterpreter.guardrail_holds)
    except WorkflowQueryFailedError as exc:
        # A worker that predates the hold has no such query: it cannot be parked on one.
        raise HTTPException(
            status_code=409, detail="run is not paused on a guardrail hold"
        ) from exc
    except RPCError as exc:
        raise _rpc_error_response(exc, action="guardrail-holds") from exc
    held = next((h for h in holds or [] if h.notice_id == body.notice_id), None)
    if held is None:
        raise HTTPException(status_code=409, detail="run is not paused on that notice")
    try:
        await handle.signal(
            WorkflowInterpreter.guardrail_resolution,
            GuardrailResolutionSignal(
                noticeId=body.notice_id, resolution=body.resolution, by=body.by
            ),
        )
    except RPCError as exc:
        raise _rpc_error_response(exc, action="guardrail-resolution") from exc

    logger.info(
        "harness.interpreter.run.guardrail_resolved",
        run_id=run_id,
        notice_id=body.notice_id,
        node_id=held.node_id,
        resolution=body.resolution,
    )
    return {
        "runId": run_id,
        "noticeId": body.notice_id,
        "nodeId": held.node_id,
        "resolution": body.resolution,
        "signaled": True,
    }


@router.post(
    "/workflow-runs/{run_id}:cancel",
    dependencies=[Depends(require_service_token)],
)
async def cancel_workflow_run(run_id: str, request: Request) -> dict[str, Any]:
    """Send the ``cancel`` signal — a code allow-list, never a caller-supplied ``signalName``
    (F-09, orchestration.md, is the anti-pattern this must not repeat)."""
    from harness.temporal.interpreter.models import CancelSignal
    from harness.temporal.interpreter.workflow import WorkflowInterpreter, interpreter_workflow_id

    client = await _temporal_client_or_503(request)
    workflow_id = interpreter_workflow_id(run_id)
    handle = client.get_workflow_handle(workflow_id)

    try:
        await handle.signal(WorkflowInterpreter.cancel, CancelSignal(reason="api-cancel"))
    except RPCError as exc:
        raise _rpc_error_response(exc, action="cancel") from exc

    logger.info("harness.interpreter.run.cancel_requested", run_id=run_id)
    return {"runId": run_id, "status": "cancel_requested"}
