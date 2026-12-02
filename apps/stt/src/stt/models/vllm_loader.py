"""`vllm` speech-to-text loader (TASK-1021, contract C-5).

The in-cluster ``vllm`` service (``apps/vllm``, contract C-3) decodes Whisper
windows behind the OpenAI transcription schema, ``POST {base_url}/audio/transcriptions``.
This process holds no weights for it, so there is nothing to download, cache or
evict: the loader turns the gateway-injected ``provider_overrides["vllm"]`` entry —
the SYSTEM ``AiProviderConnection(stt, vllm)`` row, or a tenant sibling under
``vllm:<slug>`` — into a :class:`VllmAsrConfig`, and fails CLOSED by name when the
entry is absent.

No vendor credential exists: the service is platform hardware, so the loader is
``SELF_HOSTED`` and outbound calls authenticate with this service's own
``INTERNAL_ACCESS_TOKEN`` as ``X-Service-Token`` (decision D-10). Transcription is
done by ``streaming/vllm_asr.py``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import structlog

from ..core.config.settings import get_settings
from ..core.exceptions import ModelLoadError
from ..pipeline.dto import AiModelConfig, AiModelFormat
from .base_loader import BaseModelLoader, CredentialPosture, LoadedModel
from .cloud_asr import resolve_override_key

logger = structlog.get_logger(__name__)

#: The `AiModel.libraryName` a vLLM-served row declares, and the provider id its
#: SYSTEM connection is keyed under on the `provider_overrides` wire.
VLLM_LIBRARY = "vllm"
VLLM_OVERRIDE_KEY = "vllm"
#: Per-request timeout when the connection declares none (contract C-5 `timeout_s?`).
DEFAULT_VLLM_TIMEOUT_S = 30.0


@dataclass(frozen=True)
class VllmAsrConfig:
    """Where and how to reach the `vllm` service for one model. Held in ``LoadedModel.model``."""

    base_url: str  # e.g. http://hope-vllm-asr:8867/v1
    model_slug: str  # the AiModel slug — sent as the OpenAI `model` field
    # Per-process in-flight cap for this base_url. The loader always sets it (TASK-1184 W4,
    # :func:`_inflight_bound`); ``None`` survives only for configs built elsewhere.
    max_concurrent: int | None
    timeout_s: float
    # TASK-1176 — of `max_concurrent`, the slots partials may never take (finals first).
    # Meaningless while `max_concurrent` is None; clamped at use by
    # `effective_reserved_for_finals`. Like the cap, it binds per process and event loop.
    reserved_for_finals: int = 0
    # TASK-1184 W8 — True when ``max_concurrent`` already counts THIS process only (the session
    # capacity / worker concurrency fallbacks); a declared (connection) cap is pool-wide and is
    # divided by the live STT workers at use (``vllm_asr.effective_cap``).
    per_process_cap: bool = False


def effective_reserved_for_finals(max_concurrent: int, reserved_for_finals: int) -> int:
    """``reserved_for_finals`` clamped to ``[0, max_concurrent - 1]``.

    At least one slot always stays open to partials: a reservation of every slot
    would silently turn live captions off.
    """
    return max(0, min(int(reserved_for_finals), int(max_concurrent) - 1))


def _reserved_for_finals(raw: object) -> int:
    """An integer >= 0 is kept; anything else (negative, bool, float, string) is 0."""
    if isinstance(raw, int) and not isinstance(raw, bool) and raw >= 0:
        return raw
    if raw is not None:
        logger.warning(
            "stt.vllm.reserved_for_finals_invalid",
            value_type=type(raw).__name__,
            detail="reserved_for_finals must be an integer >= 0; treated as 0",
        )
    return 0


def _max_concurrent(raw: object) -> int | None:
    """A number whose ``int()`` is >= 1 is kept; anything else is None (not declared).

    ``int(0.5)`` is 0, and a ``Semaphore(0)`` would make every final wait forever, so a
    value that truncates below one slot counts as not declared, and
    :func:`_inflight_bound` supplies the bound instead.
    """
    if isinstance(raw, (int, float)) and not isinstance(raw, bool) and int(raw) >= 1:
        return int(raw)
    if raw is not None:
        logger.warning(
            "stt.vllm.max_concurrent_invalid",
            value_type=type(raw).__name__,
            detail="max_concurrent must be a number of at least 1; the process bound applies",
        )
    return None


def get_execution_profile() -> Any:
    """The streaming runtime's execution profile, or ``None`` outside the streaming runtime.

    Imported at call time: ``stt.streaming._runtime`` imports the session manager, which
    imports the loaders.
    """
    from ..streaming._runtime import get_execution_profile as _profile

    return _profile()


def _inflight_bound(declared: int | None) -> tuple[int, str]:
    """TASK-1184 W4 (F-15) — the in-flight bound, never unbounded, and where it came from.

    1. ``connection`` — the connection's ``max_concurrent``. The platform admin writes it
       from the serving spec (the pool's ``maxNumSeqs x inflightFactor``, the lease cap
       ``apps/vllm`` answers 429 beyond).
    2. ``session_capacity`` — this process's streaming session capacity (execution
       profile, or the governed ``stt.streaming.maxConcurrent``). A live session keeps
       at most one final in flight, so this never starves a final it admitted.
    3. ``worker_concurrency`` — outside the streaming runtime (the batch worker), the
       governed ``stt.workers.concurrency``.
    """
    if declared is not None:
        return declared, "connection"
    profile = get_execution_profile()
    streams = getattr(profile, "max_concurrent_streams", 0) if profile is not None else 0
    if isinstance(streams, int) and streams >= 1:
        return streams, "session_capacity"
    return max(1, int(get_settings().worker_threads)), "worker_concurrency"


def is_vllm_served(model_config: Any) -> bool:
    """Whether a model config names the `vllm` serving library.

    A vLLM row keeps its artifact ``format`` (``SAFETENSOR``); the SELECTION key is
    ``libraryName`` (TASK-944 B2), so the pre-load decisions that branch on the
    engine read the library, not the format.
    """
    library = getattr(model_config, "library_name", None)
    return isinstance(library, str) and library.strip() == VLLM_LIBRARY


class VllmLoader(BaseModelLoader):
    """Loader for Whisper served by the in-cluster `vllm` service (REST, no weights)."""

    # Platform hardware: there is no vendor key to fail closed on, and none may be
    # declared. The connection entry carries WHERE to call, never a secret.
    credential_posture = CredentialPosture.SELF_HOSTED
    override_key = None

    @property
    def supported_formats(self) -> list[AiModelFormat]:
        return [AiModelFormat.VLLM]

    async def load(
        self,
        model_config: AiModelConfig,
        provider_overrides: dict[str, object] | None = None,
    ) -> LoadedModel:
        """Build the :class:`VllmAsrConfig` from the connection entry.

        Raises:
            ModelLoadError: when no enabled `vllm` connection reached this call.
        """
        entry = resolve_override_key(
            provider_overrides,
            VLLM_OVERRIDE_KEY,
            connection_key=model_config.connection_key,
        )
        base_url = entry.get("base_url") if entry else None
        if not isinstance(base_url, str) or not base_url.strip():
            raise ModelLoadError(
                "vllm connection not configured: enable the SYSTEM "
                "AiProviderConnection(stt, vllm) with its baseUrl",
                details={
                    "model_slug": model_config.slug,
                    "connection_key": model_config.connection_key or VLLM_OVERRIDE_KEY,
                    "has_entry": entry is not None,
                },
            )
        assert entry is not None  # narrowed by the base_url check above

        max_concurrent, bound_source = _inflight_bound(_max_concurrent(entry.get("max_concurrent")))
        raw_timeout = entry.get("timeout_s")
        timeout_s = (
            float(raw_timeout)
            if isinstance(raw_timeout, (int, float))
            and not isinstance(raw_timeout, bool)
            and raw_timeout > 0
            else DEFAULT_VLLM_TIMEOUT_S
        )
        config = VllmAsrConfig(
            base_url=base_url.strip(),
            model_slug=model_config.slug,
            max_concurrent=max_concurrent,
            timeout_s=timeout_s,
            reserved_for_finals=_reserved_for_finals(entry.get("reserved_for_finals")),
            per_process_cap=bound_source != "connection",
        )
        logger.info(
            "stt.vllm.model_bound",
            model_slug=model_config.slug,
            base_url=config.base_url,
            max_concurrent=max_concurrent,
            max_concurrent_source=bound_source,
            reserved_for_finals=effective_reserved_for_finals(
                max_concurrent, config.reserved_for_finals
            ),
            timeout_s=timeout_s,
        )
        return LoadedModel(
            model_id=model_config.id,
            model_slug=model_config.slug,
            model=config,
            format=AiModelFormat.VLLM,
            memory_mb=0,
            device="remote",
            extra={"is_remote": True, "provider": VLLM_OVERRIDE_KEY},
        )

    async def unload(self, loaded_model: LoadedModel) -> None:
        loaded_model.model = None

    def estimate_memory(self, model_config: AiModelConfig) -> int:
        return 0
