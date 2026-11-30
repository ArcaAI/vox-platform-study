"""TASK-1171 AC-16 / AC-17 — a duplex session already ON its fallback loses that stream.

A session can only be on a duplex engine through create-time assembly, so one that
opened on its fallback (``start_on="fallback"``, or the primary failed to assemble) and
then loses that duplex stream has no engine left. It used to be swallowed by the
duplicate-outage guard, leaving captions frozen and the dead socket registered. Now the
socket is unregistered and one error entry is published: coded PLATFORM_DEFAULTS_OFF for
a flagged session with auto-switch on (once per session), uncoded otherwise.

A failure that arrives after a switch AWAY from the duplex engine (the duplex is no
longer registered) still publishes nothing.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from test_session_manager_start_on import _create, _make_manager  # noqa: E402

from stt.core.exceptions import CloudASRTranscriptionError
from stt.streaming.engine_switch import PLATFORM_DEFAULTS_OFF_CODE
from stt.streaming.session_manager import SessionManager


async def _on_duplex_fallback(*, flagged: bool, auto: bool = True) -> MagicMock:
    mgr = _make_manager()
    await _create(
        mgr,
        fallback_pipeline_id="fb-pipe",
        start_on="fallback",
        auto_switch_enabled=auto,
        **({"platform_defaults_off": True} if flagged else {}),
    )
    assert mgr._switch_controllers["s1"].switched is True
    mgr._publishers["s1"].publish_error = AsyncMock()
    mgr._duplex_sessions = {"s1": MagicMock()}
    mgr._duplex_utterance_indices = {}
    return mgr


def _fatal() -> CloudASRTranscriptionError:
    return CloudASRTranscriptionError("sarvam fatal stream error (1011): closed")


@pytest.mark.asyncio
async def test_flagged_duplex_fallback_failure_unregisters_and_publishes_one_coded_entry():
    mgr = await _on_duplex_fallback(flagged=True)

    await SessionManager._handle_duplex_failure(mgr, "s1", _fatal())

    assert "s1" not in mgr._duplex_sessions
    publish = mgr._publishers["s1"].publish_error
    publish.assert_awaited_once()
    assert publish.await_args.kwargs == {"code": PLATFORM_DEFAULTS_OFF_CODE}
    assert "no other" in publish.await_args.args[0].lower()
    assert mgr._switch_controllers["s1"].platform_defaults_off_reported is True
    mgr._redis.hset.assert_any_await("stt:{s1}:session", "platform_defaults_off_reported", "1")


@pytest.mark.asyncio
async def test_unflagged_duplex_fallback_failure_gets_an_uncoded_entry():
    mgr = await _on_duplex_fallback(flagged=False)

    await SessionManager._handle_duplex_failure(mgr, "s1", _fatal())

    assert "s1" not in mgr._duplex_sessions
    publish = mgr._publishers["s1"].publish_error
    publish.assert_awaited_once()
    assert publish.await_args.kwargs == {}


@pytest.mark.asyncio
async def test_flagged_with_auto_switch_off_gets_an_uncoded_entry():
    mgr = await _on_duplex_fallback(flagged=True, auto=False)

    await SessionManager._handle_duplex_failure(mgr, "s1", _fatal())

    publish = mgr._publishers["s1"].publish_error
    publish.assert_awaited_once()
    assert publish.await_args.kwargs == {}


@pytest.mark.asyncio
async def test_the_same_outage_seen_twice_publishes_once():
    mgr = await _on_duplex_fallback(flagged=True)

    await SessionManager._handle_duplex_failure(mgr, "s1", _fatal())
    await SessionManager._handle_duplex_failure(mgr, "s1", _fatal())

    mgr._publishers["s1"].publish_error.assert_awaited_once()


@pytest.mark.asyncio
async def test_failure_after_a_switch_away_from_the_duplex_publishes_nothing():
    # AC-17 — switched to the fallback, and the duplex engine is no longer registered.
    mgr = await _on_duplex_fallback(flagged=True)
    mgr._duplex_sessions = {}

    await SessionManager._handle_duplex_failure(mgr, "s1", _fatal())

    mgr._publishers["s1"].publish_error.assert_not_awaited()
    assert mgr._switch_controllers["s1"].platform_defaults_off_reported is False
