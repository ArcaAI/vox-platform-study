"""TASK-1108 L4 — a local signing key + JWKS for codec-server / OIDC tests.

Tokens are minted by hand (header.payload.signature, base64url) so the tests exercise the
verifier against real RS256 / ES256 signatures without an IdP or a JWT library.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

ISSUER = "https://idp.test/realms/hope"
AUDIENCE = "temporal-ui"
JWKS_URL = "https://idp.test/realms/hope/protocol/openid-connect/certs"
ROLE_CLAIM = "realm_access.roles"
ADMIN_ROLE = "platform-admin"
ORIGIN = "https://temporal.test"


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _int_b64(n: int) -> str:
    return b64url(n.to_bytes((n.bit_length() + 7) // 8, "big"))


class SigningKey:
    """One signing key and its public JWK."""

    def __init__(self, kid: str = "k1", kind: str = "RSA") -> None:
        self.kid = kid
        self.kind = kind
        if kind == "RSA":
            self.private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            pub = self.private.public_key().public_numbers()
            self.jwk: dict[str, Any] = {
                "kty": "RSA",
                "kid": kid,
                "use": "sig",
                "alg": "RS256",
                "n": _int_b64(pub.n),
                "e": _int_b64(pub.e),
            }
        else:
            self.private = ec.generate_private_key(ec.SECP256R1())
            pub = self.private.public_key().public_numbers()
            self.jwk = {
                "kty": "EC",
                "kid": kid,
                "use": "sig",
                "alg": "ES256",
                "crv": "P-256",
                "x": b64url(pub.x.to_bytes(32, "big")),
                "y": b64url(pub.y.to_bytes(32, "big")),
            }

    def sign(self, signing_input: bytes, alg: str) -> bytes:
        if alg == "RS256":
            return self.private.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())  # type: ignore[union-attr,call-arg]
        if alg == "PS256":
            return self.private.sign(  # type: ignore[union-attr,call-arg]
                signing_input,
                padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32),
                hashes.SHA256(),
            )
        if alg == "ES256":
            der = self.private.sign(signing_input, ec.ECDSA(hashes.SHA256()))  # type: ignore[call-arg,arg-type]
            r, s = decode_dss_signature(der)
            return r.to_bytes(32, "big") + s.to_bytes(32, "big")
        raise ValueError(alg)


def claims(**overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    base: dict[str, Any] = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "sub": "user-123",
        "iat": now,
        "nbf": now,
        "exp": now + 300,
        "realm_access": {"roles": [ADMIN_ROLE, "offline_access"]},
    }
    base.update(overrides)
    return {k: v for k, v in base.items() if v is not None}


def mint(
    key: SigningKey,
    payload: dict[str, Any] | None = None,
    *,
    alg: str | None = None,
    kid: str | None = None,
    header_extra: dict[str, Any] | None = None,
) -> str:
    alg = alg or ("RS256" if key.kind == "RSA" else "ES256")
    header: dict[str, Any] = {"alg": alg, "typ": "JWT", "kid": kid if kid is not None else key.kid}
    if header_extra:
        header.update(header_extra)
    signing_input = (
        b64url(json.dumps(header).encode()) + "." + b64url(json.dumps(payload or claims()).encode())
    ).encode("ascii")
    return signing_input.decode("ascii") + "." + b64url(key.sign(signing_input, alg))


def mint_unsigned(payload: dict[str, Any] | None = None, kid: str = "k1") -> str:
    header = {"alg": "none", "typ": "JWT", "kid": kid}
    return (
        b64url(json.dumps(header).encode())
        + "."
        + b64url(json.dumps(payload or claims()).encode())
        + "."
    )


def mint_hs256(secret: bytes, payload: dict[str, Any] | None = None, kid: str = "k1") -> str:
    """The key-confusion attack: HMAC "signed" with the public key's bytes."""
    header = {"alg": "HS256", "typ": "JWT", "kid": kid}
    signing_input = (
        b64url(json.dumps(header).encode()) + "." + b64url(json.dumps(payload or claims()).encode())
    )
    sig = hmac.new(secret, signing_input.encode(), hashlib.sha256).digest()
    return signing_input + "." + b64url(sig)


def jwks(*keys: SigningKey) -> dict[str, Any]:
    return {"keys": [k.jwk for k in keys]}
