"""TASK-1108 L4 — the Temporal UI codec server (``POST /api/v1/codec/{decode,encode}``).

The Temporal UI calls this FROM THE BROWSER to turn the encrypted history back into
plaintext, so it is a PHI-decrypting endpoint exposed to people. These tests pin every
control the ticket (Design §4, OD-4) requires:

* disabled by default — every codec path is a 404;
* AuthN: a verified OIDC bearer token (signature / iss / aud / exp / alg allow-list) ⇒ else 401;
* AuthZ: a configured role claim (platform admin) ⇒ else 403;
* CORS: an exact origin allow-list, credentials allowed, preflight answered; any other origin
  gets no CORS headers;
* namespace allow-list ⇒ else 403;
* limits: payload count and body size ⇒ 413; per-principal rate limit ⇒ 429;
* audit: every decode / encode logs principal, namespace, payload count and outcome — never
  payload content;
* start-up: enabling it without the OIDC config is an error, and the unauthenticated escape
  hatch exists only in ``development``.
"""

from __future__ import annotations

import dataclasses
import time
from typing import Any

import pytest
from google.protobuf import json_format
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from structlog.testing import capture_logs
from temporalio.api.common.v1 import Payload, Payloads
from temporalio.contrib.pydantic import pydantic_data_converter

from harness.api.endpoints import codec as codec_endpoint
from harness.core.config import (
    ClaimCheckConfig,
    CodecServerConfig,
    Settings,
    TemporalPayloadEncryptionConfig,
)
from harness.main import create_app
from harness.temporal.payload_codec import ENCODING_ENCRYPTED, VaultTransitEnvelopeCodec
from harness.tests.unit import _jwt_fixtures as jf
from harness.tests.unit.temporal._fake_transit import FakeTransit

PHRASE = "patient reports crushing substernal chest pain radiating to the left arm"
NAMESPACE = "hope-harness"


def _codec_cfg(**overrides: Any) -> CodecServerConfig:
    opts: dict[str, Any] = {
        "enabled": True,
        "oidc_issuer": jf.ISSUER,
        "oidc_audience": jf.AUDIENCE,
        "oidc_jwks_url": jf.JWKS_URL,
        "role_claim": jf.ROLE_CLAIM,
        "required_role": jf.ADMIN_ROLE,
        "allowed_origins": [jf.ORIGIN],
        "namespaces": [NAMESPACE],
    }
    opts.update(overrides)
    return CodecServerConfig(**opts)


def _settings(**codec_overrides: Any) -> Settings:
    return Settings(host="127.0.0.1", port=5099, codec_server=_codec_cfg(**codec_overrides))


@pytest.fixture
def key(monkeypatch: pytest.MonkeyPatch) -> jf.SigningKey:
    signing = jf.SigningKey("k1")

    async def _fetch(url: str, timeout_s: float) -> dict[str, Any]:
        assert url == jf.JWKS_URL
        return jf.jwks(signing)

    monkeypatch.setattr("harness.core.oidc.fetch_jwks", _fetch)
    return signing


@pytest.fixture
def transit() -> FakeTransit:
    return FakeTransit()


@pytest.fixture
def codec(transit: FakeTransit) -> VaultTransitEnvelopeCodec:
    return VaultTransitEnvelopeCodec(transit, key_name="hope-temporal")


def _client(settings: Settings, codec: VaultTransitEnvelopeCodec | None) -> AsyncClient:
    app = create_app(settings_override=settings)
    app.dependency_overrides[codec_endpoint.get_payload_codec] = lambda: codec
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://harness.test")


def _headers(token: str | None = None, **extra: str) -> dict[str, str]:
    h = {"Origin": jf.ORIGIN, "X-Namespace": NAMESPACE, "Content-Type": "application/json"}
    if token is not None:
        h["Authorization"] = f"Bearer {token}"
    h.update(extra)
    return {k: v for k, v in h.items() if v != ""}


def _wire(payloads: list[Payload]) -> dict[str, Any]:
    body = json_format.MessageToDict(Payloads(payloads=payloads))
    body.setdefault("payloads", [])
    return body


def _from_wire(body: dict[str, Any]) -> list[Payload]:
    return list(json_format.ParseDict(body, Payloads()).payloads)


