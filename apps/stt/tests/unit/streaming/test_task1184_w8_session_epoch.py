"""TASK-1184 W8 (decision b, C-W8-6) — STT sends its lease epoch on segment and transcript writes.

The gateway compares ``X-Hope-Session-Epoch`` with the session's current lease and refuses an older
one (409 ``STT_EPOCH_STALE``), so a worker that lost a session cannot write its finals or its
transcript after the new owner took over. A write with no lease (a re-drive of a parked batch by
any worker, an unfenced session) sends no header — accepted, like an old STT pod's.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis

from stt.core.api_client.gateway import APIGatewayClient
from stt.streaming import session_manager as sm
from stt.streaming.session_manager import SessionManager


def _client() -> APIGatewayClient:
    client = APIGatewayClient(base_url="http://gw", api_key="k")
    client._request = AsyncMock(return_value={})  # type: ignore[method-assign]
    return client


async def test_segment_and_transcript_writes_carry_the_epoch_header() -> None:
    client = _client()

    await client.post_stt_segments({"tenantId": "t1", "sttSessionId": "s1"}, session_epoch=3)
    await client.create_transcript(
        transcript_text="x", consultation_id="c1", tenant_id="t1", session_epoch=3
    )

    for call in client._request.await_args_list:  # type: ignore[attr-defined]
        assert call.kwargs["headers"]["X-Hope-Session-Epoch"] == "3"


async def test_without_an_epoch_no_header_is_sent() -> None:
    client = _client()

    await client.post_stt_segments({"tenantId": "t1"})

    headers = client._request.await_args.kwargs["headers"] or {}  # type: ignore[attr-defined]
    assert "X-Hope-Session-Epoch" not in headers


def _session_manager_with_lease(epoch: int) -> Any:
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr._worker_id = "w-a"
    mgr._segment_outboxes = {}
    gateway = MagicMock()
    gateway.post_stt_segments = AsyncMock(return_value={})
    gateway.create_transcript = AsyncMock(return_value={})
    mgr._get_api_client = MagicMock(return_value=gateway)
    sm._held_leases_of(mgr)["s1"] = sm.SessionLease(
        session_id="s1", worker_id="w-a", epoch=epoch, ttl_s=15, interval_s=5
    )
    return mgr, gateway


async def test_the_live_segment_outbox_posts_with_the_held_epoch() -> None:
    mgr, gateway = _session_manager_with_lease(7)
    session = MagicMock(session_id="s1", consultation_id="c1", tenant_id="t1")
    captured: dict[str, Any] = {}

    def _outbox(**kwargs: Any) -> Any:
        captured.update(kwargs)
        return MagicMock()

    with patch.object(sm, "SegmentOutbox", side_effect=_outbox):
        SessionManager._attach_segment_outbox(mgr, session)
    await captured["post"]({"tenantId": "t1"})

    gateway.post_stt_segments.assert_awaited_once_with({"tenantId": "t1"}, session_epoch=7)


async def test_the_streaming_transcript_is_persisted_with_the_held_epoch() -> None:
    mgr, gateway = _session_manager_with_lease(7)
    mgr._transcript_persist_max_attempts = 1
    mgr._transcript_persist_backoff_s = 0
    mgr._transcript_idempotency_key = SessionManager._transcript_idempotency_key
    session = MagicMock(session_id="s1", consultation_id="c1", tenant_id="t1")
    session.build_transcript_text = MagicMock(return_value="hello")
    session.build_transcript_segments = MagicMock(return_value=[])

    await SessionManager._persist_streaming_transcript(mgr, session)

    assert gateway.create_transcript.await_args.kwargs["session_epoch"] == 7
