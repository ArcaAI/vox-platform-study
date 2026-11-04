"""The async transports that PIN a validated egress target, for both HTTP client libraries.

WHY A TRANSPORT AND NOT A ONE-OFF CHECK. Validating a URL and then handing the name to
the socket layer is the classic DNS-rebinding TOCTOU: the attacker's resolver answers the
first lookup with a public address and the second — the one the kernel actually dials —
with 169.254.169.254. The only way to close it is to make the address we validated and
the address we connect to the same value, decided once. That is what these transports do,
and doing it at the TRANSPORT layer buys two more properties for free:

* EVERY request is checked, not just the first. A long-lived client issues further requests
  against the same base URL; each one passes through here.
* A redirect hop, if one were ever followed, is re-validated as a new target.

TWO FLAVOURS.

* :func:`pinned_transport_class` — the MCP transport (``allow_list`` mode, one inner transport,
  built per call). Its client sets ``follow_redirects=False``, so a 302 comes back as a 302.
* :func:`make_guarded_transport` — for tenant model endpoints (``public_only`` mode), and safe to
  share across tenants because it differs in the two ways sharing demands:

  - ONE INNER POOL PER HOSTNAME. A pooled connection is keyed by the address it dialled, so two
    names behind one address (any CDN) would reuse a TLS session whose certificate was only ever
    checked for the first name.
  - A REDIRECT IS REFUSED HERE, as :class:`EgressBlocked`, whatever the client was told. A client
    can be told to follow per request (both vendor SDKs have that option), so this answer must
    not depend on how the client was built.
  - NO TRACE CONTEXT LEAVES. OpenTelemetry wraps ``httpx.AsyncHTTPTransport`` itself, so it adds
    ``traceparent`` below anything a client stacks; the only place to stop it is the dial.

IMPORT COST. This package is dependency-free by design and imported by every Python service, so
this module imports NEITHER library. Each is imported when a transport for it is first asked for,
which also keeps harness's ``httpx2`` (an optional extra) out of a base install.
"""

from __future__ import annotations

import asyncio
import contextlib
import importlib
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable, Sequence
from functools import cache
from typing import Any

from hope_runtime_models.egress import (
    MODE_PUBLIC_ONLY,
    EgressBlocked,
    EgressDecision,
    HostResolver,
    default_resolver,
    evaluate_egress,
)

#: Bytes read from one MCP response before the transport gives up. Bounds the blast
#: radius of a hostile or compromised server: the activity's ``max_result_bytes`` cap
#: only applies AFTER the whole body is in memory, which is too late to stop an OOM.
DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024

#: Hostnames one guarded transport keeps a connection pool for. A resource-safety bound: one
#: pool per name would otherwise grow with every endpoint a tenant ever typed. An evicted pool
#: is dropped rather than closed, because a request may still be streaming through it.
DEFAULT_MAX_HOST_POOLS = 256

#: ``EgressDecision.reason`` for a refused redirect. Python-only: it is decided from a response,
#: so it is not part of the URL verdict the shared vectors pin.
REASON_REDIRECT_NOT_ALLOWED = "redirect_not_allowed"

FAMILIES = ("httpx", "httpx2")

BlockedHook = Callable[[EgressDecision], None]


class ResponseTooLarge(Exception):
    """A server sent more than ``max_response_bytes``; the stream was abandoned."""


def _no_http_tracing() -> contextlib.AbstractContextManager[Any]:
    """A context where the httpx instrumentation neither injects a header nor opens a span.

    The package declares no OpenTelemetry dependency: where the library is absent, so is the
    instrumentation this suppresses.
    """
    try:
        from opentelemetry.instrumentation.utils import suppress_http_instrumentation
    except ImportError:
        return contextlib.nullcontext()
    return suppress_http_instrumentation()


def _library(family: str) -> Any:
    if family not in FAMILIES:
        raise ValueError(f"Unknown HTTP client family {family!r}; expected one of {FAMILIES}")
    return importlib.import_module(family)