def _plain(value: Any = None) -> list[Payload]:
    return list(
        pydantic_data_converter.payload_converter.to_payloads(
            [value if value is not None else {"note": PHRASE}]
        )
    )


def _codec_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [e for e in events if e.get("event") == "harness.codec_server.audit"]


# ── disabled by default ───────────────────────────────────────────────────────


class TestDisabled:
    def test_disabled_is_the_default(self) -> None:
        assert Settings().codec_server.enabled is False

    async def test_disabled_routes_are_404(self, codec: VaultTransitEnvelopeCodec) -> None:
        async with _client(Settings(host="127.0.0.1", port=5099), codec) as c:
            for op in ("decode", "encode"):
                r = await c.post(f"/api/v1/codec/{op}", json=_wire([]), headers=_headers())
                assert r.status_code == 404
            pre = await c.options(
                "/api/v1/codec/decode",
                headers={"Origin": jf.ORIGIN, "Access-Control-Request-Method": "POST"},
            )
            assert pre.status_code == 404
            assert "access-control-allow-origin" not in pre.headers


# ── authentication ────────────────────────────────────────────────────────────


class TestAuthN:
    async def test_no_token_is_401(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers())
        assert r.status_code == 401
        assert r.headers.get("www-authenticate", "").lower().startswith("bearer")

    @pytest.mark.parametrize(
        "make",
        [
            pytest.param(lambda k: jf.mint(jf.SigningKey("k1")), id="bad-signature"),
            pytest.param(lambda k: jf.mint(k, jf.claims(iss="https://evil.test")), id="wrong-iss"),
            pytest.param(lambda k: jf.mint(k, jf.claims(aud="someone-else")), id="wrong-aud"),
            pytest.param(lambda k: jf.mint(k, jf.claims(exp=int(time.time()) - 600)), id="expired"),
            pytest.param(lambda k: jf.mint_unsigned(), id="alg-none"),
            pytest.param(lambda k: jf.mint_hs256(k.jwk["n"].encode()), id="alg-hs256"),
        ],
    )
    async def test_invalid_token_is_401(self, key: jf.SigningKey, codec: Any, make: Any) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(make(key)))
        assert r.status_code == 401

    async def test_non_bearer_scheme_is_401(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode",
                json=_wire([]),
                headers=_headers(Authorization="Basic dXNlcjpwYXNz"),
            )
        assert r.status_code == 401


# ── authorisation ─────────────────────────────────────────────────────────────


