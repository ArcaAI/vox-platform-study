"""TASK-1184 W2g (lab caveat #76): closing a session must not raise the audio stream's TTL.

The gateway keeps each held session's audio stream at a short TTL (W2f: stored-state TTL +
max replay age, about 170 s) and stops refreshing it when the session ends. `close()` used to
EXPIRE the audio stream to the result-stream TTL (1 h by default), so every finished session's
audio stayed in Redis for an hour: in the lab, 396 finished streams held most of a 512 MB Valkey.

The audio is archived to the object store at finalize; after close it is never read again. So
close sets the audio stream's TTL only when the key has none (`EXPIRE ... NX`), which keeps the
gateway's short TTL and still bounds a stream that never got one.
"""

from __future__ import annotations

import fakeredis.aioredis
import pytest

from stt.streaming.redis_streams import (
    audio_stream_key,
    control_stream_key,
    result_stream_key,
)
from stt.streaming.schemas import SessionMetadata, SessionStatus
from stt.streaming.session import StreamSession

GATEWAY_TTL_MS = 170_000
RESULT_TTL_S = 3_600


def _session(redis) -> StreamSession:
    metadata = SessionMetadata(
        session_id="w2g-sess",
        tenant_id="t1",
        pipeline_id="p1",
        status=SessionStatus.ACTIVE,
    )
    return StreamSession(
        metadata=metadata,
        redis=redis,
        result_stream_expire_s=RESULT_TTL_S,
        session_metadata_expire_s=86_400,
    )


@pytest.fixture
def redis():
    return fakeredis.aioredis.FakeRedis()


async def test_close_keeps_the_gateways_short_audio_ttl(redis) -> None:
    sid = "w2g-sess"
    await redis.xadd(audio_stream_key(sid), {"seq": "1"})
    await redis.pexpire(audio_stream_key(sid), GATEWAY_TTL_MS)

    await _session(redis).close()

    assert 0 < await redis.pttl(audio_stream_key(sid)) <= GATEWAY_TTL_MS


async def test_close_bounds_an_audio_stream_that_has_no_ttl(redis) -> None:
    sid = "w2g-sess"
    await redis.xadd(audio_stream_key(sid), {"seq": "1"})

    await _session(redis).close()

    assert 0 < await redis.ttl(audio_stream_key(sid)) <= RESULT_TTL_S


async def test_close_still_gives_the_result_and_control_streams_their_ttl(redis) -> None:
    sid = "w2g-sess"
    await redis.xadd(result_stream_key(sid), {"seq": "1"})
    await redis.xadd(control_stream_key(sid), {"cmd": "stop"})

    await _session(redis).close()

    assert RESULT_TTL_S - 5 <= await redis.ttl(result_stream_key(sid)) <= RESULT_TTL_S
    assert RESULT_TTL_S - 5 <= await redis.ttl(control_stream_key(sid)) <= RESULT_TTL_S
