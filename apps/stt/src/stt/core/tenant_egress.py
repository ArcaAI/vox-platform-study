"""The egress guard for calls to a TENANT-authored endpoint (TASK-1150, C-4).

A tenant admin chooses the ``baseUrl`` of its own connection, so the URL is attacker-
influenced input: unguarded, a connection pointed at ``http://169.254.169.254/`` turns this
service into an SSRF proxy. The guard lives in ``hope_runtime_models`` (``evaluate_egress``,
``make_guarded_transport``); this module is how ``stt`` applies it.

**When it applies** — every entry whose ``funding`` is not ``'platform'`` (an unstamped entry
is the tenant's): every tenant row, a cloud vendor's included. A platform-funded row (a SYSTEM connection) is in-cluster and keeps the
plain client (AC-4). That holds for ``openai-compatible`` too since TASK-1166, where a SYSTEM
connection may hold it: its client is plain but keeps the header allow-list
(:func:`platform_async_client`).

**What it does**

* HTTP — a client over :func:`make_guarded_transport`: ``public_only`` is re-evaluated on
  EVERY request, the validated address is the one dialled (no DNS-rebinding window), a
  redirect is refused, and ``trust_env`` is off. The last matters: an ``HTTPS_PROXY`` in the
  environment builds a mount that wins over the client's ``transport=``, which would route
  around the guard entirely.
* WebSocket — :func:`websocket_connect_kwargs` runs the same verdict BEFORE the dial and
  returns the kwargs that pin it: ``host=<validated address>`` (TLS and SNI still name the
  URL's host), ``proxy=None`` (``websockets`` otherwise honours ``HTTPS_PROXY``), and a
  connection class that refuses a redirect: ``websockets`` follows one on its own, and an
  IP-literal URL has no ``host`` override that would make it refuse a cross-origin one.

A refusal is a :class:`CloudASRTranscriptionError` that names the host and the reason — never
the URL, which can carry a token in its path or query.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import Any
from urllib.parse import urlsplit

import httpx
import structlog
from hope_runtime_models.egress import (
    MODE_PUBLIC_ONLY,
    EgressBlocked,
    EgressDecision,
    default_resolver,
    evaluate_egress,
)
from hope_runtime_models.egress_transport import make_guarded_transport

from stt.core.exceptions import CloudASRTranscriptionError
from stt.core.metrics import STT_CLOUD_ASR_ERRORS_TOTAL

logger = structlog.get_logger(__name__)

#: The ``funding`` an entry carries when the TENANT's own connection supplied it.
TENANT_FUNDING = "tenant"
#: The only ``funding`` that is in-cluster and exempt from the guard (AC-4).
PLATFORM_FUNDING = "platform"
#: Keys on ``CloudRestConfig.extra`` (and on the Foundry connection dict).
FUNDING_KEY = "funding"
PRIVATE_HOSTS_KEY = "egress_allowed_private_hosts"

#: A transcription answer is a few KB of JSON; a hostile server cannot make us buffer more.
MAX_RESPONSE_BYTES = 4 * 1024 * 1024

#: The only request headers a tenant endpoint sees from the ``openai-compatible`` engine.
#: An allow-list rather than a deny-list, because the headers that must NOT leak
#: (``X-Service-Token``, ``X-Tenant-Id``, ``X-Request-Id``, a W3C ``traceparent`` injected
#: by httpx instrumentation) are exactly the ones someone adds next.
WIRE_HEADER_ALLOW_LIST = frozenset(
    {
        "host",
        "authorization",
        "content-type",
        "content-length",
        "accept",
        "accept-encoding",
        "connection",
        "user-agent",
    }
)


def egress_extra(entry: Mapping[str, Any] | None) -> dict[str, Any]:
    """The guard-relevant fields of a ``provider_overrides`` entry, for a config's ``extra``."""
    if not entry:
        return {}
    return {
        FUNDING_KEY: entry.get(FUNDING_KEY),
        PRIVATE_HOSTS_KEY: private_hosts(entry),
    }


