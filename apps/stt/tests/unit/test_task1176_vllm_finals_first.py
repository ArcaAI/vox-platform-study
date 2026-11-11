"""TASK-1176 lane C — the vLLM adapter sends the decode kind and puts finals first.

Contract (ticket README §13.3, amended after review with the ``batch`` kind):

* every ``POST {base_url}/audio/transcriptions`` carries ``X-Hope-Decode-Kind``:
  ``partial`` for a partial decode, ``batch`` for each window of a batch transcription,
  ``final`` for everything else (finals, each window of a split final); a batch window
  is admitted like a final;
* per pool, ``max_concurrent`` (M) and ``reserved_for_finals`` (R). M unset: no
  limiter at all, nothing skipped, whatever R says. M set: at most M in flight; a
  PARTIAL is admitted only while partials in flight < M - R and a slot is free right
  now, otherwise it is SKIPPED (not sent on this attempt, never queued); a FINAL waits for
  the next free slot and is never skipped. R is clamped to [0, M - 1];
* ``stt_streaming_partials_skipped_total{pool,reason}`` and
  ``stt_vllm_slot_wait_seconds{pool,decode}``; ``pool`` is the host up to its first dot.

The wire is httpx's ``MockTransport`` behind the module's ``_http_client`` seam.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx
import numpy as np
import pytest
from prometheus_client import REGISTRY
from pydantic import SecretStr

from stt.core.config.settings import get_settings
from stt.models.base_loader import LoadedModel
from stt.models.vllm_loader import VllmAsrConfig, effective_reserved_for_finals
from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.streaming import vllm_asr
from stt.streaming.vllm_asr import (
    DECODE_KIND_HEADER,
    PartialSkipped,
    decode_kind_scope,
    pool_label,
    vllm_recognize_utterance,
    vllm_recognize_windows,
)
from stt.transcription.batch_service import BatchTranscriptionService

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)
OK = {"text": "x", "language": "ml", "x_hope": {}}


def _config(
    base_url: str, max_concurrent: int | None = None, reserved_for_finals: int = 0
) -> VllmAsrConfig:
    return VllmAsrConfig(
        base_url=base_url,
        model_slug="ml-en-vllm",
        max_concurrent=max_concurrent,
        timeout_s=5.0,
        reserved_for_finals=reserved_for_finals,
    )


_KW: dict[str, Any] = {
    "language": "ml",
    "prompt": None,
    "tenant_id": "tenant-a",
    "request_id": None,
    "service_token": "svc-token",
}


async def _call(config: VllmAsrConfig, **kw: Any) -> dict[str, Any]:
    return await vllm_recognize_utterance(config, SAMPLES, SR, **{**_KW, **kw})


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch):
    def install(handler: Any) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        async def recording(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            result = handler(request)
            if asyncio.iscoroutine(result):
                result = await result
            return result

        transport = httpx.MockTransport(recording)
        monkeypatch.setattr(
            vllm_asr,
            "_http_client",
            lambda timeout_s: httpx.AsyncClient(transport=transport, timeout=timeout_s),
        )
        return seen

    return install


class Held:
    """A server that holds every request until it is released, one at a time or all."""

    def __init__(self) -> None:
        self.waiting: list[asyncio.Event] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        gate = asyncio.Event()
        self.waiting.append(gate)
        await gate.wait()
        return httpx.Response(200, json=OK)

    def release_one(self) -> None:
        next(g for g in self.waiting if not g.is_set()).set()

    def release_all(self) -> None:
        for gate in self.waiting:
            gate.set()


async def _settle(rounds: int = 30) -> None:
    for _ in range(rounds):
        await asyncio.sleep(0)


def _skipped(pool: str, reason: str = "no_slot") -> float:
    return (
        REGISTRY.get_sample_value(
            "stt_streaming_partials_skipped_total", {"pool": pool, "reason": reason}
        )
        or 0.0
    )


def _wait(pool: str, decode: str, field: str = "count") -> float:
    return (
        REGISTRY.get_sample_value(
            f"stt_vllm_slot_wait_seconds_{field}", {"pool": pool, "decode": decode}
        )
        or 0.0
    )


def _slots(base_url: str) -> Any:
    return vllm_asr._SEMAPHORES[asyncio.get_running_loop()][base_url]


class _RecordingLogger:
    def __init__(self) -> None:
        self.events: list[tuple[str, str]] = []

    def __getattr__(self, level: str) -> Any:
        def record(event: str, **_fields: Any) -> None:
            self.events.append((level, event))

        return record


# ---------------------------------------------------------------------------
# 1. The decode-kind header
# ---------------------------------------------------------------------------


async def test_a_partial_carries_decode_kind_partial(wire) -> None:
    seen = wire(lambda r: httpx.Response(200, json=OK))

    await _call(_config("http://h1.test/v1"), decode_kind="partial")
    with decode_kind_scope("partial"):
        await _call(_config("http://h1.test/v1"))

    assert DECODE_KIND_HEADER == "X-Hope-Decode-Kind"
    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["partial", "partial"]


async def test_a_final_and_an_unmarked_call_carry_decode_kind_final(wire) -> None:
    seen = wire(lambda r: httpx.Response(200, json=OK))

    await _call(_config("http://h2.test/v1"))
    await _call(_config("http://h2.test/v1"), decode_kind="final")
    with decode_kind_scope("final"):
        await _call(_config("http://h2.test/v1"))

    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["final"] * 3


async def test_every_window_of_a_split_final_carries_final(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        vllm_asr, "split_windows", lambda s, sr, w: [(i * 4000, (i + 1) * 4000) for i in range(4)]
    )
    seen = wire(lambda r: httpx.Response(200, json=OK))

    await vllm_recognize_windows(_config("http://h3.test/v1", 2), SAMPLES, SR, window_s=7.0, **_KW)

    assert len(seen) == 4
    assert {r.headers[DECODE_KIND_HEADER] for r in seen} == {"final"}


async def test_the_batch_entry_point_marks_every_window_batch(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "internal_access_token", SecretStr("svc-token"))
    monkeypatch.setattr(
        vllm_asr, "split_windows", lambda s, sr, w: [(i * 4000, (i + 1) * 4000) for i in range(4)]
    )
    seen = wire(lambda r: httpx.Response(200, json=OK))
    service = BatchTranscriptionService.__new__(BatchTranscriptionService)
    loaded = LoadedModel(
        model_id="m",
        model_slug="ml-en-vllm",
        model=_config("http://h4.test/v1", 4),
        format=AiModelFormat.VLLM,
        device="remote",
    )

    await service._run_inference(
        SAMPLES, SR, loaded, InferenceConfig(language="ml"), tenant_id="job-tenant"
    )

    assert len(seen) == 4
    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["batch"] * 4


@pytest.mark.parametrize(
    ("given", "sent"),
    [
        ("partial", "partial"),
        ("final", "final"),
        ("batch", "batch"),
        ("BATCH", "final"),
        ("something-else", "final"),
        ("", "final"),
    ],
)
async def test_the_header_carries_one_of_three_kinds_and_anything_else_is_final(
    wire, given: str, sent: str
) -> None:
    seen = wire(lambda r: httpx.Response(200, json=OK))

    await _call(_config("http://h5.test/v1"), decode_kind=given)
    with decode_kind_scope(given):
        await _call(_config("http://h5.test/v1"))

    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == [sent, sent]


async def test_a_batch_request_under_a_full_cap_waits_and_is_never_skipped(wire) -> None:
    held = Held()
    seen = wire(held)
    config = _config("http://batch1176.test/v1", 1)
    before_batch = _wait("batch1176", "batch")
    before_skips = _skipped("batch1176")

    busy = asyncio.create_task(_call(config, decode_kind="final"))
    await _settle()
    batch = asyncio.create_task(_call(config, decode_kind="batch"))
    await asyncio.sleep(0.05)
    assert len(seen) == 1  # waiting for the slot, not skipped
    assert not batch.done()

    held.release_one()
    await _settle()
    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["final", "batch"]
    held.release_all()
    await asyncio.gather(busy, batch)
    assert _skipped("batch1176") == before_skips
    assert _wait("batch1176", "batch") - before_batch == 1
    assert _wait("batch1176", "batch", "sum") >= 0.04


# ---------------------------------------------------------------------------
# 2. M unset: no limiter, nothing skipped (today's behaviour)
# ---------------------------------------------------------------------------


async def test_unset_max_concurrent_creates_no_limiter_and_skips_nothing(wire) -> None:
    held = Held()
    seen = wire(held)
    base_url = "http://open1176.test/v1"
    config = _config(base_url, None, reserved_for_finals=3)
    before_wait = _wait("open1176", "partial")

    tasks = [asyncio.create_task(_call(config, decode_kind="partial")) for _ in range(6)]
    await _settle()

    assert len(seen) == 6  # every partial went out at once
    assert base_url not in vllm_asr._SEMAPHORES.get(asyncio.get_running_loop(), {})
    held.release_all()
    await asyncio.gather(*tasks)
    assert _skipped("open1176") == 0.0
    # The slot wait is observed even without a limit (then about zero).
    assert _wait("open1176", "partial") - before_wait == 6
    assert _wait("open1176", "partial", "sum") < 0.05


# ---------------------------------------------------------------------------
# 3. M=4, R=1: the fourth partial is skipped, a final takes the reserved slot
# ---------------------------------------------------------------------------


async def test_a_partial_over_the_partial_share_is_skipped_and_a_final_goes_at_once(
    wire,
) -> None:
    held = Held()
    seen = wire(held)
    config = _config("http://share1176.test/v1", 4, reserved_for_finals=1)
    before = _skipped("share1176")

    partials = [asyncio.create_task(_call(config, decode_kind="partial")) for _ in range(3)]
    await _settle()
    assert len(seen) == 3

    with pytest.raises(PartialSkipped):
        await _call(config, decode_kind="partial")
    assert _skipped("share1176") - before == 1
    assert len(seen) == 3  # the skipped partial never reached the wire

    final = asyncio.create_task(_call(config, decode_kind="final"))
    await _settle()
    assert len(seen) == 4  # sent at once, on the reserved slot
    assert seen[-1].headers[DECODE_KIND_HEADER] == "final"

    held.release_all()
    await asyncio.gather(final, *partials)


# ---------------------------------------------------------------------------
# 4. M=2, R=0, pool full: a partial is skipped, a final waits and is sent next
# ---------------------------------------------------------------------------


async def test_a_full_pool_skips_a_partial_and_queues_a_final_until_a_slot_frees(wire) -> None:
    held = Held()
    seen = wire(held)
    config = _config("http://full1176.test/v1", 2, reserved_for_finals=0)
    before_count = _wait("full1176", "final")
    before_sum = _wait("full1176", "final", "sum")

    busy = [asyncio.create_task(_call(config, decode_kind="final")) for _ in range(2)]
    await _settle()
    assert len(seen) == 2

    with pytest.raises(PartialSkipped):
        await _call(config, decode_kind="partial")

    waiting_final = asyncio.create_task(_call(config, decode_kind="final"))
    await asyncio.sleep(0.05)
    assert len(seen) == 2  # the final waits; it is never skipped

    held.release_one()
    await _settle()
    assert len(seen) == 3
    assert seen[-1].headers[DECODE_KIND_HEADER] == "final"

    held.release_all()
    await asyncio.gather(waiting_final, *busy)
    assert _wait("full1176", "final") - before_count == 3
    # The two first finals waited ~0 s; the third waited at least the 50 ms above.
    assert _wait("full1176", "final", "sum") - before_sum >= 0.04


async def test_a_slot_freed_for_a_waiting_final_is_never_taken_by_a_partial(wire) -> None:
    held = Held()
    seen = wire(held)
    config = _config("http://handoff1176.test/v1", 1, reserved_for_finals=0)

    async with vllm_asr._slot(config, "final"):  # the test holds the only slot
        waiting_final = asyncio.create_task(_call(config, decode_kind="final"))
        await _settle()
        assert seen == []
    # Released just now: the slot is handed to the waiting final, which has not run
    # yet. A partial arriving in this instant must not take it.
    with pytest.raises(PartialSkipped):
        await _call(config, decode_kind="partial")

    await _settle()
    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["final"]
    held.release_all()
    await waiting_final


async def test_finals_waiting_for_a_slot_are_served_in_arrival_order(wire) -> None:
    order: list[str] = []
    held = Held()

    async def handler(request: httpx.Request) -> httpx.Response:
        order.append(request.headers["X-Tenant-Id"])
        return await held(request)

    wire(handler)
    config = _config("http://fifo1176.test/v1", 1)

    first = asyncio.create_task(_call(config, tenant_id="t0"))
    await _settle()
    queued = []
    for i in range(1, 4):
        queued.append(asyncio.create_task(_call(config, tenant_id=f"t{i}")))
        await _settle()
    for _ in range(4):
        held.release_one()
        await _settle()
    await asyncio.gather(first, *queued)

    assert order == ["t0", "t1", "t2", "t3"]


# ---------------------------------------------------------------------------
# 6. R clamping (adapter) — validation of the raw value is the loader's
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("max_concurrent", "reserved", "expected"),
    [
        (4, 1, 1),
        (4, 0, 0),
        (4, 3, 3),
        (4, 4, 3),  # R >= M leaves one slot for partials
        (4, 99, 3),
        (1, 1, 0),
        (4, -2, 0),
    ],
)
def test_reserved_for_finals_is_clamped_to_zero_and_m_minus_one(
    max_concurrent: int, reserved: int, expected: int
) -> None:
    assert effective_reserved_for_finals(max_concurrent, reserved) == expected


async def test_reserved_at_or_above_m_still_admits_one_partial(wire) -> None:
    held = Held()
    seen = wire(held)
    config = _config("http://clamp1176.test/v1", 2, reserved_for_finals=5)

    first = asyncio.create_task(_call(config, decode_kind="partial"))
    await _settle()
    assert len(seen) == 1  # M - clamp(R) = 1 partial slot

    with pytest.raises(PartialSkipped):
        await _call(config, decode_kind="partial")
    final = asyncio.create_task(_call(config, decode_kind="final"))
    await _settle()
    assert len(seen) == 2

    held.release_all()
    await asyncio.gather(first, final)


# ---------------------------------------------------------------------------
# 7. The pool label
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("base_url", "expected"),
    [
        ("http://hope-vllm-asr:8867/v1", "hope-vllm-asr"),
        ("http://hope-vllm-asr.hope-dev.svc.cluster.local:8867/v1", "hope-vllm-asr"),
        ("https://HOPE-VLLM-ASR/v1", "hope-vllm-asr"),
        ("http://10.0.0.5:8867/v1", "10.0.0.5"),  # an IP is kept whole, never cut at a dot
        ("http://[::1]:8867/v1", "::1"),
        ("not a url", "unknown"),
        ("", "unknown"),
        ("http://:8867/v1", "unknown"),
        ("http://[bad/v1", "unknown"),
    ],
)
def test_the_pool_label_is_the_host_up_to_the_first_dot(base_url: str, expected: str) -> None:
    assert pool_label(base_url) == expected


# ---------------------------------------------------------------------------
# 8. Retry with backoff releases the slot; a retried partial is counted once
# ---------------------------------------------------------------------------


async def test_a_retrying_partial_releases_its_slot_and_is_counted_once(wire) -> None:
    base_url = "http://retry1176.test/v1"
    config = _config(base_url, 1)
    attempts = {"partial": 0}
    observed_in_flight: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        kind = request.headers[DECODE_KIND_HEADER]
        if kind == "partial":
            attempts["partial"] += 1
            observed_in_flight.append(_slots(base_url).partials_in_flight)
            if attempts["partial"] == 1:
                return httpx.Response(429, headers={"Retry-After": "0.2"}, json={})
        return httpx.Response(200, json=OK)

    seen = wire(handler)
    partial = asyncio.create_task(_call(config, decode_kind="partial"))
    await asyncio.sleep(0.05)  # the partial is backing off now

    slots = _slots(base_url)
    assert slots.partials_in_flight == 0
    assert not slots.semaphore.locked()
    await _call(config, decode_kind="final")  # the slot is free for a final meanwhile

    await partial
    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["partial", "final", "partial"]
    assert observed_in_flight == [1, 1]  # never double-counted
    assert slots.partials_in_flight == 0
    assert not slots.semaphore.locked()


async def test_a_partial_that_finds_no_room_after_its_backoff_is_skipped_as_retry_no_slot(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder = _RecordingLogger()
    monkeypatch.setattr(vllm_asr, "logger", recorder)
    pool, base_url = "retryfull1176", "http://retryfull1176.test/v1"
    config = _config(base_url, 1)
    held = Held()

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.headers[DECODE_KIND_HEADER] == "partial":
            return httpx.Response(429, headers={"Retry-After": "0.1"}, json={})
        return await held(request)

    seen = wire(handler)
    before_retry, before_plain = _skipped(pool, "retry_no_slot"), _skipped(pool)

    partial = asyncio.create_task(_call(config, decode_kind="partial"))
    await asyncio.sleep(0.02)  # sent once, answered 429, now backing off
    final = asyncio.create_task(_call(config, decode_kind="final"))
    await _settle()  # the final holds the only slot through the partial's re-entry

    with pytest.raises(PartialSkipped):
        await asyncio.wait_for(partial, timeout=2.0)

    assert [r.headers[DECODE_KIND_HEADER] for r in seen] == ["partial", "final"]
    assert _skipped(pool, "retry_no_slot") - before_retry == 1
    assert _skipped(pool) - before_plain == 0
    loud = [(lvl, ev) for lvl, ev in recorder.events if lvl not in {"debug", "info"}]
    assert loud == []  # the retry line is today's info; the skip itself is debug
    assert ("debug", "stt.vllm.partial_skipped") in recorder.events
    held.release_all()
    await final


# ---------------------------------------------------------------------------
# 9. Cancelling an in-flight partial (the final does) releases its slot
# ---------------------------------------------------------------------------


async def test_cancelling_an_in_flight_partial_releases_its_slot_and_count(wire) -> None:
    held = Held()
    seen = wire(held)
    base_url = "http://cancel1176.test/v1"
    config = _config(base_url, 2, reserved_for_finals=1)

    partial = asyncio.create_task(_call(config, decode_kind="partial"))
    await _settle()
    assert _slots(base_url).partials_in_flight == 1

    partial.cancel()
    with pytest.raises(asyncio.CancelledError):
        await partial

    slots = _slots(base_url)
    assert slots.partials_in_flight == 0
    assert not slots.semaphore.locked()
    # The partial share is free again: a new partial is admitted.
    again = asyncio.create_task(_call(config, decode_kind="partial"))
    await _settle()
    assert len(seen) == 2
    held.release_all()
    await again


# ---------------------------------------------------------------------------
# C. A skip is not a failure
# ---------------------------------------------------------------------------


async def test_a_skip_is_not_a_cloud_asr_error_is_not_retried_and_logs_at_debug_only(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    from stt.core.exceptions import CloudASRError, ModelError
    from stt.streaming.engine_switch import SWITCHABLE_ASR_ERRORS, EngineSwitchController

    held = Held()
    seen = wire(held)
    recorder = _RecordingLogger()
    monkeypatch.setattr(vllm_asr, "logger", recorder)
    config = _config("http://quiet1176.test/v1", 1)

    busy = asyncio.create_task(_call(config, decode_kind="final"))
    await _settle()
    started = time.monotonic()
    with pytest.raises(PartialSkipped) as info:
        await _call(config, decode_kind="partial")

    assert time.monotonic() - started < 0.05  # no backoff, no wait
    assert len(seen) == 1
    assert not isinstance(info.value, (CloudASRError, ModelError))
    assert not isinstance(info.value, SWITCHABLE_ASR_ERRORS)
    assert EngineSwitchController._classify(info.value) == "ignore"
    assert all(level == "debug" for level, _event in recorder.events)
    held.release_all()
    await busy
