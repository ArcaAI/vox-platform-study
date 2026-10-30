"""TASK-1108 L4 — ``OidcAccessTokenVerifier``: the codec server's authentication.

The codec server decrypts PHI for a BROWSER caller, so the bearer token is verified in full:
signature against the IdP's JWKS (cached; refreshed on an unknown ``kid``), ``iss``, ``aud``,
``exp`` / ``nbf`` with a small leeway, and an algorithm allow-list that never admits
``none`` or an HMAC algorithm (the public-key-as-HMAC-secret confusion attack).
"""

from __future__ import annotations

import time
from typing import Any

import pytest

from harness.core.oidc import JwksUnavailable, OidcAccessTokenVerifier, TokenInvalid
from harness.tests.unit import _jwt_fixtures as jf


class _Jwks:
    def __init__(self, *keys: jf.SigningKey) -> None:
        self.doc = jf.jwks(*keys)
        self.calls = 0
        self.down = False

    async def __call__(self, url: str, timeout_s: float) -> dict[str, Any]:
        assert url == jf.JWKS_URL
        self.calls += 1
        if self.down:
            raise OSError("idp unreachable")
        return self.doc


def _verifier(fetch: _Jwks, **kw: Any) -> OidcAccessTokenVerifier:
    opts: dict[str, Any] = {
        "issuer": jf.ISSUER,
        "audience": jf.AUDIENCE,
        "jwks_url": jf.JWKS_URL,
        "algorithms": ["RS256", "PS256", "ES256"],
        "leeway_s": 30,
        "fetch": fetch,
    }
    opts.update(kw)
    return OidcAccessTokenVerifier(**opts)


@pytest.fixture
def key() -> jf.SigningKey:
    return jf.SigningKey("k1")


class TestValid:
    async def test_rs256_token_verifies(self, key: jf.SigningKey) -> None:
        claims = await _verifier(_Jwks(key)).verify(jf.mint(key))
        assert claims["sub"] == "user-123"

    async def test_ps256_token_verifies(self, key: jf.SigningKey) -> None:
        key.jwk.pop("alg")  # an RSA JWK without "alg" serves RS* and PS*
        claims = await _verifier(_Jwks(key)).verify(jf.mint(key, alg="PS256"))
        assert claims["iss"] == jf.ISSUER

    async def test_es256_token_verifies(self) -> None:
        ec_key = jf.SigningKey("e1", kind="EC")
        claims = await _verifier(_Jwks(ec_key)).verify(jf.mint(ec_key))
        assert claims["aud"] == jf.AUDIENCE

    async def test_audience_list_containing_ours_verifies(self, key: jf.SigningKey) -> None:
        token = jf.mint(key, jf.claims(aud=["account", jf.AUDIENCE]))
        assert (await _verifier(_Jwks(key)).verify(token))["sub"] == "user-123"

    async def test_jwks_is_cached(self, key: jf.SigningKey) -> None:
        fetch = _Jwks(key)
        v = _verifier(fetch)
        for _ in range(3):
            await v.verify(jf.mint(key))
        assert fetch.calls == 1


