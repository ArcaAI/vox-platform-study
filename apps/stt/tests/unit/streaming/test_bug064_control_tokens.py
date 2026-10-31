"""BUG-064 — decoder control / special-token garbage never reaches a published transcript.

Two halves, both pinned here (OD-1, orchestrator under owner delegation, 2026-10-31):

1. STRIPPED — markers that are the decoder's or the subtitle corpus's own syntax, never speech:
   Whisper special tokens (``<|en|>``, ``<|0.00|>``, ``<|endoftext|>``), whisper.cpp's printed
   token names (``[_BEG_]``, ``[_TT_150]``), its silence marker ``[BLANK_AUDIO]``, and the ASS/SSA
   subtitle escapes the model learned from subtitle training data (``\\h`` hard space, ``\\N`` /
   ``\\n`` line breaks, ``{\\an8}`` override blocks). The reported ``\\h this thing.\\h`` is one.
2. UNTOUCHED — every WORD, every script, every numeral and every punctuation mark. The TASK-1092
   directive ("Do NOT filter any words") stands, so Malayalam in an English session still publishes,
   and clinical text such as ``BP 120/80`` or ``metformin 500 mg.`` is byte-identical.
"""

from __future__ import annotations

import numpy as np
import pytest

from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance


class _Publisher:
    def __init__(self) -> None:
        self.results: list[object] = []

    async def publish(self, result):  # noqa: ANN001 — mirrors ResultPublisher
        self.results.append(result)
        return "1-1"

    async def publish_degraded(self, *, reason, utterance_index=None):  # noqa: ANN001, ARG002
        return "1-2"


def _worker(text: str, language: str | None = "en") -> StreamingInferenceWorker:
    def _asr(samples, sample_rate):  # noqa: ANN001, ARG001
        return {"text": text, "word_timestamps": []}

    return StreamingInferenceWorker(
        result_publisher=_Publisher(), asr_pipeline=_asr, language=language
    )


def _utt(*, is_final: bool) -> AudioUtterance:
    return AudioUtterance(
        samples=(np.random.default_rng(0).standard_normal(5 * 16000) * 0.1).astype(np.float32),
        sample_rate=16000,
        start_time=0.0,
        end_time=5.0,
        utterance_index=0,
        is_final=is_final,
    )


async def _final(text: str, language: str | None = "en") -> str:
    return (await _worker(text, language).process_utterance("s1", _utt(is_final=True))).text


async def _partial(text: str, language: str | None = "en") -> str:
    return (await _worker(text, language).process_partial("s1", _utt(is_final=False))).text


CONTROL_CASES = [
    # The reported line (issue #64, 11:37:19).
    ("\\h this thing.\\h", "this thing."),
    ("patient\\hsays\\Nthe pain is worse", "patient says the pain is worse"),
    ("{\\an8}the pain started yesterday", "the pain started yesterday"),
    ("<|en|> the pain started yesterday <|endoftext|>", "the pain started yesterday"),
    ("<|0.00|> any fever <|2.40|>", "any fever"),
    ("[_BEG_] any cough [_TT_150]", "any cough"),
    ("[_SOT_][_LANG_en] since Monday", "since Monday"),
]


@pytest.mark.parametrize(("raw", "expected"), CONTROL_CASES)
async def test_a_final_never_publishes_a_control_token(raw: str, expected: str) -> None:
    assert (await _final(raw)).strip() == expected


@pytest.mark.parametrize(("raw", "expected"), CONTROL_CASES)
async def test_a_partial_never_shows_a_control_token(raw: str, expected: str) -> None:
    assert (await _partial(raw)).strip() == expected


@pytest.mark.parametrize("raw", ["[BLANK_AUDIO]", "<|endoftext|>", "\\h \\h", "<|nocaptions|>"])
async def test_a_decode_that_is_only_markers_publishes_nothing(raw: str) -> None:
    assert (await _final(raw)).strip() == ""


@pytest.mark.parametrize(
    "text",
    [
        "BP 120/80, pulse 72.",
        "metformin 500 mg twice a day.",
        "Take 2.5 ml (half a spoon) at 8:30.",
        "score was 3/10 - better than [last week]",
        "temperature 104°F; SpO2 98%",
        # Not a control token: decoder garbage made of ordinary punctuation and a numeral. It is
        # BUG-067's territory (decode on non-speech), and stripping it here would mean filtering
        # by content, which OD-1 forbids.
        "n() 5;",
    ],
)
async def test_clinical_punctuation_and_numerals_are_untouched(text: str) -> None:
    assert (await _final(text, language=None)).strip() == text


async def test_malayalam_in_an_english_session_still_publishes_with_only_the_marker_removed() -> None:
    # TASK-1092 — the words stay, whatever their script; only the marker goes.
    mixed = "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്"
    assert (await _final(f"<|ml|> {mixed}\\h")).strip() == mixed
