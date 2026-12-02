"""Temporal connection and data converter for the batch-STT worker (TASK-1184 W5).

Env is the BOOTSTRAP floor only (rule 00 / 09), and every name here is one of:
- the Temporal transport: ``TEMPORAL_ADDRESS``, ``TEMPORAL_NAMESPACE`` (shared with harness);
- the worker's identity: ``STT_BATCH_TEMPORAL_POOL`` (which ``stt-batch-<pool>`` it polls);
- the encryption posture: ``STT_BATCH_TEMPORAL_PAYLOAD_ENCRYPTION`` (as harness's own flag);
- what authenticates to Vault: ``VAULT_ADDR``, ``VAULT_CACERT`` (shared), ``STT_VAULT_ROLE_ID``
  and ``STT_VAULT_SECRET_ID`` or ``STT_VAULT_WRAPPED_SECRET_ID`` (the ``hope-stt`` AppRole).

Everything else is a governed setting pulled from the control plane: the Transit mount and
key name (``stt.batch.temporal.transitMount`` / ``.transitKeyName``) and the shutdown budget
(``stt.batch.temporal.gracefulShutdownSeconds``).

Encryption posture (the harness's OD-5, applied here). It FAILS CLOSED:
- ON (the default) needs the Vault bootstrap AND a resolved Transit mount + key. Without
  either, the worker refuses to start; it never silently writes plaintext. A Vault outage
  at runtime fails the encode/decode (and so the task), never falls back.
- OFF is honoured only in a local environment (``DEPLOYMENT_ENVIRONMENT`` / ``NODE_ENV`` in
  dev/test/local). In a deployed one it is a start-up error.

The Transit client is the harness's, moved to ``hope_env.vault_transit``: one AppRole + transit
implementation for both services, each with its own role.
"""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass
from typing import Any

import httpx
from hope_env import first_real_secret, hope_settings_sources
from hope_env.vault_transit import VaultTransitClient
from pydantic import AliasChoices, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from temporalio.client import Client
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.converter import DataConverter, DefaultFailureConverterWithEncodedAttributes

from ...core.effective_config import EffectiveConfigSnapshot
from ...core.service_auth import _LOCAL_ENVIRONMENTS
from .payload_codec import EnvelopeCodec

#: Governed settings (`stt-runtime.descriptors.ts`, `consumedBy: ['stt']`).
TRANSIT_MOUNT_KEY = "stt.batch.temporal.transitMount"
TRANSIT_KEY_NAME_KEY = "stt.batch.temporal.transitKeyName"
GRACEFUL_SHUTDOWN_SECONDS_KEY = "stt.batch.temporal.gracefulShutdownSeconds"


class PayloadEncryptionConfigError(RuntimeError):
    """Temporal payload encryption is required but cannot run as configured."""


@dataclass(frozen=True)
class TransitConfig:
    mount: str
    key_name: str


class TemporalBatchSettings(BaseSettings):
    """The batch worker's bootstrap floor. Every aliased field is read by its alias ONLY."""

    settings_customise_sources = hope_settings_sources
    model_config = SettingsConfigDict(env_prefix="STT_BATCH_TEMPORAL_", populate_by_name=False)

    #: Transport address, the same frontend the harness uses.
    address: str = Field(default="localhost:7233", validation_alias="TEMPORAL_ADDRESS")
    namespace: str = Field(default="default", validation_alias="TEMPORAL_NAMESPACE")
    #: The GPU pool this worker serves: it polls `stt-batch-<pool>`. Deployment identity.
    pool: str = "default"
    payload_encryption: bool = True
    environment: str = Field(
        default="", validation_alias=AliasChoices("DEPLOYMENT_ENVIRONMENT", "NODE_ENV")
    )
    vault_addr: str = Field(default="", validation_alias="VAULT_ADDR")
    vault_cacert: str = Field(default="", validation_alias="VAULT_CACERT")
    vault_role_id: str = Field(default="", validation_alias="STT_VAULT_ROLE_ID")
    vault_secret_id: SecretStr = Field(
        default=SecretStr(""), validation_alias="STT_VAULT_SECRET_ID"
    )
    vault_wrapped_secret_id: SecretStr = Field(
        default=SecretStr(""), validation_alias="STT_VAULT_WRAPPED_SECRET_ID"
    )

    @property
    def is_local(self) -> bool:
        return self.environment.strip().lower() in _LOCAL_ENVIRONMENTS


