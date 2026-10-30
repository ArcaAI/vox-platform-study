"""Temporal client factory.

Centralises how the FastAPI app, the worker, and (later) the API gateway
connect to the Temporal frontend, using the env-configured address/namespace.
"""

from __future__ import annotations

import dataclasses
import threading

from hope_env import first_real_secret
from temporalio.client import Client, Interceptor
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.converter import DataConverter, DefaultFailureConverterWithEncodedAttributes

from harness.core.config import (
    _LOCAL_ENVIRONMENTS,
    Settings,
    get_settings,
    payload_encryption_problem,
)
from harness.core.logging import get_logger
from harness.core.observability import build_observability_config
from harness.services.vault_transit import VaultTransitClient
from harness.temporal.metrics import build_runtime
from harness.temporal.payload_codec import VaultTransitEnvelopeCodec

logger = get_logger(__name__)


class PayloadEncryptionConfigError(RuntimeError):
    """Temporal payload encryption is required but cannot run as configured."""


# TASK-1108 — ONE codec per process (one DEK cache, one Vault token), shared by every client
# the factory builds: the API connects lazily from several endpoints and the readiness probe
# connects per call, and each of those must not mint its own data key.
_codec_lock = threading.Lock()
_codecs: dict[tuple[object, ...], VaultTransitEnvelopeCodec] = {}
_warned_disabled = False


def reset_payload_codec_cache() -> None:
    """Forget the process codec(s). Tests only."""
    global _warned_disabled
    with _codec_lock:
        _codecs.clear()
        _warned_disabled = False


def assert_payload_encryption_deployable(settings: Settings) -> None:
    """Refuse to run a deployed harness that would write Temporal payloads in clear (OD-5).

    Independent defence behind the ``Settings`` model validator, which a settings object
    mutated after validation would bypass. Outside a deployed environment, ``off`` logs a
    loud warning and passes; ``on`` without Vault config is refused by
    :func:`build_data_converter` (``on`` never silently means plaintext).
    """
    problem = payload_encryption_problem(settings)
    if problem is None:
        return
    if settings.environment not in _LOCAL_ENVIRONMENTS:
        raise PayloadEncryptionConfigError(f"refusing to start: {problem}")


def _payload_codec(settings: Settings) -> VaultTransitEnvelopeCodec:
    cfg = settings.payload_encryption
    secret_id = first_real_secret(cfg.vault_secret_id)
    wrapped_secret_id = first_real_secret(cfg.vault_wrapped_secret_id)
    key = (
        cfg.vault_addr,
        cfg.vault_cacert,
        cfg.vault_role_id,
        secret_id,
        wrapped_secret_id,
        cfg.transit_mount,
        cfg.key_name,
        cfg.dek_ttl_seconds,
        cfg.dek_max_payloads,
        cfg.unwrap_cache_size,
        cfg.vault_timeout_s,
    )
    with _codec_lock:
        codec = _codecs.get(key)
        if codec is None:
            # Construction is offline: nothing reaches Vault until the first encode/decode,
            # so the API still comes up (and readiness stays cheap) while Vault is down.
            transit = VaultTransitClient(
                addr=cfg.vault_addr,
                role_id=cfg.vault_role_id,
                secret_id=secret_id,
                wrapped_secret_id=wrapped_secret_id,
                transit_mount=cfg.transit_mount,
                cacert=cfg.vault_cacert,
                timeout_s=cfg.vault_timeout_s,
            )
            codec = _codecs[key] = VaultTransitEnvelopeCodec(
                transit,
                key_name=cfg.key_name,
                dek_ttl_seconds=cfg.dek_ttl_seconds,
                dek_max_payloads=cfg.dek_max_payloads,
                unwrap_cache_size=cfg.unwrap_cache_size,
            )
        return codec


