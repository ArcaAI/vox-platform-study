"""TASK-1150 — the guarded transport, for both HTTP client libraries.

The guard's verdict is proven by the shared vectors. What is proven here is the part a
verdict cannot do by itself: nothing connects anywhere but a validated address, every request
is judged again, a redirect is not followed, and TLS still checks the HOSTNAME.

No test here performs real DNS. The socket tests dial loopback with the address check stubbed,
because a loopback answer is exactly what the real check refuses.
"""

from __future__ import annotations

import asyncio
import inspect
import os
import ssl
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from hope_runtime_models import egress
from hope_runtime_models.egress import EgressBlocked
from hope_runtime_models.egress_transport import (
    DEFAULT_MAX_RESPONSE_BYTES,
    ResponseTooLarge,
    make_guarded_transport,
    pinned_transport_class,
)

FAMILIES = ["httpx", "httpx2"]
URL = "https://api.tenant.example.com/v1/chat/completions"
DNS = {"api.tenant.example.com": ["203.0.113.30"]}


def _resolver(hostname: str) -> list[str]:
    return list(DNS.get(hostname, []))


@pytest.fixture(params=FAMILIES)
def lib(request):
    return pytest.importorskip(request.param)


def _guarded(lib, handler, *, resolver=_resolver, **kwargs):
    """A guarded transport over a MockTransport, with the factory calls recorded."""
    built: list = []

    def factory():
        inner = lib.MockTransport(handler)
        built.append(inner)
        return inner

    transport = make_guarded_transport(
        lib.__name__, resolver=resolver, inner_factory=factory, **kwargs
    )
    return transport, built


# ── The frozen surface ───────────────────────────────────────────────────────


def test_the_frozen_parameters_come_first_and_stay_positional() -> None:
    parameters = list(inspect.signature(make_guarded_transport).parameters.values())
    assert [p.name for p in parameters[:3]] == ["family", "allowed_private_hosts", "resolver"]
    assert all(p.default is None for p in parameters[1:3])
    assert all(p.kind is inspect.Parameter.KEYWORD_ONLY for p in parameters[3:])


def test_an_unknown_family_is_refused() -> None:
    with pytest.raises(ValueError, match="family"):
        make_guarded_transport("requests")


def test_it_returns_a_transport_of_the_named_library(lib) -> None:
    transport = make_guarded_transport(lib.__name__, resolver=_resolver)
    assert isinstance(transport, lib.AsyncBaseTransport)


def test_importing_the_module_loads_neither_http_library() -> None:
    """The package is dependency-free by design and every service imports it."""
    code = (
        "import sys; import hope_runtime_models.egress_transport; "
        "sys.exit(int('httpx' in sys.modules or 'httpx2' in sys.modules))"
    )
    # This tree's source, not whatever the conda env's editable install points at.
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "src")}
    assert subprocess.run([sys.executable, "-c", code], check=False, env=env).returncode == 0  # noqa: S603


# ── Connects only to the validated address ───────────────────────────────────


async def test_it_dials_the_validated_address_and_keeps_host_and_sni(lib) -> None:
    seen: dict = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["host"] = request.headers.get("Host")
        seen["sni"] = request.extensions.get("sni_hostname")
        return lib.Response(200, content=b"ok")

    transport, _ = _guarded(lib, handler)
    async with lib.AsyncClient(transport=transport) as client:
        response = await client.post(URL, json={"a": 1}, headers={"Authorization": "Bearer k"})

    assert response.status_code == 200
    assert seen["url"] == "https://203.0.113.30/v1/chat/completions"
    assert seen["host"] == "api.tenant.example.com"
    assert seen["sni"] == "api.tenant.example.com"


async def test_a_nondefault_port_survives_the_pin(lib) -> None:
    seen: dict = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["host"] = request.headers.get("Host")
        return lib.Response(200)

    transport, _ = _guarded(lib, handler)
    async with lib.AsyncClient(transport=transport) as client:
        await client.get("https://api.tenant.example.com:8443/v1/models")

    assert seen["url"] == "https://203.0.113.30:8443/v1/models"
    assert seen["host"] == "api.tenant.example.com:8443"