class TestAuthZ:
    async def test_valid_token_without_the_role_is_403(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        token = jf.mint(key, jf.claims(realm_access={"roles": ["clinician"]}))
        async with _client(_settings(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(token))
        assert r.status_code == 403

    async def test_valid_token_missing_the_claim_is_403(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        token = jf.mint(key, jf.claims(realm_access=None))
        async with _client(_settings(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(token))
        assert r.status_code == 403

    async def test_string_valued_claim_matches(self, key: jf.SigningKey, codec: Any) -> None:
        token = jf.mint(key, jf.claims(hope_role=jf.ADMIN_ROLE))
        async with _client(_settings(role_claim="hope_role"), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(token))
        assert r.status_code == 200

    @pytest.mark.parametrize("ns", ["default", "other-tenant-ns"])
    async def test_other_namespace_is_403(self, key: jf.SigningKey, codec: Any, ns: str) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode",
                json=_wire([]),
                headers=_headers(jf.mint(key), **{"X-Namespace": ns}),
            )
        assert r.status_code == 403

    async def test_missing_namespace_is_403(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode",
                json=_wire([]),
                headers=_headers(jf.mint(key), **{"X-Namespace": ""}),
            )
        assert r.status_code == 403

    async def test_namespaces_default_to_the_harness_temporal_namespace(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        settings = _settings(namespaces=[])
        async with _client(settings, codec) as c:
            ok = await c.post(
                "/api/v1/codec/decode",
                json=_wire([]),
                headers=_headers(jf.mint(key), **{"X-Namespace": settings.temporal.namespace}),
            )
            other = await c.post(
                "/api/v1/codec/decode", json=_wire([]), headers=_headers(jf.mint(key))
            )
        assert ok.status_code == 200
        assert other.status_code == 403


# ── CORS ──────────────────────────────────────────────────────────────────────


class TestCors:
    async def test_preflight_from_allowed_origin(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.options(
                "/api/v1/codec/decode",
                headers={
                    "Origin": jf.ORIGIN,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization, content-type, x-namespace",
                },
            )
        assert r.status_code in (200, 204)
        assert r.headers["access-control-allow-origin"] == jf.ORIGIN
        assert r.headers["access-control-allow-credentials"] == "true"
        allowed = {h.strip().lower() for h in r.headers["access-control-allow-headers"].split(",")}
        assert {"authorization", "content-type", "x-namespace"} <= allowed
        assert "POST" in r.headers["access-control-allow-methods"]
        assert "origin" in r.headers.get("vary", "").lower()

    async def test_preflight_from_other_origin_gets_no_cors_headers(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.options(
                "/api/v1/codec/decode",
                headers={"Origin": "https://evil.test", "Access-Control-Request-Method": "POST"},
            )
        assert r.status_code == 403
        assert not any(h.startswith("access-control-") for h in r.headers)

    async def test_allowed_origin_response_carries_cors_headers(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(jf.mint(key)))
        assert r.status_code == 200
        assert r.headers["access-control-allow-origin"] == jf.ORIGIN
        assert r.headers["access-control-allow-credentials"] == "true"

    async def test_other_origin_is_refused_without_cors_headers(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        # The service-wide CORS allow-list (HARNESS_CORS_ORIGINS) must not leak onto the
        # codec paths: only the codec server's own list counts there.
        settings = _settings()
        settings.cors_enabled = True
        settings.cors_origins = ["https://evil.test"]
        async with _client(settings, codec) as c:
            r = await c.post(
                "/api/v1/codec/decode",
                json=_wire([]),
                headers=_headers(jf.mint(key), Origin="https://evil.test"),
            )
            pre = await c.options(
                "/api/v1/codec/decode",
                headers={"Origin": "https://evil.test", "Access-Control-Request-Method": "POST"},
            )
        assert r.status_code == 403
        assert not any(h.startswith("access-control-") for h in r.headers)
        assert not any(h.startswith("access-control-") for h in pre.headers)


# ── decode / encode + audit ───────────────────────────────────────────────────


class TestCodec:
    async def test_admin_decode_round_trips_and_is_audited_without_content(
        self, key: jf.SigningKey, codec: VaultTransitEnvelopeCodec
    ) -> None:
        original = _plain() + _plain({"other": "value"})
        encrypted = await codec.encode(original)
        assert all(p.metadata["encoding"] == ENCODING_ENCRYPTED for p in encrypted)
        with capture_logs() as events:
            async with _client(_settings(), codec) as c:
                r = await c.post(
                    "/api/v1/codec/decode", json=_wire(encrypted), headers=_headers(jf.mint(key))
                )
        assert r.status_code == 200, r.text
        assert _from_wire(r.json()) == original
        audit = _codec_events(events)
        assert len(audit) == 1
        assert audit[0]["principal"] == "user-123"
        assert audit[0]["operation"] == "decode"
        assert audit[0]["namespace"] == NAMESPACE
        assert audit[0]["payload_count"] == 2
        assert audit[0]["outcome"] == "ok"
        assert PHRASE not in repr(events)
        assert "chest pain" not in repr(events)

    async def test_legacy_plaintext_passes_through(
        self, key: jf.SigningKey, codec: VaultTransitEnvelopeCodec
    ) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode", json=_wire(_plain()), headers=_headers(jf.mint(key))
            )
        assert _from_wire(r.json()) == _plain()

    async def test_encode_round_trips(
        self, key: jf.SigningKey, codec: VaultTransitEnvelopeCodec
    ) -> None:
        with capture_logs() as events:
            async with _client(_settings(), codec) as c:
                r = await c.post(
                    "/api/v1/codec/encode", json=_wire(_plain()), headers=_headers(jf.mint(key))
                )
        assert r.status_code == 200, r.text
        encoded = _from_wire(r.json())
        assert encoded[0].metadata["encoding"] == ENCODING_ENCRYPTED
        assert PHRASE.encode() not in encoded[0].SerializeToString()
        assert await codec.decode(encoded) == _plain()
        audit = _codec_events(events)
        assert [(a["operation"], a["outcome"], a["payload_count"]) for a in audit] == [
            ("encode", "ok", 1)
        ]

    async def test_empty_request_answers_an_empty_list(
        self, key: jf.SigningKey, codec: Any
    ) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json={}, headers=_headers(jf.mint(key)))
        assert r.status_code == 200
        assert r.json() == {"payloads": []}

    async def test_malformed_body_is_400(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode",
                json={"payloads": [{"data": "not base64 !!"}]},
                headers=_headers(jf.mint(key)),
            )
        assert r.status_code == 400

    async def test_denials_are_audited(self, key: jf.SigningKey, codec: Any) -> None:
        token = jf.mint(key, jf.claims(realm_access={"roles": ["clinician"]}))
        with capture_logs() as events:
            async with _client(_settings(), codec) as c:
                await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers())
                await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(token))
        outcomes = [(a["outcome"], a.get("principal")) for a in _codec_events(events)]
        assert outcomes == [("unauthenticated", None), ("forbidden", "user-123")]

    async def test_codec_failure_is_audited_and_hides_detail(
        self, key: jf.SigningKey, codec: VaultTransitEnvelopeCodec, transit: FakeTransit
    ) -> None:
        encrypted = await codec.encode(_plain())
        foreign = VaultTransitEnvelopeCodec(FakeTransit(), key_name="hope-temporal")
        with capture_logs() as events:
            async with _client(_settings(), foreign) as c:
                r = await c.post(
                    "/api/v1/codec/decode", json=_wire(encrypted), headers=_headers(jf.mint(key))
                )
        assert r.status_code == 422
        assert [a["outcome"] for a in _codec_events(events)] == ["codec_error"]

    async def test_encryption_off_is_503(self, key: jf.SigningKey) -> None:
        async with _client(_settings(), None) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(jf.mint(key)))
        assert r.status_code == 503

    def test_default_codec_is_the_process_codec(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # No second crypto path: the endpoint asks L1's factory for its converter's codec.
        sentinel = VaultTransitEnvelopeCodec(FakeTransit())
        seen: list[Settings] = []

        def _build(settings: Settings) -> Any:
            seen.append(settings)
            return dataclasses.replace(pydantic_data_converter, payload_codec=sentinel)

        monkeypatch.setattr(codec_endpoint, "build_data_converter", _build)
        settings = _settings()
        assert codec_endpoint.resolve_payload_codec(settings) is sentinel
        assert seen == [settings]


# ── limits ────────────────────────────────────────────────────────────────────


class TestLimits:
    async def test_too_many_payloads_is_413(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(max_payloads=2), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode", json=_wire(_plain() * 3), headers=_headers(jf.mint(key))
            )
        assert r.status_code == 413

    async def test_oversize_body_is_413(self, key: jf.SigningKey, codec: Any) -> None:
        big = _plain({"blob": "x" * 5_000})
        async with _client(_settings(max_body_bytes=1_024), codec) as c:
            r = await c.post(
                "/api/v1/codec/decode", json=_wire(big), headers=_headers(jf.mint(key))
            )
        assert r.status_code == 413

    async def test_rate_limit_is_per_principal(self, key: jf.SigningKey, codec: Any) -> None:
        async with _client(_settings(rate_limit_burst=2, rate_limit_per_minute=1), codec) as c:
            tok_a = jf.mint(key)
            tok_b = jf.mint(key, jf.claims(sub="user-456"))
            codes = [
                (await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(tok_a)))
                for _ in range(3)
            ]
            other = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(tok_b))
        assert [r.status_code for r in codes] == [200, 200, 429]
        assert int(codes[2].headers["retry-after"]) >= 1
        assert other.status_code == 200


# ── start-up configuration ────────────────────────────────────────────────────


def _vault_on() -> TemporalPayloadEncryptionConfig:
    # The Vault fields are alias-only (populate_by_name off): construct by env name.
    return TemporalPayloadEncryptionConfig(
        **{
            "HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION": "on",
            "VAULT_ADDR": "https://vault.test:8200",
            "HARNESS_VAULT_ROLE_ID": "role-1",
            "HARNESS_VAULT_SECRET_ID": "secret-1",
        }
    )


def _deployed(**codec_overrides: Any) -> Settings:
    return Settings(
        environment="production",
        claim_check=ClaimCheckConfig(enabled=False),
        payload_encryption=_vault_on(),
        codec_server=_codec_cfg(**codec_overrides),
    )


class TestStartup:
    def test_fully_configured_deployed_enable_constructs(self) -> None:
        assert _deployed().codec_server.enabled is True

    @pytest.mark.parametrize(
        "missing",
        [
            "oidc_issuer",
            "oidc_audience",
            "oidc_jwks_url",
            "role_claim",
            "required_role",
            "allowed_origins",
        ],
    )
    def test_deployed_enable_without_oidc_config_is_a_startup_error(self, missing: str) -> None:
        empty: Any = [] if missing == "allowed_origins" else ""
        with pytest.raises(ValidationError, match="codec server"):
            _deployed(**{missing: empty})

    def test_deployed_jwks_url_must_be_https(self) -> None:
        with pytest.raises(ValidationError, match="https"):
            _deployed(oidc_jwks_url="http://idp.test/certs")

    def test_wildcard_origin_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="origin"):
            _settings(allowed_origins=["*"])

    @pytest.mark.parametrize("alg", ["none", "HS256"])
    def test_unsafe_algorithm_setting_is_refused(self, alg: str) -> None:
        with pytest.raises(ValidationError):
            _codec_cfg(oidc_algorithms=["RS256", alg])

    def test_mutated_settings_are_rechecked_at_app_creation(self) -> None:
        settings = _settings()
        settings.codec_server.oidc_jwks_url = ""
        with pytest.raises(codec_endpoint.CodecServerConfigError):
            create_app(settings_override=settings)

    def test_enabled_without_auth_in_development_is_a_startup_error(self) -> None:
        with pytest.raises(ValidationError, match="codec server"):
            Settings(
                codec_server=CodecServerConfig(
                    enabled=True, allowed_origins=[jf.ORIGIN], namespaces=[NAMESPACE]
                )
            )

    @pytest.mark.parametrize("env", ["test", "staging", "production"])
    def test_unauthenticated_mode_outside_development_is_refused(self, env: str) -> None:
        with pytest.raises(ValidationError, match="development"):
            Settings(
                environment=env,
                claim_check=ClaimCheckConfig(enabled=False),
                payload_encryption=_vault_on(),
                codec_server=CodecServerConfig(
                    enabled=True,
                    allow_unauthenticated=True,
                    allowed_origins=[jf.ORIGIN],
                    namespaces=[NAMESPACE],
                ),
            )


