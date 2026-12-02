"""Request/response schemas for the internal streaming session API."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class CreateStreamingSessionRequest(BaseModel):
    """Request body for ``POST /internal/streaming/sessions``."""

    session_id: str = Field(..., description="Unique session identifier (UUID)")
    tenant_id: str = Field(..., description="Tenant identifier")
    resolved_spec: dict[str, Any] = Field(
        ...,
        description=(
            "The gateway-resolved ASR runtime contract (ResolvedAsrSpec, packages/types "
            "asr-spec.ts) — REQUIRED and the ONLY selector (TASK-1006). The engine chain, "
            "its models, the fallback and the decoder prompt come from it; the session is "
            "keyed on its `runtimeKey` (the ASR Agent VERSION id)."
        ),
    )
    voice_profiles: list[dict[str, Any]] | None = Field(
        default=None,
        description=(
            "TASK-887 — the end-user's ENROLLED voice profiles for THIS agent's speaker-embedding model, resolved and pushed by the gateway: [{profile_id, label, model_id, embedding}]. Diarization labels a matched segment with the profile's label and everything else `Speaker N`; a profile from another model is ignored, never re-projected. Biometric PHI — held in memory for the run only, never persisted here, never logged."
        ),
    )
    consultation_id: str | None = Field(default=None, description="Optional consultation context")
    sample_rate: int = Field(default=16000, description="Audio sample rate in Hz")
    microphone_id: str | None = Field(
        default=None, description="Identifier for the microphone device"
    )
    user_id: str | None = Field(
        default=None, description="Authenticated user ID for speaker pre-seeding"
    )
    language: str | None = Field(
        default=None, description="Override pipeline language (ISO 639-1/639-3 code)"
    )
    language_mode: str | None = Field(
        default=None,
        description=(
            "End-user language mode id, e.g. 'en', 'ml', 'ml-en' "
            "(Malayalam+English code-switch), 'auto'. Resolved against the "
            "session's engine into language/code_switching/streaming_english_gloss. "
            "Takes precedence over 'language'. An engine that cannot serve the "
            "mode is excluded from the session chain; if none qualifies, 422."
        ),
    )
    language_mode_source: Literal["request", "consultation", "agent", "default"] | None = Field(
        default=None,
        description=(
            "TASK-1004 — which precedence tier supplied `language_mode` (request > "
            "consultation > agent > default), stamped on the session's LanguageResolution "
            "receipt. Absent ⇒ 'request' when a mode is sent, 'agent' when the spec's own "
            "mode applies, 'default' when there is none."
        ),
    )
    audio_bucket_name: str | None = Field(
        default=None,
        description="Tenant-scoped audio bucket name. Defaults to 'hope-audio' if not provided.",
    )
    storage: dict[str, Any] | None = Field(
        default=None,
        description=(
            "Optional per-tenant storage provider descriptor (provider, bucket, "
            "credentials). When present, selects the MinIO/S3/Azure provider and "
            "bucket for this tenant; when absent, the global MinIO client and "
            "'audio_bucket_name' are used."
        ),
    )
    provider_overrides: dict[str, Any] | None = Field(
        default=None,
        description=(
            "Optional per-tenant BYO cloud-provider credential map, "
            "gateway-injected: {provider: {api_key, region?, base_url?, model?}}. "
            "Held by the session runtime IN MEMORY ONLY — never persisted, never "
            "logged. Preferred over env creds by the cloud ASR loaders."
        ),
    )
    start_on: str | None = Field(
        default=None,
        description=(
            "'primary' (default) or 'fallback' — open the session directly on the "
            "spec's fallback engine while keeping the primary switchable. "
            "When 'fallback' but the spec declares no fallback, the "
            "session proceeds on the primary (fail-open)."
        ),
    )
    platform_defaults_off: bool = Field(
        default=False,
        description=(
            "TASK-1169 — the gateway resolved this session with the platform default "
            "left out of the chain (the tenant's 'Follow platform defaults' switch is off "
            "for stt.transcribe). Sent only when true, beside `provider_overrides` and "
            "never inside `resolved_spec`. When the chain runs out, create answers 503 "
            "`{code: PLATFORM_DEFAULTS_OFF, message}` and a live session publishes one "
            "coded error entry; without it every outcome is unchanged."
        ),
    )
    tenant_max_streams: int | None = Field(
        default=None,
        ge=0,
        description=(
            "TASK-1184 W4 — this tenant's live-session cap across the whole STT fleet, "
            "resolved by the gateway from `stt.capacity.perTenantMaxStreams` (tenant, then "
            "the platform value). Absent or 0 = no per-tenant cap. Over it, create answers "
            "429 `{code: STT_CAPACITY_EXCEEDED, scope: tenant}`."
        ),
    )
    auto_switch_enabled: bool | None = Field(
        default=None,
        description=(
            "Tenant governance for the FAILURE-DRIVEN auto switch. "
            "None ⇒ the engine-switch controller's default (enabled), so an "
            "older gateway that omits it keeps the previous behaviour. Never "
            "affects a user-initiated switch — that is an explicit choice."
        ),
    )
    consecutive_failure_threshold: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Tenant governance for how many consecutive threshold-class "
            "utterance failures arm the auto switch. None ⇒ the "
            "controller's default (2)."
        ),
    )
    channel_count: int = Field(
        default=1,
        ge=1,
        description=(
            "Number of distinct microphone SOURCES mixed into this session. "
            "Stored and echoed on the teardown summary so the "
            "usage row is repriceable; the audio itself is always one mono "
            "uplink, so this is a metadata signal, not a PCM channel count."
        ),
    )


class SwitchProviderRequest(BaseModel):
    """Request body for ``POST /internal/streaming/sessions/{id}/switch``.

    ``target`` names the engine to switch to. Absent ⇒ ``'fallback'`` (one-way
    back-compat with the original switch-to-fallback route).
    """

    target: Literal["primary", "fallback"] = Field(
        default="fallback",
        description="Engine to switch to: 'primary' or 'fallback' (default 'fallback').",
    )


class SwitchProviderResponse(BaseModel):
    """Response for ``POST /internal/streaming/sessions/{id}/switch``."""

    switched: bool = Field(..., description="Whether the requested switch was accepted")
    active: Literal["primary", "fallback"] = Field(
        ..., description="The engine that will be live after the accepted switch"
    )


class LanguageResolutionParams(BaseModel):
    """The four engine-neutral language fields STT actually applied (TASK-1004)."""

    language: str | None = Field(..., description="Pinned language; null = the engine auto-detects")
    code_switching: bool = Field(..., description="Engine code-switch / auto-detect flag")
    streaming_english_gloss: bool = Field(
        ..., description="An English translation track is produced beside the transcript"
    )
    primed: bool = Field(..., description="A language priming prompt was actually sent")


class LanguageResolution(BaseModel):
    """TASK-1004 — what the session was asked for and what its serving engine applied.

    The ``receipt.python`` shape of ``tests/contracts/language-resolution.fixture.json``.
    Rebuilt on every engine switch (the ``provider_switched`` status entry carries it
    JSON-encoded in ``language_resolution``).
    """

    requested_mode: str = Field(
        ..., description="The declared mode, normalized when it is a catalog id"
    )
    source: Literal["request", "consultation", "agent", "default"]
    applied_mode: str = Field(
        ..., description="The catalog mode applied ('auto' when none could be)"
    )
    engine: str = Field(..., description="AiModelFormat of the engine serving the session")
    provider: str | None = Field(
        ..., description="The serving ASR model's provider; null for self-hosted"
    )
    params: LanguageResolutionParams
    degraded: bool = Field(..., description="The mode is served, visibly less well than natively")
    reason: (
        Literal[
            "whisper_cpp_pair_unprimed",
            "gloss_translation_only",
            "engine_auto_detect",
            "fallback_engine_switch",
        ]
        | None
    ) = Field(..., description="Why the receipt is degraded; null when it is not")


class StreamingSessionResponse(BaseModel):
    """Response for session creation and status queries."""

    session_id: str
    status: str = Field(..., description="Session status: active, finalizing, closed, rejected")
    reason: str | None = Field(default=None, description="Rejection reason (e.g. 'at_capacity')")
    max_concurrent: int = Field(..., description="Maximum concurrent sessions for this worker")
    current_active: int = Field(..., description="Number of currently active sessions")
    active_engine: str = Field(
        ...,
        description=("The engine currently live for this session: 'primary' or 'fallback'"),
    )
    voice_profile_seeded: bool = Field(
        default=False,
        description=(
            "TASK-991 — whether at least one gateway-pushed voice profile "
            "(`CreateStreamingSessionRequest.voice_profiles`) was actually registered on "
            "this session's SpeakerTracker. `False` for a session with no diarization, or "
            "one where every pushed profile was skipped (wrong embedding model, malformed "
            "vector, tracker at capacity)."
        ),
    )
    language_resolution: LanguageResolution | None = Field(
        default=None,
        description=(
            "TASK-1004 — the LanguageResolution receipt of the engine serving the session "
            "now: the declared mode, who declared it, and the language parameters the engine "
            "applied (degraded + reason when it serves the mode less than natively). Null "
            "when the session has no catalog mode to describe."
        ),
    )


class StreamingUsageSegment(BaseModel):
    """One engine's total time in a session — one `transcribe.stream` ledger row.

    A session can change ASR engines mid-flight (auto on a classified outage,
    or manually in either direction), and fallback to the platform default is a
    METERED platform HA capability, so billing follows ENGINE-TIME: the tenant's
    BYO minutes meter `BYOK` and the platform fallback's meter `CLOUD`. Segments
    are aggregated per `(engine, deployment, connection_id)` — a session that toggles
    primary -> fallback -> primary yields TWO, not three — and sum exactly to the
    summary's own `audio_seconds` / `session_seconds`.
    """

    engine: str = Field(..., description="Usage-ledger engine id that served this segment")
    deployment: str = Field(
        ..., description="SELF_HOSTED | CLOUD | BYOK, derived from the row that served"
    )
    audio_seconds: float = Field(..., ge=0, description="Decoded audio seconds on this engine")
    session_seconds: float = Field(..., ge=0, description="Wall-clock seconds on this engine")
    connection_id: str | None = Field(
        default=None,
        description=(
            "AiProviderConnection id that served this segment; null when the "
            "sender named none. A tenant may hold several connections for one "
            "vendor, so `engine` alone cannot separate their spend."
        ),
    )
    # TASK-959 §3.2/§4.2 — the compute and network halves of the same question.
    # DECLARED here deliberately: `response_model` FILTERS this model, so a field
    # the schema omits never reaches the gateway on the DELETE-teardown path
    # however faithfully the summary carries it.
    processing_seconds: float = Field(
        default=0.0,
        ge=0,
        description=(
            "ASR-only seconds on this engine; becomes a GPU_SECOND or CPU_SECOND "
            "ledger row according to `device`. Sums, across segments, to the "
            "session's own total."
        ),
    )
    device: str = Field(
        default="cpu",
        description=(
            "cuda | mps | cpu — the device this segment OCCUPIED. A cloud segment "
            "reports cpu (this service waiting on the vendor) whatever the host's "
            "accelerator is."
        ),
    )
    request_bytes: int | None = Field(
        default=None,
        ge=0,
        description="Bytes sent to a third party on this engine; null when it made no such call",
    )
    response_bytes: int | None = Field(
        default=None, ge=0, description="Bytes received from a third party on this engine"
    )
    byte_source: str | None = Field(
        default=None,
        description=(
            "wire (a real HTTP request/response) or app (an application-level "
            "proxy, for an SDK whose socket traffic is opaque); null alongside "
            "null byte counts"
        ),
    )


class StreamingSessionTeardownResponse(BaseModel):
    """Response for a REAL ``DELETE /internal/streaming/sessions/{id}``
    teardown.

    The usage-attribution summary the API Gateway needs to emit the
    ``transcribe.stream`` ledger row (AUDIO_SECOND + SESSION_SECOND). STT has
    no notion of "interrupted" — the gateway decides that from WHICH code
    path called removeSession (explicit close vs. resume-grace expiry) and
    stamps it into ``attributesJson`` itself; this summary is identical
    either way. The idempotent "session already gone" branch of the DELETE
    route returns 204 with NO body instead — nothing new to summarize.
    """

    session_id: str
    tenant_id: str
    consultation_id: str | None = None
    user_id: str | None = None
    pipeline_id: str
    closed_at: str = Field(
        ...,
        description="ISO-8601 teardown instant (session.close()'s stamp) — the ledger event's occurredAt",
    )
    audio_seconds: float = Field(
        ..., description="Decoded audio seconds ingested (total_duration_seconds)"
    )
    session_seconds: float = Field(..., description="Wall-clock socket open->close seconds")
    engine: str | None = Field(
        default=None,
        description="Usage-ledger engine id resolved from the loaded ASR model; null if none loaded",
    )
    deployment: str | None = Field(
        default=None, description="SELF_HOSTED | CLOUD | BYOK; null alongside a null engine"
    )
    connection_id: str | None = Field(
        default=None,
        description=(
            "AiProviderConnection id of the last engine to serve; null when none "
            "was named. Declared here because this model is the DELETE route's "
            "response_model and is `extra='ignore'` — a summary key the schema "
            "does not declare is dropped before it reaches the gateway."
        ),
    )
    segments: list[StreamingUsageSegment] = Field(
        default_factory=list,
        description=(
            "Per-engine usage breakdown; one ledger row each. Empty when no ASR "
            "model was ever resolved. ADDITIVE to the engine/deployment scalars "
            "above, which stay the last-loaded engine for an older gateway."
        ),
    )
    language_mode: str | None = Field(
        default=None, description="End-user language mode id, e.g. 'ml-en'"
    )
    channel_count: int = Field(
        default=1,
        ge=1,
        description=(
            "Distinct microphone source count for this session, "
            "echoed for usage repricing; 1 for a single-mic session."
        ),
    )


class StreamingAvailabilityResponse(BaseModel):
    """Response for ``GET /internal/streaming/availability``."""

    available: bool = Field(
        ..., description="Whether the streaming module is initialized and has capacity"
    )
    status: str = Field(..., description="Module status: ready, not_initialized, at_capacity")
    max_concurrent: int = Field(default=0, description="Maximum concurrent sessions")
    current_active: int = Field(default=0, description="Currently active sessions")
    available_slots: int = Field(default=0, description="Remaining available slots")
