"""Envelope encryption for every payload the harness writes to Temporal (TASK-1108).

Temporal history otherwise stores activity inputs/results, workflow inputs, signals,
queries and failure details IN CLEAR — and those carry transcript and note text. This
``PayloadCodec`` sits on the harness client (and therefore on the worker built from it), so
Temporal's server, database and UI only ever see ciphertext.

Wire format, version 1 (one output payload per input payload)::

    metadata  encoding            = b"binary/encrypted"
              encryption-key-id   = wrapped DEK, "vault:vN:…" (Vault transit, key hope-temporal)
              encryption-version  = b"1"
    data      nonce (12 bytes) || AES-256-GCM(DEK, nonce, Payload.SerializeToString(), AAD)
    AAD       b"hope-temporal-payload|v1|" + wrapped DEK

The WHOLE inner payload is encrypted — its metadata (``json/plain``, the pydantic message
type) as well as its data — and the AAD binds the codec version and the key id, so moving
ciphertext under another key id, or relabelling its version, fails authentication.

Data keys (owner decisions OD-2/OD-3): one active DEK, minted by Vault
(``transit/datakey/wrapped``), used for at most ``dek_ttl_seconds`` or ``dek_max_payloads``
payloads, whichever comes first; rotation is single-flight. Wrapped → plaintext DEKs are kept
in a bounded LRU (``unwrap_cache_size``) so decode needs Vault only for a DEK another process
minted. Plaintext DEKs live in memory only — never logged, never persisted.

Decode passes through any payload that is not ``binary/encrypted``: histories written before
the codec was rolled out keep replaying. An encrypted payload with an unknown version is an
error, not a pass-through — handing ciphertext to the JSON converter would only fail later
and more obscurely.

Failure posture: a Vault or crypto error RAISES. There is no plaintext fallback on encode
(the activity / workflow task fails and Temporal retries it), and a decode error raises.
"""

from __future__ import annotations

import asyncio
import os
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from temporalio.api.common.v1 import Payload
from temporalio.converter import PayloadCodec

from harness.core.logging import get_logger

logger = get_logger(__name__)

ENCODING_ENCRYPTED = b"binary/encrypted"
METADATA_ENCRYPTION_KEY_ID = "encryption-key-id"
METADATA_ENCRYPTION_VERSION = "encryption-version"
CODEC_VERSION = b"1"

_NONCE_BYTES = 12
_TAG_BYTES = 16
_AAD_PREFIX = b"hope-temporal-payload|v1|"


class PayloadEncryptionError(RuntimeError):
    """A payload could not be encrypted or decrypted. Never carries plaintext or key bytes."""


class TransitDataKeys(Protocol):
    """The two transit operations the codec needs (``VaultTransitClient`` in production)."""

    async def generate_wrapped_datakey(self, key: str) -> tuple[bytes, str]: ...

    async def decrypt_datakey(self, key: str, wrapped: str) -> bytes: ...


@dataclass
class _ActiveDek:
    aead: AESGCM
    wrapped: bytes
    expires_at: float
    remaining: int


def _aad(wrapped: bytes) -> bytes:
    return _AAD_PREFIX + wrapped


