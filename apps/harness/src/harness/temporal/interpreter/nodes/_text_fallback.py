"""TASK-876 — the `textFallback` block of a resolved TEXT_GENERATION agent.

``GET /internal/agents/resolve`` answers a TEXT_GENERATION agent with, beside TASK-863's
``ResolvedAgent``, the agent's fallback governance and the ORDERED chain the gateway already
resolved (`packages/applications` ``TextAgentResolverService``): the explicit
``parameters.fallback.agentSlug`` agent, else the agent's own ``AgentModelFallback`` chain, then
the tenant's and the platform's task default (TASK-1150, same agent, another model). Every candidate carries its provider (as
apps/text registers it), its provider-native model id, its resolved instruction and parameters,
and the funding tier DERIVED from the row that serves it.

This module only READS that block. It resolves nothing — the whole point of carrying the chain on
the wire is that the activity walks it without a second resolution (rule 16: no adapter here may
build its own selection from graph data, and funding is derived from the serving row, so a
locally-built candidate would mis-bill silently rather than fail).

``autoSwitch`` is the tenant's per-agent HA toggle (owner decision #4 — ON by default): the
activity switches to the next candidate on a ``TextServiceError`` only while it is on.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from temporalio import activity

from harness.core.llm_concurrency import get_llm_governor_config
from harness.temporal.interpreter.models import ResolvedAgent, ResolvedPrompt

__all__ = [
    "PLATFORM_DEFAULTS_OFF",
    "PLATFORM_DEFAULTS_OFF_ERROR_CODE",
    "PLATFORM_DEFAULTS_OFF_MESSAGE",
    "PLATFORM_DEFAULTS_OFF_REASON",
    "PLATFORM_DEFAULTS_OFF_TYPE",
    "TEXT_GENERATION_TASK_KEY",
    "ActivityBudget",
    "TextFallbackBlock",
    "TextFallbackCandidate",
    "candidate_as_resolved_agent",
    "chain_budget_allows",
    "chain_candidates",
    "declared_primary",
    "is_platform_defaults_off",
    "read_text_fallback",
    "read_text_primary",
    "retry_config_wire",
    "served_leg",
    "wire_provider",
]

#: The contract default (`AGENT_FALLBACK_DEFAULTS.autoSwitch` in `@arcaai/workflow-contract`),
#: mirrored for an answer that predates the block — never a second source of truth for a block
#: that carries it.
_DEFAULT_AUTO_SWITCH = True

# TASK-1169 — the frozen "platform defaults off" contract (TASK-1168 OD-2). The walk ran out and
# the platform default was not in it, because the tenant's switch is off for the task.
#: The code on every wire (`PLATFORM_DEFAULTS_OFF` in `@arcaai/exceptions`).
PLATFORM_DEFAULTS_OFF = "PLATFORM_DEFAULTS_OFF"
#: The Temporal ``ApplicationError`` type of a durable run-out.
PLATFORM_DEFAULTS_OFF_TYPE = "PlatformDefaultsOff"
#: The step ``error_code`` / degrade code.
PLATFORM_DEFAULTS_OFF_ERROR_CODE = "platform_defaults_off"
#: The structured log ``reason``.
PLATFORM_DEFAULTS_OFF_REASON = "platform-defaults-off"
#: The one fixed, PHI-free sentence every Python surface uses.
PLATFORM_DEFAULTS_OFF_MESSAGE = (
    "No model could serve this request and platform defaults are off for this task, "
    "so the platform default was not tried."
)
TEXT_GENERATION_TASK_KEY = "text.generation"


def is_platform_defaults_off(exc: BaseException | None) -> bool:
    """Whether ``exc`` (or anything it was raised from) is the gateway's named refusal: an
    ``ApiServiceError`` whose response ``code`` is ``PLATFORM_DEFAULTS_OFF``, or an
    ``ApplicationError`` of the ``PlatformDefaultsOff`` type."""
    seen: set[int] = set()
    current = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if getattr(current, "code", None) == PLATFORM_DEFAULTS_OFF:
            return True
        if getattr(current, "type", None) == PLATFORM_DEFAULTS_OFF_TYPE:
            return True
        current = current.__cause__
    return False


def wire_provider(provider: str | None) -> str | None:
    """The provider name apps/text registers: the catalogue seeds ``azure``, the text service
    registers ``azure-openai`` (the same alias every TypeScript text caller applies)."""
    if provider == "azure":
        return "azure-openai"
    return provider


class TextFallbackAgentRef(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    slug: str
    version_id: str | None = Field(default=None, alias="versionId")
    version_number: int = Field(default=0, alias="versionNumber")
    tenant_id: str | None = Field(default=None, alias="tenantId")
    source: str | None = None


class TextFallbackCandidate(BaseModel):
    """One runnable candidate of the chain — `ResolvedTextCandidate` on the TS side."""

    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    kind: str
    agent: TextFallbackAgentRef
    model_slug: str = Field(alias="modelSlug")
    provider: str
    #: The provider-native model id (`AiModel.sourceUri`) — what goes on the wire.
    model: str
    resolved_prompt: ResolvedPrompt | None = Field(default=None, alias="resolvedPrompt")
    instruction: dict[str, Any] | None = None
    parameters: dict[str, Any] = Field(default_factory=dict)
    funding_tier: str | None = Field(default=None, alias="fundingTier")
    #: TASK-958 G3 — THIS candidate's one-hop cloud credential
    #: (`ResolvedTextCandidate.providerOverride`), resolved gateway-side from the model row's
    #: `sourceConnectionId`. It is per CANDIDATE because a chain can name two accounts of one
    #: vendor — or two vendors — and the primary's credential is not the fallback's. Dropping
    #: it here sent the fallback down `TextClient`'s by-NAME lookup, which answers with the
    #: tenant's DEFAULT connection for that provider: the wrong key and the wrong invoice.
    #: Never persisted — it lives in an activity local, like every other credential here.
    provider_override: dict[str, Any] | None = Field(default=None, alias="providerOverride")
    #: TASK-1035 §5.0 — THIS candidate's ``AiModel.deploymentKind``; the only source of its
    #: ``provider_locality`` stamp. Absent ⇒ no stamp (``apps/text`` fails closed to cloud).
    deployment_kind: str | None = Field(default=None, alias="deploymentKind")
    #: TASK-1035 — THIS candidate's own declared output schema. A fallback agent constrains to
    #: its own contract; the primary's applies only when the candidate declares none.
    output_schema: dict[str, Any] | None = Field(default=None, alias="outputSchema")
    #: TASK-1150 — THIS candidate's declared context window (`AiModel._metadata`), what decides
    #: whether a note plan sized for another model fits it. Absent ⇒ unknown (an older gateway, or
    #: a row that declares none).
    context_length: int | None = Field(default=None, alias="contextLength")


class TextFallbackBlock(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    #: The EFFECTIVE switch decision — the gateway funding-gates it (a tenant may disable
    #: platform HA only for a primary it funds), so nothing here re-derives funding.
    auto_switch: bool = Field(default=_DEFAULT_AUTO_SWITCH, alias="autoSwitch")
    #: No `switchAfterConsecutiveFailures`: both TEXT lanes are per-call and switch on the FIRST
    #: failure, so a threshold would have no reader. It stays on the ASR block, whose session
    #: manager does count across calls.
    chain: list[TextFallbackCandidate] = Field(default_factory=list)
    #: TASK-1150 — the primary the gateway resolved, for the lanes that receive only the snapshotted
    #: provider and model (`generate`, `execute_note_plan`). Absent on an older gateway: they then
    #: resolve by name and let text decide locality, as they always did.
    primary: TextFallbackCandidate | None = None
    #: TASK-1150 — the `inference.retry.*` settings the gateway read for this tenant, raw. Absent on
    #: an older gateway: each call then keeps apps/text's own default.
    retry: dict[str, Any] | None = None
    #: TASK-1169 — TASK-1168's marker: the tenant's "Follow platform defaults" switch left the
    #: platform default out of this chain. A run-out then names that cause. Read only when it is
    #: exactly ``true`` (see `read_text_fallback`); absent or malformed is ``False``.
    platform_defaults_off: bool = Field(default=False, alias="platformDefaultsOff")


def _batch_lane(block: TextFallbackBlock | None) -> dict[str, int] | None:
    """The durable lane's retry settings, or ``None`` when absent or malformed."""
    lane = block.retry.get("batch") if block is not None and block.retry else None
    if not isinstance(lane, dict):
        return None
    retries, budget = lane.get("maxRetries"), lane.get("totalBudgetMs")
    if not isinstance(retries, int) or not isinstance(budget, int):
        return None
    return {"max_retries": retries, "total_budget_ms": budget}


