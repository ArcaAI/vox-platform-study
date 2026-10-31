"""BUG-067 — the worker-level repeat guard rewinds a loop the decoder was cut off inside.

The reported final (issue #67, 12:00:20) is a 2-gram loop that runs to the end of the decode and
stops MID-TOKEN: ``… നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച`` (``വെച്ച`` is a strict prefix of
``വെച്ചാൽ``). The whisper.cpp adapter's ``_polish`` collapses it, but the worker guard with its
default ``RepeatGuardConfig()`` did not: three copies of a 2-gram sit far inside the QW-10 (c)
allowance of eight repeats, which exists so clinical speech ("no no no") survives.

The cut-off copy is what separates the two: a speaker never stops half-way through a word, a
decoder still looping when its window or token budget ends does. So the rule fires only on an
n-gram (n >= 2) loop that reaches the END of the decode AND ends in a truncated copy, and keeps the
first occurrence — the same rewind contract as the rest of the guard.
"""

from __future__ import annotations

import numpy as np
import pytest

from stt.postprocessing.repeat_guard import RepeatGuardConfig, collapse_repeats, config_from_mapping
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance

REPORTED_LOOP = "എന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച"
REWOUND = "എന്ന് വെച്ചാൽ നിന്ന്"


def test_the_reported_loop_line_is_rewound_to_its_first_occurrence() -> None:
    text, report = collapse_repeats(REPORTED_LOOP, RepeatGuardConfig())
    assert text == REWOUND
    assert report.changed
    assert [(f.ngram, f.length) for f in report.findings] == [("വെച്ചാൽ നിന്ന്", 2)]
    # Two machine copies of the 2-gram plus the one-token cut-off copy.
    assert report.dropped_tokens == 5


def test_an_english_loop_cut_off_mid_word_is_rewound_too() -> None:
    text, _ = collapse_repeats("did you take it did you take it did you take i", RepeatGuardConfig())
    assert text == "did you take it"


@pytest.mark.parametrize(
    "text",
    [
        # Clinical lines from the BUG-064/065/067 reports themselves.
        "on the left side of the left side",
        "I caught fever it was 104 degree",
        "did you take any medicine",
        # Genuine repetition with no cut-off copy: confirmation, emphasis.
        "twice a day twice a day",
        "metformin 500 mg metformin 500 mg",
        "no no no",
        # Whole tokens only in the tail: not a mid-word cut, so not this rule's business.
        "chest pain chest pain chest",
        # A truncated-looking token that does NOT end the decode is ordinary text.
        "നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച then he left",
        # One copy plus a cut-off is not a loop.
        "pain in the left shou",
    ],
)
def test_lines_that_are_not_a_cut_off_loop_are_untouched(text: str) -> None:
    out, report = collapse_repeats(text, RepeatGuardConfig())
    assert out is text
    assert not report.changed


def test_the_rule_is_an_overridable_arm() -> None:
    off = RepeatGuardConfig(tail_loop_min_copies=0)
    assert collapse_repeats(REPORTED_LOOP, off)[0] == REPORTED_LOOP
    stricter = RepeatGuardConfig(tail_loop_min_copies=4)
    assert collapse_repeats(REPORTED_LOOP, stricter)[0] == REPORTED_LOOP
    cfg = config_from_mapping({"tailLoopMinCopies": 0})
    assert cfg is not None and cfg.tail_loop_min_copies == 0
    assert config_from_mapping({})
    assert config_from_mapping({}).tail_loop_min_copies == RepeatGuardConfig().tail_loop_min_copies  # type: ignore[union-attr]


class _Publisher:
    async def publish(self, result):  # noqa: ANN001 — mirrors ResultPublisher
        return "1-1"

    async def publish_degraded(self, *, reason, utterance_index=None):  # noqa: ANN001, ARG002
        return "1-2"


async def test_the_worker_publishes_the_rewound_final() -> None:
    def _asr(samples, sample_rate):  # noqa: ANN001, ARG001
        return {"text": REPORTED_LOOP, "word_timestamps": []}

    worker = StreamingInferenceWorker(result_publisher=_Publisher(), asr_pipeline=_asr, language=None)
    utterance = AudioUtterance(
        samples=(np.random.default_rng(0).standard_normal(5 * 16000) * 0.1).astype(np.float32),
        sample_rate=16000,
        start_time=0.0,
        end_time=5.0,
        utterance_index=0,
        is_final=True,
    )
    result = await worker.process_utterance("s1", utterance)
    assert result.text.strip() == REWOUND
