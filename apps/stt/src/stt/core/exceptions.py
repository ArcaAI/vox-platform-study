"""Custom exception hierarchy for STT Service."""

from typing import Any


class STTServiceError(Exception):
    """Base exception for STT service."""

    error_code: str = "STT_ERROR"

    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details or {}


# =============================================================================
# Configuration Errors (no retry)
# =============================================================================


class ConfigurationError(STTServiceError):
    """Base class for configuration-related errors."""

    error_code = "CONFIG_ERROR"


class ModelNotFoundError(ConfigurationError):
    """Requested model not found in registry."""

    error_code = "MODEL_NOT_FOUND"


class ResolvedSpecRequiredError(ConfigurationError):
    """A session or job arrived without the gateway-resolved ``ResolvedAsrSpec``.

    TASK-1006 — the spec is the ONLY selector: the pre-agent ``pipeline_id`` path and
    the Postgres reader behind it are gone, so there is nothing else to resolve an
    engine from. Also raised for a runtime key that no registered spec carries.
    """

    error_code = "RESOLVED_SPEC_REQUIRED"


# =============================================================================
# Audio Processing Errors (no retry)
# =============================================================================


class AudioProcessingError(STTServiceError):
    """Base class for audio processing errors."""

    error_code = "AUDIO_ERROR"


class AudioFormatError(AudioProcessingError):
    """Unsupported or invalid audio format."""

    error_code = "AUDIO_FORMAT_ERROR"


class AudioTooShortError(AudioProcessingError):
    """Audio is too short for processing."""

    error_code = "AUDIO_TOO_SHORT"


class AudioCorruptedError(AudioProcessingError):
    """Audio file is corrupted or unreadable."""

    error_code = "AUDIO_CORRUPTED"


# =============================================================================
# Model Errors (limited retry)
# =============================================================================


class ModelError(STTServiceError):
    """Base class for model-related errors."""

    error_code = "MODEL_ERROR"


class ModelLoadError(ModelError):
    """Failed to load model into memory."""

    error_code = "MODEL_LOAD_ERROR"


class ModelNotCacheServedError(ModelLoadError):
    """The row's DECLARED serving library is executed by a dedicated runtime, not by this cache.

    TASK-944 lane B2. A ``ModelLoadError`` subclass so every existing handler
    keeps catching it, but a DISTINCT type so "this cache does not load that
    kind of artifact" can never again be mistaken for "the weights are missing".
    The two used to be indistinguishable: a pyannote checkpoint handed to
    ``transformers`` fails offline with *"couldn't connect to huggingface.co ...
    couldn't find them in the cached files"*, which reads exactly like an absent
    snapshot, and twice sent this ticket looking at the data.

    The message MUST name the declared library and the runtime that owns it.
    """

    error_code = "MODEL_NOT_CACHE_SERVED"


class ModelDownloadError(ModelError):
    """Failed to download model from source."""

    error_code = "MODEL_DOWNLOAD_ERROR"


class ModelInferenceError(ModelError):
    """Error during model inference."""

    error_code = "MODEL_INFERENCE_ERROR"


class ModelOutOfMemoryError(ModelError):
    """Out of memory when loading model."""

    error_code = "MODEL_OOM_ERROR"


# =============================================================================
# Cloud ASR Errors (limited retry for transient, no retry for auth)
# =============================================================================


class CloudASRError(STTServiceError):
    """Base class for cloud ASR service errors."""

    error_code = "CLOUD_ASR_ERROR"
    #: Whether another attempt could succeed (a timeout, a 429, a 5xx). Set where the failure is
    #: classified; anything else, a refused endpoint included, is final.
    transient = False


class CloudASRAuthError(CloudASRError):
    """Authentication/credentials error for cloud ASR service."""

    error_code = "CLOUD_ASR_AUTH_ERROR"


class CloudASRQuotaError(CloudASRError):
    """Quota or rate-limit exceeded on cloud ASR service."""

    error_code = "CLOUD_ASR_QUOTA_ERROR"


class CloudASRTranscriptionError(CloudASRError):
    """Transcription failed on cloud ASR service."""

    error_code = "CLOUD_ASR_TRANSCRIPTION_ERROR"


class CloudASRJobError(CloudASRError):
    """A cloud ASR job failed in a way a retry would only repeat — and repeat at a cost.

    BUG-058: Sarvam's batch job API has no cancel/delete, so retrying a job that missed
    its deadline uploads the patient audio AGAIN while the first job may still run; and a
    vendor-returned storage URL refused by the egress check will be refused again. NOT
    retried by the broker (``NON_RETRYABLE_EXCEPTIONS``).
    """

    error_code = "CLOUD_ASR_JOB_ERROR"


class PlatformDefaultsOffJobError(STTServiceError):
    """TASK-1171 — a flagged batch job ran out of engines (platform defaults are off).

    The chain's own engines all failed and the platform default was NOT tried. The code
    is ``PLATFORM_DEFAULTS_OFF`` (mirrors ``streaming.engine_switch.PLATFORM_DEFAULTS_OFF_CODE``).
    Retryable by the broker, like the engine error it replaces.
    """

    error_code = "PLATFORM_DEFAULTS_OFF"


class PlatformDefaultsOffFinalJobError(PlatformDefaultsOffJobError):
    """Same run-out when the last engine error was itself non-retryable (e.g. bad key)."""


# =============================================================================
# Diarization Errors
# =============================================================================


class DiarizationError(STTServiceError):
    """Base class for diarization errors."""

    error_code = "DIARIZATION_ERROR"


