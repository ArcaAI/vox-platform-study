"""Envelope encryption for batch-STT Temporal payloads (TASK-1184 W5, §5.8).

The SAME wire format as the harness codec (``apps/harness/.../temporal/payload_codec.py``,
TASK-1108, version 1), so one Temporal namespace, one codec server and one Vault Transit
key (``hope-temporal``) can serve both services::

    metadata  encoding           = b"binary/encrypted"
              encryption-key-id  = wrapped DEK ("vault:vN:…")
              encryption-version = b"1"
    data      nonce (12 B) || AES-256-GCM(DEK, nonce, Payload.SerializeToString(), AAD)
    AAD       b"hope-temporal-payload|v1|" + wrapped DEK

Batch payloads are claim-check only (ids, never audio or text), so this protects
identifiers and failure details, not PHI. It still exists because history is kept, and a
failure's message and stack trace are encoded too (see ``client.build_data_converter``).

WHAT IS MISSING: STT has no Vault Transit client or AppRole yet. ``TransitDataKeys`` is the
interface; the harness's ``VaultTransitClient`` implements it and should move into a shared
``packages/py-*`` library rather than be copied a second time. Until then, encryption ON
fails closed at start-up (``client.PayloadEncryptionConfigError``).

Decode passes through a payload that is not ``binary/encrypted``: the gateway starts the
workflow without a codec. An unknown version is an error, never a pass-through. Any Vault
or crypto error RAISES: no plaintext fallback.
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

ENCODING_ENCRYPTED = b"binary/encrypted"
METADATA_KEY_ID = "encryption-key-id"
METADATA_VERSION = "encryption-version"
CODEC_VERSION = b"1"
_NONCE = 12
_TAG = 16
_AAD_PREFIX = b"hope-temporal-payload|v1|"


class PayloadEncryptionError(RuntimeError):
    """A payload could not be encrypted or decrypted. Never carries plaintext or key bytes."""


class TransitDataKeys(Protocol):
    """The two Vault Transit operations the codec needs."""

    async def generate_wrapped_datakey(self, key: str) -> tuple[bytes, str]: ...

    async def decrypt_datakey(self, key: str, wrapped: str) -> bytes: ...


@dataclass
class _Dek:
    aead: AESGCM
    wrapped: bytes
    expires_at: float
    remaining: int


class EnvelopeCodec(PayloadCodec):
    """One active data key, rotated by age or payload count; unwrapped keys in a bounded LRU."""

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
        if dek_ttl_seconds <= 0 or dek_max_payloads < 1 or unwrap_cache_size < 1 or not key_name:
            raise ValueError("invalid envelope codec configuration")
        self._transit = transit
        self.key_name = key_name
        self._ttl = dek_ttl_seconds
        self._max_payloads = dek_max_payloads
        self._cache_size = unwrap_cache_size
        self._clock = clock
        self._lock = threading.Lock()
        self._active: _Dek | None = None
        self._unwrapped: OrderedDict[bytes, AESGCM] = OrderedDict()
        self._rotation_locks: dict[asyncio.AbstractEventLoop, asyncio.Lock] = {}

    async def encode(self, payloads: Sequence[Payload]) -> list[Payload]:
        out: list[Payload] = []
        for payload in payloads:
            dek = await self._reserve()
            nonce = os.urandom(_NONCE)
            sealed = dek.aead.encrypt(nonce, payload.SerializeToString(), _AAD_PREFIX + dek.wrapped)
            out.append(
                Payload(
                    metadata={
                        "encoding": ENCODING_ENCRYPTED,
                        METADATA_KEY_ID: dek.wrapped,
                        METADATA_VERSION: CODEC_VERSION,
                    },
                    data=nonce + sealed,
                )
            )
        return out

    async def decode(self, payloads: Sequence[Payload]) -> list[Payload]:
        out: list[Payload] = []
        for payload in payloads:
            if payload.metadata.get("encoding") != ENCODING_ENCRYPTED:
                out.append(payload)
                continue
            if payload.metadata.get(METADATA_VERSION) != CODEC_VERSION:
                raise PayloadEncryptionError("unsupported payload encryption version")
            wrapped = payload.metadata.get(METADATA_KEY_ID)
            if not wrapped:
                raise PayloadEncryptionError("encrypted payload carries no encryption-key-id")
            if len(payload.data) < _NONCE + _TAG:
                raise PayloadEncryptionError("encrypted payload is truncated")
            aead = await self._aead_for(wrapped)
            try:
                plain = aead.decrypt(
                    payload.data[:_NONCE], payload.data[_NONCE:], _AAD_PREFIX + wrapped
                )
            except InvalidTag:
                raise PayloadEncryptionError("encrypted payload failed authentication") from None
            inner = Payload()
            try:
                inner.ParseFromString(plain)
            except Exception:  # noqa: BLE001 — never echo bytes
                raise PayloadEncryptionError("decrypted payload is not a Payload") from None
            out.append(inner)
        return out

    # -- data keys -----------------------------------------------------------

    def _take(self) -> _Dek | None:
        with self._lock:
            dek = self._active
            if dek is None or dek.remaining <= 0 or self._clock() >= dek.expires_at:
                return None
            dek.remaining -= 1
            return dek

    def _rotation_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        with self._lock:
            for stale in [lp for lp in self._rotation_locks if lp.is_closed()]:
                del self._rotation_locks[stale]
            return self._rotation_locks.setdefault(loop, asyncio.Lock())

    async def _reserve(self) -> _Dek:
        dek = self._take()
        if dek is not None:
            return dek
        async with self._rotation_lock():
            while (dek := self._take()) is None:
                await self._rotate()
            return dek

    async def _rotate(self) -> None:
        try:
            plaintext, wrapped_str = await self._transit.generate_wrapped_datakey(self.key_name)
        except Exception as exc:
            raise PayloadEncryptionError(
                f"could not mint a payload data key ({type(exc).__name__})"
            ) from None
        if len(plaintext) != 32:
            raise PayloadEncryptionError("Vault Transit returned a data key that is not 256-bit")
        wrapped = wrapped_str.encode("ascii")
        aead = AESGCM(plaintext)
        with self._lock:
            self._active = _Dek(aead, wrapped, self._clock() + self._ttl, self._max_payloads)
            self._remember(wrapped, aead)

    def _remember(self, wrapped: bytes, aead: AESGCM) -> None:
        self._unwrapped[wrapped] = aead
        self._unwrapped.move_to_end(wrapped)
        while len(self._unwrapped) > self._cache_size:
            self._unwrapped.popitem(last=False)

    async def _aead_for(self, wrapped: bytes) -> AESGCM:
        with self._lock:
            aead = self._unwrapped.get(wrapped)
            if aead is not None:
                self._unwrapped.move_to_end(wrapped)
                return aead
        try:
            plaintext = await self._transit.decrypt_datakey(self.key_name, wrapped.decode("ascii"))
        except Exception as exc:
            raise PayloadEncryptionError(
                f"could not unwrap a payload data key ({type(exc).__name__})"
            ) from None
        if len(plaintext) != 32:
            raise PayloadEncryptionError("Vault Transit unwrapped a data key that is not 256-bit")
        aead = AESGCM(plaintext)
        with self._lock:
            self._remember(wrapped, aead)
        return aead
