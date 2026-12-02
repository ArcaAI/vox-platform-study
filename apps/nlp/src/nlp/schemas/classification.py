from typing import Any

from pydantic import BaseModel, Field

from nlp.schemas.clinical_taxonomy import ClinicalTaxonomy
from nlp.schemas.common import AgentAttribution, DeviceLabel, Entity, SupportedLanguage

# REST

# Text Classification


class TextClassificationRequest(AgentAttribution):
    text: str = Field(..., description="Input text")
    language: SupportedLanguage | None = Field(
        default=SupportedLanguage.ENGLISH, description="Language of the text"
    )
    # Optional per-request model override (gateway-injected from the
    # AiRoutingPolicy registry). Required in practice: routes refuse None (400 MODEL_REQUIRED).
    model_name: str | None = Field(
        default=None, description="Optional HF model id overriding the default classifier"
    )
    # Gateway-injected `AiModel.localPath`. Registry-derived,
    # never caller-chosen; absent ⇒ load by `model_name` exactly as before.
    model_path: str | None = Field(
        default=None,
        description="Optional local weights directory (gateway-injected AiModel.localPath)",
    )


class TextClassificationResponse(BaseModel):
    predicted_label: str = Field(..., description="Top predicted classification label")
    confidence: float = Field(..., ge=0.0, le=1.0, description="Classification confidence")
    probabilities: dict[str, float] = Field(..., description="All class probabilities")
    model_version: str = Field(..., description="Text classification model version")
    inference_ms: int = Field(
        ..., ge=0, description="Wall-clock model inference time in milliseconds (TASK-959)"
    )
    device: DeviceLabel = Field(..., description="Resolved inference device placement (TASK-959)")


# Multi-label text classification (owner decision 2026-08-20,
#
# `nlp.toxicity` is MULTI-LABEL: an utterance may be simultaneously toxic +
# threat + insult, which the single-`predicted_label` shape above cannot
# express (it forces one mutually-exclusive winner). This is a SEPARATE
# request/response pair, not a conditional reshape of
# `TextClassificationRequest`/`Response` — `nlp.sentiment` and
# `nlp.classification` stay on the single-label shape unchanged.
#
# No taxonomy is invented here: the label set is whatever the selected
# model's own classification head exposes (its `id2label`), exactly like
# `TextClassificationResponse.probabilities` today. `cls_threshold` is the
# ONLY new policy value, and it is gateway-injected the same way
# `model_name`/`model_path` are — sourced from the winning
# `AiModel._metadata.labelTaxonomy` row (the `labelTaxonomy.tasks.<taskKey>`
# shape already used for guardrail's GLiNER2 classification, mirrored here
# for a transformers sequence-classification checkpoint).


class MultiLabelClassificationRequest(AgentAttribution):
    text: str = Field(..., description="Input text")
    language: SupportedLanguage | None = Field(
        default=SupportedLanguage.ENGLISH, description="Language of the text"
    )
    model_name: str | None = Field(
        default=None,
        description="Gateway-injected AiModel.sourceUri; required, fails closed with 503",
    )
    model_path: str | None = Field(
        default=None,
        description="Optional local weights directory (gateway-injected AiModel.localPath)",
    )
    # Gateway-injected from the selected model's own
    # `AiModel._metadata.labelTaxonomy` row (mirrors `LabelTaxonomyTask.cls_threshold`).
    # Independent per-label decision boundary — NOT a softmax top-1 pick, so
    # zero, one, or several labels may all clear it on the same input.
    cls_threshold: float = Field(
        default=0.5,
        ge=0.0,
        le=1.0,
        description="Per-label score threshold for a label to count as a positive",
    )


class MultiLabelClassificationResponse(BaseModel):
    predicted_labels: list[str] = Field(
        ...,
        description=(
            "Labels at/above cls_threshold — the simultaneous positives (e.g. "
            "['toxic', 'insult'] together). May be empty (nothing cleared the "
            "threshold) or contain more than one label at once."
        ),
    )
    scores: dict[str, float] = Field(
        ...,
        description=(
            "Per-label score for EVERY label the model's own head exposes — the "
            "model's own taxonomy, never invented here. Independent scores, not "
            "required to sum to 1."
        ),
    )
    threshold: float = Field(..., description="The cls_threshold actually applied")
    model_version: str = Field(..., description="Text classification model version")
    inference_ms: int = Field(
        ..., ge=0, description="Wall-clock model inference time in milliseconds (TASK-959)"
    )
    device: DeviceLabel = Field(..., description="Resolved inference device placement (TASK-959)")