async def test_a_blocked_answer_never_reaches_the_transport(lib) -> None:
    calls: list = []

    def handler(request):
        calls.append(request)
        return lib.Response(200)

    transport, _ = _guarded(lib, handler, resolver=lambda _h: ["203.0.113.30", "169.254.169.254"])
    async with lib.AsyncClient(transport=transport) as client:
        with pytest.raises(EgressBlocked) as caught:
            await client.get(URL)

    assert calls == []
    assert caught.value.reason == "blocked_address"
    assert caught.value.host == "api.tenant.example.com"


async def test_dns_that_changes_after_the_first_call_is_refused_on_the_next(lib) -> None:
    """AC-2: a name that was public when saved, and later moves, is refused before connecting."""
    answers = [["203.0.113.30"], ["10.0.0.5"]]
    calls: list = []

    def handler(request):
        calls.append(str(request.url))
        return lib.Response(200)

    transport, _ = _guarded(lib, handler, resolver=lambda _h: answers.pop(0))
    async with lib.AsyncClient(transport=transport) as client:
        await client.get(URL)
        with pytest.raises(EgressBlocked):
            await client.get(URL)

    assert calls == ["https://203.0.113.30/v1/chat/completions"]


async def test_a_dead_first_address_falls_through_to_the_next_validated_one(lib) -> None:
    calls: list = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "203.0.113.30":
            raise lib.ConnectError("refused", request=request)
        return lib.Response(200)

    transport, _ = _guarded(lib, handler, resolver=lambda _h: ["203.0.113.30", "203.0.113.31"])
    async with lib.AsyncClient(transport=transport) as client:
        response = await client.get(URL)

    assert response.status_code == 200
    assert calls == ["203.0.113.30", "203.0.113.31"]


async def test_when_every_address_is_dead_the_failure_is_the_connect_error(lib) -> None:
    def handler(request):
        raise lib.ConnectError("refused", request=request)

    transport, _ = _guarded(lib, handler, resolver=lambda _h: ["203.0.113.30", "203.0.113.31"])
    async with lib.AsyncClient(transport=transport) as client:
        with pytest.raises(lib.ConnectError):
            await client.get(URL)


# ── allowed_private_hosts ────────────────────────────────────────────────────


async def test_a_named_private_host_may_dial_rfc1918_over_http(lib) -> None:
    seen: dict = {}

    def handler(request):
        seen["url"] = str(request.url)
        return lib.Response(200)

    transport, _ = _guarded(
        lib,
        handler,
        resolver=lambda _h: ["10.20.0.5"],
        allowed_private_hosts=["gpu.corp.example.org"],
    )
    async with lib.AsyncClient(transport=transport) as client:
        await client.get("http://gpu.corp.example.org:8000/v1/models")

    assert seen["url"] == "http://10.20.0.5:8000/v1/models"


async def test_without_the_list_the_same_host_is_refused(lib) -> None:
    transport, _ = _guarded(lib, lambda _r: lib.Response(200), resolver=lambda _h: ["10.20.0.5"])
    async with lib.AsyncClient(transport=transport) as client:
        with pytest.raises(EgressBlocked) as caught:
            await client.get("https://gpu.corp.example.org/v1/models")
    assert caught.value.reason == "blocked_address"


# ── Redirects ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
async def test_a_redirect_is_not_followed_even_by_a_client_that_would(lib, status) -> None:
    """AC-3. The client here is told to follow, so a pass means the transport refused it."""
    calls: list = []

    def handler(request):
        calls.append(str(request.url))
        return lib.Response(
            status, headers={"Location": "https://api.tenant.example.com/elsewhere"}
        )

    transport, _ = _guarded(lib, handler)
    async with lib.AsyncClient(transport=transport, follow_redirects=True) as client:
        with pytest.raises(EgressBlocked) as caught:
            await client.get(URL)

    assert calls == ["https://203.0.113.30/v1/chat/completions"]
    assert caught.value.reason == "redirect_not_allowed"
    assert caught.value.host == "api.tenant.example.com"
    assert "elsewhere" not in str(caught.value)


async def test_a_refused_redirect_releases_the_response(lib) -> None:
    closed: list = []

    class Body(lib.AsyncByteStream):
        async def __aiter__(self):
            yield b""

        async def aclose(self):
            closed.append(True)

    def handler(_request):
        return lib.Response(302, headers={"Location": "/x"}, stream=Body())

    transport, _ = _guarded(lib, handler)
    async with lib.AsyncClient(transport=transport) as client:
        with pytest.raises(EgressBlocked):
            await client.get(URL)

    assert closed == [True]


