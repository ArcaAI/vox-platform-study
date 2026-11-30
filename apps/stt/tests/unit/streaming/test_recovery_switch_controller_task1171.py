"""TASK-1171 AC-13 / AC-14 — a recovered session gets its switch controller back.

``_recover_sessions`` used to rebuild everything but the ``EngineSwitchController``, so a
session lost auto-switch, the PLATFORM_DEFAULTS_OFF report and its duplex failure route
after a worker crash. It now rebuilds one wired with the spec's first fallback, the
persisted governance (else the spec's), the persisted flag and the persisted
"already reported" mark. A hash written before TASK-1171 recovers unflagged with the
spec's governance.
"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from test_session_manager_start_on import _make_manager  # noqa: E402

from stt.core.exceptions import CloudASRAuthError
from stt.streaming.engine_switch import (
    PLATFORM_DEFAULTS_OFF_CODE,
    PLATFORM_DEFAULTS_OFF_MESSAGE,
)
from stt.streaming.schemas import SessionMetadata, SessionStatus
from stt.streaming.session_manager import SessionManager
from tests.helpers.resolved_spec import resolved_spec


async def _recover(fallback: object = "fb-pipe", **meta_fields) -> MagicMock:
    mgr = _make_manager()
    spec = (
        resolved_spec(primary="primary-pipe", fallback=fallback)
        if fallback is not None
        else resolved_spec(primary="primary-pipe", fallback=None)
    )
    meta = SessionMetadata(
        session_id="s1",
        tenant_id="t1",
        pipeline_id="primary-pipe",
        status=SessionStatus.ACTIVE,
        resolved_spec_json=json.dumps(spec),
        **meta_fields,
    )
    runtime = MagicMock()
    runtime.publisher = AsyncMock()
    mgr._assemble_session_runtime = AsyncMock(return_value=runtime)
    mgr._redis = MagicMock()
    mgr._redis.scan = AsyncMock(return_value=(0, ["stt:{s1}:session"]))
    mgr._redis.hgetall = AsyncMock(return_value=dict(meta.to_redis_dict()))
    mgr._redis.exists = AsyncMock(return_value=0)
    mgr._redis.hset = AsyncMock()

    with (
        patch("stt.streaming.session_manager.StreamSession") as session_cls,
        patch("stt.streaming.session_manager.IngestionConsumer") as consumer_cls,
        patch("stt.streaming.session_manager.ControlListener") as listener_cls,
    ):
        session_cls.return_value.force_persist = AsyncMock()
        consumer_cls.return_value.start = AsyncMock()
        listener_cls.return_value.start = AsyncMock()
        await SessionManager._recover_sessions(mgr)
    return mgr


@pytest.mark.asyncio
async def test_recovery_registers_a_controller_with_the_persisted_governance_and_flag():
    mgr = await _recover(
        platform_defaults_off=True,
        auto_switch_enabled=False,
        consecutive_failure_threshold=5,
    )
    ctrl = mgr._switch_controllers["s1"]
    assert ctrl._fallback_pipeline_id == "fb-pipe"
    assert ctrl._primary_pipeline_id == "primary-pipe"
    assert ctrl._auto_switch_enabled is False
    assert ctrl._threshold == 5
    assert ctrl._platform_defaults_off is True
    assert ctrl.platform_defaults_off_reported is False
    assert ctrl.switched is False


@pytest.mark.asyncio
async def test_a_session_persisted_before_task1171_recovers_unflagged_with_the_spec_governance():
    mgr = await _recover()
    ctrl = mgr._switch_controllers["s1"]
    assert ctrl._fallback_pipeline_id == "fb-pipe"
    # The fixture spec: autoSwitch true, switchAfterConsecutiveFailures 2.
    assert ctrl._auto_switch_enabled is True
    assert ctrl._threshold == 2
    assert ctrl._platform_defaults_off is False


@pytest.mark.asyncio
async def test_recovered_flagged_session_whose_chain_runs_out_publishes_one_coded_entry():
    mgr = await _recover(
        fallback=None,
        platform_defaults_off=True,
        auto_switch_enabled=True,
        consecutive_failure_threshold=2,
    )
    ctrl = mgr._switch_controllers["s1"]
    publisher = mgr._publishers["s1"]

    for _ in range(3):
        await ctrl.record_failure(CloudASRAuthError("bad key"))

    publisher.publish_error.assert_awaited_once_with(
        PLATFORM_DEFAULTS_OFF_MESSAGE, code=PLATFORM_DEFAULTS_OFF_CODE
    )
    # OQ-4 — the claim is persisted so a second crash does not report twice.
    mgr._redis.hset.assert_any_await("stt:{s1}:session", "platform_defaults_off_reported", "1")


@pytest.mark.asyncio
async def test_recovered_session_that_already_reported_publishes_nothing_more():
    mgr = await _recover(
        fallback=None,
        platform_defaults_off=True,
        platform_defaults_off_reported=True,
        auto_switch_enabled=True,
        consecutive_failure_threshold=2,
    )
    ctrl = mgr._switch_controllers["s1"]
    assert ctrl.platform_defaults_off_reported is True

    for _ in range(3):
        await ctrl.record_failure(CloudASRAuthError("bad key"))

    mgr._publishers["s1"].publish_error.assert_not_awaited()