class TestRejected:
    @pytest.mark.parametrize(
        "token_factory",
        [
            pytest.param(lambda k: "", id="empty"),
            pytest.param(lambda k: "not-a-jwt", id="garbage"),
            pytest.param(lambda k: "a.b.c", id="undecodable"),
            pytest.param(lambda k: jf.mint_unsigned(), id="alg-none"),
            pytest.param(lambda k: jf.mint_hs256(k.jwk["n"].encode()), id="hs256-key-confusion"),
            pytest.param(lambda k: jf.mint(k, jf.claims(iss="https://evil.test")), id="wrong-iss"),
            pytest.param(lambda k: jf.mint(k, jf.claims(aud="other-client")), id="wrong-aud"),
            pytest.param(lambda k: jf.mint(k, jf.claims(aud=None)), id="no-aud"),
            pytest.param(lambda k: jf.mint(k, jf.claims(exp=int(time.time()) - 120)), id="expired"),
            pytest.param(lambda k: jf.mint(k, jf.claims(exp=None)), id="no-exp"),
            pytest.param(
                lambda k: jf.mint(k, jf.claims(nbf=int(time.time()) + 600)), id="not-yet-valid"
            ),
            pytest.param(lambda k: jf.mint(k, jf.claims(sub=None)), id="no-sub"),
            pytest.param(lambda k: jf.mint(k, kid="unknown"), id="unknown-kid"),
            pytest.param(lambda k: jf.mint(k, kid=""), id="no-kid"),
            pytest.param(lambda k: jf.mint(k, header_extra={"crit": ["exp"]}), id="crit-header"),
        ],
    )
    async def test_invalid_tokens_are_refused(self, key: jf.SigningKey, token_factory: Any) -> None:
        with pytest.raises(TokenInvalid):
            await _verifier(_Jwks(key)).verify(token_factory(key))

    async def test_bad_signature_is_refused(self, key: jf.SigningKey) -> None:
        other = jf.SigningKey("k1")  # same kid, different key
        with pytest.raises(TokenInvalid):
            await _verifier(_Jwks(key)).verify(jf.mint(other))

    async def test_tampered_payload_is_refused(self, key: jf.SigningKey) -> None:
        header, _payload, sig = jf.mint(key).split(".")
        forged = jf.b64url(
            b'{"iss":"%s","aud":"%s","sub":"root","exp":9999999999}'
            % (jf.ISSUER.encode(), jf.AUDIENCE.encode())
        )
        with pytest.raises(TokenInvalid):
            await _verifier(_Jwks(key)).verify(f"{header}.{forged}.{sig}")

    async def test_algorithm_outside_allow_list_is_refused(self, key: jf.SigningKey) -> None:
        key.jwk.pop("alg")
        with pytest.raises(TokenInvalid):
            await _verifier(_Jwks(key), algorithms=["RS256"]).verify(jf.mint(key, alg="PS256"))

    async def test_jwk_alg_mismatch_is_refused(self, key: jf.SigningKey) -> None:
        # The JWK pins RS256; a PS256 token under the same key id is not accepted.
        with pytest.raises(TokenInvalid):
            await _verifier(_Jwks(key)).verify(jf.mint(key, alg="PS256"))

    async def test_within_leeway_is_accepted(self, key: jf.SigningKey) -> None:
        token = jf.mint(key, jf.claims(exp=int(time.time()) - 5))
        assert (await _verifier(_Jwks(key), leeway_s=30).verify(token))["sub"] == "user-123"


class TestAllowList:
    @pytest.mark.parametrize("bad", [["none"], ["HS256"], ["RS256", "HS512"], [], ["XX1"]])
    def test_constructor_refuses_unsafe_algorithms(self, bad: list[str]) -> None:
        with pytest.raises(ValueError):
            _verifier(_Jwks(), algorithms=bad)


class TestJwksRefresh:
    async def test_unknown_kid_triggers_one_refresh(self, key: jf.SigningKey) -> None:
        fetch = _Jwks(key)
        v = _verifier(fetch, jwks_min_refresh_interval_s=0)
        await v.verify(jf.mint(key))
        rotated = jf.SigningKey("k2")
        fetch.doc = jf.jwks(key, rotated)
        assert (await v.verify(jf.mint(rotated)))["sub"] == "user-123"
        assert fetch.calls == 2

    async def test_unknown_kid_refresh_is_rate_limited(self, key: jf.SigningKey) -> None:
        fetch = _Jwks(key)
        v = _verifier(fetch, jwks_min_refresh_interval_s=3600)
        await v.verify(jf.mint(key))
        for _ in range(5):
            with pytest.raises(TokenInvalid):
                await v.verify(jf.mint(key, kid="bogus"))
        assert fetch.calls == 1  # garbage kids cannot hammer the IdP

    async def test_idp_down_with_no_cached_keys_is_unavailable(self, key: jf.SigningKey) -> None:
        fetch = _Jwks(key)
        fetch.down = True
        with pytest.raises(JwksUnavailable):
            await _verifier(fetch).verify(jf.mint(key))

    async def test_idp_down_keeps_serving_cached_keys(self, key: jf.SigningKey) -> None:
        now = [1_000.0]
        fetch = _Jwks(key)
        v = _verifier(fetch, jwks_cache_ttl_s=60, monotonic=lambda: now[0])
        await v.verify(jf.mint(key))
        fetch.down = True
        now[0] += 120  # cache stale; the refetch fails; the cached key still verifies
        assert (await v.verify(jf.mint(key)))["sub"] == "user-123"
