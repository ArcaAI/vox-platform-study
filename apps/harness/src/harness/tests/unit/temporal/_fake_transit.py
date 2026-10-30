"""TASK-1108 — an in-memory stand-in for Vault transit with REAL key-wrapping semantics.

``generate_wrapped_datakey`` mints a random 32-byte DEK and wraps it under a private
master key with AES-256-GCM, returning ``vault:v1:<b64(nonce || ciphertext)>`` exactly the
shape Vault returns. ``decrypt_datakey`` really unwraps it, so a tampered or foreign
wrapped id FAILS rather than echoing a lookup — the codec is tested against the same
failure modes it meets in production. ``down = True`` simulates an unreachable Vault.
"""

from __future__ import annotations

import base64
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from harness.services.vault_transit import VaultTransitError


class FakeTransit:
    def __init__(self) -> None:
        self._master = AESGCM(AESGCM.generate_key(bit_length=256))
        self.down = False
        self.generate_calls = 0
        self.decrypt_calls = 0
        self.keys_seen: set[str] = set()

    def _check(self, key: str) -> None:
        self.keys_seen.add(key)
        if self.down:
            raise VaultTransitError("vault unreachable (fake)")

    async def generate_wrapped_datakey(self, key: str) -> tuple[bytes, str]:
        self._check(key)
        self.generate_calls += 1
        dek = os.urandom(32)
        nonce = os.urandom(12)
        wrapped = "vault:v1:" + base64.b64encode(
            nonce + self._master.encrypt(nonce, dek, key.encode())
        ).decode("ascii")
        return dek, wrapped

    async def decrypt_datakey(self, key: str, wrapped: str) -> bytes:
        self._check(key)
        self.decrypt_calls += 1
        if not wrapped.startswith("vault:v1:"):
            raise VaultTransitError("invalid ciphertext (fake)")
        raw = base64.b64decode(wrapped[len("vault:v1:") :])
        try:
            return self._master.decrypt(raw[:12], raw[12:], key.encode())
        except Exception as exc:  # noqa: BLE001 - mirror Vault's 400 on a bad ciphertext
            raise VaultTransitError("cipher: message authentication failed (fake)") from exc
