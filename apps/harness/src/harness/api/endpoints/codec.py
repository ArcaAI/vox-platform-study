"""Temporal UI codec server — ``POST /api/v1/codec/decode`` and ``/encode`` (TASK-1108 L4).

The Temporal UI (and the Temporal CLI's ``--codec-endpoint``) speak Temporal's Codec Server
protocol: a JSON body ``{"payloads": [{"metadata": {k: base64}, "data": base64}]}`` (the proto3
JSON form of ``temporal.api.common.v1.Payloads``) plus an ``X-Namespace`` header, answered in
the same shape. This endpoint runs those payloads through THE process codec — the very
``VaultTransitEnvelopeCodec`` instance the harness Temporal client uses
(``harness.temporal.client.build_data_converter``); there is no second crypto path.

It decrypts PHI for a BROWSER caller, so it does NOT use the internal ``X-Service-Token``
dependency the other harness routes carry (a browser cannot hold the platform's shared
secret). It has its own controls instead:

* **Off by default** — ``HARNESS_CODEC_SERVER_ENABLED=false`` mounts nothing: every codec path
  is a 404.
* **AuthN** — ``Authorization: Bearer <OIDC access token>`` forwarded by the Temporal UI
  (``TEMPORAL_CODEC_PASS_ACCESS_TOKEN=true``), verified by ``harness.core.oidc`` (JWKS signature,
  ``iss``, ``aud``, ``exp``/``nbf``, asymmetric alg allow-list). Missing / invalid ⇒ 401.
* **AuthZ** — the configured role claim must carry the configured PLATFORM-admin role ⇒ else
  403. A payload carries no tenant the codec could check, so this is a platform-wide privilege
  by necessity (the AUTH-NOTE-style exception the ticket records), never a tenant admin's.
* **CORS** — an exact origin allow-list, credentials allowed, preflight answered here; any
  other origin gets no CORS headers (and a 403). The service-wide ``HARNESS_CORS_ORIGINS`` list
  never applies to these paths.
* **Namespace allow-list** — ``X-Namespace`` must name an allowed namespace ⇒ else 403.
* **Limits** — payload count and body size ⇒ 413; a per-principal token bucket ⇒ 429
  (in-process, per pod: N replicas allow N× the configured rate).
* **Audit** — every request emits ``harness.codec_server.audit`` (operation, outcome,
  principal = token ``sub``, namespace, payload count, origin, status). NEVER payload content.
  It is a structured security log line (stdout → Loki): the gateway has no internal audit
  route a harness call could reach today — a WORM ``AuditLog`` route is a follow-up.
* **Dev escape hatch** — ``HARNESS_CODEC_SERVER_ALLOW_UNAUTHENTICATED`` (environment
  ``development`` only, enforced at start-up) skips AuthN/AuthZ for a local Temporal UI without
  OIDC, logs a warning, and still enforces origin + namespace.
"""

from __future__ import annotations

import math
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response
from google.protobuf import json_format
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from temporalio.api.common.v1 import Payloads
from temporalio.converter import PayloadCodec

from harness.core.config import Settings, codec_server_problem
from harness.core.logging import get_logger
from harness.core.oidc import JwksUnavailable, OidcAccessTokenVerifier, TokenInvalid
from harness.temporal.client import PayloadEncryptionConfigError, build_data_converter
from harness.temporal.payload_codec import PayloadEncryptionError

logger = get_logger(__name__)

CODEC_PATH_PREFIX = "/api/v1/codec"
AUDIT_EVENT = "harness.codec_server.audit"
DEV_PRINCIPAL = "anonymous-dev"
_ALLOWED_HEADERS = ("Authorization", "Content-Type", "X-Namespace")
_ALLOWED_METHODS = "POST, OPTIONS"
_PREFLIGHT_MAX_AGE = "600"


class CodecServerConfigError(RuntimeError):
    """The codec server is enabled but cannot run safely as configured."""


def assert_codec_server_config(settings: Settings) -> None:
    """Re-check the start-up rule (``Settings`` validates it too; settings can be mutated)."""
    problem = codec_server_problem(settings)
    if problem is not None:
        raise CodecServerConfigError(f"refusing to start: {problem}")