def build_data_converter(settings: Settings | None = None) -> DataConverter:
    """THE data converter for every harness Temporal client (TASK-1108).

    Temporal's pydantic converter, plus the Vault-transit envelope codec when payload
    encryption is on. Every client construction path goes through here — the API lifespan
    and its lazy reconnects, the readiness probe and the worker (via
    :func:`get_temporal_client`), and the live-proof script.
    """
    settings = settings or get_settings()
    assert_payload_encryption_deployable(settings)
    cfg = settings.payload_encryption
    if not cfg.enabled:
        _warn_disabled_once(settings)
        return pydantic_data_converter
    problem = payload_encryption_problem(settings)
    if problem is not None:
        raise PayloadEncryptionConfigError(problem)
    # TASK-1108 security review: the DEFAULT failure converter leaves a failure's `message` and
    # `stack_trace` in clear (only its details pass through the codec), so an exception text
    # carrying input values would reach Temporal unencrypted. Encode those attributes too.
    return dataclasses.replace(
        pydantic_data_converter,
        payload_codec=_payload_codec(settings),
        failure_converter_class=DefaultFailureConverterWithEncodedAttributes,
    )


def _warn_disabled_once(settings: Settings) -> None:
    # Once per process: the readiness probe builds a client on every call.
    global _warned_disabled
    with _codec_lock:
        if _warned_disabled:
            return
        _warned_disabled = True
    logger.warning(
        "harness.temporal.payload_encryption_disabled",
        environment=settings.environment,
        detail="Temporal history will hold clinical payloads IN CLEAR — local dev only",
    )


def _tracing_interceptors(settings: Settings) -> list[Interceptor]:
    """The Temporal SDK's OTel tracing interceptor, gated exactly as HTTP tracing is.

    ``TracingInterceptor`` (from
    ``temporalio.contrib.opentelemetry``) applies to BOTH client calls
    (e.g. workflow starts) and, once passed to ``Client.connect``, to the
    Worker built from that client — see its docstring: "This should be
    created and used for ``interceptors`` on the ``Client.connect`` call to
    apply to all client calls and worker calls using that client." So a
    single interceptor here covers ``temporal/worker.py`` too; no separate
    wiring is needed there.

    The gate is the one ``hope_obs`` uses (an OTLP endpoint is the only enable
    signal; a deprecated ``HARNESS_OTEL_ENABLED=false`` only vetoes), read from
    ``build_observability_config`` so the interceptor and the tracer provider
    cannot disagree.

    Empty (not just a disabled interceptor) when tracing is off, matching
    the default-off posture — and never raises: a construction
    failure degrades to an untraced client rather than a failed connect.
    """
    if not build_observability_config(settings).tracing_enabled:
        return []
    try:
        from temporalio.contrib.opentelemetry import TracingInterceptor

        return [TracingInterceptor()]
    except Exception as exc:  # noqa: BLE001 - tracing must never block a Temporal connect
        logger.warning("harness.temporal.tracing_interceptor_setup_failed", error=str(exc))
        return []


async def get_temporal_client(settings: Settings | None = None) -> Client:
    """Connect to the Temporal frontend using the configured address/namespace.

    Uses Temporal's Pydantic data converter so the document workflow's Pydantic
    payloads (inputs, signal args, activity I/O) round-trip natively. The
    converter is a superset of the default JSON converter, so the existing
    dataclass-based ping workflow keeps working.

    TASK-1108: the converter carries the payload-encryption codec when encryption is on
    (:func:`build_data_converter`); a Worker built from this client inherits it, so the
    worker and every API path encrypt and decrypt with the same codec.
    """
    settings = settings or get_settings()
    data_converter = build_data_converter(settings)
    return await Client.connect(
        settings.temporal.address,
        namespace=settings.temporal.namespace,
        data_converter=data_converter,
        # SDK metrics (task-queue latency, workflow-task
        # timeouts, activity failures, poller health). `None` means the SDK's
        # default runtime with no metrics, so a disabled or failed exporter
        # degrades to an unmonitored client rather than a failed connect.
        runtime=build_runtime(settings),
        # Workflow/activity trace spans (default OFF).
        interceptors=_tracing_interceptors(settings),
    )
