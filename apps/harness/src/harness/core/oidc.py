"""OIDC access-token verification for the Temporal UI codec server (TASK-1108 L4).

The codec server decrypts PHI for a browser caller; the Temporal UI forwards the user's OIDC
access token (``TEMPORAL_CODEC_PASS_ACCESS_TOKEN=true``) and this module decides whether it
is genuine. It is deliberately small and built on ``cryptography`` (already a declared harness
dependency) rather than a JWT library, so the accepted surface is exactly what is listed here:

* JWS compact serialization only; ``crit`` headers are refused.
* Asymmetric algorithms only, from a configured allow-list that may never contain ``none``
  or an HMAC algorithm (the public-key-as-HMAC-secret confusion attack): RS256/384/512,
  PS256/384/512, ES256/384/512.
* A ``kid`` is required and must name a JWK of the right type (and curve) in the IdP's JWKS;
  a JWK that pins ``alg`` must match the token's ``alg``; a JWK with ``use`` other than
  ``sig`` is ignored.
* ``iss`` must equal the configured issuer; ``aud`` (string or list) must contain the
  configured audience; ``exp`` is required; ``nbf`` / ``iat`` are honoured; all with a
  bounded leeway. ``sub`` is required (it is the audited principal).

JWKS: fetched lazily, cached for ``jwks_cache_ttl_s``; an unknown ``kid`` triggers ONE refetch,
at most every ``jwks_min_refresh_interval_s`` (so garbage tokens cannot hammer the IdP). If a
refetch fails the cached keys keep serving; with no cached keys the verifier raises
:class:`JwksUnavailable` (a server-side 503, not the caller's 401).
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import time
from collections.abc import Awaitable, Callable, Iterable
from typing import Any

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

from harness.core.logging import get_logger

logger = get_logger(__name__)

_HASHES: dict[str, type[hashes.HashAlgorithm]] = {
    "256": hashes.SHA256,
    "384": hashes.SHA384,
    "512": hashes.SHA512,
}
_EC_CURVES: dict[str, tuple[str, int]] = {  # alg -> (JWK crv, coordinate bytes)
    "ES256": ("P-256", 32),
    "ES384": ("P-384", 48),
    "ES512": ("P-521", 66),
}
_CURVE_OBJECTS: dict[str, ec.EllipticCurve] = {
    "P-256": ec.SECP256R1(),
    "P-384": ec.SECP384R1(),
    "P-521": ec.SECP521R1(),
}
SUPPORTED_ALGORITHMS = frozenset(
    {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"}
)
_MAX_TOKEN_BYTES = 16_384

JwksFetcher = Callable[[str, float], Awaitable[dict[str, Any]]]


class TokenInvalid(Exception):
    """The bearer token is not acceptable (⇒ 401). The message never echoes token content."""


class JwksUnavailable(Exception):
    """The IdP's signing keys could not be obtained and none are cached (⇒ 503)."""


def validate_algorithms(algorithms: Iterable[str]) -> list[str]:
    """Return the allow-list, or raise ``ValueError`` if it is empty or admits anything unsafe."""
    algs = [a.strip() for a in algorithms if a and a.strip()]
    if not algs:
        raise ValueError("the OIDC algorithm allow-list must not be empty")
    bad = [a for a in algs if a not in SUPPORTED_ALGORITHMS]
    if bad:
        raise ValueError(
            f"unsupported OIDC signing algorithm(s) {bad}: only asymmetric "
            f"{sorted(SUPPORTED_ALGORITHMS)} are accepted (never 'none' or HS*)"
        )
    return algs


async def fetch_jwks(url: str, timeout_s: float) -> dict[str, Any]:
    """GET the IdP's JWKS document."""
    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=False) as client:
        response = await client.get(url, headers={"Accept": "application/json"})
        response.raise_for_status()
        doc = response.json()
    if not isinstance(doc, dict) or not isinstance(doc.get("keys"), list):
        raise ValueError("JWKS document has no 'keys' list")
    return doc


def _b64url_decode(segment: str) -> bytes:
    if not segment or any(c in segment for c in "+/="):
        raise TokenInvalid("malformed token segment")
    try:
        return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))
    except (binascii.Error, ValueError):
        raise TokenInvalid("malformed token segment") from None


