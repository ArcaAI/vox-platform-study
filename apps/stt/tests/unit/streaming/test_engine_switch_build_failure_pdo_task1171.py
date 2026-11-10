"""TASK-1171 AC-15 / AC-14 (controller side) — a fallback that fails to BUILD is reported.

On a flagged session with auto-switch on, an ARMED auto switch (immediate class at once,
threshold class after N in a row) whose fallback build raises means nothing is left:
the controller claims and reports PLATFORM_DEFAULTS_OFF once, then re-raises the build
error so callers keep today's "switch attempt failed" log. The session stays on the
primary. A manual switch never reports; an unflagged session is unchanged. A controller
seeded as "already reported" (recovered after a crash) never reports again.
"""

from __future__ import annotations

from typing import Any

import pytest

from stt.core.exceptions import CloudASRAuthError, CloudASRTranscriptionError
from stt.streaming.engine_switch import EngineSwitchController


class _Rec:
    def __init__(self, *, build_ok: bool = False) -> None:
        self.reports = 0
        self.switches: list[str] = []
        self.build_calls = 0
        self._build_ok = build_ok

    async def build_fallback(self) -> Any:
        self.build_calls += 1
        if not self._build_ok:
            raise RuntimeError("fallback build failed")
        return "fallback-binding"

    async def build_primary(self) -> Any:
        return "primary-binding"

    def apply(self, binding: Any, pipeline_id: str | None = None) -> None:
        pass

    async def publish(self, frm: str, to: str, reason: str, active: str, idx: int | None) -> None:
        self.switches.append(active)

    async def report(self) -> None:
        self.reports += 1


def _ctrl(
    rec: _Rec,
    *,
    flagged: bool = True,
    auto: bool = True,
    threshold: int = 2,
    reported: bool = False,
) -> EngineSwitchController:
    return EngineSwitchController(
        session_id="sess-1",
        tenant_id="tenant-a",
        primary_pipeline_id="primary-pipe",
        fallback_pipeline_id="fb-pipe",
        build_fallback=rec.build_fallback,
        build_primary=rec.build_primary,
        apply_callable=rec.apply,
        publish_switch=rec.publish,
        auto_switch_enabled=auto,
        consecutive_failure_threshold=threshold,
        manual_switch_cooldown_s=0.0,
        platform_defaults_off=flagged,
        on_platform_defaults_off=rec.report,
        platform_defaults_off_reported=reported,
    )


@pytest.mark.asyncio
async def test_immediate_class_build_failure_reports_once_then_reraises():
    rec = _Rec()
    ctrl = _ctrl(rec)

    with pytest.raises(RuntimeError, match="fallback build failed"):
        await ctrl.record_failure(CloudASRAuthError("bad key"))

    assert rec.reports == 1
    assert ctrl.platform_defaults_off_reported is True
    assert ctrl.switched is False
    assert rec.switches == []


@pytest.mark.asyncio
async def test_threshold_class_reports_only_when_the_switch_arms():
    rec = _Rec()
    ctrl = _ctrl(rec, threshold=2)

    assert await ctrl.record_failure(CloudASRTranscriptionError("blip")) is False
    assert rec.build_calls == 0 and rec.reports == 0

    with pytest.raises(RuntimeError):
        await ctrl.record_failure(CloudASRTranscriptionError("blip"))
    assert rec.reports == 1
    assert ctrl.switched is False


@pytest.mark.asyncio
async def test_repeated_build_failures_report_once_and_a_later_build_still_switches():
    rec = _Rec()
    ctrl = _ctrl(rec)

    for _ in range(3):
        with pytest.raises(RuntimeError):
            await ctrl.record_failure(CloudASRAuthError("bad key"))
    assert rec.build_calls == 3
    assert rec.reports == 1

    rec._build_ok = True
    assert await ctrl.record_failure(CloudASRAuthError("bad key")) is True
    assert ctrl.switched is True
    assert rec.reports == 1


@pytest.mark.asyncio
async def test_manual_switch_build_failure_never_reports():
    rec = _Rec()
    ctrl = _ctrl(rec)

    with pytest.raises(RuntimeError):
        await ctrl.switch_manual("fallback")

    assert rec.reports == 0
    assert ctrl.platform_defaults_off_reported is False


@pytest.mark.asyncio
async def test_unflagged_build_failure_raises_and_reports_nothing():
    rec = _Rec()
    ctrl = _ctrl(rec, flagged=False)

    with pytest.raises(RuntimeError):
        await ctrl.record_failure(CloudASRAuthError("bad key"))

    assert rec.reports == 0
    assert ctrl.platform_defaults_off_reported is False


@pytest.mark.asyncio
async def test_a_failing_report_callback_does_not_mask_the_build_error():
    rec = _Rec()

    async def _boom() -> None:
        raise ConnectionError("redis down")

    ctrl = _ctrl(rec)
    ctrl._on_platform_defaults_off = _boom

    with pytest.raises(RuntimeError, match="fallback build failed"):
        await ctrl.record_failure(CloudASRAuthError("bad key"))


@pytest.mark.asyncio
async def test_seeded_as_reported_never_reports_again():
    rec = _Rec()
    ctrl = _ctrl(rec, reported=True)
    assert ctrl.platform_defaults_off_reported is True

    with pytest.raises(RuntimeError):
        await ctrl.record_failure(CloudASRAuthError("bad key"))
    assert rec.reports == 0
    assert ctrl.claim_platform_defaults_off() is False


@pytest.mark.asyncio
async def test_seeded_as_reported_on_nothing_left_never_reports_again():
    rec = _Rec(build_ok=True)
    ctrl = EngineSwitchController(
        session_id="sess-1",
        tenant_id="tenant-a",
        primary_pipeline_id="primary-pipe",
        fallback_pipeline_id=None,
        build_fallback=rec.build_fallback,
        apply_callable=rec.apply,
        publish_switch=rec.publish,
        platform_defaults_off=True,
        on_platform_defaults_off=rec.report,
        platform_defaults_off_reported=True,
    )
    await ctrl.record_failure(CloudASRAuthError("bad key"))
    assert rec.reports == 0
