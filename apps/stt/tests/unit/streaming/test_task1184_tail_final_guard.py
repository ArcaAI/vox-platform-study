"""TASK-1184 W8 (#53, plan test 14 H2) — the defence behind the recovered-clock fix.

Once a session's tail flush has started, no ``segment`` final whose start lies before the end of
the last final already published may reach the result stream: the closing utterance is the only
audio not yet finalized, so anything earlier is a re-transcription the client already holds.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

from stt.streaming.redis_streams import ResultPublisher
from stt.streaming.schemas import SegmentResult


def _final(start: float, end: float, text: str = "words") -> SegmentResult:
    return SegmentResult(text=text, start_time=start, end_time=end, is_final=True)


def _publisher() -> tuple[ResultPublisher, MagicMock]:
    redis = MagicMock()
    redis.xadd = AsyncMock(return_value=b"1-0")
    # TASK-1184 W8 F2 — before each final the publisher checks the previous one is still on the
    # stream (a final lost with the AOF tail is re-sent); here it always is.
    redis.xrange = AsyncMock(return_value=[("1-0", {})])
    return ResultPublisher(redis, "s-1", maxlen=100), redis


async def test_after_the_tail_flush_starts_no_final_overlaps_the_last_final() -> None:
    pub, redis = _publisher()
    for i in range(3):
        await pub.publish(_final(i * 3.0, i * 3.0 + 3.0))
    assert redis.xadd.await_count == 3

    pub.begin_tail()
    assert await pub.publish(_final(0.0, 3.33, "re-decoded head")) is None
    assert await pub.publish(_final(8.5, 9.6, "overlaps the last final")) is None
    assert redis.xadd.await_count == 3

    assert await pub.publish(_final(9.0, 10.1, "the open utterance")) == "1-0"
    assert redis.xadd.await_count == 4


async def test_before_the_tail_and_for_partials_nothing_is_dropped() -> None:
    pub, redis = _publisher()
    await pub.publish(_final(5.0, 8.0))
    # A force-emit carry overlaps the previous final by design while the session is live.
    await pub.publish(_final(7.7, 10.0))
    pub.begin_tail()
    await pub.publish(SegmentResult(text="partial", start_time=0.0, end_time=1.0, is_final=False))
    assert redis.xadd.await_count == 3


async def test_the_tail_flush_arms_the_guard() -> None:
    from stt.streaming.session_manager import SessionManager

    pub, _ = _publisher()
    mgr = MagicMock(spec=SessionManager)
    mgr._capture_locks = {}
    mgr._publishers = {"s-1": pub}
    mgr._tail_flush_done = {}
    mgr._begin_tail_flush = SessionManager._begin_tail_flush.__get__(mgr)
    mgr._flush_final_utterance = AsyncMock()
    mgr._drain_inference_queue = AsyncMock()
    mgr._close_duplex_session = AsyncMock()

    await SessionManager._run_tail_flush.__get__(mgr)(MagicMock(session_id="s-1"), None)

    assert pub._tail_started is True
