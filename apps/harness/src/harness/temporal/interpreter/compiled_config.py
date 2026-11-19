"""The interpreter's read of ``compiledConfig`` (Task 1/5).

This is a LOCAL, harness-scoped Pydantic mirror of the single normative schema —
``packages/workflow-contract/schemas/compiled-config.schema.json``
— produced by ``packages/workflow-contract``'s TypeScript compiler. It is deliberately NOT the
full cross-language parity package (``packages/py-workflow-contract`` / ``hope_workflow_contract``)
that Task 7b still owes the platform (see "not built, not
reached in this session's time budget") — this module only implements what the
config-loader activity needs: parse, structural admission, and checksum verification.

**Known gap, named rather than hidden** (for the honest accounting):
``canonical_json`` below is a best-effort Python port of
``packages/workflow-contract/src/canonical-json.ts``'s algorithm (key-sorted objects, order-
preserved arrays, ``JSON.stringify``-equivalent primitive encoding). It has NOT been verified
byte-for-byte against a live Node.js execution of the TypeScript original in this session (no
Node runtime was exercised here) — only structurally reviewed against the TS source and unit-
tested for internal determinism/round-trip. A real compiled artifact's ``checksum`` was computed
by the TS implementation; if the two canonicalizers ever diverge (the most likely gap: JS
``JSON.stringify`` drops the ``.0`` suffix on whole-number floats, which this port special-cases,
and JS does not escape non-ASCII characters, which this port matches via ``ensure_ascii=False``),
every real config would fail checksum verification here. Closing that gap for real is exactly
Task 7b's parity-test job; until that lands, this module's checksum check should be
treated as validated-in-principle, not proven-in-practice against the actual TS output.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from harness.temporal.interpreter import caps


class InterpreterConfigError(RuntimeError):
    """Raised by config admission (Task 5, contracts/execution-semantics.md). Always fail LOUD.

    ``code`` is one of: malformed_json, unsupported_format_version, checksum_mismatch,
    gates_not_supported_v1, structural_bounds_exceeded, invalid_shape.
    """

    def __init__(self, code: str, detail: str = "") -> None:
        self.code = code
        super().__init__(f"{code}: {detail}" if detail else code)


# ---------------------------------------------------------------------------
# Canonical JSON — see the module docstring's "known gap" note.
# ---------------------------------------------------------------------------


def _primitive(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        # JS `JSON.stringify` drops the trailing `.0` on a whole-number float (2.0 -> "2");
        # Python's json.dumps does not. Match JS for this one, common divergence.
        if value.is_integer():
            return str(int(value))
        return repr(value)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        # ensure_ascii=False: JS JSON.stringify does not escape non-ASCII characters.
        return json.dumps(value, ensure_ascii=False)
    raise TypeError(f"canonical_json: unsupported primitive type {type(value)!r}")


def canonical_json(value: Any) -> str:
    """Deliberate Python port of ``packages/workflow-contract/src/canonical-json.ts``.

    Object keys SORTED, array order PRESERVED — see that file's docstring for why (key order is
    a formatting accident; array order is authored intent).
    """
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        entries = [
            f"{json.dumps(k, ensure_ascii=False)}:{canonical_json(v)}"
            for k, v in sorted(value.items())
            if v is not None
            or k in value  # mirror the TS `!== undefined` filter (JSON has no undefined)
        ]
        return "{" + ",".join(entries) + "}"
    return _primitive(value)


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Compiled-config shape (mirrors compiled-config.schema.json's $defs 1:1)
# ---------------------------------------------------------------------------


class CompiledRetryPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    maximum_attempts: int = Field(alias="maximumAttempts")
    initial_interval_seconds: float = Field(alias="initialIntervalSeconds")
    backoff_coefficient: float = Field(alias="backoffCoefficient")


class CompiledInputBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")

    from_node_id: str = Field(alias="fromNodeId")
    from_port: str = Field(alias="fromPort")
    to_port: str = Field(alias="toPort")


class CompiledBranchGuard(BaseModel):
    """TASK-864 — one branch a node is gated behind: the router/review node and the handle."""

    model_config = ConfigDict(extra="forbid")

    from_node_id: str = Field(alias="fromNodeId")
    handle: str


_BINDING_SHAPES = ({"from"}, {"from", "at"}, {"value"}, {"template"}, {"firstOf"})


def _is_compiled_binding(binding: Any) -> bool:
    """One of the four closed ``compiledBinding`` shapes (the normative schema's ``anyOf``)."""
    if not isinstance(binding, dict) or set(binding) not in _BINDING_SHAPES:
        return False
    if "from" in binding:
        return (
            isinstance(binding["from"], str)
            and len(binding["from"]) > 0
            and binding.get("at", "nodeStart") in ("nodeStart", "runStart")
        )
    if "template" in binding:
        return isinstance(binding["template"], str)
    if "firstOf" in binding:
        paths = binding["firstOf"]
        return (
            isinstance(paths, list)
            and len(paths) >= 2
            and all(isinstance(path, str) and path for path in paths)
        )
    return True


class CompiledConsultationRead(BaseModel):
    """TASK-1036 §9.3 — one declared ``consultation.*`` read and when it is snapshotted (OD-30)."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    path: str = Field(pattern=r"^consultation\.")
    at: Literal["nodeStart", "runStart"]


class CompiledSettings(BaseModel):
    """TASK-1036 §3.5 — the effective workflow settings frozen into the artifact. Nothing in the
    interpreter GATES on them (the gateway owns exposure); the walk reads ``sources`` only."""

    model_config = ConfigDict(extra="forbid")

    connections: list[Literal["api", "webhook", "sse", "socket"]]
    sources: list[Literal["consultation", "schedule"]]


class CompiledNode(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(alias="nodeId")
    type: str
    activity: str
    config: dict[str, Any] = Field(default_factory=dict)
    timeout_seconds: int = Field(alias="timeoutSeconds")
    retry: CompiledRetryPolicy
    inputs: list[CompiledInputBinding] = Field(default_factory=list)
    on_error: Literal["fail", "degrade"] = Field(alias="onError")
    emits_trajectory: Literal[True] = Field(alias="emitsTrajectory")
    #: TASK-864, additive-optional (the compiler OMITS it when empty, so legacy artifacts and
    #: their checksums are untouched). Dispatched only when one guard's handle was taken.
    branch_guards: list[CompiledBranchGuard] = Field(default_factory=list, alias="branchGuards")
    #: TASK-1036 §9.2, additive-optional (the compiler's `emitDataContract`; OMITTED when the
    #: node binds nothing). This node's inputs by NodeIO name. NO history recorded before
    #: TASK-1036 can carry one: `extra="forbid"` refused every such artifact at `load_config`.
    bindings: dict[str, dict[str, Any]] | None = None
    #: TASK-1036 §9.3, additive-optional: the `consultation.*` paths this node reads, and when.
    consultation_reads: list[CompiledConsultationRead] = Field(
        default_factory=list, alias="consultationReads"
    )

    @field_validator("bindings")
    @classmethod
    def _closed_binding_shapes(
        cls, value: dict[str, dict[str, Any]] | None
    ) -> dict[str, dict[str, Any]] | None:
        for name, binding in (value or {}).items():
            if not _is_compiled_binding(binding):
                raise ValueError(f"binding {name!r} is not one of from/value/template/firstOf")
        return value


class CompiledStage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage_index: int = Field(alias="stageIndex")
    nodes: list[CompiledNode]


class CompiledLoopBody(BaseModel):
    """TASK-864 — a `core.loop`'s compiled body, walked once per iteration by `LoopWorkflow`."""

    model_config = ConfigDict(extra="forbid")

    stages: list[CompiledStage]


class CompiledLoop(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(alias="nodeId")
    body: CompiledLoopBody


class CompiledGate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(alias="nodeId")
    gate_type: str = Field(alias="gateType")
    blocking: bool
    timeout_seconds: int = Field(alias="timeoutSeconds")
    on_timeout: str = Field(alias="onTimeout")


class CompiledPromptTemplateRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(alias="nodeId")
    template_id: str = Field(alias="templateId")
    version_number: int = Field(alias="versionNumber")
    #: TASK-1182 P-10: the binding's version mode, frozen by the compiler since Phase B. It says
    #: how the reference MOVES (gateway-side); the harness runs ``version_number`` regardless.
    #: Absent on a workflow-level binding and on every artifact compiled before Phase B.
    policy: Literal["pinned", "latest-approved"] | None = None


class CompiledDocumentTemplateRef(BaseModel):
    """WHICH DocumentTemplate version one generation node decodes into.

    Same three keys as :class:`CompiledPromptTemplateRef`, a different pin: that one pins
    what the model is TOLD, this one pins the SHAPE its output is decoded into.
    """

    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(alias="nodeId")
    template_id: str = Field(alias="templateId")
    version_number: int = Field(alias="versionNumber")


class CompiledContextSchemaRef(BaseModel):
    """TASK-890 §3.4 — WHICH context-schema version one node was frozen against.

    The mirror of ``CompiledContextSchemaRef`` in ``compiler.ts``. The derived payload
    schema itself rides on the compiled TRIGGER node's ``config.contextSchema.resolved``,
    not here: this ref is the IDENTITY of the pin (so a run can be explained and audited),
    while the node config carries the shape the interpreter validates against. Keeping them
    apart is what stops a large schema being duplicated into every artifact twice.
    """

    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(alias="nodeId")
    schema_id: str = Field(alias="schemaId")
    version_number: int = Field(alias="versionNumber")
    version_id: str = Field(alias="versionId")


class CompiledGuardrailDecision(BaseModel):
    """TASK-890 §3.14 — the WORKFLOW-level guardrail opinion, authored on ``core.trigger``.

    Folded with the per-node and per-agent opinions at run time: node > workflow > agent >
    on. Tri-state BY ABSENCE — a ``None`` binding means this workflow said nothing, which is
    a different fact from ``{"enabled": true}``, a recorded decision to screen.
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool


class CompiledPolicyBindings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    guardrail_profile: Literal["STANDARD", "STRICT", "RELAXED"] = Field(alias="guardrailProfile")
    redaction_rule_set_id: str | None = Field(alias="redactionRuleSetId")
    prompt_template_refs: list[CompiledPromptTemplateRef] = Field(
        default_factory=list, alias="promptTemplateRefs"
    )
    #: Sorted by ``nodeId`` and unpinned bindings omitted, by the emitter. Defaulted like
    #: its siblings on this model so an artifact compiled before the field existed still
    #: parses — absence means "binds no shape", never "unknown".
    document_template_refs: list[CompiledDocumentTemplateRef] = Field(
        default_factory=list, alias="documentTemplateRefs"
    )
    context_schema_version_id: str | None = Field(alias="contextSchemaVersionId")
    entitlement_keys: list[str] = Field(default_factory=list, alias="entitlementKeys")
    #: TASK-890 §3.4, additive-optional. Defaulted like its siblings on this model so an
    #: artifact compiled before the field existed still parses — absence means "no node
    #: binds a context schema by reference", never "unknown".
    context_schema_refs: list[CompiledContextSchemaRef] = Field(
        default_factory=list, alias="contextSchemaRefs"
    )
    #: TASK-890 §3.14. RETIRED by TASK-1035 OD-1 (guardrail opt-outs removed): still PARSED so a
    #: config compiled before the decision keeps loading under ``extra="forbid"``, and read by
    #: nothing — every call is screened whatever it says.
    guardrail: CompiledGuardrailDecision | None = None


class CompiledCaps(BaseModel):
    model_config = ConfigDict(extra="forbid")

    max_total_seconds: int = Field(alias="maxTotalSeconds")
    max_node_seconds: int = Field(alias="maxNodeSeconds")
    max_attempts: int = Field(alias="maxAttempts")


class CompiledWorkflowConfig(BaseModel):
    """Mirrors ``CompiledWorkflowConfig`` in ``packages/workflow-contract/src/compiler.ts``."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    format_version: Literal[1] = Field(alias="formatVersion")
    definition_id: str = Field(alias="definitionId")
    slug: str
    version_number: int = Field(alias="versionNumber")
    tenant_id: str = Field(alias="tenantId")
    palette_key: str = Field(alias="paletteKey")
    compiled_at: str = Field(alias="compiledAt")
    compiler_version: str = Field(alias="compilerVersion")
    registry_checksum: str = Field(alias="registryChecksum")
    rule_set_version: int = Field(alias="ruleSetVersion")
    stages: list[CompiledStage]
    gates: list[CompiledGate]
    policy_bindings: CompiledPolicyBindings = Field(alias="policyBindings")
    caps: CompiledCaps
    #: TASK-864, additive-optional — present only when the graph carries a `core.loop`.
    loops: list[CompiledLoop] = Field(default_factory=list)
    #: TASK-1036 §3.5, additive-optional (`emitDataContract`).
    settings: CompiledSettings | None = None
    checksum: str


def parse_and_verify(raw: str) -> CompiledWorkflowConfig:
    """The six-step admission sequence from contracts/execution-semantics.md.

    Steps 1 (claim-check dereference) and 6 (structural bounds) happen around/after this
    function (dereference is the caller's job — ``load_config`` in ``activities.py``; the
    caller also owns ordering). This function performs steps 2-5: parse, formatVersion,
    checksum, gates-empty — plus structural bounds (step 6) since they need the parsed dict.
    """
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError, ValueError) as exc:
        raise InterpreterConfigError("malformed_json", str(exc)) from exc

    if not isinstance(parsed, dict):
        raise InterpreterConfigError("malformed_json", "top-level document is not an object")

    if parsed.get("formatVersion") != 1:
        raise InterpreterConfigError(
            "unsupported_format_version", f"got {parsed.get('formatVersion')!r}"
        )

    claimed_checksum = parsed.get("checksum")
    if not isinstance(claimed_checksum, str):
        raise InterpreterConfigError("checksum_mismatch", "checksum field missing or not a string")
    body = {k: v for k, v in parsed.items() if k != "checksum"}
    recomputed = _sha256_hex(canonical_json(body))
    if recomputed != claimed_checksum:
        raise InterpreterConfigError(
            "checksum_mismatch", f"expected {claimed_checksum}, computed {recomputed}"
        )

    # Gate admission. This used to be a blanket `gates != []` refusal
    # ("HITL gate execution is out of scope for this interpreter version"). The interpreter now
    # executes ONE blocking gate as a child workflow, so the refusal narrows rather than
    # disappearing — every shape the interpreter cannot faithfully execute is still refused
    # loudly at admission, never silently walked past.
    gates = parsed.get("gates")
    if not isinstance(gates, list):
        raise InterpreterConfigError("invalid_shape", "compiledConfig.gates is not a list")
    if len(gates) > caps.MAX_GATES:
        raise InterpreterConfigError(
            "too_many_gates",
            f"compiledConfig carries {len(gates)} gates; at most {caps.MAX_GATES} is supported "
            "(the validator's own SINGLE_ENTRY rule on the gate node type enforces this "
            "upstream — a config reaching here with more is a compiler bug)",
        )
    for gate in gates:
        if not isinstance(gate, dict):
            raise InterpreterConfigError(
                "invalid_shape", "compiledConfig.gates[] entry is not an object"
            )
        if gate.get("blocking") is not True:
            # A non-blocking gate would mean "carry on without the human", which is a different
            # authority model, not a variation of this one. Refused rather than approximated.
            raise InterpreterConfigError(
                "non_blocking_gate_not_supported",
                f"gate {gate.get('nodeId')!r} declares blocking=False; only a blocking gate is supported",
            )

    stages = parsed.get("stages") or []
    if len(stages) > caps.MAX_STAGES:
        raise InterpreterConfigError(
            "structural_bounds_exceeded", f"{len(stages)} stages > MAX_STAGES={caps.MAX_STAGES}"
        )
    total_nodes = 0
    for stage in stages:
        nodes = stage.get("nodes") if isinstance(stage, dict) else None
        n = len(nodes) if isinstance(nodes, list) else 0
        if n > caps.MAX_NODES_PER_STAGE:
            raise InterpreterConfigError(
                "structural_bounds_exceeded",
                f"stage {stage.get('stageIndex')} has {n} nodes > "
                f"MAX_NODES_PER_STAGE={caps.MAX_NODES_PER_STAGE}",
            )
        total_nodes += n
    if total_nodes > caps.MAX_TOTAL_NODES:
        raise InterpreterConfigError(
            "structural_bounds_exceeded",
            f"{total_nodes} total nodes > MAX_TOTAL_NODES={caps.MAX_TOTAL_NODES}",
        )

    try:
        return CompiledWorkflowConfig.model_validate(parsed)
    except Exception as exc:  # noqa: BLE001 — normalize every shape failure into one error type
        raise InterpreterConfigError("invalid_shape", str(exc)) from exc