def retry_config_wire(block: TextFallbackBlock | None) -> dict[str, int] | None:
    """The ``retry_config`` of one ``/generate`` body. Every harness lane here is batch work."""
    return _batch_lane(block)


def chain_budget_allows(
    block: TextFallbackBlock | None, *, started_at: float, now: float | None = None
) -> bool:
    """Whether a walk may start its next candidate (AC-23). Both clocks are ``time.monotonic()``.

    Beside `ActivityBudget`, not instead of it: that one protects the Temporal activity, this one
    is the time limit the tenant configured.
    """
    lane = _batch_lane(block)
    if lane is None:
        return True
    current = time.monotonic() if now is None else now
    return (current - started_at) * 1000.0 < lane["total_budget_ms"]


def served_leg(kind: str | None) -> dict[str, str]:
    """The usage ``leg`` of the candidate that SERVED (TASK-1150 AC-28): a task default says which;
    anything else stays unstamped, as it always was."""
    return {"leg": kind} if kind in ("tenant-default", "platform-default") else {}


def read_text_fallback(raw: Any) -> TextFallbackBlock:
    """The ``textFallback`` block of a raw resolve answer, with the contract defaults applied.

    Tolerant on purpose: an answer without the block (an older gateway, or a non-text agent)
    reads as "ON, nothing to switch to"; a malformed candidate is dropped rather
    than failing the run — the gateway's own validation is where a bad shape is refused, and a
    node that degraded over a fallback it could not parse would be resilience configuration
    blocking the primary.
    """
    block = raw.get("textFallback") if isinstance(raw, dict) else None
    if not isinstance(block, dict):
        return TextFallbackBlock()
    candidates: list[TextFallbackCandidate] = []
    raw_chain = block.get("chain")
    for entry in raw_chain if isinstance(raw_chain, list) else []:
        if not isinstance(entry, dict):
            continue
        try:
            candidates.append(TextFallbackCandidate.model_validate(entry))
        except ValueError:
            continue
    governance = {
        k: v for k, v in block.items() if k not in ("chain", "primary", "platformDefaultsOff")
    }
    try:
        parsed = TextFallbackBlock.model_validate(governance)
    except ValueError:
        parsed = TextFallbackBlock()
    # Read outside the validation on purpose: a malformed marker must not reset the rest of the
    # governance to its defaults, and only an explicit ``true`` counts.
    parsed.platform_defaults_off = block.get("platformDefaultsOff") is True
    parsed.chain = candidates
    parsed.primary = read_text_primary({"textPrimary": block.get("primary")})
    return parsed


