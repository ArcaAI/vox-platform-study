"""TASK-1184 W5b (OD-6) — the run-stream keys on a Redis Cluster, harness side.

The sequencer touches a run's ``seq``, ``events`` and ``dedupe`` keys in ONE script, so they carry
the run id as a hash tag (``wf:run:{<runId>}:…``) and share a slot. A run that already has its
pre-W5b ``seq`` key keeps that layout until it expires (W5B-LEGACY-KEYS); the rule is the one the
gateway applies (``resolveRunStreamLayout``), pinned here against the shared fixture.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from hope_env.redis_keys import key_hash_slot

from harness.temporal.interpreter import run_protocol as rp
from harness.temporal.interpreter.run_events import RunEventProducer
from harness.tests.unit.temporal.interpreter._run_stream_fake import FakeRunStreamRedis

_FIXTURE = json.loads(
    (Path(__file__).resolve().parents[8] / "tests/contracts/run-protocol.fixture.json").read_text(
        encoding="utf-8"
    )
)


def test_legacy_keys_match_the_fixture() -> None:
    legacy = _FIXTURE["sequencer"]["legacyKeys"]
    keys = rp.run_stream_keys("<runId>", "legacy")
    assert (keys.seq, keys.events, keys.dedupe) == (
        legacy["seq"],
        legacy["events"],
        legacy["dedupe"],
    )


def test_a_runs_three_keys_share_one_slot() -> None:
    keys = rp.run_stream_keys("run_01J9ZQ4V8W3K2N5P7R9T1X3Z5B")
    assert len({key_hash_slot(k) for k in (keys.seq, keys.events, keys.dedupe)}) == 1


async def test_resolve_layout_rule() -> None:
    def exists(*present: str) -> Any:
        async def _exists(key: str) -> bool:
            return key in present

        return _exists

    assert await rp.resolve_run_stream_layout("r1", exists("wf:run:{r1}:seq")) == ("tagged", True)
    assert await rp.resolve_run_stream_layout("r1", exists("wf:run:r1:seq")) == ("legacy", True)
    assert await rp.resolve_run_stream_layout("r1", exists()) == ("tagged", False)


async def test_a_new_run_is_appended_under_the_tagged_keys() -> None:
    redis = FakeRunStreamRedis()
    producer = RunEventProducer(redis)
    seq = await producer.text_delta(run_id="r-new", node_id="n1", field="note", text="hi")
    assert seq == 1
    assert redis.calls[-1][0] == [
        "wf:run:{r-new}:seq",
        "wf:run:{r-new}:events",
        "wf:run:{r-new}:dedupe",
    ]


async def test_a_run_started_before_w5b_keeps_appending_under_its_legacy_keys() -> None:
    redis = FakeRunStreamRedis()
    redis.counters["wf:run:r-old:seq"] = 41
    producer = RunEventProducer(redis)
    seq = await producer.text_delta(run_id="r-old", node_id="n1", field="note", text="hi")
    assert seq == 42
    assert redis.calls[-1][0] == ["wf:run:r-old:seq", "wf:run:r-old:events", "wf:run:r-old:dedupe"]