# Token Classification


class TokenClassificationRequest(AgentAttribution):
    text: str = Field(..., description="Input text")
    # Absent ⇒ the SELECTED CHECKPOINT's declared strategy
    # (`clinicalTaxonomy.tokenClassifier.aggregationStrategy`) applies. It used
    # to default to "simple" here, which silently outranked the model row's own
    # declaration on every request — a schema default that made the stored value
    # unreachable. An explicit caller value still wins.
    aggregation_strategy: str | None = Field(
        default=None, description="Entity aggregation strategy; absent => the model row's own"
    )
    # The CLINICAL TAXONOMY this call executes against :
    # ontology vocabulary, vitals plausibility bands, ConText/NegEx triggers and
    # the checkpoint's own NER contract. The gateway resolves it from
    # `AiModel._metadata.clinicalTaxonomy` on the row `nlp.ner` selects and
    # injects it here, exactly as it already injects `model_name`/`model_path`.
    # Absent ⇒ each pass it governs is DISABLED — never a code literal. See
    # `nlp.schemas.clinical_taxonomy` for the full fail posture.
    clinical_taxonomy: ClinicalTaxonomy | None = Field(
        default=None,
        description="Gateway-resolved AiModel._metadata.clinicalTaxonomy. Absent => enrichment passes are disabled.",
    )
    # Off by default: only a caller that wants validated labels (the agent route, the
    # workflow NER node) asks; the other NER planes keep the model's raw spans.
    apply_label_validators: bool = Field(
        default=False,
        description="Apply clinical_taxonomy.labelValidators; rejected spans move to rejected_entities.",
    )
    language: SupportedLanguage | None = Field(
        default=SupportedLanguage.ENGLISH, description="Language of the text"
    )
    # Optional per-request model override (gateway-injected from the
    # AiRoutingPolicy registry). Required in practice: routes refuse None (400 MODEL_REQUIRED).
    model_name: str | None = Field(
        default=None, description="Optional HF model id overriding the default NER model"
    )
    # Gateway-injected `AiModel.localPath`.
    model_path: str | None = Field(
        default=None,
        description="Optional local weights directory (gateway-injected AiModel.localPath)",
    )
    # F14 — the OPEN taxonomy an EXTRACTOR checkpoint needs.
    # `apps/nlp` hosts two token-level runtimes behind this one route (see
    # `nlp.core.checkpoint_family`): the transformers pipeline carries its own
    # closed BIO label set and IGNORES this field, while a `gliner2` extractor
    # has no labels of its own and REFUSES (503) without them. The caller
    # resolves them — the workflow node's declared labels, else the registry
    # row's `AiModel._metadata.labelTaxonomy` — exactly as `/guard/pii` already
    # receives its taxonomy. Never defaulted here.
    labels: list[str] | None = Field(
        default=None,
        description="Entity labels for an open-taxonomy extractor checkpoint (caller-resolved; ignored by closed-taxonomy checkpoints)",
    )
    # The caller's confidence floor for an extractor. Absent => no floor: the
    # model's own answer rides through and the caller filters at its own
    # threshold, rather than being clipped at one chosen in this service.
    threshold: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description="Confidence floor applied by an open-taxonomy extractor; absent => no floor",
    )


class Vitals(BaseModel):
    """Structured vital signs deterministically extracted from clinical text.

    Every field is optional and null-safe: an un-parsed or out-of-range value
    stays ``None`` (never fabricated). Blood pressure is reported as separate
    systolic/diastolic integers.
    """

    systolic: int | None = Field(default=None, description="Systolic blood pressure (mmHg)")
    diastolic: int | None = Field(default=None, description="Diastolic blood pressure (mmHg)")
    heart_rate: int | None = Field(default=None, description="Heart rate (bpm)")
    spo2: int | None = Field(default=None, description="Oxygen saturation (%)")
    temperature_c: float | None = Field(default=None, description="Temperature (°C)")
    weight_kg: float | None = Field(default=None, description="Weight (kg)")

    def has_any(self) -> bool:
        """True when at least one vital was extracted."""
        return any(
            value is not None
            for value in (
                self.systolic,
                self.diastolic,
                self.heart_rate,
                self.spo2,
                self.temperature_c,
                self.weight_kg,
            )
        )


