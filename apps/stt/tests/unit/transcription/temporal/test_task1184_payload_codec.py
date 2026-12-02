"""TASK-1184 W5 — the encrypting payload codec and the data-converter posture.

The codec uses the SAME v1 envelope as the harness (`harness/temporal/payload_codec.py`,
TASK-1108). STT has no Vault Transit client of its own yet, so encryption ON with no
transit fails closed, and a deployed environment with encryption OFF refuses to start.
"""

from __future__ import annotations

import base64
import json
import os
from typing import Any

import httpx
import pytest
from temporalio.api.common.v1 import Payload
from temporalio.contrib.pydantic import pydantic_data_converter

from stt.core.effective_config import EffectiveConfigSnapshot
from stt.transcription.temporal.client import (
    TRANSIT_KEY_NAME_KEY,
    TRANSIT_MOUNT_KEY,
    PayloadEncryptionConfigError,
    TemporalBatchSettings,
    TransitConfig,
    build_data_converter,
    transit_config_from,
)
from stt.transcription.temporal.payload_codec import (
    ENCODING_ENCRYPTED,
    EnvelopeCodec,
    PayloadEncryptionError,
)


class FakeTransit:
    """A Vault Transit stand-in: wraps a key by prefixing it. Test only."""

    def __init__(self) -> None:
        self.minted = 0
        self.unwrapped = 0
        self._keys: dict[str, bytes] = {}

    async def generate_wrapped_datakey(self, key: str) -> tuple[bytes, str]:
        self.minted += 1
        plaintext = os.urandom(32)
        wrapped = f"vault:v1:{key}:{self.minted}"
        self._keys[wrapped] = plaintext
        return plaintext, wrapped

    async def decrypt_datakey(self, key: str, wrapped: str) -> bytes:
        self.unwrapped += 1
        return self._keys[wrapped]


def _payload(data: bytes = b'{"job_id":"j-1"}') -> Payload:
    return Payload(metadata={"encoding": b"json/plain"}, data=data)


class TestEnvelope:
    async def test_round_trip_hides_data_and_metadata(self):
        codec = EnvelopeCodec(FakeTransit())
        [encoded] = await codec.encode([_payload()])

        assert encoded.metadata["encoding"] == ENCODING_ENCRYPTED
        assert b"j-1" not in encoded.data and b"json/plain" not in encoded.data
        [decoded] = await codec.decode([encoded])
        assert decoded == _payload()

    async def test_another_process_decodes_by_unwrapping_the_key(self):
        transit = FakeTransit()
        [encoded] = await EnvelopeCodec(transit).encode([_payload()])
        [decoded] = await EnvelopeCodec(transit).decode([encoded])

        assert decoded == _payload()
        assert transit.unwrapped == 1

    async def test_the_key_id_is_bound_by_aad(self):
        transit = FakeTransit()
        codec = EnvelopeCodec(transit)
        [first] = await codec.encode([_payload()])
        await codec._rotate()  # noqa: SLF001 — mint a second DEK
        [second] = await codec.encode([_payload()])
        first.metadata["encryption-key-id"] = second.metadata["encryption-key-id"]

        with pytest.raises(PayloadEncryptionError):
            await codec.decode([first])

    async def test_a_dek_is_rotated_after_its_payload_budget(self):
        transit = FakeTransit()
        codec = EnvelopeCodec(transit, dek_max_payloads=2)
        await codec.encode([_payload(), _payload(), _payload()])

        assert transit.minted == 2

    async def test_plaintext_payloads_pass_through_on_decode(self):
        # The gateway starts workflows without a codec (claim-check ids only).
        [decoded] = await EnvelopeCodec(FakeTransit()).decode([_payload()])
        assert decoded == _payload()

    async def test_an_unknown_version_is_an_error_not_a_pass_through(self):
        codec = EnvelopeCodec(FakeTransit())
        [encoded] = await codec.encode([_payload()])
        encoded.metadata["encryption-version"] = b"9"

        with pytest.raises(PayloadEncryptionError):
            await codec.decode([encoded])


def _settings(**env: Any) -> TemporalBatchSettings:
    """Settings from explicit values only: bootstrap names as the env spells them."""
    base: dict[str, Any] = {
        "DEPLOYMENT_ENVIRONMENT": "production",
        "VAULT_ADDR": "https://vault.test:8200",
        "VAULT_CACERT": "",
        "STT_VAULT_ROLE_ID": "role-stt",
        "STT_VAULT_SECRET_ID": "secret-stt",
        "STT_VAULT_WRAPPED_SECRET_ID": "",
        "payload_encryption": True,
    }
    base.update(env)
    return TemporalBatchSettings(**base)


TRANSIT = TransitConfig(mount="transit", key_name="hope-temporal")


