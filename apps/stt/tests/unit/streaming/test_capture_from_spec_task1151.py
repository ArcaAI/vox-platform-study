"""TASK-1151 — the resolved spec decides what a session stores and registers.

The flags used to come from the pipeline YAML, and nothing replaced them when the resolved spec
took over (TASK-861), so `_dual_capture` was always off and no recording was ever registered. These
tests go through `bundle_from_resolved` on purpose: the older tests set `_dual_capture` directly,
which is why they stayed green.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest

from stt.pipeline.spec import ResolvedAsrSpec, bundle_from_resolved, pipeline_config_from_bundle
from stt.streaming.session_manager import SessionManager
from tests.helpers.resolved_spec import resolved_spec


def _manager() -> SessionManager:
    return SessionManager.__new__(SessionManager)


def _flags(capture: dict[str, bool] | None):
    spec = resolved_spec()
    if capture is not None:
        spec["capture"] = capture
    bundle = bundle_from_resolved(spec)
    config = pipeline_config_from_bundle(bundle, bundle.runtime_key)
    return _manager()._resolve_dual_capture(config.spec)


@pytest.mark.parametrize(
    ("capture", "raw", "processed"),
    [
        ({"raw": True, "processed": True}, True, True),
        ({"raw": True, "processed": False}, True, False),
        ({"raw": False, "processed": True}, False, True),
        ({"raw": False, "processed": False}, False, False),
    ],
)
def test_spec_capture_becomes_the_session_flags(
    capture: dict[str, bool], raw: bool, processed: bool
) -> None:
    flags = _flags(capture)
    assert (flags.capture_raw, flags.capture_processed) == (raw, processed)
    assert flags.enabled is (raw or processed)


def test_a_spec_with_no_capture_is_accepted_and_captures_nothing() -> None:
    flags = _flags(None)
    assert (flags.enabled, flags.capture_raw, flags.capture_processed) == (False, False, False)


def test_every_engine_in_the_chain_carries_the_flags() -> None:
    """A session that starts or recovers on a fallback engine must not lose its recording."""
    spec = resolved_spec()
    spec["capture"] = {"raw": True, "processed": True}
    bundle = bundle_from_resolved(spec)
    assert len(bundle.pipeline_specs) >= 2
    for pipeline_spec in bundle.pipeline_specs.values():
        flags = _manager()._resolve_dual_capture(pipeline_spec)
        assert (flags.capture_raw, flags.capture_processed) == (True, True)


def test_an_absent_capture_is_omitted_from_the_dump() -> None:
    dumped = ResolvedAsrSpec.model_validate(resolved_spec()).model_dump(by_alias=True, mode="json")
    assert "capture" not in dumped


def test_capture_rejects_unknown_members() -> None:
    spec = resolved_spec()
    spec["capture"] = {"raw": True, "processed": True, "video": True}
    with pytest.raises(ValueError):
        bundle_from_resolved(spec)


@pytest.mark.asyncio
async def test_a_session_built_from_the_spec_registers_its_recording() -> None:
    """The whole seam: wire spec -> flags -> `_register_dual_capture` -> gateway."""
    spec = resolved_spec()
    spec["capture"] = {"raw": True, "processed": False}
    bundle = bundle_from_resolved(spec)
    config = pipeline_config_from_bundle(bundle, bundle.runtime_key)

    mgr = _manager()
    mgr._dual_capture = {"s1": mgr._resolve_dual_capture(config.spec)}
    gateway = MagicMock()
    gateway.create_audio_recording = AsyncMock(return_value={"id": "ar-1"})
    mgr._get_api_client = MagicMock(return_value=gateway)
    mgr._register_capture_media = AsyncMock(return_value=("media-1", "opus"))

    session = MagicMock()
    session.session_id = "s1"
    session.consultation_id = "c1"
    session.tenant_id = "t1"
    session.sample_rate = 16000
    session.total_duration_seconds = 1.0
    session.audio_buffer = bytearray(b"\x00\x00")
    session.processed_audio_buffer = bytearray()

    await mgr._register_dual_capture(session, "s3://b/raw/complete.wav", None)

    gateway.create_audio_recording.assert_awaited_once()
    kwargs = gateway.create_audio_recording.await_args.kwargs
    assert kwargs["consultation_id"] == "c1"
    assert kwargs["raw_media_id"] == "media-1"
    assert kwargs["stt_session_id"] == "s1"
