"""TASK-1184 W2d (E-4 §6.4) — the SessionManager is built from the PLATFORM's knobs at boot.

E-4: `initialize_streaming()` built the SessionManager — which copies its knobs
(`audioTrimIntervalS`, reaper, session timeout, heartbeat, inference queue, tail
wait, snapshot, pause …) from `get_settings()` once, at construction — BEFORE the
lifespan pulled the control plane. STT logged the SYSTEM value as "applied" while
the manager kept its bootstrap default (trimming stayed at 30 s with the platform
key set to 0). The pull now runs first, so the manager is built from what the
platform says.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest


@pytest.mark.asyncio
async def test_the_control_plane_is_pulled_before_the_session_manager_is_built():
    from fastapi import FastAPI

    from stt.main import lifespan

    order: list[str] = []

    async def _pull():
        order.append("control_plane_pull")
        return []

    async def _streaming():
        order.append("initialize_streaming")

    with (
        patch("stt.main.initialize_redis", new_callable=AsyncMock),
        patch("stt.main.initialize_minio", new_callable=AsyncMock),
        patch("stt.main.initialize_streaming", side_effect=_streaming),
        patch("stt.core.runtime_limits.refresh_settings_from_control_plane", side_effect=_pull),
        patch("stt.main.shutdown_streaming", new_callable=AsyncMock),
        patch("stt.main._configure_torch_threading"),
        patch("stt.main.close_redis", new_callable=AsyncMock),
        patch("stt.main.close_minio", new_callable=AsyncMock),
        patch("stt.main.get_streaming_redis_client", return_value=None),
        patch("stt.main.get_streaming_session_manager", return_value=MagicMock()),
        patch("stt.main.settings") as mock_settings,
    ):
        mock_settings.app_version = "test"
        mock_settings.preload_pipelines = ""
        async with lifespan(FastAPI()):
            pass

    assert order.index("control_plane_pull") < order.index("initialize_streaming"), order


def test_a_manager_built_after_the_pull_carries_the_platform_values():
    """The SessionManager reads `get_settings()` at construction: what the pull
    overlaid there is what it keeps (the E-4 symptom was `audioTrimIntervalS`)."""
    from stt.core.config.settings import get_settings
    from stt.streaming.session_manager import SessionManager

    settings = get_settings()
    fields = {
        "streaming_audio_trim_interval_s": 0.0,
        "streaming_reaper_interval_s": 7,
        "streaming_session_timeout_s": 91,
        "streaming_worker_heartbeat_s": 3,
        "streaming_snapshot_interval_s": 11.0,
        "streaming_pause_max_s": 123,
    }
    saved = {name: getattr(settings, name) for name in fields}
    try:
        for name, value in fields.items():
            object.__setattr__(settings, name, value)
        manager = SessionManager(redis=MagicMock(), profile=MagicMock(max_concurrent_streams=4))
        assert manager._audio_trim_interval_s == 0.0
        assert manager._reaper_interval_s == 7
        assert manager._session_timeout_s == 91
        assert manager._heartbeat_interval_s == 3
        assert manager._snapshot_interval_s == 11.0
        assert manager._pause_max_s == 123
    finally:
        for name, value in saved.items():
            object.__setattr__(settings, name, value)
