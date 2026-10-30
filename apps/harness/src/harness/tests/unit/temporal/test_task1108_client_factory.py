"""TASK-1108 — payload-encryption settings, the deployed-environment guard, and the ONE
converter factory every Temporal client in the harness is built through.

* ``HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION`` is ``on`` (default) | ``off``;
* ``off``, or ``on`` without Vault bootstrap config, is a START-UP error in a deployed
  environment (``Settings`` validation, the same shape as the claim-check memory guard), and
  the worker / factory re-check it (a settings object can be mutated after validation);
* in development ``off`` yields the plain pydantic converter, and ``on`` without Vault config
  refuses to build a client rather than silently writing plaintext;
* ``get_temporal_client`` always connects with the codec when encryption is on, and every
  client in the process shares one codec (one DEK cache).
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from temporalio.contrib.pydantic import pydantic_data_converter

from harness.core.config import Settings
from harness.temporal import client as client_module
from harness.temporal.client import (
    PayloadEncryptionConfigError,
    assert_payload_encryption_deployable,
    build_data_converter,
    get_temporal_client,
    reset_payload_codec_cache,
)
from harness.temporal.payload_codec import VaultTransitEnvelopeCodec

_ENV = (
    "HARNESS_ENVIRONMENT",
    "HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION",
    "HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION_KEY_NAME",
    "HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION_DEK_TTL_SECONDS",
    "HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION_DEK_MAX_PAYLOADS",
    "HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION_UNWRAP_CACHE_SIZE",
    "VAULT_ADDR",
    "VAULT_CACERT",
    "HARNESS_VAULT_ROLE_ID",
    "HARNESS_VAULT_SECRET_ID",
    "HARNESS_VAULT_WRAPPED_SECRET_ID",
    "HARNESS_CLAIM_CHECK_STORE",
)

_DEPLOYED = ("production", "prod", "staging")


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in _ENV:
        monkeypatch.delenv(var, raising=False)
    reset_payload_codec_cache()
    yield
    reset_payload_codec_cache()


def _vault_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VAULT_ADDR", "http://vault.test:8200")
    monkeypatch.setenv("HARNESS_VAULT_ROLE_ID", "role-1")
    monkeypatch.setenv("HARNESS_VAULT_SECRET_ID", "secret-1")


class TestSettings:
    def test_defaults(self) -> None:
        cfg = Settings().payload_encryption
        assert cfg.mode == "on"
        assert cfg.key_name == "hope-temporal"
        assert cfg.transit_mount == "transit"
        assert (cfg.dek_ttl_seconds, cfg.dek_max_payloads, cfg.unwrap_cache_size) == (
            900,
            10_000,
            1_000,
        )

    def test_env_overrides(self, monkeypatch: pytest.MonkeyPatch) -> None:
        _vault_env(monkeypatch)
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", " OFF ")
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION_DEK_TTL_SECONDS", "60")
        cfg = Settings().payload_encryption
        assert cfg.mode == "off"
        assert cfg.dek_ttl_seconds == 60
        assert cfg.vault_addr == "http://vault.test:8200"
        assert cfg.vault_role_id == "role-1"
        assert cfg.vault_secret_id.get_secret_value() == "secret-1"

    def test_invalid_mode_rejected(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "maybe")
        with pytest.raises(ValidationError):
            Settings()

    def test_vault_config_completeness(self, monkeypatch: pytest.MonkeyPatch) -> None:
        assert not Settings().payload_encryption.vault_configured
        _vault_env(monkeypatch)
        assert Settings().payload_encryption.vault_configured
        monkeypatch.setenv("HARNESS_VAULT_SECRET_ID", "CHANGE_ME")  # the placeholder is absent
        assert not Settings().payload_encryption.vault_configured
        monkeypatch.setenv("HARNESS_VAULT_WRAPPED_SECRET_ID", "hvs.wrap")
        assert Settings().payload_encryption.vault_configured


class TestDeployedGuard:
    @pytest.mark.parametrize("environment", _DEPLOYED)
    def test_off_is_a_startup_error(
        self, environment: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _vault_env(monkeypatch)
        monkeypatch.setenv("HARNESS_CLAIM_CHECK_STORE", "s3")
        monkeypatch.setenv("HARNESS_ENVIRONMENT", environment)
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "off")
        with pytest.raises(ValidationError, match="HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION"):
            Settings()

    @pytest.mark.parametrize("environment", _DEPLOYED)
    def test_missing_vault_is_a_startup_error(
        self, environment: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("HARNESS_CLAIM_CHECK_STORE", "s3")
        monkeypatch.setenv("HARNESS_ENVIRONMENT", environment)
        with pytest.raises(ValidationError, match="HARNESS_VAULT_ROLE_ID"):
            Settings()

    @pytest.mark.parametrize("environment", _DEPLOYED)
    def test_on_with_vault_constructs(
        self, environment: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _vault_env(monkeypatch)
        monkeypatch.setenv("HARNESS_CLAIM_CHECK_STORE", "s3")
        monkeypatch.setenv("HARNESS_ENVIRONMENT", environment)
        assert Settings().payload_encryption.mode == "on"

    def test_development_off_constructs(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "off")
        assert Settings().environment == "development"

    def test_mutated_settings_are_rechecked(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "off")
        settings = Settings()
        object.__setattr__(settings, "environment", "production")
        with pytest.raises(PayloadEncryptionConfigError):
            assert_payload_encryption_deployable(settings)
        with pytest.raises(PayloadEncryptionConfigError):
            build_data_converter(settings)


class TestFactory:
    def test_off_in_development_is_the_plain_converter(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "off")
        dc = build_data_converter(Settings())
        assert dc is pydantic_data_converter
        assert dc.payload_codec is None

    def test_on_without_vault_refuses(self) -> None:
        with pytest.raises(
            PayloadEncryptionConfigError, match="HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION=off"
        ):
            build_data_converter(Settings())

    def test_on_applies_the_codec_and_keeps_the_pydantic_converter(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _vault_env(monkeypatch)
        dc = build_data_converter(Settings())
        assert isinstance(dc.payload_codec, VaultTransitEnvelopeCodec)
        assert dc.payload_converter_class is pydantic_data_converter.payload_converter_class
        assert dc.payload_codec.key_name == "hope-temporal"

    def test_one_codec_per_process(self, monkeypatch: pytest.MonkeyPatch) -> None:
        _vault_env(monkeypatch)
        first = build_data_converter(Settings()).payload_codec
        second = build_data_converter(Settings()).payload_codec
        assert first is second

    def test_codec_construction_does_not_touch_vault(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """The API must come up (and readiness must stay cheap) with Vault down."""
        _vault_env(monkeypatch)
        monkeypatch.setenv("VAULT_ADDR", "http://127.0.0.1:9")  # nothing listens
        assert build_data_converter(Settings()).payload_codec is not None

    @pytest.mark.asyncio
    async def test_get_temporal_client_connects_with_the_codec(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _vault_env(monkeypatch)
        captured: dict[str, Any] = {}

        async def _connect(target: str, **kwargs: Any) -> object:
            captured.update(kwargs, target=target)
            return object()

        monkeypatch.setattr(client_module.Client, "connect", _connect)
        await get_temporal_client(Settings())
        assert isinstance(captured["data_converter"].payload_codec, VaultTransitEnvelopeCodec)

    @pytest.mark.asyncio
    async def test_get_temporal_client_refuses_without_vault(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def _connect(target: str, **kwargs: Any) -> object:  # pragma: no cover
            raise AssertionError("must not connect without the codec")

        monkeypatch.setattr(client_module.Client, "connect", _connect)
        with pytest.raises(PayloadEncryptionConfigError):
            await get_temporal_client(Settings())


class TestSecurityReviewTask1108:
    """TASK-1108 security review — failure messages and unlisted environments."""

    def test_failure_messages_and_stack_traces_go_through_the_codec(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # The default failure converter leaves `message` / `stack_trace` in clear; an
        # exception text carrying input values would reach Temporal unencrypted.
        from temporalio.converter import DefaultFailureConverterWithEncodedAttributes

        _vault_env(monkeypatch)
        dc = build_data_converter(Settings())
        assert dc.failure_converter_class is DefaultFailureConverterWithEncodedAttributes

    @pytest.mark.parametrize("environment", ["dev", "qa", "uat", "preprod", "sandbox"])
    def test_an_unlisted_environment_counts_as_deployed(
        self, environment: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Allow-list, not deny-list: `off` is honoured only in development / test.
        monkeypatch.setenv("HARNESS_CLAIM_CHECK_STORE", "s3")
        monkeypatch.setenv("HARNESS_ENVIRONMENT", environment)
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "off")
        with pytest.raises(ValidationError, match="HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION"):
            Settings()

    def test_test_environment_may_turn_it_off(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("HARNESS_ENVIRONMENT", "test")
        monkeypatch.setenv("HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION", "off")
        assert Settings().payload_encryption.mode == "off"
