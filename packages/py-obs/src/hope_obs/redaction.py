"""Log-line redaction for the Python services (TASK-1180 PY-4).

The Python mirror of the gateway's redactor
(``packages/applications/src/services/baseServices/logging/redactor.ts``):
the SAME PHI key list, the same hashed-id keys and the same in-string patterns,
so one policy holds in both stacks. A key added there is added here. On top of
that, the log-line contract's content keys (``hope_obs.contract.CONTENT_KEYS``)
are dropped outright, at any depth.

This is the emitter-side half. The OTel Collector scrubs again before any
exporter (OD-5); neither half relies on the other.

Correlation keys (``requestId``, ``tenantId``, ``userId``, ``traceId``,
``spanId``, ``agentSlug``) are kept raw: they are how an operator finds a line,
and they are not PHI.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from hope_obs.contract import CONTENT_KEYS, MAX_ERROR_MESSAGE_CHARS
from hope_obs.phi import redact_id

#: Kept in sync with ``PHI_KEYS`` in the gateway's ``redactor.ts``.
PHI_KEYS: tuple[str, ...] = (
    "patientId",
    "doctorId",
    "consultationId",
    "transcript",
    "transcriptText",
    "sttText",
    "sttResult",
    "audioBuffer",
    "audioBlob",
    "recording",
    "voiceEmbedding",
    "email",
    "phone",
    "dob",
    "nationalId",
    "patientName",
    "doctorName",
    "ssn",
    "dateOfBirth",
    "mrn",
    "token",
    "accessToken",
    "refreshToken",
    "password",
    "passphrase",
    "apiKey",
    "summaryText",
    "preSummaryText",
    "noteText",
    "clinicalNote",
    "secret",
    "privateKey",
    "authorization",
    "cookie",
    "set-cookie",
    "x-service-token",
    "x-api-key",
    "firstName",
    "lastName",
    "fullName",
    "address",
    "prompt",
    "completion",
)

#: Every ``phone*`` key, without enumerating each spelling (``PHI_KEY_PREFIXES``).
PHI_KEY_PREFIXES: tuple[str, ...] = ("phone",)

#: Hashed with ``redact_id`` rather than blanked, so a line stays correlatable
#: (``HASHED_ID_KEYS`` in the gateway). The token is byte-for-byte the gateway's.
HASHED_ID_KEYS: tuple[str, ...] = ("patientId", "externalPatientId", "consultationId")

REDACTED = "[REDACTED]"
REDACTED_URL = "[REDACTED-URL]"
REDACTED_BINARY = "[REDACTED-BINARY]"
TRUNCATION_MARK = "…[truncated]"

#: Line keys that are never rewritten: identity and correlation, not payload.
PRESERVED_KEYS = frozenset(
    {
        "timestamp",
        "level",
        "service",
        "version",
        "env",
        "logger",
        "traceId",
        "spanId",
        "requestId",
        "tenantId",
        "userId",
        "agentSlug",
        "truncated",
    }
)

_MAX_DEPTH = 8

_OPAQUE_URL = re.compile(r"\b(data:|blob:|file:)\S+", re.IGNORECASE)
_BEARER = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_JWT = re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*")
#: Bounded (RFC 5321 local part <= 64, domain <= 255): the gateway's unbounded
#: ``+`` is quadratic on a long run of word characters with no ``@`` after it, and
#: a log processor runs on every line.
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}")
#: A value that is already a ``redact_id`` token (or its "missing" dash). Hashing
#: it again would break correlation with the gateway's single hash.
_ALREADY_HASHED = re.compile(r"[0-9a-f]{12}|-")


def _normalize(key: str) -> str:
    return key.lower().replace("_", "").replace("-", "")


_DROP = frozenset(_normalize(key) for key in CONTENT_KEYS)
_HASH = frozenset(_normalize(key) for key in HASHED_ID_KEYS)
_REDACT = frozenset(_normalize(key) for key in PHI_KEYS)


def redact_string(value: str) -> str:
    """Mask credentials, emails and inline media URLs inside free text.

    Each pattern needs a literal its match must contain; the substring checks skip
    the regex on the common line that has none of them.
    """
    if ":" in value:
        value = _OPAQUE_URL.sub(REDACTED_URL, value)
    if "bearer" in value.lower():
        value = _BEARER.sub("Bearer [REDACTED]", value)
    if "eyJ" in value:
        value = _JWT.sub("[REDACTED-JWT]", value)
    if "@" in value:
        value = _EMAIL.sub("[REDACTED-EMAIL]", value)
    return value


def _redact_keyed(key: str, value: Any) -> tuple[bool, Any]:
    """``(handled, replacement)`` for a sensitive key; ``(False, None)`` otherwise."""
    normalized = _normalize(key)
    if normalized in _HASH:
        if isinstance(value, str) and _ALREADY_HASHED.fullmatch(value):
            return True, value
        if value is None or isinstance(value, (str, int)):
            return True, redact_id(value)
        return True, REDACTED
    if normalized in _REDACT or normalized.startswith(PHI_KEY_PREFIXES):
        return True, REDACTED
    return False, None


def _redact_value(value: Any, depth: int) -> Any:
    if isinstance(value, str):
        return redact_string(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return REDACTED_BINARY
    if depth >= _MAX_DEPTH:
        return value if isinstance(value, (int, float, bool)) or value is None else REDACTED
    if isinstance(value, Mapping):
        return _redact_mapping(value, depth + 1)
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_redact_value(item, depth + 1) for item in value]
    return value


def _redact_mapping(mapping: Mapping[Any, Any], depth: int) -> dict[Any, Any]:
    out: dict[Any, Any] = {}
    for key, value in mapping.items():
        if isinstance(key, str):
            if _normalize(key) in _DROP:
                continue
            handled, replacement = _redact_keyed(key, value)
            if handled:
                out[key] = replacement
                continue
        out[key] = _redact_value(value, depth)
    return out


def truncate(value: str, limit: int) -> str:
    """``value`` cut to ``limit`` characters, marked when it was cut."""
    return value if len(value) <= limit else value[:limit] + TRUNCATION_MARK


def redact_event_dict(event_dict: dict[str, Any]) -> dict[str, Any]:
    """Redact one event dict in place of its payload; identity keys are untouched."""
    for key in list(event_dict):
        if key.startswith("_") or key in PRESERVED_KEYS:
            continue
        value = event_dict[key]
        if key == "message":
            if isinstance(value, str):
                event_dict[key] = redact_string(value)
            continue
        if key == "error" and isinstance(value, Mapping):
            error = _redact_mapping(value, 1)
            message = error.get("message")
            if isinstance(message, str):
                error["message"] = truncate(message, MAX_ERROR_MESSAGE_CHARS)
            event_dict[key] = error
            continue
        if _normalize(key) in _DROP:
            del event_dict[key]
            continue
        handled, replacement = _redact_keyed(key, value)
        event_dict[key] = replacement if handled else _redact_value(value, 0)
    return event_dict
