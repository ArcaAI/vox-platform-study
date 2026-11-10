"""TASK-1171 AC-12 — the session hash carries the PLATFORM_DEFAULTS_OFF flag and governance.

A flagged session persists ``platform_defaults_off="1"`` plus the EFFECTIVE auto-switch
governance (``auto_switch_enabled``, ``consecutive_failure_threshold``), so crash recovery
rebuilds the switch controller the session was created with. "Already reported" is a
fourth field. An unflagged session writes no flag key, and a hash written before this
change (no keys) reads as ``False`` / ``None`` / ``None`` / ``False``.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from test_session_manager_start_on import _make_manager  # noqa: E402

from stt.streaming.schemas import SessionMetadata
from stt.streaming.session_manager import SessionManager
from tests.helpers.resolved_spec import resolved_spec


def _meta(**kw) -> SessionMetadata:
    return SessionMetadata(session_id="s1", tenant_id="t1", pipeline_id="p", **kw)


def test_flag_governance_and_reported_round_trip():
    meta = _meta(
        platform_defaults_off=True,
        platform_defaults_off_reported=True,
        auto_switch_enabled=False,
        consecutive_failure_threshold=5,
    )
    d = meta.to_redis_dict()
    assert d["platform_defaults_off"] == "1"
    assert d["platform_defaults_off_reported"] == "1"
    assert d["auto_switch_enabled"] == "0"
    assert d["consecutive_failure_threshold"] == "5"

    restored = SessionMetadata.from_redis_dict(dict(d))
    assert restored.platform_defaults_off is True
    assert restored.platform_defaults_off_reported is True
    assert restored.auto_switch_enabled is False
    assert restored.consecutive_failure_threshold == 5


def test_auto_switch_on_round_trips_as_one():
    d = _meta(auto_switch_enabled=True, consecutive_failure_threshold=2).to_redis_dict()
    assert d["auto_switch_enabled"] == "1"
    assert SessionMetadata.from_redis_dict(d).auto_switch_enabled is True


def test_unflagged_session_writes_no_flag_keys():
    d = _meta().to_redis_dict()
    for key in (
        "platform_defaults_off",
        "platform_defaults_off_reported",
        "auto_switch_enabled",
        "consecutive_failure_threshold",
    ):
        assert key not in d


def test_a_hash_written_before_task1171_reads_as_todays_defaults():
    old = {
        b"session_id": b"s1",
        b"tenant_id": b"t1",
        b"pipeline_id": b"p",
        b"status": b"active",
    }
    meta = SessionMetadata.from_redis_dict(old)
    assert meta.platform_defaults_off is False
    assert meta.platform_defaults_off_reported is False
    assert meta.auto_switch_enabled is None
    assert meta.consecutive_failure_threshold is None


def test_a_garbled_threshold_reads_as_absent_rather_than_breaking_recovery():
    d = _meta().to_redis_dict()
    d["consecutive_failure_threshold"] = "not-a-number"
    assert SessionMetadata.from_redis_dict(d).consecutive_failure_threshold is None


async def _created_metadata(**overrides) -> SessionMetadata:
    mgr = _make_manager()
    kwargs = {"session_id": "s1", "tenant_id": "t1", "resolved_spec": resolved_spec()}
    kwargs.update(overrides)
    with (
        patch("stt.streaming.session_manager.StreamSession") as session_cls,
        patch("stt.streaming.session_manager.IngestionConsumer") as consumer_cls,
        patch("stt.streaming.session_manager.ControlListener") as listener_cls,
    ):
        session_cls.return_value.force_persist = AsyncMock()
        consumer_cls.return_value.start = AsyncMock()
        listener_cls.return_value.start = AsyncMock()
        await SessionManager.create_session(mgr, **kwargs)
    return session_cls.call_args.kwargs["metadata"]


@pytest.mark.asyncio
async def test_create_persists_the_flag_and_the_effective_governance_from_the_spec():
    meta = await _created_metadata(platform_defaults_off=True)
    d = meta.to_redis_dict()
    assert d["platform_defaults_off"] == "1"
    # The fixture spec: autoSwitch true, switchAfterConsecutiveFailures 2.
    assert d["auto_switch_enabled"] == "1"
    assert d["consecutive_failure_threshold"] == "2"
    assert "platform_defaults_off_reported" not in d


@pytest.mark.asyncio
async def test_create_persists_explicit_governance_over_the_spec():
    meta = await _created_metadata(auto_switch_enabled=False, consecutive_failure_threshold=4)
    d = meta.to_redis_dict()
    assert "platform_defaults_off" not in d
    assert d["auto_switch_enabled"] == "0"
    assert d["consecutive_failure_threshold"] == "4"
