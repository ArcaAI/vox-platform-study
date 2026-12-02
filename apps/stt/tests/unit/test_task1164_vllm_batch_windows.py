"""TASK-1164 AC-6 — batch windows go to `vllm` concurrently, bounded, order-preserving.

Given a batch file of N windows, ``vllm_recognize_windows`` submits them concurrently
under the per-``base_url`` slot (the connection's ``max_concurrent``), and its output is
identical to transcribing the same windows one at a time. These tests pin that:

* the output equals a SERIAL reference (one window after another) byte for byte,
  including segment offsets, byte counts and the truncation pick;
* order is audio order even when windows complete in reverse;
* in-flight requests never exceed ``max_concurrent`` — within one file, across two
  files, and with realtime utterances on the same ``base_url`` sharing the slot;
* a 429 ``engine_saturated`` is retried per window after ``Retry-After``, with the slot
  released during the wait, and a persistent one fails the file as today;
* the first failing window fails the file with its own typed error and cancels the
  rest: in-flight siblings are cancelled and queued ones never reach the wire;
* the batch engine (``_run_inference`` → ``_run_vllm_inference``) takes this path;
* the wall time for N windows drops roughly N/cap-fold versus the serial path.

Windows are made identifiable on the wire by giving window ``i`` a constant amplitude
of ``(i + 1) / 100``; the handler reads it back from the WAV's first sample.
"""

from __future__ import annotations

import asyncio
import email
import email.policy
import io
import time
import wave
from typing import Any

import httpx
import numpy as np
import pytest
from pydantic import SecretStr

from stt.core.config.settings import get_settings
from stt.core.exceptions import CloudASRQuotaError, CloudASRTranscriptionError
from stt.models.base_loader import LoadedModel
from stt.models.vllm_loader import VllmAsrConfig
from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.streaming import vllm_asr
from stt.streaming.vllm_asr import vllm_recognize_utterance, vllm_recognize_windows
from stt.transcription.batch_service import BatchTranscriptionService

SR = 16_000
SLUG = "arcaai-whisper-large-ml-en-vllm"
WINDOW_SAMPLES = SR // 4  # 0.25 s per window keeps the WAVs small; the splitter is patched


def _config(base_url: str, max_concurrent: int | None) -> VllmAsrConfig:
    return VllmAsrConfig(
        base_url=base_url, model_slug=SLUG, max_concurrent=max_concurrent, timeout_s=5
    )


def _file(n_windows: int) -> np.ndarray:
    """Audio whose window ``i`` is a constant ``(i + 1) / 100``."""
    return np.concatenate(
        [np.full(WINDOW_SAMPLES, (i + 1) / 100.0, dtype=np.float32) for i in range(n_windows)]
    )


def _wav_part(request: httpx.Request) -> bytes:
    raw = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode() + request.content
    msg = email.message_from_bytes(raw, policy=email.policy.HTTP)
    for part in msg.iter_parts():
        if part.get_filename() is not None:
            payload = part.get_payload(decode=True)
            assert isinstance(payload, bytes)
            return payload
    raise AssertionError("no file part")


def window_of(request: httpx.Request) -> int:
    """The window index encoded in the request's audio amplitude."""
    with wave.open(io.BytesIO(_wav_part(request))) as wf:
        first = np.frombuffer(wf.readframes(1), dtype=np.int16)[0]
    return round(float(first) / 32767 * 100) - 1


@pytest.fixture(autouse=True)
def _token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "internal_access_token", SecretStr("svc-token"))