# ── the process codec ─────────────────────────────────────────────────────────


def resolve_payload_codec(settings: Settings) -> PayloadCodec | None:
    """The codec on THE harness data converter (one per process), or ``None`` when off."""
    return build_data_converter(settings).payload_codec


def get_payload_codec(request: Request) -> PayloadCodec | None:
    try:
        return resolve_payload_codec(request.app.state.settings)
    except PayloadEncryptionConfigError as exc:
        logger.warning("harness.codec_server.codec_unconfigured", error=str(exc))
        return None


# ── rate limit ────────────────────────────────────────────────────────────────


class TokenBucketLimiter:
    """Per-key token bucket, in-process. ``per_minute == 0`` disables it.

    Keys are bounded (LRU, ``max_keys``); an evicted key simply starts a fresh, full bucket.
    """

    def __init__(
        self,
        per_minute: int,
        burst: int,
        *,
        max_keys: int = 10_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._rate = per_minute / 60.0
        self._burst = float(max(burst, 1))
        self._max_keys = max_keys
        self._clock = clock
        self._lock = threading.Lock()
        self._buckets: OrderedDict[str, tuple[float, float]] = OrderedDict()

    def acquire(self, key: str) -> float:
        """Take one token: ``0`` if allowed, else the seconds until the next token."""
        if self._rate <= 0:
            return 0.0
        now = self._clock()
        with self._lock:
            tokens, last = self._buckets.pop(key, (self._burst, now))
            tokens = min(self._burst, tokens + (now - last) * self._rate)
            if tokens >= 1:
                tokens -= 1
                wait = 0.0
            else:
                wait = (1 - tokens) / self._rate
            self._buckets[key] = (tokens, now)
            while len(self._buckets) > self._max_keys:
                self._buckets.popitem(last=False)
        return wait


# ── state ─────────────────────────────────────────────────────────────────────


@dataclass
class CodecServerState:
    origins: frozenset[str]
    namespaces: frozenset[str]
    verifier: OidcAccessTokenVerifier | None  # None ⇔ dev unauthenticated mode
    role_claim: str
    required_role: str
    limiter: TokenBucketLimiter
    max_payloads: int
    max_body_bytes: int


def _build_state(settings: Settings) -> CodecServerState:
    cfg = settings.codec_server
    verifier = None
    if not cfg.allow_unauthenticated:
        verifier = OidcAccessTokenVerifier(
            issuer=cfg.oidc_issuer,
            audience=cfg.oidc_audience,
            jwks_url=cfg.oidc_jwks_url,
            algorithms=cfg.oidc_algorithms,
            leeway_s=cfg.oidc_leeway_s,
            jwks_cache_ttl_s=cfg.jwks_cache_ttl_s,
            jwks_min_refresh_interval_s=cfg.jwks_min_refresh_interval_s,
            jwks_timeout_s=cfg.jwks_timeout_s,
        )
    return CodecServerState(
        origins=frozenset(cfg.allowed_origins),
        namespaces=frozenset(cfg.namespaces or [settings.temporal.namespace]),
        verifier=verifier,
        role_claim=cfg.role_claim,
        required_role=cfg.required_role,
        limiter=TokenBucketLimiter(cfg.rate_limit_per_minute, cfg.rate_limit_burst),
        max_payloads=cfg.max_payloads,
        max_body_bytes=cfg.max_body_bytes,
    )


def _claim(claims: dict[str, Any], path: str) -> Any:
    if path in claims:  # a claim NAME may itself contain dots (namespaced claim URIs)
        return claims[path]
    value: Any = claims
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return value


def _has_role(claims: dict[str, Any], path: str, role: str) -> bool:
    value = _claim(claims, path)
    if isinstance(value, str):
        return value == role
    if isinstance(value, list):
        return role in value
    return False


# ── CORS (codec paths only) ───────────────────────────────────────────────────


class CodecCorsMiddleware:
    """Owns CORS for ``/api/v1/codec/*``: answers preflight, and on every codec response
    replaces whatever ``Access-Control-*`` headers an inner layer set with its own decision.

    Added last in ``create_app`` so it is the OUTERMOST middleware: the service-wide
    ``CORSMiddleware`` never answers a codec preflight, and its allow-list never leaks onto a
    codec response. Non-codec paths pass through untouched.
    """

    def __init__(self, app: ASGIApp, origins: frozenset[str]) -> None:
        self.app = app
        self.origins = origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http" or not (
            path == CODEC_PATH_PREFIX or path.startswith(CODEC_PATH_PREFIX + "/")
        ):
            await self.app(scope, receive, send)
            return
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        origin = headers.get("origin")
        allowed = origin is not None and origin in self.origins

        if scope["method"] == "OPTIONS" and "access-control-request-method" in headers:
            await self._preflight(headers, origin, allowed, scope, receive, send)
            return

        async def _send(message: Message) -> None:
            if message["type"] == "http.response.start":
                raw = [
                    (k, v)
                    for k, v in message.get("headers", [])
                    if not k.lower().startswith(b"access-control-")
                ]
                raw.append((b"vary", b"Origin"))
                if allowed and origin is not None:
                    raw.append((b"access-control-allow-origin", origin.encode("latin-1")))
                    raw.append((b"access-control-allow-credentials", b"true"))
                message = {**message, "headers": raw}
            await send(message)

        await self.app(scope, receive, _send)

    async def _preflight(
        self,
        headers: dict[str, str],
        origin: str | None,
        allowed: bool,
        scope: Scope,
        receive: Receive,
        send: Send,
    ) -> None:
        method = headers.get("access-control-request-method", "").strip().upper()
        requested = {
            h.strip().lower()
            for h in headers.get("access-control-request-headers", "").split(",")
            if h.strip()
        }
        permitted = {h.lower() for h in _ALLOWED_HEADERS}
        if not allowed or origin is None or method != "POST" or not requested <= permitted:
            response: Response = Response(
                "CORS preflight refused", status_code=403, headers={"Vary": "Origin"}
            )
        else:
            response = Response(
                status_code=204,
                headers={
                    "Access-Control-Allow-Origin": origin,
                    "Access-Control-Allow-Credentials": "true",
                    "Access-Control-Allow-Methods": _ALLOWED_METHODS,
                    "Access-Control-Allow-Headers": ", ".join(_ALLOWED_HEADERS),
                    "Access-Control-Max-Age": _PREFLIGHT_MAX_AGE,
                    "Vary": "Origin",
                },
            )
        await response(scope, receive, send)