def private_hosts(source: Mapping[str, Any] | None) -> tuple[str, ...]:
    """The tenant's ``egress_allowed_private_hosts``, split and cleaned.

    On the wire it is ONE comma-separated string (every service's entry is
    ``dict[str, str]``); commas and whitespace both separate. A list is accepted too, so a
    caller that already split it is not broken. Anything else yields no hosts.
    """
    raw = source.get(PRIVATE_HOSTS_KEY) if source else None
    if isinstance(raw, str):
        return tuple(h for h in re.split(r"[,\s]+", raw) if h)
    if isinstance(raw, (list, tuple)):
        return tuple(h.strip() for h in raw if isinstance(h, str) and h.strip())
    return ()


def is_guarded(source: Mapping[str, Any] | None) -> bool:
    """Whether calls described by ``source`` go to a tenant-authored endpoint.

    Only ``funding == 'platform'`` skips the guard. An entry with no stamp, or an unknown
    one, is the tenant's — the same fail-safe as `apps/text`. ``source`` is the dict a
    loader built with :func:`egress_extra`, which always carries the ``funding`` key; a
    config with none (hand-built, never a loader's) has no entry to judge and is unguarded.
    """
    return bool(source) and FUNDING_KEY in source and source[FUNDING_KEY] != PLATFORM_FUNDING  # type: ignore[operator,index]


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------


class _WireHeaderAllowList(httpx.AsyncBaseTransport):
    """Drops every request header that is not on :data:`WIRE_HEADER_ALLOW_LIST`.

    Sits OUTSIDE the guard, closest to the client, so it also removes headers that
    instrumentation attached after the client built the request.
    """

    def __init__(self, inner: httpx.AsyncBaseTransport) -> None:
        self._inner = inner

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        for name in {key.lower() for key in request.headers}:
            if name not in WIRE_HEADER_ALLOW_LIST:
                del request.headers[name]
        return await self._inner.handle_async_request(request)

    async def aclose(self) -> None:
        await self._inner.aclose()


def _log_blocked(provider: str, decision: EgressDecision) -> None:
    # The host and the reason, never the URL: an endpoint URL can carry a token in its query.
    logger.warning(
        "stt.egress.blocked", provider=provider, host=decision.host, reason=decision.reason
    )


def guarded_async_client(
    *,
    timeout_s: float,
    allowed_private_hosts: Sequence[str] = (),
    limits: httpx.Limits | None = None,
    provider: str = "tenant",
    wire_header_allow_list: bool = False,
) -> httpx.AsyncClient:
    """An ``httpx.AsyncClient`` that can only reach a validated, public (or allow-listed) host."""
    extra: dict[str, Any] = {}
    if limits is not None:
        # The pool bound lives on the INNER transport: a client's own `limits` only size the
        # default transport it builds, which a guarded client does not use.
        extra["inner_factory"] = lambda: httpx.AsyncHTTPTransport(limits=limits)
    transport: httpx.AsyncBaseTransport = make_guarded_transport(
        "httpx",
        tuple(allowed_private_hosts),
        max_response_bytes=MAX_RESPONSE_BYTES,
        on_blocked=lambda decision: _log_blocked(provider, decision),
        **extra,
    )
    if wire_header_allow_list:
        transport = _WireHeaderAllowList(transport)
    return httpx.AsyncClient(
        transport=transport,
        timeout=timeout_s,
        follow_redirects=False,
        trust_env=False,
    )


def platform_async_client(*, timeout_s: float, limits: httpx.Limits) -> httpx.AsyncClient:
    """The client for a SYSTEM ``openai-compatible`` connection (TASK-1166).

    Platform-operated, so it may sit on a private in-cluster address and is not guarded (the same
    exemption every platform-funded row has). It is still a server outside this service, so it
    gets the guarded client's other protections: the header allow-list, no redirects and no
    environment proxies.
    """
    return httpx.AsyncClient(
        transport=_WireHeaderAllowList(httpx.AsyncHTTPTransport(limits=limits)),
        timeout=timeout_s,
        follow_redirects=False,
        trust_env=False,
    )


def cloud_http_client(source: Mapping[str, Any] | None, timeout_s: float) -> httpx.AsyncClient:
    """The client for a cloud REST call: guarded for a tenant row, plain for a platform one."""
    if is_guarded(source):
        return guarded_async_client(
            timeout_s=timeout_s, allowed_private_hosts=private_hosts(source)
        )
    return httpx.AsyncClient(timeout=timeout_s)


