"""TASK-1169 AC-19 / AC-20 — the engine-switch controller names PLATFORM_DEFAULTS_OFF.

A session whose gateway-resolved chain left the platform default out (the tenant's
"Follow platform defaults" switch is off) is created with ``platform_defaults_off``.
When a failure that WOULD have armed the auto switch meets a controller with nothing
left to switch to (already on the fallback, or no fallback at all), the controller
reports it ONCE per session through the injected callback. Without the flag nothing
new happens and the switch behaviour is exactly as before.
"""

from __future__ import annotations

from typing import Any

import pytest

from stt.core.exceptions import (
    CloudASRAuthError,
    CloudASRTranscriptionError,
    ConfigurationError,
)
from stt.streaming.engine_switch import EngineSwitchController


class _Rec:
    def __init__(self) -> None:
        self.reports = 0
        self.switches: list[str] = []

    async def build_fallback(self) -> Any:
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
    fallback: str | None = "fb-pipe",
    flagged: bool = True,
    auto: bool = True,
    threshold: int = 2,
) -> EngineSwitchController:
    return EngineSwitchController(
        session_id="sess-1",
        tenant_id="tenant-a",
        primary_pipeline_id="primary-pipe",
        fallback_pipeline_id=fallback,
        build_fallback=rec.build_fallback,
        build_primary=rec.build_primary,
        apply_callable=rec.apply,
        publish_switch=rec.publish,
        auto_switch_enabled=auto,
        consecutive_failure_threshold=threshold,
        platform_defaults_off=flagged,
        on_platform_defaults_off=rec.report,
    )


@pytest.mark.asyncio
async def test_immediate_class_failure_on_the_fallback_reports_at_once():
    rec = _Rec()
    ctrl = _ctrl(rec)
    assert await ctrl.record_failure(CloudASRAuthError("k")) is True  # primary → fallback
    assert rec.reports == 0

    assert await ctrl.record_failure(CloudASRAuthError("k")) is False

    assert rec.reports == 1
    assert ctrl.platform_defaults_off_reported is True


@pytest.mark.asyncio
async def test_threshold_class_on_the_fallback_reports_only_after_n_in_a_row():
    rec = _Rec()
    ctrl = _ctrl(rec, threshold=3)
    await ctrl.record_failure(CloudASRAuthError("k"))  # switch to the fallback

    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))
    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))
    assert rec.reports == 0
    ctrl.record_success()  # a clean utterance resets the run
    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))
    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))
    assert rec.reports == 0
    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))

    assert rec.reports == 1


@pytest.mark.asyncio
async def test_no_fallback_reports_when_the_primary_failure_would_have_armed():
    rec = _Rec()
    ctrl = _ctrl(rec, fallback=None, threshold=2)

    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))
    assert rec.reports == 0
    await ctrl.record_failure(CloudASRTranscriptionError("5xx"))

    assert rec.reports == 1
    assert rec.switches == []


@pytest.mark.asyncio
async def test_reports_once_per_session_however_many_failures_follow():
    rec = _Rec()
    ctrl = _ctrl(rec, fallback=None)

    for _ in range(6):
        await ctrl.record_failure(CloudASRAuthError("k"))

    assert rec.reports == 1


@pytest.mark.asyncio
async def test_an_ignore_class_failure_never_reports():
    rec = _Rec()
    ctrl = _ctrl(rec, fallback=None)

    for _ in range(5):
        await ctrl.record_failure(ConfigurationError("not an engine failure"))

    assert rec.reports == 0


@pytest.mark.asyncio
async def test_a_failure_that_still_has_a_fallback_switches_and_does_not_report():
    rec = _Rec()
    ctrl = _ctrl(rec)

    assert await ctrl.record_failure(CloudASRAuthError("k")) is True

    assert rec.reports == 0
    assert ctrl.platform_defaults_off_reported is False


@pytest.mark.asyncio
async def test_a_failing_report_callback_never_breaks_the_failure_path():
    async def _boom() -> None:
        raise RuntimeError("redis down")

    rec = _Rec()
    ctrl = _ctrl(rec, fallback=None)
    ctrl._on_platform_defaults_off = _boom  # noqa: SLF001 — inject the failure

    assert await ctrl.record_failure(CloudASRAuthError("k")) is False
    assert ctrl.platform_defaults_off_reported is True


# --- AC-20: without the flag (or with auto-switch off) nothing new happens -------------


@pytest.mark.asyncio
async def test_without_the_flag_nothing_is_reported():
    rec = _Rec()
    ctrl = _ctrl(rec, fallback=None, flagged=False)

    for _ in range(5):
        assert await ctrl.record_failure(CloudASRAuthError("k")) is False

    assert rec.reports == 0
    assert ctrl.platform_defaults_off_reported is False


@pytest.mark.asyncio
async def test_without_the_flag_the_switch_behaviour_is_unchanged():
    rec = _Rec()
    ctrl = _ctrl(rec, flagged=False, threshold=2)

    assert await ctrl.record_failure(CloudASRTranscriptionError("5xx")) is False
    assert await ctrl.record_failure(CloudASRTranscriptionError("5xx")) is True
    assert await ctrl.record_failure(CloudASRAuthError("k")) is False

    assert rec.switches == ["fallback"]
    assert rec.reports == 0


@pytest.mark.asyncio
async def test_auto_switch_off_never_reports_even_when_flagged():
    rec = _Rec()
    ctrl = _ctrl(rec, fallback=None, auto=False)

    await ctrl.record_failure(CloudASRAuthError("k"))

    assert rec.reports == 0


# --- claim (the duplex path's own error entry) ------------------------------------------


@pytest.mark.asyncio
async def test_claim_is_true_once_only_when_nothing_is_left():
    rec = _Rec()
    with_fallback = _ctrl(rec)
    assert with_fallback.claim_platform_defaults_off() is False  # a fallback is still there

    ctrl = _ctrl(rec, fallback=None)
    assert ctrl.claim_platform_defaults_off() is True
    assert ctrl.claim_platform_defaults_off() is False
    assert rec.reports == 0  # a claim publishes nothing itself

    assert _ctrl(rec, fallback=None, flagged=False).claim_platform_defaults_off() is False
