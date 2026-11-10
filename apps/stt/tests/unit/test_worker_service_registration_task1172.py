"""TASK-1172: the STT worker's service-release registration runs under the dramatiq CLI.

The image runs `python -m dramatiq stt.worker`, never `main()`, so registration must
start from broker middleware (`after_worker_boot`), once per worker process.
"""

from __future__ import annotations

import asyncio
import inspect
from typing import Any

import pytest

import stt.worker as worker_module
from stt.worker import ServiceReleaseRegistrationMiddleware


class _Recorder:
    def __init__(self) -> None:
        self.started: list[dict[str, Any]] = []
        self.stopped: list[Any] = []
        self.raise_on_start = False
        self.raise_on_stop = False

    def start(self, **kwargs: Any) -> Any:
        if self.raise_on_start:
            raise RuntimeError("gateway down")
        self.started.append(kwargs)
        return asyncio.get_running_loop().create_task(asyncio.sleep(3600))

    async def stop(self, task: Any) -> None:
        self.stopped.append(task)
        if self.raise_on_stop:
            raise RuntimeError("stop failed")
        if task is not None:
            task.cancel()


@pytest.fixture
def rec(monkeypatch: pytest.MonkeyPatch) -> _Recorder:
    r = _Recorder()
    monkeypatch.setattr(worker_module, "start_registration", r.start)
    monkeypatch.setattr(worker_module, "stop_registration", r.stop)
    return r


def _boot_and_wait(mw: ServiceReleaseRegistrationMiddleware, rec: _Recorder) -> None:
    mw.after_worker_boot(None, object())
    import time

    deadline = time.time() + 3.0
    while time.time() < deadline and not (rec.started or rec.raise_on_start):
        time.sleep(0.01)


def test_ac1_middleware_is_on_the_module_broker() -> None:
    names = [type(m).__name__ for m in worker_module.broker.middleware]
    assert "ServiceReleaseRegistrationMiddleware" in names


def test_ac1_boot_starts_registration_as_stt_worker(rec: _Recorder) -> None:
    mw = ServiceReleaseRegistrationMiddleware()
    _boot_and_wait(mw, rec)
    try:
        assert len(rec.started) == 1
        assert rec.started[0]["build_info"].service == "stt-worker"
    finally:
        mw.before_worker_shutdown(None, object())


def test_ac2_second_boot_in_same_process_does_not_start_again(rec: _Recorder) -> None:
    mw = ServiceReleaseRegistrationMiddleware()
    _boot_and_wait(mw, rec)
    mw.after_worker_boot(None, object())
    try:
        assert len(rec.started) == 1
    finally:
        mw.before_worker_shutdown(None, object())


def test_ac3_shutdown_stops_registration_and_stop_failure_never_raises(
    rec: _Recorder,
) -> None:
    mw = ServiceReleaseRegistrationMiddleware()
    _boot_and_wait(mw, rec)
    mw.before_worker_shutdown(None, object())
    assert len(rec.stopped) == 1

    rec2_mw = ServiceReleaseRegistrationMiddleware()
    rec.raise_on_stop = True
    _boot_and_wait(rec2_mw, rec)
    rec2_mw.before_worker_shutdown(None, object())  # must not raise
    rec2_mw.before_worker_shutdown(None, object())  # idempotent


def test_ac4_start_failure_does_not_break_boot(rec: _Recorder) -> None:
    rec.raise_on_start = True
    mw = ServiceReleaseRegistrationMiddleware()
    _boot_and_wait(mw, rec)  # must not raise
    mw.before_worker_shutdown(None, object())


def test_ac4_helper_failure_does_not_break_boot(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom() -> Any:
        raise RuntimeError("thread failed")

    monkeypatch.setattr(worker_module, "_start_service_release_registration", boom)
    mw = ServiceReleaseRegistrationMiddleware()
    mw.after_worker_boot(None, object())  # must not raise
    mw.before_worker_shutdown(None, object())


def test_ac5_main_no_longer_starts_registration() -> None:
    src = inspect.getsource(worker_module.main)
    assert "_start_service_release_registration" not in src
    assert "_stop_service_release_registration" not in src
