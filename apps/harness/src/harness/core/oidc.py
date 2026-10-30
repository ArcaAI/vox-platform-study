"""OIDC access-token verification for the Temporal UI codec server (TASK-1108 L4).

The codec server decrypts PHI for a browser caller; the Temporal UI forwards the user's OIDC
access token (``TEMPORAL_CODEC_PASS_ACCESS_TOKEN=true``) and this module decides whether it
is genuine. Signature and registered-claim validation is PyJWT's (``jwt.decode``); this module
adds the policy around it:

* Asymmetric algorithms only, from a configured allow-list that may never contain ``none``
  or an HMAC algorithm (the public-key-as-HMAC-secret confusion attack): RS256/384/512,
  PS256/384/512, ES256/384/512. The allow-list is what ``jwt.decode`` receives.
* ``crit`` headers are refused.
* A ``kid`` is required and must name a JWK of the right type (and curve) in the IdP's JWKS;
  a JWK that pins ``alg`` must match the token's ``alg``; a JWK with ``use`` other than
  ``sig`` is ignored.
* ``iss`` must equal the configured issuer; ``aud`` (string or list) must contain the
  configured audience; ``exp``, ``iss``, ``aud`` and ``sub`` are required; ``nbf`` / ``iat``
  are honoured; all with a bounded leeway. ``sub`` is the audited principal.

JWKS: fetched asynchronously (``httpx``; ``jwt.PyJWKClient`` uses blocking ``urllib`` and
would stall the event loop), cached for ``jwks_cache_ttl_s``; an unknown ``kid`` triggers ONE
refetch, at most every ``jwks_min_refresh_interval_s`` (so garbage tokens cannot hammer the
IdP). If a refetch fails the cached keys keep serving; with no cached keys the verifier raises
:class:`JwksUnavailable` (a server-side 503, not the caller's 401). Each JWK becomes a key via
``jwt.PyJWK``.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Iterable
from typing import Any

import httpx
import jwt

from harness.core.logging import get_logger

logger = get_logger(__name__)

SUPPORTED_ALGORITHMS = frozenset(
    {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"}
)
_EC_CURVES = {"ES256": "P-256", "ES384": "P-384", "ES512": "P-521"}
_MAX_TOKEN_BYTES = 16_384
_REQUIRED_CLAIMS = ["exp", "iss", "aud", "sub"]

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


def _key_matches(jwk: dict[str, Any], alg: str) -> bool:
    """The JWK's type (and curve) fits the token's algorithm, and any pinned ``alg`` agrees."""
    pinned = jwk.get("alg")
    if pinned is not None and pinned != alg:
        return False
    if alg[:2] in ("RS", "PS"):
        return jwk.get("kty") == "RSA"
    return jwk.get("kty") == "EC" and jwk.get("crv") == _EC_CURVES.get(alg)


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
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        if not issuer or not audience or not jwks_url:
            raise ValueError("issuer, audience and jwks_url are required")
        self.issuer = issuer
        self.audience = audience
        self.jwks_url = jwks_url
        self.algorithms = validate_algorithms(algorithms)
        self.leeway_s = leeway_s
        self.jwks_cache_ttl_s = jwks_cache_ttl_s
        self.jwks_min_refresh_interval_s = jwks_min_refresh_interval_s
        self.jwks_timeout_s = jwks_timeout_s
        self._fetch = fetch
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
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError:
            raise TokenInvalid("malformed token") from None
        alg = header.get("alg")
        if not isinstance(alg, str) or alg not in self.algorithms:
            raise TokenInvalid("token algorithm is not allowed")
        if "crit" in header:
            raise TokenInvalid("critical header extensions are not supported")
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid:
            raise TokenInvalid("token carries no key id")

        jwk = await self._key_for(kid)
        if jwk is None:
            raise TokenInvalid("token key id is not in the issuer's key set")
        if not _key_matches(jwk, alg):
            raise TokenInvalid("signing key does not match the token algorithm")
        try:
            key = jwt.PyJWK(jwk, algorithm=alg).key
        except (jwt.PyJWTError, ValueError, TypeError, KeyError):
            raise TokenInvalid("signing key is unusable") from None

        try:
            claims: dict[str, Any] = jwt.decode(
                token,
                key=key,
                algorithms=self.algorithms,
                audience=self.audience,
                issuer=self.issuer,
                leeway=self.leeway_s,
                options={"require": _REQUIRED_CLAIMS},
            )
        except jwt.PyJWTError as exc:
            raise TokenInvalid(f"token rejected ({type(exc).__name__})") from None
        sub = claims.get("sub")
        if not isinstance(sub, str) or not sub:
            raise TokenInvalid("token has no subject")
        return claims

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