@pytest.fixture
def fixed_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cut every file into WINDOW_SAMPLES-long spans (the real splitter is tested elsewhere)."""

    def spans(samples: np.ndarray, sample_rate: int, window_s: float | None):
        n = len(samples) // WINDOW_SAMPLES
        return [(i * WINDOW_SAMPLES, (i + 1) * WINDOW_SAMPLES) for i in range(n)]

    monkeypatch.setattr(vllm_asr, "split_windows", spans)


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch):
    """Install an async handler as the `vllm` server; returns the requests it saw."""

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


class InFlight:
    """Counts concurrent requests at the server and remembers the peak."""

    def __init__(self) -> None:
        self.now = 0
        self.peak = 0

    def __enter__(self) -> InFlight:
        self.now += 1
        self.peak = max(self.peak, self.now)
        return self

    def __exit__(self, *exc: object) -> None:
        self.now -= 1


_CALL = {
    "window_s": None,
    "language": "ml",
    "prompt": "clinic",
    "tenant_id": "tenant-a",
    "request_id": None,
    "service_token": "svc-token",
}


async def _sequential_reference(
    config: VllmAsrConfig, samples: np.ndarray, sample_rate: int, **kw: Any
) -> dict[str, Any]:
    """The serial path: one window after another, assembled by the same rules.

    This is the oracle AC-6 compares against — the output a one-at-a-time client
    would produce for the same windows.
    """
    window_s = kw.pop("window_s")
    audio = np.asarray(samples, dtype=np.float32)
    spans = vllm_asr.split_windows(audio, sample_rate, window_s)
    results = []
    for start, end in spans:
        results.append(await vllm_recognize_utterance(config, audio[start:end], sample_rate, **kw))
    segments = [
        {
            "text": r["text"],
            "start": round(start / float(sample_rate), 4),
            "end": round(end / float(sample_rate), 4),
        }
        for (start, end), r in zip(spans, results, strict=True)
        if r["text"]
    ]
    suspected = [
        r["truncation"]
        for r in results
        if isinstance(r.get("truncation"), dict) and r["truncation"].get("suspected")
    ]
    return {
        "text": " ".join(seg["text"] for seg in segments),
        "word_timestamps": [],
        "segments": segments,
        "language": results[0]["language"] if results else None,
        "truncation": (
            suspected[0] if suspected else (results[-1]["truncation"] if results else None)
        ),
        "request_bytes": sum(int(r["request_bytes"]) for r in results),
        "response_bytes": sum(int(r["response_bytes"]) for r in results),
        # TASK-1188 P3-OD-1/2: the pool's bytes are wire bytes, and its measured decode time
        # sums over the windows (None when no window reported one).
        "byte_source": "wire",
        "engine_ms": (
            sum(r["engine_ms"] for r in results if r.get("engine_ms") is not None)
            if any(r.get("engine_ms") is not None for r in results)
            else None
        ),
    }


def _deterministic_body(i: int) -> dict[str, Any]:
    """Per-window response: window 3 is silent, window 6 is a suspected truncation."""
    truncation: dict[str, Any] = {"suspected": False}
    if i == 6:
        truncation = {"suspected": True, "reason": "low_chars", "voiced_seconds": 0.2, "chars": 1}
    return {
        "text": "" if i == 3 else f"  window {i} words  ",
        "language": "ml",
        "x_hope": {"truncation": truncation},
    }


# ---------------------------------------------------------------------------
# Identity with the serial path; order under out-of-order completion
# ---------------------------------------------------------------------------


async def test_output_is_identical_to_the_serial_path(wire, fixed_windows) -> None:
    rng = np.random.default_rng(7)
    delays = {i: float(d) for i, d in enumerate(rng.uniform(0.0, 0.03, 10))}

    async def handler(request: httpx.Request) -> httpx.Response:
        i = window_of(request)
        await asyncio.sleep(delays[i])  # completion order is shuffled
        return httpx.Response(200, json=_deterministic_body(i))

    wire(handler)
    audio = _file(10)

    serial = await _sequential_reference(_config("http://ident-a.test/v1", 4), audio, SR, **_CALL)
    concurrent = await vllm_recognize_windows(
        _config("http://ident-b.test/v1", 4), audio, SR, **_CALL
    )

    assert concurrent == serial
    assert [s["text"] for s in concurrent["segments"]] == [
        f"window {i} words" for i in range(10) if i != 3
    ]
    assert concurrent["truncation"]["suspected"] is True


async def test_the_real_splitter_gives_the_same_output_as_the_serial_path(wire) -> None:
    """No patched splitter: a 95 s file cut at its pauses, offsets byte-identical."""
    audio = np.random.default_rng(3).normal(0, 0.2, 95 * SR).astype(np.float32)
    for at in (28.0, 55.0, 83.0):
        audio[int(at * SR) : int((at + 0.5) * SR)] = 0.0

    def handler(request: httpx.Request) -> httpx.Response:
        with wave.open(io.BytesIO(_wav_part(request))) as wf:
            frames = wf.getnframes()
        return httpx.Response(200, json={"text": f"n={frames}", "language": "ml", "x_hope": {}})

    wire(handler)
    serial = await _sequential_reference(_config("http://real-a.test/v1", 2), audio, SR, **_CALL)
    concurrent = await vllm_recognize_windows(
        _config("http://real-b.test/v1", 2), audio, SR, **_CALL
    )

    assert len(concurrent["segments"]) >= 4
    assert concurrent == serial


async def test_order_is_audio_order_when_windows_complete_in_reverse(wire, fixed_windows) -> None:
    completed: list[int] = []
    # Window i answers only after window i + 1 has, so the last window finishes
    # first by construction rather than by sleep timing (which a busy CI runner
    # reorders). All 10 are in flight at once (max_concurrent=10); the guard turns
    # an implementation that serialises them into a failure instead of a hang.
    done = [asyncio.Event() for _ in range(11)]
    done[10].set()

    async def handler(request: httpx.Request) -> httpx.Response:
        i = window_of(request)
        await asyncio.wait_for(done[i + 1].wait(), timeout=5)
        completed.append(i)
        done[i].set()
        return httpx.Response(200, json={"text": f"w{i}", "language": "ml", "x_hope": {}})

    wire(handler)
    result = await vllm_recognize_windows(
        _config("http://order.test/v1", 10), _file(10), SR, **_CALL
    )

    assert completed == list(range(9, -1, -1))
    assert result["text"] == " ".join(f"w{i}" for i in range(10))
    assert [s["start"] for s in result["segments"]] == [
        round(i * WINDOW_SAMPLES / SR, 4) for i in range(10)
    ]


# ---------------------------------------------------------------------------
# The bound
# ---------------------------------------------------------------------------


async def test_in_flight_windows_reach_but_never_exceed_max_concurrent(wire, fixed_windows) -> None:
    gauge = InFlight()

    async def handler(request: httpx.Request) -> httpx.Response:
        with gauge:
            await asyncio.sleep(0.02)
        return httpx.Response(200, json={"text": "x", "language": "ml", "x_hope": {}})

    seen = wire(handler)
    await vllm_recognize_windows(_config("http://bound.test/v1", 3), _file(10), SR, **_CALL)

    assert len(seen) == 10
    assert gauge.peak == 3


async def test_two_files_and_realtime_share_one_bound_per_base_url(wire, fixed_windows) -> None:
    gauge = InFlight()

    async def handler(request: httpx.Request) -> httpx.Response:
        with gauge:
            await asyncio.sleep(0.02)
        return httpx.Response(200, json={"text": "x", "language": "ml", "x_hope": {}})

    seen = wire(handler)
    config = _config("http://shared.test/v1", 3)
    realtime_kw = {k: v for k, v in _CALL.items() if k != "window_s"}

    await asyncio.gather(
        vllm_recognize_windows(config, _file(8), SR, **_CALL),
        vllm_recognize_windows(config, _file(8), SR, **_CALL),
        *(vllm_recognize_utterance(config, _file(1), SR, **realtime_kw) for _ in range(4)),
    )

    assert len(seen) == 20
    assert gauge.peak == 3


# ---------------------------------------------------------------------------
# 429 per window
# ---------------------------------------------------------------------------


async def test_a_saturated_window_is_retried_after_retry_after_and_frees_its_slot(
    wire, fixed_windows
) -> None:
    attempts: dict[int, list[float]] = {}
    order: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        i = window_of(request)
        attempts.setdefault(i, []).append(time.monotonic())
        order.append(i)
        if i == 4 and len(attempts[i]) == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "0.2"},
                json={"error": {"code": "engine_saturated", "message": "busy"}},
            )
        return httpx.Response(200, json={"text": f"w{i}", "language": "ml", "x_hope": {}})

    wire(handler)
    result = await vllm_recognize_windows(
        _config("http://retry.test/v1", 1), _file(10), SR, **_CALL
    )

    assert result["text"] == " ".join(f"w{i}" for i in range(10))
    assert len(attempts[4]) == 2
    assert all(len(attempts[i]) == 1 for i in range(10) if i != 4)
    assert attempts[4][1] - attempts[4][0] >= 0.2
    # With a cap of 1, other windows ran while window 4 waited: the wait holds no slot.
    first, second = (n for n, w in enumerate(order) if w == 4)
    assert second - first > 1


async def test_a_window_saturated_past_its_retries_fails_the_file_as_quota(
    wire, fixed_windows
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if window_of(request) == 2:
            return httpx.Response(
                429, headers={"Retry-After": "0"}, json={"error": {"code": "engine_saturated"}}
            )
        return httpx.Response(200, json={"text": "x", "language": "ml", "x_hope": {}})

    seen = wire(handler)
    with pytest.raises(CloudASRQuotaError):
        await vllm_recognize_windows(
            _config("http://quota.test/v1", 2), _file(10), SR, **_CALL, retry=(2, 60.0)
        )
    assert sum(1 for r in seen if window_of(r) == 2) == 3  # first try + 2 retries


# ---------------------------------------------------------------------------
# Failure cancels the rest
# ---------------------------------------------------------------------------


async def test_a_failing_window_cancels_in_flight_and_never_sends_queued_ones(
    wire, fixed_windows
) -> None:
    cancelled: list[int] = []
    siblings_in_flight = asyncio.Event()
    started: set[int] = set()

    async def handler(request: httpx.Request) -> httpx.Response:
        i = window_of(request)
        started.add(i)
        if i == 0:
            await asyncio.wait_for(siblings_in_flight.wait(), timeout=2.0)
            return httpx.Response(400, json={"error": {"code": "unsupported_audio"}})
        if {1, 2} <= started:
            siblings_in_flight.set()
        try:
            await asyncio.Event().wait()  # never completes on its own
        except asyncio.CancelledError:
            cancelled.append(i)
            raise
        raise AssertionError("unreachable")

    seen = wire(handler)
    with pytest.raises(CloudASRTranscriptionError, match="unsupported_audio") as info:
        await asyncio.wait_for(
            vllm_recognize_windows(_config("http://fail.test/v1", 3), _file(10), SR, **_CALL),
            timeout=5.0,
        )

    assert not isinstance(info.value, BaseExceptionGroup)
    assert sorted(cancelled) == [1, 2]
    assert sorted(window_of(r) for r in seen) == [0, 1, 2]  # windows 3..9 never sent


# ---------------------------------------------------------------------------
# The batch engine takes this path
# ---------------------------------------------------------------------------


async def test_the_batch_engine_submits_windows_concurrently_in_order(wire, fixed_windows) -> None:
    gauge = InFlight()

    async def handler(request: httpx.Request) -> httpx.Response:
        i = window_of(request)
        with gauge:
            await asyncio.sleep(0.01 * (10 - i))
        return httpx.Response(200, json={"text": f"w{i}", "language": "ml", "x_hope": {}})

    seen = wire(handler)
    service = BatchTranscriptionService.__new__(BatchTranscriptionService)
    loaded = LoadedModel(
        model_id="m",
        model_slug=SLUG,
        model=_config("http://batch.test/v1", 4),
        format=AiModelFormat.VLLM,
        device="remote",
    )

    raw = await service._run_inference(
        _file(10), SR, loaded, InferenceConfig(language="ml"), tenant_id="job-tenant"
    )

    assert len(seen) == 10
    assert gauge.peak == 4
    assert raw.text == " ".join(f"w{i}" for i in range(10))
    assert [s["start"] for s in raw.segments or []] == [
        round(i * WINDOW_SAMPLES / SR, 4) for i in range(10)
    ]


# ---------------------------------------------------------------------------
# Wall time (AC-6 "drops measurably")
# ---------------------------------------------------------------------------


async def test_wall_time_for_ten_windows_drops_against_the_serial_path(wire, fixed_windows) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.2)
        return httpx.Response(200, json={"text": "x", "language": "ml", "x_hope": {}})

    wire(handler)
    audio = _file(10)

    t0 = time.perf_counter()
    serial = await _sequential_reference(_config("http://wall-a.test/v1", 10), audio, SR, **_CALL)
    serial_s = time.perf_counter() - t0

    t0 = time.perf_counter()
    concurrent = await vllm_recognize_windows(
        _config("http://wall-b.test/v1", 10), audio, SR, **_CALL
    )
    concurrent_s = time.perf_counter() - t0

    assert concurrent == serial
    assert serial_s >= 2.0  # ten 200 ms windows one after another
    assert concurrent_s < 0.6  # ten at once: about one window's latency