class VaultTransitEnvelopeCodec(PayloadCodec):
    def __init__(
        self,
        transit: TransitDataKeys,
        *,
        key_name: str = "hope-temporal",
        dek_ttl_seconds: float = 900,
        dek_max_payloads: int = 10_000,
        unwrap_cache_size: int = 1_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if dek_ttl_seconds <= 0:
            raise ValueError("dek_ttl_seconds must be positive")
        if dek_max_payloads < 1:
            raise ValueError("dek_max_payloads must be >= 1")
        if unwrap_cache_size < 1:
            raise ValueError("unwrap_cache_size must be >= 1")
        if not key_name:
            raise ValueError("key_name is required")
        self._transit = transit
        self.key_name = key_name
        self.dek_ttl_seconds = dek_ttl_seconds
        self.dek_max_payloads = dek_max_payloads
        self.unwrap_cache_size = unwrap_cache_size
        self._clock = clock
        # Sync state (active DEK, LRU) is touched only between awaits, but the codec is a
        # process-wide object that more than one event loop / thread may share — guard it.
        self._state_lock = threading.Lock()
        self._active: _ActiveDek | None = None
        self._unwrapped: OrderedDict[bytes, AESGCM] = OrderedDict()
        # asyncio locks are loop-bound; keep one per running loop.
        self._rotation_locks: dict[asyncio.AbstractEventLoop, asyncio.Lock] = {}

    # ── PayloadCodec ─────────────────────────────────────────────────────────

    async def encode(self, payloads: Sequence[Payload]) -> list[Payload]:
        out: list[Payload] = []
        for payload in payloads:
            dek = await self._reserve_dek()
            nonce = os.urandom(_NONCE_BYTES)
            ciphertext = dek.aead.encrypt(nonce, payload.SerializeToString(), _aad(dek.wrapped))
            out.append(
                Payload(
                    metadata={
                        "encoding": ENCODING_ENCRYPTED,
                        METADATA_ENCRYPTION_KEY_ID: dek.wrapped,
                        METADATA_ENCRYPTION_VERSION: CODEC_VERSION,
                    },
                    data=nonce + ciphertext,
                )
            )
        return out

    async def decode(self, payloads: Sequence[Payload]) -> list[Payload]:
        out: list[Payload] = []
        for payload in payloads:
            if payload.metadata.get("encoding") != ENCODING_ENCRYPTED:
                out.append(payload)  # legacy plaintext — written before the codec existed
                continue
            version = payload.metadata.get(METADATA_ENCRYPTION_VERSION)
            if version != CODEC_VERSION:
                raise PayloadEncryptionError(
                    f"unsupported payload encryption version {version!r}; this codec reads "
                    f"version {CODEC_VERSION.decode()}"
                )
            wrapped = payload.metadata.get(METADATA_ENCRYPTION_KEY_ID)
            if not wrapped:
                raise PayloadEncryptionError("encrypted payload carries no encryption-key-id")
            if len(payload.data) < _NONCE_BYTES + _TAG_BYTES:
                raise PayloadEncryptionError("encrypted payload is truncated")
            aead = await self._aead_for(wrapped)
            try:
                plaintext = aead.decrypt(
                    payload.data[:_NONCE_BYTES], payload.data[_NONCE_BYTES:], _aad(wrapped)
                )
            except InvalidTag:
                raise PayloadEncryptionError(
                    "encrypted payload failed authentication (tampered, or the wrong key)"
                ) from None
            inner = Payload()
            try:
                inner.ParseFromString(plaintext)
            except Exception:  # noqa: BLE001 - protobuf raises DecodeError; never echo bytes
                raise PayloadEncryptionError("decrypted payload is not a Payload") from None
            out.append(inner)
        return out

    # ── data keys ────────────────────────────────────────────────────────────

    def _take(self) -> _ActiveDek | None:
        """Reserve one use of the active DEK, or ``None`` if it must rotate."""
        with self._state_lock:
            dek = self._active
            if dek is None or dek.remaining <= 0 or self._clock() >= dek.expires_at:
                return None
            dek.remaining -= 1
            return dek

    def _rotation_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        with self._state_lock:
            lock = self._rotation_locks.get(loop)
            if lock is None:
                # Drop locks of loops that have closed (tests, short-lived scripts).
                for stale in [lp for lp in self._rotation_locks if lp.is_closed()]:
                    del self._rotation_locks[stale]
                lock = self._rotation_locks[loop] = asyncio.Lock()
            return lock

    async def _reserve_dek(self) -> _ActiveDek:
        dek = self._take()
        if dek is not None:
            return dek
        async with self._rotation_lock():
            while True:
                dek = self._take()
                if dek is not None:
                    return dek
                await self._rotate()

    async def _rotate(self) -> None:
        try:
            plaintext, wrapped_str = await self._transit.generate_wrapped_datakey(self.key_name)
        except Exception as exc:
            raise PayloadEncryptionError(
                f"could not mint a Temporal payload data key from Vault transit "
                f"({type(exc).__name__}: {exc})"
            ) from None
        if len(plaintext) != 32:
            raise PayloadEncryptionError("Vault transit returned a data key that is not 256-bit")
        wrapped = wrapped_str.encode("ascii")
        aead = AESGCM(plaintext)
        with self._state_lock:
            self._active = _ActiveDek(
                aead=aead,
                wrapped=wrapped,
                expires_at=self._clock() + self.dek_ttl_seconds,
                remaining=self.dek_max_payloads,
            )
            self._remember(wrapped, aead)
        logger.info("harness.temporal.payload_dek_rotated", key_name=self.key_name)

    def _remember(self, wrapped: bytes, aead: AESGCM) -> None:
        # Caller holds _state_lock.
        self._unwrapped[wrapped] = aead
        self._unwrapped.move_to_end(wrapped)
        while len(self._unwrapped) > self.unwrap_cache_size:
            self._unwrapped.popitem(last=False)

    async def _aead_for(self, wrapped: bytes) -> AESGCM:
        with self._state_lock:
            aead = self._unwrapped.get(wrapped)
            if aead is not None:
                self._unwrapped.move_to_end(wrapped)
                return aead
        try:
            plaintext = await self._transit.decrypt_datakey(self.key_name, wrapped.decode("ascii"))
        except Exception as exc:
            raise PayloadEncryptionError(
                f"could not unwrap a Temporal payload data key with Vault transit "
                f"({type(exc).__name__}: {exc})"
            ) from None
        if len(plaintext) != 32:
            raise PayloadEncryptionError("Vault transit unwrapped a data key that is not 256-bit")
        aead = AESGCM(plaintext)
        with self._state_lock:
            self._remember(wrapped, aead)
        return aead
