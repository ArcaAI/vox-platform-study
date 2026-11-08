"""`openai-compatible` speech-to-text loader — a TENANT's own server (TASK-1150, C-3/C-4), or
a self-hosted server the platform registered as a SYSTEM connection (TASK-1166).

A tenant runs an OpenAI-compatible transcription server (vLLM, LocalAI, Speaches, ...) and
registers it as an ``AiProviderConnection(stt, openai-compatible)``. A model row with
``libraryName = 'openai-compatible'`` binds to it. This process holds no weights, so there is
nothing to download, cache or evict: the loader turns the gateway-injected
``provider_overrides['openai-compatible:<slug>']`` entry into an
:class:`OpenAICompatibleAsrConfig` and fails CLOSED, by name, when the entry, its ``base_url``
or the routed wire model id is missing.

It models :mod:`stt.models.vllm_loader`, with the differences that follow from the server
being the TENANT's:

* **Posture is BYOK.** The credential is the tenant's bearer key. With ``authMode = none`` the
  key is the non-secret ``not-needed`` stand-in — still an ENTRY, and the entry's absence is
  what fails closed. Funding therefore meters ``BYOK`` against the tenant's connection
  (``resolve_usage_attribution``), as every tenant row does; this engine is NOT in the
  self-hosted set.
* **Egress is guarded for a tenant row.** A tenant-authored URL goes through the guard; see
  :mod:`stt.core.tenant_egress`. A SYSTEM connection (TASK-1166, ``funding = 'platform'``) is
  platform-operated, may be an in-cluster Service, and is not guarded (``platform_funded``).
* **The platform's identity never rides along.** ``X-Service-Token`` and ``X-Tenant-Id`` are
  for peers; this server receives only ``Authorization: Bearer <key>``.

Transcription is done by ``streaming/openai_compatible_asr.py``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import structlog
from pydantic import SecretStr

from ..core import tenant_egress
from ..core.exceptions import ModelLoadError
from ..pipeline.dto import AiModelConfig, AiModelFormat
from .base_loader import BaseModelLoader, CredentialPosture, LoadedModel
from .cloud_asr import resolve_override_key

logger = structlog.get_logger(__name__)

#: The `AiModel.libraryName` a tenant OpenAI-compatible row declares (C-3), and the provider
#: id its connection is keyed under on the `provider_overrides` wire (C-4: the DEFAULT
#: connection is `openai-compatible`, a sibling `openai-compatible:<slug>`).
OPENAI_COMPATIBLE_LIBRARY = "openai-compatible"
OPENAI_COMPATIBLE_OVERRIDE_KEY = "openai-compatible"
#: Per-request timeout when the connection declares none (`timeout_s?`). Longer than the
#: in-cluster `vllm` default: the tenant's hardware is not ours to size.
DEFAULT_TIMEOUT_S = 60.0


@dataclass(frozen=True)
class OpenAICompatibleAsrConfig:
    """Where and how to reach one tenant connection. Held in ``LoadedModel.model``."""

    base_url: str  # e.g. https://gpu.tenant.example.com/v1
    model_name: str  # the server's own model id — sent as the OpenAI `model` field
    api_key: SecretStr  # may be the non-secret `not-needed` stand-in
    timeout_s: float
    max_concurrent: int | None  # per-process in-flight cap for this connection; None = unbounded
    allowed_private_hosts: tuple[str, ...] = ()  # the tenant's `inference.egress` allow-list
    connection_id: str | None = None
    #: TASK-1166 — a SYSTEM connection (`funding == 'platform'`): platform-operated, possibly an
    #: in-cluster Service, so it is not egress-guarded. False for a tenant row and for any entry
    #: without the stamp (the fail-safe), so a hand-built config is guarded too.
    platform_funded: bool = False

    def __repr__(self) -> str:  # never leak the key, never print the URL
        return (
            f"OpenAICompatibleAsrConfig(model_name={self.model_name!r}, "
            f"connection_id={self.connection_id!r}, has_key=True)"
        )


def is_openai_compatible_served(model_config: Any) -> bool:
    """Whether a model config names the `openai-compatible` serving library.

    The row keeps whatever artifact ``format`` it declares; the SELECTION key is
    ``libraryName`` (TASK-944 B2), so every pre-load decision reads the library.
    """
    library = getattr(model_config, "library_name", None)
    return isinstance(library, str) and library.strip() == OPENAI_COMPATIBLE_LIBRARY


def _positive_number(raw: object) -> float | None:
    if isinstance(raw, (int, float)) and not isinstance(raw, bool) and raw > 0:
        return float(raw)
    return None


class OpenAICompatibleLoader(BaseModelLoader):
    """Loader for a tenant's OpenAI-compatible transcription server (REST, no weights)."""

    credential_posture = CredentialPosture.BYOK
    override_key = OPENAI_COMPATIBLE_OVERRIDE_KEY

    @property
    def supported_formats(self) -> list[AiModelFormat]:
        return [AiModelFormat.OPENAI_COMPATIBLE]

    async def load(
        self,
        model_config: AiModelConfig,
        provider_overrides: dict[str, object] | None = None,
    ) -> LoadedModel:
        """Build the :class:`OpenAICompatibleAsrConfig` from the connection entry.

        Raises:
            ModelLoadError: when no enabled `openai-compatible` connection reached this call,
                it has no ``base_url``, or no wire model id is routed.
        """
        connection_key = model_config.connection_key or OPENAI_COMPATIBLE_OVERRIDE_KEY
        entry = resolve_override_key(
            provider_overrides,
            OPENAI_COMPATIBLE_OVERRIDE_KEY,
            connection_key=model_config.connection_key,
        )
        base_url = entry.get("base_url") if entry else None
        if not isinstance(base_url, str) or not base_url.strip():
            raise ModelLoadError(
                "openai-compatible connection not configured: add an enabled "
                "AiProviderConnection(stt, openai-compatible) with its base_url to this tenant",
                details={
                    "model_slug": model_config.slug,
                    "connection_key": connection_key,
                    "has_entry": entry is not None,
                },
            )
        assert entry is not None  # narrowed by the base_url check above

        # The row names the wire model: a connection serves several, and its extras hold only one.
        model_name = model_config.source_uri or entry.get("model")
        if not isinstance(model_name, str) or not model_name.strip():
            raise ModelLoadError(
                "openai-compatible model not routed: the registered model carries no wire "
                "model id, so the server would be asked for a model nobody selected",
                details={"model_slug": model_config.slug, "connection_key": connection_key},
            )

        raw_max = _positive_number(entry.get("max_concurrent"))
        raw_connection = entry.get("connection_id") or model_config.connection_id
        # An absent key is not "no key": the gateway stores the `not-needed` stand-in for
        # `authMode = none`, so a missing one is a malformed entry, not an open server.
        api_key = entry.get("api_key")
        if not isinstance(api_key, str) or not api_key:
            raise ModelLoadError(
                "openai-compatible connection has no key (not even the `not-needed` stand-in)",
                details={"model_slug": model_config.slug, "connection_key": connection_key},
            )

        config = OpenAICompatibleAsrConfig(
            base_url=base_url.strip(),
            model_name=model_name.strip(),
            api_key=SecretStr(api_key),
            timeout_s=_positive_number(entry.get("timeout_s")) or DEFAULT_TIMEOUT_S,
            max_concurrent=int(raw_max) if raw_max is not None else None,
            allowed_private_hosts=tenant_egress.private_hosts(entry),
            connection_id=str(raw_connection) if raw_connection else None,
            platform_funded=not tenant_egress.is_guarded(tenant_egress.egress_extra(entry)),
        )
        logger.info(
            "stt.openai_compatible.model_bound",
            model_slug=model_config.slug,
            # The host only: a base URL can carry a token in its path or query.
            host=urlsplit(config.base_url).hostname,
            max_concurrent=config.max_concurrent,
            timeout_s=config.timeout_s,
        )
        return LoadedModel(
            model_id=model_config.id,
            model_slug=model_config.slug,
            model=config,
            format=AiModelFormat.OPENAI_COMPATIBLE,
            memory_mb=0,
            device="remote",
            extra={"is_remote": True, "provider": OPENAI_COMPATIBLE_OVERRIDE_KEY},
        )

    async def unload(self, loaded_model: LoadedModel) -> None:
        loaded_model.model = None

    def estimate_memory(self, model_config: AiModelConfig) -> int:
        return 0