class TokenClassificationResponse(BaseModel):
    entities: list[Entity] = Field(..., description="Extracted entities")
    model_version: str = Field(..., description="Token classification model version")
    vitals: Vitals | None = Field(
        default=None,
        description="Deterministically extracted vital signs (BP/HR/SpO2/temp/weight); None when none were found.",
    )
    inference_ms: int = Field(
        ...,
        ge=0,
        description=(
            "Wall-clock model inference time in milliseconds (TASK-959). When this "
            "request was coalesced into a batched forward pass, this is the "
            "request's SHARE of that pass (pass wall time / requests in the batch), "
            "never the whole pass's time."
        ),
    )
    device: DeviceLabel = Field(..., description="Resolved inference device placement (TASK-959)")
    assertion_computed: bool = Field(
        default=False,
        description=(
            "True only when the assertion pass ran over a configured lexicon. False means each "
            "entity's `assertion` is the schema default, not a finding."
        ),
    )
    rejected_entities: list[Entity] = Field(
        default_factory=list,
        description="Spans the label validators removed from `entities`, kept so nothing is lost silently.",
    )


# Topic / Intent Classification — OPEN-taxonomy tasks delegated to
# `text` via ExternalTextClient. Unlike `/classify/text`, these carry the
# gateway-injected tenant instructions (topic list / intent list, resolved
# server-side from `TenantNlpTaskInstructions`) AND `tenant_id` (forwarded as
# `X-Tenant-Id` to `text`) — the gateway injects a request-body field here the
# same way it injects `model_name`/`model_path` on `/classify/text`, keeping
# apps/nlp stateless (it never resolves tenant config itself).


class TopicClassificationRequest(BaseModel):
    text: str = Field(..., description="Input text")
    language: SupportedLanguage | None = Field(
        default=SupportedLanguage.ENGLISH, description="Language of the text"
    )
    # Gateway-injected from TenantNlpTaskInstructions (nlp.topic). A missing
    # or empty list fails closed (503) — there is no meaningful "classify
    # into no topics" default, mirroring /classify/text's fail-closed
    # missing-model_name posture.
    instructions: list[str] | None = Field(
        default=None,
        description="Tenant's topic list (gateway-injected from TenantNlpTaskInstructions)",
    )
    tenant_id: str | None = Field(
        default=None, description="Gateway-injected tenant id, forwarded to text as X-Tenant-Id"
    )
    # TASK-1016 — the delegated generation's SELECTION, gateway-injected like `model_name` on
    # `/classify/text` and never caller-chosen. `text` has no default provider or model, so an
    # absent pair fails closed (503) here instead of reaching `text` as a 422.
    text_provider: str | None = Field(
        default=None, description="Gateway-injected text provider for the delegated generation"
    )
    text_model: str | None = Field(
        default=None, description="Gateway-injected provider-native model id for the generation"
    )
    # TASK-1016 — the CONNECTION `text` needs for that provider (endpoint + credential): text
    # holds none of its own and reads only `provider_overrides[provider]`. Gateway-resolved
    # (tenant → SYSTEM), forwarded ONE hop, never logged or persisted — hence `repr=False`.
    text_provider_overrides: dict[str, Any] | None = Field(
        default=None,
        repr=False,
        description="Gateway-injected connection entry forwarded to text as provider_overrides",
    )
    # TASK-1188 — the elected row's `AiModel.deploymentKind` (SELF_HOSTED | CLOUD | BYOK),
    # gateway-injected beside the selection. Forwarded to text as `provider_locality`; absent,
    # text fails closed to cloud.
    text_deployment_kind: str | None = Field(
        default=None,
        description="Gateway-injected AiModel.deploymentKind of the elected text model",
    )


class TopicClassificationResponse(BaseModel):
    predicted_topic: str = Field(
        ..., description="The topic label text selected, from the tenant's instructed list"
    )
    available_topics: list[str] = Field(
        default_factory=list, description="The tenant's topic list this call was constrained to"
    )
    # TASK-957 F-7b — what the DELEGATED `apps/text` generation cost, carried
    # verbatim so the gateway can write the ledger row. These two routes run no
    # local model: the whole cost of a classification here is that one LLM call
    # (plus the guardrail call it triggered), and until this field existed it
    # reached nobody. Omitted, never `null`, when text reported none — the
    # TASK-959 §10.2 wire convention, so an older gateway sees the shape it saw
    # before. NOT reshaped here: the gateway owns the one parser for it.
    llm_usage: dict[str, Any] | None = Field(
        default=None,
        description="Verbatim `usage_detail` from the delegated text /generate call (TASK-957)",
    )
    llm_guardrail_usage: dict[str, Any] | None = Field(
        default=None,
        description="Verbatim `guardrail_usage` from the delegated text /generate call (TASK-957)",
    )