def error_detail(source: Mapping[str, Any] | None, body: str) -> str:
    """What a failed call may say about the answer. A tenant endpoint's body can echo the request,
    which may be PHI, so a tenant row keeps only the status the caller already reports."""
    return "" if is_guarded(source) else body[:500]


def _blocked_in_chain(exc: BaseException) -> EgressBlocked | None:
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, EgressBlocked):
            return current
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return None


def refusal(provider: str, blocked: EgressBlocked) -> CloudASRTranscriptionError:
    """The typed error for a refused endpoint: host and reason only, counted like any transport."""
    STT_CLOUD_ASR_ERRORS_TOTAL.labels(provider=provider, **{"class": "transcription"}).inc()
    return CloudASRTranscriptionError(
        f"{provider} endpoint refused by the egress policy "
        f"(host={blocked.host or 'unknown'}, reason={blocked.reason})"
    )


@contextmanager
def egress_refusals(provider: str) -> Iterator[None]:
    """Around a guarded call: an :class:`EgressBlocked` (however wrapped) becomes the typed error."""
    try:
        yield
    except CloudASRTranscriptionError:
        raise
    except Exception as exc:
        blocked = _blocked_in_chain(exc)
        if blocked is None:
            raise
        raise refusal(provider, blocked) from None


# ---------------------------------------------------------------------------
# WebSocket
# ---------------------------------------------------------------------------


def _no_redirect_connection(provider: str, host: str | None) -> type[Any]:
    """A ``websockets`` connection whose handshake refuses a redirect instead of raising the
    error ``connect`` would follow. The verdict was on THIS URL; a redirect has none."""
    from websockets.asyncio.client import ClientConnection
    from websockets.exceptions import InvalidStatus

    class _NoRedirect(ClientConnection):
        async def handshake(self, *args: Any, **kwargs: Any) -> None:
            try:
                await super().handshake(*args, **kwargs)
            except InvalidStatus as exc:
                if 300 <= exc.response.status_code < 400:
                    STT_CLOUD_ASR_ERRORS_TOTAL.labels(
                        provider=provider, **{"class": "transcription"}
                    ).inc()
                    raise CloudASRTranscriptionError(
                        f"{provider} endpoint refused by the egress policy "
                        f"(host={host or 'unknown'}, reason=redirect)"
                    ) from None
                raise

    return _NoRedirect


async def websocket_connect_kwargs(
    url: str,
    source: Mapping[str, Any] | None,
    *,
    provider: str,
    resolver: Callable[[str], Sequence[str]] | None = None,
) -> dict[str, Any]:
    """Judge ``url`` and return the ``websockets.connect`` kwargs that pin the verdict.

    ``{}`` for a platform row. For a tenant row: raises the typed refusal when the host is
    not allowed; otherwise ``host`` (the validated address), ``proxy=None`` and
    ``create_connection`` (redirects refused).
    """
    if not is_guarded(source):
        return {}
    # The guard speaks http(s); a socket URL is judged as the web URL it upgrades from.
    lowered = url.lower()
    if lowered.startswith("wss://"):
        judged = "https://" + url[len("wss://") :]
    elif lowered.startswith("ws://"):
        judged = "http://" + url[len("ws://") :]
    else:
        judged = url
    # `evaluate_egress` calls `getaddrinfo`, which blocks — keep it off the loop.
    decision = await asyncio.to_thread(
        evaluate_egress,
        judged,
        None,
        resolver or default_resolver,
        MODE_PUBLIC_ONLY,
        private_hosts(source),
    )
    if not decision.allowed:
        _log_blocked(provider, decision)
        raise refusal(provider, EgressBlocked(decision))
    # Pinning is only meaningful for a wss/ws URL naming a host; an IP literal is its own pin.
    host = urlsplit(url).hostname
    kwargs: dict[str, Any] = {
        "proxy": None,
        "create_connection": _no_redirect_connection(provider, host),
    }
    if decision.pinned and host and host != decision.pinned[0]:
        kwargs["host"] = decision.pinned[0]
    return kwargs