@cache
def _capped_stream_class(family: str) -> Any:
    """The size-capping body wrapper, as a subclass of THAT library's ``AsyncByteStream``.

    Per library because the client asserts the response stream is one of ITS OWN base class.
    """
    lib = _library(family)

    class _CappedByteStream(lib.AsyncByteStream):  # type: ignore[name-defined,misc]
        """Wraps a response stream and refuses to yield past ``max_bytes``."""

        def __init__(self, inner: Any, max_bytes: int, label: str) -> None:
            self._inner = inner
            self._max_bytes = max_bytes
            self._label = label

        async def __aiter__(self) -> AsyncIterator[bytes]:
            total = 0
            async for chunk in self._inner:
                total += len(chunk)
                if total > self._max_bytes:
                    raise ResponseTooLarge(
                        f"{self._label} exceeded {self._max_bytes} bytes; stream abandoned"
                    )
                yield chunk

        async def aclose(self) -> None:
            aclose = getattr(self._inner, "aclose", None)
            if aclose is not None:
                await aclose()

    return _CappedByteStream


def _pin(lib: Any, request: Any, address: str) -> Any:
    """``request`` aimed at a validated literal, still presenting the real host.

    Virtual hosting still routes on ``Host``. ``sni_hostname`` is what the TLS layer sends and
    verifies the certificate against, in place of the literal in the URL.
    """
    original_host = request.url.host
    pinned = lib.Request(
        method=request.method,
        url=request.url.copy_with(host=address),
        headers=request.headers,
        stream=request.stream,
        extensions={**request.extensions, "sni_hostname": original_host},
    )
    pinned.headers["Host"] = request.headers.get("Host", original_host)
    return pinned


def _capped(lib: Any, family: str, response: Any, max_bytes: int, label: str) -> Any:
    # `Response.stream` is typed as the sync|async union because one Response class serves
    # both worlds; an ASYNC transport always yields the async half. Narrowed rather than cast
    # so the impossible case fails loudly instead of silently skipping the size cap.
    stream = response.stream
    if not isinstance(stream, lib.AsyncByteStream):
        raise RuntimeError("async transport returned a synchronous response stream")
    return lib.Response(
        status_code=response.status_code,
        headers=response.headers,
        stream=_capped_stream_class(family)(stream, max_bytes, label),
        extensions=response.extensions,
    )


@cache
def _pinned_class(family: str, on_blocked: BlockedHook | None) -> Any:
    lib = _library(family)

    class PinnedEgressTransport(lib.AsyncBaseTransport):  # type: ignore[name-defined,misc]
        """Validate every request target, then dial the address that was validated."""

        def __init__(
            self,
            inner: Any,
            *,
            allowed_hosts: Sequence[str] | None,
            resolver: HostResolver | None = None,
            max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
        ) -> None:
            self._inner = inner
            self._allowed_hosts = allowed_hosts
            self._resolver = resolver or default_resolver
            self._max_response_bytes = max_response_bytes

        async def handle_async_request(self, request: Any) -> Any:
            # `evaluate_egress` calls `getaddrinfo`, which blocks — keep it off the loop.
            decision = await asyncio.to_thread(
                evaluate_egress, str(request.url), self._allowed_hosts, self._resolver
            )
            if not decision.allowed:
                if on_blocked is not None:
                    on_blocked(decision)
                raise EgressBlocked(decision)

            response = await self._inner.handle_async_request(
                _pin(lib, request, decision.pinned[0])
            )
            return _capped(lib, family, response, self._max_response_bytes, "MCP response")

        async def aclose(self) -> None:
            aclose = getattr(self._inner, "aclose", None)
            if aclose is not None:
                await aclose()

    return PinnedEgressTransport


def pinned_transport_class(family: str = "httpx2", on_blocked: BlockedHook | None = None) -> Any:
    """The MCP transport class for ``family``.

    ``on_blocked`` is called with the decision before a denial is raised. It is how a service
    logs with its own logger and event name: this package has neither.
    """
    return _pinned_class(family, on_blocked)