class FakeVault:
    """A Vault server over httpx.MockTransport: AppRole login, transit datakey + decrypt."""

    def __init__(self, *, keys: tuple[str, ...] = ("hope-temporal",), down: bool = False) -> None:
        self.keys = set(keys)
        self.down = down
        self.wrapped: dict[str, tuple[str, bytes]] = {}
        self.calls: list[str] = []

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("connection refused", request=request)
        path = request.url.path
        self.calls.append(path)
        body = json.loads(request.content or b"{}")
        if path == "/v1/auth/approle/login":
            ok = body == {"role_id": "role-stt", "secret_id": "secret-stt"}
            if not ok:
                return httpx.Response(400, json={"errors": ["invalid role or secret id"]})
            return httpx.Response(
                200,
                json={"auth": {"client_token": "tok", "lease_duration": 3600, "renewable": True}},
            )
        if request.headers.get("X-Vault-Token") != "tok":
            return httpx.Response(403, json={"errors": ["permission denied"]})
        mount, op, *rest = path.removeprefix("/v1/").split("/")
        key = rest[-1]
        if mount != "transit" or key not in self.keys:
            return httpx.Response(400, json={"errors": [f"no key {key}"]})
        if op == "datakey":
            dek = os.urandom(32)
            wrapped = f"vault:v1:{len(self.wrapped)}:{key}"
            self.wrapped[wrapped] = (key, dek)
            return httpx.Response(200, json={"data": {"ciphertext": wrapped}})
        owner, dek = self.wrapped.get(body.get("ciphertext"), ("", b""))
        if owner != key:
            return httpx.Response(400, json={"errors": ["cipher: message authentication failed"]})
        return httpx.Response(200, json={"data": {"plaintext": base64.b64encode(dek).decode()}})


def _converter(vault: FakeVault, settings: TemporalBatchSettings | None = None, transit=TRANSIT):
    return build_data_converter(settings or _settings(), transit, transport=vault.transport())


class TestVaultTransitCodec:
    """The REAL `hope_env.vault_transit.VaultTransitClient` against a fake Vault."""

    async def test_round_trip_through_vault_transit(self):
        vault = FakeVault()
        codec = _converter(vault).payload_codec
        [encoded] = await codec.encode([_payload()])
        assert encoded.metadata["encoding"] == ENCODING_ENCRYPTED
        assert encoded.metadata["encryption-key-id"].startswith(b"vault:v1:")
        # Another worker process (a fresh codec, no DEK cache) decrypts by unwrapping in Vault.
        [decoded] = await _converter(vault).payload_codec.decode([encoded])
        assert decoded == _payload()
        assert "/v1/transit/decrypt/hope-temporal" in vault.calls

    async def test_tampered_ciphertext_fails_authentication(self):
        codec = _converter(FakeVault()).payload_codec
        [encoded] = await codec.encode([_payload()])
        encoded.data = encoded.data[:-1] + bytes([encoded.data[-1] ^ 0x01])
        with pytest.raises(PayloadEncryptionError):
            await codec.decode([encoded])

    async def test_the_wrong_transit_key_cannot_decrypt(self):
        vault = FakeVault(keys=("hope-temporal", "other-key"))
        [encoded] = await _converter(vault).payload_codec.encode([_payload()])
        wrong = _converter(vault, transit=TransitConfig(mount="transit", key_name="other-key"))
        with pytest.raises(PayloadEncryptionError):
            await wrong.payload_codec.decode([encoded])

    async def test_vault_unreachable_fails_closed_and_never_writes_plaintext(self):
        codec = _converter(FakeVault(down=True)).payload_codec
        with pytest.raises(PayloadEncryptionError):
            await codec.encode([_payload()])

    async def test_failures_are_encoded_too(self):
        converter = _converter(FakeVault())
        assert converter.failure_converter_class.__name__ == (
            "DefaultFailureConverterWithEncodedAttributes"
        )


class TestConverterPosture:
    def test_off_in_local_dev_uses_the_plain_converter(self):
        settings = _settings(payload_encryption=False, DEPLOYMENT_ENVIRONMENT="development")
        assert build_data_converter(settings, None) is pydantic_data_converter

    def test_off_in_a_deployed_environment_refuses_to_start(self):
        with pytest.raises(PayloadEncryptionConfigError):
            build_data_converter(_settings(payload_encryption=False), TRANSIT)

    def test_on_without_the_vault_bootstrap_refuses_to_start(self):
        with pytest.raises(PayloadEncryptionConfigError, match="STT_VAULT_ROLE_ID"):
            build_data_converter(_settings(STT_VAULT_ROLE_ID=""), TRANSIT)

    def test_on_without_a_resolved_transit_key_refuses_to_start(self):
        with pytest.raises(PayloadEncryptionConfigError, match="stt.batch.temporal.transit"):
            build_data_converter(_settings(), None)


class TestTransitConfigFromControlPlane:
    def _snapshot(self, settings: dict[str, Any], ok: bool = True) -> EffectiveConfigSnapshot:
        return EffectiveConfigSnapshot(raw={"settings": settings}, ok=ok)

    def test_mount_and_key_come_from_the_governed_settings(self):
        snapshot = self._snapshot(
            {
                TRANSIT_MOUNT_KEY: {
                    "value": "transit-stt",
                    "dataType": "string",
                    "source": "system",
                },
                TRANSIT_KEY_NAME_KEY: {
                    "value": "hope-temporal",
                    "dataType": "string",
                    "source": "default",
                },
            }
        )
        assert transit_config_from(snapshot) == TransitConfig(
            mount="transit-stt", key_name="hope-temporal"
        )

    def test_an_unreachable_control_plane_resolves_nothing(self):
        assert transit_config_from(EffectiveConfigSnapshot(raw={}, ok=False)) is None

    def test_a_blank_value_resolves_nothing(self):
        snapshot = self._snapshot(
            {TRANSIT_MOUNT_KEY: {"value": " "}, TRANSIT_KEY_NAME_KEY: {"value": "hope-temporal"}}
        )
        assert transit_config_from(snapshot) is None
