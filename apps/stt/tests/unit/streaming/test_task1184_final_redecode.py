"""TASK-1184 W8 F1 (E-19 F-19.1) — a FINAL whose decode fails transiently is not dropped.

Lab evidence (E-19 §5.1): after an STT node loss, 12 of 17 lost finals — and 5 of 6 session-start
losses in the drop2 run — were one log pair on the pod serving the session: ``ASR inference failed
— propagating for engine-switch evaluation`` then ``Background inference failed``. The vLLM call
had answered ``503 serving_spec_unavailable`` (transient by its own classification) past its
per-call retries, the inference loop logged the failure and moved on, and the utterance's final
was never produced: the client saw a hole in ``utteranceIndex``.

The contract these tests pin, through the REAL inference worker and the REAL inference loop:

* a transient failure on a final is re-decoded (bounded) and its final is published once, in order;
* a final that still fails (budget spent, or a failure that waiting cannot fix) ends in an EXPLICIT
  ``status: degraded`` / ``reason: utterance_failed`` carrying its ``utterance_index`` — never a
  silent hole;
* a partial is not re-decoded (the next partial or the final supersedes it).
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import numpy as np
import pytest
from test_session_manager_start_on import _create, _make_manager  # noqa: E402

from stt.core.exceptions import CloudASRTranscriptionError
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance
from stt.streaming.session_manager import SessionManager

pytestmark = pytest.mark.asyncio

_SR = 16_000


def _utterance(index: int, *, is_final: bool = True) -> AudioUtterance:
    rng = np.random.default_rng(index)
    return AudioUtterance(
        samples=(rng.standard_normal(_SR) * 0.1).astype(np.float32),
        sample_rate=_SR,
        start_time=float(index),
        end_time=float(index) + 1.0,
        utterance_index=index,
        is_final=is_final,
    )


def _transient(detail: str = "serving_spec_unavailable: ConnectTimeout") -> Exception:
    exc = CloudASRTranscriptionError(f"vllm transcription error (HTTP 503): {detail}")
    exc.transient = True
    return exc


def _key(samples: np.ndarray) -> int:
    return int(round(float(np.abs(samples[:8]).sum()) * 1e6))


class _Asr:
    """An ASR callable that fails ``fail_times`` times on ONE utterance (:meth:`bind`).

    Utterances are told apart by a fingerprint of their samples (each is seeded by its index).
    """

    def __init__(self, *, fail_times: int, exc: Any) -> None:
        self.fail_times = fail_times
        self._failing_key = -1
        self.exc = exc
        self.calls: dict[int, int] = {}

    def __call__(self, samples, sample_rate, prompt=None):  # noqa: ANN001, ARG002
        key = _key(samples)
        self.calls[key] = self.calls.get(key, 0) + 1
        if key == self._failing_key and self.calls[key] <= self.fail_times:
            raise self.exc() if callable(self.exc) else self.exc
        return {"text": "the patient reports a mild headache"}

    def bind(self, utt: AudioUtterance) -> None:
        self._failing_key = _key(utt.samples)

    def calls_for(self, utt: AudioUtterance) -> int:
        return self.calls.get(_key(utt.samples), 0)


async def _drive(asr: _Asr, utterances: list[AudioUtterance], **mgr_attrs: Any) -> Any:
    """Run ``utterances`` through the real loop; return the publisher double."""
    mgr = _make_manager()
    mgr._final_published_gates = {}
    for name, value in mgr_attrs.items():
        setattr(mgr, name, value)
    publisher = AsyncMock()
    worker = StreamingInferenceWorker(
        result_publisher=publisher, asr_pipeline=asr, active_pipeline_id="primary-pipe"
    )
    mgr._inference_workers["s1"] = worker
    session = SimpleNamespace(session_id="s1", utterance_count=0, add_result=lambda _r: None)
    queue: asyncio.Queue[AudioUtterance | None] = asyncio.Queue()
    task = SessionManager._start_inference_loop(mgr, session, worker, queue)
    for utt in utterances:
        await queue.put(utt)
    await queue.put(None)
    await asyncio.wait_for(task, timeout=10.0)
    return publisher


def _published_finals(publisher: Any) -> list[int]:
    return [
        call.args[0].utterance_index
        for call in publisher.publish.await_args_list
        if call.args[0].is_final and call.args[0].result_type == "segment"
    ]


def _utterance_failed(publisher: Any) -> list[int | None]:
    return [
        call.kwargs.get("utterance_index")
        for call in publisher.publish_degraded.await_args_list
        if call.kwargs.get("reason") == "utterance_failed"
    ]


_FAST = {"_final_redecode_budget_s": 2.0, "_final_redecode_backoff_s": 0.001}


async def test_a_transient_failure_on_a_final_is_redecoded_and_published_once() -> None:
    utts = [_utterance(i) for i in range(3)]
    asr = _Asr(fail_times=2, exc=_transient)
    asr.bind(utts[1])

    publisher = await _drive(asr, utts, **_FAST)

    # No hole, no duplicate, in order.
    assert _published_finals(publisher) == [0, 1, 2]
    assert asr.calls_for(utts[1]) == 3
    assert _utterance_failed(publisher) == []


async def test_a_final_that_keeps_failing_ends_in_an_explicit_utterance_failed() -> None:
    utts = [_utterance(i) for i in range(3)]
    asr = _Asr(fail_times=10_000, exc=_transient)
    asr.bind(utts[1])

    publisher = await _drive(
        asr, utts, _final_redecode_budget_s=0.05, _final_redecode_backoff_s=0.001
    )

    assert _published_finals(publisher) == [0, 2]
    assert asr.calls_for(utts[1]) > 1  # it was re-decoded before giving up
    assert _utterance_failed(publisher) == [1]


async def test_a_failure_waiting_cannot_fix_is_not_redecoded_but_is_reported() -> None:
    utts = [_utterance(i) for i in range(3)]
    permanent = CloudASRTranscriptionError("vllm transcription error (HTTP 400): bad audio")
    asr = _Asr(fail_times=10_000, exc=permanent)
    asr.bind(utts[1])

    publisher = await _drive(asr, utts, **_FAST)

    assert _published_finals(publisher) == [0, 2]
    assert asr.calls_for(utts[1]) == 1
    assert _utterance_failed(publisher) == [1]


async def test_a_partial_is_not_redecoded_and_not_reported() -> None:
    partial = _utterance(1, is_final=False)
    utts = [_utterance(0), partial, _utterance(2)]
    asr = _Asr(fail_times=10_000, exc=_transient)
    asr.bind(partial)

    publisher = await _drive(asr, utts, **_FAST)

    assert asr.calls_for(partial) == 1
    assert _published_finals(publisher) == [0, 2]
    assert _utterance_failed(publisher) == []


# ---------------------------------------------------------------------------
# The tail (inline) path — the closing utterance is the one most worth keeping
# ---------------------------------------------------------------------------


async def _drive_inline(asr: _Asr, utt: AudioUtterance, **mgr_attrs: Any) -> Any:
    mgr = _make_manager()
    for name, value in mgr_attrs.items():
        setattr(mgr, name, value)
    publisher = AsyncMock()
    worker = StreamingInferenceWorker(
        result_publisher=publisher, asr_pipeline=asr, active_pipeline_id="primary-pipe"
    )
    mgr._inference_workers["s1"] = worker
    mgr._recover_inline_after_switch = lambda *a, **k: SessionManager._recover_inline_after_switch(
        mgr, *a, **k
    )
    session = SimpleNamespace(session_id="s1", utterance_count=0, add_result=lambda _r: None)
    await SessionManager._run_inline_inference(mgr, session, utt)
    return publisher


async def test_a_transient_failure_on_the_tail_final_is_redecoded() -> None:
    tail = _utterance(7)
    asr = _Asr(fail_times=1, exc=_transient)
    asr.bind(tail)

    publisher = await _drive_inline(asr, tail, **_FAST)

    assert _published_finals(publisher) == [7]
    assert _utterance_failed(publisher) == []


async def test_a_tail_final_that_keeps_failing_is_reported() -> None:
    tail = _utterance(7)
    asr = _Asr(fail_times=10_000, exc=_transient)
    asr.bind(tail)

    publisher = await _drive_inline(
        asr, tail, _final_redecode_budget_s=0.05, _final_redecode_backoff_s=0.001
    )

    assert _published_finals(publisher) == []
    assert _utterance_failed(publisher) == [7]


async def test_a_final_that_keeps_failing_fails_over_and_is_decoded_by_the_fallback() -> None:
    """The session's governed switch policy still applies: a re-attempt is a failed decode."""
    utts = [_utterance(0)]
    asr = _Asr(fail_times=10_000, exc=_transient)
    asr.bind(utts[0])
    mgr = _make_manager()
    await _create(mgr, fallback_pipeline_id="fb-pipe", consecutive_failure_threshold=2)
    mgr._build_fallback_asr_callable = AsyncMock(
        return_value=MagicMock(return_value={"text": "decoded by the fallback engine"})
    )
    mgr._build_primary_asr_callable = AsyncMock(return_value=MagicMock())
    mgr._final_published_gates = {}
    mgr._final_redecode_budget_s = 2.0
    mgr._final_redecode_backoff_s = 0.001
    publisher = AsyncMock()
    worker = StreamingInferenceWorker(
        result_publisher=publisher, asr_pipeline=asr, active_pipeline_id="primary-pipe"
    )
    mgr._inference_workers["s1"] = worker
    session = SimpleNamespace(session_id="s1", utterance_count=0, add_result=lambda _r: None)
    queue: asyncio.Queue[AudioUtterance | None] = asyncio.Queue()
    task = SessionManager._start_inference_loop(mgr, session, worker, queue)
    await queue.put(utts[0])
    await queue.put(None)
    await asyncio.wait_for(task, timeout=10.0)

    assert mgr._switch_controllers["s1"].switched is True
    assert asr.calls_for(utts[0]) == 2  # the decode and ONE re-attempt, then the fallback
    assert _published_finals(publisher) == [0]
    assert _utterance_failed(publisher) == []