async def test_a_3xx_with_no_location_is_not_a_redirect(lib) -> None:
    transport, _ = _guarded(lib, lambda _r: lib.Response(304))
    async with lib.AsyncClient(transport=transport) as client:
        assert (await client.get(URL)).status_code == 304


# ── One pool per hostname ────────────────────────────────────────────────────


async def test_two_hostnames_never_share_a_connection_pool(lib) -> None:
    """A pooled connection is keyed by the DIALLED address, so two names behind one address
    would reuse a TLS session whose certificate was only ever checked for the first."""
    transport, built = _guarded(
        lib, lambda _r: lib.Response(200), resolver=lambda _h: ["203.0.113.30"]
    )
    async with lib.AsyncClient(transport=transport) as client:
        await client.get("https://a.tenant.example.com/v1")
        await client.get("https://b.tenant.example.com/v1")
        await client.get("https://a.tenant.example.com/v1")

    assert len(built) == 2


async def test_the_pool_map_is_bounded(lib) -> None:
    transport, built = _guarded(
        lib, lambda _r: lib.Response(200), resolver=lambda _h: ["203.0.113.30"], max_host_pools=2
    )
    async with lib.AsyncClient(transport=transport) as client:
        for host in ("a", "b", "c", "a"):
            await client.get(f"https://{host}.tenant.example.com/v1")

    # `a` was evicted by `c`, so its return built a fresh pool.
    assert len(built) == 4


async def test_closing_the_transport_closes_every_pool(lib) -> None:
    transport, built = _guarded(
        lib, lambda _r: lib.Response(200), resolver=lambda _h: ["203.0.113.30"]
    )
    closed: list = []
    client = lib.AsyncClient(transport=transport)
    await client.get("https://a.tenant.example.com/v1")
    await client.get("https://b.tenant.example.com/v1")
    for inner in built:
        original = inner.aclose
        inner.aclose = lambda original=original: (closed.append(True), original())[1]
    await client.aclose()
    assert closed == [True, True]


# ── Response cap and the denial hook ─────────────────────────────────────────


async def test_the_response_cap_applies_when_asked_for(lib) -> None:
    transport, _ = _guarded(
        lib, lambda _r: lib.Response(200, content=b"x" * 5000), max_response_bytes=1024
    )
    async with lib.AsyncClient(transport=transport) as client:
        with pytest.raises(ResponseTooLarge):
            await client.get(URL)


async def test_no_cap_unless_asked_for(lib) -> None:
    body = b"x" * (DEFAULT_MAX_RESPONSE_BYTES + 1)
    transport, _ = _guarded(lib, lambda _r: lib.Response(200, content=body))
    async with lib.AsyncClient(transport=transport) as client:
        assert len((await client.get(URL)).content) == len(body)


async def test_the_hook_sees_every_denial_without_the_url(lib) -> None:
    seen: list = []
    transport, _ = _guarded(
        lib, lambda _r: lib.Response(200), resolver=lambda _h: ["10.0.0.5"], on_blocked=seen.append
    )
    async with lib.AsyncClient(transport=transport) as client:
        with pytest.raises(EgressBlocked):
            await client.get(f"{URL}?token=SUPERSECRET")

    assert [d.reason for d in seen] == ["blocked_address"]
    assert "SUPERSECRET" not in repr(seen[0])


async def test_resolution_runs_off_the_event_loop(lib) -> None:
    import threading

    loop_thread = threading.get_ident()
    resolver_thread: list = []

    def resolver(_hostname: str) -> list[str]:
        resolver_thread.append(threading.get_ident())
        return ["203.0.113.30"]

    transport, _ = _guarded(lib, lambda _r: lib.Response(200), resolver=resolver)
    async with lib.AsyncClient(transport=transport) as client:
        await client.get(URL)

    assert resolver_thread and resolver_thread[0] != loop_thread


# ── The MCP class keeps its semantics, for both libraries ────────────────────