def declared_primary(
    block: TextFallbackBlock | None, provider: str | None, model: str | None
) -> TextFallbackCandidate | None:
    """The block's primary when it names exactly this call, else ``None``.

    The snapshot can differ from the agent's own model (the policy overlay chose another), and that
    call must not spend the agent's account.
    """
    primary = block.primary if block is not None else None
    if primary is None or wire_provider(primary.provider) != provider or primary.model != model:
        return None
    return primary


def read_text_primary(raw: Any) -> TextFallbackCandidate | None:
    """The ``textPrimary`` candidate of a raw resolve answer, or ``None``.

    The primary's funding tier is DERIVED by the gateway from the row that serves it, exactly as
    every chain candidate's is. Bare ``ResolvedAgent.fundingTier`` is not that: it is populated
    only when TASK-862's credential resolver returned a CLOUD override, so a self-hosted
    PLATFORM primary reports ``None`` there while its own fallback reports ``"platform"`` — the
    same call metering two different ways depending on which candidate served. Reading the
    primary from here removes that split.

    ``None`` (an older gateway, or a non-text agent) leaves the previous attribution in place.
    """
    block = raw.get("textPrimary") if isinstance(raw, dict) else None
    if not isinstance(block, dict):
        return None
    try:
        return TextFallbackCandidate.model_validate(block)
    except ValueError:
        return None


def candidate_as_resolved_agent(candidate: TextFallbackCandidate) -> ResolvedAgent:
    """Project a chain candidate onto the ``ResolvedAgent`` shape ``_run_text_generation`` reads,
    so ONE generation path serves the primary and every fallback alike (same prompt
    interpolation, same parameter merge, same PHI egress gate)."""
    return ResolvedAgent.model_validate(
        {
            "agentId": candidate.agent.version_id or candidate.agent.slug,
            "agentVersionId": candidate.agent.version_id,
            "slug": candidate.agent.slug,
            "versionNumber": candidate.agent.version_number,
            "task": "TEXT_GENERATION",
            "tenantId": candidate.agent.tenant_id,
            "source": candidate.agent.source,
            "instruction": candidate.instruction,
            "resolvedPrompt": (
                candidate.resolved_prompt.model_dump(by_alias=True)
                if candidate.resolved_prompt is not None
                else None
            ),
            "parameters": candidate.parameters,
            "outputSchema": candidate.output_schema,
            "model": {
                "slug": candidate.model_slug,
                "provider": candidate.provider,
                "sourceUri": candidate.model,
                "deploymentKind": candidate.deployment_kind,
            },
            "fundingTier": candidate.funding_tier,
            # TASK-958 G3 — carried onto the projection so the ONE generation path spends the
            # account THIS candidate is bound to. Omitted when the candidate names none, which
            # leaves `TextClient`'s by-name resolution exactly as it was.
            **(
                {"providerOverride": candidate.provider_override}
                if candidate.provider_override
                else {}
            ),
        }
    )


