"""Vault transit data-key client for the Temporal payload codecs (TASK-1108, TASK-1184).

Shared by every service that envelope-encrypts Temporal payloads: the harness (TASK-1108,
where it was written) and the batch-STT worker (TASK-1184 W5). Moved here unchanged so both
use ONE AppRole + transit implementation rather than two. Each service authenticates with
its OWN AppRole (``hope-harness``, ``hope-stt``), whose policy grants only the two transit
paths below on the shared key. It authenticates with AppRole and calls exactly the two
transit paths its AppRole policy grants on the ``hope-temporal`` key:

* ``POST <mount>/datakey/wrapped/<key>`` — a fresh 256-bit data key, returned WRAPPED only;
* ``POST <mount>/decrypt/<key>``         — unwrap a wrapped data key to its 32 plaintext bytes.

A wrapped data key carries no plaintext, so :meth:`generate_wrapped_datakey` is the pair
"datakey/wrapped, then decrypt": the plaintext key only ever arrives through ``decrypt``,
and the policy needs nothing beyond those two paths (plus the default policy's
``renew-self``).

Token lifecycle: one AppRole login, reused; renewed (``auth/token/renew-self``) inside a
margin before expiry; re-login when renewal fails, is not allowed, or no longer extends the
token (max TTL reached). A 403 on a transit call — a revoked token — re-logs in once and
retries. A response-wrapped secret id (production) is unwrapped ONCE, at first login; the
unwrapped secret id stays in memory for re-logins.

Failure posture: bounded retries on transport errors / 5xx / 429; everything else raises
:class:`VaultTransitError` at once. Nothing secret — the secret id, the token, a plaintext
key — is ever logged or put in an exception message or ``repr``.

One ``httpx.AsyncClient`` per call, deliberately: calls are rare (a DEK rotation every 15
minutes, an unwrap per foreign DEK), and a pooled client is bound to the event loop that
created it, while the codec is a process-wide object.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import time
from collections.abc import Callable
from typing import Any

import httpx

logger = logging.getLogger(__name__)

_DEK_BYTES = 32
_RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 504})
# Renew (or re-login) when less than this much of the token's life remains — capped at a
# third of the lease so a short-lived token is not renewed on every call.
_RENEW_MARGIN_S = 60.0


class VaultTransitError(RuntimeError):
    """A Vault call failed. The message never carries a credential or key material."""


class VaultTransitClient:
    def __init__(
        self,
        *,
        addr: str,
        role_id: str,
        secret_id: str = "",
        wrapped_secret_id: str = "",
        transit_mount: str = "transit",
        approle_mount: str = "approle",
        namespace: str = "",
        cacert: str = "",
        timeout_s: float = 5.0,
        max_attempts: int = 3,
        backoff_s: float = 0.2,
        clock: Callable[[], float] = time.monotonic,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        if not addr or not role_id:
            raise ValueError("VaultTransitClient needs an address and an AppRole role id")
        if not secret_id and not wrapped_secret_id:
            raise ValueError("VaultTransitClient needs a secret id or a wrapped secret id")
        if max_attempts < 1:
            raise ValueError("max_attempts must be >= 1")
        self._addr = addr.rstrip("/")
        self._role_id = role_id
        self._secret_id = secret_id
        self._wrapped_secret_id = wrapped_secret_id
        self._transit_mount = transit_mount.strip("/")
        self._approle_mount = approle_mount.strip("/")
        self._namespace = namespace
        self._verify: str | bool = cacert or True
        self._timeout_s = timeout_s
        self._max_attempts = max_attempts
        self._backoff_s = backoff_s
        self._clock = clock
        self._transport = transport
        self._token = ""
        self._expires_at = 0.0  # monotonic; 0 with a token = non-expiring
        self._lease_s = 0.0
        self._renewable = False
        self._auth_lock: asyncio.Lock | None = None
        self._auth_lock_loop: asyncio.AbstractEventLoop | None = None

    def __repr__(self) -> str:
        return f"VaultTransitClient(addr={self._addr!r}, transit_mount={self._transit_mount!r})"

    # ── public API ───────────────────────────────────────────────────────────

    async def generate_wrapped_datakey(self, key: str) -> tuple[bytes, str]:
        """Mint a data key: ``(plaintext 32 bytes, wrapped "vault:vN:…")``."""
        data = await self._transit(f"datakey/wrapped/{key}", {"bits": 256})
        wrapped = data.get("ciphertext")
        if not isinstance(wrapped, str) or not wrapped.startswith("vault:"):
            raise VaultTransitError("transit datakey response carried no wrapped key")
        return await self.decrypt_datakey(key, wrapped), wrapped

    async def decrypt_datakey(self, key: str, wrapped: str) -> bytes:
        """Unwrap ``wrapped`` under transit key ``key`` to the 32-byte data key."""
        data = await self._transit(f"decrypt/{key}", {"ciphertext": wrapped})
        encoded = data.get("plaintext")
        if not isinstance(encoded, str):
            raise VaultTransitError("transit decrypt response carried no plaintext")
        try:
            dek = base64.b64decode(encoded, validate=True)
        except ValueError:
            raise VaultTransitError("transit decrypt returned a malformed key") from None
        if len(dek) != _DEK_BYTES:
            raise VaultTransitError(f"transit decrypt returned a {len(dek)}-byte key, not 32")
        return dek

    # ── transit + auth ───────────────────────────────────────────────────────

    async def _transit(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        url = f"/v1/{self._transit_mount}/{path}"
        await self._ensure_token()
        status, payload = await self._request(url, body, token=self._token)
        if status == 403:
            # Revoked / expired out from under us: one fresh login, one retry.
            async with self._lock():
                await self._login_locked()
            status, payload = await self._request(url, body, token=self._token)
        return _data_or_raise(status, payload, f"transit {path.split('/')[0]}")

    def _lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._auth_lock is None or self._auth_lock_loop is not loop:
            self._auth_lock = asyncio.Lock()
            self._auth_lock_loop = loop
        return self._auth_lock

    def _needs_refresh(self) -> bool:
        if not self._token:
            return True
        if self._expires_at == 0.0:
            return False
        margin = min(_RENEW_MARGIN_S, self._lease_s / 3)
        return self._clock() >= self._expires_at - margin

    async def _ensure_token(self) -> None:
        if not self._needs_refresh():
            return
        async with self._lock():
            if not self._needs_refresh():
                return
            if self._token and self._renewable and await self._renew():
                return
            await self._login_locked()

    async def _renew(self) -> bool:
        try:
            status, payload = await self._request(
                "/v1/auth/token/renew-self", {}, token=self._token
            )
        except VaultTransitError:
            return False
        if status != 200:
            return False
        auth = payload.get("auth") or {}
        lease = float(auth.get("lease_duration") or 0)
        if lease <= min(_RENEW_MARGIN_S, self._lease_s / 3):
            return False  # max TTL reached: renewal no longer buys time
        self._set_auth(auth)
        logger.info("vault.transit.token_renewed", extra={"lease_s": lease})
        return True

    async def _login_locked(self) -> None:
        secret_id = await self._secret_id_value()
        status, payload = await self._request(
            f"/v1/auth/{self._approle_mount}/login",
            {"role_id": self._role_id, "secret_id": secret_id},
            token="",
        )
        if status != 200:
            raise VaultTransitError(f"vault approle login failed: HTTP {status}{_errs(payload)}")
        auth = payload.get("auth") or {}
        if not isinstance(auth.get("client_token"), str):
            raise VaultTransitError("vault approle login returned no token")
        self._set_auth(auth)
        logger.info(
            "vault.transit.logged_in",
            extra={"lease_s": self._lease_s, "renewable": self._renewable},
        )

    async def _secret_id_value(self) -> str:
        if self._secret_id:
            return self._secret_id
        status, payload = await self._request(
            "/v1/sys/wrapping/unwrap", {}, token=self._wrapped_secret_id
        )
        if status != 200:
            raise VaultTransitError(f"vault secret-id unwrap failed: HTTP {status}{_errs(payload)}")
        secret_id = (payload.get("data") or {}).get("secret_id")
        if not isinstance(secret_id, str) or not secret_id:
            raise VaultTransitError("vault secret-id unwrap returned no secret id")
        # A wrapping token is single-use: keep the unwrapped secret id for later re-logins.
        self._secret_id = secret_id
        self._wrapped_secret_id = ""
        return secret_id

    def _set_auth(self, auth: dict[str, Any]) -> None:
        self._token = str(auth.get("client_token") or self._token)
        self._lease_s = float(auth.get("lease_duration") or 0)
        self._renewable = bool(auth.get("renewable"))
        self._expires_at = self._clock() + self._lease_s if self._lease_s > 0 else 0.0

    # ── transport ────────────────────────────────────────────────────────────

    async def _request(
        self, path: str, body: dict[str, Any], *, token: str
    ) -> tuple[int, dict[str, Any]]:
        headers = {"X-Vault-Request": "true"}
        if token:
            headers["X-Vault-Token"] = token
        if self._namespace:
            headers["X-Vault-Namespace"] = self._namespace
        last = "no attempt made"
        for attempt in range(1, self._max_attempts + 1):
            try:
                async with httpx.AsyncClient(
                    base_url=self._addr,
                    timeout=self._timeout_s,
                    verify=self._verify,
                    transport=self._transport,
                ) as http:
                    response = await http.post(path, json=body, headers=headers)
            except httpx.TransportError as exc:
                last = f"{type(exc).__name__}"
            else:
                if response.status_code not in _RETRYABLE_STATUS:
                    try:
                        payload = response.json()
                    except ValueError:
                        payload = {}
                    return response.status_code, payload if isinstance(payload, dict) else {}
                last = f"HTTP {response.status_code}"
            if attempt < self._max_attempts:
                logger.warning(
                    "vault.transit.request_retry",
                    extra={"path": path, "attempt": attempt, "error": last},
                )
                if self._backoff_s:
                    await asyncio.sleep(self._backoff_s * attempt)
        raise VaultTransitError(
            f"vault {path} unavailable after {self._max_attempts} attempts: {last}"
        )


def _errs(payload: dict[str, Any]) -> str:
    errors = payload.get("errors")
    if isinstance(errors, list) and errors:
        return " (" + "; ".join(str(e)[:200] for e in errors[:3]) + ")"
    return ""


def _data_or_raise(status: int, payload: dict[str, Any], what: str) -> dict[str, Any]:
    if status != 200:
        raise VaultTransitError(f"vault {what} failed: HTTP {status}{_errs(payload)}")
    data = payload.get("data")
    if not isinstance(data, dict):
        raise VaultTransitError(f"vault {what} returned no data")
    return data
