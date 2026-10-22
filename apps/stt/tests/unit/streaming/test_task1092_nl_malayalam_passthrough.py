"""TASK-1092 NL — an English session's Malayalam-mixed decode is published word for word.

Owner directive (2026-10-22): "For English transcription, we accept the Malayalam-mixed text as a
model limitation. Do NOT filter any words." English sessions run the ml-en model, which writes some
English words in Malayalam script ("metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്"). The worker publishes that
text unchanged — final or partial, mixed or wholly Malayalam. What stays is DETECTION: the TASK-946
script tripwire still reports one ``status: degraded`` / ``reason: script_mismatch`` and keeps a
wrong-script final out of the next decode's prompt (decoder context, never the published text).
"""

from __future__ import annotations

import numpy as np
import pytest

from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance

MIXED = "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്"
MALAYALAM = "രോഗിക്ക് നെഞ്ചുവേദന ഉണ്ട് രണ്ട് ദിവസമായി"


class _Publisher:
    def __init__(self) -> None:
        self.results: list[object] = []
        self.statuses: list[str] = []

    async def publish(self, result):  # noqa: ANN001 — mirrors ResultPublisher
        self.results.append(result)
        return "1-1"

    async def publish_degraded(self, *, reason, utterance_index=None):  # noqa: ANN001, ARG002
        self.statuses.append(reason)
        return "1-2"


def _worker(text: str, publisher: _Publisher) -> StreamingInferenceWorker:
    def _asr(samples, sample_rate):  # noqa: ANN001, ARG001
        return {"text": text, "word_timestamps": []}

    return StreamingInferenceWorker(result_publisher=publisher, asr_pipeline=_asr, language="en")


def _utt(*, is_final: bool) -> AudioUtterance:
    return AudioUtterance(
        samples=(np.random.randn(5 * 16000) * 0.1).astype(np.float32),
        sample_rate=16000,
        start_time=0.0,
        end_time=5.0,
        utterance_index=0,
        is_final=is_final,
    )


@pytest.mark.parametrize("text", [MIXED, MALAYALAM])
async def test_an_english_final_is_published_word_for_word(text: str) -> None:
    publisher = _Publisher()
    result = await _worker(text, publisher).process_utterance("s1", _utt(is_final=True))
    assert result.text.strip() == text
    assert [r.text.strip() for r in publisher.results] == [text]  # type: ignore[attr-defined]


@pytest.mark.parametrize("text", [MIXED, MALAYALAM])
async def test_an_english_partial_is_published_word_for_word(text: str) -> None:
    publisher = _Publisher()
    result = await _worker(text, publisher).process_partial("s1", _utt(is_final=False))
    assert result.text.strip() == text


async def test_the_script_tripwire_still_reports_and_still_publishes() -> None:
    publisher = _Publisher()
    worker = _worker(MALAYALAM, publisher)
    result = await worker.process_utterance("s1", _utt(is_final=True))
    assert publisher.statuses == ["script_mismatch"]
    assert result.text.strip() == MALAYALAM
