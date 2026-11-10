"""TASK-1170 lane P — the STT batch worker's Redis heartbeat (AC-6, AC-7, AC-8, AC-16).

The file heartbeat (TASK-990 F10) is container-local: nothing outside the pod can see it.
The same tick now also writes ``stt:batch-worker:<hostname>:<pid>`` on the broker's Redis
client with TTL = 3 x ``WorkerHeartbeatSettings.interval_s``, so the gateway's readiness
sweep can SCAN for live batch workers. The shape is frozen by
``tests/contracts/stt-batch-worker-heartbeat.fixture.json``, which these tests read.
"""

from __future__ import annotations

import json
import os
import re
import socket
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from stt.core.messaging import batch_worker_heartbeat as bwh
from stt.core.messaging.batch_worker_heartbeat import (
    BatchWorkerHeartbeat,
    read_build_version,
)
from stt.worker import WorkerHeartbeat, WorkerHeartbeatMiddleware, WorkerHeartbeatSettings

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[4]
        / "tests"
        / "contracts"
        / "stt-batch-worker-heartbeat.fixture.json"
    ).read_text(encoding="utf-8")
)
ISO_MS_UTC = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")


class _FakeRedis:
    """Records the sync redis-py calls the broker's client would receive."""

    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.sets: list[tuple[str, str, int]] = []
        self.deletes: list[str] = []

    def set(self, key: str, value: str, ex: int | None = None) -> bool:
        if self.fail:
            raise ConnectionError("redis down")
        self.sets.append((key, value, ex))
        return True

    def delete(self, *keys: str) -> int:
        if self.fail:
            raise ConnectionError("redis down")
        self.deletes.extend(keys)
        return len(keys)


class _FakeThread:
    def __init__(self, alive: bool = True) -> None:
        self._alive = alive

    def is_alive(self) -> bool:
        return self._alive


class _FakeWorker:
    def __init__(self, worker_threads: int = 2, *, consumer_alive: bool = True) -> None:
        self.consumers = {"stt_batch": _FakeThread(consumer_alive)}
        self.workers = [_FakeThread() for _ in range(worker_threads)]


class _FakeBroker:
    def __init__(self, client: Any) -> None:
        self.client = client


class _Clock:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


def _sink(redis: _FakeRedis, *, version: str | None = "2.3.4", interval_s: float = 15.0):
    return BatchWorkerHeartbeat(
        redis=redis,
        version=version,
        interval_s=interval_s,
        instance_id="stt-worker-7d9f:4121",
    )


def _file_heartbeat(tmp_path: Path, sink: Any, worker: _FakeWorker | None = None, **kw):
    clock = _Clock()
    hb = WorkerHeartbeat(
        worker or _FakeWorker(),
        directory=tmp_path / "hb",
        interval_s=15.0,
        stall_after_s=kw.pop("stall_after_s", 1200.0),
        clock=clock,
        redis_heartbeat=sink,
    )
    return hb, clock


# ── AC-6 / AC-16: key, TTL and payload match the frozen fixture ─────────────


def test_publish_writes_the_fixture_key_value_and_ttl() -> None:
    redis = _FakeRedis()
    assert _sink(redis).publish() is True

    [(key, raw, ex)] = redis.sets
    example = FIXTURE["example"]
    assert key == example["key"]
    assert ex == 45  # 3 x interval_s (15 s)

    value = json.loads(raw)
    assert set(value) == set(example["value"])
    assert value["schemaVersion"] == example["value"]["schemaVersion"] == 1
    assert value["service"] == example["value"]["service"] == "stt-worker"
    assert value["version"] == example["value"]["version"]
    assert value["instanceId"] == example["value"]["instanceId"]
    assert ISO_MS_UTC.match(value["writtenAt"]), value["writtenAt"]
    assert ISO_MS_UTC.match(example["value"]["writtenAt"])
    datetime.fromisoformat(value["writtenAt"].replace("Z", "+00:00"))


def test_key_follows_the_fixture_pattern_and_instance_id_is_hostname_pid() -> None:
    sink = BatchWorkerHeartbeat(redis=_FakeRedis(), version="1", interval_s=15.0)
    instance = f"{socket.gethostname()}:{os.getpid()}"
    assert FIXTURE["instanceId"] == "<hostname>:<pid>"
    assert sink.instance_id == instance
    assert sink.key == FIXTURE["keyPattern"].replace("<instanceId>", instance)


def test_ttl_is_three_times_the_interval_rounded_up_to_whole_seconds() -> None:
    assert "3 x WorkerHeartbeatSettings.interval_s" == FIXTURE["ttlSeconds"]
    assert _sink(_FakeRedis(), interval_s=15.0).ttl_s == 45
    assert _sink(_FakeRedis(), interval_s=2.5).ttl_s == 8


def test_version_is_null_when_unknown() -> None:
    redis = _FakeRedis()
    _sink(redis, version=None).publish()
    assert json.loads(redis.sets[0][1])["version"] is None