def _setting(snapshot: EffectiveConfigSnapshot, key: str) -> Any:
    entry = (snapshot.raw.get("settings") or {}).get(key)
    return entry.get("value") if isinstance(entry, dict) else None


def transit_config_from(snapshot: EffectiveConfigSnapshot) -> TransitConfig | None:
    """The governed Transit mount + key, or ``None`` when either is unresolved."""
    mount = _setting(snapshot, TRANSIT_MOUNT_KEY)
    key = _setting(snapshot, TRANSIT_KEY_NAME_KEY)
    if (
        not isinstance(mount, str)
        or not mount.strip()
        or not isinstance(key, str)
        or not key.strip()
    ):
        return None
    return TransitConfig(mount=mount.strip().strip("/"), key_name=key.strip())


def graceful_shutdown_seconds_from(snapshot: EffectiveConfigSnapshot, default: int) -> int:
    value = _setting(snapshot, GRACEFUL_SHUTDOWN_SECONDS_KEY)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return default
    return value


def build_data_converter(
    settings: TemporalBatchSettings,
    transit: TransitConfig | None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> DataConverter:
    """THE converter for the batch worker. Refuses every unsafe combination."""
    if not settings.payload_encryption:
        if not settings.is_local:
            raise PayloadEncryptionConfigError(
                "refusing to start: STT_BATCH_TEMPORAL_PAYLOAD_ENCRYPTION=false outside a "
                f"local environment ({settings.environment or 'unset'!r})"
            )
        return pydantic_data_converter
    secret_id = first_real_secret(settings.vault_secret_id)
    wrapped_secret_id = first_real_secret(settings.vault_wrapped_secret_id)
    missing = [
        name
        for name, present in (
            ("VAULT_ADDR", settings.vault_addr),
            ("STT_VAULT_ROLE_ID", settings.vault_role_id),
            ("STT_VAULT_SECRET_ID or STT_VAULT_WRAPPED_SECRET_ID", secret_id or wrapped_secret_id),
        )
        if not present
    ]
    if missing:
        raise PayloadEncryptionConfigError(
            "Temporal payload encryption is on but the Vault bootstrap is incomplete: "
            f"{', '.join(missing)}. Set STT_BATCH_TEMPORAL_PAYLOAD_ENCRYPTION=false only in local dev."
        )
    if transit is None:
        raise PayloadEncryptionConfigError(
            f"Temporal payload encryption is on but {TRANSIT_MOUNT_KEY} / {TRANSIT_KEY_NAME_KEY} "
            "did not resolve from the control plane"
        )
    client = VaultTransitClient(
        addr=settings.vault_addr,
        role_id=settings.vault_role_id,
        secret_id=secret_id,
        wrapped_secret_id=wrapped_secret_id,
        transit_mount=transit.mount,
        cacert=settings.vault_cacert,
        transport=transport,
    )
    return dataclasses.replace(
        pydantic_data_converter,
        payload_codec=EnvelopeCodec(client, key_name=transit.key_name),
        # The default failure converter leaves a failure's message and stack trace in clear.
        failure_converter_class=DefaultFailureConverterWithEncodedAttributes,
    )


async def connect(settings: TemporalBatchSettings, converter: DataConverter) -> Client:
    return await Client.connect(
        settings.address, namespace=settings.namespace, data_converter=converter
    )