class TestDevUnauthenticated:
    def _dev(self) -> Settings:
        return Settings(
            host="127.0.0.1",
            port=5099,
            environment="development",
            codec_server=CodecServerConfig(
                enabled=True,
                allow_unauthenticated=True,
                allowed_origins=[jf.ORIGIN],
                namespaces=[NAMESPACE],
            ),
        )

    async def test_decodes_without_a_token_and_warns_loudly(
        self, codec: VaultTransitEnvelopeCodec
    ) -> None:
        encrypted = await codec.encode(_plain())
        with capture_logs() as events:
            async with _client(self._dev(), codec) as c:
                r = await c.post("/api/v1/codec/decode", json=_wire(encrypted), headers=_headers())
        assert r.status_code == 200
        assert _from_wire(r.json()) == _plain()
        assert any(
            e["event"] == "harness.codec_server.unauthenticated_mode"
            and e["log_level"] == "warning"
            for e in events
        )
        assert _codec_events(events)[0]["principal"] == "anonymous-dev"

    @pytest.mark.parametrize(
        "headers",
        [
            pytest.param({"Origin": "https://evil.test"}, id="other-origin"),
            pytest.param({"Origin": ""}, id="no-origin"),
            pytest.param({"X-Namespace": "default"}, id="other-namespace"),
        ],
    )
    async def test_still_enforces_origin_and_namespace(
        self, codec: VaultTransitEnvelopeCodec, headers: dict[str, str]
    ) -> None:
        async with _client(self._dev(), codec) as c:
            r = await c.post("/api/v1/codec/decode", json=_wire([]), headers=_headers(**headers))
        assert r.status_code == 403