class IntentClassificationRequest(BaseModel):
    text: str = Field(..., description="Input text")
    language: SupportedLanguage | None = Field(
        default=SupportedLanguage.ENGLISH, description="Language of the text"
    )
    # Gateway-injected from TenantNlpTaskInstructions (nlp.intent).
    instructions: list[str] | None = Field(
        default=None,
        description="Tenant's intent list (gateway-injected from TenantNlpTaskInstructions)",
    )
    tenant_id: str | None = Field(
        default=None, description="Gateway-injected tenant id, forwarded to text as X-Tenant-Id"
    )
    # TASK-1016 — the delegated generation's SELECTION, gateway-injected like `model_name` on
    # `/classify/text` and never caller-chosen. `text` has no default provider or model, so an
    # absent pair fails closed (503) here instead of reaching `text` as a 422.
    text_provider: str | None = Field(
        default=None, description="Gateway-injected text provider for the delegated generation"
    )
    text_model: str | None = Field(
        default=None, description="Gateway-injected provider-native model id for the generation"
    )
    # TASK-1016 — the CONNECTION `text` needs for that provider (endpoint + credential): text
    # holds none of its own and reads only `provider_overrides[provider]`. Gateway-resolved
    # (tenant → SYSTEM), forwarded ONE hop, never logged or persisted — hence `repr=False`.
    text_provider_overrides: dict[str, Any] | None = Field(
        default=None,
        repr=False,
        description="Gateway-injected connection entry forwarded to text as provider_overrides",
    )
    # TASK-1188 — the elected row's `AiModel.deploymentKind` (SELF_HOSTED | CLOUD | BYOK),
    # gateway-injected beside the selection. Forwarded to text as `provider_locality`; absent,
    # text fails closed to cloud.
    text_deployment_kind: str | None = Field(
        default=None,
        description="Gateway-injected AiModel.deploymentKind of the elected text model",
    )


class IntentClassificationResponse(BaseModel):
    predicted_intent: str = Field(
        ..., description="The intent label text selected, from the tenant's instructed list"
    )
    available_intents: list[str] = Field(
        default_factory=list, description="The tenant's intent list this call was constrained to"
    )
    # TASK-957 F-7b — what the DELEGATED `apps/text` generation cost, carried
    # verbatim so the gateway can write the ledger row. These two routes run no
    # local model: the whole cost of a classification here is that one LLM call
    # (plus the guardrail call it triggered), and until this field existed it
    # reached nobody. Omitted, never `null`, when text reported none — the
    # TASK-959 §10.2 wire convention, so an older gateway sees the shape it saw
    # before. NOT reshaped here: the gateway owns the one parser for it.
    llm_usage: dict[str, Any] | None = Field(
        default=None,
        description="Verbatim `usage_detail` from the delegated text /generate call (TASK-957)",
    )
    llm_guardrail_usage: dict[str, Any] | None = Field(
        default=None,
        description="Verbatim `guardrail_usage` from the delegated text /generate call (TASK-957)",
    )


# WebSocket
#
# The socket carries its tenant PER MESSAGE. A connection is long-lived and a
# handshake header cannot be re-sent, so attribution has to travel with the work
# rather than with the connection — and these routes carried no tenant at all
# before. Cross-checked against `X-Tenant-Id` from the handshake when present.


# Text Classification


class WebSocketTextClassifyIncoming(TextClassificationRequest):
    tenant_id: str | None = Field(
        default=None, description="Gateway-injected tenant id for this message"
    )


class WebSocketTextClassifyOutgoing(TextClassificationResponse):
    pass


# Token Classification


class WebSocketTokenClassifyIncoming(TokenClassificationRequest):
    tenant_id: str | None = Field(
        default=None, description="Gateway-injected tenant id for this message"
    )


class WebSocketTokenClassifyOutgoing(TokenClassificationResponse):
    pass
