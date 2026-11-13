"""Request context and access logging, in pure ASGI (TASK-987 R-4).

**Never ``BaseHTTPMiddleware``.** The Starlette shim runs every request inside
its own anyio task group with two memory object streams; three stacked layers of
it were measured at ~2.2 ms of CPU per request — about 30% of the whole
per-request budget on a service running at 96-98% of one core
(``apps/text/src/text/api/middleware/request_id.py``). Neither middleware here
needs a task group, a ``Request`` or a ``Response``: one reads a header and sets
a header, the other reads the response status.

Starlette is a typing-only import. Header parsing is done against the raw ASGI
scope so this module imports in a worker process with no web framework
installed.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Iterable
from typing import TYPE_CHECKING

from hope_obs.logging import bind_request_context, clear_request_context, get_logger
from hope_obs.propagation import valid_request_id

if TYPE_CHECKING:  # pragma: no cover - typing only; never imported at runtime
    from starlette.types import ASGIApp, Message, Receive, Scope, Send

REQUEST_ID_HEADER = b"x-request-id"
TENANT_ID_HEADER = b"x-tenant-id"

#: Final path segments of probe and scrape endpoints (TASK-985 M-44, TASK-1180
#: N-1). Matched on the LAST segment, under ANY prefix: the fleet serves
#: ``/health/ready``, ``/api/v1/health/ready``, ``/ready`` and guardrail's
#: ``/api/health/ready`` — the last alone was 58% of guardrail's lines on dev,
#: because the old list was exact-match and nobody had added that spelling. A
#: segment rule cannot miss the next spelling the way a path list did. A
#: constant, not config: it is a routing fact that never varies by tenant or
#: deployment.
PROBE_PATH_SEGMENTS: frozenset[str] = frozenset(
    {"health", "healthz", "live", "livez", "ready", "readyz", "metrics"}
)

#: Path suffixes of the gateway's control-plane polls (TASK-1180 OD-14, owner
#: 2026-11-13), matched under ANY prefix (stt serves them under ``/api/v1``). A
#: SUCCESSFUL poll writes no access line: on dev ``/internal/residency`` alone was
#: ~360 lines/h on each of stt, nlp and tts, and HTTP metrics already count them.
#: A poll that fails (4xx/5xx) is still logged. A constant for the same reason as
#: the probe list: it is a routing fact of the fleet, not a setting.
CONTROL_PLANE_POLL_SUFFIXES: tuple[str, ...] = (
    "/internal/residency",
    "/internal/models/resolvable",
    "/providers/probe",
    "/guardrail/policy-version",
)

#: Longest ``tenantId`` bound from the ``X-Tenant-Id`` header (PY-14). Tenant ids
#: are UUIDs; the header is caller input, and it lands on every line.
MAX_TENANT_ID_CHARS = 64

#: ``route`` on an access line whose path matched no route. The raw path is never
#: logged: it can carry identifiers (contract §4.9).
UNMATCHED_ROUTE = "<unmatched>"


def is_probe_path(path: str) -> bool:
    """True for a health, liveness, readiness or metrics path, under any prefix."""
    return path.rstrip("/").rsplit("/", 1)[-1] in PROBE_PATH_SEGMENTS


def is_control_plane_poll(path: str) -> bool:
    """True for one of the gateway's control-plane poll routes, under any prefix."""
    return path.rstrip("/").endswith(CONTROL_PLANE_POLL_SUFFIXES)


def route_template(scope: Scope) -> str:
    """The matched route's template (``/items/{item_id}``), never the raw path.

    FastAPI's router stores the matched route on the scope (``scope["route"]``);
    a plain Starlette route has a ``path``. No match (a 404) is
    :data:`UNMATCHED_ROUTE`.
    """
    route = scope.get("route")
    template = getattr(route, "path_format", None) or getattr(route, "path", None)
    return template if isinstance(template, str) and template else UNMATCHED_ROUTE


def _header(scope: Scope, name: bytes) -> str | None:
    headers: Iterable[tuple[bytes, bytes]] = scope.get("headers") or []
    for key, value in headers:
        if key.lower() == name:
            return value.decode("latin-1")
    return None


