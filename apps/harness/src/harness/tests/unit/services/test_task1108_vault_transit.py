"""TASK-1108 — the harness's Vault transit client (AppRole + datakey/decrypt), over a mock Vault.

Only the two transit paths the L2 policy grants are used: ``transit/datakey/wrapped/<key>``
and ``transit/decrypt/<key>``. A wrapped data key carries no plaintext, so minting a DEK is
datakey/wrapped followed by decrypt — the plaintext DEK only ever arrives through decrypt.
"""

from __future__ import annotations

import base64
import json
import os
from collections.abc import Callable

import httpx
import pytest

from harness.services.vault_transit import VaultTransitClient, VaultTransitError

ROLE_ID = "role-abc"
SECRET_ID = "secret-xyz-DO-NOT-LEAK"
WRAP_TOKEN = "hvs.wrap-token"


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class FakeVault:
    """Just enough Vault: AppRole login, renew-self, unwrap, datakey/wrapped, decrypt."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.dek = os.urandom(32)
        self.lease = 3600
        self.renewable = True
        self.renew_status = 200
        self.renew_lease: int | None = None
        self.token_n = 0
        self.revoked: set[str] = set()
        self.fail_next: list[int | Exception] = []
        self.unwrap_calls = 0

    def paths(self) -> list[str]:
        return [r.url.path for r in self.requests]

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail_next:
            nxt = self.fail_next.pop(0)
            if isinstance(nxt, Exception):
                raise nxt
            return httpx.Response(nxt, json={"errors": ["injected"]})
        path = request.url.path
        token = request.headers.get("X-Vault-Token", "")
        if path == "/v1/sys/wrapping/unwrap":
            self.unwrap_calls += 1
            if token != WRAP_TOKEN or self.unwrap_calls > 1:
                return httpx.Response(400, json={"errors": ["wrapping token is not valid"]})
            return httpx.Response(200, json={"data": {"secret_id": SECRET_ID}})
        if path == "/v1/auth/approle/login":
            body = json.loads(request.content)
            if body != {"role_id": ROLE_ID, "secret_id": SECRET_ID}:
                return httpx.Response(400, json={"errors": ["invalid role or secret ID"]})
            self.token_n += 1
            return httpx.Response(
                200,
                json={
                    "auth": {
                        "client_token": f"hvs.t{self.token_n}",
                        "lease_duration": self.lease,
                        "renewable": self.renewable,
                    }
                },
            )
        if not token or token in self.revoked or not token.startswith("hvs.t"):
            return httpx.Response(403, json={"errors": ["permission denied"]})
        if path == "/v1/auth/token/renew-self":
            if self.renew_status != 200:
                return httpx.Response(self.renew_status, json={"errors": ["renew failed"]})
            return httpx.Response(
                200,
                json={
                    "auth": {
                        "client_token": token,
                        "lease_duration": self.renew_lease or self.lease,
                        "renewable": True,
                    }
                },
            )
        if path == "/v1/transit/datakey/wrapped/hope-temporal":
            return httpx.Response(200, json={"data": {"ciphertext": "vault:v1:WRAPPED"}})
        if path == "/v1/transit/decrypt/hope-temporal":
            body = json.loads(request.content)
            if body.get("ciphertext") != "vault:v1:WRAPPED":
                return httpx.Response(400, json={"errors": ["invalid ciphertext"]})
            return httpx.Response(
                200, json={"data": {"plaintext": base64.b64encode(self.dek).decode()}}
            )
        return httpx.Response(404, json={"errors": []})


def _client(
    vault: FakeVault, clock: Callable[[], float] | None = None, **kw: object
) -> VaultTransitClient:
    params: dict[str, object] = {
        "addr": "http://vault.test:8200",
        "role_id": ROLE_ID,
        "secret_id": SECRET_ID,
        "backoff_s": 0.0,
        "transport": httpx.MockTransport(vault.handler),
    }
    if clock is not None:
        params["clock"] = clock
    params.update(kw)
    return VaultTransitClient(**params)  # type: ignore[arg-type]


class TestDataKey:
    @pytest.mark.asyncio
    async def test_generate_wrapped_datakey_returns_plaintext_and_wrapped(self) -> None:
        vault = FakeVault()
        dek, wrapped = await _client(vault).generate_wrapped_datakey("hope-temporal")
        assert dek == vault.dek and len(dek) == 32
        assert wrapped == "vault:v1:WRAPPED"
        assert vault.paths() == [
            "/v1/auth/approle/login",
            "/v1/transit/datakey/wrapped/hope-temporal",
            "/v1/transit/decrypt/hope-temporal",
        ]
        datakey_req = vault.requests[1]
        assert json.loads(datakey_req.content) == {"bits": 256}
        assert datakey_req.headers["X-Vault-Token"] == "hvs.t1"

    @pytest.mark.asyncio
    async def test_decrypt_datakey(self) -> None:
        vault = FakeVault()
        assert (
            await _client(vault).decrypt_datakey("hope-temporal", "vault:v1:WRAPPED") == vault.dek
        )

    @pytest.mark.asyncio
    async def test_token_is_reused(self) -> None:
        vault = FakeVault()
        client = _client(vault)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert vault.paths().count("/v1/auth/approle/login") == 1

    @pytest.mark.asyncio
    async def test_a_non_32_byte_key_is_refused(self) -> None:
        vault = FakeVault()
        vault.dek = b"short"
        with pytest.raises(VaultTransitError, match="32"):
            await _client(vault).decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")

    @pytest.mark.asyncio
    async def test_mount_and_namespace(self) -> None:
        vault = FakeVault()
        client = _client(vault, namespace="team-a")
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert all(r.headers.get("X-Vault-Namespace") == "team-a" for r in vault.requests)


class TestTokenLifecycle:
    @pytest.mark.asyncio
    async def test_renews_before_expiry(self) -> None:
        vault = FakeVault()
        clock = _Clock()
        client = _client(vault, clock)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        clock.now = 3600 - 30  # inside the renewal margin
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert "/v1/auth/token/renew-self" in vault.paths()
        assert vault.paths().count("/v1/auth/approle/login") == 1

    @pytest.mark.asyncio
    async def test_relogins_when_renewal_fails(self) -> None:
        vault = FakeVault()
        vault.renew_status = 403
        clock = _Clock()
        client = _client(vault, clock)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        clock.now = 3590
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert vault.paths().count("/v1/auth/approle/login") == 2

    @pytest.mark.asyncio
    async def test_relogins_when_renewal_hits_max_ttl(self) -> None:
        vault = FakeVault()
        vault.renew_lease = 5  # max TTL reached: renewal grants almost nothing
        clock = _Clock()
        client = _client(vault, clock)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        clock.now = 3590
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert vault.paths().count("/v1/auth/approle/login") == 2

    @pytest.mark.asyncio
    async def test_relogins_when_token_not_renewable_and_expiring(self) -> None:
        vault = FakeVault()
        vault.renewable = False
        clock = _Clock()
        client = _client(vault, clock)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        clock.now = 3590
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert "/v1/auth/token/renew-self" not in vault.paths()
        assert vault.paths().count("/v1/auth/approle/login") == 2

    @pytest.mark.asyncio
    async def test_403_on_transit_relogins_once_and_retries(self) -> None:
        vault = FakeVault()
        client = _client(vault)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        vault.revoked.add("hvs.t1")
        assert await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED") == vault.dek
        assert vault.paths().count("/v1/auth/approle/login") == 2

    @pytest.mark.asyncio
    async def test_persistent_403_raises(self) -> None:
        vault = FakeVault()
        client = _client(vault)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        vault.revoked.update({"hvs.t1", "hvs.t2", "hvs.t3"})
        with pytest.raises(VaultTransitError, match="403"):
            await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")

    @pytest.mark.asyncio
    async def test_wrapped_secret_id_is_unwrapped_once(self) -> None:
        vault = FakeVault()
        vault.renewable = False
        clock = _Clock()
        client = _client(vault, clock, secret_id="", wrapped_secret_id=WRAP_TOKEN)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        clock.now = 3590  # forces a second login: must reuse the unwrapped secret id
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert vault.unwrap_calls == 1
        assert vault.paths().count("/v1/auth/approle/login") == 2
        assert vault.requests[0].headers["X-Vault-Token"] == WRAP_TOKEN

    def test_requires_a_secret_id(self) -> None:
        with pytest.raises(ValueError):
            VaultTransitClient(addr="http://v", role_id=ROLE_ID)


class TestRetries:
    @pytest.mark.asyncio
    async def test_5xx_and_transport_errors_are_retried(self) -> None:
        vault = FakeVault()
        vault.fail_next = [503, httpx.ConnectError("refused")]
        assert (
            await _client(vault).decrypt_datakey("hope-temporal", "vault:v1:WRAPPED") == vault.dek
        )

    @pytest.mark.asyncio
    async def test_retries_are_bounded(self) -> None:
        vault = FakeVault()
        vault.fail_next = [503, 503, 503, 503]
        with pytest.raises(VaultTransitError, match="503"):
            await _client(vault, max_attempts=3).decrypt_datakey(
                "hope-temporal", "vault:v1:WRAPPED"
            )
        assert len(vault.requests) == 3

    @pytest.mark.asyncio
    async def test_unreachable_vault_raises_vault_error(self) -> None:
        vault = FakeVault()
        vault.fail_next = [httpx.ConnectError("refused")] * 3
        with pytest.raises(VaultTransitError):
            await _client(vault).generate_wrapped_datakey("hope-temporal")

    @pytest.mark.asyncio
    async def test_400_is_not_retried(self) -> None:
        vault = FakeVault()
        client = _client(vault)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        before = len(vault.requests)
        with pytest.raises(VaultTransitError, match="400"):
            await client.decrypt_datakey("hope-temporal", "vault:v1:OTHER")
        assert len(vault.requests) - before == 1


class TestNoSecretLeak:
    @pytest.mark.asyncio
    async def test_errors_and_repr_carry_no_secret(self) -> None:
        vault = FakeVault()
        vault.fail_next = [400]
        client = _client(vault)
        with pytest.raises(VaultTransitError) as info:
            await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert SECRET_ID not in str(info.value)
        assert SECRET_ID not in repr(client)
        await client.decrypt_datakey("hope-temporal", "vault:v1:WRAPPED")
        assert "hvs.t" not in repr(client)
        assert base64.b64encode(vault.dek).decode() not in repr(client)
