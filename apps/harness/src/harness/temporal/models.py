"""Typed payloads for the harness document workflow + its activities.

Kept in their own module (not in ``workflows.py``) so the workflow, the
activities, the internal HTTP endpoints, and the tests share one source of
truth. All payloads are Pydantic models serialized by Temporal's
``pydantic_data_converter`` (see :mod:`harness.temporal.client`).

Field names are snake_case on the Python/Temporal side; the HTTP boundary
(apps/api <-> apps/harness) speaks camelCase and is mapped at the edges (the
internal endpoints and the api_client).
"""

from __future__ import annotations

from typing import Any

from pydantic import AliasChoices, BaseModel, ConfigDict, Field

from harness.core.llm_egress import candidate_locality
from harness.guides.retrieval.retriever import RetrievedChunk
from harness.redaction.engine import RedactionManifest, RedactionRule
from harness.sensors.base import NEREntity, SensorResult
from harness.sensors.config import SensorThresholds
from harness.services.note_plan.models import NotePlanRef
from harness.services.text_client import TextGenerationResult
from harness.temporal.claim_check import ClaimCheckRef

# Inferential groundedness default — mirrors ``SensorThresholds.groundedness_threshold``
# so the workflow can thread a default when no policy row drives the loop.
DEFAULT_GROUNDEDNESS_THRESHOLD = 0.8

# ---------------------------------------------------------------------------
# Workflow I/O
# ---------------------------------------------------------------------------


class HarnessGateConfig(BaseModel):
    """Deterministic loop knobs, snapshotted from settings at workflow start.

    Carried in the workflow input (not read from env inside the workflow) so the
    bounded-regen budget + gate timers stay deterministic across replay.
    """

    model_config = ConfigDict(extra="forbid")

    max_regen: int = 2
    # Per-run token budget. 0 ⇒ UNBOUNDED, which is the shipped
    # default and makes the budget stop inert (byte-identical to a history predating
    # this budget feature). Snapshotted at workflow start like every other knob
    # here, so the check stays deterministic across replay; spend is folded from
    # recorded activity outputs.
    token_budget_per_run: int = 0
    gate_sla_seconds: float = 86_400.0
    gate_escalation_seconds: float = 43_200.0
    # Optimistic two-phase delivery. Snapshotted at
    # workflow start (the behaviour key) so it stays deterministic across replay;
    # the durable ``workflow.patched`` marker is the
    # separate replay key. BOTH must be set for the optimistic path to run. Default
    # False ⇒ the legacy single-phase path, byte-identical to before optimistic delivery.
    optimistic_delivery_enabled: bool = False
    # TERMINAL gate bound. After this many SLA-breach escalations the
    # gate ABANDONS (stops escalating + completes, approved=False) instead of escalating
    # forever. Loop-safety bound, not a policy knob (carried from the input over a policy
    # merge, like ``optimistic_delivery_enabled``). Behaviour is patch-gated by
    # ``workflow.patched`` ⇒ replay-safe.
    gate_max_escalations: int = 3
    # Cap on clinician-edit-driven optimistic assurance re-runs. After
    # this many edit re-runs the loop binds to the latest edit but STOPS re-running the
    # costly inferential pass, so N rapid edits can't drive N passes. Patch-gated by
    # ``workflow.patched`` ⇒ replay-safe.
    max_edit_reruns: int = 5


class HarnessDocWorkflowInput(BaseModel):
    """Start payload for :class:`~harness.temporal.workflows.HarnessDocWorkflow`."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    job_id: str | None = None
    correlation_id: str | None = None
    # The transcript ContextItem (provenance) + its text (NER + sensor inputs).
    context_item_id: str | None = None
    transcript_text: str = ""
    # Out-of-band reference to the transcript. TASK-1107: ``document:start`` ALWAYS stores a
    # non-empty transcript in the claim-check store (tenant-prefixed key) and starts the workflow
    # with ``transcript_text=""`` + this ref, so PHI never enters unencrypted workflow history.
    # ``transcript_text`` stays on the model for histories recorded before that (inline, ref None)
    # — additive-optional ⇒ no new workflow command, replay-safe. Every consuming activity
    # resolves inline-or-ref at its edge.
    transcript_ref: ClaimCheckRef | None = None
    # (consent-abac Phase 4) — the consultation's external patient id
    # (``Consultation.patientId``), threaded through to the ``call_mcp_tool``/
    # ``retrieve_context`` activities so they can key a `ConsentClient` lookup.
    # ADDITIVE-OPTIONAL: None (every legacy start payload, and any caller that
    # has not been upgraded to send it) makes those activities treat consent
    # as UNAVAILABLE rather than crash — see the activities' own docstrings.
    # No new workflow command, replay-safe.
    external_patient_id: str | None = None
    conversation_language: str = "en"
    dna_style_id: str | None = None
    # DNA redaction/rewrite rules resolved gateway-side (tenant + doctor
    # double-gate; decrypted from the doctor's DNA report). ADDITIVE-OPTIONAL: an
    # empty list (the default, and every legacy start payload) makes the workflow's
    # ``apply_redaction`` insertion short-circuit BEFORE ``workflow.patched`` — no
    # marker, no command — so old histories replay byte-identically.
    redaction_rules: list[RedactionRule] = Field(default_factory=list)
    template: str | None = None
    # Text generation defaults (None => Text service default).
    # renamed these from smr_provider/smr_model. These payloads are
    # RECORDED IN TEMPORAL HISTORY, so a bare rename makes every pre-740 history fail
    # to decode ("Failed decoding arguments") on replay — or, on an ``extra="ignore"``
    # model, silently lose the selection. The legacy key is a VALIDATION alias ONLY:
    # nothing serializes it, so new histories record ``text_provider``/``text_model``
    # and only old ones are read through it. Remove once no pre-740 history can still
    # be replayed (rule 06 §Temporal — replay compatibility).
    text_provider: str | None = Field(
        default=None, validation_alias=AliasChoices("text_provider", "smr_provider")
    )
    text_model: str | None = Field(
        default=None, validation_alias=AliasChoices("text_model", "smr_model")
    )
    gate: HarnessGateConfig = Field(default_factory=HarnessGateConfig)
    # The composed NotePlan to execute instead of the assembled single prompt (apps/api composes
    # it and keeps it in Redis; this is only the pointer). ADDITIVE-OPTIONAL: None on every
    # legacy start payload, and the workflow consults its patch marker ONLY when it is set, so a
    # run without a plan records no marker and replays byte-identically.
    note_plan_ref: NotePlanRef | None = None
    # TASK-1078 — this run SUPERSEDES an earlier one (the gateway's ``supersede: true``: a
    # regenerate or a re-finalisation). Its note-plan calls vary their sampling so the note can
    # differ. ADDITIVE-OPTIONAL: False on every legacy start payload; data only, no new command.
    superseding: bool = False


class ApprovalSignal(BaseModel):
    """Clinician sign-off forwarded by apps/api to resolve the gate."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str | None = None
    context_item_version_id: str | None = None
    attestation_hash: str | None = None
    clinician_id: str | None = None
    decision: str | None = None


class EditSignal(BaseModel):
    """Clinician edited the optimistically delivered draft.

    apps/api sends this when the clinician edits the draft WHILE it is still
    ``DRAFT_PENDING_SENSORS`` (assurance running). The workflow re-binds the
    assurance pass to the edited content and re-runs it, and — because the
    note is no longer the machine-generated draft — permanently DISABLES the
    silent regen-if-untouched path: from the first edit on, a REGEN verdict
    surfaces as flags instead of swapping the note under the clinician's eyes.

    ``content`` is the edited note the assurance pass must screen;
    ``context_item_version_id`` is the apps/api MODIFIED_SUMMARY version the
    verdict binds to (threaded into ``finalize_assurance`` so apps/api stamps the
    verdict on the right version). Only meaningful on the optimistic path; ignored
    by the legacy single-phase loop (which has no post-delivery assurance window).
    """

    model_config = ConfigDict(extra="forbid")

    content: str
    # OPTIONAL out-of-band ref to the edited note, alongside the
    # inline ``content``. Additive-optional default ⇒ replay-safe (an old signal event
    # deserializes it to None). The apps/api-facing seam for a future caller to send the
    # edited note by REF; the assurance pass resolves inline-or-ref before screening.
    content_ref: ClaimCheckRef | None = None
    context_item_version_id: str | None = None
    edited_by: str | None = None