# ── handlers ──────────────────────────────────────────────────────────────────

router = APIRouter(prefix=CODEC_PATH_PREFIX, tags=["codec"])


class _Refused(Exception):
    def __init__(
        self, status: int, outcome: str, detail: str, headers: dict[str, str] | None = None
    ) -> None:
        self.status = status
        self.outcome = outcome
        self.detail = detail
        self.headers = headers or {}


async def _read_body(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise _Refused(413, "too_large", "request body too large")
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise _Refused(413, "too_large", "request body too large")
        chunks.append(chunk)
    return b"".join(chunks)


async def _authenticate(request: Request, state: CodecServerState) -> str:
    if state.verifier is None:
        return DEV_PRINCIPAL
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise _Refused(
            401, "unauthenticated", "bearer token required", {"WWW-Authenticate": "Bearer"}
        )
    try:
        claims = await state.verifier.verify(token.strip())
    except TokenInvalid:
        raise _Refused(
            401,
            "unauthenticated",
            "invalid bearer token",
            {"WWW-Authenticate": 'Bearer error="invalid_token"'},
        ) from None
    except JwksUnavailable:
        raise _Refused(503, "idp_unavailable", "identity provider keys unavailable") from None
    principal = str(claims["sub"])
    request.state.codec_principal = principal
    if not _has_role(claims, state.role_claim, state.required_role):
        raise _Refused(403, "forbidden", "platform administrator role required")
    return principal


async def _handle(op: str, request: Request, codec: PayloadCodec | None) -> Response:
    state: CodecServerState = request.app.state.codec_server
    origin = request.headers.get("origin")
    namespace = request.headers.get("x-namespace")
    audit: dict[str, Any] = {
        "operation": op,
        "namespace": namespace,
        "origin": origin,
        "auth": "oidc" if state.verifier is not None else "none",
        "principal": None,
        "payload_count": None,
    }
    try:
        if origin is not None and origin not in state.origins:
            raise _Refused(403, "origin_refused", "origin not allowed")
        if origin is None and state.verifier is None:
            raise _Refused(403, "origin_refused", "origin required")
        try:
            audit["principal"] = await _authenticate(request, state)
        except _Refused:
            audit["principal"] = getattr(request.state, "codec_principal", None)
            raise
        if namespace not in state.namespaces:
            raise _Refused(403, "namespace_refused", "namespace not allowed")
        wait = state.limiter.acquire(audit["principal"])
        if wait > 0:
            raise _Refused(
                429, "rate_limited", "rate limit exceeded", {"Retry-After": str(math.ceil(wait))}
            )
        if codec is None:
            raise _Refused(503, "codec_unavailable", "payload encryption is not configured")
        raw = await _read_body(request, state.max_body_bytes)
        try:
            payloads = json_format.Parse(raw or b"{}", Payloads()).payloads
        except (json_format.ParseError, ValueError, TypeError):
            raise _Refused(400, "bad_request", "body is not a Temporal Payloads JSON") from None
        audit["payload_count"] = len(payloads)
        if len(payloads) > state.max_payloads:
            raise _Refused(413, "too_many_payloads", "too many payloads")
        try:
            out = await (codec.decode(payloads) if op == "decode" else codec.encode(payloads))
        except PayloadEncryptionError:
            raise _Refused(422, "codec_error", "payloads could not be processed") from None
    except _Refused as refused:
        logger.warning(AUDIT_EVENT, outcome=refused.outcome, status_code=refused.status, **audit)
        return JSONResponse(
            {"detail": refused.detail}, status_code=refused.status, headers=refused.headers
        )
    except Exception as exc:
        logger.error(
            AUDIT_EVENT, outcome="error", status_code=500, error_type=type(exc).__name__, **audit
        )
        raise

    logger.info(AUDIT_EVENT, outcome="ok", status_code=200, **audit)
    body = json_format.MessageToDict(Payloads(payloads=out))
    return JSONResponse(
        {"payloads": body.get("payloads", [])}, headers={"Cache-Control": "no-store"}
    )


@router.post("/decode", summary="Temporal codec server — decrypt payloads for the Temporal UI")
async def decode(
    request: Request, codec: PayloadCodec | None = Depends(get_payload_codec)
) -> Response:
    return await _handle("decode", request, codec)


@router.post("/encode", summary="Temporal codec server — encrypt payloads for the Temporal UI")
async def encode(
    request: Request, codec: PayloadCodec | None = Depends(get_payload_codec)
) -> Response:
    return await _handle("encode", request, codec)


def install_codec_server(app: FastAPI, settings: Settings) -> None:
    """Mount the codec server when enabled. Call LAST in ``create_app`` (CORS must be outermost)."""
    if not settings.codec_server.enabled:
        return
    assert_codec_server_config(settings)
    state = _build_state(settings)
    app.state.codec_server = state
    app.include_router(router)
    app.add_middleware(CodecCorsMiddleware, origins=state.origins)
    if state.verifier is None:
        logger.warning(
            "harness.codec_server.unauthenticated_mode",
            environment=settings.environment,
            detail=(
                "the Temporal codec server decrypts payloads WITHOUT authentication "
                "(HARNESS_CODEC_SERVER_ALLOW_UNAUTHENTICATED) — local development only"
            ),
            allowed_origins=sorted(state.origins),
            namespaces=sorted(state.namespaces),
        )
    else:
        logger.info(
            "harness.codec_server.enabled",
            issuer=settings.codec_server.oidc_issuer,
            allowed_origins=sorted(state.origins),
            namespaces=sorted(state.namespaces),
        )
