"""Application settings using Pydantic Settings."""

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from hope_env import hope_settings_sources, load_env, real_secret, register_settings_cache
from pydantic import AliasChoices, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from stt.core.control_plane import moved_alias

_SERVICE_ROOT = Path(__file__).resolve().parents[4]  # …/apps/stt
# Service-local overlay, ranked BELOW os.environ by pydantic-settings and so
# below both the host env and the root `.env.<env>` the shared loader applies.
# Retained because API_GATEWAY_KEY has no declaration in the root env files yet
# (it still needs to move there).
_ENV_FILE = _SERVICE_ROOT / ".env"

#: The log-line contract's level spellings (TASK-1180) → the stdlib names this
#: field holds. `TRACE` has no stdlib level and no uvicorn level; it means DEBUG here.
_CONTRACT_LEVEL_NAMES = {"WARN": "WARNING", "FATAL": "CRITICAL", "TRACE": "DEBUG"}


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    # Init > host env > secrets_dir (Vault Agent) > .env.<NODE_ENV> > default.
    settings_customise_sources = hope_settings_sources

    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.is_file() else None,
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Application
    #
    # This class carries NO `env_prefix`, so every field below resolves to its
    # BARE uppercased name. That was defensible when each service read its own
    # file; since lane C all seven deployables read ONE
    # `.env.<NODE_ENV>`, and a flat file has exactly one value per key. `PORT`,
    # `HOST`, `DEBUG` and `LOG_LEVEL` therefore belong to whoever writes them
    # last — in `.env.test` that is the gateway, which sets `PORT=8968`, so
    # `settings.port` here reads the API's port. Nothing has broken only because
    # `scripts/dev-service.sh` passes `--port` to uvicorn before the file is
    # read; anything that consults `settings.port` gets the wrong answer.
    #
    # The prefixed name is listed FIRST so it wins, and the bare name stays
    # accepted so existing deployments keep working. Fields that name genuinely
    # SHARED infrastructure — `REDIS_URL`, `MINIO_*` — are deliberately left
    # bare: one address, one value, every service.
    # BUILD IDENTITY, not configuration — and therefore not settable from env
    # (rule 09 §Release Versioning: build identity "must never be made settable
    # from a Deployment manifest, an env file, or `turbo.json#globalEnv`"). The
    # authoritative version is the release tag baked into the image's
    # `build-info.json`, which `hope_env.BuildInfoReader` reads; these two are
    # only the in-process labels used before that file is consulted. They were
    # bare fields, so `APP_VERSION=9.9.9` in the shared env file would have made
    # this service report a version nobody built — the exact defect that had
    # `apps/api` reporting `0.1.0` in every deployed environment.
    app_name: str = Field(default="stt", validation_alias=moved_alias("app_name"))
    app_version: str = Field(default="2.0.0", validation_alias=moved_alias("app_version"))
    debug: bool = Field(default=False, validation_alias=AliasChoices("STT_DEBUG", "DEBUG"))
    host: str = Field(default="0.0.0.0", validation_alias=AliasChoices("STT_HOST", "HOST"))
    port: int = Field(default=8861, validation_alias=AliasChoices("STT_PORT", "PORT"))
    # TASK-1180 C-1: the shared bootstrap `LOG_LEVEL` only — `STT_LOG_LEVEL` is
    # retired. The live level is the platform `logLevel` (`hope_obs.apply_log_config`).
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = Field(
        default="INFO", validation_alias=AliasChoices("LOG_LEVEL", "log_level")
    )

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, v: str) -> str:
        """Case-insensitive, and the log-line contract's spellings (``warn``, ``fatal``,
        ``trace``) map onto the stdlib names, since ``LOG_LEVEL`` is shared with the gateway."""
        if isinstance(v, str):
            upper = v.strip().upper()
            return _CONTRACT_LEVEL_NAMES.get(upper, upper)
        return v

    # CORS — EMPTY by default. stt handles PHI audio, and the browser never
    # talks to :8861 directly (the gateway fronts every route), so there is no
    # origin this service can name for itself. `["*"]` was the shipped default;
    # an operator with a genuine direct-browser need sets CORS_ORIGINS
    # explicitly rather than inheriting a wildcard nobody chose.
    cors_origins: list[str] = Field(default_factory=list)

    # TASK-1006 — no database fields. Selection arrives from the gateway as a
    # `ResolvedAsrSpec`; the read-only Postgres connection (`DATABASE_ENABLED`,
    # `DATABASE_URL`, `DATABASE_POOL_SIZE`, `DATABASE_MAX_OVERFLOW`) existed only for
    # the pre-agent `pipeline_id` path and was removed with it.

    # Redis (Dramatiq broker)
    redis_url: str = Field(
        default="redis://localhost:6379/0",
        description="Redis connection string for Dramatiq",
    )

    # MinIO (Object storage)
    minio_endpoint: str = "localhost:9000"
    # EMPTY defaults, not `minio_admin`. A credential is never a literal in code
    # (rule 00 §Configuration Principles), and a WORKING default is the worse
    # half of that rule: it silently masks a failure to load the real one, so
    # the first environment where the compiled-in credential does not happen to
    # be valid is the first place anyone finds out. Both are registered
    # `vault-kv` platform secrets (`minio.accessKey` / `minio.secretKey` in
    # `platform-secrets.descriptors.ts`) and reach this process either through
    # the Vault Agent `secrets_dir` tier or `.env.dev`.
    minio_access_key: SecretStr = SecretStr("")
    minio_secret_key: SecretStr = SecretStr("")
    minio_secure: bool = False
    # ⚠️ DELIBERATE, REVERSIBLE SECURITY RELAXATION (owner ruling 2026-08-30,
    # `MINIO_CERT_CHECK`). Defaults to False — TLS certificates are NOT
    # verified. That is a statement about how this platform is deployed today,
    # not about what is safe: there is no private CA, MinIO serves HTTPS on
    # :9000 with a certificate nothing here can chain to a trusted root, and
    # MinIO authenticates with a service account (access key + secret) rather
    # than the certificate. Defaulting to "verify" would fail every object-store
    # call closed. PHI hardening is explicitly de-prioritised for now; when a CA
    # lands, set `MINIO_CERT_CHECK=true` (or flip this default) — grep
    # `MINIO_CERT_CHECK` for every consumer, in this service and in apps/api /
    # apps/harness.
    minio_cert_check: bool = False
    minio_audio_bucket: str = "hope-audio"
    minio_chunk_bucket: str = "hope-audio-chunks"

    @field_validator("minio_endpoint", mode="before")
    @classmethod
    def _default_minio_endpoint_when_blank(cls, v: str) -> str:
        """`MINIO_ENDPOINT` is deliberately blank in the shared env file — it's
        apps/api's bootstrap-fallback tier (empty until the SYSTEM storage row
        exists), and apps/api treats a blank value as absent. Do the same here
        instead of passing "" straight to the MinIO client.
        """
        if isinstance(v, str) and not v.strip():
            default = cls.model_fields["minio_endpoint"].default
            assert isinstance(default, str)
            return default
        return v

    # Object storage provider (platform default for the no-descriptor path).
    # Per-tenant requests may override this via a `storage` descriptor.
    #
    # CONTROL-PLANE OWNED. The value comes from
    # `storage.platformDefault.provider` — the SYSTEM `TenantStorageConfig` row that
    # apps/api resolves through the same cascade — so the env path is closed
    # structurally, like every other migrated field. The default below is the
    # BOOTSTRAP floor and is byte-identical to the pre-migration one, so a service
    # that starts against an unreachable control plane behaves exactly as before.
    storage_provider: Literal["minio", "aws_s3", "azure_blob"] = Field(
        default="minio",
        validation_alias=moved_alias("storage_provider"),
        description=(
            "Default object-storage provider when no per-tenant storage "
            "descriptor is supplied. The default keeps using the global MinIO "
            "client unless set to 'azure_blob'. Set it on the platform storage "
            "row, not in env — STORAGE_PROVIDER no longer reaches this field."
        ),
    )
    azure_storage_account: str = Field(
        default="",
        description="Default Azure storage account name (used when STORAGE_PROVIDER=azure_blob).",
    )
    azure_storage_account_key: SecretStr = Field(
        default=SecretStr(""),
        description="Default Azure storage account shared key.",
    )
    # A connection string embeds `AccountKey=…`, so it is a credential in full.
    azure_storage_connection_string: SecretStr = Field(
        default=SecretStr(""),
        description="Default Azure connection string (preferred over account/key when set).",
    )
    azure_storage_endpoint_suffix: str = Field(
        default="core.windows.net",
        description="Default Azure storage endpoint suffix.",
    )

    # ── CANONICAL internal credential (owner decision D-D, 2026-08-17) ──────
    # ONE shared access token for ALL internal service-to-service communication,
    # identical across every HOPE service, set by the DevOps engineer, internal
    # use only. This is what stt ACCEPTS inbound as `X-Service-Token`.
    #
    # Unlike the other five services there is NO legacy `STT_SERVICE_TOKEN` to
    # fall back to — documented as deliberate in the settings registry ("There is
    # no `STT_SERVICE_TOKEN`"): stt authenticates OUTBOUND to the gateway with
    # `X-Internal-Service-Key` + `api_gateway_key` below, which is a registered
    # ApiKey row rather than a free-form shared secret and is therefore not an
    # inbound credential. Minting one to complete the pattern would grow the
    # bootstrap env floor that D-B says must not grow.
    #
    # Empty ⇒ inbound auth bypassed, but ONLY in a local/dev environment; see
    # `stt.core.service_auth`.
    internal_access_token: SecretStr = Field(
        default=SecretStr(""),
        validation_alias=AliasChoices("INTERNAL_ACCESS_TOKEN"),
        description="Shared internal service access token accepted as X-Service-Token.",
    )

    @property
    def accepted_service_tokens(self) -> tuple[str, ...]:
        """Every token accepted as inbound ``X-Service-Token``.

        A tuple (rather than a scalar) to match the other five services'
        `accepted_service_tokens` contract, so the middleware here is the same
        code shape and a fallback credential could be appended without touching
        a call site. Empty ⇒ nothing is configured.
        """
        # `real_secret` maps the unfilled-secret sentinel onto "" so a `CHANGE_ME` token is
        # never ACCEPTED as a credential — see hope_env.placeholders.
        shared = real_secret(self.internal_access_token)
        return (shared,) if shared else ()

    # API Gateway (internal communication)
    api_gateway_url: str = Field(
        default="http://localhost:8868/api/v1",
        description="Internal API Gateway URL",
    )
    api_gateway_key: SecretStr = Field(
        default=SecretStr(""),
        description="Internal service authentication key",
    )
    api_gateway_timeout: int = Field(
        default=30,
        validation_alias=moved_alias("api_gateway_timeout"),
    )

    # Model Cache
    # The two fields below are BOOTSTRAP FALLBACKS; their runtime values come
    # from the control plane (effective-config → ModelCache.apply_retention).
    model_cache_max_models: int = Field(
        validation_alias=moved_alias("model_cache_max_models"),
        default=5,
        description=(
            "Maximum number of models in LRU cache. Bootstrap fallback — the runtime "
            "value comes from the control plane (effective-config)."
        ),
    )
    model_cache_ttl_seconds: int = Field(
        validation_alias=moved_alias("model_cache_ttl_seconds"),
        default=3600,
        ge=60,
        le=3600,
        description=(
            "Idle TTL for cached models in seconds (product clamp: "
            "min 60s / max 3600s). Active sessions pin models so TTL applies "
            "only after the last release. Bootstrap fallback — the runtime value "
            "comes from the control plane (effective-config); the clamp is "
            "re-applied to whatever is served."
        ),
    )

    # HuggingFace
    huggingface_cache_dir: str = Field(
        default_factory=lambda: (
            os.environ.get("HF_HOME") or os.path.expanduser("~/.cache/huggingface/hub")
        ),
        description="HuggingFace model cache directory",
    )
    # CLOSED. The HuggingFace token is a BYO credential on
    # `AiProviderConnection` (`service='model-registry'`, `provider='huggingface'`),
    # resolved tenant -> SYSTEM for the tenant that OWNS the model being
    # fetched. See `stt/core/model_credentials.py`.
    #
    # The `validation_alias` is a DEAD name no environment variable matches, and
    # `populate_by_name` is deliberately OFF, so the field name cannot re-open an
    # env path either. This is structural, not advisory: the reference pattern is
    # `apps/tts/src/tts/core/config.py` `AzureSpeechConfig.api_key`.
    #
    # The field itself remains so `Settings` stays constructible with an explicit
    # value in tests; nothing in production reads it.
    huggingface_token: SecretStr | None = Field(
        default=None,
        validation_alias="HUGGINGFACE_TOKEN__ENV_REMOVED",
        description=(
            "DEPRECATED and env-CLOSED. The HuggingFace token is a "
            "model-registry provider connection, resolved per model-owner tenant."
        ),
    )

    # Bootstrap credentials for `s3://` model sources (MinIO-compatible).
    # All optional: unset simply means an `s3://` source_uri errors cleanly rather
    # than silently falling back. This `Settings` class carries NO env_prefix, so
    # the documented `STT_MODEL_S3_*` names are wired via explicit aliases —
    # every service shares one env file, and un-prefixed names would collide.
    #
    # ONE name each. The `STT_V2_MODEL_S3_*` second spelling is gone:
    # it was a rename shim from the service's `stt-v2` days, and
    # nothing anywhere — code, sample, or comment — ever stated when the two
    # names would carry DIFFERENT values. So it was a coin flip which one an
    # operator set and a coin flip which one won, on fields that carry
    # credentials. `turbo.json#globalEnv` and the generated `.env.sample` still
    # list the `_V2_` names; retiring those declarations belongs to the env-file
    # lane (Phase 1.5), which owns both generated artifacts.
    # CLOSED, all three. Endpoint, access key id and secret key are
    # ONE credential and now live together on `AiProviderConnection`
    # (`service='model-registry'`, `provider='s3'`): `baseUrl` = endpoint,
    # `extraJson.accessKeyId` = the non-secret principal, the encrypted field =
    # the secret. The endpoint travels with them rather than staying in env,
    # because a tenant that brings its own weights bucket brings its own host —
    # splitting the pair across two tiers is how you get a credential pointed at
    # the wrong endpoint.
    #
    # Dead `validation_alias` + `populate_by_name` OFF, same structural closure
    # as `huggingface_token` above.
    model_s3_endpoint: str | None = Field(
        default=None,
        validation_alias="STT_MODEL_S3_ENDPOINT__ENV_REMOVED",
        description="DEPRECATED and env-CLOSED. Now the model-registry/s3 connection's baseUrl.",
    )
    model_s3_access_key: SecretStr | None = Field(
        default=None,
        validation_alias="STT_MODEL_S3_ACCESS_KEY__ENV_REMOVED",
        description="DEPRECATED and env-CLOSED. Now the model-registry/s3 connection's extraJson.accessKeyId.",
    )
    model_s3_secret_key: SecretStr | None = Field(
        default=None,
        validation_alias="STT_MODEL_S3_SECRET_KEY__ENV_REMOVED",
        description="DEPRECATED and env-CLOSED. Now the model-registry/s3 connection's encrypted key.",
    )
    model_s3_secure: bool = Field(
        default=True,
        validation_alias="STT_MODEL_S3_SECURE",
        description=(
            "Use TLS for a BARE host:port s3:// model endpoint (set false for local MinIO). "
            "A URL-form endpoint — the platform-storage fallback's http://… — decides for itself."
        ),
    )

    @field_validator("huggingface_cache_dir", mode="before")
    @classmethod
    def _resolve_huggingface_cache_dir(cls, v: object) -> str:
        """Never let the HuggingFace cache dir collapse to an empty string.

        An explicitly-empty value (e.g. ``HUGGINGFACE_CACHE_DIR=`` in a .env
        file, or an env var set to ``""``) must be treated as *unset*. If it
        is allowed through, ``os.makedirs("")`` in the model loaders raises
        ``FileNotFoundError: [Errno 2] No such file or directory: ''`` and
        every model load fails. Fall back to ``HF_HOME`` (then the production
        default) when the configured value is missing or blank.
        """
        if v is None or not str(v).strip():
            return os.environ.get("HF_HOME") or os.path.expanduser("~/.cache/huggingface/hub")
        return str(v).strip()

    @field_validator("huggingface_token", mode="before")
    @classmethod
    def _normalize_huggingface_token(cls, v: object) -> str | None:
        """Treat a blank ``HUGGINGFACE_TOKEN`` as *unset* (``None``).

        An explicitly-empty value (e.g. ``HUGGINGFACE_TOKEN=`` in a .env file,
        or an env var set to ``""``) must not be forwarded to the HuggingFace
        libraries. Passing ``token=""`` builds an ``Authorization: Bearer ``
        header with no credential, which raises
        ``Illegal header value b'Bearer '`` on every model load. Returning
        ``None`` lets huggingface_hub fall back to the ``HF_TOKEN`` environment
        variable / local cache (or anonymous access for public models).
        """
        if v is None or not str(v).strip():
            return None
        return str(v).strip()

    # CLOUD ASR ENGINES (Azure Speech, Azure AI Foundry, Sarvam, OpenAI) HAVE NO
    # SETTINGS FIELDS AT ALL — TASK-880.
    #
    # Their KEYS never had one: every cloud STT engine is BYOK and its credential is
    # resolved per request from `AiProviderConnection` (tenant, else SYSTEM). What
    # remained here were the non-secret halves — `azure_speech_region`,
    # `azure_foundry_endpoint`, `sarvam_base_url`, `openai_base_url` — plus the
    # `azure_foundry_enabled` preview flag.
    #
    # Every one of them is a property of the CONNECTION, and a connection reaches a
    # loader only as a `provider_overrides` entry, which exists only behind an ENABLED,
    # KEYED row — the same row that carries `baseUrl` and `region`. So these fields
    # could only ever have patched a row that forgot to set its own, while making a
    # PUBLIC vendor endpoint (api.sarvam.ai, api.openai.com) the silent default on a
    # PHI platform. The loaders now fail closed and name the row.
    #
    # `azure_foundry_enabled` is replaced by the row's own three states rather than by
    # another flag: no row / disabled / keyless = no entry = the engine cannot load,
    # which is the preview veto, seeded OFF on the SYSTEM row and now decidable per
    # tenant. Foundry also has its OWN `azure-foundry` row instead of aliasing
    # `azure-speech`, so enabling Speech no longer enables a PREVIEW service for PHI.

    # parakeet.cpp — ggml runtime for NVIDIA Parakeet/Nemotron ASR
    # (engine PARAKEET_CPP). No official Python bindings exist upstream
    # (mudler/parakeet.cpp is C API + CLI); the loader lazy-imports a
    # binding module when present, else loads the shared library path below.
    parakeet_cpp_library_path: str | None = Field(
        validation_alias=moved_alias("parakeet_cpp_library_path"),
        default=None,
        description="Path to libparakeet shared library (env PARAKEET_CPP_LIBRARY_PATH)",
    )
    parakeet_cpp_num_threads: int = Field(
        validation_alias=moved_alias("parakeet_cpp_num_threads"),
        default=4,
        description="CPU threads for parakeet.cpp inference",
    )

    # whisper.cpp — ggml runtime for GGUF whisper-large-v3-turbo
    # (engine WHISPER_CPP), via the maintained `pywhispercpp` binding.
    whisper_cpp_num_threads: int = Field(
        validation_alias=moved_alias("whisper_cpp_num_threads"),
        default=8,
        description="CPU threads for whisper.cpp inference",
    )
    # TASK-1009 — cross-stream batching for the faster-whisper (CTranslate2) engine.
    # OFF by default: with it off every decode takes the per-call path unchanged.
    faster_whisper_batch_enabled: bool = Field(
        validation_alias=moved_alias("faster_whisper_batch_enabled"),
        default=False,
        description=(
            "Decode windows from concurrent streaming sessions on one faster-whisper model "
            "as one batch. Applies to sessions started after the change."
        ),
    )
    faster_whisper_batch_max_batch_size: int = Field(
        validation_alias=moved_alias("faster_whisper_batch_max_batch_size"),
        default=8,
        description="Most windows one cross-stream batch decodes at once.",
    )
    faster_whisper_batch_max_wait_ms: int = Field(
        validation_alias=moved_alias("faster_whisper_batch_max_wait_ms"),
        default=25,
        description="Longest a window waits for batch-mates before a partial batch decodes.",
    )
    faster_whisper_batch_max_queue: int = Field(
        validation_alias=moved_alias("faster_whisper_batch_max_queue"),
        default=256,
        description="Windows allowed to wait per model; beyond it a decode fails fast.",
    )
    # TASK-880 — `whisper_cpp_max_audio_seconds` and
    # `whisper_cpp_consultation_prompt_enabled` lived here. The decode window belongs to
    # the MODEL (`AiModel._metadata.asr.maxDecodeWindowSec` -> `InferenceConfig`), and the
    # prompt belongs to the AGENT (`instruction.initialPrompt`, which already reached the
    # adapter through `compose_prompt`). Neither is a property of this process.

    # VAD — Silero v5 ONNX.
    # TASK-880 — `vad_model_path` lived here. The weights are an `AiModel`
    # (`VOICE_ACTIVITY_DETECTION`) row, and its `localPath` already travels on every
    # session as `ResolvedAsrSpec.models.vad.localPath`; `get_vad_service` takes it from
    # there and resolves from the HuggingFace cache when the row stages no local copy —
    # which is what the deleted key's own default (empty = auto-download) did.
    vad_threshold: float = Field(
        validation_alias=moved_alias("vad_threshold"),
        default=0.5,
        description="Silero VAD speech detection threshold (0.0–1.0)",
    )
    vad_min_speech_duration_ms: int = Field(
        validation_alias=moved_alias("vad_min_speech_duration_ms"),
        default=100,
        description="Minimum speech segment length in ms (100 so short clinical confirmations survive)",
    )
    vad_min_silence_duration_ms: int = Field(
        validation_alias=moved_alias("vad_min_silence_duration_ms"),
        default=500,
        description="Minimum silence to end speech segment in ms",
    )
    # TASK-880 — `vad_speech_pad_ms` lived here. Padding is an AGENT tuning knob beside
    # the three above it (`audioFrontEnd.vad.speechPadMs` -> `VadConfig.padding_ms`); a
    # caller that passes nothing gets the dataclass default, not a per-process setting.

    # Diarization -- device placement only.
    # TASK-887 — `diarization_hf_model_id` lived here and named THE platform speaker-embedding
    # model. Diarization is now a declared ASR-agent option: the agent binds the
    # `SPEAKER_EMBEDDING` row (`ResolvedAsrSpec.models.embedding`) for a session, and the
    # gateway pushes the same model to `/internal/voice-profile/extract` at enrollment. There is
    # no process-wide embedding model and no singleton that could serve one.
    diarization_device: str = Field(
        validation_alias=moved_alias("diarization_device"),
        default="auto",
        description="Device for pyannote inference (auto, cuda, cpu)",
    )

    # Voice profile enrollment
    # TASK-887 — `voice_profile_min_similarity` lived here. How confidently a clinic wants a
    # real name attached to speech is an agent decision, so it is the agent's
    # `audioFrontEnd.diarization.matchThreshold`, pushed per enrollment request and carried
    # per session on `ResolvedAsrSpec`. `DiarizationConfig.match_threshold` holds the engine
    # default for the "agent said nothing" case.
    #
    # There is deliberately NO `voice_profile_embedding_dim` EITHER — and since TASK-887 no
    # module constant behind it: `UserVoiceProfile.embedding` is a dimension-agnostic pgvector
    # `vector`, and a profile records the model that embedded it, so width is a property of the
    # model the agent named, not of the deployment.

    # Worker settings
    worker_threads: int = Field(
        validation_alias=moved_alias("worker_threads"),
        default=4,
        description="Number of Dramatiq worker threads per process",
    )
    worker_poll_timeout_ms: int = Field(
        validation_alias=moved_alias("worker_poll_timeout_ms"),
        default=1000,
        description="Dramatiq consumer poll interval max-backoff in milliseconds",
    )
    worker_max_retries: int = Field(
        validation_alias=moved_alias("worker_max_retries"),
        default=3,
        description="Maximum job retry attempts",
    )

    # ONNX Runtime threading
    onnx_num_threads: int = Field(
        validation_alias=moved_alias("onnx_num_threads"),
        default=0,
        description=(
            "Number of threads for ONNX Runtime intra_op parallelism. "
            "0 = auto (recommended): ONNX Runtime auto-sizes to physical "
            "CPU core count with proper thread affinity. Set explicitly "
            "only if profiling shows benefit."
        ),
    )

    # PyTorch threading (critical for CPU-only inference performance)
    torch_num_threads: int = Field(
        validation_alias=moved_alias("torch_num_threads"),
        default=0,
        description=(
            "Number of threads for PyTorch intra-op parallelism "
            "(torch.set_num_threads). 0 = auto: uses the number of "
            "physical CPU cores. In K8s, set this to match the CPU "
            "request/limit (e.g. 8 for 8-core pods) to avoid under- "
            "or over-subscribing."
        ),
    )
    torch_num_interop_threads: int = Field(
        validation_alias=moved_alias("torch_num_interop_threads"),
        default=1,
        description=(
            "Number of threads for PyTorch inter-op parallelism "
            "(torch.set_num_interop_threads). Default 1 is optimal "
            "for single-request inference. Increase only for "
            "concurrent batch processing."
        ),
    )

    # `PRELOAD_PIPELINES` is REMOVED. It had been marked
    # "DEPRECATED … not used for provider/model/pipeline selection" in its own
    # description while remaining fully settable, which is the worst of both:
    # an operator who set it got no warning and no effect on routing, because
    # request-time `pipeline_id` + the DB `AsrPipeline` row were the only
    # authority at the time. (Selection has since moved on again — TASK-861
    # made it a gateway-resolved `ResolvedAsrSpec` carried on the request, and
    # TASK-1006 dropped the `AsrPipeline` table outright; see the settings
    # class docstring above.) Models load lazily on first use; a warm-start
    # knob, if one is ever wanted again, belongs in the control plane like
    # every other.

    # Transcription settings
    transcription_timeout_seconds: int = Field(
        validation_alias=moved_alias("transcription_timeout_seconds"),
        default=600,
        description="Maximum transcription job timeout in seconds (default: 10 min)",
    )
    # TASK-880 — `transcription_chunk_length_s` and `transcription_stride_length_s`
    # lived here. Chunking is the AGENT's `decoding.{chunkLengthSec,strideLengthSec}`
    # (TASK-877, owner decision #9), and the engine defaults these carried are now
    # declared on `InferenceConfig` with every other engine default.

    # VAD segment merging
    segment_merge_gap_threshold_s: float = Field(
        validation_alias=moved_alias("segment_merge_gap_threshold_s"),
        default=2.0,
        description=(
            "Maximum gap (seconds) between adjacent VAD speech segments "
            "that allows merging into a single inference chunk.  Merging "
            "reduces the number of Whisper generate() calls, each of "
            "which incurs ~6s encoder overhead on CPU.  Default 2.0s "
            "works well for conversational audio with natural pauses.  "
            "Set to 0 to disable merging entirely."
        ),
    )

    # -------------------------------------------------------------------------
    # Streaming settings
    # -------------------------------------------------------------------------
    capacity_max_streams: int = Field(
        validation_alias=moved_alias("capacity_max_streams"),
        default=0,
        ge=0,
        description=(
            "TASK-1184 W4 — the live-session limit of the WHOLE STT fleet "
            "(`stt.capacity.maxStreams`). 0 = no fixed limit: the fleet admits up to the "
            "sum of the capacities its live workers declare. Control plane only."
        ),
    )
    streaming_max_concurrent: int = Field(
        validation_alias=moved_alias("streaming_max_concurrent"),
        default=0,
        description=(
            "Maximum number of concurrent streaming sessions. "
            "0 = auto-detect from ExecutionProfile based on hardware. "
            "Bootstrap fallback — the runtime value comes from the control plane "
            "(effective-config), applied after hardware detection."
        ),
    )
    streaming_max_batch_size: int = Field(
        validation_alias=moved_alias("streaming_max_batch_size"),
        default=0,
        description=(
            "Maximum batch size for the dynamic batch scheduler (GPU inference). "
            "0 = auto-detect from ExecutionProfile based on hardware."
        ),
    )
    streaming_session_persist_interval_s: float = Field(
        validation_alias=moved_alias("streaming_session_persist_interval_s"),
        default=5.0,
        description="How often (seconds) to persist session metadata to Redis.",
    )
    streaming_snapshot_interval_s: float = Field(
        validation_alias=moved_alias("streaming_snapshot_interval_s"),
        default=30.0,
        description="Interval (seconds) between audio snapshot uploads to S3 "
        "during active streaming sessions.",
    )
    streaming_max_audio_buffer_bytes: int = Field(
        validation_alias=moved_alias("streaming_max_audio_buffer_bytes"),
        default=500_000_000,
        description="Hard cap (bytes) on the in-memory audio buffer per session. "
        "Once exceeded, new frames are silently dropped and a warning is logged. "
        "Default ~500 MB ≈ ~87 min of 16 kHz mono s16le audio.",
    )
    streaming_session_timeout_s: int = Field(
        validation_alias=moved_alias("streaming_session_timeout_s"),
        default=60,
        description="Seconds of inactivity before a streaming session is auto-finalized by the reaper.",
    )
    streaming_audio_idle_timeout_s: int = Field(
        validation_alias=moved_alias("streaming_audio_idle_timeout_s"),
        default=300,
        description="Seconds of no audio data before STT auto-stops a streaming session (default 5 min).",
    )
    streaming_reaper_interval_s: int = Field(
        validation_alias=moved_alias("streaming_reaper_interval_s"),
        default=300,
        description="Interval (seconds) between background reaper scans for expired sessions.",
    )
    streaming_pause_max_s: int = Field(
        validation_alias=moved_alias("streaming_pause_max_s"),
        default=600,
        description=(
            "Seconds a streaming session may stay capture-PAUSED before the reaper "
            "publishes `pause_expired` and finalizes it. A paused session is "
            "exempt from the audio-idle reap until then."
        ),
    )
    streaming_transcript_persist_max_attempts: int = Field(
        validation_alias=moved_alias("streaming_transcript_persist_max_attempts"),
        default=3,
        description=(
            "Max attempts to persist the durable streaming transcript to the "
            "gateway during finalize. The transcript is the "
            "clinical system of record AND the harness auto-draft trigger, so a "
            "transient gateway blip is retried rather than silently swallowed. "
            "The persist endpoint is idempotent, so retries never double-create "
            "the transcript or re-trigger the harness. Must be >= 1."
        ),
    )
    streaming_transcript_persist_backoff_s: float = Field(
        validation_alias=moved_alias("streaming_transcript_persist_backoff_s"),
        default=0.5,
        description=(
            "Base backoff (seconds) between durable-transcript persist retries; "
            "the delay scales with the attempt number. 0 "
            "disables the wait (used in tests)."
        ),
    )
    streaming_transcript_outbox_max_attempts: int = Field(
        validation_alias=moved_alias("streaming_transcript_outbox_max_attempts"),
        default=10,
        description=(
            "Max re-drive attempts for a transcript in the durable Redis outbox "
            "before it is dropped with a loud alert. When the "
            "inline persist exhausts its retries on a TRANSIENT error the "
            "transcript is enqueued to a shared Redis outbox and re-driven by "
            "the reaper loop (any worker) with an idempotency key; a PERMANENT "
            "(4xx) error is dropped immediately rather than retried."
        ),
    )
    streaming_inference_drain_timeout_s: float = Field(
        validation_alias=moved_alias("streaming_inference_drain_timeout_s"),
        default=60.0,
        description=(
            "Max seconds finalize waits for the inference queue to drain before "
            "building the transcript. On timeout (e.g. GPU "
            "backlog) the still-queued tail utterances are transcribed inline "
            "rather than dropped, so the last utterance is never lost."
        ),
    )
    streaming_inference_queue_maxsize: int = Field(
        validation_alias=moved_alias("streaming_inference_queue_maxsize"),
        default=64,
        description=(
            "Bound on the per-session in-process inference queue "
            "(SessionManager._register_inference_runtime). F-08: the steady-state "
            "enqueue is a bounded wait_for (not a blocking put) — once the queue "
            "is full for longer than the bounded wait, the utterance is DROPPED "
            "(with a structured warning + counter) rather than blocking the "
            "single ingestion dispatch loop, which would otherwise stop XACK'ing "
            "Redis audio frames and let stt:audio's MAXLEN trim unread raw audio. "
            "The finalize-path drain uses the separate "
            "streaming_inference_drain_timeout_s bound and is unaffected."
        ),
    )
    streaming_inference_stop_timeout_s: float = Field(
        validation_alias=moved_alias("streaming_inference_stop_timeout_s"),
        default=30.0,
        description=(
            "Seconds to wait for a session's inference worker task to "
            "drain/stop before giving up (used both on graceful session "
            "removal and when force-finalizing on session-end)."
        ),
    )
    streaming_worker_heartbeat_s: int = Field(
        validation_alias=moved_alias("streaming_worker_heartbeat_s"),
        default=5,
        description=(
            "Interval (seconds) between worker heartbeats: the worker key, the session-lease "
            "renewals and the admission beat (TASK-1184 W8, decision a)."
        ),
    )
    streaming_worker_heartbeat_ttl_s: int = Field(
        validation_alias=moved_alias("streaming_worker_heartbeat_ttl_s"),
        default=15,
        description=(
            "TTL (seconds) of the worker heartbeat key AND of every session lease it renews. "
            "At least 3 x the interval: a smaller value is raised to that at start."
        ),
    )
    streaming_orphan_sweep_interval_s: int = Field(
        validation_alias=moved_alias("streaming_orphan_sweep_interval_s"),
        default=10,
        description=(
            "Interval (seconds) of the maintenance loop: capacity reconcile, unclaimed "
            "teardown summaries and the orphan sweep (TASK-1184 W8, off the heartbeat)."
        ),
    )
    streaming_recovery_max_attempts: int = Field(
        validation_alias=moved_alias("streaming_recovery_max_attempts"),
        default=5,
        description=(
            "Failed rebuilds of an orphaned streaming session before it is ended as "
            "unrecoverable (TASK-1184 W8 A6)."
        ),
    )
    streaming_recovery_backoff_cap_s: int = Field(
        validation_alias=moved_alias("streaming_recovery_backoff_cap_s"),
        default=300,
        description=(
            "Longest wait (seconds) between rebuild attempts of an orphaned streaming session; "
            "the wait doubles from the orphan-sweep interval (TASK-1184 W8 A6)."
        ),
    )
    streaming_recovery_full_scan_interval_s: int = Field(
        validation_alias=moved_alias("streaming_recovery_full_scan_interval_s"),
        default=600,
        description=(
            "Interval (seconds) of the recovery sweep's full keyspace pass, the safety net for "
            "sessions missing from the open-session index (TASK-1184 W8 A7)."
        ),
    )
    streaming_audio_stream_maxlen: int = Field(
        validation_alias=moved_alias("streaming_audio_stream_maxlen"),
        default=10000,
        description=(
            "Approximate MAXLEN for Redis audio streams (per-session). "
            "The SINGLE source of truth for the audio-stream "
            "bound: kept equal to the TS gateway bridge's XADD MAXLEN (the sole "
            "production writer of stt:audio). At ~30-80ms/frame this retains "
            "minutes of audio, comfortably ahead of the consumer group."
        ),
    )
    streaming_result_stream_maxlen: int = Field(
        validation_alias=moved_alias("streaming_result_stream_maxlen"),
        default=10000,
        description=(
            "Approximate MAXLEN for the per-session Redis result stream "
            "(stt:result). Bounds the stream DURING an active "
            "session (previously unbounded until the post-close EXPIRE). High "
            "enough that a keeping-up bridge/consumer never misses a result; "
            "overflowed finals remain in the durable transcript."
        ),
    )
    streaming_audio_trim_interval_s: float = Field(
        validation_alias=moved_alias("streaming_audio_trim_interval_s"),
        default=30.0,
        description=(
            "Minimum interval (seconds) between XTRIM MINID calls on the "
            "consumed portion of stt:audio:{session_id}. "
            "0 disables consumed-portion trimming (MAXLEN bound still applies)."
        ),
    )
    streaming_init_retry_interval_s: float = Field(
        validation_alias=moved_alias("streaming_init_retry_interval_s"),
        default=5.0,
        description=(
            "Seconds before the first retry of a streaming-module start that failed at "
            "boot (Redis unreachable). Doubles after each failed retry up to "
            "streaming_init_retry_max_interval_s. Retrying stops once streaming is up."
        ),
    )
    streaming_init_retry_max_interval_s: float = Field(
        validation_alias=moved_alias("streaming_init_retry_max_interval_s"),
        default=60.0,
        description=(
            "Ceiling (seconds) on the delay between streaming-module start retries. It "
            "also bounds how often the stt.streaming.init_retry event is logged."
        ),
    )
    streaming_extra_filler_patterns: str = Field(
        validation_alias=moved_alias("streaming_extra_filler_patterns"),
        default="",
        description=(
            "Pipe-separated extra regex alternates appended to the streaming "
            "hallucination filler pattern. Default empty — "
            "built-in English + Malayalam filler forms only."
        ),
    )
    streaming_punctuation_timeout_s: float = Field(
        validation_alias=moved_alias("streaming_punctuation_timeout_s"),
        default=0.4,
        description=(
            "Max seconds a streaming FINAL waits for Cadence-Fast "
            "punctuation before the raw text is published "
            "(0.3-0.5 s recommended). Applies only when the punctuation "
            "model resolves to 'cadence-fast'."
        ),
    )
    # TASK-880 — `streaming_partial_window_s` lived here. Its description named the
    # whisper.cpp force-emit window, which makes it a MODEL property:
    # `AiModel._metadata.asr.partialWindowSec` -> `StreamingConfig.partial_window_s`.
    # TASK-877 — the six `semantic_endpoint_*` fields and
    # `streaming_partial_interval_s` lived here. Every one duplicated a concept the
    # ASR AGENT owns, so they are deleted rather than dual-homed: endpointing mode,
    # its four tuning knobs, the end-of-utterance model and the partial cadence all
    # arrive per session on `ResolvedAsrSpec`. The three
    # `streaming_{batch_wait_ms,embedding_device,multi_gpu_strategy}` fields went
    # with them — TASK-872 removed their descriptors, and this ticket removed the
    # `execution_profile._apply_settings_overrides` branches that were their only
    # readers, so they could hold nothing but their own code default.
    streaming_result_stream_expire_s: int = Field(
        validation_alias=moved_alias("streaming_result_stream_expire_s"),
        default=3600,
        description="TTL (seconds) for Redis stream keys after session closes (1 hour).",
    )
    streaming_session_metadata_expire_s: int = Field(
        validation_alias=moved_alias("streaming_session_metadata_expire_s"),
        default=86400,
        description="TTL (seconds) for Redis session metadata keys after session closes (24 hours).",
    )

    # -------------------------------------------------------------------------
    # Real-time event publishing (Redis Pub/Sub)
    # -------------------------------------------------------------------------
    pubsub_channel_prefix: str = Field(
        validation_alias=moved_alias("pubsub_channel_prefix"),
        default="stt:transcription:",
        description=(
            "Redis Pub/Sub channel prefix for real-time transcription events. "
            "Full channel: {prefix}{job_id}. The NestJS subscriber listens on "
            "the same channel to relay events via SSE."
        ),
    )
    pubsub_enabled: bool = Field(
        validation_alias=moved_alias("pubsub_enabled"),
        default=True,
        description=(
            "Enable Redis Pub/Sub publishing for real-time transcription events. "
            "When disabled, the worker skips event publishing but still calls "
            "the gateway API for job lifecycle updates."
        ),
    )

    # -------------------------------------------------------------------------
    # Observability (OpenTelemetry + Prometheus)
    # -------------------------------------------------------------------------
    # `otel_enabled` / `otel_exporter_endpoint` are DEPRECATED (TASK-987 R-2):
    # `hope_obs.ObservabilityConfig` reads `OTEL_EXPORTER_OTLP_ENDPOINT`
    # directly, whose PRESENCE is the only enable signal — a boolean beside an
    # endpoint is exactly the shape that let NLP ship dead tracing (F-02).
    # `stt.core.telemetry.build_observability_config` still honours this pair
    # as a one-release fallback (with a `DeprecationWarning`) when the R-2
    # endpoint is absent — see `docs/operations/deprecation-register.md`.
    otel_enabled: bool = Field(
        default=False,
        description="DEPRECATED (TASK-987): set OTEL_EXPORTER_OTLP_ENDPOINT instead.",
    )
    otel_exporter_endpoint: str = Field(
        default="http://localhost:4317",
        description="DEPRECATED (TASK-987): set OTEL_EXPORTER_OTLP_ENDPOINT instead.",
    )
    otel_service_name: str = Field(
        default="stt",
        # Bare `OTEL_SERVICE_NAME` is also `apps/nlp`'s first-choice alias and
        # the gateway's own; in the one shared env file it can only ever name
        # ONE service, so every other service's traces get mislabelled. Prefixed
        # first, bare kept as the fallback.
        validation_alias=AliasChoices("STT_OTEL_SERVICE_NAME", "OTEL_SERVICE_NAME"),
        description="Service name in traces and metrics",
    )
    metrics_enabled: bool = Field(
        default=True,
        description="Enable Prometheus metrics on /metrics",
    )

    # -------------------------------------------------------------------------
    # Punctuation restoration (Cadence)
    # -------------------------------------------------------------------------
    punctuation_model_cache_dir: str | None = Field(
        validation_alias=moved_alias("punctuation_model_cache_dir"),
        default=None,
        description="Cache dir for punctuation model weights (None = HF default cache)",
    )
    punctuation_device: str = Field(
        validation_alias=moved_alias("punctuation_device"),
        default="auto",
        description="Device for punctuation inference: 'cpu', 'cuda', 'auto'",
    )
    punctuation_max_length: int = Field(
        validation_alias=moved_alias("punctuation_max_length"),
        default=300,
        description="Max sequence length / sliding window width for punctuation model",
    )


@lru_cache
def get_settings() -> Settings:
    """Get cached settings instance."""
    load_env()
    return Settings()


# stt is the ONE service that caches its settings, so it is the one service where
# a Vault Agent rewriting `/vault/secrets/*` in place would otherwise be served the
# pre-rotation value forever. Registering the cache lets `hope_env.reload_secrets()`
# drop it; the other five build a fresh `Settings()` per `get_settings()` call and
# need no bookkeeping.
register_settings_cache(get_settings.cache_clear)
