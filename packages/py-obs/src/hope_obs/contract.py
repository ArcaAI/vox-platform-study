"""The HOPE log-line contract, Python side (TASK-1180).

``docs/operations/observability/log-line-contract.md`` explains it;
``tests/contracts/log-line.fixture.json`` is its machine half and wins any
disagreement. The constants below are pinned to that fixture by
``tests/test_log_line_contract_task1180.py``, so they cannot drift from it.

``check_log_line`` is a port of the TypeScript reference checker
(``tests/contracts/log-line.contract.ts``) and gives the same verdict on every
fixture case. A service test can run it over a line it actually rendered.
"""

from __future__ import annotations

import json
import re
from typing import Any

MAX_LINE_BYTES = 16384

#: The six levels, lowest first. ``warn`` and ``fatal``, never ``warning``/``critical``.
LEVELS: tuple[str, ...] = ("trace", "debug", "info", "warn", "error", "fatal")

#: Contract level → stdlib level number. Python has no TRACE, so it is 5.
LEVEL_NUMBERS: dict[str, int] = {
    "trace": 5,
    "debug": 10,
    "info": 20,
    "warn": 30,
    "error": 40,
    "fatal": 50,
}

REQUIRED_KEYS: tuple[str, ...] = (
    "timestamp",
    "level",
    "message",
    "service",
    "version",
    "env",
    "logger",
)

#: Legacy key names a line must never carry.
LEGACY_KEYS: tuple[str, ...] = (
    "event",
    "context",
    "request_id",
    "tenant_id",
    "timestampMs",
    "msg",
    "severity",
)

#: Content keys a line must never carry, at any depth.
CONTENT_KEYS: tuple[str, ...] = (
    "body",
    "transcript",
    "prompt",
    "completion",
    "text",
    "content",
    "utterance",
    "password",
    "authorization",
    "cookie",
)

FORBIDDEN_KEYS: tuple[str, ...] = LEGACY_KEYS + CONTENT_KEYS

#: Longest ``error.message`` a line carries. An exception's text is where
#: echoed input hides; the type and the stack's frames are what an operator
#: needs, not a page of message.
MAX_ERROR_MESSAGE_CHARS = 1024

_ISO_UTC = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z")
_TRACE_ID = re.compile(r"[0-9a-f]{32}")
_SPAN_ID = re.compile(r"[0-9a-f]{16}")


def _js_string(value: Any) -> str:
    """``String(value)`` as JavaScript renders it, so violation text matches the TS checker."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


def _reject_constant(name: str) -> Any:
    # JSON.parse rejects NaN / Infinity; Python's json accepts them by default.
    raise ValueError(name)


def check_log_line(line: str) -> list[str]:
    """Return the contract violations of one rendered line; ``[]`` means it conforms."""
    violations: list[str] = []
    if len(line.encode("utf-8")) > MAX_LINE_BYTES:
        violations.append("size")
    if "\n" in line:
        violations.append("newline")
        return violations

    try:
        parsed = json.loads(line, parse_constant=_reject_constant)
    except ValueError:
        return [*violations, "not-json"]
    if not isinstance(parsed, dict):
        return [*violations, "not-json"]
    rec: dict[str, Any] = parsed

    violations.extend(f"missing:{key}" for key in REQUIRED_KEYS if key not in rec)
    violations.extend(f"forbidden:{key}" for key in FORBIDDEN_KEYS if key in rec)

    if "level" in rec and rec["level"] not in LEVELS:
        violations.append(f"level:{_js_string(rec['level'])}")
    if "timestamp" in rec and not (
        isinstance(rec["timestamp"], str) and _ISO_UTC.fullmatch(rec["timestamp"])
    ):
        violations.append("timestamp")
    if "message" in rec and not (isinstance(rec["message"], str) and rec["message"]):
        violations.append("message")
    for key in ("service", "version", "env", "logger"):
        if key in rec and not (isinstance(rec[key], str) and rec[key]):
            violations.append(key)
    if "traceId" in rec and not (
        isinstance(rec["traceId"], str) and _TRACE_ID.fullmatch(rec["traceId"])
    ):
        violations.append("traceId")
    if "spanId" in rec and not (
        isinstance(rec["spanId"], str) and _SPAN_ID.fullmatch(rec["spanId"])
    ):
        violations.append("spanId")
    if "error" in rec:
        err = rec["error"]
        if not (isinstance(err, dict) and isinstance(err.get("type"), str)):
            violations.append("error")
    if "truncated" in rec and rec["truncated"] is not True:
        violations.append("truncated")
    return violations
