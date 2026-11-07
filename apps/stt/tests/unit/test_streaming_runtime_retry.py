"""TASK-1126 — the streaming module starts late, once, and says so while it is not up.

`hope-stt` used to start streaming exactly once, in the lifespan. A Redis outage at that
moment left streaming off for the life of the pod: the pod later reported ready and every
live session was refused. These tests pin the recovery (retry until started), the
single-start guarantee, the shutdown of the retry task, and the visibility surface
(`/health` message, the `stt_streaming_module_up` gauge, the `stt.streaming.init_retry`
event).
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from prometheus_client import REGISTRY
from structlog.testing import capture_logs

import stt.streaming._runtime as rt
from stt.core.config.settings import get_settings
from stt.streaming._runtime import (
    clear_runtime,
    get_session_manager,
    initialize_streaming,
    run_streaming_init_retry,
    streaming_init_status,
)


@pytest.fixture(autouse=True)
def _clean_runtime():
    clear_runtime()
    yield
    clear_runtime()


@pytest.fixture
def retry_timing(monkeypatch):
    """Interval 5s, cap 20s — values the control plane would serve, set on the live settings."""
    settings = get_settings()
    monkeypatch.setattr(settings, "streaming_init_retry_interval_s", 5.0)
    monkeypatch.setattr(settings, "streaming_init_retry_max_interval_s", 20.0)
    return settings


class _FlakyRedis:
    """A Redis client whose first ``fail_pings`` pings raise, then recovers."""

    def __init__(self, fail_pings: int) -> None:
        self.fail_pings = fail_pings
        self.pings = 0
        self.aclose = AsyncMock()
        self.connection_pool = MagicMock(max_connections=100)

    async def ping(self) -> None:
        self.pings += 1
        if self.pings <= self.fail_pings:
            raise ConnectionError("redis down")


def _patched_runtime(redis_client, managers: list):
    """Patch the three collaborators ``initialize_streaming`` builds its module from."""
    profile = MagicMock(platform="cpu", asr_device="cpu", max_concurrent_streams=5)

    def _make_manager(**_kwargs):
        mgr = AsyncMock()
        managers.append(mgr)
        return mgr

    return (
        patch("stt.streaming._runtime.SessionManager", side_effect=_make_manager),
        patch("redis.asyncio.from_url", return_value=redis_client),
        patch("stt.streaming.execution_profile.detect_execution_profile", return_value=profile),
    )


def _gauge() -> float | None:
    return REGISTRY.get_sample_value("stt_streaming_module_up")


class TestRetryUntilStarted:
    @pytest.mark.asyncio
    async def test_recovers_when_redis_comes_back(self, retry_timing):
        """AC-1: the start fails, Redis recovers, the NEXT attempt starts streaming."""
        redis_client = _FlakyRedis(fail_pings=2)
        managers: list = []
        delays: list[float] = []

        async def fake_sleep(seconds: float) -> None:
            delays.append(seconds)

        p_mgr, p_redis, p_profile = _patched_runtime(redis_client, managers)
        with p_mgr, p_redis, p_profile:
            await initialize_streaming()  # the lifespan's one shot — fails
            assert get_session_manager() is None
            assert _gauge() == 0

            await run_streaming_init_retry(sleep=fake_sleep)

        assert get_session_manager() is managers[0]
        assert len(managers) == 1
        assert _gauge() == 1
        # One failed retry (ping 2), one that started (ping 3): two sleeps, backing off.
        assert delays == [5.0, 10.0]

    @pytest.mark.asyncio
    async def test_back_off_is_capped(self, retry_timing):
        """The delay doubles from the served interval and stops at the served cap."""
        redis_client = _FlakyRedis(fail_pings=6)
        delays: list[float] = []

        async def fake_sleep(seconds: float) -> None:
            delays.append(seconds)

        p_mgr, p_redis, p_profile = _patched_runtime(redis_client, [])
        with p_mgr, p_redis, p_profile:
            await run_streaming_init_retry(sleep=fake_sleep)

        assert delays == [5.0, 10.0, 20.0, 20.0, 20.0, 20.0, 20.0]

    @pytest.mark.asyncio
    async def test_a_floor_stops_a_zero_interval_from_spinning(self, monkeypatch):
        """A served 0 (or negative) interval must not turn the loop into a busy spin."""
        settings = get_settings()
        monkeypatch.setattr(settings, "streaming_init_retry_interval_s", 0.0)
        monkeypatch.setattr(settings, "streaming_init_retry_max_interval_s", 0.0)
        delays: list[float] = []

        async def fake_sleep(seconds: float) -> None:
            delays.append(seconds)

        p_mgr, p_redis, p_profile = _patched_runtime(_FlakyRedis(fail_pings=1), [])
        with p_mgr, p_redis, p_profile:
            await run_streaming_init_retry(sleep=fake_sleep)

        assert delays and all(d > 0 for d in delays)

    @pytest.mark.asyncio
    async def test_a_failed_manager_start_is_retried_not_left_half_built(self, retry_timing):
        """``SessionManager.start()`` raising must not leave a manager that looks started."""
        redis_client = _FlakyRedis(fail_pings=0)
        managers: list = []
        starts = {"n": 0}

        def _make_manager(**_kwargs):
            mgr = AsyncMock()

            async def _start() -> None:
                starts["n"] += 1
                if starts["n"] == 1:
                    raise RuntimeError("recovery scan failed")

            mgr.start = _start
            managers.append(mgr)
            return mgr

        async def fake_sleep(seconds: float) -> None:
            return None

        profile = MagicMock(platform="cpu", asr_device="cpu", max_concurrent_streams=5)
        with (
            patch("stt.streaming._runtime.SessionManager", side_effect=_make_manager),
            patch("redis.asyncio.from_url", return_value=redis_client),
            patch("stt.streaming.execution_profile.detect_execution_profile", return_value=profile),
        ):
            with pytest.raises(RuntimeError):
                await initialize_streaming()
            assert get_session_manager() is None  # not published half-started

            await run_streaming_init_retry(sleep=fake_sleep)

        assert get_session_manager() is managers[1]


class TestSingleStart:
    @pytest.mark.asyncio
    async def test_concurrent_starts_build_one_manager(self, retry_timing):
        """AC-2: the lifespan and the retry task racing yield exactly one SessionManager."""
        redis_client = _FlakyRedis(fail_pings=0)
        managers: list = []

        profile = MagicMock(platform="cpu", asr_device="cpu", max_concurrent_streams=5)

        def _make_manager(**_kwargs):
            mgr = AsyncMock()

            async def _slow_start() -> None:
                await asyncio.sleep(0.01)  # a window in which the other caller can arrive

            mgr.start = _slow_start
            managers.append(mgr)
            return mgr

        with (
            patch("stt.streaming._runtime.SessionManager", side_effect=_make_manager),
            patch("redis.asyncio.from_url", return_value=redis_client),
            patch("stt.streaming.execution_profile.detect_execution_profile", return_value=profile),
        ):
            await asyncio.gather(initialize_streaming(), initialize_streaming())

        assert len(managers) == 1
        assert get_session_manager() is managers[0]


class TestVisibility:
    @pytest.mark.asyncio
    async def test_status_names_last_error_type_and_attempts(self, retry_timing):
        """AC-6: the not-started state carries the last error TYPE and a count."""
        redis_client = _FlakyRedis(fail_pings=99)
        p_mgr, p_redis, p_profile = _patched_runtime(redis_client, [])
        with p_mgr, p_redis, p_profile:
            await initialize_streaming()
            await initialize_streaming()

        status = streaming_init_status()
        assert status.started is False
        assert status.ever_started is False
        assert status.attempts == 2
        assert status.last_error_type == "ConnectionError"
        # The client built for a failed ping is closed, not leaked.
        assert redis_client.aclose.await_count == 2

    @pytest.mark.asyncio
    async def test_each_retry_logs_the_init_retry_event(self, retry_timing):
        redis_client = _FlakyRedis(fail_pings=1)

        async def fake_sleep(seconds: float) -> None:
            return None

        p_mgr, p_redis, p_profile = _patched_runtime(redis_client, [])
        with p_mgr, p_redis, p_profile, capture_logs() as logs:
            await initialize_streaming()
            await run_streaming_init_retry(sleep=fake_sleep)

        events = [e for e in logs if e["event"] == "stt.streaming.init_retry"]
        assert len(events) == 1
        assert events[0]["attempt"] == 2
        assert events[0]["last_error_type"] == "ConnectionError"
        assert "error" not in events[0]  # a free-text error may echo the Redis URL

    @pytest.mark.asyncio
    async def test_ever_started_survives_shutdown(self, retry_timing):
        """Option C needs 'has it EVER started'; a later stop must not flip it back."""
        p_mgr, p_redis, p_profile = _patched_runtime(_FlakyRedis(fail_pings=0), [])
        with p_mgr, p_redis, p_profile:
            await initialize_streaming()
            assert streaming_init_status().ever_started is True
            await rt.shutdown_streaming()

        status = streaming_init_status()
        assert status.started is False
        assert status.ever_started is True
        assert _gauge() == 0


class TestLifespanWiring:
    @pytest.mark.asyncio
    async def test_retry_task_runs_while_not_started_and_is_cancelled_on_shutdown(self):
        """AC-7: the lifespan owns the task and leaves none behind."""
        from fastapi import FastAPI

        from stt.main import lifespan

        started = asyncio.Event()

        async def _forever(**_kwargs) -> None:
            started.set()
            await asyncio.Event().wait()

        app = FastAPI()
        with (
            patch("stt.main.initialize_redis", new_callable=AsyncMock),
            patch("stt.main.initialize_minio", new_callable=AsyncMock),
            patch("stt.main.initialize_streaming", new_callable=AsyncMock),
            patch("stt.main.run_streaming_init_retry", side_effect=_forever),
            patch("stt.main.shutdown_streaming", new_callable=AsyncMock),
            patch("stt.main._configure_torch_threading"),
            patch("stt.main.close_redis", new_callable=AsyncMock),
            patch("stt.main.close_minio", new_callable=AsyncMock),
            patch("stt.main.settings") as mock_settings,
        ):
            mock_settings.app_version = "2.0.0"
            mock_settings.preload_pipelines = ""

            async with lifespan(app):
                task = app.state.streaming_init_retry_task
                assert task is not None
                await asyncio.wait_for(started.wait(), timeout=1)
                assert not task.done()

            assert task.cancelled()

    @pytest.mark.asyncio
    async def test_no_retry_task_when_streaming_started_at_boot(self):
        from fastapi import FastAPI

        from stt.main import lifespan

        app = FastAPI()
        with (
            patch("stt.main.initialize_redis", new_callable=AsyncMock),
            patch("stt.main.initialize_minio", new_callable=AsyncMock),
            patch("stt.main.initialize_streaming", new_callable=AsyncMock),
            patch("stt.main.get_streaming_session_manager", return_value=object()),
            patch("stt.main.run_streaming_init_retry") as retry,
            patch("stt.main.shutdown_streaming", new_callable=AsyncMock),
            patch("stt.main._configure_torch_threading"),
            patch("stt.main.close_redis", new_callable=AsyncMock),
            patch("stt.main.close_minio", new_callable=AsyncMock),
            patch("stt.main.settings") as mock_settings,
        ):
            mock_settings.app_version = "2.0.0"
            mock_settings.preload_pipelines = ""

            async with lifespan(app):
                assert app.state.streaming_init_retry_task is None
            retry.assert_not_called()


async def test_a_manager_whose_start_failed_is_stopped_before_the_error_propagates() -> None:
    """A failed start must leave no heartbeat task or registered worker behind for the next retry."""
    manager = MagicMock()
    manager.start = AsyncMock(side_effect=ConnectionError("redis flap"))
    manager.stop = AsyncMock()
    with (
        patch.object(rt, "SessionManager", return_value=manager, create=True),
        patch("stt.streaming.session_manager.SessionManager", return_value=manager, create=True),
        patch.object(
            rt, "_redis_client", MagicMock(connection_pool=MagicMock(max_connections=100))
        ),
    ):
        with pytest.raises(ConnectionError):
            await rt._build_session_manager()
    manager.stop.assert_awaited_once()
