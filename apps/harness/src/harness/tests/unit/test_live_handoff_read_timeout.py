"""The live-handoff timeout chain: gateway wait < harness read timeout < activity timeout.

The gateway answers ``GET …/live-handoff`` within its note-plan wait — the platform setting
``consultation.realtime.handoff.notePlanWaitMs`` (default 30 s, bounded 5–60 s) — answering
``ended: false`` with ``pendingReason: NOTE_PLAN_COMPOSING`` once it elapses. The harness read must
outlast the LARGEST wait an operator can set, and the ``interpreter.load_live_outputs`` activity's
start-to-close must outlast the read, each with a margin, so a slow answer surfaces as the
activity's logged ``ended=False`` instead of an HTTP read timeout or Temporal's own timeout.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import httpx
import pytest

from harness.services.api_client import LIVE_HANDOFF_READ_TIMEOUT_S, ApiClient
from harness.temporal.interpreter import workflow as interpreter_workflow
from harness.temporal.interpreter.models import LiveOutputsResult

#: The gateway's UPPER bound on the note-plan wait
#: (``CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX`` in consultation-realtime.descriptors.ts).
_GATEWAY_MAX_WAIT_S = 60.0
_MARGIN_S = 10.0

_DESCRIPTOR = (
    Path(__file__).resolve().parents[6]
    / "packages/applications/src/services/settings-registry/descriptors"
    / "consultation-realtime.descriptors.ts"
)


def test_the_mirrored_gateway_bound_matches_the_descriptor() -> None:
    if not _DESCRIPTOR.exists():
        pytest.skip("gateway source not present in this checkout")
    match = re.search(
        r"CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX\s*=\s*([\d_]+)",
        _DESCRIPTOR.read_text(),
    )
    assert match is not None
    assert int(match.group(1).replace("_", "")) / 1000 == _GATEWAY_MAX_WAIT_S


def test_read_timeout_outlasts_the_largest_gateway_wait_and_the_activity_outlasts_the_read() -> (
    None
):
    activity_s = interpreter_workflow._LIVE_OUTPUTS_TIMEOUT.total_seconds()
    assert LIVE_HANDOFF_READ_TIMEOUT_S >= _GATEWAY_MAX_WAIT_S + _MARGIN_S
    assert activity_s >= LIVE_HANDOFF_READ_TIMEOUT_S + _MARGIN_S


async def test_live_handoff_request_carries_its_own_timeout() -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["timeout"] = request.extensions.get("timeout")
        seen["params"] = dict(request.url.params)
        return httpx.Response(
            200,
            json={
                "ended": False,
                "outputs": {},
                "context": {},
                "pendingReason": "NOTE_PLAN_COMPOSING",
            },
        )

    client = ApiClient(
        "http://api.test/api/v1",
        service_token="t",
        timeout=30.0,
        transport=httpx.MockTransport(handler),
    )
    raw = await client.live_handoff(
        "c-1", tenant_id="tenant-1", run_id="run-1", node_ids=["n_summary"]
    )

    assert seen["timeout"]["read"] == pytest.approx(LIVE_HANDOFF_READ_TIMEOUT_S)
    assert seen["params"] == {"tenantId": "tenant-1", "runId": "run-1", "nodeIds": "n_summary"}
    # The declared pending answer parses as "not ended yet" — the poll asks again.
    assert LiveOutputsResult.model_validate(raw).ended is False


async def test_the_shared_client_timeout_never_cuts_the_handoff_read_short() -> None:
    """A shared timeout below the gateway's wait would turn every pending answer into an error."""
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["timeout"] = request.extensions.get("timeout")
        return httpx.Response(200, json={"ended": True, "outputs": {}, "context": {}})

    client = ApiClient(
        "http://api.test/api/v1",
        service_token="t",
        timeout=5.0,
        transport=httpx.MockTransport(handler),
    )
    await client.live_handoff("c-1", tenant_id="tenant-1", run_id="run-1", node_ids=[])

    assert seen["timeout"]["read"] == pytest.approx(LIVE_HANDOFF_READ_TIMEOUT_S)
