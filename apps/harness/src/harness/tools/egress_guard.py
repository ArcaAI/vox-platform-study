"""The SSRF egress guard moved to ``hope_runtime_models.egress`` (TASK-1150).

text, stt and tts need the same rule. This re-export is what keeps the harness call sites and
their tests unchanged. The rule, and the reasoning behind it, live in the shared module.
"""

from __future__ import annotations

from hope_runtime_models.egress import (
    ALLOWED_SCHEMES,
    MODE_ALLOW_LIST,
    MODE_PUBLIC_ONLY,
    REASON_ALLOWLIST_UNAVAILABLE,
    REASON_BLOCKED_ADDRESS,
    REASON_HOST_NOT_ALLOWED,
    REASON_SCHEME_NOT_ALLOWED,
    REASON_UNKNOWN_MODE,
    REASON_UNRESOLVABLE,
    REASON_USERINFO_NOT_ALLOWED,
    EgressBlocked,
    EgressDecision,
    HostResolver,
    default_resolver,
    evaluate_egress,
    is_blocked_address,
)

__all__ = [
    "ALLOWED_SCHEMES",
    "MODE_ALLOW_LIST",
    "MODE_PUBLIC_ONLY",
    "REASON_ALLOWLIST_UNAVAILABLE",
    "REASON_BLOCKED_ADDRESS",
    "REASON_HOST_NOT_ALLOWED",
    "REASON_SCHEME_NOT_ALLOWED",
    "REASON_UNKNOWN_MODE",
    "REASON_UNRESOLVABLE",
    "REASON_USERINFO_NOT_ALLOWED",
    "EgressBlocked",
    "EgressDecision",
    "HostResolver",
    "default_resolver",
    "evaluate_egress",
    "is_blocked_address",
]