class HarnessDocWorkflowResult(BaseModel):
    """Terminal result of one document workflow."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    decision: str
    context_item_id: str | None = None
    regens_used: int = 0
    escalations: int = 0
    approved: bool = False
    clinician_id: str | None = None
    # The optimistically-delivered draft was RETRACTED because the
    # post-delivery assurance pass FLAGged it (the retraction net for the accepted
    # pre-assurance sign-off window). Additive-optional default ⇒ replay-safe:
    # an old history's recorded result deserializes it to False (the non-retracted path).
    retracted: bool = False


# ---------------------------------------------------------------------------
# Harness policy: the DB-backed knobs the durable
# loop reads live at workflow start (sensor thresholds, guard toggles, gate
# budgets, model/tool selection). Snake_case on the Temporal side; the apps/api
# worker-facing endpoint speaks camelCase (mapped in :meth:`HarnessPolicy.from_api`).
# ---------------------------------------------------------------------------


class TrajectoryContext(BaseModel):
    """Workflow-owned, deterministic per-activity trajectory context.

    Threaded as an ADDITIVE-OPTIONAL field on every activity input so the
    (non-deterministic) emission lives entirely in activity code while the
    ordering (``seq``) is allocated deterministically in the workflow body — no
    new workflow command, so the recorded command sequence is unchanged and the
    replay fixtures stay valid (the additive-input precedent set by other
    activity-input fields).

    ``seq`` is this activity's monotonic base; an activity that emits >1 step
    (e.g. ``generate`` → ``LLM_CALL`` + ``THINKING``) offsets locally from it.
    ``tenant_id``/``consultation_id``/``correlation_id`` carry the routing +
    correlation the trajectory step needs; ``session_id``/``run_id`` are read
    from ``activity.info()`` (the Temporal workflow/run ids) inside the activity.
    ``is_regen`` marks a bounded-regen generation (drives ``harness_regen_total``).

    ``workflow_version_id``/``stage_id``/``node_id``/``node_type`` are ADDITIVE-OPTIONAL
    a WorkflowInterpreter run carries a sessionId, not a
    ``consultationId``, so ``consultation_id`` stays ``None`` for those rows; the four new
    fields identify which interpreter node a step belongs to. `test_gating_consolidation_replay
    .py`'s additive-optional-field assertion style covers this same discipline for
    ``RunInferentialSensorsInput`` — see ``test_trajectory.py`` (interpreter) for the equivalent
    check on this model.
    """

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    consultation_id: str | None = None
    correlation_id: str | None = None
    seq: int = 0
    is_regen: bool = False
    workflow_version_id: str | None = None
    stage_id: str | None = None
    node_id: str | None = None
    node_type: str | None = None
    #: TASK-957 F-8 — the clinician the run acts FOR, so the ledger row a step produces can be
    #: attributed the way every consultation-lane row already is. On the interpreter lane it is
    #: the run's SERVER-RESOLVED ``RunSubject.user_id`` (never a payload-sourced identity —
    #: ``RunSubject`` exists precisely because ``payload`` cannot be trusted to carry one). The
    #: durable consultation lane carries no clinician in any activity input, so it stays ``None``
    #: there: absent is a real answer, and guessing the activity's caller would attribute a
    #: tenant's spend to whoever happened to trigger the workflow.
    doctor_id: str | None = None


class FetchPolicyInput(BaseModel):
    """Input for the ``fetch_policy`` activity (reads the effective tenant policy)."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    # ADDITIVE-OPTIONAL consultation id. When present the activity
    # threads it onto the policy GET so the consultation's department default
    # DepartmentAgent tenant-tier harnessOverrides overlay onto the effective
    # policy. Default None ⇒ replay-safe (an old input deserializes it to None ⇒
    # the prior tenant-only fetch).
    consultation_id: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (workflow-owned seq
    # + session meta). Default None ⇒ command-neutral / replay-safe (an old input
    # deserializes it to None ⇒ no emission). Same on every activity input below.
    trajectory: TrajectoryContext | None = None


class McpServerConfig(BaseModel):
    """A registered MCP external-tools server, snapshotted onto the policy.

    The ``fetch_policy`` activity reads the SYSTEM-shared ``McpServer`` registry
    (server METADATA only) alongside the tenant policy and threads the enabled
    servers here, so server resolution + the allowlist intersection happen in the
    deterministic workflow body from replay-carried data (no per-loop registry
    read). ``auth_ref`` is a Vault PATH — NEVER secret bytes; the credential is
    resolved out-of-band at call time in the activity. READ-ONLY tools only.
    """

    model_config = ConfigDict(extra="ignore")

    id: str
    name: str
    base_url: str
    transport: str = "streamable-http"
    auth_ref: str | None = None
    tool_allowlist: list[str] | None = None
    # "external" (cloud egress — PHI-screened FAIL-CLOSED) | "in-boundary" (self-hosted).
    phi_boundary: str = "external"
    enabled: bool = False

    @classmethod
    def from_api(cls, data: dict[str, Any]) -> McpServerConfig:
        """Map an apps/api camelCase ``McpServerResponse`` onto this model (tolerant)."""
        return cls(
            id=str(data.get("id", "")),
            name=str(data.get("name", "")),
            base_url=str(data.get("baseUrl", "")),
            transport=data.get("transport") or "streamable-http",
            auth_ref=data.get("authRef"),
            tool_allowlist=data.get("toolAllowlist"),
            phi_boundary=data.get("phiBoundary") or "external",
            enabled=bool(data.get("enabled", False)),
        )


class HarnessPolicy(BaseModel):
    """Effective harness policy snapshot threaded through the deterministic loop.

    Read ONCE in the ``fetch_policy`` activity (I/O stays out of the workflow body)
    and carried through replay. Defaults mirror the harness code defaults so a
    code-default / partial response degrades safely.
    """

    model_config = ConfigDict(extra="ignore")

    entity_faithfulness_threshold: float = 1.0
    coverage_threshold: float = 0.8
    citation_presence_threshold: float = 1.0
    numeric_dose_threshold: float = 1.0
    groundedness_threshold: float = DEFAULT_GROUNDEDNESS_THRESHOLD
    safety_enabled: bool = True
    phi_enabled: bool = True
    phi_fail_closed: bool = True
    # removed safety_provider / safety_model. Their Prisma columns
    # were dropped, so apps/api no longer sends the keys — and keeping the fields would have
    # meant ``from_api`` resolving these two literals on every run: a hardcoded engine name and
    # model id with no reader, which rule 00 §Configuration Principles forbids. The guardrail
    # engine + model are resolved by ``apps/guardrail`` from the ``guardrail.safety``
    # AiRoutingPolicy default row (tenant -> SYSTEM, fail-closed); the harness only
    # supplies the text.
    # ``extra="ignore"`` above is what makes this replay-safe: a history recorded before the
    # drop still carries the keys and still decodes, they are simply ignored.
    # renamed these from smr_provider/smr_model. These payloads are
    # RECORDED IN TEMPORAL HISTORY, so a bare rename makes every pre-740 history fail
    # to decode ("Failed decoding arguments") on replay — or, on an ``extra="ignore"``
    # model, silently lose the selection. The legacy key is a VALIDATION alias ONLY:
    # nothing serializes it, so new histories record ``text_provider``/``text_model``
    # and only old ones are read through it. Remove once no pre-740 history can still
    # be replayed (rule 06 §Temporal — replay compatibility).
    text_provider: str | None = Field(
        default=None, validation_alias=AliasChoices("text_provider", "smr_provider")
    )
    text_model: str | None = Field(
        default=None, validation_alias=AliasChoices("text_model", "smr_model")
    )
    # LLM-as-judge selection resolved from the SYSTEM ``AiRoutingPolicy`` default
    # row for ``harness.judge`` (SUPER_ADMIN-owned). NULLABLE by design (like
    # ``text_provider``): ``None`` ⇒ the SYSTEM default is missing/disabled, and the
    # inferential pass FAILS CLOSED (degrades) rather than falling back to the
    # env ``HARNESS_JUDGE_PROVIDER``/``HARNESS_JUDGE_MODEL`` selection — env carries
    # only the judge CONNECTION config (base_url/api_key), never the selection.
    judge_provider: str | None = None
    judge_model: str | None = None
    # TASK-1188 J2 / C-6 — the judge candidate's locality as the gateway resolved it
    # (`judgeLocality`, else the row's `judgeDeploymentKind`). ``None`` ⇒ unknown ⇒ the judge's
    # PHI screen treats it as cloud. ADDITIVE-OPTIONAL: an old history decodes to None.
    judge_locality: str | None = None
    max_regen: int = 2
    gate_sla_seconds: int = 86_400
    gate_escalation_seconds: int = 43_200
    tool_allowlist: list[str] | None = None
    # the seven additive agentic loop knobs. NULLABLE by
    # design: ``None`` ⇒ the harness env/code default applies (per-field
    # fallthrough), so the loop overrides a runtime default ONLY when the policy
    # carries an explicit non-null value. Consumed via ``_resolve_flag`` in the
    # activities (ner-priors / atomic-fact / retrieval) and the workflow-body gate
    # merge (optimistic-delivery / max-edit-reruns); warm-start + regen-feedback
    # are carried for the same live-policy consumption.
    optimistic_delivery_enabled: bool | None = None
    atomic_fact_enabled: bool | None = None
    retrieval_enabled: bool | None = None
    # F-26 — parsed for payload/replay compatibility only; intentionally UNREAD by
    # the Python loop (grep-confirmed: no reference in workflows.py/activities.py).
    # The warm-start switch lives entirely on the TS side (prompt-assembly's
    # `resolveWarmStartEnabled` gate) — do not wire a second, competing
    # warm-start switch here; keep the field (removing it would break replay of any
    # history that recorded a non-null value).
    warm_start_enabled: bool | None = None
    # Per-run token budget from `agentic.context.tokenBudget.perRun`,
    # served on the effective policy. None ⇒ not configured (the gate keeps its
    # snapshotted default of 0 = unbounded).
    token_budget_per_run: int | None = None
    ner_priors_enabled: bool | None = None
    max_edit_reruns: int | None = None
    # TERMINAL gate-abandon bound, policy-driven (owner decision 2026-09-23,
    # TASK-1001 wave 5). NULLABLE by design, like ``max_edit_reruns``: ``None`` ⇒ no
    # opinion ⇒ the input/code default (``HarnessGateConfig.gate_max_escalations``,
    # 3) governs. A non-null value overrides that input default in the workflow's
    # gate merge — see the merge comment in workflows.py.
    gate_max_escalations: int | None = None
    regen_feedback_enabled: bool | None = None
    # MCP external-tools master switch. NULLABLE by design:
    # ``None`` ⇒ OFF (the whole MCP tool path stays dormant), so the feature is off
    # by default everywhere until a super admin flips this per-tenant knob AND the
    # referenced ``McpServer.enabled`` is true. ``mcp_servers`` carries the enabled
    # SYSTEM-shared registry rows the workflow resolves against (empty ⇒ nothing to call).
    mcp_tools_enabled: bool | None = None
    mcp_servers: list[McpServerConfig] = Field(default_factory=list)
    # TASK-876 — the RESOLVED TEXT_GENERATION fallback chain, verbatim as the gateway's worker
    # policy route ships it (the same `textFallback` shape `/internal/agents/resolve` carries).
    # Carried RAW so this model stays a snapshot and the walk lives in ONE place
    # (`interpreter/nodes/_text_fallback.py`), shared with the `core.agent` activity.
    # ADDITIVE-OPTIONAL: `None` ⇒ nothing to switch to, i.e. exactly the pre-876 behaviour, so an
    # old history still decodes and replays.
    text_fallback: dict[str, Any] | None = None
    version: int = 0

    @classmethod
    def from_api(cls, data: dict[str, Any]) -> HarnessPolicy:
        """Map the apps/api camelCase ``HarnessPolicyResponse`` onto this model.

        Tolerant of missing keys (uses this model's defaults) so a partial / code
        default response never crashes the loop — it degrades to the code defaults.
        """
        defaults = cls()

        def _get(camel: str, fallback: Any) -> Any:
            value = data.get(camel)
            return fallback if value is None else value

        return cls(
            entity_faithfulness_threshold=_get(
                "entityFaithfulnessThreshold", defaults.entity_faithfulness_threshold
            ),
            coverage_threshold=_get("coverageThreshold", defaults.coverage_threshold),
            citation_presence_threshold=_get(
                "citationPresenceThreshold", defaults.citation_presence_threshold
            ),
            numeric_dose_threshold=_get("numericDoseThreshold", defaults.numeric_dose_threshold),
            groundedness_threshold=_get("groundednessThreshold", defaults.groundedness_threshold),
            safety_enabled=_get("safetyEnabled", defaults.safety_enabled),
            phi_enabled=_get("phiEnabled", defaults.phi_enabled),
            phi_fail_closed=_get("phiFailClosed", defaults.phi_fail_closed),
            # text_provider/text_model are intentionally nullable (None => Text default).
            text_provider=data.get("textProvider"),
            text_model=data.get("textModel"),
            # judge selection is nullable pass-through (like text_*): a
            # null ``judgeProvider``/``judgeModel`` from apps/api means the SYSTEM
            # ``harness.judge`` default is missing → the inferential pass fails closed.
            # NO env fallback here (that would re-introduce env-based selection).
            judge_provider=data.get("judgeProvider"),
            judge_model=data.get("judgeModel"),
            judge_locality=candidate_locality(
                data.get("judgeLocality"), data.get("judgeDeploymentKind")
            ),
            max_regen=_get("maxRegen", defaults.max_regen),
            gate_sla_seconds=_get("gateSlaSeconds", defaults.gate_sla_seconds),
            gate_escalation_seconds=_get("gateEscalationSeconds", defaults.gate_escalation_seconds),
            tool_allowlist=data.get("toolAllowlist"),
            # nullable agentic knobs: pass the value through
            # verbatim (``data.get`` ⇒ None for missing/explicit-null), so ``None``
            # falls through to the harness env/code default at the consumption site.
            optimistic_delivery_enabled=data.get("optimisticDeliveryEnabled"),
            atomic_fact_enabled=data.get("atomicFactEnabled"),
            retrieval_enabled=data.get("retrievalEnabled"),
            warm_start_enabled=data.get("warmStartEnabled"),
            token_budget_per_run=data.get("tokenBudgetPerRun"),
            ner_priors_enabled=data.get("nerPriorsEnabled"),
            max_edit_reruns=data.get("maxEditReruns"),
            # nullable pass-through (like ``max_edit_reruns``): None ⇒ the
            # input/code default governs the terminal gate-abandon bound.
            gate_max_escalations=data.get("gateMaxEscalations"),
            regen_feedback_enabled=data.get("regenFeedbackEnabled"),
            # nullable MCP master switch (None ⇒ OFF) + the enabled
            # SYSTEM-shared registry rows. ``mcpServers`` is the registry snapshot the
            # fetch_policy activity attaches; missing/empty ⇒ no servers to resolve.
            mcp_tools_enabled=data.get("mcpToolsEnabled"),
            mcp_servers=[
                McpServerConfig.from_api(s)
                for s in (data.get("mcpServers") or [])
                if isinstance(s, dict)
            ],
            # the resolved fallback chain the worker policy route composes.
            # Absent (an older gateway, or nothing to switch to) ⇒ None ⇒ primary only.
            text_fallback=(
                data.get("textFallback") if isinstance(data.get("textFallback"), dict) else None
            ),
            version=_get("version", defaults.version),
        )

    def to_sensor_thresholds(self) -> SensorThresholds:
        """Build the computational-sensor thresholds from the policy.

        Uses ``model_construct`` so it stays deterministic/sandbox-safe (no env or
        ``.env`` reads) when invoked from the workflow body. ``citation_verify`` is
        not policy-driven yet, so it keeps the ``SensorThresholds`` default.
        """
        return SensorThresholds.model_construct(
            entity_faithfulness_threshold=self.entity_faithfulness_threshold,
            coverage_threshold=self.coverage_threshold,
            citation_presence_threshold=self.citation_presence_threshold,
            numeric_dose_threshold=self.numeric_dose_threshold,
            groundedness_threshold=self.groundedness_threshold,
        )


# ---------------------------------------------------------------------------
# Activity inputs (outputs reuse the services'/sensors' typed models)
# ---------------------------------------------------------------------------


class ExtractEntitiesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    # OPTIONAL out-of-band ref to ``text``, alongside the inline
    # field. The activity resolves inline-or-ref at entry (ref set ⇒ dereference; ref
    # absent ⇒ use ``text``). Additive-optional ⇒ replay-safe. Set on the NOTE-NER call
    # when the note was offloaded by ``generate``; the transcript-NER call carries the
    # (future) ``HarnessDocWorkflowInput.transcript_ref``.
    text_ref: ClaimCheckRef | None = None
    language: str = "en"
    # NER-priors reuse. The TRANSCRIPT extraction sets
    # ``reuse_priors=True`` (+ the ids) so the activity may reuse already-persisted
    # CODED NamedEntity rows as the transcript entities instead of re-running
    # the cold NLP pass — the note-NER calls leave these unset. Additive-optional with
    # safe defaults ⇒ no new workflow command, replay-safe (the activity does the
    # non-deterministic load; an old replay history schedules ``extract_entities``
    # exactly as before). The reuse is gated inside the activity by
    # the effective ``HarnessPolicy.nerPriorsEnabled`` (null ⇒ OFF; TASK-882) and only fires when a prior carries an
    # ontology code, so it is inert until coded entities are actually persisted elsewhere.
    reuse_priors: bool = False
    consultation_id: str | None = None
    tenant_id: str | None = None
    # per-run NER-priors flag threaded from the effective
    # policy (``HarnessPolicy.nerPriorsEnabled``). None ⇒ the code default (OFF) — TASK-882
    # removed the env fallback. Additive-optional ⇒ replay-safe; no new workflow command.
    ner_priors_enabled: bool | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class EntitiesResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entities: list[NEREntity] = Field(default_factory=list)
    # True when ``entities`` were REUSED from persisted coded priors
    # (the cold NLP pass was skipped). The workflow reads this to skip the redundant
    # re-persist of the already-existing rows. Additive-optional ⇒ an old replay
    # history's recorded result deserializes it to False (the cold-path semantics),
    # replay-safe.
    reused: bool = False


class CallMcpToolInput(BaseModel):
    """Input for the ``call_mcp_tool`` activity.

    The workflow resolves the server from the policy snapshot and threads it here
    with the tenant policy allowlist so the activity enforces the intersection
    (``policy_tool_allowlist`` ∩ ``server.tool_allowlist``) and the fail-closed PHI
    egress screen (when the server is ``phi_boundary="external"``) BEFORE any
    network call. Additive-optional trajectory context (workflow-owned seq).
    """

    model_config = ConfigDict(extra="forbid")

    server: McpServerConfig
    tool: str
    args: dict[str, Any] = Field(default_factory=dict)
    # The tenant's HarnessPolicy.toolAllowlist (None ⇒ no tenant restriction; the
    # server allowlist still applies). Intersected with the server allowlist.
    policy_tool_allowlist: list[str] | None = None
    # PHI egress policy snapshot (mirrors the generate/inferential egress guard).
    phi_enabled: bool = True
    phi_fail_closed: bool = True
    # (consent-abac Phase 4) — consent-gate identity. ADDITIVE-OPTIONAL:
    # None on an old/legacy input makes the activity treat consent as
    # UNAVAILABLE (fail-closed, but distinguishable from a genuine denial —
    # R4) rather than raise a TypeError. No new workflow command, replay-safe.
    tenant_id: str | None = None
    external_patient_id: str | None = None
    consultation_id: str | None = None
    trajectory: TrajectoryContext | None = None


class McpToolCallResult(BaseModel):
    """Result of a ``call_mcp_tool`` activity (degrade-safe, never leaks secrets)."""

    model_config = ConfigDict(extra="forbid")

    ok: bool = False
    server: str = ""
    tool: str = ""
    # Inline tool result text (empty when offloaded to the claim-check store).
    content: str = ""
    # Claim-check ref when the result exceeded the size cap and was offloaded.
    content_ref: ClaimCheckRef | None = None
    # True when a server/transport error degraded the call — the workflow OR-s this
    # into ``reduced_assurance`` and NEVER crashes the loop.
    degraded: bool = False
    # True when claim-check was disabled but the result exceeded the cap and was truncated.
    truncated: bool = False
    # Coarse failure code for the trajectory step (never carries secret material).
    error_code: str | None = None


class PersistEntitiesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    context_item_id: str | None = None
    entities: list[NEREntity] = Field(default_factory=list)
    user_id: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class AssembleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    template: str | None = None
    dna_style_id: str | None = None
    conversation_language: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None
    # The plan a run was started with (``note_plan_ref.plan_id``): ``assemble`` reuses its blocks
    # instead of composing a second plan. ADDITIVE-OPTIONAL: None on every run without a plan.
    note_plan_id: str | None = None


class RegenFinding(BaseModel):
    """one failed sensor's critique for the next regen iteration.

    Carries the sensor ``sensor`` (name), the ``failing_claims`` it flagged, and
    a short, model-readable ``expected_fix`` instruction. Data-only (no PHI note
    text — only the already-surfaced claim refs the sensor produced).
    """

    model_config = ConfigDict(extra="forbid")

    sensor: str
    failing_claims: list[str] = Field(default_factory=list)
    expected_fix: str = ""


class RegenFeedback(BaseModel):
    """the prior iteration's aggregated critique threaded into regen.

    Additive-optional on :class:`GenerateInput`; reconstructed deterministically
    from recorded sensor outputs on replay (absent on legacy histories ⇒ None ⇒
    byte-identical no-feedback prompt), so it adds no new workflow command.
    """

    model_config = ConfigDict(extra="forbid")

    findings: list[RegenFinding] = Field(default_factory=list)


class SegmentCitationRef(BaseModel):
    """one transcript-segment citation ref for finalize StrictCitations.

    PHI-safe: id + short speaker/time/ordinal hints only — never segment plaintext.
    Threaded as an additive-optional list on :class:`GenerateInput`; empty/absent
    ⇒ no segment citation block (byte-identical to before), replay-safe.
    """

    model_config = ConfigDict(extra="forbid")

    id: str
    speaker: str | None = None
    t0_ms: int | None = None
    t1_ms: int | None = None
    idx: int | None = None


class GenerateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str
    system_prompt: str | None = None
    # the tenant this work belongs to, forwarded as `X-Tenant-Id` on the
    # outbound Text call. ADDITIVE-OPTIONAL (default "") so an old history still
    # deserializes and replays; going forward every workflow populates it. An empty
    # value reaching `TextClient.generate` is a CALLER defect and raises there rather
    # than silently resolving the platform default.
    tenant_id: str = ""

    # OPTIONAL out-of-band refs for the (large) prompts, carried
    # alongside the inline fields. The ``generate`` activity resolves inline-or-ref at
    # entry before the PHI-egress guard + Text call. Additive-optional ⇒ replay-safe (an
    # old input deserializes them to None ⇒ the inline prompt path, byte-identical).
    prompt_ref: ClaimCheckRef | None = None
    system_prompt_ref: ClaimCheckRef | None = None
    # The RAG StrictCitations block to append AFTER the (resolved) user prompt.
    # Moved off the workflow body (which previously concatenated it) so the workflow can
    # thread the small prompt REF instead of the concatenated blob; the ``generate``
    # activity folds it in before the PHI-egress guard. Default "" ⇒ no append (the
    # retrieval-off common case, byte-identical to a plain prompt), replay-safe.
    prompt_block: str = ""
    response_format: dict[str, Any] | None = None
    hyperparameters: dict[str, Any] = Field(default_factory=dict)
    provider: str | None = None
    model: str | None = None
    # TASK-876 — the run-effective TEXT fallback chain, snapshotted from the policy at workflow
    # start (like ``phi_enabled``) so the activity's walk is deterministic across replay. The
    # workflow reads it from deterministic workflow state and never resolves anything itself.
    # ADDITIVE-OPTIONAL with a safe default: an old input deserializes it to None ⇒ the activity
    # runs the primary alone, byte-identical to before ⇒ no new workflow command, replay-safe.
    text_fallback: dict[str, Any] | None = None
    # The run-effective PHI egress policy, snapshotted from the harness
    # policy at workflow start so the guard in the ``generate`` activity is
    # deterministic across replay. Defaults mirror the fail-closed code default, so
    # an unset/legacy input still enforces the guard. Optional with safe defaults ⇒
    # no new workflow command, replay-safe (same additive-field precedent as elsewhere
    # in this module).
    phi_enabled: bool = True
    phi_fail_closed: bool = True
    # critique-informed regen. ADDITIVE-OPTIONAL: the prior iteration's
    # failed-sensor findings, appended to the prompt as a corrective suffix on a
    # regen iteration. None (the default, and every FIRST iteration) ⇒ the prompt
    # is byte-identical to before ⇒ no new workflow command, replay-safe.
    regen_feedback: RegenFeedback | None = None
    # segment StrictCitations. ADDITIVE-OPTIONAL: when the caller
    # supplies transcript-segment refs, ``generate`` folds a ``[[seg:<id>]]``
    # instruction + allowed-id list into the prompt (PHI-safe hints only).
    # Empty (default, and every legacy history) ⇒ byte-identical to before ⇒
    # no new workflow command, replay-safe.
    segment_citations: list[SegmentCitationRef] = Field(default_factory=list)
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class RetrieveContextInput(BaseModel):
    """Inputs for the ``retrieve_context`` activity (flag-gated, degrade-safe).

    The activity builds the hybrid query from the extracted ``entities``; the
    ``tenant_id`` is the load-bearing isolation scope (only that tenant's APPROVED
    chunks are retrievable).
    """

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    entities: list[NEREntity] = Field(default_factory=list)
    # per-run retrieval override threaded from the effective
    # policy. None ⇒ the activity falls through to ``HARNESS_RETRIEVAL_ENABLED``
    # (env default). Additive-optional ⇒ replay-safe; no new workflow command.
    retrieval_enabled: bool | None = None
    # (consent-abac Phase 4) — consent-gate identity. See
    # CallMcpToolInput's field comment: ADDITIVE-OPTIONAL, None ⇒ UNAVAILABLE
    # (fail-closed) rather than a crash.
    external_patient_id: str | None = None
    consultation_id: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class RetrievedContext(BaseModel):
    """Output of ``retrieve_context``: the reranked chunks + the StrictCitations block.

    ``degraded`` is True when a retrieval backend (embeddings/Qdrant/reranker) was
    down — the workflow turns that into reduced assurance (generation still proceeds
    on whatever context exists, which on degrade is empty). ``prompt_block`` is the
    ready-to-append Knowledge Context (empty when there is nothing to cite).
    """

    model_config = ConfigDict(extra="forbid")

    chunks: list[RetrievedChunk] = Field(default_factory=list)
    degraded: bool = False
    prompt_block: str = ""


class DispatchBatchTranscriptionInput(BaseModel):
    """Inputs for the dispatch_batch_transcription activity.

    ``agent_slug`` is the SPEECH_TO_TEXT agent the workflow's ``core.agent`` node
    names. apps/api resolves it (``AsrAgentResolverService``) into the
    ``ResolvedAsrSpec`` the job runs on — TASK-1006 retired the ``AsrPipeline``
    id this field used to carry. ``consultation_id`` doubles as the idempotency
    correlation key: apps/api reuses an existing non-terminal BATCH job for the
    same consultation and resolved agent version instead of dispatching a second
    one, so a retried/re-delivered activity attempt is safe as-is.
    """

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    agent_slug: str
    audio_uri: str
    consultation_id: str | None = None
    media_id: str | None = None
    language: str | None = None
    # Bounded terminal-state poll. Platform-capped ("tenants tighten, never
    # exceed" — design.md); the activity itself owns the ceiling, never Temporal's
    # own StartToClose (which would abandon the dispatched job mid-transcription
    # rather than surface a clean timeout).
    poll_interval_seconds: float = 5.0
    poll_timeout_seconds: float = 900.0


class DispatchBatchTranscriptionOutput(BaseModel):
    """Output of ``dispatch_batch_transcription``: the terminal job state."""

    model_config = ConfigDict(extra="forbid")

    job_id: str
    status: str
    progress: int = 0
    error_message: str | None = None
    error_code: str | None = None
    # True when the poll ceiling was hit before the job reached a terminal
    # state — the job is still QUEUED/PROCESSING on apps/api, not failed; the
    # caller decides whether to keep polling in a follow-up activity or
    # surface a timeout to the workflow.
    timed_out: bool = False


class SpeechSynthesisInput(BaseModel):
    """Inputs for the dispatch_speech_synthesis activity ( lane B, step 5).

    The TTS mirror of :class:`DispatchBatchTranscriptionInput`, and deliberately the same
    SHAPE: harness names what it wants by REFERENCE and apps/api resolves it. ``voice`` is an
    identifier within the tenant's resolved voice catalogue — never a provider voice name, never
    an endpoint, never a credential. Which provider serves it, on whose key, comes off the
    tenant's ``TenantTtsConfig`` routing chains and ``AiProviderConnection`` rows on the gateway
    side, through the standard tenant → SYSTEM cascade the harness holds no handle to.

    There is no ``consultation_id`` idempotency correlator here, unlike the STT input: synthesis
    creates no job row to deduplicate against. It is a pure function of (text, voice, format,
    speed), and the artifact key is the sha256 of the AUDIO, so a retried activity attempt
    re-synthesises and writes to the SAME content-addressed key — idempotent by construction
    rather than by bookkeeping.
    """

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    text: str
    voice: str
    # `format` shadows no builtin here but reads badly next to `response_format` on the wire;
    # named for the node's own config key so the two are greppable together.
    audio_format: str | None = None
    speed: float | None = None
    language: str | None = None


class SpeechSynthesisResult(BaseModel):
    """Output of ``dispatch_speech_synthesis``: the synthesised audio, in order.

    ``chunks`` is a LIST rather than one blob because the delta lane replays them in the order
    apps/tts produced them — a browser can start playing the first frame before the last one
    exists. The concatenation is the artifact.

    **This model never becomes an activity RESULT.** ``dispatch_speech_synthesis`` is called as a
    plain coroutine from inside ``interpreter.core_agent``'s speech path (exactly as its
    transcription path calls ``dispatch_batch_transcription``), so the bytes live and die as a
    local variable inside one activity body. What Temporal records is the claim-check ref the node returns.
    """

    model_config = ConfigDict(extra="forbid")

    chunks: list[bytes] = Field(default_factory=list)
    content_type: str = "application/octet-stream"
    provider: str | None = None
    characters: int = 0

    @property
    def audio(self) -> bytes:
        """The whole artifact — every chunk, in order."""
        return b"".join(self.chunks)


class RunSensorsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note_text: str
    transcript_text: str = ""
    # OPTIONAL out-of-band refs for the (large) note + transcript,
    # alongside the inline fields. The activity resolves inline-or-ref at entry. Additive-
    # optional ⇒ replay-safe (an old input ⇒ None ⇒ inline path). ``note_text_ref`` is set
    # when ``generate`` offloaded the note; ``transcript_text_ref`` threads the (future)
    # transcript ref.
    note_text_ref: ClaimCheckRef | None = None
    transcript_text_ref: ClaimCheckRef | None = None
    note_entities: list[NEREntity] = Field(default_factory=list)
    transcript_entities: list[NEREntity] = Field(default_factory=list)
    response_format: dict[str, Any] | None = None
    transcript_context_item_id: str | None = None
    # The chunk ids the retriever surfaced for this generation, used to
    # map the model's StrictCitations markers onto each claim's knowledgeChunkIds.
    retrieved_chunk_ids: list[str] = Field(default_factory=list)
    # The consultation's own persisted transcript-segment ids (from
    # ``assemble``'s ``segment_citations``), used to extract + validate the
    # model's `[[seg:<id>]]` StrictCitations markers server-side so
    # ``citation_presence`` can credit marker-evidenced statements. ADDITIVE-
    # OPTIONAL (default ``[]``) ⇒ replay-safe: an old recorded input deserializes
    # to no allowed ids, so no marker is ever credited on replay (byte-identical
    # to the pre-existing degrade path).
    allowed_segment_ids: list[str] = Field(default_factory=list)
    # Policy-driven computational thresholds (None => the sensors' own
    # env-driven ``SensorThresholds`` defaults).
    thresholds: SensorThresholds | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class RunInferentialSensorsInput(BaseModel):
    """Inputs for the ``run_inferential_sensors`` activity.

    The activity builds the judge + Granite client itself (model calls live in the
    activity, never the workflow); it only needs the generated note (safety screen),
    the transcript, and the provenance ``citationsMap`` (per-claim groundedness).
    """

    model_config = ConfigDict(extra="forbid")

    note_text: str
    transcript_text: str = ""
    # OPTIONAL out-of-band refs for the (large) note + transcript,
    # alongside the inline fields; the activity resolves inline-or-ref at entry. Additive-
    # optional ⇒ replay-safe. ``note_text_ref`` is set when ``generate`` (or the edited
    # note) was offloaded; ``transcript_text_ref`` threads the (future) transcript ref.
    note_text_ref: ClaimCheckRef | None = None
    transcript_text_ref: ClaimCheckRef | None = None
    citations_map: dict[str, Any] = Field(default_factory=dict)
    # Retrieved chunk id -> chunk text, so the citation-verify sensor
    # can entail each cited claim against ONLY its cited chunk(s).
    knowledge_chunks: dict[str, str] = Field(default_factory=dict)
    # OPTIONAL per-chunk out-of-band refs (chunk id -> ref) for the
    # (large) knowledge chunk texts, alongside ``knowledge_chunks``. The activity merges
    # inline + resolved-ref chunks at entry. Additive-optional ⇒ replay-safe (an old input
    # ⇒ {} ⇒ the pure-inline chunk path).
    knowledge_chunks_ref: dict[str, ClaimCheckRef] = Field(default_factory=dict)
    # Live policy injection: the groundedness pass threshold + the safety toggle.
    # ``safety_enabled=False`` skips the Granite safety screen entirely.
    groundedness_threshold: float = DEFAULT_GROUNDEDNESS_THRESHOLD
    safety_enabled: bool = True
    # run-effective LLM-as-judge selection, snapshotted from the policy
    # (``harness.judge`` SYSTEM default) at workflow start so the activity builds the
    # judge deterministically across replay. NULLABLE: ``None`` ⇒ no SYSTEM judge
    # selection → the pass FAILS CLOSED (degrades) instead of using the env judge
    # selection (env carries only base_url/api_key connection config). Additive-
    # optional defaults ⇒ replay-safe (an old input deserializes them to None).
    judge_provider: str | None = None
    judge_model: str | None = None
    # TASK-1188 J2 — the judge candidate's locality, snapshotted with the selection. Only
    # ``"local"`` skips the judge's PHI screen; ``None`` (an old history, or a gateway that
    # sent none) is cloud. Additive-optional ⇒ replay-safe; no new workflow command.
    judge_locality: str | None = None
    # per-run atomic-fact flag threaded from the effective
    # policy (``HarnessPolicy.atomicFactEnabled``). None ⇒ the code default (OFF) — TASK-882
    # removed the env fallback. Additive-optional ⇒ replay-safe; no new workflow command.
    atomic_fact_enabled: bool | None = None
    # The run-effective PHI egress policy, snapshotted from the harness
    # policy at workflow start so the guard in ``run_inferential_sensors`` is
    # deterministic across replay (defaults mirror the fail-closed code default).
    # Optional with safe defaults ⇒ no new workflow command, replay-safe.
    phi_enabled: bool = True
    phi_fail_closed: bool = True
    # Live per-claim assurance feed. Populated ONLY
    # at the optimistic ASSURANCE call site; when ``live_assurance`` is True and the
    # ids are present, the activity streams each groundedness claim verdict to apps/api
    # as it resolves. Optional with safe defaults ⇒ the legacy call site (and any
    # earlier replay history) schedules the activity exactly as before; the per-claim
    # publish lives entirely in (non-deterministic) activity code, so it is replay-safe.
    live_assurance: bool = False
    consultation_id: str | None = None
    tenant_id: str | None = None
    job_id: str | None = None
    # Workflow-threaded, data-only verdict cache. Content-addressed
    # {claim_verdict_key: supported} carried in from earlier inferential passes; the activity
    # seeds its cache from this and re-judges only cache-missing (changed) claims, reusing the
    # rest byte-identically. Additive-optional default ⇒ no new workflow command, no
    # ``workflow.patched()``; an old replay history without it defaults to {}. Held only in
    # workflow history (data-only) — never persisted to an external store (an L3 external
    # store is default-OFF).
    prior_verdicts: dict[str, bool] = Field(default_factory=dict)
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None
    # TASK-1107 lane E2 — the NotePlan the note was written from (a PHI-free POINTER; the plan
    # stays in apps/api's Redis). The activity fetches it and judges groundedness against the
    # plan's source blocks — results, uploaded audio, ledger, earlier encounters — instead of
    # the transcript alone. None (no plan, or a history recorded before it) ⇒ the transcript.
    # Data only: no new workflow command, replay-safe.
    note_plan_ref: NotePlanRef | None = None


class InferentialRunOutput(BaseModel):
    """Result of one inferential pass: the raw sensor results + a guardrail-decision
    map + the extracted ``ragTriadScore`` + a degraded marker.

    ``guardrail_decisions`` is persisted as ``SummaryMeta.guardrailDecisions``
    (and embedded in the ``SENSOR_RUN`` WORM audit). ``degraded`` is True when any
    inferential backend was unavailable — the workflow turns that into
    ``reduced_assurance`` (and excludes the degraded result from the aggregate).
    """

    model_config = ConfigDict(extra="forbid")

    results: list[SensorResult] = Field(default_factory=list)
    guardrail_decisions: dict[str, Any] = Field(default_factory=dict)
    rag_triad_score: float | None = None
    degraded: bool = False
    # The verdict cache populated by this pass (seed ∪ newly-judged), returned so
    # the workflow can thread it into the next regen pass's ``prior_verdicts``. Additive-optional
    # ⇒ replay-safe; an old history without this field deserializes it to {}.
    verdict_cache: dict[str, bool] = Field(default_factory=dict)


# The early-persist phase discriminator. Mirrors the
# apps/api ``HARNESS_DRAFT_PHASE.EARLY`` (``HarnessDraftRequest.phase``): the harness
# sends this value on the optimistic early persist so apps/api withholds the verdict
# (status ``DRAFT_PENDING_SENSORS``, GENERATE-only audit). Absent ⇒ legacy single-shot.
HARNESS_DRAFT_PHASE_EARLY = "DRAFT_PENDING_SENSORS"


class PersistDraftInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    content: str
    # OPTIONAL out-of-band ref to the (large) draft ``content``,
    # alongside the inline field. The activity resolves inline-or-ref at entry, then POSTs
    # the fully-materialized note to apps/api (the persist contract is unchanged — apps/api
    # still receives the real content). Additive-optional ⇒ replay-safe.
    content_ref: ClaimCheckRef | None = None
    user_id: str | None = None
    job_id: str | None = None
    model_name: str | None = None
    model_version: str | None = None
    sensor_scores: dict[str, Any] | None = None
    citations_map: dict[str, Any] | None = None
    # Inferential guardrails: persisted as SummaryMeta.guardrailDecisions;
    # reduced_assurance=True appends the REDUCED_ASSURANCE WORM event on apps/api.
    guardrail_decisions: dict[str, Any] | None = None
    reduced_assurance: bool | None = None
    entity_faithfulness_score: float | None = None
    coverage_score: float | None = None
    rag_triad_score: float | None = None
    prompt_template_id: str | None = None
    prompt_version: str | None = None
    dna_style_id: str | None = None
    gate_decision: str | None = None
    is_auto_generated: bool | None = None
    # Optimistic delivery discriminator. None (legacy)
    # ⇒ single-shot persist (full scores, PENDING_REVIEW). ``DRAFT_PENDING_SENSORS``
    # ⇒ early persist: readable draft now, verdict withheld, assurance deferred to
    # ``finalize_assurance``.
    phase: str | None = None
    # DNA redaction/rewrite AUDIT marker (gated behind the
    # ``task-551-redaction-audit`` workflow era). ``redaction_applied`` is the
    # plaintext queryable marker (the transform ran AND changed the note);
    # ``redaction_manifest`` is the compact audit summary (rule ids, actions, span
    # counts — NEVER removed PHI plaintext) persisted encrypted on SummaryMeta.
    # Both None on every pre-audit-era history ⇒ ``_prune`` drops them ⇒ the persist
    # body is byte-identical, so the audit change is replay-safe when the era is off.
    redaction_applied: bool | None = None
    redaction_manifest: dict[str, Any] | None = None
    # The NotePlan coverage result (``CoverageResultV1`` wire shape) when the draft came from a
    # plan. ADDITIVE-OPTIONAL: None ⇒ pruned from the persist body ⇒ byte-identical POST.
    coverage: dict[str, Any] | None = None
    # TASK-1181 - the output-language guard verdict apps/text reported for this note. ADDITIVE-
    # OPTIONAL: None => pruned from the persist body => byte-identical POST (replay-safe).
    output_language_status: str | None = None
    # The note-level run-record stats (``NOTE_GENERATE`` / ``NOTE_SECTION_REGEN``) of a plan
    # execution. The persist stamps them, with the persisted note id + version, as ONE extra
    # NODE step — the only point where the note's identity is known. None ⇒ no step.
    note_run_stats: dict[str, Any] | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class ExecuteNotePlanInput(BaseModel):
    """Inputs for the ``execute_note_plan`` activity (the plan-driven ``generate``)."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str
    note_plan_ref: NotePlanRef
    # The assembled sampling knobs (temperature / top_p) — the model and the per-call output
    # cap come from the plan itself, never from here.
    hyperparameters: dict[str, Any] = Field(default_factory=dict)
    # The prior iteration's failed-sensor critique; rendered into the shared prefix, so every
    # call of the plan still ends with its own directive.
    regen_feedback: RegenFeedback | None = None
    trajectory: TrajectoryContext | None = None
    # The run's RESOLVED `textFallback` block, raw (the one `GenerateInput` carries). A plan call
    # switches only to a candidate serving the PLAN's model (`note_plan/fallback.py`).
    # ADDITIVE-OPTIONAL: `None` ⇒ no switch, exactly the behaviour before it existed.
    text_fallback: dict[str, Any] | None = None
    # TASK-1078 — a superseding run: sample at no less than the platform regenerate floor
    # (``services/note_plan/regen_sampling.py``). ADDITIVE-OPTIONAL: False ⇒ unchanged.
    vary_sampling: bool = False


class ExecuteNotePlanResult(BaseModel):
    """The executed plan: the merged note as a generation, plus its coverage."""

    model_config = ConfigDict(extra="forbid")

    generation: TextGenerationResult
    # ``CoverageResultV1`` wire shape (camelCase).
    coverage: dict[str, Any] | None = None
    note_run_stats: dict[str, Any] | None = None
    # TASK-1181 - one output-language guard verdict for the merged note (worst of its calls).
    # ADDITIVE-OPTIONAL (default None) => replay-safe: an older recorded result reads None.
    output_language_status: str | None = None


class FinalizeAssuranceInput(BaseModel):
    """Inputs for the ``finalize_assurance`` activity (second phase of optimistic delivery).

    The optimistic path delivers the readable draft early (``persist_draft`` with
    ``phase=DRAFT_PENDING_SENSORS``) and then runs the costly inferential pass as
    assurance. This payload carries the resulting verdict to apps/api, which
    backfills the early ``SummaryMeta`` (inferential scores + ``gateDecision`` +
    ``assuranceCompletedAt``), flips ``DRAFT_PENDING_SENSORS → PENDING_REVIEW``, and
    records the deferred ``SENSOR_RUN`` (+ ``REDUCED_ASSURANCE``) WORM audit.
    ``context_item_id`` is the RAW_SUMMARY persisted in the early phase (the target).

    ``context_item_version_id`` is set when a clinician EDIT
    re-bound assurance to an edited MODIFIED_SUMMARY version (None ⇒ the verdict
    binds to the originally delivered draft). apps/api stamps the verdict on that
    version so a late edit is assured against the note the clinician actually has.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    job_id: str | None = None
    context_item_id: str
    context_item_version_id: str | None = None
    sensor_scores: dict[str, Any] | None = None
    citations_map: dict[str, Any] | None = None
    guardrail_decisions: dict[str, Any] | None = None
    reduced_assurance: bool | None = None
    rag_triad_score: float | None = None
    gate_decision: str | None = None
    model_name: str | None = None
    model_version: str | None = None
    prompt_template_id: str | None = None
    prompt_version: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class RetractDraftInput(BaseModel):
    """Inputs for the ``retract_draft`` activity (optimistic-delivery retraction net).

    When the optimistic path's post-delivery assurance FLAGs, the delivered
    ``DRAFT_PENDING_SENSORS`` draft is RETRACTED instead of silently backfilling the FLAG
    verdict: apps/api marks the draft ``RETRACTED``, writes the WORM audit (carrying the
    FLAG verdict + the offending atomic/claim refs so the retraction is explainable), and
    surfaces a clinician-facing retraction event. Idempotent on the apps/api side (a
    retried retraction re-marks the same terminal state without double-writing).
    ``context_item_version_id`` binds the retraction to the clinician-edited version when
    an edit re-bound assurance (mirrors ``finalize_assurance``); None ⇒ the delivered draft.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    job_id: str | None = None
    context_item_id: str
    context_item_version_id: str | None = None
    gate_decision: str | None = None
    reason: str = "assurance_flag"
    claims_flagged: list[str] = Field(default_factory=list)
    sensor_scores: dict[str, Any] | None = None
    guardrail_decisions: dict[str, Any] | None = None
    reduced_assurance: bool | None = None
    rag_triad_score: float | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class RecordGateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    decision: str | None = None
    gate_decision: str | None = None
    context_item_version_id: str | None = None
    attestation_hash: str | None = None
    clinician_id: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class EscalateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    reason: str
    job_id: str | None = None
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class EscalateResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    escalated: bool = False


# ---------------------------------------------------------------------------
# Live progress feed
# ---------------------------------------------------------------------------

# Stage catalog: (key, label) in run order; ordinal = index + 1. The keys/labels
# are the public UI contract relayed verbatim over SSE — no PHI, ever.
HARNESS_PROGRESS_STAGES: tuple[tuple[str, str], ...] = (
    ("extracting_information", "Extracting key information"),
    ("assembling_context", "Assembling context"),
    ("drafting_note", "Drafting the note"),
    ("running_safety_sensors", "Running safety sensors"),
    ("finalizing_draft", "Finalizing the draft"),
)

# Terminal pseudo-stage: tells the API to mark everything completed and close
# the SSE stream (`closed: true`). Emitted after the draft persists.
HARNESS_PROGRESS_TERMINAL_STAGE = "completed"
HARNESS_PROGRESS_TERMINAL_LABEL = "Draft ready for review"

# Failure terminal pseudo-stage: emitted best-effort when
# the workflow fails, so the API marks the active stage `failed` and closes
# the SSE stream instead of freezing on a stale `active` snapshot.
HARNESS_PROGRESS_FAILED_STAGE = "failed"
HARNESS_PROGRESS_FAILED_LABEL = "Documentation generation failed"


class ReportProgressInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    stage: str
    label: str
    ordinal: int
    total: int
    job_id: str | None = None


class ReportProgressResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reported: bool = False


# ---------------------------------------------------------------------------
# DNA redaction/rewrite — a separate, auditable post-generation transform
# ---------------------------------------------------------------------------


class ApplyRedactionInput(BaseModel):
    """Inputs for the ``apply_redaction`` activity.

    ADDITIVE-OPTIONAL everywhere: an empty ``rules`` list (the default, and every
    legacy history) makes the transform a no-op — byte-identical to the prior
    behaviour — so the workflow insertion is safe behind its ``workflow.patched``
    era. The note is threaded inline-or-ref (same claim-check contract as the other
    text-carrying activities); the Text fields drive the OPTIONAL semantic-rewrite pass.
    """

    model_config = ConfigDict(extra="forbid")

    note_text: str
    note_text_ref: ClaimCheckRef | None = None
    rules: list[RedactionRule] = Field(default_factory=list)
    # the tenant this work belongs to, forwarded as `X-Tenant-Id` on the
    # outbound Text call. ADDITIVE-OPTIONAL (default "") so an old history still
    # deserializes and replays; going forward every workflow populates it. An empty
    # value reaching `TextClient.generate` is a CALLER defect and raises there rather
    # than silently resolving the platform default.
    tenant_id: str = ""

    # Text context for the optional semantic-rewrite pass (rewrite rules with NO
    # literal replacement). The PHI-egress guard + idempotency key mirror ``generate``.
    response_format: dict[str, Any] | None = None
    provider: str | None = None
    model: str | None = None
    phi_enabled: bool = True
    phi_fail_closed: bool = True
    # ADDITIVE-OPTIONAL trajectory context (see TrajectoryContext).
    trajectory: TrajectoryContext | None = None


class ApplyRedactionResult(BaseModel):
    """Output of ``apply_redaction``: the transformed note + its audit manifest.

    ``failed_closed`` is True when the transform could NOT be confirmed (a
    malformed rule reached the engine, or the required Text rewrite pass failed).
    The workflow turns ``failed_closed`` into a forced FLAG — a note the doctor
    expected redacted must never slip through silently. The manifest carries spans
    + counts only, NEVER removed PHI plaintext.
    """

    model_config = ConfigDict(extra="forbid")

    text: str
    text_ref: ClaimCheckRef | None = None
    changed: bool = False
    failed_closed: bool = False
    manifest: RedactionManifest = Field(default_factory=RedactionManifest)


# ---------------------------------------------------------------------------
# Consultation loop — the durable, per-consultation orchestrator
#
# Every payload here is ADDITIVE: nothing in this section is read by
# ``HarnessDocWorkflow``, whose body is frozen. The loop composes
# that workflow as an unmodified CHILD instead of editing it.
# ---------------------------------------------------------------------------

# The action registry vocabulary. These seven keys are canonical, defined
# gateway-side by (``AGENT_ACTION_KEYS`` in
# ``packages/applications/src/services/departmentAgent/constants.ts``) and
# mirrored here so the two ends of the wire cannot drift silently. An agent's
# ``alwaysActions``/``neverActions`` may name only these.
LOOP_ACTION_LIVEDOC_START = "livedoc.start"
LOOP_ACTION_LIVEDOC_STOP = "livedoc.stop"
LOOP_ACTION_VISION_EXTRACT_TEXT = "vision.extract_text"
LOOP_ACTION_DOCUMENT_EXTRACT_TEXT = "document.extract_text"
LOOP_ACTION_NLP_EXTRACT_ENTITIES = "nlp.extract_entities"
LOOP_ACTION_HARNESS_FINALIZE = "harness.finalize"
LOOP_ACTION_CLIENT_EMIT = "client.emit"

# the ENDPOINT STAGE's three later action keys. These are the SAME strings as the endpoint
# `trigger: 'on-end'` node types in `packages/workflow-contract/src/node-registry.ts` (which
# since TASK-882 also cover `livedoc.stop` and `harness.finalize`), and that is the point: the
# endpoint chain a graph declares is a list of these keys, whether the consultation runs on the
# legacy loop (which dispatches them here) or on an authored graph (which dispatches them through
# the interpreter). Two vocabularies for one stage is how the hardcoded `endingActionsBase`
# literal survived as long as it did.
LOOP_ACTION_SESSION_TIMEOUT = "session.timeout"
LOOP_ACTION_SUMMARY_FINALIZE = "summary.finalize"
LOOP_ACTION_FEEDBACK_CAPTURE = "feedback.capture"

LOOP_ACTION_KEYS: tuple[str, ...] = (
    LOOP_ACTION_LIVEDOC_START,
    LOOP_ACTION_LIVEDOC_STOP,
    LOOP_ACTION_VISION_EXTRACT_TEXT,
    LOOP_ACTION_DOCUMENT_EXTRACT_TEXT,
    LOOP_ACTION_NLP_EXTRACT_ENTITIES,
    LOOP_ACTION_HARNESS_FINALIZE,
    LOOP_ACTION_CLIENT_EMIT,
    LOOP_ACTION_SESSION_TIMEOUT,
    LOOP_ACTION_SUMMARY_FINALIZE,
    LOOP_ACTION_FEEDBACK_CAPTURE,
)

# Loop-event types published on ``consultation:loop:{id}`` (the SSE plane).
LOOP_EVENT_ACTION_DISPATCHED = "action.dispatched"
LOOP_EVENT_ACTION_SKIPPED = "action.skipped"

# Reasons carried on ``action.skipped`` — a skipped action is always OBSERVABLE.
LOOP_SKIP_DEPTH_CAP = "depth_cap"
LOOP_SKIP_BUDGET_EXHAUSTED = "budget_exhausted"
LOOP_SKIP_UNSUPPORTED_ACTION = "unsupported_action"

# an ENDPOINT action whose bounded retries were exhausted. Its own reason rather than
# a reuse of `unsupported_action`: an action the platform does not implement and an action that
# implements fine but could not reach its endpoint are different operational facts, and the
# second is the one that means "go look at the gateway".
LOOP_SKIP_ENDPOINT_ACTION_FAILED = "endpoint_action_failed"

# Reasoning-lane skip reasons. Same rule as above: never a silent no-op.
LOOP_SKIP_CYCLE_DETECTED = "cycle_detected"
LOOP_SKIP_SPECIALIST_BUDGET = "specialist_budget_exhausted"

# The loop hit its IDLE lifecycle bound and abandoned. Published on
# the same feed so a timeout is something an operator READS, not something they
# infer from a Temporal console. Deliberately its own event type rather than an
# ``action.skipped`` reason: nothing was skipped, the run ended.
LOOP_EVENT_LOOP_TIMED_OUT = "loop.timed_out"

# Reasoning-lane event types on the same ``consultation:loop:{id}`` feed.
LOOP_EVENT_PLAN_DECIDED = "plan.decided"
LOOP_EVENT_SPECIALIST_FAILED = "specialist.failed"
LOOP_EVENT_CONTEXT_DERIVED = "context.derived"
LOOP_EVENT_ADJUDICATED = "adjudication.recorded"

# Agent roles — mirrors the `DepartmentAgentRole` Prisma enum.
AGENT_ROLE_PRIMARY = "PRIMARY"
AGENT_ROLE_SPECIALIST = "SPECIALIST"

# Output kinds NO specialist may ever write, whatever its configured
# ``writeScope`` says (/D12 +). This is a PLATFORM FLOOR, not a
# per-agent setting: the primary owns the note and the gate exclusively, and a
# tenant misconfiguring a specialist's write scope must not be able to hand that
# ownership away. Enforced by the orchestrator — outside the agent's own code —
# which is the AWS AgentCore placement the parent ticket adopts.
PRIMARY_ONLY_OUTPUT_KINDS: frozenset[str] = frozenset({"note", "gate"})


class LoopSubscription(BaseModel):
    """One tenant-declared context kind and the actions it triggers.

    Resolved gateway-side from the agent's ``subscribedKinds`` crossed with the
    kind's declared primitive, minus the ``neverActions`` compliance veto.
    """

    model_config = ConfigDict(extra="forbid")

    kind_key: str
    actions: list[str] = Field(default_factory=list)


class LoopBudget(BaseModel):
    """Termination bounds for the cascade (RK-4).

    ``max_depth`` caps derived-context recursion; ``max_actions`` caps total
    dispatches for the whole consultation. Exhausting either DEGRADES the run
    (further dispatches are skipped and reported) — it never aborts it.
    """

    model_config = ConfigDict(extra="forbid")

    max_depth: int = 3
    max_actions: int = 200
    # Additive with a default, so a config serialised before this
    # ticket (including the frozen replay fixture) still deserialises.
    # A specialist run is far more expensive than an action dispatch — it is a
    # child workflow plus a model call — so it gets its own, much tighter, cap.
    max_specialist_runs: int = 20


class LoopAgentSpec(BaseModel):
    """One agent in the consultation's roster, as pinned at start.

    ``subscribed_kinds`` is the agent's READ scope and ``write_scope`` its WRITE
    scope; both are resolved gateway-side from ``DepartmentAgent`` and
    frozen into the pinned config, so a mid-consultation edit cannot widen either
    one for a running loop.

    Both predicates below are PURE — they are evaluated inside the workflow body,
    where any I/O or wall-clock read would break determinism (C1).
    """

    model_config = ConfigDict(extra="forbid")

    agent_id: str
    role: str = AGENT_ROLE_SPECIALIST
    slug: str | None = None
    goal: str | None = None
    subscribed_kinds: list[str] = Field(default_factory=list)
    write_scope: list[str] = Field(default_factory=list)
    agent_config_version_id: str | None = None

    @property
    def is_primary(self) -> bool:
        return self.role == AGENT_ROLE_PRIMARY

    def reads(self, kind_key: str | None) -> bool:
        """True when this agent subscribes to ``kind_key`` (its whole read scope)."""
        return kind_key is not None and kind_key in self.subscribed_kinds

    def may_write(self, output_kind: str) -> bool:
        """True when this agent may emit ``output_kind``.

        The ``PRIMARY_ONLY_OUTPUT_KINDS`` check comes FIRST and is unconditional
        for a specialist: a write scope that names ``note`` is a misconfiguration,
        and the answer to a misconfiguration is refusal, not compliance.
        """
        if not self.is_primary and output_kind in PRIMARY_ONLY_OUTPUT_KINDS:
            return False
        return output_kind in self.write_scope


class ConsultationLoopConfig(BaseModel):
    """The PINNED loop configuration — read ONCE, never re-read mid-run (C1).

    Pinning is what makes a mid-consultation tenant edit invisible to a running
    loop: the workflow resolves this on its first execution and then carries the
    resolved object through every ``continue_as_new`` in its own input, so no
    later execution re-fetches it either.
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    consultation_id: str | None = None
    department_id: str | None = None
    agent_id: str | None = None
    # The two immutable version ids this run is pinned to.
    agent_config_version_id: str | None = None
    context_schema_version_id: str | None = None
    subscriptions: list[LoopSubscription] = Field(default_factory=list)
    budget: LoopBudget = Field(default_factory=LoopBudget)
    start_actions: list[str] = Field(default_factory=list)
    ending_actions: list[str] = Field(default_factory=list)

    # The deliberative lane. Both fields are additive with defaults
    # that reproduce behaviour exactly, which is what lets the frozen
    # loop replay fixture keep passing: an old recorded config deserialises with
    # `reasoning_enabled=False` and never enters the patched era at all.
    reasoning_enabled: bool = False
    agents: list[LoopAgentSpec] = Field(default_factory=list)

    # The IDLE lifecycle bound, in seconds. Additive and defaulting to
    # None (= unbounded), which is load-bearing twice over:
    #
    # * it reproduces prior behaviour exactly, so the frozen loop replay
    #     fixtures deserialise with no bound and the workflow's era gate
    #     short-circuits before ``workflow.patched`` is ever called;
    #   * it makes "no bound" a value the config can actually express, rather
    #     than a magic sentinel like 0.
    #
    # It lives on the PINNED config on purpose: the bound must be fixed for the
    # whole consultation (C1), so an operator raising or lowering
    # ``harness.loop.idleTimeoutSeconds`` mid-run cannot reach a loop already
    # running. Resolved gateway-side from `global-kv`.
    idle_timeout_seconds: float | None = None

    # D-12. When the idle bound expires, RUN the endpoint sequence instead of abandoning the
    # run. Defaults False for exactly one reason, and it is not a policy preference: an old
    # recorded config deserialises with it OFF, so the workflow's era gate short-circuits before
    # ``workflow.patched`` is ever called and every frozen replay fixture reproduces its recorded
    # command sequence byte for byte. The GATEWAY sends ``true`` — see
    # ``LoopConfigService.resolveForConsultation`` — so every consultation that starts after this
    # ticket finalizes on expiry. Same construction as ``reasoning_enabled`` above, for the same
    # reason, and the operand ORDER at the gate matters as much as the default does.
    #
    # Why the behaviour changed at all: a timed-out consultation that never finalizes silently
    # loses the encounter. The prior reasoning — that ``harness.finalize`` would "fabricate a
    # clinical note from a truncated transcript" — traded a definite loss of real clinical work
    # against a hypothetical one, and the note it produces goes to a clinician gate either way.
    endpoint_on_timeout: bool = False

    def actions_for_kind(self, kind_key: str | None) -> list[str]:
        """Actions subscribed to ``kind_key`` (deterministic; pure lookup)."""
        if kind_key is None:
            return []
        for subscription in self.subscriptions:
            if subscription.kind_key == kind_key:
                return list(subscription.actions)
        return []

    def primary(self) -> LoopAgentSpec | None:
        """The single PRIMARY agent, or None (pure)."""
        for agent in self.agents:
            if agent.is_primary:
                return agent
        return None

    def specialists_for_kind(self, kind_key: str | None) -> list[LoopAgentSpec]:
        """Every SPECIALIST subscribed to ``kind_key``, in roster order (pure)."""
        return [a for a in self.agents if not a.is_primary and a.reads(kind_key)]


class FetchLoopConfigInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str


class ContextAddedSignal(BaseModel):
    """One context item reached the consultation (the outbound signal).

    ``depth`` is the cascade generation: context written by a human is 0, and
    anything an action derives carries its parent's depth + 1. ``occurred_at``
    is the gateway's emission timestamp and is part of the de-duplication
    identity — a RE-emit of the same item with fresh content (e.g. OCR
    enrichment) carries a NEW timestamp and is correctly a new event, which is
    exactly the rule ``LoopContextSignalService`` already applies gateway-side.
    """

    model_config = ConfigDict(extra="forbid")

    context_item_id: str
    kind_key: str | None = None
    context_type: str | None = None
    source: str | None = None
    occurred_at: str | None = None
    depth: int = 0
    # Inline-or-ref, the standard claim-check seam: a large derived payload
    # rides a ClaimCheckRef so the loop's history stays flat no matter how many
    # context items a long consultation accumulates.
    text: str = ""
    text_ref: ClaimCheckRef | None = None

    def dedupe_key(self) -> str:
        """Identity used to ignore a duplicate delivery (deterministic, pure)."""
        return f"{self.context_item_id}:{self.occurred_at or ''}"


class LoopFinalizeRequest(BaseModel):
    """The ``HarnessDocWorkflow`` start payload the loop forwards on finalize.

    Carried on the ending signal rather than reconstructed by the loop: the
    gateway owns the transcript and the generation defaults, and the loop must
    not acquire a second, divergent way of assembling them.
    """

    model_config = ConfigDict(extra="forbid")

    transcript_text: str = ""
    transcript_ref: ClaimCheckRef | None = None
    context_item_id: str | None = None
    job_id: str | None = None
    conversation_language: str = "en"
    dna_style_id: str | None = None
    template: str | None = None
    # renamed these from smr_provider/smr_model. These payloads are
    # RECORDED IN TEMPORAL HISTORY, so a bare rename makes every pre-740 history fail
    # to decode ("Failed decoding arguments") on replay — or, on an ``extra="ignore"``
    # model, silently lose the selection. The legacy key is a VALIDATION alias ONLY:
    # nothing serializes it, so new histories record ``text_provider``/``text_model``
    # and only old ones are read through it. Remove once no pre-740 history can still
    # be replayed (rule 06 §Temporal — replay compatibility).
    text_provider: str | None = Field(
        default=None, validation_alias=AliasChoices("text_provider", "smr_provider")
    )
    text_model: str | None = Field(
        default=None, validation_alias=AliasChoices("text_model", "smr_model")
    )
    # The NotePlan apps/api composed for this finalize, forwarded onto the child's
    # ``HarnessDocWorkflowInput.note_plan_ref``. ADDITIVE-OPTIONAL: None on every signal recorded
    # before it existed, so those histories decode and replay unchanged.
    note_plan_ref: NotePlanRef | None = None


class ConsultationEndingSignal(BaseModel):
    """The consultation is over: run the ending actions, then complete."""

    model_config = ConfigDict(extra="forbid")

    reason: str | None = None
    persist_snapshot: bool = True
    finalize: LoopFinalizeRequest | None = None
    # — advisory transcript corrections the CLINICIAN accepted (from
    #: ``StopRecordingRequest.acceptedProposals``, forwarded verbatim). Threaded into
    #: ``CaptureFeedbackInput.accepted_proposals`` when the endpoint sequence's
    #: ``feedback.capture`` action dispatches (``_run_endpoint_action`` in ``workflows.py``), so
    #: DD-8's promotion filter has something to promote. Additive/optional: an old recorded
    #: history with no such field on this signal deserializes to the empty default unchanged.
    accepted_proposals: list[dict[str, Any]] = Field(default_factory=list)


class CancelLoopSignal(BaseModel):
    """Stop the loop WITHOUT running the ending actions.

    Distinct from Temporal cancellation: this is an orderly application-level
    stop (the consultation was abandoned), so the loop COMPLETES rather than
    failing. Any child already started is left to its ParentClosePolicy.
    """

    model_config = ConfigDict(extra="forbid")

    reason: str | None = None


class LiveDocControlInput(BaseModel):
    """Input for the ``livedoc_start`` / ``livedoc_stop`` activities.

    These call ``LiveDocumentationService.start``/``stop`` through the gateway's
    internal API. LiveDoc's internals are UNTOUCHED: the loop
    dispatches the reflex lane, it does not absorb it.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    session_id: str | None = None
    persist_snapshot: bool = True


class LiveDocControlResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ok: bool = False


class EmitLoopEventInput(BaseModel):
    """Input for ``emit_loop_event`` — the ``client.emit`` action.

    Published on ``consultation:loop:{id}`` and relayed to the client over the
    SSE route shipped. Carries ids/keys/labels only, NEVER note or
    transcript text: the channel is a live UI feed, not a PHI transport.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    event_type: str
    context_item_id: str | None = None
    kind_key: str | None = None
    action: str | None = None
    reason: str | None = None
    detail: dict[str, Any] | None = None


class EmitLoopEventResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    emitted: bool = False


# ---------------------------------------------------------------------------
# The reasoning lane
# ---------------------------------------------------------------------------


class PlanLoopInput(BaseModel):
    """Input for the ``plan_reasoning`` ACTIVITY.

    The planner is an activity and never a workflow-body call, for one reason
    (C1 / ): an activity's result is recorded in history, so a replay
    reuses the recorded decision instead of asking a non-deterministic model
    again. A planner called from the workflow body would make every replay a
    fresh roll of the dice.

    ``reasoning`` is TRUE here and has no counterpart on the note-generation
    path. That asymmetry is the finding of arXiv 2605.24902 (LLM-judge score
    4.10 -> 3.28 with reasoning enabled on SOAP generation) applied as a design
    rule: reasoning goes to PLANNING and VERIFICATION, never to generation.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    # Monotonic per run; part of the plan id so two plans are never confused.
    plan_seq: int = 0
    goal: str | None = None
    # The kinds accumulated since the previous planning checkpoint — the reason
    # this replan was triggered.
    trigger_kinds: list[str] = Field(default_factory=list)
    candidates: list[LoopAgentSpec] = Field(default_factory=list)
    max_specialists: int = 8
    reasoning: bool = True
    # TASK-1016 — the PRIMARY agent's slug. The planner IS the primary, so its model is that
    # agent's, resolved through the one agent resolution; ``None`` fails the plan closed.
    # Additive-optional: a history recorded before this field replays unchanged.
    planner_agent_slug: str | None = None


class PlannedSpecialist(BaseModel):
    """One specialist the planner chose to run, and on which kind."""

    model_config = ConfigDict(extra="forbid")

    agent_id: str
    kind_key: str
    reason: str = ""


class PlanDecision(BaseModel):
    """The planner's recorded decision.

    ``degraded`` marks a decision the planner could not actually make (model
    unavailable, unparseable answer). A degraded decision dispatches NOTHING —
    it never guesses, because a guessed roster of clinical specialists is worse
    than no specialists at all.
    """

    model_config = ConfigDict(extra="forbid")

    plan_id: str
    dispatch: list[PlannedSpecialist] = Field(default_factory=list)
    rationale: str = ""
    model: str | None = None
    degraded: bool = False


class ScopedContextItem(BaseModel):
    """One context item as handed to a specialist — already scope-filtered."""

    model_config = ConfigDict(extra="forbid")

    context_item_id: str
    kind_key: str | None = None
    text: str = ""


class SpecialistFinding(BaseModel):
    """One claim a specialist asserts.

    Deliberately a CLAIM, not prose: a specialist never authors note text (see
    routing abstracted prose into the lexical gate
    scores it at zero). ``output_kind`` is what the write scope is checked
    against.
    """

    model_config = ConfigDict(extra="forbid")

    output_kind: str
    statement: str
    confidence: float = 0.0
    evidence_context_item_ids: list[str] = Field(default_factory=list)


class SpecialistWorkflowInput(BaseModel):
    """Start payload for :class:`SpecialistWorkflow`.

    ``context`` is pre-filtered by the PARENT to the agent's subscribed kinds.
    Scoping at the boundary rather than inside the specialist is what makes the
    read scope enforceable: a specialist cannot read what it was never handed.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    plan_id: str
    agent_id: str
    agent_slug: str | None = None
    goal: str | None = None
    kind_key: str
    subscribed_kinds: list[str] = Field(default_factory=list)
    write_scope: list[str] = Field(default_factory=list)
    context: list[ScopedContextItem] = Field(default_factory=list)


class SpecialistResult(BaseModel):
    """What a specialist returns. Note: there is no note field, and no gate field.

    That absence is load-bearing — makes the primary the exclusive
    writer of both, and a type that cannot express a note cannot smuggle one.
    """

    model_config = ConfigDict(extra="forbid")

    agent_id: str
    plan_id: str
    kind_key: str
    findings: list[SpecialistFinding] = Field(default_factory=list)
    # Findings the specialist itself refused as outside its declared scope. The
    # parent enforces independently; this is the inner half of the same check,
    # reported so a persistently mis-scoped agent is visible.
    out_of_scope_findings: list[str] = Field(default_factory=list)
    degraded: bool = False


class SpecialistAnalysisInput(BaseModel):
    """Input for the ``run_specialist`` activity (the specialist's model call)."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    plan_id: str
    agent_id: str
    agent_slug: str | None = None
    goal: str | None = None
    kind_key: str
    write_scope: list[str] = Field(default_factory=list)
    context: list[ScopedContextItem] = Field(default_factory=list)
    reasoning: bool = True


class AdjudicationView(BaseModel):
    """One agent's position on one output kind."""

    model_config = ConfigDict(extra="forbid")

    agent_id: str
    output_kind: str
    statement: str
    confidence: float = 0.0


class AdjudicationConflict(BaseModel):
    """A disagreement, the view taken, and WHY — the inspectable unit (E12)."""

    model_config = ConfigDict(extra="forbid")

    output_kind: str
    accepted: AdjudicationView
    rejected: list[AdjudicationView] = Field(default_factory=list)
    basis: str = ""


class AdjudicationRecord(BaseModel):
    """The primary's reconciliation — one record, nothing merged silently.

    A conflict RETAINS the rejected views rather than dropping them. That is the
    difference between adjudication and a silent merge, and it is what the
    clinician needs in order to finalise the note (D12).
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    plan_id: str
    conflicts: list[AdjudicationConflict] = Field(default_factory=list)
    agreements: list[AdjudicationView] = Field(default_factory=list)
    contributing_agent_ids: list[str] = Field(default_factory=list)
    # Findings refused by the parent's write-scope enforcement, as
    # "<agent_id>:<output_kind>" — never dropped without a record.
    dropped_out_of_scope: list[str] = Field(default_factory=list)


class RecordAdjudicationInput(BaseModel):
    """Input for the ``record_adjudication`` activity (the inspection surface)."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    record: AdjudicationRecord


class DeriveContextInput(BaseModel):
    """Input for the three derived-context activities left unbacked."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    action: str
    context_item_id: str
    kind_key: str | None = None
    text: str = ""
    text_ref: ClaimCheckRef | None = None


class DeriveContextResult(BaseModel):
    """The derived context item, which RE-ENTERS the bus one depth deeper.

    ``derived=False`` (nothing extractable, or the downstream service was
    unavailable) simply ends that branch of the cascade — it is not an error.
    """

    model_config = ConfigDict(extra="forbid")

    derived: bool = False
    context_item_id: str | None = None
    kind_key: str | None = None
    text: str = ""
    # TASK-1016 — WHY nothing was derived, when the cause is a named fail-closed state rather
    # than an empty extraction (e.g. ``vision_model_unselected``). Additive-optional.
    reason: str | None = None


def adjudicate(
    consultation_id: str,
    plan_id: str,
    results: list[SpecialistResult],
    *,
    dropped_out_of_scope: list[str] | None = None,
) -> AdjudicationRecord:
    """Reconcile specialist findings into ONE inspectable record. PURE.

    Purity is not a style preference here: this runs inside the workflow body,
    so any non-determinism would break replay (C1). Concretely that means the
    ordering rules below are total and data-only —

    * findings are grouped by ``output_kind``;
    * a kind on which every contributing agent says the SAME thing is an
      AGREEMENT;
    * a kind on which they differ is a CONFLICT: the highest-confidence view is
      accepted, ties broken by ``agent_id`` (lexicographic), and **every**
      rejected view is retained alongside it with the basis recorded.

    Nothing is ever merged away silently. The clinician finalises, so the
    clinician must be able to see what was overruled and on what grounds.
    """
    by_kind: dict[str, list[AdjudicationView]] = {}
    contributing: list[str] = []
    for result in results:
        if result.agent_id not in contributing:
            contributing.append(result.agent_id)
        for finding in result.findings:
            by_kind.setdefault(finding.output_kind, []).append(
                AdjudicationView(
                    agent_id=result.agent_id,
                    output_kind=finding.output_kind,
                    statement=finding.statement,
                    confidence=finding.confidence,
                )
            )

    conflicts: list[AdjudicationConflict] = []
    agreements: list[AdjudicationView] = []
    for output_kind in sorted(by_kind):
        views = by_kind[output_kind]
        distinct = {view.statement for view in views}
        # Highest confidence wins; `agent_id` is the deterministic tie-break.
        ranked = sorted(views, key=lambda v: (-v.confidence, v.agent_id))
        if len(distinct) <= 1:
            agreements.append(ranked[0])
            continue
        accepted = ranked[0]
        rejected = [v for v in ranked[1:] if v.statement != accepted.statement]
        conflicts.append(
            AdjudicationConflict(
                output_kind=output_kind,
                accepted=accepted,
                rejected=rejected,
                basis=(
                    f"{len(distinct)} differing views on '{output_kind}'; took "
                    f"{accepted.agent_id} at confidence {accepted.confidence:.2f} over "
                    + ", ".join(f"{v.agent_id} ({v.confidence:.2f})" for v in rejected)
                ),
            )
        )

    return AdjudicationRecord(
        consultation_id=consultation_id,
        plan_id=plan_id,
        conflicts=conflicts,
        agreements=agreements,
        contributing_agent_ids=contributing,
        dropped_out_of_scope=list(dropped_out_of_scope or []),
    )


class ConsultationLoopWorkflowInput(BaseModel):
    """Start payload for :class:`ConsultationLoopWorkflow`.

    The ``carried_*`` fields exist ONLY to survive ``continue_as_new``: a
    checkpoint re-starts the workflow with a fresh history and these carry the
    state that must not reset. ``pinned_config`` is the most important of them —
    a continued run must NEVER re-fetch its configuration (C1).
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    user_id: str | None = None
    correlation_id: str | None = None
    session_id: str | None = None

    # Pinned config. None on the FIRST execution ⇒ fetch once; set on every
    # continuation ⇒ never fetched again.
    pinned_config: ConsultationLoopConfig | None = None

    # Checkpoint policy, snapshotted at start like every other deterministic
    # knob in this codebase (cf. HarnessGateConfig) so it stays replay-stable.
    # Temporal's hard ceilings are 51,200 events / 50 MB; both thresholds below
    # sit well beneath them so a checkpoint is always PLANNED, never forced.
    checkpoint_signal_threshold: int = 500
    checkpoint_history_events: int = 10_000

    # The PLANNING checkpoint cadence, which is deliberately a
    # DIFFERENT and much tighter knob than the two `continue_as_new` thresholds
    # above. Replanning every 500 events would be no planning at all; replanning
    # per event is the overthinking failure mode *Learning When to Plan*
    # measures. This is the intermediate frequency, and it is configurable
    # per-run rather than hard-coded, because the right interval depends on how
    # densely a department's consultations produce context.
    replan_interval_events: int = 25

    # continue_as_new carry-over.
    carried_seen_keys: list[str] = Field(default_factory=list)
    carried_pending: list[ContextAddedSignal] = Field(default_factory=list)
    carried_events_processed: int = 0
    carried_duplicates_ignored: int = 0
    carried_depth_capped: int = 0
    carried_actions_dispatched: int = 0
    carried_degraded: bool = False
    carried_livedoc_started: bool = False
    carried_start_actions_done: bool = False
    carried_continuations: int = 0
    # Carry-over. `carried_agent_kind_seen` is the cycle-detection
    # memory: losing it at a checkpoint would let every `(agent, kind)` pair run
    # again, which is exactly the cycle the detector exists to stop.
    carried_agent_kind_seen: list[str] = Field(default_factory=list)
    carried_plans_made: int = 0
    carried_specialists_run: int = 0
    carried_specialist_failures: int = 0
    carried_cycles_suppressed: int = 0
    carried_derived_context: int = 0


class ConsultationLoopState(BaseModel):
    """Result of the ``state()`` query — ops/tests only; never affects determinism."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    phase: str = "INIT"
    config_pinned: bool = False
    enabled: bool = False
    agent_config_version_id: str | None = None
    context_schema_version_id: str | None = None
    events_processed: int = 0
    duplicates_ignored: int = 0
    depth_capped: int = 0
    actions_dispatched: int = 0
    pending: int = 0
    degraded: bool = False
    ending: bool = False
    cancelled: bool = False
    # SEPARATE from `cancelled` although both abandon without running
    # the ending actions: a cancel is an explicit decision, a timeout is a
    # platform bound firing, and folding the second into the first would make the
    # bound invisible to everything already reading `cancelled`.
    timed_out: bool = False
    livedoc_started: bool = False
    finalize_workflow_id: str | None = None
    continuations: int = 0
    # Reasoning-lane counters.
    reasoning_enabled: bool = False
    plans_made: int = 0
    specialists_run: int = 0
    specialist_failures: int = 0
    cycles_suppressed: int = 0
    derived_context: int = 0


class ConsultationLoopWorkflowResult(BaseModel):
    """Terminal result of one consultation loop."""

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    config_pinned: bool = False
    enabled: bool = False
    events_processed: int = 0
    duplicates_ignored: int = 0
    depth_capped: int = 0
    actions_dispatched: int = 0
    degraded: bool = False
    cancelled: bool = False
    # The run ended on its IDLE bound rather than on a signal.
    timed_out: bool = False
    finalized: bool = False
    finalize_workflow_id: str | None = None
    continuations: int = 0
    # Reasoning-lane counters.
    plans_made: int = 0
    specialists_run: int = 0
    specialist_failures: int = 0
    cycles_suppressed: int = 0
    derived_context: int = 0


# ---------------------------------------------------------------------------
# the ENDPOINT STAGE
#
# The ordered sequence that runs before a consultation session closes. Three
# payloads, one per endpoint node type, all crossing the same
# ``/internal/harness/consultations/{id}/endpoint/*`` boundary.
#
# Every one of them is IDEMPOTENT BY CONSTRUCTION rather than by an idempotency
# header, because Temporal retries activities and the endpoint stage is the last
# thing standing between a consultation and its permanent record:
#
#   * the session disposition CONVERGES — writing the same reason twice leaves
#     the same row, and the gateway reports `changed: False` the second time;
#   * finalize is a state TRANSITION to LOCKED — a section already LOCKED is
#     skipped, never re-locked with a fresh timestamp;
#   * a promoted correction carries a DETERMINISTIC promotion key derived from
#     the accepted proposal ids, so a retry finds its own prior write and stops.
# ---------------------------------------------------------------------------

#: How a consultation session reached its endpoint. ``TIMED_OUT`` is the D-12
#: case: the loop hit its idle bound with no ``consultation-ending`` signal.
#: Before this ticket that outcome ABANDONED the run without finalizing, which
#: silently lost the encounter.
ENDPOINT_REASON_ENDED = "ENDED"
ENDPOINT_REASON_TIMED_OUT = "TIMED_OUT"
ENDPOINT_REASON_CANCELLED = "CANCELLED"


class RecordSessionEndpointInput(BaseModel):
    """Inputs for ``interpreter.session_timeout`` — stamp HOW the session ended.

    ``sequence`` is the endpoint action list the loop is about to run (or has just
    run), recorded alongside the disposition so an operator reading a finished
    consultation can see the ordering that applied to it rather than inferring
    today's configuration.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    reason: str = ENDPOINT_REASON_ENDED
    idle_timeout_seconds: int | None = None
    sequence: list[str] = Field(default_factory=list)
    user_id: str | None = None
    job_id: str | None = None


class RecordSessionEndpointResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recorded: bool = False
    #: False on a retry that found the same disposition already stamped — the
    #: observable half of the idempotency contract.
    changed: bool = False
    reason: str = ENDPOINT_REASON_ENDED


class FinalizeDocumentsInput(BaseModel):
    """Inputs for ``interpreter.summary_finalize`` — DD-3, lock EVERY document.

    There is deliberately NO ``document_key`` field. A finalize that locks only
    the SOAP note leaves a discharge summary editable after signature, and the
    only way to make that impossible is for the payload to be unable to express
    it. The scope is the CONSULTATION.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    #: When true, PROVISIONAL sections are left writable and only CONFIRMED ones
    #: lock. Defaults false: a signed encounter freezes whole.
    lock_confirmed_only: bool = False
    user_id: str | None = None
    job_id: str | None = None


class FinalizeDocumentsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: EVERY document key of the consultation that was visited — the evidence
    #: DD-3 is about, and what a test asserts against.
    document_keys: list[str] = Field(default_factory=list)
    locked_sections: int = 0
    #: Sections found already LOCKED. On a retry this is the whole population and
    #: ``locked_sections`` is 0, which is what "idempotent" looks like from here.
    already_locked: int = 0
    skipped_sections: int = 0


class CaptureFeedbackInput(BaseModel):
    """Inputs for ``interpreter.feedback_capture`` — DD-8.

    ``accepted_proposals`` carries advisory transcript corrections a CLINICIAN
    accepted. This is the ONLY payload in the platform that can promote one over
    the raw channel: ``consultation.proposeCorrections`` returns its source text
    byte-identical with ``applied: False`` and has ``external_write=False``, so
    nothing on the proposal side can write. A proposal that is still ``PROPOSED``
    is not promotable and never reaches this list.
    """

    model_config = ConfigDict(extra="forbid")

    consultation_id: str
    tenant_id: str
    #: The TRANSCRIPT context item the corrections were measured against. Absent
    #: ⇒ the gateway resolves the consultation's transcript itself.
    context_item_id: str | None = None
    #: SHA-256 of the exact text the spans were measured against. The gateway
    #: refuses a promotion whose digest no longer matches the raw channel — a
    #: correction spliced into drifted text lands on the wrong characters.
    text_sha256: str | None = None
    accepted_proposals: list[dict[str, Any]] = Field(default_factory=list)
    rating: int | None = None
    comment: str | None = None
    user_id: str | None = None
    job_id: str | None = None


class CaptureFeedbackResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    captured: bool = False
    promoted_count: int = 0
    rejected_count: int = 0
    #: Deterministic key derived from the accepted proposal ids. A retry
    #: recomputes the same key, finds its own prior version, and promotes nothing.
    promotion_key: str | None = None
    already_promoted: bool = False