def chain_candidates(block: TextFallbackBlock | None) -> list[TextFallbackCandidate]:
    """The fallback candidates a call may run, in order — EMPTY when the switch is off.

    The ONE place both text lanes (the `core.agent` activity and the durable `generate`
    activity) ask "may I switch, and to what?". ``auto_switch`` on the block is already the
    EFFECTIVE decision: the gateway funding-gates it (a tenant may disable platform HA only for
    a primary it funds), so nothing here re-derives funding to second-guess it.

    A candidate with no wire provider or no model id is dropped: it could only 503.
    """
    if block is None or not block.auto_switch:
        return []
    return [c for c in block.chain if wire_provider(c.provider) and c.model]


def _monotonic() -> float:
    return time.monotonic()


def _attempt_elapsed(started: datetime | None, total_seconds: float | None) -> float:
    """Seconds since the activity attempt started (server-stamped), or ``0`` when unknowable.

    A start older than the attempt's own ``start_to_close`` timeout cannot belong to a live
    attempt — it is clock skew, or a test environment's placeholder epoch — so it is ignored
    rather than read as an exhausted budget. A start in the future (the worker's clock behind
    the server's) counts as zero.
    """
    if not isinstance(started, datetime):
        return 0.0
    aware = started if started.tzinfo is not None else started.replace(tzinfo=UTC)
    elapsed = (datetime.now(UTC) - aware).total_seconds()
    if elapsed < 0 or (total_seconds is not None and elapsed > total_seconds):
        return 0.0
    return elapsed


class ActivityBudget:
    """Whether ANOTHER call can still finish inside this activity's budget.

    The whole chain walk (and a note plan's truncation retry and coverage repair) runs inside ONE
    activity's ``start_to_close_timeout``. Without this guard a call late in the budget is started
    anyway, Temporal cancels the activity mid-call, and the work already done is lost — a fallback
    re-runs FROM THE PRIMARY, a finalizer's note never reaches the output. So a call is only
    STARTED when the longest it may legitimately take still fits in what is left; on exhaustion
    the caller stops and the node degrades, never raises (a raise is what makes Temporal retry).

    A call is costed at the LLM governor's per-call timeout (``HARNESS_LLM_REQUEST_TIMEOUT_S``)
    when that is longer than the caller's own figure: the governor lets one call run that long
    once it holds its endpoint slot, so anything shorter is a guess that a contended box beats.
    The clock starts when the activity ATTEMPT started (Temporal's own ``start_to_close`` clock),
    not when the budget was built, so a wait for a concurrency slot — or any other work before
    the budget existed — is charged rather than forgotten.

    The FIRST candidate is always allowed: the budget governs what comes AFTER the attempt the
    activity exists to make. Outside an activity context (unit fixtures) there is no declared
    budget and the guard is inert.
    """

    def __init__(
        self,
        per_call_seconds: float,
        total_seconds: float | None,
        *,
        elapsed_seconds: float = 0.0,
    ) -> None:
        self._per_call = per_call_seconds
        self._total = total_seconds
        self._start = _monotonic() - max(0.0, elapsed_seconds)

    @classmethod
    def for_activity(cls, per_call_seconds: float) -> ActivityBudget:
        try:
            info = activity.info()
        except RuntimeError:
            return cls(per_call_seconds, None)
        timeout = info.start_to_close_timeout
        total = timeout.total_seconds() if timeout is not None else None
        governor_call = get_llm_governor_config().request_timeout_s
        per_call = max(per_call_seconds, governor_call) if governor_call > 0 else per_call_seconds
        return cls(per_call, total, elapsed_seconds=_attempt_elapsed(info.started_time, total))

    @property
    def remaining_seconds(self) -> float | None:
        if self._total is None:
            return None
        return self._total - (_monotonic() - self._start)

    @property
    def admission_wait_seconds(self) -> float | None:
        """TASK-1069 P-11 — how long this activity may wait for a note-admission slot and still
        fit one full call after it: ``remaining - per_call`` (never negative); ``None`` outside an
        activity (no declared budget, the wait is unbounded)."""
        remaining = self.remaining_seconds
        return None if remaining is None else max(0.0, remaining - self._per_call)

    def allows_another(self) -> bool:
        remaining = self.remaining_seconds
        return remaining is None or remaining >= self._per_call