@cache
def _guarded_class(family: str) -> Any:
    lib = _library(family)

    class GuardedEgressTransport(lib.AsyncBaseTransport):  # type: ignore[name-defined,misc]
        """``public_only`` per request, one pool per hostname, no redirects."""

        def __init__(
            self,
            *,
            inner_factory: Callable[[], Any],
            allowed_private_hosts: Sequence[str] | None,
            resolver: HostResolver,
            max_response_bytes: int | None,
            on_blocked: BlockedHook | None,
            max_host_pools: int,
        ) -> None:
            self._inner_factory = inner_factory
            self._allowed_private_hosts = allowed_private_hosts
            self._resolver = resolver
            self._max_response_bytes = max_response_bytes
            self._on_blocked = on_blocked
            self._max_host_pools = max_host_pools
            self._pools: OrderedDict[str, Any] = OrderedDict()

        def _pool_for(self, host: str) -> Any:
            pool = self._pools.get(host)
            if pool is None:
                pool = self._inner_factory()
                self._pools[host] = pool
                while len(self._pools) > self._max_host_pools:
                    self._pools.popitem(last=False)
            else:
                self._pools.move_to_end(host)
            return pool

        def _refuse(self, decision: EgressDecision) -> EgressBlocked:
            if self._on_blocked is not None:
                self._on_blocked(decision)
            return EgressBlocked(decision)

        async def _dial(self, request: Any, decision: EgressDecision) -> Any:
            """Each validated address in turn, moving on only when the connect itself failed.

            Nothing has been sent at that point, so moving on is safe. It is also what a
            connection by hostname would have done, and a v6-first answer on a pod with no v6
            route must not become an outage.
            """
            pool = self._pool_for(decision.host)
            last = len(decision.pinned) - 1
            for index, address in enumerate(decision.pinned):
                try:
                    with _no_http_tracing():
                        return await pool.handle_async_request(_pin(lib, request, address))
                except lib.ConnectError:
                    if index == last:
                        raise
            raise AssertionError("an allowed decision always carries an address")

        async def handle_async_request(self, request: Any) -> Any:
            # `evaluate_egress` calls `getaddrinfo`, which blocks — keep it off the loop.
            decision = await asyncio.to_thread(
                evaluate_egress,
                str(request.url),
                None,
                self._resolver,
                MODE_PUBLIC_ONLY,
                self._allowed_private_hosts,
            )
            if not decision.allowed:
                raise self._refuse(decision)

            response = await self._dial(request, decision)
            if response.has_redirect_location:
                await response.aclose()
                raise self._refuse(
                    EgressDecision(
                        allowed=False,
                        host=decision.host,
                        reason=REASON_REDIRECT_NOT_ALLOWED,
                        detail=f"Host '{decision.host}' answered with a redirect, which is not "
                        "followed.",
                    )
                )
            if self._max_response_bytes is None:
                return response
            return _capped(lib, family, response, self._max_response_bytes, "Response")

        async def aclose(self) -> None:
            pools = list(self._pools.values())
            self._pools.clear()
            for pool in pools:
                await pool.aclose()

    return GuardedEgressTransport


def make_guarded_transport(
    family: str,
    allowed_private_hosts: Sequence[str] | None = None,
    resolver: HostResolver | None = None,
    *,
    inner_factory: Callable[[], Any] | None = None,
    max_response_bytes: int | None = None,
    on_blocked: BlockedHook | None = None,
    max_host_pools: int = DEFAULT_MAX_HOST_POOLS,
) -> Any:
    """An async transport for ``family`` (``'httpx'`` or ``'httpx2'``) to a tenant endpoint.

    It re-evaluates ``public_only`` per request and connects only to validated addresses, keeping
    TLS SNI and certificate checks against the hostname. A denial raises :class:`EgressBlocked`,
    and a redirect is a denial. Vendor SDKs wrap whatever a transport raises, so the caller maps
    it back from the exception's ``__cause__`` chain; never log the URL when it does.

    The first three parameters are the frozen contract. The keyword-only rest are optional:
    ``inner_factory`` builds the real transport for one hostname (so a caller can size its pool),
    ``max_response_bytes`` caps a response (no cap when ``None``), and ``on_blocked`` sees each
    denial before it is raised.
    """
    lib = _library(family)
    return _guarded_class(family)(
        inner_factory=inner_factory or lib.AsyncHTTPTransport,
        allowed_private_hosts=allowed_private_hosts,
        resolver=resolver or default_resolver,
        max_response_bytes=max_response_bytes,
        on_blocked=on_blocked,
        max_host_pools=max_host_pools,
    )