def _b64url_int(value: Any) -> int:
    if not isinstance(value, str):
        raise ValueError("JWK integer is not a string")
    return int.from_bytes(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)), "big")


def _json_object(raw: bytes) -> dict[str, Any]:
    try:
        value = json.loads(raw)
    except (UnicodeDecodeError, ValueError):
        raise TokenInvalid("malformed token JSON") from None
    if not isinstance(value, dict):
        raise TokenInvalid("malformed token JSON")
    return value


def _number(claims: dict[str, Any], name: str) -> float | None:
    value = claims.get(name)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TokenInvalid(f"claim '{name}' is not a number")
    return float(value)


class OidcAccessTokenVerifier:
    def __init__(
        self,
        *,
        issuer: str,
        audience: str,
        jwks_url: str,
        algorithms: Iterable[str],
        leeway_s: float = 30,
        jwks_cache_ttl_s: float = 300,
        jwks_min_refresh_interval_s: float = 30,
        jwks_timeout_s: float = 5.0,
        fetch: JwksFetcher | None = None,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        if not issuer or not audience or not jwks_url:
            raise ValueError("issuer, audience and jwks_url are required")
        self.issuer = issuer
        self.audience = audience
        self.jwks_url = jwks_url
        self.algorithms = frozenset(validate_algorithms(algorithms))
        self.leeway_s = leeway_s
        self.jwks_cache_ttl_s = jwks_cache_ttl_s
        self.jwks_min_refresh_interval_s = jwks_min_refresh_interval_s
        self.jwks_timeout_s = jwks_timeout_s
        self._fetch = fetch
        self._clock = clock
        self._monotonic = monotonic
        self._keys: dict[str, dict[str, Any]] = {}
        self._fetched_at: float | None = None
        self._lock: asyncio.Lock | None = None
        self._lock_loop: asyncio.AbstractEventLoop | None = None

    # ── public ───────────────────────────────────────────────────────────────

    async def verify(self, token: str) -> dict[str, Any]:
        """Return the token's claims, or raise :class:`TokenInvalid` / :class:`JwksUnavailable`."""
        if not token or len(token) > _MAX_TOKEN_BYTES:
            raise TokenInvalid("missing or oversized token")
        parts = token.split(".")
        if len(parts) != 3:
            raise TokenInvalid("not a JWS compact token")
        header = _json_object(_b64url_decode(parts[0]))
        alg = header.get("alg")
        if not isinstance(alg, str) or alg not in self.algorithms:
            raise TokenInvalid("token algorithm is not allowed")
        if "crit" in header:
            raise TokenInvalid("critical header extensions are not supported")
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid:
            raise TokenInvalid("token carries no key id")
        signature = _b64url_decode(parts[2])
        claims = _json_object(_b64url_decode(parts[1]))

        jwk = await self._key_for(kid)
        if jwk is None:
            raise TokenInvalid("token key id is not in the issuer's key set")
        self._verify_signature(jwk, alg, f"{parts[0]}.{parts[1]}".encode("ascii"), signature)
        self._verify_claims(claims)
        return claims

    # ── signature ────────────────────────────────────────────────────────────

    def _verify_signature(
        self, jwk: dict[str, Any], alg: str, signing_input: bytes, sig: bytes
    ) -> None:
        pinned = jwk.get("alg")
        if pinned is not None and pinned != alg:
            raise TokenInvalid("token algorithm does not match the signing key")
        hash_alg = _HASHES[alg[2:]]()
        try:
            if alg[:2] in ("RS", "PS"):
                if jwk.get("kty") != "RSA":
                    raise TokenInvalid("signing key type does not match the token algorithm")
                rsa_key = rsa.RSAPublicNumbers(
                    _b64url_int(jwk["e"]), _b64url_int(jwk["n"])
                ).public_key()
                if alg.startswith("RS"):
                    rsa_key.verify(sig, signing_input, padding.PKCS1v15(), hash_alg)
                else:
                    pss = padding.PSS(mgf=padding.MGF1(hash_alg), salt_length=hash_alg.digest_size)
                    rsa_key.verify(sig, signing_input, pss, hash_alg)
                return
            crv, size = _EC_CURVES[alg]
            if jwk.get("kty") != "EC" or jwk.get("crv") != crv:
                raise TokenInvalid("signing key type does not match the token algorithm")
            if len(sig) != 2 * size:
                raise TokenInvalid("token signature is malformed")
            ec_key = ec.EllipticCurvePublicNumbers(
                _b64url_int(jwk["x"]), _b64url_int(jwk["y"]), _CURVE_OBJECTS[crv]
            ).public_key()
            der = encode_dss_signature(
                int.from_bytes(sig[:size], "big"), int.from_bytes(sig[size:], "big")
            )
            ec_key.verify(der, signing_input, ec.ECDSA(hash_alg))
        except InvalidSignature:
            raise TokenInvalid("token signature is invalid") from None
        except TokenInvalid:
            raise
        except (KeyError, ValueError, TypeError, binascii.Error):
            raise TokenInvalid("signing key is unusable") from None

    # ── claims ───────────────────────────────────────────────────────────────

    def _verify_claims(self, claims: dict[str, Any]) -> None:
        now = self._clock()
        if claims.get("iss") != self.issuer:
            raise TokenInvalid("token issuer is not trusted")
        aud = claims.get("aud")
        audiences = [aud] if isinstance(aud, str) else aud if isinstance(aud, list) else []
        if self.audience not in audiences:
            raise TokenInvalid("token audience does not match")
        exp = _number(claims, "exp")
        if exp is None:
            raise TokenInvalid("token has no expiry")
        if now > exp + self.leeway_s:
            raise TokenInvalid("token has expired")
        nbf = _number(claims, "nbf")
        if nbf is not None and now + self.leeway_s < nbf:
            raise TokenInvalid("token is not yet valid")
        iat = _number(claims, "iat")
        if iat is not None and now + self.leeway_s < iat:
            raise TokenInvalid("token was issued in the future")
        sub = claims.get("sub")
        if not isinstance(sub, str) or not sub:
            raise TokenInvalid("token has no subject")

    # ── JWKS ─────────────────────────────────────────────────────────────────

    def _get_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._lock is None or self._lock_loop is not loop:
            self._lock = asyncio.Lock()
            self._lock_loop = loop
        return self._lock

    def _stale(self) -> bool:
        return self._fetched_at is None or (
            self._monotonic() - self._fetched_at >= self.jwks_cache_ttl_s
        )

    def _may_refresh(self) -> bool:
        return self._fetched_at is None or (
            self._monotonic() - self._fetched_at >= self.jwks_min_refresh_interval_s
        )

    async def _key_for(self, kid: str) -> dict[str, Any] | None:
        if self._stale():
            await self._refresh(force=False)
        jwk = self._keys.get(kid)
        if jwk is None and self._may_refresh():
            await self._refresh(force=True)
            jwk = self._keys.get(kid)
        return jwk

    async def _refresh(self, *, force: bool) -> None:
        async with self._get_lock():
            # Single-flight: another coroutine may have refreshed while we waited.
            if not force and not self._stale():
                return
            if force and not self._may_refresh():
                return
            fetch = self._fetch or fetch_jwks
            try:
                doc = await fetch(self.jwks_url, self.jwks_timeout_s)
                keys = self._parse(doc)
            except Exception as exc:  # noqa: BLE001 - IdP / network / document error
                logger.warning(
                    "harness.codec_server.jwks_fetch_failed",
                    jwks_url=self.jwks_url,
                    error_type=type(exc).__name__,
                    cached_keys=len(self._keys),
                )
                if not self._keys:
                    raise JwksUnavailable("the issuer's signing keys are unavailable") from None
                # Keep serving the cached keys; back off before the next attempt.
                self._fetched_at = self._monotonic()
                return
            self._keys = keys
            self._fetched_at = self._monotonic()

    @staticmethod
    def _parse(doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
        raw = doc.get("keys") if isinstance(doc, dict) else None
        if not isinstance(raw, list):
            raise ValueError("JWKS document has no 'keys' list")
        keys: dict[str, dict[str, Any]] = {}
        for jwk in raw:
            if not isinstance(jwk, dict):
                continue
            kid = jwk.get("kid")
            if not isinstance(kid, str) or not kid:
                continue
            if jwk.get("use") not in (None, "sig"):
                continue
            if jwk.get("kty") not in ("RSA", "EC"):
                continue
            keys[kid] = jwk
        return keys
