"""TASK-1170 AC-16 — the Dramatiq layout the gateway reads for the stt_batch queue.

The gateway computes queue depth (LLEN ``idsKey``) and the oldest waiting job
(``LRANGE`` ``idsKey`` + ``HMGET`` ``bodiesKey`` + min ``timestampField``) straight from
Redis, so the layout is a cross-language contract pinned by
``tests/contracts/dramatiq-stt-batch-queue.fixture.json``. These tests assert it against
the REAL broker, actor and ``Message`` — no Redis connection is made.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import dramatiq
from dramatiq.brokers import redis as redis_broker_module

import stt.worker as worker_module
from stt.transcription.workers.transcribe_file import transcribe_file

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[4]
        / "tests"
        / "contracts"
        / "dramatiq-stt-batch-queue.fixture.json"
    ).read_text(encoding="utf-8")
)


def test_the_worker_broker_uses_the_fixture_namespace() -> None:
    assert worker_module.broker.namespace == FIXTURE["namespace"] == "dramatiq"


def test_the_batch_actor_consumes_the_fixture_queue() -> None:
    assert transcribe_file.queue_name == FIXTURE["queue"] == "stt_batch"


def test_ids_and_bodies_keys_are_derived_the_way_dramatiq_derives_them() -> None:
    lua = (
        Path(redis_broker_module.__file__).resolve().parent / "redis" / "dispatch.lua"
    ).read_text(encoding="utf-8")
    assert 'local queue_full_name = namespace .. ":" .. queue_name' in lua
    assert 'local queue_messages = queue_full_name .. ".msgs"' in lua

    assert FIXTURE["idsKey"] == f"{FIXTURE['namespace']}:{FIXTURE['queue']}"
    assert FIXTURE["bodiesKey"] == f"{FIXTURE['idsKey']}.msgs"


def test_message_timestamp_is_integer_epoch_milliseconds() -> None:
    before = int(time.time() * 1000)
    message = dramatiq.Message(
        queue_name=FIXTURE["queue"], actor_name="transcribe_file", args=(), kwargs={}, options={}
    )
    after = int(time.time() * 1000)

    stamp = message.asdict()[FIXTURE["timestampField"]]
    assert FIXTURE["timestampUnit"] == "ms"
    assert isinstance(stamp, int)
    assert before <= stamp <= after
