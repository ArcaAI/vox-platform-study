"""TASK-1150 L-STT — the `openai-compatible` loader and its wiring (AC-14, C-3, C-4).

A tenant's own OpenAI-compatible server (vLLM, LocalAI, Speaches, ...) is bound through
a model row with ``libraryName = 'openai-compatible'``. `stt` holds no weights for it:
the loader turns the gateway-injected ``provider_overrides['openai-compatible:<slug>']``
entry into an :class:`OpenAICompatibleAsrConfig` and fails CLOSED, by name, when the
entry (or its ``base_url``, or the routed wire model id) is missing.

The key may be the non-secret ``not-needed`` stand-in (``authMode = none``), so the
posture is still BYOK: an ENTRY is required, and its absence is the failure.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

import pytest

from stt.core.exceptions import ModelLoadError, STTServiceError
from stt.models.base_loader import CredentialPosture
from stt.models.cache import ModelCache
from stt.models.openai_compatible_loader import (
    OPENAI_COMPATIBLE_LIBRARY,
    OPENAI_COMPATIBLE_OVERRIDE_KEY,
    OpenAICompatibleAsrConfig,
    OpenAICompatibleLoader,
    is_openai_compatible_served,
)
from stt.pipeline.dto import (
    AiModelConfig,
    AiModelDownloadStatus,
    AiModelFormat,
    AiModelSource,
    ModelTaskType,
)

SLUG = "tenant-gpu-whisper"
KEY = "sk-tenant-secret-value"
CONNECTION_KEY = "openai-compatible:gpu-box"


@pytest.fixture
def cache() -> ModelCache:
    instance = ModelCache.__new__(ModelCache)  # no __init__: skip cache/metrics setup
    ModelCache._install_loaders(instance)
    return instance


def _config(
    *,
    connection_key: str | None = CONNECTION_KEY,
    source_uri: str | None = "Systran/faster-whisper-large-v3",
    library: str | None = OPENAI_COMPATIBLE_LIBRARY,
) -> AiModelConfig:
    return AiModelConfig(
        id=f"agent-model:{SLUG}",
        tenant_id="11111111-1111-1111-1111-111111111111",
        slug=SLUG,
        name=SLUG,
        description=None,
        task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
        source=AiModelSource.LOCAL,
        source_uri=source_uri,
        source_revision=None,
        format=AiModelFormat.SAFETENSOR,
        library_name=library,
        memory_size_mb=None,
        compute_type=None,
        download_status=AiModelDownloadStatus.NOT_DOWNLOADED,
        local_path=None,
        downloaded_at=datetime.now(UTC),
        file_size_mb=None,
        checksum=None,
        tags=[],
        connection_key=connection_key,
    )


def _entry(**over: Any) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "api_key": KEY,
        "base_url": "https://gpu.tenant.example.com/v1",
        "funding": "tenant",
        "connection_id": "conn-1",
    }
    entry.update(over)
    return entry


def _load(cache: ModelCache, overrides: dict[str, Any] | None, config: AiModelConfig | None = None):
    loader = cache.loader_for(config or _config())
    return asyncio.run(loader.load(config or _config(), provider_overrides=overrides))


# ---------------------------------------------------------------------------
# selection
# ---------------------------------------------------------------------------


def test_the_library_selects_the_loader_and_the_format_map_agrees(cache: ModelCache) -> None:
    assert isinstance(cache.loader_for(_config()), OpenAICompatibleLoader)
    assert isinstance(cache._get_loader(AiModelFormat.OPENAI_COMPATIBLE), OpenAICompatibleLoader)
    assert AiModelFormat.OPENAI_COMPATIBLE.value == "openai-compatible"


def test_a_row_is_recognised_by_its_library_not_its_artifact_format() -> None:
    assert is_openai_compatible_served(_config()) is True
    assert is_openai_compatible_served(_config(library="vllm")) is False
    assert is_openai_compatible_served(_config(library=None)) is False


def test_the_served_engine_helper_tells_the_two_remote_engines_apart() -> None:
    from stt.models.served_engine import served_engine_format

    assert served_engine_format(_config()) is AiModelFormat.OPENAI_COMPATIBLE
    assert served_engine_format(_config(library="vllm")) is AiModelFormat.VLLM
    assert served_engine_format(_config(library="transformers")) is None


# ---------------------------------------------------------------------------
# posture
# ---------------------------------------------------------------------------


def test_the_posture_is_byok_under_the_provider_key() -> None:
    loader = OpenAICompatibleLoader()
    assert loader.credential_posture is CredentialPosture.BYOK
    assert loader.override_key == OPENAI_COMPATIBLE_OVERRIDE_KEY == "openai-compatible"


def test_the_engine_is_in_both_cloud_override_sets_and_the_funding_map() -> None:
    from stt.streaming.session_manager import _CLOUD_ASR_OVERRIDE_FORMATS as SESSION_SET
    from stt.transcription.batch_service import (
        _CLOUD_ASR_OVERRIDE_FORMATS as BATCH_SET,
    )
    from stt.transcription.batch_service import (
        _OVERRIDE_KEY_BY_FORMAT,
        _UNCACHED_OVERRIDE_ASR_FORMATS,
    )

    fmt = AiModelFormat.OPENAI_COMPATIBLE
    assert fmt in BATCH_SET
    assert fmt in SESSION_SET
    assert fmt in _UNCACHED_OVERRIDE_ASR_FORMATS
    assert _OVERRIDE_KEY_BY_FORMAT[fmt] == "openai-compatible"


def test_a_tenant_endpoint_meters_byok_against_its_own_connection() -> None:
    from stt.transcription.batch_service import resolve_usage_attribution

    engine, deployment, connection_id = resolve_usage_attribution(
        AiModelFormat.OPENAI_COMPATIBLE,
        {CONNECTION_KEY: _entry()},
        connection_key=CONNECTION_KEY,
        connection_id="spec-conn",
    )

    assert (engine, deployment) == ("openai-compatible", "BYOK")
    assert connection_id == "conn-1"  # the entry's id wins over the spec-declared one


def test_remote_device_meters_as_cpu_like_the_other_remote_engines() -> None:
    from stt.core.metering import normalize_device

    assert normalize_device("remote") == "cpu"


# ---------------------------------------------------------------------------
# load
# ---------------------------------------------------------------------------


def test_load_builds_the_config_from_the_connection_entry(cache: ModelCache) -> None:
    entry = _entry(
        model="whisper-large-v3",
        timeout_s=45,
        max_concurrent=3,
        egress_allowed_private_hosts="gpu.corp.example.org, 10.0.0.5",
    )

    loaded = _load(cache, {CONNECTION_KEY: entry})

    config = loaded.model
    assert isinstance(config, OpenAICompatibleAsrConfig)
    assert config.base_url == "https://gpu.tenant.example.com/v1"
    assert config.model_name == "Systran/faster-whisper-large-v3"  # the row's wire id wins
    assert config.api_key.get_secret_value() == KEY
    assert config.timeout_s == 45.0
    assert config.max_concurrent == 3
    assert config.allowed_private_hosts == ("gpu.corp.example.org", "10.0.0.5")
    assert config.connection_id == "conn-1"
    assert loaded.format is AiModelFormat.OPENAI_COMPATIBLE
    assert loaded.device == "remote"
    assert loaded.memory_mb == 0
    assert loaded.extra["provider"] == "openai-compatible"


def test_the_row_names_the_wire_model_not_the_connection(cache: ModelCache) -> None:
    # A connection can serve several models, and its `extraJson.model` holds only one of them.
    loaded = _load(cache, {CONNECTION_KEY: _entry(model="another-model")})
    assert loaded.model.model_name == "Systran/faster-whisper-large-v3"


def test_the_wire_model_id_falls_back_to_the_row_source_uri(cache: ModelCache) -> None:
    loaded = _load(cache, {CONNECTION_KEY: _entry()})
    assert loaded.model.model_name == "Systran/faster-whisper-large-v3"


def test_optional_fields_default_safely(cache: ModelCache) -> None:
    config = _load(cache, {CONNECTION_KEY: _entry()}).model

    assert config.max_concurrent is None
    assert config.allowed_private_hosts == ()
    assert config.timeout_s > 0


def test_the_non_secret_stand_in_key_is_a_valid_entry(cache: ModelCache) -> None:
    """``authMode = none`` stores the `not-needed` stand-in: the ENTRY is what gates."""
    loaded = _load(cache, {CONNECTION_KEY: _entry(api_key="not-needed")})
    assert loaded.model.api_key.get_secret_value() == "not-needed"


@pytest.mark.parametrize(
    ("overrides", "needle"),
    [
        (None, "not configured"),
        ({}, "not configured"),
        ({CONNECTION_KEY: _entry(base_url="")}, "base_url"),
        ({CONNECTION_KEY: {"api_key": KEY}}, "base_url"),
        # A declared connection key is the ONLY key read: the provider-keyed entry
        # belongs to a different connection and must not be spent in its place.
        ({"openai-compatible": _entry()}, "not configured"),
    ],
)
def test_load_fails_closed_by_name(cache: ModelCache, overrides: Any, needle: str) -> None:
    with pytest.raises(ModelLoadError) as caught:
        _load(cache, overrides)

    assert isinstance(caught.value, STTServiceError)
    assert needle in str(caught.value)
    assert "openai-compatible" in str(caught.value)
    assert KEY not in str(caught.value)


def test_load_without_a_wire_model_id_fails_closed(cache: ModelCache) -> None:
    with pytest.raises(ModelLoadError, match="model"):
        _load(cache, {CONNECTION_KEY: _entry()}, _config(source_uri=None))


def test_the_default_connection_is_read_under_the_provider_key(cache: ModelCache) -> None:
    config = _config(connection_key=None)
    loaded = asyncio.run(
        cache.loader_for(config).load(config, provider_overrides={"openai-compatible": _entry()})
    )
    assert loaded.model.base_url == "https://gpu.tenant.example.com/v1"


def test_the_key_never_reaches_a_repr_or_a_log_line(
    cache: ModelCache, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    loaded = _load(cache, {CONNECTION_KEY: _entry()})

    assert KEY not in repr(loaded.model)
    assert KEY not in repr(loaded)
    assert KEY not in caplog.text
    # The URL can carry a token in its path or query: log the host only.
    assert "gpu.tenant.example.com/v1" not in caplog.text


def test_unload_drops_the_handle(cache: ModelCache) -> None:
    loaded = _load(cache, {CONNECTION_KEY: _entry()})
    loader = cache.loader_for(_config())

    asyncio.run(loader.unload(loaded))

    assert loaded.model is None
    assert loader.estimate_memory(_config()) == 0


# ---------------------------------------------------------------------------
# registry wiring
# ---------------------------------------------------------------------------


def test_the_format_resolves_the_engine_with_a_remote_capability() -> None:
    from stt.processors.asr_engines import (
        ASR_FORMAT_TO_NAME,
        OpenAICompatibleEngine,
        resolve_asr_engine,
    )
    from stt.processors.binding import resolve_engine_binding

    assert ASR_FORMAT_TO_NAME[AiModelFormat.OPENAI_COMPATIBLE] == "openai_compatible"
    assert isinstance(resolve_asr_engine(AiModelFormat.OPENAI_COMPATIBLE), OpenAICompatibleEngine)
    for mode in ("streaming", "batch"):
        binding = resolve_engine_binding(
            "asr", "openai_compatible", mode=mode, platform="cpu", warn=False
        )
        assert binding is not None
        assert binding.device == "remote"


def test_a_code_switch_pair_pins_its_primary() -> None:
    from stt.pipeline.language_modes import resolve_language

    resolved, receipt = resolve_language("ml-en", AiModelFormat.OPENAI_COMPATIBLE, source="agent")

    assert resolved.language == "ml"
    assert resolved.streaming_english_gloss is False
    assert receipt.degraded is False