class RequestContextMiddleware:
    """Bind ``requestId`` (and ``tenantId``, when sent) for one request.

    Binds for ``http`` AND ``websocket`` scopes (a socket's handshake headers
    carry the same ids). ``requestId`` is the inbound ``X-Request-ID`` when it
    matches ``[A-Za-z0-9._-]{1,64}``, else a fresh uuid4, and is echoed on the response so a caller can quote it in a bug report.

    ``tenantId`` is bound ONLY when ``X-Tenant-Id`` is present. Absent is
    absent: this middleware never invents a tenant and never defaults to one
    (``.claude/rules/00-project-context.md`` — a "default tenant" knob is the
    exact failure mode that rule exists to catch). Finding F-07 is that no
    service bound a tenant at all, so guardrail decisions the platform requires
    to be attributable were not attributable in the logs.

    The binding is cleared in ``finally``, on both the success and the exception
    path: a leaked contextvar would stamp the NEXT request handled by the same
    task with the previous request's identity.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        inbound = _header(scope, REQUEST_ID_HEADER)
        request_id = valid_request_id(inbound) or str(uuid.uuid4())
        tenant_id = (_header(scope, TENANT_ID_HEADER) or "")[:MAX_TENANT_ID_CHARS]
        raw_request_id = request_id.encode("latin-1")

        async def send_with_header(message: Message) -> None:
            if message["type"] == "http.response.start":
                # A NEW list, never an in-place append: the same `headers` list
                # can be reused by a response object across sends, and mutating
                # it would accumulate one duplicate header per send.
                message = {
                    **message,
                    "headers": [
                        *(
                            (key, value)
                            for key, value in message.get("headers", [])
                            if key.lower() != REQUEST_ID_HEADER
                        ),
                        (REQUEST_ID_HEADER, raw_request_id),
                    ],
                }
            await send(message)

        context: dict[str, str] = {"requestId": request_id}
        if tenant_id:
            context["tenantId"] = tenant_id

        bind_request_context(**context)
        try:
            # A websocket has no `http.response.start`; the handshake ids stay
            # bound for the life of the connection and nothing is echoed.
            await self.app(scope, receive, send_with_header)
        finally:
            clear_request_context()


class AccessLogMiddleware:
    """One ``http.request`` line per request, written at completion (contract §4.2).

    Fields: ``method``, ``route`` (the template, never the raw path),
    ``statusCode``, ``durationMs`` (until the response finished — for SSE, the
    whole stream) and ``ttfbMs`` (until the response started, the latency the
    old ``request.complete`` line measured). Level ``info`` below 500, ``warn``
    at 500 and above. There is no "request started" line.

    An exception escaping the app is recorded as ``statusCode: 500`` with its
    ``errorType`` and no stack: the terminal handler (uvicorn's ASGI error log,
    now bridged into the same JSON chain) logs the error itself, once.

    Probe and scrape paths (:func:`is_probe_path`) are not logged at all; a
    broken probe shows as an unready pod and in metrics. A control-plane poll
    (:func:`is_control_plane_poll`) is logged only when it fails (status ≥ 400).

    Install it INSIDE ``RequestContextMiddleware`` so its line already carries
    ``requestId`` and ``tenantId``.
    """

    def __init__(self, app: ASGIApp, logger_name: str = "access") -> None:
        self.app = app
        self.logger_name = logger_name

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or is_probe_path(scope["path"]):
            await self.app(scope, receive, send)
            return

        started = time.monotonic()
        status_code: int | None = None
        ttfb_ms: float | None = None
        error_type: str | None = None

        def elapsed_ms() -> float:
            return round((time.monotonic() - started) * 1000, 2)

        async def send_and_time(message: Message) -> None:
            nonlocal status_code, ttfb_ms
            if message["type"] == "http.response.start":
                status_code = message["status"]
                ttfb_ms = elapsed_ms()
            await send(message)

        try:
            await self.app(scope, receive, send_and_time)
        except Exception as exc:
            # Never `str(exc)`: a handler that formatted clinical content into
            # its message would put PHI on the line. The type is always safe.
            error_type = type(exc).__name__
            raise
        finally:
            status = status_code if status_code is not None else 500
            # A successful control-plane poll writes nothing (OD-14). No `return` here: a
            # `finally` that returns would swallow an exception raised after a 2xx start.
            quiet = status < 400 and error_type is None and is_control_plane_poll(scope["path"])
            if not quiet:
                fields: dict[str, object] = {
                    "method": scope["method"],
                    "route": route_template(scope),
                    "statusCode": status,
                    "durationMs": elapsed_ms(),
                }
                if ttfb_ms is not None:
                    fields["ttfbMs"] = ttfb_ms
                if error_type is not None:
                    fields["errorType"] = error_type
                logger = get_logger(self.logger_name)
                if status >= 500:
                    logger.warning("http.request", **fields)
                else:
                    logger.info("http.request", **fields)
