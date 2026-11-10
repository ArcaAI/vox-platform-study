"""TASK-1169 AC-1 — the harness reads the gateway's ``textFallback.platformDefaultsOff`` marker.

TASK-1168 put the flag on the wire; ``TextFallbackBlock`` (``extra="ignore"``) dropped it on parse,
so no harness walker could tell "the platform default was left out" from "every candidate failed".
Absent, malformed or a missing block all read as ``False`` (no opinion: today's outcomes).
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.temporal.interpreter.nodes._text_fallback import (
    TextFallbackBlock,
    read_text_fallback,
)


def _answer(block: Any) -> dict[str, Any]:
    return {"textFallback": block}


def test_the_flag_is_read_when_the_gateway_sets_it() -> None:
    block = read_text_fallback(
        _answer({"autoSwitch": True, "chain": [], "platformDefaultsOff": True})
    )

    assert block.platform_defaults_off is True


@pytest.mark.parametrize(
    "raw",
    [
        _answer({"autoSwitch": True, "chain": []}),
        _answer({"autoSwitch": True, "chain": [], "platformDefaultsOff": "yes-please"}),
        _answer({"autoSwitch": True, "chain": [], "platformDefaultsOff": None}),
        _answer("not-a-block"),
        {},
        None,
    ],
    ids=["absent", "malformed", "null", "malformed-block", "no-block", "no-answer"],
)
def test_absent_or_malformed_reads_as_off(raw: Any) -> None:
    assert read_text_fallback(raw).platform_defaults_off is False


def test_the_default_block_carries_no_flag() -> None:
    assert TextFallbackBlock().platform_defaults_off is False
