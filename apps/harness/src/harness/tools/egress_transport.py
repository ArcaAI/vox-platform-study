"""The pinned MCP transport moved to ``hope_runtime_models.egress_transport`` (TASK-1150).

This re-export is what keeps the harness call sites and their tests unchanged, plus the one thing
the shared package cannot own: this service's logger and event name.

IMPORT COST. ``httpx2`` ships only with the optional ``mcp-tools`` extra (it arrives
transitively with the ``mcp`` SDK), so building ``PinnedEgressTransport`` below imports it, and
this module is itself imported LAZILY by ``mcp_client._call_once`` — inside the same try/except
that guards the SDK import. Do not import this module at the top of ``mcp_client``; the whole
MCP path must stay importable on a base install.
"""

from __future__ import annotations

from hope_runtime_models.egress import EgressDecision
from hope_runtime_models.egress_transport import (
    DEFAULT_MAX_RESPONSE_BYTES,
    ResponseTooLarge,
    pinned_transport_class,
)

from harness.core.logging import get_logger

logger = get_logger(__name__)


def _log_blocked(decision: EgressDecision) -> None:
    # Attributable, but never the URL: a connector URL can carry a token in its
    # query string, and a log that quoted it would BE the leak.
    logger.warning(
        "harness.mcp.egress.blocked",
        host=decision.host,
        reason=decision.reason,
    )


PinnedEgressTransport = pinned_transport_class("httpx2", on_blocked=_log_blocked)

__all__ = ["DEFAULT_MAX_RESPONSE_BYTES", "PinnedEgressTransport", "ResponseTooLarge"]
