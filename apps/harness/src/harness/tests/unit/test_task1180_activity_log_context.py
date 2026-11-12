"""TASK-1180 PY-8 / PY-9 — harness activity log lines are correlatable and groupable.

PY-8: an activity whose input carries ``tenant_id`` / ``request_id`` binds them as
``tenantId`` / ``requestId`` for its lines, and therefore for the ``X-Request-Id``
its peer clients forward (``hope_obs.outbound_context_headers``).

PY-9: temporalio's ``activity.logger`` appended `` ({activity_id: …, …})`` to every
message, so no two lines of one event had the same message. The details stay on
the line as the ``temporal_activity`` field instead.
"""

from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import Any

import pytest
import structlog
from hope_obs import outbound_context_headers
from temporalio import activity
from temporalio.testing import ActivityEnvironment

from harness.temporal import worker as worker_module


class _Next:
    def __init__(self) -> None:
        self.seen: dict[str, Any] = {}
        self.headers: dict[str, str] = {}

    async def execute_activity(self, _input: Any) -> str:
        self.seen = dict(structlog.contextvars.get_contextvars())
        self.headers = outbound_context_headers()
        return "done"


def _run(args: list[Any]) -> _Next:
    nxt = _Next()
    inbound = worker_module._ActivityLogContextInbound(nxt)  # type: ignore[arg-type]
    assert asyncio.run(inbound.execute_activity(SimpleNamespace(args=args))) == "done"
    return nxt


def test_binds_tenant_and_request_from_the_input_and_forwards_the_request_id() -> None:
    nxt = _run([SimpleNamespace(tenant_id="tenant-1", request_id="req-1")])
    assert nxt.seen == {"tenantId": "tenant-1", "requestId": "req-1"}
    assert nxt.headers == {"X-Request-Id": "req-1"}


def test_camel_case_mapping_input_is_read_too() -> None:
    nxt = _run([{"tenantId": "tenant-2", "requestId": "req-2"}])
    assert nxt.seen == {"tenantId": "tenant-2", "requestId": "req-2"}


def test_nothing_is_invented_when_the_input_carries_nothing() -> None:
    assert _run([SimpleNamespace()]).seen == {}
    assert _run([]).seen == {}


def test_a_malformed_request_id_is_not_bound() -> None:
    nxt = _run([SimpleNamespace(tenant_id="t" * 500, request_id="bad id\nwith newline")])
    assert "requestId" not in nxt.seen
    assert len(nxt.seen["tenantId"]) <= 64


def test_the_binding_does_not_leak_past_the_activity() -> None:
    _run([SimpleNamespace(tenant_id="tenant-1", request_id="req-1")])
    assert structlog.contextvars.get_contextvars() == {}


def test_activity_logger_messages_carry_no_activity_info_suffix(
    caplog: pytest.LogCaptureFixture,
) -> None:
    worker_module.configure_temporal_loggers()

    @activity.defn
    async def emits() -> None:
        activity.logger.warning("harness.test.event", extra={"cause": "x"})

    caplog.set_level(logging.WARNING, logger="temporalio.activity")
    asyncio.run(ActivityEnvironment().run(emits))

    (record,) = [r for r in caplog.records if r.name == "temporalio.activity"]
    assert record.getMessage() == "harness.test.event"
    assert "activity_id" in record.temporal_activity  # type: ignore[attr-defined]