async def test_the_pinned_class_remains_allow_list_and_lets_a_redirect_through(lib) -> None:
    """What MCP has: its client refuses redirects, and the transport only re-validates."""
    pinned = pinned_transport_class(lib.__name__)
    inner = lib.MockTransport(lambda _r: lib.Response(302, headers={"Location": "/x"}))
    transport = pinned(inner, allowed_hosts=["api.tenant.example.com"], resolver=_resolver)
    async with lib.AsyncClient(transport=transport) as client:
        assert (await client.get(URL)).status_code == 302
        with pytest.raises(EgressBlocked) as caught:
            await client.get("https://other.example.com/")
    assert caught.value.reason == "host_not_allowed"


# ── Against a real socket and a real TLS handshake ───────────────────────────


@pytest.fixture
def loopback_allowed(monkeypatch):
    """The real check refuses loopback, which is the only place a test can listen."""
    monkeypatch.setattr(egress, "is_blocked_address", lambda _address: False)


def _server_certificate(tmp_path, hostname: str):
    """A CA, and a certificate from it for ``hostname`` only."""
    x509 = pytest.importorskip("cryptography.x509")
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    def name(common: str):
        return x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, common)])

    now = datetime.now(UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca = (
        x509.CertificateBuilder()
        .subject_name(name("test-ca"))
        .issuer_name(name("test-ca"))
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(ca_key, hashes.SHA256())
    )
    key = ec.generate_private_key(ec.SECP256R1())
    cert = (
        x509.CertificateBuilder()
        .subject_name(name(hostname))
        .issuer_name(ca.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(hostname)]), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    cert_path, key_path, ca_path = tmp_path / "s.pem", tmp_path / "k.pem", tmp_path / "ca.pem"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    ca_path.write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    return cert_path, key_path, ca_path


class _TlsServer:
    """One TLS listener on loopback that records what it was asked."""

    def __init__(self, cert_path, key_path) -> None:
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(cert_path, key_path)
        self.sni: list[str | None] = []
        self.requests: list[bytes] = []
        self.context.sni_callback = lambda _sock, name, _ctx: self.sni.append(name)

    async def __aenter__(self):
        self.server = await asyncio.start_server(self._serve, "127.0.0.1", 0, ssl=self.context)
        self.port = self.server.sockets[0].getsockname()[1]
        return self

    async def __aexit__(self, *_exc):
        self.server.close()
        await self.server.wait_closed()

    async def _serve(self, reader, writer):
        try:
            self.requests.append(await reader.readuntil(b"\r\n\r\n"))
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            await writer.drain()
        except (ConnectionError, asyncio.IncompleteReadError, ssl.SSLError):
            pass
        finally:
            writer.close()


@pytest.mark.usefixtures("loopback_allowed")
async def test_a_real_tls_call_sends_sni_and_checks_the_certificate_for_the_hostname(
    lib, tmp_path
) -> None:
    hostname = "api.tenant.example.com"
    cert, key, ca = _server_certificate(tmp_path, hostname)
    verify = ssl.create_default_context(cafile=str(ca))

    transport = make_guarded_transport(
        lib.__name__,
        resolver=lambda _h: ["127.0.0.1"],
        inner_factory=lambda: lib.AsyncHTTPTransport(verify=verify),
    )
    async with _TlsServer(cert, key) as server:
        async with lib.AsyncClient(transport=transport) as client:
            response = await client.get(f"https://{hostname}:{server.port}/v1/models")

    assert response.status_code == 200
    assert response.content == b"ok"
    assert server.sni == [hostname]
    assert f"host: {hostname}:{server.port}".encode() in server.requests[0].lower()


@pytest.mark.usefixtures("loopback_allowed")
async def test_a_certificate_for_another_name_fails_the_handshake(lib, tmp_path) -> None:
    """The dial target is an IP literal, so this is what proves the name is what gets checked."""
    cert, key, ca = _server_certificate(tmp_path, "other.tenant.example.com")
    verify = ssl.create_default_context(cafile=str(ca))

    transport = make_guarded_transport(
        lib.__name__,
        resolver=lambda _h: ["127.0.0.1"],
        inner_factory=lambda: lib.AsyncHTTPTransport(verify=verify),
    )
    async with _TlsServer(cert, key) as server:
        async with lib.AsyncClient(transport=transport) as client:
            with pytest.raises(lib.ConnectError):
                await client.get(f"https://api.tenant.example.com:{server.port}/v1/models")

    assert server.requests == []