class EmbeddingExtractionError(DiarizationError):
    """Failed to extract speaker embedding."""

    error_code = "EMBEDDING_EXTRACTION_ERROR"


class SpeakerIdentificationError(DiarizationError):
    """Failed to identify speaker."""

    error_code = "SPEAKER_IDENTIFICATION_ERROR"


# =============================================================================
# Transient Errors (retry)
# =============================================================================


class TransientError(STTServiceError):
    """Base class for transient/recoverable errors."""

    error_code = "TRANSIENT_ERROR"


class StorageError(TransientError):
    """MinIO/storage operation failed."""

    error_code = "STORAGE_ERROR"


class APIGatewayError(TransientError):
    """Communication with API Gateway failed."""

    error_code = "API_GATEWAY_ERROR"


class RedisConnectionError(TransientError):
    """Redis connection failed."""

    error_code = "REDIS_CONNECTION_ERROR"


class DatabaseConnectionError(TransientError):
    """Database connection failed."""

    error_code = "DATABASE_CONNECTION_ERROR"


# =============================================================================
# Job Errors
# =============================================================================


class JobError(STTServiceError):
    """Base class for job-related errors."""

    error_code = "JOB_ERROR"


class JobNotFoundError(JobError):
    """Requested job not found."""

    error_code = "JOB_NOT_FOUND"


class JobCancelledError(JobError):
    """Job was cancelled."""

    error_code = "JOB_CANCELLED"


class JobTimeoutError(JobError):
    """Job exceeded maximum timeout."""

    error_code = "JOB_TIMEOUT"


class JobTerminalError(JobError):
    """The job can never be claimed again — COMPLETED, CANCELLED or DEAD.

    The caller should ACK its message: no retry, however patient, will change
    the answer.

    Note the list no longer includes FAILED. Since TASK-992 the gateway
    re-attempts a FAILED job while retries remain, which is what finally makes
    ``transcribe_file``'s ``max_retries=3`` mean something; the LEGACY
    substring branch in ``gateway.py`` still treats FAILED as terminal,
    because an older gateway genuinely cannot restart one.
    """

    error_code = "JOB_TERMINAL"


class JobConflictError(JobError):
    """The job cannot be claimed RIGHT NOW, but the refusal is not final.

    Deliberately absent from ``NON_RETRYABLE_EXCEPTIONS`` below: the whole
    point is that the broker retries with backoff. Conflating this with
    ``JobTerminalError`` is the TASK-992 defect — a job whose worker died was
    redelivered, refused because the row still said PROCESSING, classified
    terminal, and ACKed into oblivion.
    """

    error_code = "JOB_CONFLICT"


# =============================================================================
# Transcription Errors
# =============================================================================


class TranscriptionError(STTServiceError):
    """Base class for transcription-related errors."""

    error_code = "TRANSCRIPTION_ERROR"


# =============================================================================
# Not Found Errors
# =============================================================================


class NotFoundError(STTServiceError):
    """Generic not found error."""

    error_code = "NOT_FOUND"


# =============================================================================
# Validation Errors
# =============================================================================


class ValidationError(STTServiceError):
    """Input validation failed."""

    error_code = "VALIDATION_ERROR"


# =============================================================================
# Streaming / Session-Lifecycle Errors
# =============================================================================


class SessionManagerDrainingError(STTServiceError):
    """Raised by SessionManager.create_session() when this worker process has
    been marked draining (a PLANNED scale-down, distinct from the ordinary
    "at capacity" ``StreamingCapacityExceededError``) — see
    """

    error_code = "SESSION_MANAGER_DRAINING"


class StreamingCapacityExceededError(STTServiceError):
    """TASK-1184 W4 (AC-5) — a new streaming session is refused for capacity.

    ``scope`` names what is full: ``fleet`` (every STT worker together),
    ``tenant`` (this tenant's share, ``stt.capacity.perTenantMaxStreams``) or
    ``worker`` (this process's local bound). ``used`` / ``limit`` belong to that
    scope. The create route answers 429 + ``Retry-After`` with :meth:`detail`; the
    gateway maps it to its own 429 and the WS path to close 1013 (OD-16).
    """

    error_code = "STT_CAPACITY_EXCEEDED"

    def __init__(self, *, scope: str, used: int, limit: int, retry_after_s: int) -> None:
        super().__init__(
            f"Live transcription is at capacity ({scope}: {used}/{limit}); "
            f"retry in {retry_after_s} s",
            details={"scope": scope, "used": used, "limit": limit},
        )
        self.scope = scope
        self.used = used
        self.limit = limit
        self.retry_after_s = retry_after_s

    def detail(self) -> dict[str, Any]:
        """The 429 body's ``detail`` — the wire contract the gateway reads."""
        return {
            "code": self.error_code,
            "scope": self.scope,
            "used": self.used,
            "limit": self.limit,
            "retryAfterSeconds": self.retry_after_s,
            "message": self.message,
        }


# =============================================================================
# Exception Groups for Retry Logic
# =============================================================================

# Exceptions that should NOT trigger a retry
NON_RETRYABLE_EXCEPTIONS = (
    ConfigurationError,
    AudioProcessingError,
    ValidationError,
    JobCancelledError,
    JobTerminalError,
    CloudASRAuthError,
    CloudASRJobError,
    PlatformDefaultsOffFinalJobError,
)

# Exceptions that should trigger a retry
RETRYABLE_EXCEPTIONS = (
    TransientError,
    ModelError,
    CloudASRQuotaError,  # Quota errors are transient — retry after backoff
)
