"""TASK-1179 — the agent a request runs for, bound for its log lines and read back by emitters."""

from __future__ import annotations

import structlog

from hope_obs import (
    bind_agent_slug,
    bind_request_context,
    bound_agent_slug,
    clear_request_context,
    outbound_context_headers,
)


def test_a_valid_slug_is_bound_as_agent_slug_and_returned() -> None:
    assert bind_agent_slug("soap-note-writer") == "soap-note-writer"
    assert structlog.contextvars.get_contextvars()["agentSlug"] == "soap-note-writer"
    assert bound_agent_slug() == "soap-note-writer"


def test_an_invalid_slug_binds_nothing() -> None:
    for value in (None, "", "has space", "line\nbreak", "x" * 200, 42):
        assert bind_agent_slug(value) is None
    assert "agentSlug" not in structlog.contextvars.get_contextvars()
    assert bound_agent_slug() is None


def test_an_invalid_slug_never_replaces_a_bound_one() -> None:
    bind_agent_slug("primary-agent")
    bind_agent_slug("bad slug")
    assert bound_agent_slug() == "primary-agent"


def test_clearing_the_request_context_drops_the_agent() -> None:
    bind_agent_slug("primary-agent")
    clear_request_context()
    assert bound_agent_slug() is None


def test_the_agent_is_never_a_header() -> None:
    """The agent travels in the body (OD-1), so peer headers stay exactly as they were."""
    bind_request_context(requestId="rid-7")
    bind_agent_slug("primary-agent")
    assert outbound_context_headers() == {"X-Request-Id": "rid-7"}