def test_read_build_version_uses_the_build_info_reader() -> None:
    class _Info:
        version = "2.3.4"

    class _Reader:
        def get_build_info(self) -> _Info:
            return _Info()

    assert read_build_version(_Reader) == "2.3.4"


def test_read_build_version_is_null_when_the_reader_fails_or_is_empty() -> None:
    class _Broken:
        def get_build_info(self) -> Any:
            raise RuntimeError("unreadable")

    class _Empty:
        def get_build_info(self) -> Any:
            return type("I", (), {"version": ""})()

    assert read_build_version(_Broken) is None
    assert read_build_version(_Empty) is None


# ── AC-6: the liveness tick writes it ───────────────────────────────────────


def test_tick_writes_the_file_and_the_redis_heartbeat(tmp_path: Path) -> None:
    redis = _FakeRedis()
    hb, _ = _file_heartbeat(tmp_path, _sink(redis))

    assert hb.tick() is True
    assert hb.path.exists()
    assert [k for k, _, _ in redis.sets] == [FIXTURE["example"]["key"]]


def test_tick_without_a_redis_heartbeat_still_works(tmp_path: Path) -> None:
    hb = WorkerHeartbeat(
        _FakeWorker(), directory=tmp_path / "hb", interval_s=15.0, stall_after_s=1200.0
    )
    assert hb.tick() is True
    assert hb.path.exists()


# ── AC-7: withheld file heartbeat => withheld Redis heartbeat ───────────────


def test_dead_thread_withholds_the_redis_heartbeat(tmp_path: Path) -> None:
    redis = _FakeRedis()
    hb, _ = _file_heartbeat(tmp_path, _sink(redis), _FakeWorker(consumer_alive=False))

    assert hb.tick() is False
    assert redis.sets == []


def test_all_threads_stalled_withholds_the_redis_heartbeat(tmp_path: Path) -> None:
    redis = _FakeRedis()
    hb, clock = _file_heartbeat(tmp_path, _sink(redis), _FakeWorker(1), stall_after_s=10.0)
    hb.message_started(ident=1)
    clock.now += 11.0

    assert hb.tick() is False
    assert redis.sets == []


# ── AC-8: a Redis failure never raises and never costs the file heartbeat ───


def test_redis_failure_does_not_raise_and_the_file_is_still_written(tmp_path: Path) -> None:
    redis = _FakeRedis(fail=True)
    hb, _ = _file_heartbeat(tmp_path, _sink(redis))

    assert hb.tick() is True
    assert hb.path.exists()
    assert _sink(redis).publish() is False


def test_redis_failure_is_logged_once_not_every_tick(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    warnings: list[str] = []
    monkeypatch.setattr(bwh.logger, "warning", lambda event, **_: warnings.append(event))
    sink = _sink(_FakeRedis(fail=True))

    sink.publish()
    sink.publish()
    assert warnings == ["stt.worker.batch_heartbeat_publish_failed"]


# ── stop: the key goes with the process ─────────────────────────────────────


def test_stop_deletes_the_key(tmp_path: Path) -> None:
    redis = _FakeRedis()
    hb, _ = _file_heartbeat(tmp_path, _sink(redis))
    hb.tick()
    hb.stop()
    assert redis.deletes == [FIXTURE["example"]["key"]]


def test_stop_survives_a_redis_failure(tmp_path: Path) -> None:
    hb, _ = _file_heartbeat(tmp_path, _sink(_FakeRedis(fail=True)))
    hb.tick()
    hb.stop()  # must not raise
    assert not hb.path.exists()


# ── wiring: the boot hook uses the broker's own Redis client ────────────────


def test_middleware_wires_the_broker_client_with_derived_ttl_and_build_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class _Info:
        version = "9.9.9"

    class _Reader:
        def get_build_info(self) -> _Info:
            return _Info()

    monkeypatch.setattr(bwh, "BuildInfoReader", _Reader)
    redis = _FakeRedis()
    middleware = WorkerHeartbeatMiddleware(
        WorkerHeartbeatSettings(directory=tmp_path / "hb", interval_s=3600.0)
    )
    worker = _FakeWorker()

    middleware.after_worker_boot(_FakeBroker(redis), worker)
    try:
        assert middleware.heartbeat is not None
        assert middleware.heartbeat.tick() is True
    finally:
        middleware.before_worker_shutdown(_FakeBroker(redis), worker)

    key, raw, ex = redis.sets[-1]
    assert key == f"stt:batch-worker:{socket.gethostname()}:{os.getpid()}"
    assert ex == 3 * 3600
    assert json.loads(raw)["version"] == "9.9.9"
    assert redis.deletes == [key]


def test_middleware_without_a_redis_client_keeps_only_the_file(tmp_path: Path) -> None:
    middleware = WorkerHeartbeatMiddleware(
        WorkerHeartbeatSettings(directory=tmp_path / "hb", interval_s=3600.0)
    )
    worker = _FakeWorker()
    middleware.after_worker_boot(None, worker)
    try:
        assert middleware.heartbeat is not None
        assert middleware.heartbeat.tick() is True
    finally:
        middleware.before_worker_shutdown(None, worker)
