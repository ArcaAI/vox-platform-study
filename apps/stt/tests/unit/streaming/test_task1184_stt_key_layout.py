"""TASK-1184 W5b (OD-6, Q-3) — STT session keys on a Redis Cluster, apps/stt side.

Every key of a session carries the session id as its hash tag: ``stt:{<sid>}:audio|result|control|
session`` — one slot per session, sessions spread over all slots. A session that was live across the
deploy keeps its pre-W5b names (``stt:audio:<sid>``, …) until it ends (W5B-LEGACY-KEYS): recovery
finds its hash under the legacy name and registers it. The gateway applies the same rule
(``stt-stream-keys.ts``), pinned by ``tests/contracts/redis-wire-keys.fixture.json``.
"""

from __future__ import annotations

from hope_env.redis_keys import key_hash_slot

from stt.streaming import redis_streams as rs


def test_a_new_session_is_tagged_one_slot() -> None:
    keys = [
        rs.audio_stream_key("s1"),
        rs.result_stream_key("s1"),
        rs.control_stream_key("s1"),
        rs.session_meta_key("s1"),
    ]
    assert keys == ["stt:{s1}:audio", "stt:{s1}:result", "stt:{s1}:control", "stt:{s1}:session"]
    assert len({key_hash_slot(k) for k in keys}) == 1


def test_a_registered_legacy_session_keeps_its_pre_w5b_names() -> None:
    rs.use_legacy_session_keys("s-old")
    try:
        assert rs.audio_stream_key("s-old") == "stt:audio:s-old"
        assert rs.result_stream_key("s-old") == "stt:result:s-old"
        assert rs.control_stream_key("s-old") == "stt:control:s-old"
        assert rs.session_meta_key("s-old") == "stt:session:s-old"
    finally:
        rs.forget_session_keys("s-old")
    assert rs.audio_stream_key("s-old") == "stt:{s-old}:audio"


def test_session_meta_key_shapes() -> None:
    assert rs.parse_session_meta_key("stt:{abc}:session") == ("abc", False)
    assert rs.parse_session_meta_key("stt:session:abc") == ("abc", True)
    assert rs.parse_session_meta_key("stt:session-removal:retry") is None
    assert rs.parse_session_meta_key("stt:{abc}:audio") is None
    assert rs.SESSION_META_SCAN_PATTERNS == ("stt:{*}:session", "stt:session:*")


async def test_recovery_walks_both_hash_layouts_but_never_takes_a_legacy_session() -> None:
    """Both layouts are still walked, but a pre-W5b session (``stt:session:<sid>``) is never taken
    over — TASK-1184 W8 decision e: its keys share no slot with a lease, so it cannot be fenced.
    It ends on the worker it has."""
    from unittest.mock import AsyncMock, MagicMock

    from stt.streaming.session_manager import SessionManager

    seen: list[str] = []

    async def _scan(cursor: int = 0, match: str | None = None, count: int | None = None):
        seen.append(str(match))
        return 0, (["stt:session:s-legacy"] if match == "stt:session:*" else [])

    mgr = SessionManager.__new__(SessionManager)
    mgr._redis = MagicMock()
    mgr._redis.scan = AsyncMock(side_effect=_scan)
    mgr._redis.hgetall = AsyncMock(
        return_value={}
    )  # nothing to rebuild: only the walk is under test
    try:
        await mgr._recover_sessions()
        assert seen == ["stt:{*}:session", "stt:session:*"]
        mgr._redis.hgetall.assert_not_awaited()  # skipped before it is even read
        assert rs.audio_stream_key("s-legacy") == "stt:{s-legacy}:audio"  # not registered
    finally:
        rs.forget_session_keys("s-legacy")
